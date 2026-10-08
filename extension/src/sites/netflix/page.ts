// Netflix, page world. The playback manifest (the track list) arrives MSL-encrypted, so it is read where the player
// parses the decrypted JSON: start() wraps JSON.parse (the idea comes from Subadub, MIT, github.com/rsimmons/subadub).
// The title comes from the metadata JSON the player fetches (`…/metadata?movieid=`), read from the network as usual.
// Shapes marked "Assumed" are from public knowledge of the current player, not checked on the real site from here:
// the `[SubFix] Netflix …` console lines show what the real site sends.
//
// Netflix's subtitle URLs are all `https://<cdn>/?o=…`: their paths say nothing, and a refreshed manifest may move
// a track to another CDN. So listed tracks get a stable id URL (`netflix-track:<movie>/<track>`, see trackUrl),
// load() maps it to the real URLs, and this sniffer reports `used` itself: when the player fetches one of a track's
// URLs, or when Netflix's player API names the track it shows.
//
// We don't add a subtitle profile to the manifest request (Subadub adds WebVTT by wrapping JSON.stringify):
// Netflix in desktop browsers already lists TTML text profiles (dfxp-ls-sdh, imsc1.1), which parseSubtitles reads.
// Assumed: some languages (e.g. CJK) are image-only there; they are skipped, and another track is the reference.
import { episodeCode, parseTitle, seriesGuess, toYear } from '../../core/title.ts';
import type { Track } from '../../page/messages.ts';
import type { Sniffed, Sniffer, TitleGuess } from '../types.ts';

/** Assumed: the metadata the player fetches for the title it plays, e.g. `/nq/website/memberapi/<build>/metadata?movieid=81234567`. */
const METADATA = /\/metadata\?(?:[^#]*&)?movieid=\d/i;
/** Text profiles we can parse, best first (assumed names, as keys of `ttDownloadables`). */
const PROFILES = ['webvtt-lssdh-ios8', 'dfxp-ls-sdh', 'simplesdh', 'imsc1.1'];
/** Other profile names that still look like text subtitles; image ones (`nflx-cmisc`) and trick-play images never are. */
const TEXT_PROFILE = /vtt|dfxp|ttml|imsc|sdh/i;
const IMAGE_PROFILE = /cmisc|image|bif/i;
/** Manifests kept: the player prefetches some for titles that aren't playing (e.g. the next episode). */
const KEEP = 8;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);

/** Assumed manifest shape: `{result: {movieId, timedtexttracks: [...]}}` once decrypted. */
export interface Manifest {
  movieId: string | number;
  timedtexttracks: unknown[];
}

/** One listed track, with what it takes to load it and to tell when the player uses it. */
interface Entry {
  track: Track;
  /** Text-profile URLs, best profile first: tried in order by load(). */
  load: string[];
  /** Every URL of the track, image profiles too: the player fetching any of them shows this track. */
  seen: string[];
  /** Netflix's ids of the track, as its player API may name it. */
  ids: string[];
}

export interface Listing {
  movieId: string;
  /** By track URL, in the manifest's order. */
  entries: Map<string, Entry>;
  /** Tracks left out and why, for the console. */
  skipped: string[];
}

/** What the page shows: the movie on `/watch/<id>` (or the player's), the track Netflix's player API says it shows. */
export interface Playing {
  movieId?: string;
  /** Assumed: `{trackId, bcp47, trackType, isForcedNarrative, isNoneTrack}` from `getTimedTextTrack()`. */
  shown?: unknown;
  /** Netflix's player API answered. */
  api?: boolean;
}

/** The manifest in a parsed JSON value: an object with `timedtexttracks` and `movieId`, at most two levels down. */
export function findManifest(value: unknown, depth = 2): Manifest | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const o = value as Json;
  if (Array.isArray(o.timedtexttracks) && (typeof o.movieId === 'number' || typeof o.movieId === 'string')) return o as unknown as Manifest;
  if (depth === 0) return undefined;
  // Bounded: JSON.parse sees every JSON the page reads, some of it large.
  let n = 0;
  for (const k in o) {
    if (++n > 64) break;
    const found = findManifest(o[k], depth - 1);
    if (found) return found;
  }
  return undefined;
}

/** Download URLs of one `ttDownloadables` entry: `urls: [{url}]` (assumed newer) or `downloadUrls: {cdnId: url}` (older). */
export function downloadUrls(d: unknown): string[] {
  if (!isObject(d)) return [];
  const raw =
    Array.isArray(d.urls) ? d.urls.map((u) => (isObject(u) ? u.url : u))
    : isObject(d.downloadUrls) ? Object.values(d.downloadUrls)
    : [];
  return raw.filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u));
}

const rank = (profile: string) => (PROFILES.includes(profile) ? PROFILES.indexOf(profile) : PROFILES.length);
const isText = (profile: string, d: Json) => d.isImage !== true && !IMAGE_PROFILE.test(profile) && (PROFILES.includes(profile) || TEXT_PROFILE.test(profile));

/** A listed track's URL: stable across manifest refreshes, never a real request (see the top of this file). */
export const trackUrl = (movieId: string, trackId: string) => `netflix-track:${movieId}/${encodeURIComponent(trackId)}`;

function kindOf(t: Json): string {
  if (t.isForcedNarrative === true) return 'forced';
  return /assistive|closedcaptions/i.test(`${t.trackType} ${t.rawTrackType}`) ? 'cc' : 'subtitle';
}

/** The track's label as Netflix's menu shows it, roughly: "English [CC]". */
function nameOf(t: Json, language: string, kind: string): string {
  const base = typeof t.languageDescription === 'string' && t.languageDescription ? t.languageDescription : language;
  if (kind === 'cc' && !/\bCC\b|SDH/i.test(base)) return `${base} [CC]`;
  if (kind === 'forced' && !/forced/i.test(base)) return `${base} (forced)`;
  return base;
}

/** One `timedtexttracks` entry as a listed track, or why it is left out. */
function entryOf(movieId: string, t: Json, index: number): Entry | string {
  const language = typeof t.language === 'string' && t.language ? t.language : '?';
  if (t.isNoneTrack === true) return 'off';
  const downloads = isObject(t.ttDownloadables) ? Object.entries(t.ttDownloadables).filter((e): e is [string, Json] => isObject(e[1])) : [];
  if (!downloads.length) return `${language} (no downloads)`;
  const text = downloads.filter(([p, d]) => isText(p, d) && downloadUrls(d).length).sort(([a], [b]) => rank(a) - rank(b));
  if (!text.length) return `${language} (${downloads.map(([p]) => p).join('/')} only)`;
  const kind = kindOf(t);
  const ids = [t.new_track_id, t.id, t.trackId].filter((v) => typeof v === 'string' || typeof v === 'number').map(String);
  return {
    track: {
      url: trackUrl(movieId, ids[0] ?? `${language}-${kind}-${index}`),
      language,
      name: nameOf(t, language, kind),
      kind,
      format: text[0][0],
    },
    load: text.flatMap(([, d]) => downloadUrls(d)),
    seen: downloads.flatMap(([, d]) => downloadUrls(d)),
    ids,
  };
}

/** The tracks a manifest lists that we can read. */
export function listingOf(m: Manifest): Listing {
  const movieId = String(m.movieId);
  const entries = new Map<string, Entry>();
  const skipped: string[] = [];
  list(m.timedtexttracks).forEach((t, i) => {
    const e = entryOf(movieId, t, i);
    if (typeof e === 'string') skipped.push(e);
    else if (!entries.has(e.track.url)) entries.set(e.track.url, e);
  });
  return { movieId, entries, skipped };
}

/** The listed track Netflix's player API says it shows, by id, else by language and kind. */
export function shownTrack(listing: Listing, shown: unknown): string | undefined {
  if (!isObject(shown) || shown.isNoneTrack === true) return undefined;
  const entries = [...listing.entries.values()];
  const id = shown.trackId === undefined ? undefined : String(shown.trackId);
  const byId = id && entries.find((e) => e.ids.includes(id));
  if (byId) return byId.track.url;
  const kind = kindOf(shown);
  return entries.find((e) => e.track.language === shown.bcp47 && e.track.kind === kind)?.track.url;
}

export interface Metadata {
  id: string;
  /** The video's ids: the film, or the show, its current episode and every episode listed. */
  ids: string[];
  /** What plays: the film, or the show at its current episode. */
  guess: TitleGuess;
  /** A show's episodes by id: season and episode number. */
  episodes: Map<string, { season: unknown; number: unknown }>;
  note: string;
}

/** The title for movie `id`: for a show, at that episode. */
export const titleFor = (meta: Metadata, id: string): TitleGuess => {
  const episode = meta.episodes.get(id);
  return episode ? seriesGuess(meta.guess.title, episode.season, episode.number) : meta.guess;
};

/**
 * Assumed metadata shape: `{video: {id, title, type: 'movie' | 'show', year, currentEpisode,
 * seasons: [{seq, episodes: [{id, episodeId, seq}]}]}}`.
 */
export function readMetadata(json: unknown): Metadata | undefined {
  const video = isObject(json) ? json.video : undefined;
  if (!isObject(video) || typeof video.title !== 'string') return undefined;
  const parsed = parseTitle(video.title);
  if (!parsed) return undefined;
  const show = /show|series/i.test(String(video.type));
  const isId = (v: unknown) => typeof v === 'string' || typeof v === 'number';
  const numbers = new Map<string, { season: unknown; number: unknown }>();
  for (const s of list(video.seasons)) for (const e of list(s.episodes)) for (const id of [e.id, e.episodeId].filter(isId)) numbers.set(String(id), { season: s.seq, number: e.seq });
  const ids = [video.id, video.currentEpisode, ...numbers.keys()].filter(isId).map(String);
  const year = parsed.year ?? toYear(video.year ?? video.releaseYear);
  const current = numbers.get(String(video.currentEpisode));
  const guess: TitleGuess =
    show ? seriesGuess(parsed.title, current?.season, current?.number)
    : year === undefined ? { title: parsed.title }
    : { title: parsed.title, year };
  const extra = show ? ` currentEpisode=${video.currentEpisode} episodes=${numbers.size}` : '';
  return {
    id: String(video.id),
    ids: [...new Set(ids)],
    guess,
    episodes: numbers,
    note: `Netflix metadata: id=${video.id} type=${video.type} title=${video.title} year=${video.year ?? video.releaseYear}${extra}`,
  };
}

const titleText = (g: TitleGuess) =>
  `${g.title}${g.year ? ` (${g.year})` : ''}${g.episode ? `, series${g.season && g.number ? ` ${episodeCode(g.season, g.number)}` : ''}` : ''}`;

/** One console line per track list. */
function describe(l: Listing, meta: Metadata | undefined, api: boolean | undefined): string {
  const tracks = [...l.entries.values()].map(({ track: t, load }) => `${t.language} "${t.name}" ${t.kind} ${t.format} (${load.length} URLs)`);
  return [
    `Netflix manifest ${l.movieId}: ${tracks.length} text tracks: ${tracks.join(', ')}`,
    l.skipped.length ? `skipped: ${l.skipped.join(', ')}` : '',
    `title: ${meta ? titleText(titleFor(meta, l.movieId)) : 'no metadata for it yet'}`,
    `player API: ${api ? 'yes' : 'not yet'}`,
  ].filter(Boolean).join('; ');
}

/** Same movie again (a refresh, or more tracks hydrated): keep the listed tracks, take fresh URLs and new tracks. */
function merge(old: Listing, fresh: Listing): Listing {
  for (const [url, e] of fresh.entries) old.entries.set(url, e);
  return { ...old, skipped: fresh.skipped };
}

/** The Netflix sniffer, its state fresh (tests make one each). `parsed` and `check` are what start() feeds from the page. */
export function createSniffer() {
  /** By movie id, oldest first. */
  const listings = new Map<string, Listing>();
  const metadata: Metadata[] = [];
  /** Real URL → the listed track (and its movie) it belongs to. */
  const byUrl = new Map<string, { movieId: string; url: string }>();
  /** Listed track the player fetched last, per movie. */
  const fetched = new Map<string, string>();
  /** Manifests parsed since the last check. */
  let fresh: string[] = [];
  const logged = new Set<string>();
  /** The movie playing at the last check (none off /watch), and the one whose title was reported last. */
  let playingId: string | undefined;
  let titled: string | undefined;
  /** The movie whose tracks were reported last, and its track reported as shown. */
  let current: string | undefined;
  let used: string | undefined;

  /** The latest metadata naming this movie (a film, or an episode of the show). */
  const metadataFor = (movieId: string) => [...metadata].reverse().find((m) => m.ids.includes(movieId));

  function index() {
    byUrl.clear();
    for (const l of listings.values()) for (const e of l.entries.values()) for (const u of e.seen) byUrl.set(u, { movieId: l.movieId, url: e.track.url });
  }

  /** Keeps the manifest in a parsed JSON value; true if there was one. */
  function parsed(value: unknown): boolean {
    const m = findManifest(value);
    if (!m) return false;
    const l = listingOf(m);
    const old = listings.get(l.movieId);
    listings.delete(l.movieId);
    listings.set(l.movieId, old ? merge(old, l) : l);
    for (const id of listings.keys()) if (listings.size > KEEP && id !== current) listings.delete(id);
    index();
    fresh.push(l.movieId);
    return true;
  }

  /** What to report now: the playing movie's title and tracks (once per movie), and the track shown when that changes. */
  function check(now: Playing): Sniffed | undefined {
    const id = (playingId = now.movieId);
    const seen = fresh;
    fresh = [];
    if (!id) return undefined;
    const l = listings.get(id);
    const meta = metadataFor(id);
    const out: Sniffed = {};
    const notes: string[] = [];
    if (meta && id !== titled) {
      titled = id;
      out.title = titleFor(meta, id);
    }
    if (l?.entries.size && id !== current) {
      // Reported once per movie: main.ts takes a different list for a new title.
      current = id;
      used = fetched.get(id);
      out.tracks = [...l.entries.values()].map((e) => e.track);
      if (used) out.used = used;
      notes.push(describe(l, meta, now.api));
    } else if (now.api && !logged.has('api')) {
      notes.push('Netflix player API answers: it names the track shown.');
    }
    if (now.api) logged.add('api');
    const others = seen.filter((m) => m !== id && !logged.has(`manifest ${m}`));
    for (const m of others) logged.add(`manifest ${m}`);
    if (others.length) notes.push(`Netflix manifest ${others.join(', ')} is not the title playing (${id}): kept for later.`);
    if (notes.length) out.note = notes.join(' | ');
    const shown = l && id === current ? shownTrack(l, now.shown) : undefined;
    if (shown && shown !== used) out.used = used = shown;
    return Object.keys(out).length ? out : undefined;
  }

  const sniffer: Sniffer = {
    wants: (url) => METADATA.test(url) || byUrl.has(url),
    read(url, body) {
      const hit = byUrl.get(url);
      if (hit) {
        // The player fetched a listed track: it shows it. The body is not kept.
        fetched.set(hit.movieId, hit.url);
        if (hit.movieId !== current || hit.url === used) return undefined;
        return { used: (used = hit.url) };
      }
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        return undefined;
      }
      const meta = readMetadata(json);
      if (!meta) return { note: `Netflix metadata without a video title (${url.split('?')[0]}); top-level keys: ${Object.keys(json ?? {}).join(', ')}` };
      metadata.push(meta);
      if (metadata.length > KEEP) metadata.shift();
      const note = logged.has(`metadata ${meta.id}`) ? undefined : meta.note;
      logged.add(`metadata ${meta.id}`);
      // Metadata of another title (what plays next, or a title on the browse page) waits until that title plays.
      if (playingId === undefined || !meta.ids.includes(playingId)) return note ? { note } : undefined;
      titled = playingId;
      return { title: titleFor(meta, playingId), note };
    },
    async load(track, fetchText) {
      const entry = [...listings.values()].map((l) => l.entries.get(track.url)).find((e) => e !== undefined);
      if (!entry) throw new Error('track no longer listed');
      let error: unknown;
      for (const u of entry.load) {
        try {
          return await fetchText(u);
        } catch (e) {
          error = e;
        }
      }
      throw error;
    },
    start(report) {
      const tick = () => {
        try {
          const found = check(playing());
          if (found) report(found);
        } catch (e) {
          console.log(`[SubFix] Netflix: ${e}`);
        }
      };
      const parse = JSON.parse;
      JSON.parse = function (...args: Parameters<typeof JSON.parse>) {
        const value = parse.apply(JSON, args);
        try {
          // Reported a tick later, outside the player's own call.
          if (parsed(value)) setTimeout(tick);
        } catch {
          // Never break the page's own parsing.
        }
        return value;
      } as typeof JSON.parse;
      // Notices navigation (/watch/<id> of a prefetched manifest) and a change of the track shown.
      setInterval(tick, 1000);
    },
  };
  return { ...sniffer, parsed, check };
}

/** Assumed (unofficial, used by many extensions): `netflix.appContext.state.playerApp.getAPI().videoPlayer`. */
interface PlayerApi {
  getAllPlayerSessionIds(): string[];
  getVideoPlayerBySessionId(id: string): { getMovieId?(): unknown; getTimedTextTrack?(): unknown } | undefined;
}

/** Page world: the movie on `/watch/<id>` (the player's, if its API answers) and the track it shows. */
function playing(): Playing {
  const fromUrl = location.pathname.match(/\/watch\/(\d+)/)?.[1];
  if (!fromUrl) return {};
  try {
    const nf = (window as unknown as { netflix?: { appContext?: { state?: { playerApp?: { getAPI?(): { videoPlayer?: PlayerApi } } } } } }).netflix;
    const api = nf?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
    const sessions = api?.getAllPlayerSessionIds() ?? [];
    // Assumed: the film's session id starts with "watch"; previews have others.
    const session = sessions.find((s) => /^watch/i.test(s)) ?? sessions[0];
    const player = session === undefined ? undefined : api?.getVideoPlayerBySessionId(session);
    if (player) {
      const movieId = player.getMovieId?.();
      return { movieId: movieId === undefined || movieId === null ? fromUrl : String(movieId), shown: player.getTimedTextTrack?.(), api: true };
    }
  } catch {
    // The API changed or isn't ready: the URL still names the movie.
  }
  return { movieId: fromUrl };
}

export const sniffer: Sniffer = createSniffer();
