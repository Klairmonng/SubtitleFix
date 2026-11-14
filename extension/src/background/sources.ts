/** Multi-source subtitle search and download across OpenSubtitles REST v1, OpenSubtitles v3, Gestdown, Subsunacs and SubtitleCat. */
import { scoreCandidates, type RawCandidate, type Wanted } from '../core/rank.ts';
import type { Candidate, DownloadResponse, FileId, SearchResponse } from '../shared/bg-messages.ts';
import { baseLang } from '../shared/languages.ts';
import { SEARCH_MAX_AGE_MS, cacheGet, cachePut, type Deps } from './cache.ts';
import { GESTDOWN_PREFIX, downloadGestdown, searchGestdown } from './gestdown.ts';
import { download as downloadOpenSubtitles, searchRaw as searchOpenSubtitlesRaw, type RawResult } from './opensubtitles.ts';
import { OS3_PREFIX, downloadOs3, searchOs3 } from './os3.ts';
import { SUNACS_PREFIX, downloadSubsunacs, searchSubsunacs } from './subsunacs.ts';
import { SC_PREFIX, downloadSubtitleCat, searchSubtitleCat } from './subtitlecat.ts';

/** Searches all available sources for `wanted`, merges and ranks results. Cached 7 days. */
export async function searchAll(wanted: Wanted, deps: Deps): Promise<SearchResponse> {
  const settings = await deps.loadSettings();
  const episode = wanted.season !== undefined && wanted.number !== undefined;
  const which = episode ? `s${wanted.season}e${wanted.number}` : (wanted.year ?? '');
  const mode = settings.apiKey ? 'os+free' : 'free';
  const key = `all-search-v5:${wanted.title.trim()}|${which}|${wanted.languages.join(',')}|${mode}`.toLowerCase();
  const cached = await cacheGet<Candidate[]>(deps, key, SEARCH_MAX_AGE_MS);
  if (cached) return { ok: true, candidates: cached };

  const tasks: Promise<RawResult>[] = [searchOs3(wanted, deps), searchSubtitleCat(wanted, deps)];
  if (wanted.languages.some((l) => baseLang(l) === 'bg')) tasks.push(searchSubsunacs(wanted, deps));
  if (episode) tasks.push(searchGestdown(wanted, deps));
  if (settings.apiKey) tasks.unshift(searchOpenSubtitlesRaw(wanted, deps));
  const results = await Promise.all(tasks);

  const items: RawCandidate[] = [];
  const errors: string[] = [];
  let anyOk = false;
  for (const r of results) {
    if (r.ok) {
      anyOk = true;
      items.push(...r.items);
    } else {
      errors.push(r.error);
    }
  }
  if (!anyOk) return { ok: false, error: errors.join(' ') };

  const candidates = scoreCandidates(items, wanted);
  if (candidates.length) await cachePut(deps, key, candidates);
  return { ok: true, candidates };
}

/** Downloads one subtitle from whichever source owns `fileId`. */
export function downloadAny(fileId: FileId, deps: Deps): Promise<DownloadResponse> {
  if (typeof fileId === 'number') return downloadOpenSubtitles(fileId, deps);
  if (fileId.startsWith(OS3_PREFIX)) return downloadOs3(fileId, deps);
  if (fileId.startsWith(GESTDOWN_PREFIX)) return downloadGestdown(fileId, deps);
  if (fileId.startsWith(SUNACS_PREFIX)) return downloadSubsunacs(fileId, deps);
  if (fileId.startsWith(SC_PREFIX)) return downloadSubtitleCat(fileId, deps);
  return Promise.resolve({ ok: false, error: 'Unknown subtitle source.' });
}
