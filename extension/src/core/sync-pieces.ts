import {
  LAGS, MAX_OFFSET, PULSE, STEP, type Spans, argmax, lagProfile, pointScores, pulses, refineOffset,
} from './sync-match.ts';

/** Cues per step of the segmentation. */
const BLOCK = 8;
/** What a change of offset costs, in perfectly matched lines it has to win back. */
const SPLIT_PENALTY = 6 * PULSE;
/** Peak over the best other peak a piece needs; chance pieces stay near 1. */
const MIN_STRENGTH = 1.3;
/** Neighbours whose offsets differ by less are one piece: subtitler jitter, not a cut. */
const MIN_CUT = 0.5;

/** Cues from index `first` up to the next run's `first` get `offset`. */
export interface Run {
  first: number;
  offset: number;
}

/** Lags a piece may take: STEP grids of ±MAX_OFFSET around each center, merged where they touch. */
interface Grid {
  windows: { lo: number; n: number }[];
  lags: Float64Array;
}

/**
 * Piece-wise offsets that follow cuts, or null when there is no plausible split.
 * `xs` are the candidate's cue starts already scaled by the frame-rate ratio; pieces are
 * searched within MAX_OFFSET of each of `centers` (the single best shift, plus any far
 * shift a stretch of lines agrees on).
 */
export function findCuts(xs: Float64Array, ref: Spans, centers: number[], duration: number): Run[] | null {
  const g = grid(centers);
  let runs = joinClose(xs, ref, segment(xs, ref, g));
  if (runs.length < 2 || !plausible(runs, g, duration)) return null;
  refineBoundaries(xs, ref, runs);
  runs = mergeWeak(xs, ref, runs, g);
  for (let j = 0; j < runs.length; j++) runs[j].offset = refineOffset(pulses(piece(xs, runs, j)), ref, runs[j].offset, 0.3);
  runs = joinClose(xs, ref, runs);
  if (runs.length < 2) return null;
  refineBoundaries(xs, ref, runs);
  return runs;
}

/** Join neighbours whose offsets differ by less than MIN_CUT; the joined piece gets its own best offset. */
function joinClose(xs: Float64Array, ref: Spans, runs: Run[]): Run[] {
  for (let j = 1; j < runs.length; ) {
    if (Math.abs(runs[j].offset - runs[j - 1].offset) >= MIN_CUT) {
      j++;
      continue;
    }
    const a = piece(xs, runs, j - 1).length;
    const b = piece(xs, runs, j).length;
    const guess = (runs[j - 1].offset * a + runs[j].offset * b) / (a + b);
    runs.splice(j, 1);
    runs[j - 1].offset = refineOffset(pulses(piece(xs, runs, j - 1)), ref, guess, 0.3);
    j = Math.max(1, j - 1); // the new offset may now be close to the piece before
  }
  return runs;
}

function grid(centers: number[]): Grid {
  const windows: { lo: number; n: number }[] = [];
  for (const lo of centers.map((c) => Math.round(c / STEP) * STEP - MAX_OFFSET).sort((a, b) => a - b)) {
    const w = windows[windows.length - 1];
    if (w && lo <= w.lo + w.n * STEP) w.n = Math.round((lo - w.lo) / STEP) + LAGS;
    else windows.push({ lo, n: LAGS });
  }
  const lags = new Float64Array(windows.reduce((sum, w) => sum + w.n, 0));
  let at = 0;
  for (const w of windows) for (let k = 0; k < w.n; k++) lags[at++] = w.lo + k * STEP;
  return { windows, lags };
}

/** lagProfile over every window of the grid, end to end. */
function profile(xs: Float64Array, ref: Spans, g: Grid): Float64Array {
  const x = pulses(xs);
  const out = new Float64Array(g.lags.length);
  let at = 0;
  for (const w of g.windows) {
    out.set(lagProfile(x, ref, w.lo, STEP, w.n), at);
    at += w.n;
  }
  return out;
}

function piece(xs: Float64Array, runs: Run[], j: number): Float64Array {
  return xs.subarray(runs[j].first, j + 1 < runs.length ? runs[j + 1].first : xs.length);
}

/** Viterbi over blocks of cues: each block takes a lag of the grid; changing lag costs SPLIT_PENALTY. */
function segment(xs: Float64Array, ref: Spans, g: Grid): Run[] {
  const n = g.lags.length;
  const blocks = Math.ceil(xs.length / BLOCK);
  const jumped = new Uint8Array(blocks * n);
  const best = new Int32Array(blocks);
  let prev: Float64Array = new Float64Array(0);
  for (let b = 0; b < blocks; b++) {
    const cur = profile(xs.subarray(b * BLOCK, (b + 1) * BLOCK), ref, g);
    if (b > 0) {
      const jump = prev[best[b - 1]] - SPLIT_PENALTY;
      for (let k = 0; k < n; k++) {
        if (jump > prev[k]) {
          cur[k] += jump;
          jumped[b * n + k] = 1;
        } else cur[k] += prev[k];
      }
    }
    best[b] = argmax(cur);
    prev = cur;
  }
  const runs: Run[] = [];
  let k = best[blocks - 1];
  for (let b = blocks - 1; b >= 0; b--) {
    const offset = g.lags[k];
    if (runs.length && runs[0].offset === offset) runs[0].first = b * BLOCK;
    else runs.unshift({ first: b * BLOCK, offset });
    if (b > 0 && jumped[b * n + k]) k = best[b - 1];
  }
  return runs;
}

function plausible(runs: Run[], g: Grid, duration: number): boolean {
  const allowed = 1 + Math.ceil(duration / 60 / 15);
  if (runs.length > Math.max(3, Math.min(8, allowed))) return false;
  // a piece pinned to the edge of the search range is a sign of a false match
  return runs.every((r) => g.windows.some((w) => r.offset >= w.lo + 2 && r.offset <= w.lo + (w.n - 1) * STEP - 2));
}

/**
 * Move each cut to the cue where the lines really change over: the lines before it fit
 * the left offset best and the lines after it the right one. Lines that start together
 * stay together, so a piece can be described by its start time.
 */
function refineBoundaries(xs: Float64Array, ref: Spans, runs: Run[]): void {
  for (let j = 1; j < runs.length; j++) {
    const lo = runs[j - 1].first + 1; // every piece keeps at least one line
    const hi = j + 1 < runs.length ? runs[j + 1].first - 1 : xs.length - 1;
    if (hi < lo) continue;
    const span = xs.subarray(lo, hi);
    const left = pointScores(span, runs[j - 1].offset, ref);
    const right = pointScores(span, runs[j].offset, ref);
    let total = 0;
    for (const v of right) total += v;
    let bestTotal = -Infinity;
    for (let b = lo; b <= hi; b++) {
      if (b > lo) total += left[b - 1 - lo] - right[b - 1 - lo];
      if (total > bestTotal && xs[b - 1] < xs[b]) {
        bestTotal = total;
        runs[j].first = b;
      }
    }
  }
}

/**
 * How clearly each piece's own shift stands out: its peak over the best peak at any other
 * shift (plus one line's worth). A real piece lines up at exactly one shift; a false one is
 * noise that scored a bit higher than more noise. (The desktop's z against all shifts fails
 * here: start pulses are sparse, so a few chance coincidences already look significant.)
 */
function strengths(xs: Float64Array, ref: Spans, runs: Run[], g: Grid): number[] {
  return runs.map((r, j) => {
    const prof = profile(piece(xs, runs, j), ref, g);
    let near = 0;
    let other = 0;
    for (let k = 0; k < prof.length; k++) {
      const d = Math.abs(g.lags[k] - r.offset);
      if (d <= 0.5) near = Math.max(near, prof[k]);
      else if (d > 1) other = Math.max(other, prof[k]);
    }
    return near / (other + PULSE);
  });
}

/** Drop pieces that don't stand out; their lines go to the larger neighbour. */
function mergeWeak(xs: Float64Array, ref: Spans, runs: Run[], g: Grid): Run[] {
  const size = (j: number) => (j + 1 < runs.length ? runs[j + 1].first : xs.length) - runs[j].first;
  while (runs.length > 1) {
    const strength = strengths(xs, ref, runs, g);
    let weakest = 0;
    for (let j = 1; j < strength.length; j++) if (strength[j] < strength[weakest]) weakest = j;
    if (strength[weakest] >= MIN_STRENGTH) break;
    const last = runs.length - 1;
    const into = weakest === 0 ? 1 : weakest === last ? last - 1 : size(weakest - 1) >= size(weakest + 1) ? weakest - 1 : weakest + 1;
    if (into > weakest) runs[into].first = runs[weakest].first;
    runs.splice(weakest, 1);
    runs = joinClose(xs, ref, runs);
    refineBoundaries(xs, ref, runs);
  }
  return runs;
}
