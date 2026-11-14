/** Key-free SubtitleCat client with optional client-side Google Translate fallback when a requested language lacks a pre-built SRT. */
import type { Cue } from '../core/cues.ts';
import { normalize, releaseMatchesEpisode, type RawCandidate, type Wanted } from '../core/rank.ts';
import { parseSrt, toSrt } from '../core/srt.ts';
import type { DownloadResponse } from '../shared/bg-messages.ts';
import { baseLang } from '../shared/languages.ts';
import { SEARCH_MAX_AGE_MS, cacheGet, cachePut, dedupeInFlight, errorText, fetchTextCached, fetchTimed, type Deps } from './cache.ts';
import type { RawResult } from './opensubtitles.ts';

const ORIGIN = 'https://www.subtitlecat.com';
const GTX = 'https://translate.googleapis.com/translate_a/single';
export const SC_PREFIX = 'sc:';
const TX_PREFIX = 'sc:tx:';
const MAX_DETAIL_PAGES = 3;
const BATCH_LINES = 25;
const BATCH_CHARS = 900;
const TX_CONCURRENCY = 3;

const ENTITY_MAP: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#039': "'" };
const decodeEntities = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#0*39);/gi, (_, k) => ENTITY_MAP[k.toLowerCase()] ?? _);

const pad2 = (n: number) => String(n).padStart(2, '0');

function isTrustedSubtitleCatUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && (u.hostname === 'www.subtitlecat.com' || u.hostname === 'subtitlecat.com') && u.pathname.startsWith('/subs/');
  } catch {
    return false;
  }
}

interface SearchHit {
  href: string;
  title: string;
  downloads: number;
  titleMatch: boolean;
}

/** Checks whether a release title begins with the wanted title (ignoring leading group tags like `[Group]`), followed by year/episode/delimiter. */
function matchesTitlePrefix(release: string, wantedTitle: string): boolean {
  const normWanted = normalize(wantedTitle);
  if (!normWanted) return false;
  const cleaned = release.replace(/^(?:\[[^\]]*\]|\([^)]*\)|[._\s-])+/g, '');
  const normRelease = normalize(cleaned);
  if (!normRelease.startsWith(normWanted)) return false;
  const rest = normRelease.slice(normWanted.length).trim();
  return /^(?:$|s\d{1,2}\s*e?\d|e\d|ep?\b|\d|us\b|uk\b)/.test(rest);
}

function parseSearchHits(html: string, wanted: Wanted): SearchHit[] {
  const episode = wanted.season !== undefined && wanted.number !== undefined;
  const hits: SearchHit[] = [];
  for (const row of html.matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
    const link = /<a\s+href=["'](\/?subs\/[^"']+\.html)["'][^>]*>([^<]+)<\/a>/i.exec(row[0]);
    if (!link) continue;
    const rawHref = link[1].startsWith('/') ? link[1] : `/${link[1]}`;
    const title = decodeEntities(link[2]).trim();
    if (!title) continue;
    if (episode && !releaseMatchesEpisode(title, wanted.season!, wanted.number!, wanted.title)) continue;
    const titleMatch = matchesTitlePrefix(title, wanted.title);
    if (episode && !titleMatch) continue;
    const dl = /(\d[\d,]*)\s*<span[^>]*sub-table__metric-unit[^>]*>\s*downloads/i.exec(row[0]);
    const downloads = dl ? Number(dl[1].replace(/,/g, '')) : 0;
    hits.push({ href: `${ORIGIN}${rawHref}`, title, downloads, titleMatch });
  }
  hits.sort((a, b) => Number(b.titleMatch) - Number(a.titleMatch) || b.downloads - a.downloads);
  return hits;
}

function parseDetailCandidates(html: string, hit: SearchHit, languages: string[]): RawCandidate[] {
  const directByCode = new Map<string, string>();
  for (const m of html.matchAll(/href=["'](\/subs\/[^"']+-([a-z]{2,3}(?:-[a-z0-9]{2,4})?)\.srt)["']/gi)) {
    const url = `${ORIGIN}${m[1]}`;
    if (isTrustedSubtitleCatUrl(url)) directByCode.set(m[2].toLowerCase(), url);
  }

  const txByCode = new Map<string, { code: string; url: string }>();
  for (const m of html.matchAll(/translate_from_server_folder\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/g)) {
    const [, code, file, folder] = m;
    const path = `${folder.endsWith('/') ? folder : `${folder}/`}${file.replace(/^\/+/, '')}`;
    const url = `${ORIGIN}${path.startsWith('/') ? path : `/${path}`}`;
    if (isTrustedSubtitleCatUrl(url)) txByCode.set(code.toLowerCase(), { code, url });
  }

  const out: RawCandidate[] = [];
  for (const requested of languages) {
    const low = requested.toLowerCase();
    const base = baseLang(requested);
    const directUrl = directByCode.get(low) ?? directByCode.get(base);
    if (directUrl) {
      out.push({
        fileId: `${SC_PREFIX}${directUrl}`,
        language: requested,
        release: hit.title,
        downloads: hit.downloads,
        titleMatch: hit.titleMatch,
        quotaLimited: false,
        machineTranslated: true,
      });
      continue;
    }
    const tx = txByCode.get(low) ?? txByCode.get(base);
    if (tx) {
      out.push({
        fileId: `${TX_PREFIX}${tx.code}:${tx.url}`,
        language: requested,
        release: hit.title,
        downloads: hit.downloads,
        titleMatch: hit.titleMatch,
        quotaLimited: false,
        machineTranslated: true,
      });
    }
  }
  return out;
}

/** Searches SubtitleCat for matching movies or episodes across all requested languages. */
export async function searchSubtitleCat(wanted: Wanted, deps: Deps): Promise<RawResult> {
  try {
    const episode = wanted.season !== undefined && wanted.number !== undefined;
    const query = episode
      ? `${wanted.title.trim()} S${pad2(wanted.season!)}E${pad2(wanted.number!)}`
      : `${wanted.title.trim()}${wanted.year ? ` ${wanted.year}` : ''}`;
    if (!query.trim()) return { ok: true, items: [] };

    const key = `sc-raw:${query}|${wanted.languages.join(',')}`.toLowerCase();
    const cached = await cacheGet<RawCandidate[]>(deps, key, SEARCH_MAX_AGE_MS);
    if (cached) return { ok: true, items: cached };

    const searchUrl = `${ORIGIN}/index.php?search=${encodeURIComponent(query)}`;
    const res = await fetchTimed(deps, searchUrl, 'SubtitleCat');
    if (!res.ok) throw new Error(`SubtitleCat search failed (${res.status}).`);
    const html = await res.text();
    const hits = parseSearchHits(html, wanted).slice(0, MAX_DETAIL_PAGES);
    if (!hits.length) return { ok: true, items: [] };

    const perHit = await Promise.all(
      hits.map(async (hit) => {
        const pageRes = await fetchTimed(deps, hit.href, 'SubtitleCat');
        if (!pageRes.ok) return [];
        return parseDetailCandidates(await pageRes.text(), hit, wanted.languages);
      }),
    );
    const items = perHit.flat();
    if (items.length) await cachePut(deps, key, items);
    return { ok: true, items };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

async function requestTranslation(lines: string[], targetLang: string, deps: Deps): Promise<string[]> {
  const joined = lines.join('\n');
  const url = `${GTX}?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(joined)}`;
  const res = await fetchTimed(deps, url, 'Google Translate');
  if (!res.ok) throw new Error(`Google Translate failed (${res.status}).`);
  const data = (await res.json()) as unknown[];
  const segments = Array.isArray(data?.[0]) ? (data[0] as unknown[][]) : [];
  const translated = segments.map((seg) => (typeof seg?.[0] === 'string' ? seg[0] : '')).join('');
  const out = translated.split('\n').map((s) => s.trim());
  if (out.length === lines.length) return out;
  if (lines.length === 1) return [out.filter(Boolean).join(' ') || lines[0]];
  const mid = Math.ceil(lines.length / 2);
  const left = await requestTranslation(lines.slice(0, mid), targetLang, deps);
  const right = await requestTranslation(lines.slice(mid), targetLang, deps);
  return [...left, ...right];
}

async function translateCues(cues: Cue[], targetLang: string, deps: Deps): Promise<Cue[]> {
  const flat = cues.map((c) => c.text.replace(/\s*\n+\s*/g, ' ').trim());
  const batches: { start: number; lines: string[] }[] = [];
  for (let i = 0; i < flat.length; ) {
    const lines: string[] = [];
    let chars = 0;
    const start = i;
    while (i < flat.length && lines.length < BATCH_LINES && chars + flat[i].length + 1 <= BATCH_CHARS) {
      lines.push(flat[i] || ' ');
      chars += flat[i].length + 1;
      i++;
    }
    if (!lines.length) {
      lines.push(flat[i] || ' ');
      i++;
    }
    batches.push({ start, lines });
  }

  const translated = new Array<string>(flat.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      const out = await requestTranslation(batch.lines, targetLang, deps);
      for (let j = 0; j < out.length; j++) translated[batch.start + j] = out[j];
    }
  };
  await Promise.all(Array.from({ length: Math.min(TX_CONCURRENCY, batches.length) }, worker));
  return cues.map((c, i) => ({ start: c.start, end: c.end, text: translated[i] || c.text }));
}

const inFlight = new Map<string, Promise<DownloadResponse>>();

/** Downloads a SubtitleCat `.srt` file, or translates its `-orig.srt` on the fly when `sc:tx:<lang>:<url>` is used. */
export function downloadSubtitleCat(fileId: string, deps: Deps): Promise<DownloadResponse> {
  if (!fileId.startsWith(TX_PREFIX)) {
    const url = fileId.slice(SC_PREFIX.length);
    if (!isTrustedSubtitleCatUrl(url)) return Promise.resolve({ ok: false, error: 'Invalid SubtitleCat subtitle URL.' });
    return dedupeInFlight(inFlight, fileId, () => fetchTextCached(deps, `sc-file:${fileId}`, url, 'SubtitleCat'));
  }

  const rest = fileId.slice(TX_PREFIX.length);
  const sep = rest.indexOf(':');
  const targetLang = sep > 0 ? rest.slice(0, sep) : '';
  const origUrl = sep > 0 ? rest.slice(sep + 1) : '';
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/i.test(targetLang) || !isTrustedSubtitleCatUrl(origUrl)) {
    return Promise.resolve({ ok: false, error: 'Invalid SubtitleCat translation target.' });
  }

  return dedupeInFlight(inFlight, fileId, async () => {
    try {
      const cacheKey = `sc-file:${fileId}`;
      const cached = await cacheGet<string>(deps, cacheKey);
      if (cached !== undefined) return { ok: true, text: cached };

      const origRes = await fetchTimed(deps, origUrl, 'SubtitleCat');
      if (!origRes.ok) throw new Error(`SubtitleCat download failed (${origRes.status}).`);
      const origText = await origRes.text();
      const cues = parseSrt(origText);
      if (!cues.length) throw new Error('SubtitleCat sent an empty file.');

      const text = toSrt(await translateCues(cues, targetLang, deps));
      await cachePut(deps, cacheKey, text);
      return { ok: true, text };
    } catch (e) {
      return { ok: false, error: errorText(e) };
    }
  });
}
