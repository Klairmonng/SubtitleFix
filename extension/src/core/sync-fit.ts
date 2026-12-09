import { PULSE, type Spans, argmax, lagProfile, overlapAt, pulses, spanEnd } from './sync-match.ts';

const NULL_TRIALS = 200;
const MIN_NULL_SHIFT = 30;
const LOCAL_WINDOW = 300;
const LOCAL_SEARCH = 8;
const LOCAL_TOLERANCE = 0.35;

export type Rating = 'excellent' | 'good' | 'uncertain' | 'poor';

/** How well retimed cue starts line up with the reference's starts. */
export interface Fit {
  /** How far above chance the overlap is, in standard deviations. Grows with length. */
  z: number;
  /** 0..1 share of the possible overlap above chance. Doesn't grow with length. */
  lift: number;
  /** Matched lines: the overlap counted in pulse widths. Too few can't prove anything. */
  lines: number;
  /** Share of 5-minute stretches whose own best shift is ~0 (null = too short to tell). */
  local: number | null;
}

/** Score a retimed candidate (sorted cue starts, reference time) against the reference pulses. */
export function evaluate(ref: Spans, starts: Float64Array): Fit {
  const x = pulses(starts);
  const period = Math.max(spanEnd(ref), spanEnd(x)) + 1;
  let total = 0;
  for (let i = 0; i < x.a.length; i++) total += x.b[i] - x.a[i];
  if (x.a.length < 5 || period < 4 * MIN_NULL_SHIFT) return { z: 0, lift: 0, lines: 0, local: null };
  const overlap = overlapAt(x, ref, 0);
  const precision = overlap / total;
  // Chance level: the same pattern slid round to other places in the film.
  let sum = 0;
  let sq = 0;
  for (let k = 0; k < NULL_TRIALS; k++) {
    const shift = MIN_NULL_SHIFT + ((k + 0.5) * (period - 2 * MIN_NULL_SHIFT)) / NULL_TRIALS;
    const v = (overlapAt(x, ref, shift) + overlapAt(x, ref, shift - period)) / total;
    sum += v;
    sq += v * v;
  }
  const mu = sum / NULL_TRIALS;
  const sd = Math.sqrt(Math.max(0, sq / NULL_TRIALS - mu * mu)) + 1e-6;
  return {
    z: (precision - mu) / sd,
    lift: (precision - mu) / Math.max(1e-6, 1 - mu),
    lines: overlap / PULSE,
    local: localAgreement(ref, starts),
  };
}

/**
 * Share of 5-minute windows whose best extra shift (within ±8 s) is ~0. Windows with too few
 * lines on either side can't tell (the reference may lack a stretch the candidate has).
 */
function localAgreement(ref: Spans, starts: Float64Array): number | null {
  const n = Math.round((2 * LOCAL_SEARCH) / 0.01) + 1;
  let ok = 0;
  let total = 0;
  let r0 = 0;
  let r1 = 0;
  for (let i = 0; i < starts.length; ) {
    const t0 = Math.floor(starts[i] / LOCAL_WINDOW) * LOCAL_WINDOW;
    let j = i;
    while (j < starts.length && starts[j] < t0 + LOCAL_WINDOW) j++;
    while (r0 < ref.a.length && ref.a[r0] < t0 - LOCAL_SEARCH) r0++;
    while (r1 < ref.a.length && ref.a[r1] < t0 + LOCAL_WINDOW + LOCAL_SEARCH) r1++;
    if (j - i >= 12 && r1 - r0 >= 12) {
      const prof = lagProfile(pulses(starts.subarray(i, j)), ref, -LOCAL_SEARCH, 0.01, n);
      total++;
      if (Math.abs(argmax(prof) * 0.01 - LOCAL_SEARCH) <= LOCAL_TOLERANCE) ok++;
    }
    i = j;
  }
  return total < 3 ? null : ok / total;
}

function localOk(f: Fit, need: number): boolean {
  return f.local === null || f.local >= need;
}

/**
 * z grows with the length of the film; lift doesn't. Picking the best of ~30,000 shifts and
 * stretches lets a different film reach z 6 at 20 minutes and z 11 at 5 minutes, but then
 * with lift under 0.35; the right film has lift above 0.5. So z alone only counts when high,
 * and a handful of matched lines (a clip of a few minutes) is never enough to be sure.
 * Between subtitles, local agreement is ~1 for the right result, so a result with 40% of its
 * stretches off (a cut that wasn't found) is poor, not uncertain.
 */
export function label(f: Fit): Rating {
  const sure = f.lines >= 20;
  if (sure && (f.z >= 20 || (f.z >= 12 && f.lift >= 0.45)) && localOk(f, 0.85)) return 'excellent';
  if (sure && (f.z >= 14 || (f.z >= 9 && f.lift >= 0.4)) && localOk(f, 0.7)) return 'good';
  if (f.lines >= 8 && (f.z >= 9 || (f.z >= 7 && f.lift >= 0.3)) && localOk(f, 0.6)) return 'uncertain';
  return 'poor';
}

/** Single number for picking between results: z, plus credit for local agreement. */
export function rank(f: Fit): number {
  return f.z + 8 * (f.local ?? 0.5);
}
