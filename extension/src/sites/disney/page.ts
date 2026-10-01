// Disney+, page world. The HLS master playlist lists the subtitle renditions (WebVTT); the subtitle playlist and
// segments the player fetches show which rendition it shows; Disney's content API names the title.
// Assumptions to check on the real site (the notes below log what was read):
// - Playlists end in .m3u8 and segments in .vtt, and the player fetches them in the page (not in a worker),
//   with fetch or a text XHR, so the hook sees them.
// - Segments carry one X-TIMESTAMP-MAP (MPEGTS:900000,LOCAL:0) with cue times from the start of the programme,
//   and video.currentTime runs from 0 at that start (see core/hls.ts): the load note logs the first cue time.
//   Firefox's picture-in-picture code reads the time from Disney's player object, not the video: worth checking.
// - Titles come from DmcVideo (older API) or the explore API's playerExperience responses.
import { formatTime } from '../../core/cues.ts';
import { type Rendition, isMasterPlaylist, loadWebVtt, mediaSegments, subtitleRenditions } from '../../core/hls.ts';
import { parseTitle, toYear } from '../../core/title.ts';
import type { Track } from '../../page/messages.ts';
import type { Sniffed, Sniffer, TitleGuess } from '../types.ts';

const PLAYLIST = /\.m3u8(\?|#|$)/i;
const SEGMENT = /\.(web)?vtt(\?|#|$)/i;
/** Content API responses that name what plays. */
const CONTENT = /\/DmcVideo\/|\/playerExperience\//i;
/**
 * A subtitle playlist the player fetches is the one it shows, told this long (ms) after, unless another comes
 * sooner: then the player is loading them all, and the segments it fetches tell which one shows.
 */
const PRELOAD_MS = 2000;
/** "S1:E3", "T1:E3": an episode label. */
const EPISODE = /\p{L}\d+\s*:\s*\p{L}\d+/u;

const path = (url: string) => url.split(/[?#]/)[0];

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object';
/** `o[k0][k1]…`, or undefined. */
const dig = (o: unknown, ...keys: string[]) => keys.reduce<unknown>((v, k) => (isObject(v) ? v[k] : undefined), o);

/** The first object (depth first) that `match`es, given its key in the parent. */
function find(node: unknown, match: (o: Json, key: string) => boolean, key = ''): Json | undefined {
  if (!isObject(node)) return undefined;
  if (!Array.isArray(node) && match(node, key)) return node;
  for (const [k, v] of Object.entries(node)) {
    const found = find(v, match, Array.isArray(node) ? key : k);
    if (found) return found;
  }
  return undefined;
}

/** A rendition as a track: forced (FORCED=YES or a forced group), SDH ([CC] or its characteristics) or plain. */
export function toTrack(r: Rendition): Track {
  const sdh = /describes-music-and-sound/.test(r.characteristics) || /\[CC\]|\bSDH\b/i.test(r.name);
  const kind = r.forced || /forced/i.test(r.groupId) ? 'forced' : sdh ? 'sdh' : 'subtitle';
  return { url: r.url, language: r.language, name: r.name, kind, format: 'vtt' };
}

function guess(raw: unknown, episode: boolean, year?: unknown): TitleGuess | undefined {
  const parsed = typeof raw === 'string' ? parseTitle(raw) : undefined;
  if (!parsed) return undefined;
  if (episode) return { title: parsed.title, episode: true };
  const y = parsed.year ?? toYear(year);
  return y === undefined ? { title: parsed.title } : { title: parsed.title, year: y };
}

/**
 * What plays, from a content API response. DmcVideo: `programType` and `text.title.full.(program|series)`,
 * year in `releases`. playerExperience: `title`, and for an episode a `subtitle` like "S1:E3 Name" (assumption).
 */
export function contentTitle(json: unknown): TitleGuess | undefined {
  const dmc = find(json, (o) => typeof o.programType === 'string' && isObject(o.text));
  if (dmc) {
    const episode = /episode/i.test(String(dmc.programType));
    const full = dig(dmc, 'text', 'title', 'full');
    const raw = (episode && dig(full, 'series', 'default', 'content')) || dig(full, 'program', 'default', 'content');
    return guess(raw, episode, dig(dmc, 'releases', '0', 'releaseYear'));
  }
  const player = find(json, (o, key) => key === 'playerExperience' && typeof o.title === 'string');
  if (player) {
    const episode = EPISODE.test(String(player.subtitle ?? '')) || 'episodeNumber' in player || 'seasonNumber' in player;
    return guess(player.title, episode, player.releaseYear);
  }
  return undefined;
}

const describeTrack = (t: Track) => `${t.language} ${t.name}${t.kind === 'subtitle' ? '' : ` (${t.kind})`}`;
const describeTitle = (g: TitleGuess) => `${g.title}${g.year ? ` (${g.year})` : ''}${g.episode ? ', episode' : ''}`;

/** A Disney+ sniffer, with its own state. */
export function disneySniffer(): Sniffer {
  /** Subtitle renditions by playlist path, from the latest master playlist. */
  let renditions = new Map<string, Track>();
  /** Subtitle playlists the player fetched, by path: load() reuses them. */
  let playlists = new Map<string, string>();
  /** The rendition (track URL) of each segment path seen in those playlists. */
  let owners = new Map<string, string>();
  /** Loaded renditions by track URL, also while loading. */
  let loads = new Map<string, Promise<string>>();
  let used: string | undefined;
  /** The subtitle playlist (track URL) the player fetched last, and when. */
  let lastPlaylist: string | undefined;
  let lastPlaylistAt = -Infinity;
  /** Several fetched in a row, each within PRELOAD_MS of the last. */
  let preloading = false;
  /** Telling the last playlist, unless another comes first. */
  let pending: ReturnType<typeof setTimeout> | undefined;
  let loggedTitle: string | undefined;
  let report: (found: Sniffed) => void = () => {};

  /** `used`, when it is news. Forced renditions are never the one shown. */
  function show(track: Track): Sniffed | undefined {
    if (track.kind === 'forced' || track.url === used) return undefined;
    used = track.url;
    return { used: track.url };
  }

  function readMaster(url: string, body: string): Sniffed {
    const tracks = [...new Map(subtitleRenditions(body, url).map((r) => [r.url, toTrack(r)])).values()];
    if (!tracks.length) return { note: `Disney+ playlist without subtitles: ${path(url)}` };
    const paths = new Map(tracks.map((t) => [path(t.url), t]));
    // Another title (or another set of renditions): forget the last one's.
    if ([...paths.keys()].join() !== [...renditions.keys()].join()) {
      renditions = paths;
      playlists = new Map();
      owners = new Map();
      loads = new Map();
      used = undefined;
      lastPlaylist = undefined;
      lastPlaylistAt = -Infinity;
      preloading = false;
      clearTimeout(pending);
    }
    return { tracks, note: `Disney+ ${path(url)}: ${tracks.length} subtitle renditions: ${tracks.map(describeTrack).join(', ')}` };
  }

  /** The player fetched a subtitle playlist: it shows that rendition, unless it is fetching them all (see PRELOAD_MS). */
  function readMedia(url: string, body: string): undefined {
    const track = renditions.get(path(url));
    if (!track) return;
    playlists.set(path(url), body);
    for (const s of mediaSegments(body, url)) owners.set(path(s.url), track.url);
    if (track.kind === 'forced') return;
    const now = Date.now();
    if (now - lastPlaylistAt >= PRELOAD_MS) preloading = false;
    else if (track.url !== lastPlaylist) preloading = true;
    lastPlaylist = track.url;
    lastPlaylistAt = now;
    clearTimeout(pending);
    if (!preloading) {
      pending = setTimeout(() => {
        const found = show(track);
        if (found) report(found);
      }, PRELOAD_MS);
    }
  }

  /** The player fetched a subtitle segment: it shows that segment's rendition. */
  function readSegment(url: string): Sniffed | undefined {
    const owner = owners.get(path(url));
    const track = owner && renditions.get(path(owner));
    return track ? show(track) : undefined;
  }

  function readContent(url: string, body: string): Sniffed | undefined {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return undefined;
    }
    const title = contentTitle(json);
    if (!title) return { note: `Disney+ content without a title (${path(url)}); top-level keys: ${Object.keys(json ?? {}).join(', ')}` };
    const key = describeTitle(title);
    const note = key === loggedTitle ? undefined : `Disney+ title: ${key}, from ${path(url)}`;
    loggedTitle = key;
    return { title, note };
  }

  async function load(track: Track, fetchText: (url: string) => Promise<string>): Promise<string> {
    const v = await loadWebVtt(track.url, fetchText, { playlist: playlists.get(path(track.url)) });
    const breaks = v.discontinuities ? ` (${v.discontinuities} discontinuities)` : '';
    const first = v.first === undefined ? 'no cues' : `first at ${formatTime(v.first)}`;
    const check = v.first === undefined ? '' : `; Disney+'s own first line should show at video.currentTime ${v.first.toFixed(1)}`;
    report({ note: `Disney+ ${track.name}: ${v.segments} segments${breaks}, ${v.cues} cues, ${first} (X-TIMESTAMP-MAP ${v.map ?? 'none'})${check}` });
    return v.text;
  }

  return {
    wants: (url) => PLAYLIST.test(url) || SEGMENT.test(url) || CONTENT.test(url),
    read(url, body) {
      if (body.trimStart().startsWith('#EXTM3U')) return isMasterPlaylist(body) ? readMaster(url, body) : readMedia(url, body);
      if (SEGMENT.test(url)) return readSegment(url);
      return CONTENT.test(url) ? readContent(url, body) : undefined;
    },
    /** Once per rendition (again after a failure): the content script asks again when it times out. */
    load(track, fetchText) {
      let text = loads.get(track.url);
      if (!text) {
        const mine = (text = load(track, fetchText));
        loads.set(track.url, mine);
        mine.catch(() => loads.get(track.url) === mine && loads.delete(track.url));
      }
      return text;
    },
    start(found) {
      report = found;
    },
  };
}

export const sniffer: Sniffer = disneySniffer();
