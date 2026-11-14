/**
 * Which OpenSubtitles file to show for a title: the decision logic behind the card's search.
 * Search, download, sync and storage are injected, so this runs (and is tested) without a browser.
 */
import type { Candidate, DownloadResponse, FileId, SearchResponse } from '../shared/bg-messages.ts';
import { type Cue, formatTime } from './cues.ts';
import { parseSrt } from './srt.ts';
import type { Rating } from './sync.ts';
import { parseTtml } from './ttml.ts';

/** New files downloaded per search at most: the free quota is 5 a day. */
const MAX_DOWNLOADS = 3;
/** Shorter videos are trailers or clips: nothing is downloaded for them. */
const MIN_FILM = 600;
/** Lines may run this far past the end, after a 23.976 → 25 fps stretch. */
const SPARE = 120;
const STRETCH = 25 / (24000 / 1001);

export type FileRef = Pick<Candidate, 'fileId' | 'language' | 'release'>;

/** Source prefix of a FileId ('os' for numeric OpenSubtitles REST v1 IDs, else the prefix before ':'). */
const sourceOf = (fileId: FileId): string => (typeof fileId === 'number' ? 'os' : fileId.split(':')[0]);

/** Kept per title between searches. */
export interface Memory {
  /** The file shown last time; the background caches it, so trying it again is free. */
  pick?: FileRef;
  /** Files that did not fit this title's video: never downloaded again. */
  misfits: FileRef[];
}

interface Wanted {
  year?: number;
  /** The user's languages, most wanted first. */
  languages: string[];
  /** Length of the video playing, in seconds (NaN when unknown). */
  duration: number;
}

export interface Io {
  search(): Promise<SearchResponse>;
  download(fileId: FileId): Promise<DownloadResponse>;
  /** Fits cues to Prime's track; absent when there is no track, and files are shown as they are. */
  sync?: (cues: Cue[]) => { cues: Cue[]; rating: Rating };
  load(): Promise<Memory>;
  save(memory: Memory): Promise<void>;
  /** Progress for the card. */
  step(step: Step): void;
  log(line: string): void;
  /** True once the user moved on: stop and show nothing. */
  stale(): boolean;
}

export type Step =
  | { kind: 'reuse'; file: FileRef }
  | { kind: 'search' }
  | { kind: 'try'; file: FileRef; n: number; total: number };

export type Outcome =
  | { kind: 'shown'; file: FileRef; cues: Cue[]; rating?: Rating; remaining?: number; downloads: number }
  | { kind: 'no-film' }
  | { kind: 'search-failed'; error: string }
  | { kind: 'no-results' }
  | { kind: 'quota'; error: string }
  /** `untried`: candidates left for the next search; `fallback`: first valid-length file that rated poor. */
  | { kind: 'no-fit'; downloads: number; untried: number; fallback?: { file: FileRef; cues: Cue[] } }
  | { kind: 'download-failed'; error: string }
  | { kind: 'cancelled' };

export function parseSubtitles(text: string): Cue[] {
  return /<tt[\s>]/.test(text) ? parseTtml(text) : parseSrt(text);
}

/**
 * Why cues can't be a whole film's subtitles for a video `duration` s long, or undefined.
 * A film's lines end between its middle and its end (allowing a frame-rate stretch).
 */
export function lengthMismatch(cues: Cue[], duration: number): string | undefined {
  if (!cues.length) return 'no lines';
  const last = cues[cues.length - 1].start;
  if (last > duration * STRETCH + SPARE || last < duration / 2) {
    return `last line at ${formatTime(last)}, video is ${formatTime(duration)}`;
  }
}

export const good = (r: Rating | undefined) => r === 'excellent' || r === 'good';
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Why a candidate can't fit, from its metadata alone. */
function mismatch(c: FileRef, year: number | undefined, misfitReleases: Set<string>): string | undefined {
  if (c.release && misfitReleases.has(norm(c.release))) return 'same release as a file that did not fit';
  const years = c.release.match(/(?<!\d)(?:19|20)\d\d(?!\d)/g);
  if (year && years && !years.some((y) => Math.abs(+y - year) <= 1)) return `release is from ${years.join('/')}`;
}

type Attempt =
  | { ok: true; cues: Cue[]; rating?: Rating; remaining?: number; rawCues: Cue[] }
  | { ok: false; error: string; quota?: boolean; misfit?: boolean };

interface Found {
  file: FileRef;
  attempt: Extract<Attempt, { ok: true }>;
}

const CANCELLED: Outcome = { kind: 'cancelled' };

/**
 * The file shown last time when it still fits well; otherwise the search results in rank order,
 * skipping files that did not fit before or can't fit, downloading at most MAX_DOWNLOADS new ones.
 * Stops at the first excellent/good fit, else keeps the first uncertain one. What was learnt is
 * saved on every way out, so the next search goes on with files not tried yet.
 */
export async function chooseFile(wanted: Wanted, io: Io): Promise<Outcome> {
  const { duration, languages } = wanted;
  if (!(Number.isFinite(duration) && duration > MIN_FILM)) return { kind: 'no-film' };

  const memory = await io.load();
  const misfits = [...memory.misfits];
  /** Tried this time and fitting, but not well enough to stop at. */
  const passed: FileRef[] = [];
  let best: Found | undefined;
  let fallback: { file: FileRef; cues: Cue[] } | undefined;
  const usable = memory.pick && languages.some((l) => l.toLowerCase() === memory.pick!.language.toLowerCase());
  let kept = usable ? memory.pick : undefined;
  let downloads = 0;

  async function attempt(file: FileRef): Promise<Attempt> {
    const d = await io.download(file.fileId);
    if (!d.ok) {
      io.log(`  download failed: ${d.error}`);
      return d;
    }
    const cues = parseSubtitles(d.text);
    const wrong = lengthMismatch(cues, duration);
    io.log(`  ${cues.length} lines${wrong ? `, rejected: ${wrong}` : ''}`);
    if (wrong) return { ok: false, error: wrong, misfit: true };
    return { ok: true, remaining: d.remaining, rawCues: cues, ...(io.sync ? io.sync(cues) : { cues }) };
  }

  const shown = (found: Found): Outcome => ({ kind: 'shown', file: found.file, ...found.attempt, downloads });

  async function run(): Promise<Outcome> {
    if (io.stale()) return CANCELLED;
    if (kept) {
      io.step({ kind: 'reuse', file: kept });
      io.log(`Trying the file shown last time: ${kept.release} (file ${kept.fileId})`);
      const a = await attempt(kept);
      if (io.stale()) return CANCELLED;
      if (!a.ok && a.quota) return { kind: 'quota', error: a.error };
      if (a.ok && (!io.sync || good(a.rating))) {
        best = { file: kept, attempt: a };
        return shown(best);
      }
      if (a.ok && a.rating === 'uncertain') {
        best = { file: kept, attempt: a };
        passed.push(kept);
      } else if (a.ok || a.misfit) {
        misfits.push(kept);
        kept = undefined;
      }
    }

    io.step({ kind: 'search' });
    const res = await io.search();
    if (io.stale()) return CANCELLED;
    if (!res.ok) return best ? shown(best) : { kind: 'search-failed', error: res.error };
    const known = new Set([...misfits, ...passed].map((f) => f.fileId));
    const fresh = [...res.candidates].sort((a, b) => b.rank - a.rank).filter((c) => !known.has(c.fileId));
    io.log(`${res.candidates.length} files found, ${fresh.length} not tried before`);
    if (!res.candidates.length) return { kind: 'no-results' };
    const quotaSources = new Set<string>();
    const cantFit = (c: FileRef) => mismatch(c, wanted.year, new Set([...misfits, ...passed].map((f) => norm(f.release)).filter(Boolean)));
    const total = Math.min(MAX_DOWNLOADS, fresh.length);
    let quota = '';
    let error = '';
    let checked = 0;
    let next = 0;
    while (next < fresh.length && downloads < MAX_DOWNLOADS) {
      const c = fresh[next++];
      if (quotaSources.has(sourceOf(c.fileId))) continue;
      const why = cantFit(c);
      if (why) {
        io.log(`Skip ${c.release}: ${why}`);
        continue;
      }
      downloads++;
      io.step({ kind: 'try', file: c, n: downloads, total });
      io.log(`Try ${downloads}/${total}: ${c.release} (${c.language}, file ${c.fileId})`);
      const a = await attempt(c);
      if (io.stale()) return CANCELLED;
      if (!a.ok && a.quota) {
        quota = a.error;
        quotaSources.add(sourceOf(c.fileId));
        downloads--;
        continue;
      }
      if (!a.ok && !a.misfit) {
        error = a.error;
        continue;
      }
      checked++;
      if (!a.ok) misfits.push(c);
      else if (!io.sync || good(a.rating)) {
        best = { file: c, attempt: a };
        break;
      } else if (a.rating === 'uncertain') {
        best ??= { file: c, attempt: a };
        passed.push(c);
      } else {
        fallback ??= { file: c, cues: a.rawCues };
        misfits.push(c);
      }
    }
    if (best) return shown(best);
    if (quota) return { kind: 'quota', error: quota };
    if (error && !checked) return { kind: 'download-failed', error };
    return { kind: 'no-fit', downloads, untried: fresh.slice(next).filter((c) => !cantFit(c)).length, ...(fallback && { fallback }) };
  }

  try {
    return await run();
  } finally {
    const shownId = best?.file.fileId;
    // A pick in another language stays until a file in this one is shown (switching language and back is free).
    await io.save({ pick: best?.file ?? (usable ? kept : memory.pick), misfits: [...misfits, ...passed.filter((f) => f.fileId !== shownId)] });
  }
}
