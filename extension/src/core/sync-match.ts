/** Width of the pulse put on every cue start. Starts are what two subtitlers agree on. */
export const PULSE = 0.5;
/** Largest shift searched, in seconds either way. */
export const MAX_OFFSET = 600;
/** Lag grid for the searches; peaks are refined to 10 ms afterwards. */
export const STEP = 0.1;
export const LAGS = Math.round((2 * MAX_OFFSET) / STEP) + 1;

/** Sorted, disjoint time intervals [a[i], b[i]) in seconds. */
export interface Spans {
  a: Float64Array;
  b: Float64Array;
}

/** Union of PULSE-wide pulses centred on each time. Times must be sorted. */
export function pulses(times: ArrayLike<number>): Spans {
  const a: number[] = [];
  const b: number[] = [];
  const h = PULSE / 2;
  for (let i = 0; i < times.length; i++) {
    const s = times[i] - h;
    const e = times[i] + h;
    const last = b.length - 1;
    if (last >= 0 && s <= b[last]) b[last] = Math.max(b[last], e);
    else {
      a.push(s);
      b.push(e);
    }
  }
  return { a: Float64Array.from(a), b: Float64Array.from(b) };
}

export function spanEnd(x: Spans): number {
  return x.b.length ? x.b[x.b.length - 1] : 0;
}

/**
 * Overlap of `x` shifted by every lag lo, lo+step, ... (n lags) with `y`, sampled exactly.
 *
 * Each pair of intervals overlaps along a trapezoid in the lag; a trapezoid is four ramps
 * max(0, L - p). Ramps are binned at their first lag past p and summed in one pass, so the
 * cost is the number of interval pairs within reach plus n, with no time grid.
 */
export function lagProfile(x: Spans, y: Spans, lo: number, step: number, n: number): Float64Array {
  const hi = lo + (n - 1) * step;
  const slope = new Float64Array(n);
  const icept = new Float64Array(n);
  const ramp = (p: number, w: number) => {
    const k = Math.max(0, Math.floor((p - lo) / step) + 1);
    if (k < n) {
      slope[k] += w;
      icept[k] += w * p;
    }
  };
  const ya = y.a;
  const yb = y.b;
  let j0 = 0;
  for (let i = 0; i < x.a.length; i++) {
    const a = x.a[i];
    const b = x.b[i];
    while (j0 < ya.length && yb[j0] - a <= lo) j0++;
    for (let j = j0; j < ya.length && ya[j] - b < hi; j++) {
      const c = ya[j];
      const d = yb[j];
      const p2 = c - a;
      const p3 = d - b;
      ramp(c - b, 1);
      ramp(Math.min(p2, p3), -1);
      ramp(Math.max(p2, p3), -1);
      ramp(d - a, 1);
    }
  }
  const out = new Float64Array(n);
  let s = 0;
  let c = 0;
  for (let k = 0; k < n; k++) {
    s += slope[k];
    c += icept[k];
    out[k] = s * (lo + k * step) - c;
  }
  return out;
}

/** Total overlap of `x` shifted by `shift` with `y`. */
export function overlapAt(x: Spans, y: Spans, shift: number): number {
  let total = 0;
  let j = 0;
  for (let i = 0; i < x.a.length; i++) {
    const a = x.a[i] + shift;
    const b = x.b[i] + shift;
    while (j < y.a.length && y.b[j] <= a) j++;
    for (let k = j; k < y.a.length && y.a[k] < b; k++) total += Math.min(b, y.b[k]) - Math.max(a, y.a[k]);
  }
  return total;
}

/** For each time: overlap of a pulse at time + shift with `y`. Times must be sorted. */
export function pointScores(times: ArrayLike<number>, shift: number, y: Spans): Float64Array {
  const out = new Float64Array(times.length);
  let j = 0;
  for (let i = 0; i < times.length; i++) {
    const a = times[i] + shift - PULSE / 2;
    const b = a + PULSE;
    while (j < y.a.length && y.b[j] <= a) j++;
    let v = 0;
    for (let k = j; k < y.a.length && y.a[k] < b; k++) v += Math.min(b, y.b[k]) - Math.max(a, y.a[k]);
    out[i] = v;
  }
  return out;
}

export function argmax(v: ArrayLike<number>): number {
  let best = 0;
  for (let i = 1; i < v.length; i++) if (v[i] > v[best]) best = i;
  return best;
}

/** Best shift within `reach` of `approx`, to 10 ms. */
export function refineOffset(x: Spans, y: Spans, approx: number, reach: number): number {
  return approx - reach + argmax(lagProfile(x, y, approx - reach, 0.01, Math.round((2 * reach) / 0.01) + 1)) * 0.01;
}

/**
 * Shift of `xs` that lines up the most times with `ys` anywhere within ±reach, to within PULSE:
 * every pair votes for its difference. Cheaper than lagProfile when the range is the whole film.
 * Returns [shift, votes].
 */
export function voteShift(xs: ArrayLike<number>, ys: ArrayLike<number>, reach: number): [number, number] {
  const n = Math.ceil((2 * reach) / PULSE) + 2;
  const votes = new Int32Array(n);
  for (let i = 0; i < xs.length; i++) {
    const base = reach - xs[i];
    for (let j = 0; j < ys.length; j++) {
      const k = Math.floor((ys[j] + base) / PULSE);
      if (k >= 0 && k < n) votes[k]++;
    }
  }
  let best = 0;
  for (let k = 1; k + 1 < n; k++) if (votes[k] + votes[k + 1] > votes[best] + votes[best + 1]) best = k;
  return [(best + 1) * PULSE - reach, votes[best] + votes[best + 1]];
}
