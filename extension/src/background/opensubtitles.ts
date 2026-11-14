/** OpenSubtitles REST API v1 client: search, download, login, with a chrome.storage.local cache. */
import { normalize, rankCandidates, type OsSubtitle, type RawCandidate, type Wanted } from '../core/rank.ts';
import type { Candidate, DownloadResponse, LoginResponse, SearchResponse } from '../shared/bg-messages.ts';
import type { Settings } from '../shared/settings.ts';
import pkg from '../../package.json' with { type: 'json' };
import { SEARCH_MAX_AGE_MS, cacheGet, cachePut, dedupeInFlight, errorText, fetchTimed, type Deps } from './cache.ts';

export type { Deps };

const API = 'https://api.opensubtitles.com/api/v1';
const USER_AGENT = `SubFix v${pkg.version}`;
/** Like the desktop app: at most 2 result pages, 20 s per request. */
const MAX_PAGES = 2;
/** Storage key of the token + API host the last login gave. */
const LOGIN_KEY = 'os-login';
const NO_KEY = 'Add your OpenSubtitles API key in SubFix Settings first.';

// JSON bodies from the API.
type Body = Record<string, any>;

export type RawResult = { ok: true; items: RawCandidate[] } | { ok: false; error: string };

/** Fetches OpenSubtitles REST v1 items as RawCandidates (cached 7 days). */
export async function searchRaw(wanted: Wanted, deps: Deps): Promise<RawResult> {
  try {
    const episode = wanted.season !== undefined && wanted.number !== undefined;
    const which = episode ? `s${wanted.season}e${wanted.number}` : (wanted.year ?? '');
    const key = `os-raw:${wanted.title.trim()}|${which}|${wanted.languages.join(',')}`.toLowerCase();
    const cached = await cacheGet<RawCandidate[]>(deps, key, SEARCH_MAX_AGE_MS);
    if (cached) return { ok: true, items: cached };

    const settings = await deps.loadSettings();
    const items: OsSubtitle[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      // Keys sorted and values lowercase, as the API docs ask (else it answers with a redirect).
      const params = new URLSearchParams(
        [
          ['ai_translated', 'exclude'],
          ['episode_number', episode ? String(wanted.number) : ''],
          ['languages', wanted.languages.map((l) => l.toLowerCase()).sort().join(',')],
          ['page', String(page)],
          ['query', wanted.title.trim().toLowerCase()],
          ['season_number', episode ? String(wanted.season) : ''],
          ['type', episode ? 'episode' : 'movie'],
          ['year', wanted.year && !episode ? String(wanted.year) : ''],
        ].filter(([, value]) => value),
      );
      const { status, data } = await api(deps, settings, `/subtitles?${params}`);
      if (status !== 200) {
        if (page === 1) throw new Error(failure('search', status, data));
        break; // keep what the first page found
      }
      items.push(...((data.data ?? []) as OsSubtitle[]));
      if (page >= Number(data.total_pages ?? 0)) break;
    }

    const title = normalize(wanted.title);
    const raw: RawCandidate[] = [];
    for (const { attributes: a } of items) {
      const file = a.files?.length === 1 ? a.files[0] : undefined;
      if (!file || a.machine_translated || a.ai_translated) continue;
      const f = a.feature_details ?? {};
      if (episode && ((f.season_number ?? wanted.season) !== wanted.season || (f.episode_number ?? wanted.number) !== wanted.number)) continue;
      raw.push({
        fileId: file.file_id,
        language: a.language ?? '',
        release: a.release || file.file_name || '',
        downloads: a.download_count,
        trusted: a.from_trusted,
        hearingImpaired: a.hearing_impaired,
        titleMatch: (episode ? [f.parent_title] : [f.title, f.movie_name]).some((t) => t && normalize(t) === title),
        year: f.year,
        quotaLimited: true,
      });
    }
    if (raw.length) await cachePut(deps, key, raw);
    return { ok: true, items: raw };
  } catch (e) {
    return fail(e);
  }
}

/** Movie search by title (+ year), or episode search by series title, season and episode; ranked on metadata only, nothing is downloaded. Cached 7 days. */
export async function search(wanted: Wanted, deps: Deps): Promise<SearchResponse> {
  try {
    const episode = wanted.season !== undefined && wanted.number !== undefined;
    const which = episode ? `s${wanted.season}e${wanted.number}` : (wanted.year ?? '');
    const key = `os-search:${wanted.title.trim()}|${which}|${wanted.languages.join(',')}`.toLowerCase();
    const cached = await cacheGet<Candidate[]>(deps, key, SEARCH_MAX_AGE_MS);
    if (cached) return { ok: true, candidates: cached };

    const res = await searchRaw(wanted, deps);
    if (!res.ok) return res;
    // Re-score with rankCandidates semantics on RawCandidate -> Candidate.
    const candidates = rankCandidates(
      res.items.map((r) => ({
        attributes: {
          language: r.language,
          download_count: r.downloads,
          release: r.release,
          from_trusted: r.trusted,
          hearing_impaired: r.hearingImpaired,
          feature_details: r.titleMatch ? { title: wanted.title, parent_title: wanted.title, year: r.year } : { year: r.year },
          files: [{ file_id: Number(r.fileId) }],
        },
      })),
      wanted,
    );
    if (candidates.length) await cachePut(deps, key, candidates);
    return { ok: true, candidates };
  } catch (e) {
    return fail(e);
  }
}

/** Downloads in progress, so asking twice for one file sends one request. */
const inFlight = new Map<number, Promise<DownloadResponse>>();

/** One subtitle file's text. Kept forever per file, so fetching it again spends no quota. */
export function download(fileId: number, deps: Deps): Promise<DownloadResponse> {
  return dedupeInFlight(inFlight, fileId, () => fetchFile(fileId, deps));
}

async function fetchFile(fileId: number, deps: Deps): Promise<DownloadResponse> {
  // Appended to errors after an expired login was dropped.
  let relogin = '';
  try {
    const key = `os-file:${fileId}`;
    const cached = await cacheGet<string>(deps, key);
    if (cached !== undefined) return { ok: true, text: cached };

    const settings = await deps.loadSettings();
    const body = { file_id: fileId, sub_format: 'srt' };
    let { status, data } = await api(deps, settings, '/download', body, true);
    if (status === 401 && settings.token) {
      // Expired login: forget it and try once anonymously.
      relogin = ' Your OpenSubtitles login expired - log in again in Settings.';
      await deps.saveSettings({ token: '' });
      await deps.store.set({ [LOGIN_KEY]: null });
      ({ status, data } = await api(deps, { ...settings, token: '' }, '/download', body, true));
    }
    const message = String(data.message ?? '');
    const remaining = data.remaining == null ? undefined : Number(data.remaining);
    // Quota checks from the desktop app (finder.py), plus 406.
    if ((remaining ?? 0) < 0 || /allowed/i.test(message) || status === 406 || status === 407) {
      const reset = data.reset_time && !message.includes(data.reset_time) ? ` Resets in ${data.reset_time}.` : '';
      return { ok: false, quota: true, error: (message || 'OpenSubtitles daily download limit reached.') + reset + relogin };
    }
    if (status !== 200 || !data.link) throw new Error(failure('download', status, data));

    const file = await call(deps, String(data.link));
    if (!file.ok) throw new Error(`OpenSubtitles file download failed (${file.status}).`);
    const text = await file.text();
    if (!text.trim()) throw new Error('OpenSubtitles sent an empty file.');
    await cachePut(deps, key, text);
    return { ok: true, text, remaining };
  } catch (e) {
    return { ok: false, error: errorText(e) + relogin };
  }
}

/** Logs in (20 downloads a day instead of 5): saves the token and username, and the API host given. */
export async function login(username: string, password: string, deps: Deps): Promise<LoginResponse> {
  try {
    const settings = await deps.loadSettings();
    const { status, data } = await api(deps, settings, '/login', { username, password });
    if (status === 401) throw new Error('OpenSubtitles login failed - check the username and password.');
    if (status !== 200 || !data.token) throw new Error(failure('login', status, data));
    await deps.store.set({ [LOGIN_KEY]: { token: data.token, host: apiHost(data.base_url) } });
    await deps.saveSettings({ username, token: data.token });
    return { ok: true, allowedDownloads: data.user?.allowed_downloads };
  } catch (e) {
    return fail(e);
  }
}

/** The host in login's `base_url` if it is opensubtitles.com or a subdomain of it, else ''. */
function apiHost(baseUrl: unknown): string {
  try {
    const { hostname } = new URL(/^https?:\/\//.test(String(baseUrl)) ? String(baseUrl) : `https://${baseUrl}`);
    return hostname === 'opensubtitles.com' || hostname.endsWith('.opensubtitles.com') ? hostname : '';
  } catch {
    return '';
  }
}

/** One API request; `auth` sends the login token to the host that login gave. */
async function api(deps: Deps, settings: Settings, path: string, body?: object, auth = false) {
  if (!settings.apiKey) throw new Error(NO_KEY);
  const headers: Record<string, string> = {
    'Api-Key': settings.apiKey,
    'User-Agent': USER_AGENT,
    // Chrome's fetch drops User-Agent; the API also reads this one.
    'X-User-Agent': USER_AGENT,
    Accept: 'application/json',
  };
  let base = API;
  if (auth && settings.token) {
    headers.Authorization = `Bearer ${settings.token}`;
    const saved = (await deps.store.get(LOGIN_KEY))[LOGIN_KEY] as { token: string; host: string } | undefined;
    if (saved?.token === settings.token && saved.host) base = `https://${saved.host}/api/v1`;
  }
  if (body) headers['Content-Type'] = 'application/json';
  const res = await call(deps, base + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  const data: Body = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/** fetch with a timeout and a readable network error. */
function call(deps: Deps, url: string, init: RequestInit = {}): Promise<Response> {
  return fetchTimed(deps, url, 'OpenSubtitles', init);
}

function failure(what: string, status: number, data: Body): string {
  const detail = data.message || (Array.isArray(data.errors) ? data.errors.join(' ') : '');
  const hint = status === 403 ? ' Check the API key in Settings.' : '';
  return `OpenSubtitles ${what} failed (${status})${detail ? `: ${detail}` : '.'}${hint}`;
}

function fail(e: unknown): { ok: false; error: string } {
  return { ok: false, error: errorText(e) };
}
