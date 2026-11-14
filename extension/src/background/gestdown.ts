/** Key-free Gestdown (Addic7ed + SuperSubtitles proxy) client for TV series episodes. */
import { normalize, type RawCandidate, type Wanted } from '../core/rank.ts';
import type { DownloadResponse } from '../shared/bg-messages.ts';
import { baseLang } from '../shared/languages.ts';
import { SEARCH_MAX_AGE_MS, cacheGet, cachePut, dedupeInFlight, errorText, fetchTextCached, fetchTimed, type Deps } from './cache.ts';
import type { RawResult } from './opensubtitles.ts';

const API = 'https://api.gestdown.info';
export const GESTDOWN_PREFIX = 'gestdown:';

interface GestdownShow {
  id?: string;
  name?: string;
}

interface GestdownSubtitle {
  subtitleId?: string;
  version?: string;
  release?: string;
  completed?: boolean;
  hearingImpaired?: boolean;
  downloadCount?: number;
}

async function resolveShow(title: string, deps: Deps): Promise<string | undefined> {
  const normTitle = normalize(title);
  if (!normTitle) return undefined;
  const key = `gd-show:${normTitle}`;
  const cached = await cacheGet<string | null>(deps, key, SEARCH_MAX_AGE_MS);
  if (cached !== undefined) return cached ?? undefined;

  const res = await fetchTimed(deps, `${API}/shows/search/${encodeURIComponent(title.trim())}`, 'Gestdown');
  if (res.status === 404) {
    await cachePut(deps, key, null);
    return undefined;
  }
  if (!res.ok) throw new Error(`Gestdown show search failed (${res.status}).`);
  const data = (await res.json().catch(() => ({}))) as { shows?: GestdownShow[] };
  const exact = (data.shows ?? []).find((s) => s.id && s.name && normalize(s.name) === normTitle);
  const id = exact?.id ?? null;
  await cachePut(deps, key, id);
  return id ?? undefined;
}

/** Searches Gestdown for series episodes in any requested language. Returns empty for movies. */
export async function searchGestdown(wanted: Wanted, deps: Deps): Promise<RawResult> {
  if (wanted.season === undefined || wanted.number === undefined) return { ok: true, items: [] };
  try {
    const showId = await resolveShow(wanted.title, deps);
    if (!showId) return { ok: true, items: [] };

    const langs = [...new Set(wanted.languages.map(baseLang))];
    const perLang = await Promise.all(
      langs.map(async (lang): Promise<RawCandidate[]> => {
        const subKey = `gd-sub:${showId}:s${wanted.season}e${wanted.number}:${lang}`;
        let subs = await cacheGet<GestdownSubtitle[]>(deps, subKey, SEARCH_MAX_AGE_MS);
        if (!subs) {
          const url = `${API}/subtitles/get/${encodeURIComponent(showId)}/${wanted.season}/${wanted.number}/${encodeURIComponent(lang)}`;
          const res = await fetchTimed(deps, url, 'Gestdown');
          if (res.status === 404 || res.status === 423) return [];
          if (!res.ok) throw new Error(`Gestdown search failed (${res.status}).`);
          const data = (await res.json().catch(() => ({}))) as { matchingSubtitles?: GestdownSubtitle[] };
          subs = data.matchingSubtitles ?? [];
          if (subs.length) await cachePut(deps, subKey, subs);
        }
        const matchedLang = wanted.languages.find((r) => baseLang(r) === lang) ?? lang;
        return subs
          .filter((s) => s.subtitleId && s.completed !== false)
          .map((s) => ({
            fileId: `${GESTDOWN_PREFIX}${s.subtitleId}`,
            language: matchedLang,
            release: s.release || s.version || '',
            downloads: s.downloadCount,
            hearingImpaired: !!s.hearingImpaired,
            titleMatch: true,
            quotaLimited: false,
          }));
      }),
    );
    return { ok: true, items: perLang.flat() };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

const inFlight = new Map<string, Promise<DownloadResponse>>();

/** Downloads and caches a `.srt` file from a `gestdown:` fileId. */
export function downloadGestdown(fileId: string, deps: Deps): Promise<DownloadResponse> {
  const id = fileId.slice(GESTDOWN_PREFIX.length);
  if (!/^[\w-]+$/.test(id)) return Promise.resolve({ ok: false, error: 'Invalid Gestdown subtitle ID.' });
  const url = `${API}/subtitles/download/${encodeURIComponent(id)}`;
  return dedupeInFlight(inFlight, fileId, () => fetchTextCached(deps, `gd-file:${fileId}`, url, 'Gestdown'));
}
