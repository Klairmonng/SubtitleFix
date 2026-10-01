/**
 * Subtitle-to-subtitle timing correction.
 *
 * The reference is the streaming site's own track (any language); the candidate is a
 * downloaded file. Both are reduced to pulses on their cue starts, since line breaks,
 * durations and wording differ between subtitlers but the moment a line starts doesn't.
 * The best shift is searched for every common frame-rate ratio, then a piece-wise pass
 * follows cuts (scenes added or removed), with guard rails like the desktop app's (sync.py):
 * a split is only kept when it is plausible, every piece clearly stands out, and the result
 * beats one shift. Trying every frame-rate ratio is ffsubsync's idea (MIT, github.com/smacke/ffsubsync).
 */
import type { Cue } from './cues.ts';
import { type Fit, type Rating, evaluate, label, rank } from './sync-fit.ts';
import { LAGS, MAX_OFFSET, PULSE, STEP, type Spans, argmax, lagProfile, pulses, refineOffset, voteShift } from './sync-match.ts';
import { type Run, findCuts } from './sync-pieces.ts';

export type { Rating } from './sync-fit.ts';

/** t_ref = t_cand * ratio + offset, for candidate cues with start >= from (candidate time). */
export interface Piece {
  from: number;
  ratio: number;
  offset: number;
}

export interface SyncResult {
  /** Every candidate cue, retimed, sorted by start. */
  cues: Cue[];
  rating: Rating;
  pieces: Piece[];
}

const FPS = [24000 / 1001, 24, 25, 30000 / 1001];
/** No stretch, and every pair of common frame rates both ways. */
const RATIOS = [1, ...FPS.flatMap((a) => FPS.filter((b) => b !== a).map((b) => a / b))];
const RATIOS_MAX = Math.max(...RATIOS);
/** Cuts are only looked for once one shift shows it's the right film at all. */
const MIN_Z_FOR_CUTS = 8;
/** Matched lines each extra piece has to win over one shift. */
const PIECE_GAIN = 10;
/** Lines per stretch that votes for a shift beyond MAX_OFFSET (a longer cut). */
const STRETCH = 40;

interface Option {
  runs: Run[];
  fit: Fit;
}

export function syncToReference(reference: Cue[], candidate: Cue[]): SyncResult {
  const cand = [...candidate].sort((a, b) => a.start - b.start);
  const refStarts = reference.map((c) => c.start).sort((a, b) => a - b);
  if (!cand.length || !refStarts.length) {
    return { cues: cand.map((c) => ({ ...c })), rating: 'poor', pieces: [{ from: 0, ratio: 1, offset: 0 }] };
  }
  const ref = pulses(refStarts);
  const starts = Float64Array.from(cand, (c) => c.start);

  // Shifts of up to MAX_OFFSET first; any shift (a file for the second half, say) only when that finds nothing.
  const reach = Math.max(refStarts[refStarts.length - 1], starts[starts.length - 1] * RATIOS_MAX);
  let single = bestShift(starts, ref, refStarts);
  if (single.fit.z < MIN_Z_FOR_CUTS) {
    const wide = bestShift(starts, ref, refStarts, reach);
    if (rank(wide.fit) > rank(single.fit)) single = wide;
  }
  const { ratio, xs } = single;
  let best: Option = single;
  if (cand.length >= 30 && single.fit.z >= MIN_Z_FOR_CUTS) {
    const centers = farShifts(xs, refStarts, reach, single.runs[0].offset);
    const runs = findCuts(xs, ref, centers, refStarts[refStarts.length - 1] - refStarts[0]);
    const split = runs && option(xs, ref, runs);
    // a split has to beat one shift clearly, not just by following noise
    const gain = split ? split.fit.lines - single.fit.lines : 0;
    if (split && rank(split.fit) > rank(single.fit) && gain >= PIECE_GAIN * (split.runs.length - 1)) best = split;
  }

  const pieces = best.runs.map((r, j): Piece => {
    if (j === 0) return { from: 0, ratio, offset: r.offset };
    const prev = cand[r.first - 1];
    const next = cand[r.first];
    return { from: prev.end <= next.start ? (prev.end + next.start) / 2 : next.start, ratio, offset: r.offset };
  });
  const cues: { cue: Cue; piece: number }[] = [];
  best.runs.forEach((r, j) => {
    const end = j + 1 < best.runs.length ? best.runs[j + 1].first : cand.length;
    for (const c of cand.slice(r.first, end)) {
      cues.push({ cue: { start: c.start * ratio + r.offset, end: c.end * ratio + r.offset, text: c.text }, piece: j });
    }
  });
  return { cues: tidy(cues), rating: label(best.fit), pieces };
}

/**
 * The frame-rate ratio and single shift that line up the most starts: an exact profile within
 * MAX_OFFSET, or (given `reach`) start-difference votes over any shift up to `reach`.
 */
function bestShift(starts: Float64Array, ref: Spans, refStarts: number[], reach?: number): Option & { ratio: number; xs: Float64Array } {
  let best = { ratio: 1, xs: starts, coarse: 0, peak: -1 };
  for (const ratio of RATIOS) {
    const xs = starts.map((s) => s * ratio);
    let coarse: number;
    let peak: number;
    if (reach === undefined) {
      const prof = lagProfile(pulses(xs), ref, -MAX_OFFSET, STEP, LAGS);
      const k = argmax(prof);
      [coarse, peak] = [-MAX_OFFSET + k * STEP, prof[k]];
    } else [coarse, peak] = voteShift(xs, refStarts, reach);
    if (peak > best.peak) best = { ratio, xs, coarse, peak };
  }
  const offset = refineOffset(pulses(best.xs), ref, best.coarse, reach === undefined ? 0.3 : PULSE + 0.1);
  return { ratio: best.ratio, xs: best.xs, ...option(best.xs, ref, [{ first: 0, offset }]) };
}

/**
 * The single best shift `center`, plus shifts beyond MAX_OFFSET of it that two stretches of
 * lines agree on (a cut longer than MAX_OFFSET; a chance peak lands anywhere). Votes cover
 * the full range at a cost that doesn't grow with the cut.
 */
function farShifts(xs: Float64Array, refStarts: number[], reach: number, center: number): number[] {
  const chance = (STRETCH * refStarts.length * 2 * PULSE) / (2 * reach); // votes a 1 s window gets by luck
  const found: number[] = [];
  for (let i = 0; i + STRETCH <= xs.length; i += STRETCH) {
    const [shift, votes] = voteShift(xs.subarray(i, i + STRETCH), refStarts, reach);
    if (votes >= chance + Math.max(0.4 * STRETCH, 5 * Math.sqrt(chance)) && Math.abs(shift - center) > MAX_OFFSET) found.push(shift);
  }
  const centers = [center];
  for (const s of found) {
    const agreed = found.filter((t) => Math.abs(t - s) <= 1).length >= 2;
    if (agreed && centers.length < 4 && centers.every((c) => Math.abs(c - s) > MAX_OFFSET)) centers.push(s);
  }
  return centers;
}

function option(xs: Float64Array, ref: Spans, runs: Run[]): Option {
  const out = new Float64Array(xs.length);
  runs.forEach((r, j) => {
    const end = j + 1 < runs.length ? runs[j + 1].first : xs.length;
    for (let i = r.first; i < end; i++) out[i] = xs[i] + r.offset;
  });
  return { runs, fit: evaluate(ref, out.sort()) };
}

/** Sort, and trim overlaps where lines of different pieces meet. The file's own overlaps stay. */
function tidy(cues: { cue: Cue; piece: number }[]): Cue[] {
  cues.sort((a, b) => a.cue.start - b.cue.start);
  for (let i = 0; i + 1 < cues.length; i++) {
    const a = cues[i].cue;
    const b = cues[i + 1].cue;
    if (cues[i].piece !== cues[i + 1].piece && a.end > b.start && b.start - a.start > 0.3) a.end = b.start - 0.04;
  }
  return cues.map((c) => c.cue);
}
