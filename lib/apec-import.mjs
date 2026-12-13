export const APEC_IMPORT_MAX_CHARS = 2_000_000;

function decodeQuotedPrintable(text, charset = 'windows-1252') {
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
    bytes.push(...Buffer.from(char, 'binary'));
    i += char.length;
  }
  try {
    return new TextDecoder(charset).decode(Uint8Array.from(bytes));
  } catch {
    return new TextDecoder('windows-1252').decode(Uint8Array.from(bytes));
  }
}

function decodeEntities(value = '') {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function plainText(html = '') {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function emailHtml(raw) {
  const boundary = raw.match(/boundary="?([^";\r\n]+)"?/i)?.[1];
  if (boundary) {
    for (const part of raw.split(`--${boundary}`)) {
      const split = part.search(/\r?\n\r?\n/);
      if (split < 0) continue;
      const headers = part.slice(0, split);
      if (!/content-type:\s*text\/html/i.test(headers)) continue;
      let body = part.slice(split).replace(/\r?\n--?$/, '');
      if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
        const charset = headers.match(/charset="?([^";\s]+)/i)?.[1] || 'windows-1252';
        body = decodeQuotedPrintable(body, charset);
      } else if (/content-transfer-encoding:\s*base64/i.test(headers)) {
        const charset = headers.match(/charset="?([^";\s]+)/i)?.[1] || 'windows-1252';
        body = new TextDecoder(charset).decode(Buffer.from(body.replace(/\s/g, ''), 'base64'));
      }
      return body;
    }
  }

  const split = raw.search(/\r?\n\r?\n/);
  if (split >= 0 && /content-type:\s*text\/html/i.test(raw.slice(0, split))) {
    const headers = raw.slice(0, split);
    let body = raw.slice(split).replace(/^\r?\n/, '');
    if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
      const charset = headers.match(/charset="?([^";\s]+)/i)?.[1] || 'windows-1252';
      body = decodeQuotedPrintable(body, charset);
    }
    return body;
  }
  return raw;
}

function apecDestination(href) {
  try {
    const url = new URL(decodeEntities(href).replace(/&amp;/g, '&'));
    if (url.hostname.toLowerCase() !== 'neomarket.diffusion.apec.fr' || url.pathname !== '/r/') {
      return null;
    }
    const payload = url.searchParams.get('e');
    if (!payload) return null;
    const decoded = Buffer.from(payload, 'base64url').toString('utf8');
    const params = new URLSearchParams(decoded);
    const host = (params.get('p1') || '').toLowerCase();
    const id = params.get('p2') || '';
    if (host !== 'www.apec.fr' || !/^[A-Za-z0-9]{6,24}$/.test(id)) return null;
    return {
      id,
      url: `https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/${encodeURIComponent(id)}`,
    };
  } catch {
    return null;
  }
}

function anchorsFrom(html) {
  const anchors = [];
  const pattern = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const match of html.matchAll(pattern)) {
    const attrs = match[1];
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] || '';
    const title = decodeEntities(attrs.match(/\btitle\s*=\s*["']([^"']+)["']/i)?.[1] || '').trim();
    const text = plainText(match[2]);
    anchors.push({ href, title, text });
  }
  return anchors;
}

/**
 * APEC recommendation emails contain several tracking links per vacancy.
 * Only the anchor whose visible text matches its title attribute is treated
 * as the job title link. Publisher, contract, location and navigation links
 * are metadata, never separate vacancies.
 */
export function apecJobsFromText(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > APEC_IMPORT_MAX_CHARS) return [];

  const html = emailHtml(raw);
  const anchors = anchorsFrom(html);
  const jobs = [];
  const seen = new Set();

  for (const anchor of anchors) {
    if (!anchor.text || !anchor.title || anchor.text !== anchor.title) continue;
    const destination = apecDestination(anchor.href);
    if (!destination || seen.has(destination.id)) continue;
    seen.add(destination.id);

    const related = anchors.filter((item) => item.title === anchor.title);
    const metadata = related.map((item) => item.text).filter(Boolean);
    const contract = (metadata.find((value) =>
      /^(CDI|CDD|Intérim|Freelance|Stage|Alternance|Indépendant)(\b|$)/i.test(value),
    ) || '').replace(/[•·\s]+$/u, '').trim();
    const location = metadata.find((value) =>
      /\b(Paris|Lyon|Marseille|Bordeaux|Nantes|Poitiers|Toulouse|Lille|France)\b/i.test(value),
    ) || '';
    const publisher = metadata.find((value) =>
      value !== anchor.text && value !== contract && value !== location &&
      !/^(voir|en savoir|postuler|découvrir)/i.test(value),
    ) || '';

    jobs.push({
      ...destination,
      title: anchor.text,
      company: '',
      location,
      contract,
      publisher,
      description: '',
    });
  }

  return jobs;
}

export function planApecImport(text, seenText = '') {
  const jobs = apecJobsFromText(text);
  const seenIds = new Set(
    [...String(seenText).matchAll(/\/detail-offre\/([A-Za-z0-9]{6,24})/gi)]
      .map((match) => match[1].toLowerCase()),
  );
  const added = [];
  const already = [];
  for (const job of jobs) {
    (seenIds.has(job.id.toLowerCase()) ? already : added).push(job);
  }
  return { found: jobs.length, added, already };
}

export function apecOffers(jobs) {
  return jobs.map((job) => ({
    url: job.url,
    company: job.company || 'À identifier',
    title: job.title,
    location: job.location,
    source: 'apec-email-import',
    description: job.description,
    note: [job.contract, job.publisher ? `Diffusée par ${job.publisher}` : '']
      .filter(Boolean).join('; '),
  }));
}
