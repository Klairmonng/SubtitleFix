/**
 * Tests of the subtitle-to-subtitle sync engine (src/core/sync.ts).
 *
 * The candidate files are made by test/variants.ts from synthetic films with real subtitle statistics, with
 * known ground truth (see variants.ts and fixtures/README.md). Accuracy is the share of candidate lines
 * whose retimed start is within 0.3 s of the true reference time; lines in footage the reference does not
 * have are not counted. Every test prints its measured numbers (t.diagnostic) and every failure message
 * carries them, plus where the errors are, so the engine can be tuned from the output.
 *
 * Thresholds
 *   98 %  offset, frame rate, cuts, fps+cuts, short film, 2-hour film   the done criteria
 *   95 %  missing lines, re-segmentation, jitter, SDH, other-language file (even a perfect engine
 *         loses ~2 % of those to lines the translators timed differently)
 *   'excellent' or 'good' for every correct match, 'poor' for a different film.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import type { Cue } from '../src/core/cues.ts';
import { parseSrt } from '../src/core/srt.ts';
import { type Rating, type SyncResult, syncToReference } from '../src/core/sync.ts';
import {
  FPS_NAMES,
  type Evaluation,
  type Lang,
  type Variant,
  type VariantKind,
  applyPieces,
  evaluate,
  explain,
  fpsRatio,
  generateFilm,
  generateVariant,
  makeVariant,
  randomCuts,
  Rng,
} from './variants.ts';

const CORE = 0.98;
const LOOSER = 0.95;
const GOOD: Rating[] = ['excellent', 'good'];

// Three different films and a short one (like the open Blender films, 12-15 minutes).
const FILMS: { cues: Cue[]; lang: Lang }[] = [
  { cues: generateFilm(11, { duration: 6000, lang: 'nl' }), lang: 'nl' },
  { cues: generateFilm(12, { duration: 6300, lang: 'nl' }), lang: 'nl' },
  { cues: generateFilm(13, { duration: 5700, lang: 'en' }), lang: 'en' },
];
const SHORT = { cues: generateFilm(14, { duration: 840, lang: 'nl' }), lang: 'nl' as Lang };
const SEEDS = [1, 2, 3, 4, 5, 6];
const film = (seed: number) => FILMS[seed % FILMS.length];

const pct = (e: Evaluation) => `${(e.accuracy * 100).toFixed(2)}%`;

/**
 * Retimed start of every candidate cue, in candidate order. The engine may sort its output (cues in footage
 * the reference lacks can land out of order), so cues are matched back by their text.
 */
function retimedStarts(candidate: Cue[], out: Cue[], where: string): number[] {
  const queues = new Map<string, number[]>();
  candidate.forEach((c, i) => {
    const q = queues.get(c.text);
    if (q) q.push(i);
    else queues.set(c.text, [i]);
  });
  const starts = new Array<number>(candidate.length).fill(NaN);
  for (const c of out) {
    const i = queues.get(c.text)?.shift();
    assert.ok(i !== undefined, `${where}\n  returned a cue whose text is not a candidate cue (or one too many): ${JSON.stringify(c.text)}`);
    starts[i] = c.start;
  }
  return starts;
}

/** Sync a variant and check accuracy (via the returned cues and via the returned pieces) and rating. */
function check(t: TestContext, v: Variant, min: number, ratings: Rating[] = GOOD): SyncResult {
  const t0 = performance.now();
  const res = syncToReference(v.reference, v.candidate);
  const ms = performance.now() - t0;
  const where = `${v.label}\n  engine: rating ${res.rating}, ${res.pieces.length} pieces ${JSON.stringify(res.pieces.slice(0, 4))}${res.pieces.length > 4 ? ' ...' : ''}`;

  assert.equal(res.cues.length, v.candidate.length, `${where}\n  returned ${res.cues.length} cues for ${v.candidate.length} candidate cues`);
  assert.ok(res.pieces.length >= 1, `${where}\n  no pieces`);
  const starts = retimedStarts(v.candidate, res.cues, where);
  const pieceStarts = v.candidate.map((c) => applyPieces(res.pieces, c.start));
  const ev = evaluate(v, starts);
  const viaPieces = evaluate(v, pieceStarts);
  t.diagnostic(`${v.label}: ${pct(ev)} via cues, ${pct(viaPieces)} via pieces, rating ${res.rating}, ${ms.toFixed(0)} ms, ${res.pieces.length} piece(s)`);

  assert.ok(ev.accuracy >= min, `accuracy of returned cues ${pct(ev)} < ${(min * 100).toFixed(0)}%\n${explain(v, starts)}\n${where}`);
  assert.ok(viaPieces.accuracy >= min, `accuracy of the returned pieces ${pct(viaPieces)} < ${(min * 100).toFixed(0)}% (cues were fine: ${pct(ev)})\n${explain(v, pieceStarts)}\n${where}`);
  assert.ok(ratings.includes(res.rating), `rating '${res.rating}', expected ${ratings.join(' or ')}\n  accuracy ${pct(ev)}\n${where}`);

  res.cues.forEach((c, i) => assert.ok(Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start, `${where}\n  cue ${i} has times ${c.start}-${c.end}`));
  return res;
}

function checkKind(t: TestContext, kind: VariantKind, seed: number, min: number): void {
  const f = film(seed);
  check(t, generateVariant(f.cues, kind, seed, f.lang), min);
}

// ---------------------------------------------------------------------------------------------------
// Done criteria: offset, frame rate, cuts
// ---------------------------------------------------------------------------------------------------

test('a file that is already in sync is left alone and rated excellent', (t) => {
  const f = film(0);
  const v = makeVariant(f.cues, {}, 1, 'identical');
  const res = check(t, v, 0.999, ['excellent']);
  assert.ok(res.pieces.every((p) => Math.abs(p.ratio - 1) < 1e-4 && Math.abs(p.offset) < 0.05), `identical files should need no retiming: ${JSON.stringify(res.pieces)}`);
});

for (const seed of SEEDS) {
  test(`constant offset, random, seed ${seed}`, (t) => {
    checkKind(t, 'offset', seed, CORE);
  });
}

for (const [i, offset] of [0.5, -0.5, 60, -60, 23.7, -41.3].entries()) {
  test(`constant offset ${offset > 0 ? '+' : ''}${offset} s`, (t) => {
    const f = film(i);
    check(t, makeVariant(f.cues, { offset, lang: f.lang }, i, 'offset'), CORE);
  });
}

for (const a of FPS_NAMES) {
  for (const b of FPS_NAMES) {
    if (a === b) continue;
    test(`frame rate: candidate ${a} fps against reference ${b} fps`, (t) => {
      const f = film(FPS_NAMES.indexOf(a) + FPS_NAMES.indexOf(b));
      check(t, makeVariant(f.cues, { ratio: fpsRatio(a, b), lang: f.lang }, 1, `fps ${a}/${b}`), CORE);
    });
  }
}

for (const seed of SEEDS.slice(0, 4)) {
  test(`frame rate and offset together, seed ${seed}`, (t) => {
    const f = film(seed);
    const rng = new Rng(seed).fork('fps+offset');
    const a = rng.pick(FPS_NAMES);
    const ratio = fpsRatio(a, rng.pick(FPS_NAMES.filter((n) => n !== a)));
    const offset = (rng.chance(0.5) ? 1 : -1) * rng.range(0.5, 60);
    check(t, makeVariant(f.cues, { ratio, offset, lang: f.lang }, seed, 'fps+offset'), CORE);
  });
}

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`cuts, random 1-3 cuts of 10-120 s, seed ${seed}`, (t) => {
    checkKind(t, 'cuts', seed, CORE);
  });
}

for (const [mode, n] of [['remove', 1], ['insert', 1], ['remove', 3], ['insert', 3], ['mixed', 3]] as const) {
  for (const seed of [21, 22]) {
    test(`cuts: ${n} ${mode}, seed ${seed}`, (t) => {
      const f = film(seed);
      const cuts = randomCuts(f.cues, new Rng(seed), n, mode);
      assert.ok(cuts.length >= 1, 'generator produced no cuts');
      check(t, makeVariant(f.cues, { cuts, offset: seed % 2 ? 3.4 : -8.8, lang: f.lang }, seed, `${n} ${mode}`), CORE);
    });
  }
}

test('cuts: the longest cuts (120 s removed, 120 s inserted without any cues)', (t) => {
  const f = film(0);
  const mids: number[] = [];
  for (let i = 0; i + 1 < f.cues.length; i++) if (f.cues[i + 1].start - f.cues[i].end > 20) mids.push((f.cues[i].end + f.cues[i + 1].start) / 2);
  assert.ok(mids.length >= 4);
  const at1 = mids[Math.floor(mids.length / 4)];
  const at2 = mids[Math.floor((mids.length * 3) / 4)];
  check(t, makeVariant(f.cues, { cuts: [{ at: at1, remove: 120 }, { at: at2, insert: 120, fill: false }] }, 1, 'long cuts'), CORE);
});

// ---------------------------------------------------------------------------------------------------
// Also reported: fps + cuts, missing lines, re-segmentation, jitter, SDH, other language
// ---------------------------------------------------------------------------------------------------

for (const seed of SEEDS) {
  test(`frame rate and cuts together, seed ${seed}`, (t) => {
    checkKind(t, 'fps+cuts', seed, CORE);
  });
}

for (const seed of SEEDS) {
  test(`10-20 % missing lines, seed ${seed}`, (t) => {
    checkKind(t, 'missing', seed, LOOSER);
  });
}

for (const seed of SEEDS) {
  test(`re-segmented lines (15 % split, 15 % merged), seed ${seed}`, (t) => {
    checkKind(t, 'reseg', seed, LOOSER);
  });
}

for (const seed of SEEDS.slice(0, 4)) {
  test(`per-line jitter of 0.15 s, seed ${seed}`, (t) => {
    checkKind(t, 'jitter', seed, LOOSER);
  });
}

for (const seed of SEEDS) {
  test(`reference with extra SDH lines, seed ${seed}`, (t) => {
    checkKind(t, 'sdh', seed, LOOSER);
  });
}

for (const seed of SEEDS) {
  test(`other-language candidate, seed ${seed}`, (t) => {
    checkKind(t, 'cross-language', seed, LOOSER);
  });
}

/** Shift each 1000 s stretch of the candidate by its own constant within ±amp, as one subtitler's timing habits drift over a film. */
function wander(v: Variant, seed: number, amp: number): Variant {
  const rng = new Rng(seed).fork('wander');
  const shifts = new Map<number, number>();
  const at = (t: number) => {
    const k = Math.floor(t / 1000);
    if (!shifts.has(k)) shifts.set(k, rng.range(-amp, amp));
    return shifts.get(k)!;
  };
  const candidate = v.candidate.map((c) => ({ ...c, start: c.start + at(c.start), end: c.end + at(c.start) }));
  return { ...v, label: `${v.label}, stretches wander ±${amp}s`, candidate };
}

// Real case (Fall, 2022, Prime): a French reference and an English file at 25/24 came back as 6 pieces whose offsets
// differed by 0.1-0.3 s. That is subtitler jitter, not cuts: it must stay one piece.
for (const seed of [1, 2, 3, 4]) {
  test(`other-language candidate with jittery, wandering timing and no cuts is one piece, seed ${seed}`, (t) => {
    const f = film(seed);
    const other: Lang = f.lang === 'en' ? 'nl' : 'en';
    const spec = { translate: { lang: other, startSpread: 0.1 }, jitter: 0.12, ratio: fpsRatio('25', '24'), offset: -6.3, lang: other };
    const res = check(t, wander(makeVariant(f.cues, spec, seed, 'jittery other language'), seed, 0.15), 0.9);
    assert.equal(res.pieces.length, 1, `expected one piece, got ${JSON.stringify(res.pieces)}`);
  });
}

for (const seed of [31, 32, 33]) {
  test(`other-language candidate that is also another cut at another frame rate, seed ${seed}`, (t) => {
    const f = film(seed);
    const rng = new Rng(seed).fork('worst');
    const other: Lang = f.lang === 'en' ? 'nl' : 'en';
    const v = makeVariant(
      f.cues,
      { translate: { lang: other }, cuts: randomCuts(f.cues, rng, 2), ratio: fpsRatio('25', '23.976'), offset: rng.range(-30, 30), lang: other },
      seed,
      'other language + cuts + fps',
    );
    check(t, v, LOOSER);
  });
}

test('short film (14 min, ~140 lines): offset, frame rate, other language', (t) => {
  const f = SHORT;
  for (const [name, spec] of [
    ['offset +17.3', { offset: 17.3 }],
    ['offset -4.2', { offset: -4.2 }],
    ['25 vs 23.976', { ratio: fpsRatio('25', '23.976') }],
    ['23.976 vs 25 + offset', { ratio: fpsRatio('23.976', '25'), offset: 9.1 }],
  ] as const) {
    check(t, makeVariant(f.cues, { ...spec, lang: f.lang }, 3, `short ${name}`), CORE);
  }
  check(t, generateVariant(f.cues, 'cross-language', 3, f.lang), LOOSER);
});

// ---------------------------------------------------------------------------------------------------
// A different film must be rejected
// ---------------------------------------------------------------------------------------------------

function wrongMovie(t: TestContext, reference: Cue[], other: Cue[], kind: VariantKind | null, seed: number, lang: Lang) {
  const v = kind ? generateVariant(other, kind, seed, lang) : makeVariant(other, {}, seed, 'unchanged');
  const res = syncToReference(reference, v.candidate);
  t.diagnostic(`wrong movie (${v.label}): rating ${res.rating}, ${res.pieces.length} piece(s) ${JSON.stringify(res.pieces.slice(0, 2))}`);
  assert.equal(res.rating, 'poor', `a different film (${v.label}) was rated '${res.rating}'; pieces ${JSON.stringify(res.pieces.slice(0, 4))}`);
}

for (const [a, b] of [[0, 1], [1, 0], [0, 2], [2, 1]] as const) {
  for (const kind of [null, 'offset', 'fps', 'cuts'] as const) {
    test(`wrong movie: film ${'ABC'[b]} against film ${'ABC'[a]}${kind ? ` (${kind})` : ''} is rated poor`, (t) => {
      wrongMovie(t, FILMS[a].cues, FILMS[b].cues, kind, 40 + a * 3 + b, FILMS[b].lang);
    });
  }
}

test('wrong movie: many films, same language and similar length, are all rated poor', (t) => {
  const ref = FILMS[0].cues;
  const rated: Record<string, number> = {};
  for (let seed = 100; seed < 112; seed++) {
    const other = generateFilm(seed, { duration: 5400 + (seed % 4) * 600, lang: 'nl' });
    const res = syncToReference(ref, other);
    rated[res.rating] = (rated[res.rating] ?? 0) + 1;
    assert.equal(res.rating, 'poor', `film seed ${seed} (${other.length} cues) rated '${res.rating}', pieces ${JSON.stringify(res.pieces.slice(0, 3))}`);
  }
  t.diagnostic(`12 other films: ${JSON.stringify(rated)}`);
});

// ---------------------------------------------------------------------------------------------------
// Speed: a 2-hour film in under a second
// ---------------------------------------------------------------------------------------------------

const LONG = generateFilm(21, { duration: 7200, lang: 'nl' });
const LONG_OTHER = generateFilm(22, { duration: 7200, lang: 'nl' });

test('a 2-hour film with a different frame rate, cuts and missing lines syncs in under 1 s', (t) => {
  const v = makeVariant(
    LONG,
    { ratio: fpsRatio('25', '23.976'), cuts: randomCuts(LONG, new Rng(5), 3), dropRate: 0.15, offset: 12.7, lang: 'nl' },
    5,
    '2 h fps+cuts+missing',
  );
  t.diagnostic(`2 h input: reference ${v.reference.length} cues, candidate ${v.candidate.length} cues`);
  assert.ok(v.reference[v.reference.length - 1].end > 6500, 'input is about 2 hours long');
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    syncToReference(v.reference, v.candidate);
    times.push(performance.now() - t0);
  }
  const median = [...times].sort((a, b) => a - b)[1];
  t.diagnostic(`2 h sync times: ${times.map((x) => `${x.toFixed(0)} ms`).join(', ')}, median ${median.toFixed(0)} ms`);
  assert.ok(median < 1000, `median ${median.toFixed(0)} ms (runs: ${times.map((x) => x.toFixed(0)).join(', ')}) is not under 1000 ms`);
  check(t, v, CORE); // fast but wrong would not do
});

test('a 2-hour film that does not match is rejected in under 1 s', (t) => {
  const times: number[] = [];
  let rating: Rating = 'excellent';
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    rating = syncToReference(LONG, LONG_OTHER).rating;
    times.push(performance.now() - t0);
  }
  const median = [...times].sort((a, b) => a - b)[1];
  t.diagnostic(`2 h wrong-movie times: ${times.map((x) => `${x.toFixed(0)} ms`).join(', ')}, median ${median.toFixed(0)} ms, rating ${rating}`);
  assert.ok(median < 1000, `median ${median.toFixed(0)} ms (runs: ${times.map((x) => x.toFixed(0)).join(', ')}) is not under 1000 ms`);
  assert.equal(rating, 'poor');
});

// ---------------------------------------------------------------------------------------------------
// Contract details
// ---------------------------------------------------------------------------------------------------

test('returned cues are sorted by start, also when the candidate has extra footage', () => {
  // Cues in inserted footage have no place in the reference. Retimed with either neighbouring piece they land
  // out of order around the cut, so the engine has to sort or clamp them: the player looks cues up by time.
  const f = film(0);
  const mid = f.cues[Math.floor(f.cues.length / 2)].end + 0.5;
  const variants = [
    makeVariant(f.cues, { cuts: [{ at: mid, insert: 100 }], offset: 3 }, 1, 'insert 100 s with cues'),
    makeVariant(f.cues, { cuts: [{ at: mid, remove: 100 }], offset: 3 }, 1, 'remove 100 s'),
    generateVariant(f.cues, 'cuts', 5, f.lang),
    generateVariant(f.cues, 'fps+cuts', 3, f.lang),
    generateVariant(film(2).cues, 'cross-language', 2, film(2).lang),
  ];
  for (const v of variants) {
    const res = syncToReference(v.reference, v.candidate);
    for (let i = 1; i < res.cues.length; i++) {
      assert.ok(res.cues[i].start >= res.cues[i - 1].start, `${v.label}: returned cue ${i} starts at ${res.cues[i].start}, before cue ${i - 1} at ${res.cues[i - 1].start}`);
    }
  }
});

test('inputs are not modified', () => {
  const f = film(1);
  const v = generateVariant(f.cues, 'fps+cuts', 3, f.lang);
  const ref = structuredClone(v.reference);
  const cand = structuredClone(v.candidate);
  syncToReference(v.reference, v.candidate);
  assert.deepEqual(v.reference, ref);
  assert.deepEqual(v.candidate, cand);
});

test('empty and tiny inputs do not throw; nothing to match is rated poor', () => {
  const some = film(0).cues.slice(0, 40);
  const cases: [string, Cue[], Cue[], Rating[] | null][] = [
    ['both empty', [], [], ['poor']],
    ['no candidate', some, [], ['poor']],
    ['no reference', [], some, ['poor']],
    ['one candidate cue', some, some.slice(0, 1), ['poor', 'uncertain']],
    ['one reference cue', some.slice(0, 1), some, ['poor', 'uncertain']],
    ['two cues each', some.slice(0, 2), some.slice(0, 2), null],
  ];
  for (const [what, ref, cand, allowed] of cases) {
    let res: SyncResult | undefined;
    assert.doesNotThrow(() => {
      res = syncToReference([...ref], [...cand]);
    }, what);
    assert.ok(res && Array.isArray(res.cues) && Array.isArray(res.pieces), `${what}: result shape`);
    if (allowed) assert.ok(allowed.includes(res.rating), `${what}: rated '${res.rating}', expected ${allowed.join(' or ')}`);
  }
});

// ---------------------------------------------------------------------------------------------------
// Real subtitle files, if any have been put in test/fixtures (see fixtures/README.md)
// ---------------------------------------------------------------------------------------------------

const FIXTURE_DIR = process.env.SUBFIX_FIXTURES_DIR ?? fileURLToPath(new URL('./fixtures/', import.meta.url));

/** film name -> language -> cues, from files named `<film>.<lang>.srt`. */
function discoverFixtures(): Map<string, Map<string, Cue[]>> {
  const films = new Map<string, Map<string, Cue[]>>();
  let names: string[] = [];
  try {
    names = readdirSync(FIXTURE_DIR);
  } catch {
    return films;
  }
  for (const name of names.sort()) {
    const m = /^(.+)\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)?)\.srt$/.exec(name);
    if (!m) continue;
    const cues = parseSrt(readFileSync(join(FIXTURE_DIR, name), 'utf8'));
    if (cues.length < 30) continue;
    if (!films.has(m[1])) films.set(m[1], new Map());
    films.get(m[1])!.set(m[2], cues);
  }
  return films;
}

const REAL = discoverFixtures();
const realFilms = [...REAL.entries()];

if (realFilms.length === 0) {
  test('real subtitle files', { skip: 'no real .srt files in test/fixtures (they could not be downloaded here); see fixtures/README.md' }, () => {});
}

for (const [name, langs] of realFilms) {
  const codes = [...langs.keys()];
  const refLang = codes[0];
  const ref = langs.get(refLang)!;
  for (const [i, spec] of [{ offset: 13.7 }, { offset: -5.2 }, { ratio: fpsRatio('25', '23.976') }, { ratio: fpsRatio('23.976', '25'), offset: 3.3 }].entries()) {
    test(`real ${name}.${refLang}: offset and frame rate ${i + 1}`, (t) => {
      check(t, makeVariant(ref, spec, i, `real ${name}.${refLang}`), CORE);
    });
  }
  for (const otherLang of codes.slice(1)) {
    test(`real ${name}: ${otherLang} candidate against ${refLang} reference`, (t) => {
      for (const [i, spec] of [{ offset: 9.4 }, { ratio: fpsRatio('25', '23.976'), offset: -2.5 }].entries()) {
        // The other translation is in sync with the reference to begin with, so the truth is its own original times.
        const v = makeVariant(langs.get(otherLang)!, spec, i, `real ${name}.${otherLang} vs .${refLang}`);
        check(t, { ...v, reference: ref }, LOOSER);
      }
    });
  }
}

for (const [i, [nameA, a]] of realFilms.entries()) {
  for (const [nameB, b] of realFilms.slice(i + 1)) {
    const refA = [...a.values()][0];
    const candB = [...b.values()][0];
    test(`real wrong movie: ${nameB} against ${nameA} is rated poor`, (t) => {
      for (const spec of [{}, { offset: 7 }, { ratio: fpsRatio('25', '23.976') }]) {
        const v = makeVariant(candB, spec, 1, `real ${nameB}`);
        const res = syncToReference(refA, v.candidate);
        t.diagnostic(`${v.label} against ${nameA}: rating ${res.rating}`);
        assert.equal(res.rating, 'poor', `${v.label} against ${nameA} rated '${res.rating}'`);
      }
    });
  }
}
