// Any other site, page world: subtitle files the page fetches (.vtt, .srt, .ttml/.dfxp, subtitle .xml), HLS subtitle
// renditions, and the page's own text tracks (<track> elements, and tracks a player script fills with cues).
// SubFix lands here on a toolbar click, so responses from before the click were missed: the playlists and files the
// page loaded are fetched again (the browser's resource timing lists them); text tracks are read as they are.
import { isMasterPlaylist, loadWebVtt, renditionTrack, subtitleRenditions } from '../../core/hls.ts';
import type { Track } from '../../page/messages.ts';
import type { Sniffed, Sniffer } from '../types.ts';

const FILE = /\.(vtt|webvtt|srt|ttml2?|dfxp|xml)$/i;
/** Seek-preview / storyboard WebVTTs are not dialogue tracks. */
const NON_SUBTITLE_VTT = /(?:^|\/)(?:thumb(?:nail)?s?|storyboard|preview|sprite)[^/]*\.vtt$/i;
/** An .xml file is only read with one of these in its path. */
const SUBTITLE_PATH = /sub|caption|\bcc\b|timedtext|\btt\b|ttml|dfxp/i;
/** Image URL lines inside a seek-thumbnail VTT. */
const IMAGE_LINE = /^[ \t]*\S+\.(?:jpe?g|png|webp|avif)(?:[?#]\S*)?[ \t]*$/gim;
/** Prefix of the pseudo URL of a text track without a file of its own (its cues were added by a script). */
const TEXT_TRACK = 'texttrack:';
/** Text track kinds that hold dialogue. */
const DIALOGUE = new Set(['subtitles', 'captions']);
/** Fewer lines than this is a piece of a stream (an HLS segment), not a film's subtitles. */
const MIN_LINES = 10;
const PLAYLIST = /\.m3u8$/i;
/** Loaded before SubFix: at most this many playlists are fetched again, and subtitle files only when this few
 * (more are an HLS rendition's segments, read through its playlist). */
const MAX_EARLIER_PLAYLISTS = 10;
const MAX_EARLIER_FILES = 5;

const pathOf = (url: string) => url.split(/[?#]/)[0];
/** The page's own fetch: this module runs before the hook wraps it. */
const pageFetch = globalThis.fetch.bind(globalThis);

/** Whether a response URL looks like a subtitle file. */
export function isSubtitleUrl(url: string): boolean {
  const path = pathOf(url);
  const ext = FILE.exec(path)?.[1].toLowerCase();
  return ext !== undefined && !NON_SUBTITLE_VTT.test(path) && (ext !== 'xml' || SUBTITLE_PATH.test(path));
}

/** The format of a whole subtitle file; undefined for anything else, e.g. a sitemap, thumbnail sprite VTT, or HLS segment. */
export function subtitleFormat(body: string): 'vtt' | 'srt' | 'ttml' | undefined {
  const head = body.slice(0, 4000).replace(/^\uFEFF/, '');
  if (/<tt[\s>:]/.test(head)) return 'ttml';
  const lines = body.split('-->').length - 1;
  if (lines < MIN_LINES) return undefined;
  if (/^WEBVTT/.test(head)) {
    if (/X-TIMESTAMP-MAP/.test(head) || /#xywh=\d+,\d+,\d+,\d+/i.test(head)) return undefined;
    if ((head.match(IMAGE_LINE)?.length ?? 0) >= 2) return undefined;
    return 'vtt';
  }
  if (/^\s*\d+[ \t]*\r?\n[ \t]*\d+:\d{2}:\d{2}[,.]\d{1,3}[ \t]*-->/.test(head)) return 'srt';
}

/** A language code in a subtitle file's query or name ("?lang=de", "Fall.2022.en.srt", "nl-nl.vtt"), else 'und'. */
export function languageOf(url: string): string {
  const query = /[?&](?:lang|language|srclang)=([a-z]{2,3}(?:-[a-z]{2,4})?)(?:[&#]|$)/i.exec(url);
  if (query) return query[1];
  const tokens = fileName(url).split(/[._\s]/).slice(0, -1);
  return tokens.reverse().find((t) => /^[a-z]{2}(?:-[a-z]{2})?$/i.test(t)) ?? 'und';
}

function fileName(url: string): string {
  const name = pathOf(url).split('/').pop() || url;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The track for a subtitle file the page fetched. */
export function fileTrack(url: string, format: string): Track {
  return { url, language: languageOf(url), name: fileName(url), kind: /forced/i.test(url) ? 'forced' : 'subtitle', format };
}

interface TimedText {
  startTime: number;
  endTime: number;
  text?: string;
}

function vttTime(s: number): string {
  const ms = Math.max(0, Math.round(s * 1000));
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}

/** Cues of a text track as WebVTT text (read for timing only, by the sync). Cues without text are left out. */
export function toWebVtt(cues: Iterable<TimedText>): string {
  const blocks = ['WEBVTT'];
  for (const c of cues) {
    if (typeof c.text !== 'string') continue;
    const text = c.text.replace(/\r\n?/g, '\n').replace(/-->/g, '->').replace(/\n\s*\n/g, '\n').trim();
    if (text && c.endTime > c.startTime) blocks.push(`${vttTime(c.startTime)} --> ${vttTime(c.endTime)}\n${text}`);
  }
  return `${blocks.join('\n\n')}\n`;
}

/** The track for one of the page's text tracks. */
function textTrack(t: TextTrack, url: string): Track {
  return {
    url,
    language: t.language || 'und',
    name: t.label || t.language || 'Text track',
    kind: /forced/i.test(t.label) ? 'forced' : t.kind === 'captions' ? 'sdh' : 'subtitle',
    format: 'vtt',
  };
}

const describe = (t: Track, showing?: string) =>
  `${t.name} (${t.language}, ${t.kind}${t.url === showing ? ', showing' : ''}${t.url.startsWith(TEXT_TRACK) ? ', cues from script' : ''})`;

/** Waits until a <track> element has loaded (or failed), at most 5 s. */
function loaded(el: HTMLTrackElement): Promise<void> {
  if (el.readyState >= 2) return Promise.resolve();
  return new Promise((resolve) => {
    el.addEventListener('load', () => resolve(), { once: true });
    el.addEventListener('error', () => resolve(), { once: true });
    setTimeout(resolve, 5000);
  });
}

/** A sniffer with its own memory of the page's tracks (one per page; tests make their own). */
export function genericSniffer(): Sniffer {
  /** Subtitle files the page fetched, by path. */
  const files = new Map<string, Track>();
  /** Validated text of fetched subtitle files, by path, so load() avoids a duplicate network fetch. */
  const bodies = new Map<string, string>();
  /** HLS subtitle renditions of the master playlists the page fetched, by media playlist path. */
  const renditions = new Map<string, Track>();
  /** The page's text tracks at the last look. */
  let texts: Track[] = [];
  /** Text tracks by their track URL: a pseudo URL for tracks without a file, else their <track> element's src. */
  const textTracks = new Map<string, { track: TextTrack; element?: HTMLTrackElement }>();
  const ids = new WeakMap<TextTrack, string>();
  let nextId = 1;

  /** Every track seen, text tracks first; one per file path. */
  function all(): Track[] {
    const seen = new Set<string>();
    return [...texts, ...renditions.values(), ...files.values()].filter((t) => !seen.has(pathOf(t.url)) && seen.add(pathOf(t.url)));
  }

  /** The page's dialogue text tracks, and the URL of the one the browser shows. */
  function lookAtTextTracks(): { tracks: Track[]; showing?: string; videos: number } {
    const tracks: Track[] = [];
    let showing: string | undefined;
    const videos = document.querySelectorAll('video');
    for (const video of videos) {
      const elements = new Map<TextTrack, HTMLTrackElement>();
      for (const el of video.querySelectorAll('track')) elements.set(el.track, el);
      for (const track of Array.from(video.textTracks)) {
        if (!DIALOGUE.has(track.kind)) continue;
        const element = elements.get(track);
        let url = element?.src || ids.get(track);
        if (!url) ids.set(track, (url = `${TEXT_TRACK}${nextId++}`));
        textTracks.set(url, { track, element });
        if (!tracks.some((t) => t.url === url)) tracks.push(textTrack(track, url));
        if (track.mode === 'showing') showing ??= url;
      }
    }
    return { tracks, showing, videos: videos.length };
  }

  /** A text track's cues. A disabled track's cues are only there while it is on, so it is hidden for a moment. */
  async function cuesOf(url: string): Promise<string> {
    const found = textTracks.get(url);
    if (!found) throw new Error('the text track is gone');
    const { track, element } = found;
    if (track.mode !== 'disabled') return toWebVtt(Array.from(track.cues ?? []) as TimedText[]);
    track.mode = 'hidden';
    try {
      if (element) await loaded(element);
      return toWebVtt(Array.from(track.cues ?? []) as TimedText[]);
    } finally {
      track.mode = 'disabled';
    }
  }

  /** Set while reading what the page loaded before SubFix: the last file or rendition read is the one shown. */
  let earlierUsed: { url?: string } | undefined;
  /** The player fetched `url`, so it is the one it shows; of the earlier ones, only the last says so. */
  function shows(url: string): Sniffed {
    if (!earlierUsed) return { used: url };
    earlierUsed.url = url;
    return {};
  }

  /** A master playlist lists the renditions; a rendition's media playlist being fetched means it is the one shown. */
  function readPlaylist(url: string, body: string): Sniffed | undefined {
    const path = pathOf(url);
    if (!isMasterPlaylist(body)) {
      const shown = renditions.get(path);
      return shown && shows(shown.url);
    }
    const fresh = subtitleRenditions(body, url).map(renditionTrack).filter((t) => !renditions.has(pathOf(t.url)));
    if (!fresh.length) return undefined;
    for (const t of fresh) renditions.set(pathOf(t.url), t);
    return { tracks: all(), note: `HLS subtitles in ${path}: ${fresh.map((t) => describe(t)).join('; ')}` };
  }

  function read(url: string, body: string): Sniffed | undefined {
    if (PLAYLIST.test(pathOf(url))) return readPlaylist(url, body);
    const format = subtitleFormat(body);
    if (!format) return undefined;
    const path = pathOf(url);
    const known = files.has(path);
    const track = fileTrack(url, format);
    files.set(path, track);
    bodies.set(path, body);
    const found: Sniffed = { tracks: all(), ...shows(url) };
    if (!known) found.note = `Subtitle file ${path} (${format}, ${track.language})`;
    return found;
  }

  return {
    wants: (url) => isSubtitleUrl(url) || PLAYLIST.test(pathOf(url)),

    read,

    async load(track, fetchText) {
      if (track.url.startsWith(TEXT_TRACK)) return cuesOf(track.url);
      if (renditions.has(pathOf(track.url))) return (await loadWebVtt(track.url, fetchText)).text;
      const cached = bodies.get(pathOf(track.url));
      if (cached !== undefined) return cached;
      try {
        return await fetchText(track.url);
      } catch (err) {
        // E.g. a <track> file the page may show but not fetch (CORS): read the cues the browser loaded.
        if (!textTracks.has(track.url)) throw err;
        return cuesOf(track.url);
      }
    },

    start(report) {
      /** Track URLs and the shown one at the last report; undefined before the first. */
      let list: string | undefined;
      let used: string | undefined;
      let timer = 0;
      const look = () => {
        timer = 0;
        const found = lookAtTextTracks();
        texts = found.tracks;
        const key = found.tracks.map((t) => t.url).join('\n');
        if (key === list && found.showing === used) return;
        const out: Sniffed = { tracks: all(), used: found.showing };
        // One line per track list; none for frames without a video (e.g. ads).
        if (key !== list && (found.tracks.length || found.videos)) {
          out.note = found.tracks.length
            ? `Page text tracks (${found.videos} video${found.videos === 1 ? '' : 's'}): ${found.tracks.map((t) => describe(t, found.showing)).join('; ')}`
            : `No subtitle text tracks on this page yet (${found.videos} video${found.videos === 1 ? '' : 's'})`;
        }
        list = key;
        used = found.showing;
        report(out);
      };
      const soon = () => {
        timer ||= window.setTimeout(look, 250);
      };
      const watched = new WeakSet<TextTrackList>();
      const watch = (video: HTMLVideoElement) => {
        if (watched.has(video.textTracks)) return;
        watched.add(video.textTracks);
        for (const type of ['addtrack', 'removetrack', 'change']) video.textTracks.addEventListener(type, soon);
      };
      // Media events don't bubble, but reach a capturing listener: new videos and new sources.
      for (const type of ['loadstart', 'loadedmetadata']) {
        document.addEventListener(
          type,
          (e) => {
            if (!(e.target instanceof HTMLVideoElement)) return;
            watch(e.target);
            soon();
          },
          true,
        );
      }
      for (const video of document.querySelectorAll('video')) watch(video);
      look();
      // What the page loaded before SubFix came: direct subtitle files first, in parallel, then playlists.
      // The last file or rendition is the one shown, unless the browser shows a text track.
      const queue = earlier();
      if (!queue.length) return;
      report({ ready: false });
      void (async () => {
        const last: { url?: string } = {};
        try {
          const fetched = await Promise.all(queue.map(async (url) => ({ url, body: await pageFetch(url).then((r) => (r.ok ? r.text() : ''), () => '') })));
          for (const { url, body } of fetched) {
            earlierUsed = last;
            try {
              const found = body ? read(url, body) : undefined;
              if (found) report(found);
            } catch {
              // Not a playlist or file after all.
            } finally {
              earlierUsed = undefined;
            }
          }
        } finally {
          report({ ...(last.url && !used ? { used: last.url } : {}), ready: true });
        }
      })();
    },
  };
}

/** Subtitle files and playlists the page loaded (resource timing), files first in load order. */
function earlier(): string[] {
  const urls = [...new Set(performance.getEntriesByType('resource').map((e) => e.name))];
  const playlists = urls.filter((u) => PLAYLIST.test(pathOf(u))).slice(0, MAX_EARLIER_PLAYLISTS);
  const files = urls.filter(isSubtitleUrl);
  return [...(files.length <= MAX_EARLIER_FILES ? files : []), ...playlists];
}

export const sniffer: Sniffer = genericSniffer();
