import { gunzipSync } from 'node:zlib';

export const INDEED_IMPORT_MAX_CHARS = 2_000_000;

function decodeQuotedPrintable(text) {
  const bytes = [];
  for (let i = 0; i < text.length;) {
    if (text[i] === '=' && text[i + 1] === '\r' && text[i + 2] === '\n') {
      i += 3;
      continue;
    }
    if (text[i] === '=' && text[i + 1] === '\n') {
      i += 2;
      continue;
    }
    const hex = text.slice(i + 1, i + 3);
    if (text[i] === '=' && /^[0-9a-f]{2}$/i.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 3;
      continue;
    }
    const point = text.codePointAt(i);
    const char = String.fromCodePoint(point);
    bytes.push(...Buffer.from(char, 'utf8'));
    i += char.length;
  }
  return new TextDecoder('utf-8').decode(Uint8Array.from(bytes));
}


function htmlDescriptionFromEmail(raw) {
  const boundary = raw.match(/boundary="?([^";\r\n]+)"?/i)?.[1];
  if (!boundary) return '';

  for (const part of raw.split(`--${boundary}`)) {
    const split = part.search(/\r?\n\r?\n/);
    if (split < 0) continue;

    const headers = part.slice(0, split);
    if (!/content-type:\s*text\/html/i.test(headers)) continue;

    let html = part.slice(split).replace(/\r?\n--?$/, '');
    if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
      html = decodeQuotedPrintable(html);
    } else if (/content-transfer-encoding:\s*base64/i.test(headers)) {
      html = Buffer.from(html.replace(/\s/g, ''), 'base64').toString('utf8');
    }

    const match = html.match(/Aperçu de la description du poste([\s\S]*?)En savoir plus/i);
    if (!match) return '';

    return match[1]
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2000);
  }

  return '';
}

function trackingDestination(url) {
  const match = url.match(
    /^https:\/\/cts\.indeed\.com\/v3\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/i,
  );
  if (!match) return null;

  try {
    const compressed = Buffer.from(match[1], 'base64url');
    const payload = JSON.parse(gunzipSync(compressed).toString('utf8'));
    const destination = new URL(payload.u);
    const host = destination.hostname.toLowerCase();

    if (
      !/(^|\.)indeed\.com$/.test(host) ||
      !['/rc/clk', '/viewjob'].includes(destination.pathname)
    ) return null;

    const id = destination.searchParams.get('jk') || '';
    if (!/^[a-f0-9]{8,32}$/i.test(id)) return null;

    return {
      id,
      url: `https://${host}/viewjob?jk=${encodeURIComponent(id)}`,
    };
  } catch {
    return null;
  }
}

function field(lines, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = lines.join('\n').match(new RegExp(`^${escaped}:\\s*(.+)$`, 'im'));
  return match?.[1]?.trim() || '';
}

/**
 * Extracts job-match emails. Only the URL labelled "Voir l'emploi"
 * is considered; feedback, profile and account links are ignored.
 */
export function indeedJobsFromText(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > INDEED_IMPORT_MAX_CHARS) {
    return [];
  }

  const body = decodeQuotedPrintable(text);
  const lines = body.split(/\r?\n/);
  const jobs = [];
  const seen = new Set();

  for (let i = 0; i < lines.length; i++) {
    const linkLine = lines[i].match(/^\s*Voir l'emploi:\s*(https:\/\/cts\.indeed\.com\/v3\/\S+)/i);
    if (!linkLine) continue;

    const destination = trackingDestination(linkLine[1].replace(/[),.;]+$/, ''));
    if (!destination || seen.has(destination.id)) continue;
    seen.add(destination.id);

    const typeIndex = lines.findIndex((line, index) =>
      index < i && /^Type de poste:/i.test(line.trim()),
    );
    const headerEnd = typeIndex >= 0 ? typeIndex : i;
    const header = lines.slice(0, headerEnd)
      .map((line) => line.trim())
      .filter(Boolean);
    const details = header.slice(-3);

    const contract = field(lines.slice(0, i), 'Type de poste');
    const workplace = field(lines.slice(0, i), 'Environnement de travail');

    const benefitsIndex = lines.findIndex((line, index) =>
      index < i && /^Avantages:/i.test(line.trim()),
    );
    const descriptionHeadingIndex = lines.findIndex((line, index) =>
      index > benefitsIndex && index < i &&
      /^Aperçu de la description du poste/i.test(line.trim()),
    );
    const benefitsEnd = descriptionHeadingIndex >= 0 ? descriptionHeadingIndex : i;
    const benefits = benefitsIndex >= 0
      ? lines.slice(benefitsIndex + 1, benefitsEnd)
        .map((line) => line.trim().replace(/^[-•]\s*/, ''))
        .filter(Boolean)
      : [];

    const descriptionIndex = lines.findIndex((line, index) =>
      index < i && /^Aperçu de la description du poste/i.test(line.trim()),
    );
    const description = descriptionIndex >= 0
      ? lines.slice(descriptionIndex + 1, i)
        .map((line) => line.trim())
        .filter((line) => line && !/^En savoir plus/i.test(line))
        .join(' ')
        .slice(0, 2000)
      : '';

    jobs.push({
      ...destination,
      title: details[0] || 'Indeed job alert',
      company: details[1] || 'Unknown company',
      location: details[2] || '',
      contract,
      workplace,
      benefits,
      description: htmlDescriptionFromEmail(text) || description,
    });
  }

  return jobs;
}

export function planIndeedImport(text, seenText = '') {
  const jobs = indeedJobsFromText(text);
  const seenIds = new Set(
    [...String(seenText).matchAll(/[?&]jk=([a-f0-9]{8,32})/gi)]
      .map((match) => match[1].toLowerCase()),
  );

  const added = [];
  const already = [];
  for (const job of jobs) {
    (seenIds.has(job.id.toLowerCase()) ? already : added).push(job);
  }

  return { found: jobs.length, added, already };
}

export function indeedOffers(jobs) {
  return jobs.map((job) => {
    const details = [job.contract, job.workplace].filter(Boolean).join('; ');
    return {
      url: job.url,
      company: job.company,
      title: job.title,
      location: job.location,
      source: 'indeed-email-import',
      description: job.description,
      note: details,
    };
  });
}
