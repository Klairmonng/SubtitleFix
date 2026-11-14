/** Key-free Bulgarian-only subsunacs.net client: resolves packs/releases and fetches individual SRT/VTT entries via getentry.php. */
import { matchesTitlePrefix, releaseMatchesEpisode, type RawCandidate, type Wanted } from '../core/rank.ts';
import type { DownloadResponse } from '../shared/bg-messages.ts';
import { baseLang } from '../shared/languages.ts';
import { SEARCH_MAX_AGE_MS, cacheGet, cachePut, dedupeInFlight, errorText, fetchTimed, type Deps } from './cache.ts';
import type { RawResult } from './opensubtitles.ts';

const ORIGIN = 'https://subsunacs.net';
export const SUNACS_PREFIX = 'sunacs:';
const MAX_INFO_PAGES = 3;
const SUB_EXT = /\.(?:srt|vtt)$/i;
const GETENTRY_PATH = /^\/getentry\.php\?id=\d+&ei=\d+$/;

const ENTITY_MAP: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#039': "'", nbsp: ' ' };
const decodeEntities = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#0*39);/gi, (_, k) => ENTITY_MAP[k.toLowerCase()] ?? ' ');
const pad2 = (n: number) => String(n).padStart(2, '0');

function decodeHtml(buf: ArrayBuffer): string {
  return new TextDecoder('windows-1251').decode(buf);
}

function decodeSubtitleBytes(buf: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1251').decode(buf);
  }
}

interface SearchHit {
  infoUrl: string;
  title: string;
  year?: number;
  releaseNote?: string;
}

/** True when a pack/row title covers `(season, number)` (single episode, `SxEE - SxEE` pack, or season-1 `001 - 050` pack). */
function rowMatchesEpisode(title: string, season: number, number: number, wantedTitle: string): boolean {
  if (!matchesTitlePrefix(title, wantedTitle)) return false;
  const sxeRange = /(\d{1,2})x(\d{1,3})\s*-\s*(\d{1,2})x(\d{1,3})/i.exec(title);
  if (sxeRange) {
    const [, s1, e1, s2, e2] = sxeRange.map(Number);
    const target = season * 10000 + number;
    return target >= s1 * 10000 + e1 && target <= s2 * 10000 + e2;
  }
  const bare = title.replace(/^(?:\[[^\]]*\]|\([^)]*\)|[._\s-])+/g, '');
  const numRange = /(\d{1,4})\s*-\s*(\d{1,4})(?!\d)/.exec(bare);
  if (season === 1 && numRange && !/\d+x\d+|s\d+e\d+/i.test(bare)) {
    const a = Number(numRange[1]);
    const b = Number(numRange[2]);
    return number >= Math.min(a, b) && number <= Math.max(a, b);
  }
  return releaseMatchesEpisode(title, season, number, wantedTitle);
}

function parseSearchHits(html: string, wanted: Wanted): SearchHit[] {
  const episode = wanted.season !== undefined && wanted.number !== undefined;
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  // Quoted attributes on subsunacs.net (e.g. title="<b>...</b>") contain nested '>' characters.
  const linkRe =
    /<a\s+href=["'](\/subtitles\/[^"']+\/)["']((?:[^>"']|"[^"]*"|'[^']*')*)>([^<]+)<\/a>(?:(?:&nbsp;|\s)*<span[^>]*class=["']smGray["'][^>]*>(?:&nbsp;|\s)*\((\d{4})\)<\/span>)?/gi;

  for (const m of html.matchAll(linkRe)) {
    const [, path, attrs, rawTitle, rawYear] = m;
    if (seen.has(path)) continue;
    seen.add(path);
    const title = decodeEntities(rawTitle).trim();
    if (!title) continue;
    if (episode ? !rowMatchesEpisode(title, wanted.season!, wanted.number!, wanted.title) : !matchesTitlePrefix(title, wanted.title)) continue;
    const year = rawYear ? Number(rawYear) : undefined;
    if (!episode && wanted.year && year && Math.abs(year - wanted.year) > 1) continue;
    const tooltip = /title=["']([^"']*)["']/i.exec(attrs)?.[1];
    const tipText = tooltip ? decodeEntities(tooltip).replace(/<[^>]+>/g, ' ') : '';
    const rel = /За(?:\s+релийз)?:\s*([^\n<]+)/i.exec(tipText)?.[1]?.trim();
    hits.push({ infoUrl: `${ORIGIN}${path}!`, title, year, releaseNote: rel });
  }
  return hits;
}

function parseEntries(html: string): { path: string; name: string }[] {
  const out: { path: string; name: string }[] = [];
  for (const m of html.matchAll(/href=["'](\/getentry\.php\?id=\d+&ei=\d+)["'][^>]*>([^<]+)<\/a>/gi)) {
    const path = decodeEntities(m[1]);
    const name = decodeEntities(m[2]).trim();
    if (GETENTRY_PATH.test(path) && SUB_EXT.test(name)) out.push({ path, name });
  }
  return out;
}

async function queryRows(query: string, wanted: Wanted, deps: Deps): Promise<SearchHit[]> {
  const params = new URLSearchParams({ m: query, l: '0', t: 'Submit' });
  if (wanted.year && wanted.season === undefined) params.set('y', String(wanted.year));
  const res = await fetchTimed(deps, `${ORIGIN}/search.php?${params}`, 'Subsunacs');
  if (!res.ok) throw new Error(`Subsunacs search failed (${res.status}).`);
  return parseSearchHits(decodeHtml(await res.arrayBuffer()), wanted);
}

/** Searches subsunacs.net when Bulgarian is among `wanted.languages`. */
export async function searchSubsunacs(wanted: Wanted, deps: Deps): Promise<RawResult> {
  const bgLang = wanted.languages.find((l) => baseLang(l) === 'bg');
  if (!bgLang) return { ok: true, items: [] };
  try {
    const episode = wanted.season !== undefined && wanted.number !== undefined;
    const baseTitle = wanted.title.trim();
    if (!baseTitle) return { ok: true, items: [] };

    const key = `sunacs-raw:${baseTitle}|${episode ? `s${wanted.season}e${wanted.number}` : (wanted.year ?? '')}|${bgLang}`.toLowerCase();
    const cached = await cacheGet<RawCandidate[]>(deps, key, SEARCH_MAX_AGE_MS);
    if (cached) return { ok: true, items: cached };

    let hits = episode
      ? await queryRows(`${baseTitle} ${pad2(wanted.season!)}x${pad2(wanted.number!)}`, wanted, deps)
      : await queryRows(baseTitle, wanted, deps);
    // Anime / multi-episode packs ("Naruto - 001 - 050") do not match "01x01": fall back to title search.
    if (episode && !hits.length) hits = await queryRows(baseTitle, wanted, deps);
    if (!hits.length) return { ok: true, items: [] };

    const perHit = await Promise.all(
      hits.slice(0, MAX_INFO_PAGES).map(async (hit): Promise<RawCandidate[]> => {
        const res = await fetchTimed(deps, hit.infoUrl, 'Subsunacs');
        if (!res.ok) return [];
        const entries = parseEntries(decodeHtml(await res.arrayBuffer()));
        const matched = episode
          ? entries.filter((e) => releaseMatchesEpisode(e.name, wanted.season!, wanted.number!, wanted.title))
          : entries;
        return matched.map((e) => ({
          fileId: `${SUNACS_PREFIX}${e.path}`,
          language: bgLang,
          release: e.name.replace(SUB_EXT, '') || hit.releaseNote || hit.title,
          titleMatch: true,
          year: episode ? undefined : hit.year,
          quotaLimited: false,
          machineTranslated: false,
        }));
      }),
    );

    const items = perHit.flat();
    if (items.length) await cachePut(deps, key, items);
    return { ok: true, items };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

const inFlight = new Map<string, Promise<DownloadResponse>>();

/** Downloads and decodes (UTF-8 / Windows-1251) a single subtitle entry from subsunacs.net, cached forever. */
export function downloadSubsunacs(fileId: string, deps: Deps): Promise<DownloadResponse> {
  const path = fileId.slice(SUNACS_PREFIX.length);
  if (!GETENTRY_PATH.test(path)) return Promise.resolve({ ok: false, error: 'Invalid Subsunacs subtitle ID.' });

  return dedupeInFlight(inFlight, fileId, async () => {
    try {
      const cacheKey = `sunacs-file:${fileId}`;
      const cached = await cacheGet<string>(deps, cacheKey);
      if (cached !== undefined) return { ok: true, text: cached };

      const res = await fetchTimed(deps, `${ORIGIN}${path}`, 'Subsunacs');
      if (!res.ok) throw new Error(`Subsunacs download failed (${res.status}).`);
      const text = decodeSubtitleBytes(await res.arrayBuffer());
      if (!text.trim()) throw new Error('Subsunacs sent an empty file.');
      await cachePut(deps, cacheKey, text);
      return { ok: true, text };
    } catch (e) {
      return { ok: false, error: errorText(e) };
    }
  });
}
