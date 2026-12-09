/** Key-free OpenSubtitles v3 (Stremio) + Cinemeta IMDb lookup client: all languages, movies and series. */
import { normalize, type RawCandidate, type Wanted } from '../core/rank.ts';
import { toYear } from '../core/title.ts';
import type { DownloadResponse } from '../shared/bg-messages.ts';
import { matchRequestedLanguage } from '../shared/languages.ts';
import { SEARCH_MAX_AGE_MS, cacheGet, cachePut, dedupeInFlight, errorText, fetchTextCached, fetchTimed, type Deps } from './cache.ts';
import type { RawResult } from './opensubtitles.ts';

const CINEMETA = 'https://v3-cinemeta.strem.io/catalog';
const OS3 = 'https://opensubtitles-v3.strem.io/subtitles';
export const OS3_PREFIX = 'os3:';

interface Meta {
  id?: string;
  name?: string;
  releaseInfo?: string;
  year?: number | string;
}

interface Os3Subtitle {
  id?: string;
  url?: string;
  lang?: string;
  subtitleFileName?: string;
  movieReleaseName?: string;
  season?: number;
  episode?: number;
}

function isTrustedStremioUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && (u.hostname === 'strem.io' || u.hostname.endsWith('.strem.io'));
  } catch {
    return false;
  }
}

async function resolveImdb(wanted: Wanted, type: 'movie' | 'series', deps: Deps): Promise<{ id: string; year?: number } | undefined> {
  const normTitle = normalize(wanted.title);
  if (!normTitle) return undefined;
  const key = `os3-imdb:${type}:${normTitle}|${wanted.year ?? ''}`;
  const cached = await cacheGet<{ id: string; year?: number } | null>(deps, key, SEARCH_MAX_AGE_MS);
  if (cached !== undefined) return cached ?? undefined;

  const url = `${CINEMETA}/${type}/top/search=${encodeURIComponent(wanted.title.trim())}.json`;
  const res = await fetchTimed(deps, url, 'Cinemeta');
  if (!res.ok) throw new Error(`Cinemeta lookup failed (${res.status}).`);
  const data = (await res.json().catch(() => ({}))) as { metas?: Meta[] };
  const metas = (data.metas ?? []).filter((m) => m.id?.startsWith('tt') && m.name);

  const exact = metas.filter((m) => normalize(m.name!) === normTitle);
  const yearMatch = wanted.year ? exact.find((m) => toYear(m.releaseInfo ?? m.year) === wanted.year) : undefined;
  const chosen = yearMatch ?? exact[0] ?? metas.find((m) => normalize(m.name!).startsWith(normTitle));
  const out = chosen ? { id: chosen.id!, year: toYear(chosen.releaseInfo ?? chosen.year) } : null;
  await cachePut(deps, key, out);
  return out ?? undefined;
}

/** Searches OpenSubtitles v3 (key-free) for movies or series episodes across all requested languages. */
export async function searchOs3(wanted: Wanted, deps: Deps): Promise<RawResult> {
  try {
    const episode = wanted.season !== undefined && wanted.number !== undefined;
    const type = episode ? 'series' : 'movie';
    const media = await resolveImdb(wanted, type, deps);
    if (!media) return { ok: true, items: [] };

    const subKey = `os3-sub:${type}:${media.id}:${episode ? `s${wanted.season}e${wanted.number}` : ''}`;
    let subs = await cacheGet<Os3Subtitle[]>(deps, subKey, SEARCH_MAX_AGE_MS);
    if (!subs) {
      const suffix = episode ? `:${wanted.season}:${wanted.number}` : '';
      const res = await fetchTimed(deps, `${OS3}/${type}/${media.id}${suffix}.json`, 'OpenSubtitles v3');
      if (!res.ok) throw new Error(`OpenSubtitles v3 search failed (${res.status}).`);
      const data = (await res.json().catch(() => ({}))) as { subtitles?: Os3Subtitle[] };
      subs = data.subtitles ?? [];
      if (subs.length) await cachePut(deps, subKey, subs);
    }

    const items: RawCandidate[] = [];
    for (const s of subs) {
      if (!s.url || !s.lang || !isTrustedStremioUrl(s.url)) continue;
      if (episode && s.season && s.episode && (s.season !== wanted.season || s.episode !== wanted.number)) continue;
      const language = matchRequestedLanguage(s.lang, wanted.languages);
      if (!language) continue;
      items.push({
        fileId: `${OS3_PREFIX}${s.url}`,
        language,
        release: s.movieReleaseName || s.subtitleFileName || s.id || '',
        titleMatch: true,
        year: episode ? undefined : media.year,
        quotaLimited: false,
      });
    }
    return { ok: true, items };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

const inFlight = new Map<string, Promise<DownloadResponse>>();

/** Downloads and caches a UTF-8 SRT file from an `os3:` fileId. */
export function downloadOs3(fileId: string, deps: Deps): Promise<DownloadResponse> {
  const url = fileId.slice(OS3_PREFIX.length);
  if (!isTrustedStremioUrl(url)) return Promise.resolve({ ok: false, error: 'Invalid OpenSubtitles v3 subtitle URL.' });
  return dedupeInFlight(inFlight, fileId, () => fetchTextCached(deps, `os3-file:${fileId}`, url, 'OpenSubtitles v3'));
}
