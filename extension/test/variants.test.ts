import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Cue } from '../src/core/cues.ts';
import type { Piece } from '../src/core/sync.ts';
import {
  FPS_NAMES,
  Rng,
  VARIANT_KINDS,
  type VariantKind,
  applyPieces,
  evaluate,
  explain,
  fpsRatio,
  generateFilm,
  generateVariant,
  makeVariant,
  randomCuts,
} from './variants.ts';

const film = generateFilm(11, { duration: 6000, lang: 'nl' });
const near = (a: number, b: number, eps: number, msg?: string) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b} (eps ${eps})`);

// ---------------------------------------------------------------------------------------------------
// PRNG and films
// ---------------------------------------------------------------------------------------------------

test('Rng is deterministic and forks do not depend on how much was drawn', () => {
  const a = new Rng(5);
  const b = new Rng(5);
  assert.deepEqual([a.next(), a.next(), a.next()], [b.next(), b.next(), b.next()]);
  assert.notEqual(new Rng(6).next(), new Rng(5).next());
  const c = new Rng(5);
  for (let i = 0; i < 100; i++) c.next();
  assert.equal(c.fork('x').next(), new Rng(5).fork('x').next());
  assert.notEqual(new Rng(5).fork('x').next(), new Rng(5).fork('y').next());
  const r = new Rng(9);
  for (let i = 0; i < 1000; i++) {
    const v = r.range(2, 3);
    assert.ok(v >= 2 && v < 3);
    const n = r.int(4, 6);
    assert.ok(n >= 4 && n <= 6 && Number.isInteger(n));
  }
});

test('generateFilm follows real subtitle statistics', () => {
  assert.deepEqual(generateFilm(11, { duration: 6000, lang: 'nl' }), film, 'same seed, same film');
  assert.notDeepEqual(generateFilm(12, { duration: 6000, lang: 'nl' }).slice(0, 10), film.slice(0, 10));

  // A 100 minute film has roughly 700-1500 cues.
  assert.ok(film.length > 700 && film.length < 1500, `${film.length} cues`);
  assert.ok(film[0].start >= 25, 'no cue in the first 25 s');
  assert.ok(film[film.length - 1].end <= 6000 * 0.96, 'credits are silent');
  let overlaps = 0;
  const durs: number[] = [];
  const gaps: number[] = [];
  film.forEach((c, i) => {
    assert.ok(c.text.length > 0);
    assert.ok(c.end - c.start >= 1 - 1e-9 && c.end - c.start <= 6.5 + 1e-9, `duration ${c.end - c.start}`);
    assert.equal(c.start, Math.round(c.start * 1000) / 1000);
    durs.push(c.end - c.start);
    if (i > 0) {
      assert.ok(c.start >= film[i - 1].start, 'sorted');
      if (c.start < film[i - 1].end) overlaps++;
      gaps.push(c.start - film[i - 1].end);
    }
  });
  assert.equal(overlaps, 0);
  const mean = durs.reduce((a, b) => a + b, 0) / durs.length;
  assert.ok(mean > 2 && mean < 3.5, `mean duration ${mean}`);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  assert.ok(median > 0.3 && median < 1.2, `median gap ${median}`);
  assert.ok(sorted[sorted.length - 1] > 60, 'has long silences');
  assert.ok(gaps.filter((g) => g > 5).length > 40, 'has scene breaks');
  // Two-line cues exist, none has more than two lines.
  assert.ok(film.some((c) => c.text.includes('\n')));
  assert.ok(film.every((c) => c.text.split('\n').length <= 2));
});

test('a 2-hour film is realistic and not periodic', () => {
  const long = generateFilm(21, { duration: 7200, lang: 'nl' });
  assert.ok(long.length > 900 && long.length < 1800, `${long.length} cues`);
  assert.ok(long[long.length - 1].end > 6500, 'runs to the end');
  // Spread evenly enough: no 10 minute window without any cue except the silences the model allows (< 7 min).
  for (let i = 1; i < long.length; i++) assert.ok(long[i].start - long[i - 1].end < 420);
  // Not made of repeats: the sequence of rounded gaps has no long repeated run.
  const gapSeq = long.slice(1).map((c, i) => Math.round((c.start - long[i].end) * 100));
  const seen = new Set<string>();
  for (let i = 0; i + 6 <= gapSeq.length; i++) {
    const key = gapSeq.slice(i, i + 6).join(',');
    assert.ok(!seen.has(key), `repeated run of 6 gaps at cue ${i}`);
    seen.add(key);
  }
});

test('translations share no text except character names', () => {
  const v = generateVariant(film, 'cross-language', 4, 'nl');
  const words = (cues: Cue[]) => new Set(cues.flatMap((c) => c.text.toLowerCase().split(/[\s.,!?-]+/)).filter((w) => w.length > 4));
  const a = words(film);
  const b = words(v.candidate);
  let shared = 0;
  for (const w of b) if (a.has(w)) shared++;
  assert.ok(shared / b.size < 0.1, `${shared}/${b.size} long words shared`);
});

// ---------------------------------------------------------------------------------------------------
// Ground truth, checked by hand
// ---------------------------------------------------------------------------------------------------

const small: Cue[] = [10, 20, 30, 100, 120, 200, 300].map((s) => ({ start: s, end: s + 2, text: `cue ${s}` }));
const starts = (cues: Cue[]) => cues.map((c) => c.start);

test('constant offset: candidate is the reference shifted, truth is the reference start', () => {
  const v = makeVariant(small, { offset: 12.5 }, 1);
  assert.deepEqual(starts(v.candidate), [22.5, 32.5, 42.5, 112.5, 132.5, 212.5, 312.5]);
  assert.deepEqual(v.truth, [10, 20, 30, 100, 120, 200, 300]);
  assert.deepEqual(v.candidate.map((c) => c.end - c.start), small.map(() => 2));
  assert.deepEqual(v.truePieces, [{ from: 0, ratio: 1, offset: -12.5 }]);
  assert.deepEqual(v.reference, small);
});

test('negative offset: cues that would start before 0 do not exist', () => {
  const v = makeVariant(small, { offset: -25 }, 1);
  assert.deepEqual(starts(v.candidate), [5, 75, 95, 175, 275]);
  assert.deepEqual(v.truth, [30, 100, 120, 200, 300]);
  assert.ok(v.candidate.every((c) => c.start >= 0));
});

test('frame rate: t_cand = t_ref / ratio in all 12 directions, pieces invert it', () => {
  let pairs = 0;
  for (const a of FPS_NAMES) {
    for (const b of FPS_NAMES) {
      if (a === b) continue;
      pairs++;
      const ratio = fpsRatio(a, b);
      const v = makeVariant(film, { ratio }, 1);
      assert.equal(v.candidate.length, film.length);
      film.forEach((c, i) => {
        near(v.candidate[i].start, c.start / ratio, 0.0006, `${a}->${b} cue ${i}`);
        near(v.candidate[i].end - v.candidate[i].start, (c.end - c.start) / ratio, 0.0011);
        assert.equal(v.truth[i], c.start);
        near(applyPieces(v.truePieces, v.candidate[i].start), c.start, 0.001);
      });
    }
  }
  assert.equal(pairs, 12);
  // Known values: a 25 fps file against a 23.976 fps reference is 4.27 % shorter; 24 vs 23.976 is 0.1 %.
  near(fpsRatio('25', '23.976'), 1.042708, 1e-6);
  near(fpsRatio('24', '23.976'), 1.001, 1e-9);
  near(fpsRatio('23.976', '25'), 1 / 1.042708, 1e-6);
  const v = makeVariant(small, { ratio: 1.25, offset: 4 }, 1);
  assert.deepEqual(starts(v.candidate), [12, 20, 28, 84, 100, 164, 244]);
  assert.deepEqual(v.truePieces, [{ from: 0, ratio: 1.25, offset: -5 }]);
});

test('cuts: removed footage vanishes from the candidate, inserted footage shifts it, with exact pieces', () => {
  // Remove [50, 110) (swallows the cue at 100), then insert 25 s of extra footage at 150 (no cues for it).
  const v = makeVariant(small, { cuts: [{ at: 50, remove: 60 }, { at: 150, insert: 25, fill: false }] }, 1);
  assert.deepEqual(starts(v.candidate), [10, 20, 30, 60, 165, 265]);
  assert.deepEqual(v.truth, [10, 20, 30, 120, 200, 300]);
  assert.deepEqual(v.truePieces, [
    { from: 0, ratio: 1, offset: 0 },
    { from: 50, ratio: 1, offset: 60 },
    { from: 150 - 60 + 25, ratio: 1, offset: 35 },
  ]);
  // Cut order does not matter.
  const w = makeVariant(small, { cuts: [{ at: 150, insert: 25, fill: false }, { at: 50, remove: 60 }] }, 1);
  assert.deepEqual(w.candidate, v.candidate);

  // With ratio and offset: t_cand = (t_ref + shift) / ratio + offset.
  const u = makeVariant(small, { ratio: 2, offset: 3, cuts: [{ at: 50, remove: 60 }, { at: 150, insert: 25, fill: false }] }, 1);
  assert.deepEqual(starts(u.candidate), [8, 13, 18, 33, 85.5, 135.5]);
  assert.deepEqual(u.truth, [10, 20, 30, 120, 200, 300]);
  u.candidate.forEach((c, i) => near(applyPieces(u.truePieces, c.start), u.truth[i]!, 1e-9));
});

test('inserted footage gets cues with no truth, placed inside the inserted window', () => {
  const v = makeVariant(film, { cuts: [{ at: 1000, insert: 100 }], offset: 7 }, 3);
  assert.deepEqual(v.cuts, [{ at: 1000, insert: 100 }]);
  const extra = v.candidate.filter((_, i) => v.truth[i] === null);
  assert.ok(extra.length >= 3, `${extra.length} cues in 100 s of inserted footage`);
  for (const c of extra) assert.ok(c.start >= 1007 && c.end <= 1107 + 1e-6, `extra cue at ${c.start}`);
  // Everything after the insert is 100 s later than in the reference; everything before is not.
  v.candidate.forEach((c, i) => {
    const t = v.truth[i];
    if (t === null) return;
    near(c.start, t + 7 + (t >= 1000 ? 100 : 0), 0.0006);
  });
  const none = makeVariant(film, { cuts: [{ at: 1000, insert: 100, fill: false }] }, 3);
  assert.equal(none.candidate.length, film.length - 0);
  assert.ok(none.truth.every((t) => t !== null));
});

test('overlapping or double cuts are rejected', () => {
  assert.throws(() => makeVariant(small, { cuts: [{ at: 50, remove: 60 }, { at: 80, insert: 5 }] }, 1), /overlap/);
  assert.throws(() => makeVariant(small, { cuts: [{ at: 50, remove: 60, insert: 5 }] }, 1), /not both/);
});

test('randomCuts: 10-120 s, in gaps, ordered, apart', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const rng = new Rng(seed);
    const n = 1 + (seed % 3);
    const cuts = randomCuts(film, rng, n);
    assert.ok(cuts.length >= 1 && cuts.length <= n, `${cuts.length} cuts`);
    let prevEnd = -Infinity;
    for (const c of cuts) {
      assert.ok(c.at > prevEnd, 'ordered and not overlapping');
      const len = (c.remove ?? c.insert)!;
      assert.ok(len >= 10 - 1e-9 && len <= 140, `length ${len}`);
      assert.ok(!film.some((q) => q.start < c.at && q.end > c.at), 'cut position inside a cue');
      if (c.remove) assert.ok(!film.some((q) => q.start < c.at + c.remove! && q.end > c.at + c.remove!), 'cut end inside a cue');
      prevEnd = c.at + (c.remove ?? 0);
    }
  }
  const only = randomCuts(film, new Rng(2), 3, 'remove');
  assert.ok(only.every((c) => c.remove));
});

// ---------------------------------------------------------------------------------------------------
// The other differences
// ---------------------------------------------------------------------------------------------------

test('missing lines drop 10-20 % of cues and keep the rest in order with exact truth', () => {
  for (const rate of [0.1, 0.2]) {
    const v = makeVariant(film, { dropRate: rate }, 5);
    const kept = v.candidate.length / film.length;
    assert.ok(Math.abs(kept - (1 - rate)) < 0.04, `kept ${kept} for drop ${rate}`);
    assert.ok(v.truth.every((t) => t !== null));
    for (let i = 1; i < v.truth.length; i++) assert.ok(v.truth[i]! > v.truth[i - 1]!);
    v.candidate.forEach((c, i) => assert.equal(c.start, v.truth[i]));
  }
});

test('re-segmentation splits and merges, and truth stays inside the original cue', () => {
  const v = makeVariant(film, { splitRate: 0.15, mergeRate: 0.15 }, 6);
  const byStart = new Map(film.map((c, i) => [c.start, i]));
  let splitParts = 0;
  let merged = 0;
  v.candidate.forEach((c, i) => {
    const t = v.truth[i]!;
    const idx = byStart.get(t);
    if (idx !== undefined) {
      if (c.end - c.start > film[idx].end - film[idx].start + 0.5) merged++;
    } else {
      // Second half of a split: starts inside the original cue.
      splitParts++;
      const orig = film.find((q) => q.start < t && q.end > t);
      assert.ok(orig, `truth ${t} is not inside any reference cue`);
      near(c.start, t, 0.0006);
    }
  });
  assert.ok(splitParts > 30, `${splitParts} split parts`);
  assert.ok(merged > 30, `${merged} merged cues`);
  // Every candidate cue still starts where applyPieces says.
  v.candidate.forEach((c, i) => near(applyPieces(v.truePieces, c.start), v.truth[i]!, 0.0011));
  // Merging a pair keeps the first start and covers both.
  const pair: Cue[] = [{ start: 10, end: 12, text: 'a' }, { start: 12.5, end: 14, text: 'b' }];
  const m = makeVariant(pair, { mergeRate: 1 }, 1);
  assert.deepEqual(m.candidate, [{ start: 10, end: 14, text: 'a\nb' }]);
  assert.deepEqual(m.truth, [10]);
  // Splitting at the line break puts the second half's start at the proportional time.
  const one: Cue[] = [{ start: 10, end: 14, text: 'abcdef\nghijklmnopqr' }];
  const s = makeVariant(one, { splitRate: 1 }, 1);
  assert.equal(s.candidate.length, 2);
  assert.equal(s.candidate[0].text, 'abcdef');
  assert.equal(s.candidate[1].text, 'ghijklmnopqr');
  near(s.truth[1]!, 10 + 4 * (6 / 18), 1e-9);
  near(s.candidate[1].start, s.truth[1]!, 0.0006);
});

test('jitter moves each start and end by at most the amount asked, and never the truth', () => {
  const v = makeVariant(film, { jitter: 0.15, offset: 20 }, 7);
  let moved = 0;
  v.candidate.forEach((c, i) => {
    const ref = film[i];
    const dev = c.start - (ref.start + 20);
    assert.ok(Math.abs(dev) <= 0.1506, `jitter ${dev}`);
    if (Math.abs(dev) > 0.01) moved++;
    assert.equal(v.truth[i], ref.start);
    assert.ok(c.end > c.start);
  });
  assert.ok(moved > film.length * 0.8);
});

test('SDH extras go into the reference only, in gaps, leaving the original cues untouched', () => {
  const v = makeVariant(film, { sdhRate: 0.25, offset: 9 }, 8);
  assert.ok(v.reference.length > film.length * 1.15 && v.reference.length < film.length * 1.4, `${v.reference.length} vs ${film.length}`);
  const originals = new Set(film.map((c) => c.start));
  const extra = v.reference.filter((c) => !originals.has(c.start));
  assert.equal(extra.length, v.reference.length - film.length);
  for (const x of extra) {
    assert.ok(!film.some((c) => c.start < x.end && x.start < c.end), `SDH cue ${x.start} overlaps a real cue`);
    assert.match(x.text, /[[(♪]/);
  }
  for (let i = 1; i < v.reference.length; i++) assert.ok(v.reference[i].start >= v.reference[i - 1].start);
  assert.equal(v.candidate.length, film.length, 'candidate is the plain film, shifted');
  assert.deepEqual(v.truth, film.map((c) => c.start));
});

test('cross-language: different text, starts within a few tenths, some lines missing or reshaped', () => {
  const v = generateVariant(film, 'cross-language', 3, 'nl');
  assert.notEqual(v.candidate.length, film.length);
  assert.ok(v.candidate.length > film.length * 0.85 && v.candidate.length < film.length * 1.05);
  const spec = v.spec;
  let wild = 0;
  v.candidate.forEach((c, i) => {
    const t = v.truth[i]!;
    const err = Math.abs(applyPieces(v.truePieces, c.start) - t);
    assert.ok(err <= 0.9 * 1.26 + 0.01, `start differs by ${err}`);
    if (err > 0.3) wild++;
    assert.ok(c.end > c.start && c.text.length > 0);
  });
  assert.ok(wild / v.candidate.length < 0.06, `${wild} wild cues`);
  assert.ok(spec.translate);
});

// ---------------------------------------------------------------------------------------------------
// Every kind: truth is the exact inverse of the transform
// ---------------------------------------------------------------------------------------------------

/** How far applying the true pieces to a candidate start may land from its truth, per kind. */
function tolerance(kind: VariantKind): number {
  if (kind === 'jitter') return 0.15 * 1.26 + 0.002;
  if (kind === 'cross-language') return 0.9 * 1.26 + 0.01;
  return 0.0012;
}

test('for every kind and seed, inverting the known transform recovers the truth', () => {
  for (const kind of VARIANT_KINDS) {
    for (let seed = 1; seed <= 8; seed++) {
      const v = generateVariant(film, kind, seed, 'nl');
      assert.equal(v.truth.length, v.candidate.length);
      assert.ok(v.candidate.length > 100, `${v.label}: ${v.candidate.length} cues`);
      let evaluated = 0;
      v.candidate.forEach((c, i) => {
        assert.ok(c.start >= 0 && c.end > c.start, `${v.label}: cue ${i} ${c.start}-${c.end}`);
        assert.equal(c.start, Math.round(c.start * 1000) / 1000, `${v.label}: cue ${i} start is not whole milliseconds`);
        if (i > 0) assert.ok(c.start >= v.candidate[i - 1].start, `${v.label}: sorted`);
        const t = v.truth[i];
        if (t === null) return;
        evaluated++;
        const back = applyPieces(v.truePieces, c.start);
        assert.ok(Math.abs(back - t) <= tolerance(kind), `${v.label}: cue ${i} at ${c.start} maps back to ${back}, truth ${t}`);
      });
      assert.ok(evaluated > v.candidate.length * 0.7, `${v.label}: only ${evaluated} truthful cues`);
      // True pieces are sorted and consistent.
      const p: Piece[] = v.truePieces;
      assert.ok(p.length >= 1 && p[0].from === 0);
      for (let k = 1; k < p.length; k++) assert.ok(p[k].from > p[k - 1].from);
      assert.equal(p.length, v.cuts.length + 1);
    }
  }
});

test('kinds do what their name says', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const off = generateVariant(film, 'offset', seed);
    assert.ok(Math.abs(off.spec.offset!) >= 0.5 && Math.abs(off.spec.offset!) <= 60);
    assert.equal(off.candidate.length, off.truth.filter((t) => t !== null).length);

    const fps = generateVariant(film, 'fps', seed);
    assert.ok(fps.spec.ratio !== 1 && fps.spec.ratio! > 0.79 && fps.spec.ratio! < 1.26);
    assert.equal(fps.spec.offset ?? 0, 0);

    const cuts = generateVariant(film, 'cuts', seed);
    assert.ok(cuts.cuts.length >= 1 && cuts.cuts.length <= 3);
    assert.equal(cuts.spec.ratio ?? 1, 1);

    const both = generateVariant(film, 'fps+cuts', seed);
    assert.ok(both.spec.ratio !== 1 && both.cuts.length >= 1);

    const miss = generateVariant(film, 'missing', seed);
    const share = 1 - miss.candidate.length / film.length;
    assert.ok(share > 0.06 && share < 0.25, `missing ${share}`);
  }
  // Every one of the 12 frame rate pairs shows up eventually.
  const ratios = new Set<string>();
  for (let seed = 1; seed <= 200; seed++) ratios.add(generateVariant(film, 'fps', seed).spec.ratio!.toFixed(5));
  assert.equal(ratios.size, 12);
});

test('every variant is deterministic in its seed', () => {
  for (const kind of VARIANT_KINDS) {
    const a = generateVariant(film, kind, 3, 'nl');
    const b = generateVariant(film, kind, 3, 'nl');
    assert.deepEqual(a, b);
    assert.notDeepEqual(a.candidate, generateVariant(film, kind, 4, 'nl').candidate);
  }
});

test('variants do not modify the reference they are built from', () => {
  const copy = structuredClone(film);
  for (const kind of VARIANT_KINDS) generateVariant(film, kind, 2, 'nl');
  assert.deepEqual(film, copy);
});

// ---------------------------------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------------------------------

test('accuracy counts truthful cues within 0.3 s and ignores cues with no truth', () => {
  const v = makeVariant(film, { cuts: [{ at: 1000, insert: 60 }], offset: 5 }, 2);
  const perfect = v.truth.map((t, i) => t ?? v.candidate[i].start);
  assert.equal(evaluate(v, perfect).accuracy, 1);
  // Retimed starts for the candidate-only cues are irrelevant.
  assert.equal(evaluate(v, v.truth.map((t) => t ?? -999)).accuracy, 1);
  // Nothing retimed at all: only cues whose truth happens to equal the candidate start are right.
  assert.ok(evaluate(v, v.candidate.map((c) => c.start)).accuracy < 0.01);
  // 0.29 s off passes, 0.31 s fails.
  assert.equal(evaluate(v, v.truth.map((t) => (t ?? 0) + 0.29)).accuracy, 1);
  assert.equal(evaluate(v, v.truth.map((t) => (t ?? 0) + 0.31)).accuracy, 0);
  // 25 % wrong.
  const quarter = v.truth.map((t, i) => (t ?? 0) + (i % 4 === 0 ? 5 : 0));
  const e = evaluate(v, quarter);
  near(e.accuracy, 0.75, 0.02);
  assert.equal(e.bad.length, e.evaluated - e.within);
  assert.ok(e.maxError >= 5 - 1e-9);
  assert.equal(evaluate(v, v.truth.map(() => NaN)).accuracy, 0, 'NaN is wrong');
  assert.throws(() => evaluate(v, [1, 2, 3]));
  assert.match(explain(v, quarter), /74\.\d+%/);
  assert.match(explain(v, quarter), /true pieces/);
});
