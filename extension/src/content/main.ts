import { type Cue, formatTime } from '../core/cues.ts';
import { parseSrt } from '../core/srt.ts';
import { type Piece, syncToReference } from '../core/sync.ts';
import { parseTtml } from '../core/ttml.ts';
import type { ContentMessage, HookMessage, Track } from '../page/messages.ts';
import { Overlay } from './overlay.ts';
import { Panel } from './panel.ts';
import { startTimingCheck } from './timingcheck.ts';

const overlay = new Overlay();
let panel: Panel | undefined;
let tracks: Track[] = [];
/** Cues of every track read for the current title (timing check). */
const readCues = new Set<Cue[]>();
/** The fullest non-forced track read so far: the timing reference for loaded files. */
let reference: { track: Track; cues: Cue[] } | undefined;
const pending = new Map<number, (m: Extract<HookMessage, { type: 'fetched' }>) => void>();
let nextId = 1;

function log(line: string) {
  console.log(`[SubFix] ${line}`);
  panel?.log(line);
}

function parse(text: string): Cue[] {
  return /<tt[\s>]/.test(text) ? parseTtml(text) : parseSrt(text);
}

function summary(cues: Cue[]): string {
  if (!cues.length) return '0 cues';
  return `${cues.length} cues, first ${formatTime(cues[0].start)}, last ${formatTime(cues[cues.length - 1].end)}`;
}

function fetchViaPage(url: string): Promise<string> {
  const id = nextId++;
  window.postMessage({ source: 'subfix-content', type: 'fetch', id, url } satisfies ContentMessage, location.origin);
  return new Promise((resolve, reject) => {
    pending.set(id, (m) => (m.text !== undefined ? resolve(m.text) : reject(new Error(m.error))));
  });
}

const isForced = (t: Track) => /forced/i.test(t.kind);
const firstFullTrack = () => tracks.find((t) => !isForced(t));

/** Fetch + parse once per track URL; cleared when a new track list arrives. */
const fetched = new Map<string, Promise<Cue[]>>();

async function readTrack(t: Track) {
  try {
    if (!fetched.has(t.url)) fetched.set(t.url, fetchViaPage(t.url).then(parse));
    const cues = await fetched.get(t.url)!;
    if (!tracks.includes(t)) return; // a newer title arrived meanwhile
    readCues.add(cues);
    if (!isForced(t) && cues.length > (reference?.cues.length ?? 0)) reference = { track: t, cues };
    log(`Track ${t.name} (${t.language}, ${t.kind}, ${t.format}): ${summary(cues)}`);
  } catch (e) {
    log(`Track ${t.name} (${t.language}): failed: ${e}`);
  }
}

function describe(pieces: Piece[]): string {
  return pieces
    .map((p) => {
      const from = p.from > 0 ? `from ${formatTime(p.from)}: ` : '';
      const ratio = Math.abs(p.ratio - 1) > 1e-4 ? `×${p.ratio.toFixed(4)}, ` : '';
      return `${from}${ratio}${p.offset >= 0 ? '+' : ''}${p.offset.toFixed(2)} s`;
    })
    .join('; ');
}

async function loadFile(f: File) {
  try {
    const cues = parse(await f.text());
    log(`File ${f.name}: ${summary(cues)}`);
    const firstFull = firstFullTrack();
    if (!reference && firstFull) await readTrack(firstFull);
    if (!reference) {
      log('No Prime track to sync against; showing the file as is.');
      overlay.setCues(cues);
      return;
    }
    const t0 = performance.now();
    const r = syncToReference(reference.cues, cues);
    const ms = Math.round(performance.now() - t0);
    if (r.rating === 'poor') {
      log(`Synced to ${reference.track.name} in ${ms} ms: poor fit, likely another film or cut. Showing the file as is.`);
      overlay.setCues(cues);
      return;
    }
    log(`Synced to ${reference.track.name} in ${ms} ms: ${r.rating} (${describe(r.pieces)}). Showing on video.`);
    overlay.setCues(r.cues);
  } catch (e) {
    log(`File ${f.name}: failed: ${e}`);
  }
}

window.addEventListener('message', (e: MessageEvent<HookMessage>) => {
  if (e.source !== window || e.data?.source !== 'subfix-hook') return;
  const m = e.data;
  if (m.type === 'fetched') {
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  } else if (m.type === 'tracks') {
    // A new list means a new title (or a replay): start over.
    tracks = m.tracks;
    readCues.clear();
    fetched.clear();
    reference = undefined;
    log(`Found ${tracks.length} subtitle tracks in ${m.endpoint.split('?')[0]}: ${tracks.map((t) => t.language).join(', ')}`);
    panel?.setTracks(tracks);
    const firstFull = firstFullTrack();
    if (firstFull) readTrack(firstFull);
  } else {
    log(`Playback resources without subtitle tracks (${m.endpoint.split('?')[0]}); top-level keys: ${m.keys.join(', ')}`);
  }
});

startTimingCheck(() => [...readCues].flat(), log);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg !== 'toggle-panel' || window !== window.top) return;
  if (!panel) {
    panel = new Panel(readTrack, loadFile);
    panel.setTracks(tracks);
  }
  panel.toggle();
});
