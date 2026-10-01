/**
 * HLS subtitles, for any site that plays HLS. Pure: no DOM; network only through the `fetchText` it is given.
 * The SUBTITLES renditions of a master playlist, the segments of a media playlist, and WebVTT segments joined
 * into one WebVTT whose cue times are on the video's clock (`video.currentTime`).
 *
 * Which clock. In a segment, `X-TIMESTAMP-MAP=MPEGTS:m,LOCAL:l` says that cue time l plays at media timestamp m
 * (90 kHz MPEG-TS clock). MSE players (hls.js, Shaka) show the stream's first media timestamp at currentTime 0,
 * so a cue written at c plays at currentTime c − l + (m − first) / 90000, where `first` is the video's first
 * timestamp. The video isn't read here, so `first` is taken to be the first segment's MPEGTS: packagers write
 * the video's start there (Apple's tools: MPEGTS:900000, i.e. the video starts at 10 s, with LOCAL 0).
 * - Segments that all carry one map, cues timed from the start of the programme, keep their times.
 * - Segments on their own clock (MPEGTS rising, LOCAL 0, cues from the segment's start) move onto the video's.
 * - A segment without a map keeps its times.
 * Assumes the timestamps run on across #EXT-X-DISCONTINUITY. This is the convention of hls.js, and of the
 * WebVTT joiners of shaka-player and N_m3u8DL-RE (ideas only; no code taken).
 */

import type { Track } from '../page/messages.ts';

const TICKS_PER_SECOND = 90_000;
/** MPEG-TS timestamps are 33 bits: they wrap after about 26.5 hours. */
const WRAP = 2 ** 33;
/** Cues with the same text this close (s) across a segment boundary are one cue, cut in two or repeated. */
const SAME_CUE = 0.01;
/** Segments fetched at once: few enough to leave room for the player's own requests. */
const CONCURRENCY = 6;

/** One `#EXT-X-MEDIA:TYPE=SUBTITLES` entry of a master playlist. */
export interface Rendition {
  /** The media playlist, absolute. */
  url: string;
  language: string;
  name: string;
  groupId: string;
  forced: boolean;
  /** E.g. "public.accessibility.describes-music-and-sound" for SDH. */
  characteristics: string;
}

/** One segment of a media playlist. */
export interface Segment {
  /** Absolute. */
  url: string;
  /** From #EXTINF, in s. */
  duration: number;
  /** How many #EXT-X-DISCONTINUITY tags come before it. */
  discontinuity: number;
}

/** WebVTT segments joined into one. */
export interface JoinedVtt {
  /** One WebVTT file, cue times on the video's clock. */
  text: string;
  cues: number;
  /** Start of the first cue, in s. */
  first?: number;
  /** The first segment's X-TIMESTAMP-MAP value as written, for logs. */
  map?: string;
}

/** One WebVTT segment: its timestamp map and its cues, times as written. */
interface VttSegment {
  map?: string;
  mpegts?: number;
  local: number;
  cues: VttCue[];
}

interface VttCue {
  start: number;
  end: number;
  /** The payload lines as written (tags kept). */
  text: string;
}

const lines = (text: string) => text.replace(/^﻿/, '').split(/\r\n?|\n/).map((l) => l.trim());
const resolve = (uri: string, base: string) => new URL(uri, base).href;

/** The attributes of a tag (the text after its colon): `KEY=value` or `KEY="quoted, with commas"`. Quotes removed. */
export function parseAttributes(list: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of list.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi)) out[m[1].toUpperCase()] = m[2].replace(/^"|"$/g, '');
  return out;
}

/** A master playlist (variants and renditions), as opposed to a media playlist (segments). */
export const isMasterPlaylist = (text: string) => /^#EXT-X-(STREAM-INF|MEDIA):/m.test(text);

/** The SUBTITLES renditions a master playlist lists, URIs resolved against the playlist's URL. */
export function subtitleRenditions(master: string, url: string): Rendition[] {
  const out: Rendition[] = [];
  for (const line of lines(master)) {
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const a = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
    if (a.TYPE !== 'SUBTITLES' || !a.URI) continue;
    out.push({
      url: resolve(a.URI, url),
      language: a.LANGUAGE ?? '',
      name: a.NAME ?? a.LANGUAGE ?? '',
      groupId: a['GROUP-ID'] ?? '',
      forced: a.FORCED === 'YES',
      characteristics: a.CHARACTERISTICS ?? '',
    });
  }
  return out;
}

/** The segments of a media playlist, URIs resolved against the playlist's URL. */
export function mediaSegments(playlist: string, url: string): Segment[] {
  const out: Segment[] = [];
  let duration: number | undefined;
  let discontinuity = 0;
  for (const line of lines(playlist)) {
    if (line.startsWith('#EXTINF:')) duration = parseFloat(line.slice('#EXTINF:'.length));
    else if (line === '#EXT-X-DISCONTINUITY') discontinuity++;
    else if (line && !line.startsWith('#') && duration !== undefined) {
      out.push({ url: resolve(line, url), duration, discontinuity });
      duration = undefined;
    }
  }
  return out;
}

const TIME = String.raw`(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})`;
const TIMING = new RegExp(String.raw`^${TIME}\s+-->\s+${TIME}`);

function seconds(h: string | undefined, m: string, s: string, ms: string): number {
  return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

function parseSegment(text: string): VttSegment {
  const body = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const arrow = body.indexOf('-->');
  const map = (arrow < 0 ? body : body.slice(0, arrow)).match(/X-TIMESTAMP-MAP=([^\n]*)/)?.[1].trim();
  const mpegts = map?.match(/MPEGTS:(\d+)/)?.[1];
  const local = map?.match(new RegExp(`LOCAL:${TIME}`));
  const seg: VttSegment = { map, local: local ? seconds(local[1], local[2], local[3], local[4]) : 0, cues: [] };
  if (mpegts !== undefined) seg.mpegts = Number(mpegts);
  for (const block of body.split(/\n(?:[ \t]*\n)+/)) {
    const ls = block.split('\n');
    const i = ls.findIndex((l) => l.includes('-->'));
    if (i < 0 || /^(NOTE|STYLE|REGION)\b/.test(ls[0])) continue;
    const t = TIMING.exec(ls[i].trim());
    const payload = ls.slice(i + 1).join('\n').trim();
    if (t && payload) seg.cues.push({ start: seconds(t[1], t[2], t[3], t[4]), end: seconds(t[5], t[6], t[7], t[8]), text: payload });
  }
  return seg;
}

/** Seconds to add to a segment's cue times to put them on the video's clock (see the top of this file). */
function shift(seg: VttSegment, first: number | undefined): number {
  if (seg.mpegts === undefined || first === undefined) return 0;
  let ticks = seg.mpegts - first;
  if (ticks < -WRAP / 2) ticks += WRAP;
  return ticks / TICKS_PER_SECOND - seg.local;
}

/** A WebVTT timestamp, hh:mm:ss.ttt. */
function stamp(s: number): string {
  const ms = Math.round(s * 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}

/**
 * WebVTT segments, in playlist order, as one WebVTT on the video's clock. A cue that spans a segment boundary
 * is often written in both segments, whole or cut at the boundary: it is kept once. Cue settings, identifiers,
 * NOTE, STYLE and REGION blocks are dropped; cues that end before 0 too.
 */
export function joinWebVtt(segments: readonly string[]): JoinedVtt {
  const parsed = segments.map(parseSegment);
  const first = parsed.find((s) => s.mpegts !== undefined)?.mpegts;
  const out: VttCue[] = [];
  /** The latest cue kept for each text, and the segment it came from. */
  const latest = new Map<string, { cue: VttCue; segment: number }>();
  parsed.forEach((seg, i) => {
    const by = shift(seg, first);
    for (const c of seg.cues) {
      const start = Math.max(0, c.start + by);
      const end = c.end + by;
      if (end <= start) continue;
      const prev = latest.get(c.text);
      if (prev && prev.segment < i && start >= prev.cue.start - SAME_CUE && start <= prev.cue.end + SAME_CUE) {
        prev.cue.end = Math.max(prev.cue.end, end);
        continue;
      }
      const cue = { start, end, text: c.text };
      out.push(cue);
      latest.set(c.text, { cue, segment: i });
    }
  });
  out.sort((a, b) => a.start - b.start);
  const body = out.map((c) => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n');
  return { text: `WEBVTT\n\n${body}`, cues: out.length, first: out[0]?.start, map: parsed[0]?.map };
}

/** `fn` over `items`, at most `limit` at once; results in order. The first failure stops it. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]);
      } catch (err) {
        next = items.length;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export interface LoadOptions {
  /** The media playlist's text, when already at hand: saves a request. */
  playlist?: string;
  /** Segments fetched at once. */
  concurrency?: number;
}

/** A WebVTT rendition as one WebVTT: its media playlist, then its segments (a few at a time), joined. */
export async function loadWebVtt(
  url: string,
  fetchText: (url: string) => Promise<string>,
  options: LoadOptions = {},
): Promise<JoinedVtt & { segments: number; discontinuities: number }> {
  const playlist = options.playlist ?? (await fetchText(url));
  if (/^#EXT-X-MAP:/m.test(playlist)) throw new Error('subtitles in MP4 segments (#EXT-X-MAP) are not read');
  const segments = mediaSegments(playlist, url);
  // Byte ranges of one file list its URL many times: fetch it once.
  const urls = [...new Set(segments.map((s) => s.url))];
  const texts = await mapLimit(urls, options.concurrency ?? CONCURRENCY, fetchText);
  return { ...joinWebVtt(texts), segments: urls.length, discontinuities: segments.at(-1)?.discontinuity ?? 0 };
}

/** A rendition as a track: forced (FORCED=YES or a forced group), SDH ([CC] or its characteristics) or plain. */
export function renditionTrack(r: Rendition): Track {
  const sdh = /describes-music-and-sound/.test(r.characteristics) || /\[CC\]|\bSDH\b/i.test(r.name);
  const kind = r.forced || /forced/i.test(r.groupId) ? 'forced' : sdh ? 'sdh' : 'subtitle';
  return { url: r.url, language: r.language, name: r.name, kind, format: 'vtt' };
}
