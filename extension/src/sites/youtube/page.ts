// YouTube, page world. The player response lists the caption tracks and names the video. The caption text comes
// from the player's own /api/timedtext requests: fetching a track's baseUrl ourselves can come back empty, as
// YouTube now wants a proof-of-origin token (`pot`) that only the player has.
//
// Assumptions about the real player, checked against a mock only (tune with the `[SubFix] YouTube …` lines):
// - The first video's player response is window.ytInitialPlayerResponse; in-app navigation fetches the next one
//   from /youtubei/v1/player and fires `yt-navigate-finish` on the document once the URL shows the new video.
// - Thumbnail previews and ads fetch player responses of other videos: only the video in the page URL counts.
// - captionTracks[].baseUrl is /api/timedtext?v=…&lang=…, plus kind=asr when auto-generated and name=… for a
//   named track. The player's request keeps those and adds fmt (json3 on the web), pot, and tlang when it
//   auto-translates (same timing as the source track).
import { type Cue, formatTime } from '../../core/cues.ts';
import { parseTitle } from '../../core/title.ts';
import { type XmlElement, parseXml } from '../../core/xml.ts';
import type { Track } from '../../page/messages.ts';
import type { Sniffed, Sniffer, TitleGuess } from '../types.ts';

const ORIGIN = 'https://www.youtube.com';
const PLAYER = /\/youtubei\/v1\/player(\?|$)/;
const TIMEDTEXT = /\/api\/timedtext(\?|$)/;
const AUTO = 'auto-generated';
const CAPTIONS_OFF = 'Turn on YouTube’s captions once so SubFix can read them';

interface Text {
  simpleText?: string;
  runs?: { text?: string }[];
}

interface CaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  name?: Text;
  /** "asr": auto-generated. */
  kind?: string;
  vssId?: string;
}

interface PlayerResponse {
  videoDetails?: { videoId?: unknown; title?: unknown; lengthSeconds?: unknown };
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: unknown } };
}

/** What SubFix keeps of a player response. */
interface Video {
  id: string;
  title: string;
  /** Seconds, as YouTube gives it. */
  length: string;
  captions: CaptionTrack[];
}

/** The video a player response is for, or undefined when it names none. */
function videoOf(response: unknown): Video | undefined {
  const r = response as PlayerResponse | null | undefined;
  const id = r?.videoDetails?.videoId;
  if (typeof id !== 'string' || !id) return undefined;
  const captions = r?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  return {
    id,
    title: String(r?.videoDetails?.title ?? ''),
    length: String(r?.videoDetails?.lengthSeconds ?? '?'),
    captions: Array.isArray(captions) ? captions : [],
  };
}

/** The video id in a YouTube page URL: /watch?v=…, /embed/…, /shorts/… or /live/…. */
export function videoIdIn(href: string): string | undefined {
  const u = new URL(href, ORIGIN);
  if (u.pathname === '/watch') return u.searchParams.get('v') ?? undefined;
  return u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]+)/)?.[1];
}

/** "Fall (2022) | Full Movie", "Fall - Full Movie HD", "Fall (Full Movie)": what channels add to a film's name. */
const FULL_MOVIE = /\s*(?:[|\-–—:]\s*|[(\[]\s*)(?:(?:free|full|complete)\s+)+(?:length\s+)?(?:hd\s+)?movie\b.*$/i;

/** A video title for searching. The year only comes from the title itself: upload dates aren't film years. */
export function videoTitle(raw: string): TitleGuess | undefined {
  return parseTitle(raw.replace(FULL_MOVIE, ''));
}

// --- Tracks: listed under their own URL path, matched to the player's requests by key ----------------------

/** A track's key, like YouTube's vssId: `<video>/.en`, `<video>/a.en` (auto-generated), `<video>/.en.CC` (named). */
const keyOf = (video: string, lang: string, auto: boolean, name: string | null) =>
  `${video}/${auto ? 'a' : ''}.${lang}${name ? `.${name}` : ''}`;

/** The key of the track a timedtext URL asks for, or undefined when it names no video and language. */
function requestKey(url: string): string | undefined {
  const q = new URL(url, ORIGIN).searchParams;
  const video = q.get('v');
  const lang = q.get('lang');
  return video && lang ? keyOf(video, lang, q.get('kind') === 'asr', q.get('name')) : undefined;
}

/**
 * The URL a track is listed under: its baseUrl with the key added to the path. Track lists are told apart by URL
 * path, and every timedtext URL has the same one.
 */
function listedUrl(baseUrl: string, key: string): string {
  const u = new URL(baseUrl, ORIGIN);
  u.pathname += `/${encodeURIComponent(key)}`;
  return u.href;
}

const lastSegment = (u: URL) => u.pathname.lastIndexOf('/');
const listedKey = (url: string) => {
  const u = new URL(url);
  return decodeURIComponent(u.pathname.slice(lastSegment(u) + 1));
};

/** The track's own baseUrl, asking for json3. */
function json3Url(url: string): string {
  const u = new URL(url);
  u.pathname = u.pathname.slice(0, lastSegment(u));
  u.searchParams.set('fmt', 'json3');
  return u.href;
}

const label = (t: Text | undefined) => t?.simpleText ?? t?.runs?.map((r) => r.text ?? '').join('') ?? '';

function toTrack(video: string, c: CaptionTrack): Track | undefined {
  if (typeof c.baseUrl !== 'string' || typeof c.languageCode !== 'string') return undefined;
  const auto = c.kind === 'asr';
  const name = new URL(c.baseUrl, ORIGIN).searchParams.get('name');
  return {
    url: listedUrl(c.baseUrl, keyOf(video, c.languageCode, auto, name)),
    language: c.languageCode,
    name: label(c.name) || c.languageCode,
    kind: auto ? AUTO : 'subtitle',
    format: 'json3',
  };
}

/** The video's tracks, manual before auto-generated: the timing reference falls back to the first. */
function tracksOf(v: Video): Track[] {
  const tracks = v.captions.map((c) => toTrack(v.id, c)).filter((t) => t !== undefined);
  return [...tracks.filter((t) => t.kind !== AUTO), ...tracks.filter((t) => t.kind === AUTO)];
}

const describe = (v: Video, tracks: Track[]) =>
  `YouTube video ${v.id} "${v.title}", ${v.length} s; ` +
  (tracks.length ? `tracks: ${tracks.map((t) => `${t.language} ${t.kind} "${t.name}"`).join(', ')}` : 'no caption tracks');

// --- State: the page's video, and what the player fetched -------------------------------------------------

/** The latest few, oldest first. */
function keep<V>(map: Map<string, V>, key: string, value: V, max = 8) {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value!);
}

/** Videos of the player responses read, by id. */
const videos = new Map<string, Video>();
/** Caption text the player fetched, by track key. */
const bodies = new Map<string, string>();
/** Key of the track the player fetched last, by video. */
const shown = new Map<string, string>();
/** Keys whose request matched no listed track, logged once. */
const unmatched = new Set<string>();
/** The video last reported, and its tracks' listed URLs by key. */
let reported: string | undefined;
let listed = new Map<string, string>();
/** The video in the page URL; set by start(). Without it (unit tests) every player response counts. */
let pageVideo: (() => string | undefined) | undefined;

/** Report `v` as the page's video: its tracks and title, the track the player already fetched, a note when new. */
function current(v: Video): Sniffed {
  const tracks = tracksOf(v);
  listed = new Map(tracks.map((t) => [listedKey(t.url), t.url]));
  const out: Sniffed = { tracks, title: videoTitle(v.title) };
  const used = listed.get(shown.get(v.id) ?? '');
  if (used) out.used = used;
  if (v.id !== reported) out.note = describe(v, tracks);
  reported = v.id;
  return out;
}

function readPlayer(body: string): Sniffed | undefined {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  const v = videoOf(json);
  if (!v) return undefined;
  keep(videos, v.id, v);
  // In-app navigation changes the URL after this response arrives: start() reports it then.
  return !pageVideo || pageVideo() === v.id ? current(v) : undefined;
}

/** A timedtext response the player fetched: keep the text, and name the listed track it is. */
function readCaptions(url: string, body: string): Sniffed | undefined {
  const key = requestKey(url);
  if (!key) return undefined;
  const video = key.slice(0, key.indexOf('/'));
  // A film's auto-generated json3 runs to a few MB: only the last few are kept.
  if (body.trim()) keep(bodies, key, body, 4);
  keep(shown, video, key);
  const used = listed.get(key);
  if (used) return { used };
  if (video !== reported || unmatched.has(key)) return undefined;
  unmatched.add(key);
  return { note: `YouTube captions ${key} (${body.trim() ? 'text' : 'empty'}) match no listed track: ${[...listed.keys()].join(', ')}` };
}

// --- Caption text as WebVTT ------------------------------------------------------------------------------

interface Json3 {
  events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[];
}

/** json3 events with text; window definitions and newline-only events (rolling auto-generated lines) are skipped. */
function json3Cues(doc: Json3): Cue[] {
  return (doc.events ?? []).flatMap((e) => {
    const text = (e.segs ?? []).map((s) => s.utf8 ?? '').join('').trim();
    const start = (e.tStartMs ?? NaN) / 1000;
    return text && Number.isFinite(start) ? [{ start, end: start + (e.dDurationMs ?? 0) / 1000, text }] : [];
  });
}

const textIn = (el: XmlElement): string =>
  el.children.map((c) => (typeof c === 'string' ? c : c.name === 'br' ? '\n' : textIn(c))).join('');

/** srv3 (`<p t d>` in ms), srv2 (`<text t d>` in ms) or srv1 (`<text start dur>` in s). */
function xmlCues(xml: string): Cue[] {
  const out: Cue[] = [];
  const walk = (el: XmlElement) => {
    for (const c of el.children) {
      if (typeof c === 'string') continue;
      if (c.name !== 'p' && c.name !== 'text') {
        walk(c);
        continue;
      }
      const ms = c.attrs.t !== undefined;
      const start = ms ? Number(c.attrs.t) / 1000 : Number(c.attrs.start);
      const length = ms ? Number(c.attrs.d ?? 0) / 1000 : Number(c.attrs.dur ?? 0);
      const text = textIn(c).trim();
      if (text && Number.isFinite(start)) out.push({ start, end: start + length, text });
    }
  };
  walk(parseXml(xml));
  return out;
}

/** "00:01:02.345": WebVTT wants two-digit hours. */
const vttTime = (s: number) => formatTime(s).padStart(12, '0');
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');

function webVtt(cues: Cue[]): string {
  return `WEBVTT\n\n${cues.map((c) => `${vttTime(c.start)} --> ${vttTime(c.end)}\n${escape(lines(c.text))}\n`).join('\n')}`;
}

/** Caption text YouTube sent (json3 or srv1–3 XML) as WebVTT; WebVTT and TTML pass as they are. */
export function toWebVtt(body: string): string {
  const s = body.trimStart();
  if (s.startsWith('{')) return webVtt(json3Cues(JSON.parse(s) as Json3));
  if (s.startsWith('<') && !/<tt[\s>]/.test(s)) return webVtt(xmlCues(s));
  return body;
}

// --- The sniffer -----------------------------------------------------------------------------------------

/** A player response the page holds outside the network: the movie player's own (its getPlayerResponse()). */
function playerElementResponse(): unknown {
  try {
    return (document.getElementById('movie_player') as { getPlayerResponse?: () => unknown } | null)?.getPlayerResponse?.();
  } catch {
    return undefined;
  }
}

export const sniffer: Sniffer = {
  wants: (url) => PLAYER.test(url) || TIMEDTEXT.test(url),
  read: (url, body) => (TIMEDTEXT.test(url) ? readCaptions(url, body) : readPlayer(body)),
  /** The text the player fetched for the track, else its baseUrl (often empty without the player's token). */
  async load(track, fetchText) {
    const body = bodies.get(listedKey(track.url)) || (await fetchText(json3Url(track.url)).catch(() => ''));
    if (!body.trim()) throw new Error(CAPTIONS_OFF);
    return toWebVtt(body);
  },
  start(report) {
    pageVideo = () => videoIdIn(location.href);
    /** Report the page's video, if it is new, from the first response that is for it. */
    const sync = (...responses: unknown[]) => {
      const id = pageVideo?.();
      if (!id || id === reported) return;
      const v = [...responses.map(videoOf), videos.get(id)].find((r) => r?.id === id);
      if (v) report(current(v));
    };
    const initial = () => {
      sync(playerElementResponse(), (window as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse);
      // Loaded after a click (an embed on another site): the captions the player fetched already are read again.
      void (async () => {
        for (const e of performance.getEntriesByType('resource')) if (TIMEDTEXT.test(e.name)) await fetch(e.name).catch(() => {});
      })();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initial, { once: true });
    else initial();
    // The event's detail.response.playerResponse is an assumption; the stored /player response covers it.
    document.addEventListener('yt-navigate-finish', (e) => {
      const detail = (e as CustomEvent<{ response?: { playerResponse?: unknown } } | undefined>).detail;
      sync(detail?.response?.playerResponse, playerElementResponse());
    });
  },
};
