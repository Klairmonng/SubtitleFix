import { type Cue, formatTime } from '../core/cues.ts';
import { parseSrt } from '../core/srt.ts';
import { type Piece, type Rating, syncToReference } from '../core/sync.ts';
import { parseTtml } from '../core/ttml.ts';
import type { ContentMessage, HookMessage, Track } from '../page/messages.ts';
import type { BgRequest, Candidate, DownloadResponse, SearchResponse } from '../shared/bg-messages.ts';
import { type Settings, loadSettings } from '../shared/settings.ts';
import { Card, type View, titleText } from './card.ts';
import { Overlay, mainVideo } from './overlay.ts';
import { type TitleGuess, guessTitle } from './prime.ts';

/** Most files downloaded per search: the free quota is 5 a day. */
const MAX_TRIES = 3;
/** A file whose last line starts over SPARE s after the video ends, allowing a 23.976 → 25 fps STRETCH, is another film or cut. */
const SPARE = 120;
const STRETCH = 25 / (24000 / 1001);
/** Shorter videos are likely trailers: their length says nothing about the film's. */
const MIN_FILM = 600;

/** The file shown for a title, remembered in chrome.storage.local under `pick:<title>|<year>`. */
type SavedFile = Pick<Candidate, 'fileId' | 'language' | 'release'>;

interface Reference {
  track: Track;
  cues: Cue[];
}

const overlay = new Overlay();
const card = new Card({ search: findSubtitles, loadFile, turnOff, openSettings });
let tracks: Track[] = [];
/** The non-forced track Prime fetched to show: the timing reference for files. */
let shownTrack: Track | undefined;
const pending = new Map<number, (m: Extract<HookMessage, { type: 'fetched' }>) => void>();
let nextId = 1;
/** Bumped to cancel the search or file load in progress. */
let runId = 0;
let busy = false;

function log(line: string) {
  console.log(`[SubFix] ${line}`);
}

function parse(text: string): Cue[] {
  return /<tt[\s>]/.test(text) ? parseTtml(text) : parseSrt(text);
}

function summary(cues: Cue[]): string {
  if (!cues.length) return '0 cues';
  return `${cues.length} cues, first ${formatTime(cues[0].start)}, last ${formatTime(cues[cues.length - 1].end)}`;
}

const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(2)} s`;

function fetchViaPage(url: string): Promise<string> {
  const id = nextId++;
  window.postMessage({ source: 'subfix-content', type: 'fetch', id, url } satisfies ContentMessage, location.origin);
  return new Promise((resolve, reject) => {
    pending.set(id, (m) => (m.text !== undefined ? resolve(m.text) : reject(new Error(m.error))));
  });
}

const isForced = (t: Track) => /forced/i.test(t.kind);
const referenceTrack = () => shownTrack ?? tracks.find((t) => !isForced(t));
const path = (url: string) => url.split('?')[0];

/** Fetch + parse once per track URL; cleared when another title's track list arrives. */
const fetched = new Map<string, Promise<Cue[]>>();

function cuesOf(t: Track): Promise<Cue[]> {
  if (!fetched.has(t.url)) fetched.set(t.url, fetchViaPage(t.url).then(parse));
  return fetched.get(t.url)!;
}

async function readTrack(t: Track) {
  try {
    log(`Track ${t.name} (${t.language}, ${t.kind}, ${t.format}): ${summary(await cuesOf(t))}`);
  } catch (e) {
    log(`Track ${t.name} (${t.language}): failed: ${e}`);
  }
}

/** Prime's track to sync files to, or undefined if there is none. */
async function reference(): Promise<Reference | undefined> {
  const track = referenceTrack();
  if (!track) return undefined;
  try {
    const cues = await cuesOf(track);
    return cues.length ? { track, cues } : undefined;
  } catch {
    return undefined; // readTrack logged it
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

function sync(ref: Reference, cues: Cue[]): { cues: Cue[]; rating: Rating } {
  const t0 = performance.now();
  const r = syncToReference(ref.cues, cues);
  const how = r.rating === 'poor' ? '' : ` (${describe(r.pieces)})`;
  log(`  synced to ${ref.track.name} in ${Math.round(performance.now() - t0)} ms: ${r.rating}${how}`);
  return r;
}

const good = (r: Rating | undefined) => r === 'excellent' || r === 'good';

/** Put cues on the video and say how well they fit. `rating` undefined: not synced (no Prime track). */
function display(cues: Cue[], name: string, rating: Rating | undefined, note?: string) {
  overlay.setCues(cues);
  card.on = true;
  const text =
    rating === undefined ? 'Shown as is · not synced'
    : good(rating) ? `In time · ${rating}`
    : rating === 'uncertain' ? 'Shown · timing uncertain'
    : 'Shown as is · does not match Prime’s timing';
  const why = rating === undefined ? 'Prime has no subtitle track here to sync to.' : '';
  card.show({ kind: 'status', tone: good(rating) ? 'ok' : 'warn', text, detail: [name, why, note].filter(Boolean).join('\n') });
}

// --- Finding subtitles on OpenSubtitles --------------------------------------------------

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });
const languageName = (code: string) => {
  try {
    return languageNames.of(code) ?? code;
  } catch {
    return code;
  }
};

async function send<R>(req: BgRequest): Promise<R> {
  const res = (await chrome.runtime.sendMessage(req)) as R | undefined;
  if (res === undefined) throw new Error('no answer from the SubFix background');
  return res;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const pickKey = (g: TitleGuess) => `pick:${norm(g.title)}|${g.year ?? ''}`;

/** Why a further candidate can't fit, from its metadata alone; `misfits` are releases that already didn't. */
function mismatch(c: Candidate, guess: TitleGuess, misfits: Set<string>): string | undefined {
  if (c.release && misfits.has(norm(c.release))) return 'same release as a file that did not fit';
  const years = c.release.match(/(?<!\d)(?:19|20)\d\d(?!\d)/g);
  if (guess.year && years && !years.some((y) => Math.abs(+y - guess.year!) <= 1)) return `release is from ${years.join('/')}`;
}

/** Why a downloaded file can't be for the video playing: its lines run far past the end. */
function wrongLength(cues: Cue[]): string | undefined {
  const duration = mainVideo()?.duration ?? NaN;
  const last = cues[cues.length - 1].start;
  if (Number.isFinite(duration) && duration > MIN_FILM && last > duration * STRETCH + SPARE) {
    return `last line at ${formatTime(last)}, video is ${formatTime(duration)}`;
  }
}

type Attempt =
  | { ok: true; cues: Cue[]; rating?: Rating; remaining?: number }
  | { ok: false; error: string; quota?: boolean; misfit?: boolean };

/** Download, check and sync one file. */
async function attempt(file: SavedFile, ref: Reference | undefined): Promise<Attempt> {
  let d: DownloadResponse;
  try {
    d = await send<DownloadResponse>({ type: 'download', fileId: file.fileId });
  } catch (e) {
    d = { ok: false, error: String(e) };
  }
  if (!d.ok) {
    log(`  download failed: ${d.error}`);
    return d;
  }
  const cues = parse(d.text);
  log(`  ${summary(cues)}`);
  if (!cues.length) return { ok: false, error: 'no subtitle lines in the file' };
  const tooLong = wrongLength(cues);
  if (tooLong) {
    log(`  rejected: ${tooLong}`);
    return { ok: false, error: tooLong, misfit: true };
  }
  if (!ref) return { ok: true, cues, remaining: d.remaining };
  return { ok: true, ...sync(ref, cues), remaining: d.remaining };
}

/** Search, download up to MAX_TRIES files in rank order, sync each to Prime's track and show the first that fits. */
async function findSubtitles(guess: TitleGuess) {
  const t0 = performance.now();
  const id = ++runId;
  const stale = () => id !== runId;
  busy = true;
  try {
    const settings = await loadSettings();
    if (stale()) return;
    if (!settings.apiKey) return card.show(NO_KEY);
    // No track list and no film-length video yet: likely a detail page or trailer.
    const duration = mainVideo()?.duration ?? NaN;
    if (!tracks.length && !(duration > MIN_FILM)) {
      return card.show({ kind: 'status', tone: 'warn', text: 'Start playing the film, then search again.', retry: guess });
    }
    await find(guess, settings, stale, t0);
  } finally {
    if (!stale()) busy = false;
  }
}

async function find(guess: TitleGuess, settings: Settings, stale: () => boolean, t0: number) {
  const label = titleText(guess);
  const key = pickKey(guess);
  const refReady = reference();
  const misfits = new Set<string>();
  const done = (file: SavedFile, a: Extract<Attempt, { ok: true }>, tried: string) => {
    const left = a.remaining !== undefined && a.remaining <= 2 ? `${a.remaining} downloads left today` : '';
    display(a.cues, file.release, a.rating, left);
    log(`Showing ${file.release} (${file.language}) ${seconds(t0)} after the click: ${a.rating ?? 'not synced'}; ${tried}.`);
    void chrome.storage.local.set({ [key]: { fileId: file.fileId, language: file.language, release: file.release } satisfies SavedFile });
  };

  // The file shown last time is cached by the background: no search, no download quota.
  let saved = (await chrome.storage.local.get(key))[key] as SavedFile | undefined;
  if (stale()) return;
  if (saved && !settings.languages.some((l) => l.toLowerCase() === saved?.language.toLowerCase())) saved = undefined;
  if (saved) {
    card.show({ kind: 'status', tone: 'busy', text: 'Loading the file you had last time…', detail: saved.release });
    log(`${label}: trying the file shown last time, ${saved.release} (file ${saved.fileId})`);
    const a = await attempt(saved, await refReady);
    if (stale()) return;
    if (a.ok && a.rating !== 'poor') return done(saved, a, 'shown last time');
    if (!a.ok && a.quota) return card.show(quotaView(settings, a.error));
    if (a.ok || a.misfit) misfits.add(norm(saved.release));
    log(a.ok ? '  no longer fits; searching again.' : '  searching instead.');
  }

  card.show({ kind: 'status', tone: 'busy', text: 'Searching…', detail: label });
  let res: SearchResponse;
  try {
    res = await send<SearchResponse>({ type: 'search', title: guess.title, year: guess.year, languages: settings.languages });
  } catch (e) {
    res = { ok: false, error: String(e) };
  }
  if (stale()) return;
  if (!res.ok) {
    log(`${label}: search failed: ${res.error}`);
    return card.show({ kind: 'status', tone: 'error', text: 'Search failed', detail: res.error, settings: true, retry: guess });
  }
  const languages = settings.languages.map(languageName).join(' or ');
  log(`${label}: ${res.candidates.length} ${settings.languages.join('/')} files found in ${seconds(t0)}`);
  if (!res.candidates.length) return card.show({ kind: 'status', tone: 'warn', text: `No ${languages} subtitles found for ${label}.`, retry: guess });
  const found = res.candidates.filter((c) => c.fileId !== saved?.fileId);

  const ref = await refReady;
  if (stale()) return;
  if (!ref) log('No Prime subtitle track to sync to: the file is shown as is.');
  const total = Math.min(MAX_TRIES, found.length);
  let tries = 0;
  let best: { file: Candidate; attempt: Extract<Attempt, { ok: true }> } | undefined;
  let quota = false;
  let error = '';
  for (const c of found) {
    if (tries === MAX_TRIES) break;
    const why = tries > 0 && mismatch(c, guess, misfits);
    if (why) {
      log(`Skip ${c.release}: ${why}`);
      continue;
    }
    tries++;
    card.show({ kind: 'status', tone: 'busy', text: `Trying ${tries} of ${total}…`, detail: c.release });
    log(`Try ${tries}/${total}: ${c.release} (${c.language}, file ${c.fileId}, rank ${Math.round(c.rank)})`);
    const a = await attempt(c, ref);
    if (stale()) return;
    if (!a.ok) {
      error = a.error;
      if (a.misfit) misfits.add(norm(c.release));
      quota = !!a.quota;
      if (quota) break;
      continue;
    }
    if (!ref || good(a.rating)) {
      best = { file: c, attempt: a };
      break;
    }
    if (a.rating === 'uncertain') best ??= { file: c, attempt: a };
    misfits.add(norm(c.release));
  }
  const tried = `${tries} file${tries === 1 ? '' : 's'} tried`;
  if (best) return done(best.file, best.attempt, tried);
  log(`${label}: nothing shown; ${tried}${quota ? ', download limit reached' : ''}.`);
  if (quota) return card.show(quotaView(settings, error));
  if (misfits.size) {
    const detail = 'Another film or cut? Check the title and year.';
    return card.show({ kind: 'status', tone: 'warn', text: 'No file found fits this video.', detail, retry: guess });
  }
  card.show({ kind: 'status', tone: 'error', text: 'Download failed', detail: error, retry: guess });
}

const NO_KEY: View = {
  kind: 'status',
  tone: 'warn',
  text: 'Add your OpenSubtitles API key',
  detail: 'SubFix searches OpenSubtitles with your own free key.',
  settings: true,
};

/** `message`: OpenSubtitles' own words, e.g. when the limit resets. */
function quotaView(settings: Settings, message: string): View {
  const login = settings.token ? '' : '\nWithout an account you get 5 files a day; log in with a free account in settings for 20.';
  return { kind: 'status', tone: 'error', text: 'Daily download limit reached', detail: message + login, settings: !settings.token };
}

// --- Card actions -----------------------------------------------------------------------

async function loadFile(f: File) {
  const id = ++runId;
  busy = true;
  try {
    card.show({ kind: 'status', tone: 'busy', text: 'Syncing…', detail: f.name });
    const text = await f.text();
    if (id !== runId) return;
    const cues = parse(text);
    log(`File ${f.name}: ${summary(cues)}`);
    if (!cues.length) return card.show({ kind: 'status', tone: 'error', text: 'No subtitle lines found', detail: f.name });
    const ref = await reference();
    if (id !== runId) return;
    if (!ref) {
      log('No Prime track to sync against; showing the file as is.');
      return display(cues, f.name, undefined);
    }
    const r = sync(ref, cues);
    display(r.rating === 'poor' ? cues : r.cues, f.name, r.rating);
  } catch (e) {
    log(`File ${f.name}: failed: ${e}`);
    card.show({ kind: 'status', tone: 'error', text: 'Could not read the file', detail: String(e) });
  } finally {
    if (id === runId) busy = false;
  }
}

function turnOff() {
  runId++;
  busy = false;
  overlay.clear();
  card.on = false;
  log('Subtitles off.');
  void start();
}

function openSettings() {
  chrome.runtime.sendMessage({ type: 'open-options' } satisfies BgRequest).catch(() => {});
}

/** The first question: the API key if missing, else "Is this <title>?" (or the title form). */
async function start() {
  const settings = await loadSettings();
  if (busy || card.on) return;
  const guess = guessTitle();
  card.show(!settings.apiKey ? NO_KEY : guess ? { kind: 'ask', guess } : { kind: 'form' });
}

/** Another title's tracks: drop what belongs to the last one. */
function newTitle() {
  fetched.clear();
  shownTrack = undefined;
  runId++;
  busy = false;
  overlay.clear();
  card.on = false;
  if (card.isOpen) void start();
}

window.addEventListener('message', (e: MessageEvent<HookMessage>) => {
  if (e.source !== window || e.data?.source !== 'subfix-hook') return;
  const m = e.data;
  if (m.type === 'fetched') {
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  } else if (m.type === 'tracks') {
    // Prime fetches playback resources several times per film: only a different list is a new title.
    const paths = (list: Track[]) => list.map((t) => path(t.url)).sort().join('\n');
    if (paths(m.tracks) === paths(tracks)) return;
    const first = !tracks.length;
    tracks = m.tracks;
    log(`Found ${tracks.length} subtitle tracks in ${path(m.endpoint)}: ${tracks.map((t) => t.language).join(', ')}`);
    if (!first) newTitle();
  } else if (m.type === 'track-used') {
    const t = tracks.find((x) => path(x.url) === path(m.url));
    if (t && !isForced(t) && t !== shownTrack) {
      shownTrack = t;
      log(`Prime is showing ${t.name}; files sync to it.`);
      readTrack(t);
    }
  } else if (m.type === 'resources-without-tracks') {
    log(`Playback resources without subtitle tracks (${path(m.endpoint)}); top-level keys: ${m.keys.join(', ')}`);
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg !== 'toggle-panel' || window !== window.top) return;
  if (card.toggle() && !busy && !card.on) void start();
});

// The API key was just saved in the options page: move on to the title question.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings && card.isOpen && card.view === NO_KEY) void start();
});
