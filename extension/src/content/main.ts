import { type Cue, formatTime } from '../core/cues.ts';
import { parseSrt } from '../core/srt.ts';
import { parseTtml } from '../core/ttml.ts';
import type { ContentMessage, HookMessage, Track } from '../page/messages.ts';
import { Overlay } from './overlay.ts';
import { Panel } from './panel.ts';
import { startTimingCheck } from './timingcheck.ts';

const overlay = new Overlay();
let panel: Panel | undefined;
let tracks: Track[] = [];
const readCues: Cue[] = [];
let autoRead = true;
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

async function readTrack(t: Track) {
  try {
    const cues = parse(await fetchViaPage(t.url));
    readCues.push(...cues);
    log(`Track ${t.name} (${t.language}, ${t.kind}, ${t.format}): ${summary(cues)}`);
  } catch (e) {
    log(`Track ${t.name} (${t.language}): failed: ${e}`);
  }
}

async function loadFile(f: File) {
  try {
    const cues = parse(await f.text());
    log(`File ${f.name}: ${summary(cues)}. Showing on video.`);
    overlay.setCues(cues);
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
    tracks = m.tracks;
    log(`Found ${tracks.length} subtitle tracks in ${m.endpoint.split('?')[0]}: ${tracks.map((t) => t.language).join(', ')}`);
    panel?.setTracks(tracks);
    if (autoRead) {
      autoRead = false;
      readTrack(tracks[0]);
    }
  } else {
    log(`Playback resources without subtitle tracks (${m.endpoint.split('?')[0]}); top-level keys: ${m.keys.join(', ')}`);
  }
});

startTimingCheck(() => readCues, log);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg !== 'toggle-panel' || window !== window.top) return;
  if (!panel) {
    panel = new Panel(readTrack, loadFile);
    panel.setTracks(tracks);
  }
  panel.toggle();
});
