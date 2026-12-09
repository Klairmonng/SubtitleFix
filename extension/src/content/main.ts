import { type Memory, type Outcome, type Step, chooseFile, good, lengthMismatch, parseSubtitles } from '../core/choose.ts';
import { type Cue, formatTime } from '../core/cues.ts';
import { type Piece, type Rating, syncToReference } from '../core/sync.ts';
import { type ContentMessage, type HookMessage, type Track, selfOrigin } from '../page/messages.ts';
import type { BgRequest, DownloadResponse, SearchResponse } from '../shared/bg-messages.ts';
import { languageName } from '../shared/languages.ts';
import { MAX_POSITION, hotkey } from '../shared/look.ts';
import { type Settings, loadSettings, saveSettings } from '../shared/settings.ts';
import { siteFor } from '../sites/sites.ts';
import type { TitleGuess } from '../sites/types.ts';
import { Card, type View, titleText } from './card.ts';
import { Overlay, mainVideo } from './overlay.ts';

/** A track that hasn't arrived by then never will (HLS tracks of a long film join hundreds of segments). */
const FETCH_TIMEOUT_MS = 60_000;

const site = siteFor(location.hostname);
/** The latest title the page-world sniffer read. */
let sniffedTitle: TitleGuess | undefined;
const guessTitle = () => site.guessTitle(sniffedTitle);

interface Reference {
  track: Track;
  cues: Cue[];
}

const overlay = new Overlay((hide) => site.hideCaptions(hide));
const card = new Card({ search: findSubtitles, loadFile, turnOff, openSettings, closed });
let tracks: Track[] = [];
/** The non-forced track the site fetched to show: the timing reference for files. */
let shownTrack: Track | undefined;
const pending = new Map<number, (m: Extract<HookMessage, { type: 'loaded' }>) => void>();
let nextId = 1;
/** Bumped to cancel the search or file load in progress. */
let runId = 0;
let busy = false;
/** Language of the OpenSubtitles file on the video; undefined for a file loaded from disk. */
let shownLanguage: string | undefined;

function log(line: string) {
  console.log(`[SubFix] ${line}`);
}

function summary(cues: Cue[]): string {
  if (!cues.length) return '0 cues';
  return `${cues.length} cues, first ${formatTime(cues[0].start)}, last ${formatTime(cues[cues.length - 1].end)}`;
}

const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(2)} s`;

/** The track's subtitle text, loaded in the page (the site's sniffer may assemble it, e.g. from HLS segments). */
function loadViaPage(track: Track): Promise<string> {
  const id = nextId++;
  window.postMessage({ source: 'subfix-content', type: 'load', id, track } satisfies ContentMessage, selfOrigin());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('timed out'));
    }, FETCH_TIMEOUT_MS);
    pending.set(id, (m) => {
      clearTimeout(timer);
      if (m.text !== undefined) resolve(m.text);
      else reject(new Error(m.error));
    });
  });
}

const isForced = (t: Track) => /forced/i.test(t.kind);
const referenceTrack = () => shownTrack ?? tracks.find((t) => !isForced(t));
const path = (url: string) => url.split('?')[0];

/** Fetch + parse once per track URL (again after a failure); cleared when another title's track list arrives. */
const fetched = new Map<string, Promise<Cue[]>>();

function cuesOf(t: Track): Promise<Cue[]> {
  let cues = fetched.get(t.url);
  if (!cues) {
    cues = loadViaPage(t).then(parseSubtitles);
    cues.catch(() => fetched.delete(t.url));
    fetched.set(t.url, cues);
  }
  return cues;
}

async function readTrack(t: Track) {
  try {
    log(`Track ${t.name} (${t.language}, ${t.kind}, ${t.format}): ${summary(await cuesOf(t))}`);
  } catch (e) {
    log(`Track ${t.name} (${t.language}): failed: ${e}`);
  }
}

/** Why the last reference() found no track to sync to, when the site has one but it failed to load. */
let referenceError: string | undefined;
/** True while the page-world sniffer is still fetching tracks loaded before SubFix attached. */
let scanningTracks = false;
const scanWaiters: (() => void)[] = [];

function waitForTracksScan(): Promise<void> {
  if (!scanningTracks) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, 3000);
    function done() {
      clearTimeout(timer);
      const i = scanWaiters.indexOf(done);
      if (i >= 0) scanWaiters.splice(i, 1);
      resolve();
    }
    scanWaiters.push(done);
  });
}

/** The site's track to sync files to, or undefined if there is none that belongs to this video. */
async function reference(duration: number): Promise<Reference | undefined> {
  referenceError = undefined;
  if (!referenceTrack() && scanningTracks) await waitForTracksScan();
  const track = referenceTrack();
  if (!track) return undefined;
  let cues: Cue[];
  try {
    cues = await cuesOf(track);
  } catch (e) {
    referenceError = `Could not read ${site.name}’s ${track.name} track: ${String(e).replace(/^(Error: )+/, '')}`;
    log(referenceError);
    return undefined;
  }
  // E.g. a trailer's track list while the film plays.
  const wrong = Number.isFinite(duration) && lengthMismatch(cues, duration);
  if (wrong) log(`Track ${track.name} is not this video's (${wrong}); not syncing to it.`);
  return cues.length && !wrong ? { track, cues } : undefined;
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

/** The user's languages other than the one on the video. */
const otherLanguages = (settings: Settings) => settings.languages.filter((l) => l.toLowerCase() !== shownLanguage?.toLowerCase());

/** Put cues on the video and say how well they fit. `rating` undefined: not synced (no site track). */
function display(cues: Cue[], name: string, rating: Rating | undefined, settings: Settings, guess?: TitleGuess, note?: string) {
  overlay.setCues(cues);
  card.on = true;
  card.switchTo = guess && { guess, languages: otherLanguages(settings) };
  const text =
    rating === undefined ? 'Shown as is · not synced'
    : good(rating) ? `In time · ${rating}`
    : rating === 'uncertain' ? 'Shown · timing uncertain'
    : `Shown as is · does not match ${site.name}’s timing`;
  const why = rating === undefined ? (referenceError ?? `${site.name} has no subtitle track here to sync to.`) : '';
  card.show({ kind: 'status', tone: good(rating) ? 'ok' : 'warn', text, detail: [name, why, note].filter(Boolean).join('\n') });
}

// --- Finding subtitles on OpenSubtitles --------------------------------------------------

async function send<R>(req: BgRequest): Promise<R> {
  const res = (await chrome.runtime.sendMessage(req)) as R | undefined;
  if (res === undefined) throw new Error('no answer from the SubFix background');
  return res;
}

const failed = (e: unknown) => ({ ok: false as const, error: String(e) });
const memoryKey = (g: TitleGuess) =>
  `title:${g.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')}|${g.episode ? `s${g.season}e${g.number}` : (g.year ?? '')}`;
/** An episode needs its season and number to be searched. */
const searchable = (g: TitleGuess) => !g.episode || (g.season !== undefined && g.number !== undefined);

/** Search, try files and show the first that fits (see chooseFile), reporting progress on the card. `only`: this language instead of the user's. */
async function findSubtitles(guess: TitleGuess, only?: string) {
  const t0 = performance.now();
  const id = ++runId;
  const stale = () => id !== runId;
  busy = true;
  try {
    const settings = await loadSettings();
    if (stale()) return;
    if (!searchable(guess)) return card.show({ kind: 'form', guess });
    const label = titleText(guess);
    const key = memoryKey(guess);
    const languages = only ? [only] : settings.languages;
    const duration = mainVideo()?.duration ?? NaN;
    const ref = await reference(duration);
    if (stale()) return;
    log(`${label}: searching ${languages.join('/')}${ref ? `, syncing to ${ref.track.name}` : `, no ${site.name} track to sync to`}`);
    const refUrl = ref?.track.url ?? '';
    const outcome = await chooseFile(
      { year: guess.year, languages, duration },
      {
        search: () =>
          send<SearchResponse>({ type: 'search', title: guess.title, year: guess.year, season: guess.season, number: guess.number, languages }).catch(failed),
        download: (fileId) => send<DownloadResponse>({ type: 'download', fileId }).catch(failed),
        sync: ref && ((cues) => sync(ref, cues)),
        load: async () => {
          const m = (await chrome.storage.local.get(key))[key] as (Memory & { refUrl?: string }) | undefined;
          if (!m) return { misfits: [] };
          // Misfits stored against a different (or unrecorded) reference track must not block new tries.
          return m.refUrl !== refUrl ? { ...m, misfits: [] } : m;
        },
        save: (memory) => chrome.storage.local.set({ [key]: { ...memory, refUrl } }),
        step: (s) => card.show(stepView(s, label)),
        log,
        stale,
      },
    );
    if (stale()) return;
    report(outcome, guess, settings, languages, t0);
  } finally {
    if (!stale()) busy = false;
  }
}

function stepView(s: Step, label: string): View {
  if (s.kind === 'reuse') return { kind: 'status', tone: 'busy', text: 'Loading the file you had last time…', detail: s.file.release };
  if (s.kind === 'search') return { kind: 'status', tone: 'busy', text: 'Searching…', detail: label };
  return { kind: 'status', tone: 'busy', text: `Trying ${s.n} of ${s.total}…`, detail: s.file.release };
}

function report(o: Outcome, guess: TitleGuess, settings: Settings, languages: string[], t0: number) {
  const label = titleText(guess);
  const retry = { kind: 'status', retry: guess } as const;
  switch (o.kind) {
    case 'shown': {
      const left = o.remaining !== undefined && o.remaining <= 2 ? `${o.remaining} downloads left today` : '';
      shownLanguage = o.file.language;
      display(o.cues, o.file.release, o.rating, settings, guess, left);
      log(`Showing ${o.file.release} (${o.file.language}) ${seconds(t0)} after the click: ${o.rating ?? 'not synced'}; ${o.downloads} new download(s).`);
      return;
    }
    case 'no-film':
      return card.show({ ...retry, tone: 'warn', text: 'Start playing the film, then search again.' });
    case 'search-failed':
      log(`${label}: search failed: ${o.error}`);
      return card.show({ ...retry, tone: 'error', text: 'Search failed', detail: o.error, settings: true });
    case 'no-results': {
      const names = languages.map(languageName).join(' or ');
      return card.show({ ...retry, tone: 'warn', text: `No ${names} subtitles found for ${label}.` });
    }
    case 'quota':
      log(`${label}: download limit reached.`);
      return card.show(quotaView(settings, o.error));
    case 'no-fit': {
      log(`${label}: nothing fits; ${o.downloads} new download(s), ${o.untried} file(s) left to try.`);
      const hint = guess.episode ? 'Another cut or episode? Check the title, season and episode.' : 'Another film or cut? Check the title and year.';
      const action = o.fallback && {
        label: 'Show anyway (unsynced)',
        run: () => {
          shownLanguage = o.fallback!.file.language;
          display(o.fallback!.cues, o.fallback!.file.release, 'poor', settings, guess);
        },
      };
      return card.show(
        o.untried
          ? { ...retry, tone: 'warn', text: 'No file fits this video yet.', detail: 'Search again to try the next files.', action }
          : { ...retry, tone: 'warn', text: 'No file found fits this video.', detail: hint, action },
      );
    }
    case 'download-failed':
      return card.show({ ...retry, tone: 'error', text: 'Download failed', detail: o.error });
  }
}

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
    const cues = parseSubtitles(text);
    log(`File ${f.name}: ${summary(cues)}`);
    if (!cues.length) return card.show({ kind: 'status', tone: 'error', text: 'No subtitle lines found', detail: f.name });
    const ref = await reference(mainVideo()?.duration ?? NaN);
    const settings = await loadSettings();
    if (id !== runId) return;
    shownLanguage = undefined;
    const guess = guessTitle();
    if (!ref) {
      log(`No ${site.name} track to sync against; showing the file as is.`);
      return display(cues, f.name, undefined, settings, guess);
    }
    const r = sync(ref, cues);
    display(r.rating === 'poor' ? cues : r.cues, f.name, r.rating, settings, guess);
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

/** × while working: show nothing from that search. */
function closed() {
  if (!busy) return;
  runId++;
  busy = false;
  log('Closed; search cancelled.');
}

function openSettings() {
  chrome.runtime.sendMessage({ type: 'open-options' } satisfies BgRequest).catch(() => {});
}

/** The first question: "Is this <title>?" (or the title form). */
async function start() {
  if (busy || card.on) return;
  const guess = guessTitle();
  card.show(guess && searchable(guess) ? { kind: 'ask', guess } : { kind: 'form', guess });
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
  if (m.type === 'loaded') {
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  } else if (m.type === 'title') {
    sniffedTitle = m.guess;
  } else if (m.type === 'tracks') {
    // Players fetch their track list several times per film: only a different list is a new title.
    const paths = (list: Track[]) => list.map((t) => path(t.url)).sort().join('\n');
    if (paths(m.tracks) === paths(tracks)) return;
    // A list that keeps every track of the last one is the same film with more tracks found (any other site).
    const grown = tracks.every((t) => m.tracks.some((x) => path(x.url) === path(t.url)));
    tracks = m.tracks;
    log(`Found ${tracks.length} subtitle tracks in ${path(m.endpoint)}: ${tracks.map((t) => t.language).join(', ')}`);
    if (!grown) newTitle();
  } else if (m.type === 'track-used') {
    const t = tracks.find((x) => x.url === m.url) ?? tracks.find((x) => path(x.url) === path(m.url));
    if (t && !isForced(t) && t !== shownTrack) {
      shownTrack = t;
      log(`${site.name} is showing ${t.name}; files sync to it.`);
      readTrack(t);
    }
  } else if (m.type === 'tracks-scan') {
    scanningTracks = !m.done;
    if (m.done) scanWaiters.splice(0).forEach((fn) => fn());
  }
});

// The background sends this to the one frame that should show the card.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg !== 'toggle-panel') return;
  if (card.toggle() && !busy && !card.on) void start();
});

// Nudge and move our subtitles while they show (keys in look.ts); the player doesn't see these keys.
window.addEventListener(
  'keydown',
  (e) => {
    const key = overlay.active && hotkey(e);
    const target = e.composedPath()[0];
    if (!key || (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|SUBFIX-UI)$/.test(target.tagName)))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if ('nudge' in key) {
      overlay.offset = Math.round((overlay.offset + key.nudge) * 10) / 10;
      const s = overlay.offset;
      overlay.toast(`Subtitles ${s > 0 ? '+' : ''}${s.toFixed(1)} s${s > 0 ? ' (later)' : s < 0 ? ' (earlier)' : ''}`);
      log(`Nudged: ${s.toFixed(1)} s`);
    } else {
      void loadSettings().then((s) => {
        const position = Math.min(MAX_POSITION, Math.max(0, s.position + key.move));
        overlay.toast(`Position ${position}%`);
        return saveSettings({ position });
      });
    }
  },
  true,
);

void loadSettings().then((s) => overlay.setLook(s));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  void loadSettings().then((s) => {
    overlay.setLook(s);
    // Languages changed in Settings: offer the new ones.
    if (card.on && card.switchTo && card.view) {
      card.switchTo = { ...card.switchTo, languages: otherLanguages(s) };
      card.show(card.view);
    }
  });
});
