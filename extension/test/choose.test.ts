import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type FileRef, type Io, type Memory, type Outcome, chooseFile, lengthMismatch } from '../src/core/choose.ts';
import type { Cue } from '../src/core/cues.ts';
import type { Rating } from '../src/core/sync.ts';
import type { Candidate, DownloadResponse, FileId } from '../src/shared/bg-messages.ts';

const FILM = 6000;

/** SRT whose lines say which file they are from; the last line starts at `last` s. */
function srt(fileId: FileId, last = FILM - 300): string {
  const starts = Array.from({ length: 20 }, (_, i) => 10 + (i * (last - 10)) / 19);
  const t = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
  return starts.map((s, i) => `${i + 1}\n${t(s)} --> ${t(s + 2)}\nfile ${fileId}\n`).join('\n');
}

const cand = (fileId: FileId, release = `Film.2022.release${fileId}`, rank = 100 - Number(fileId || 0)): Candidate => ({ fileId, language: 'en', release, rank });
const ref = (c: Candidate): FileRef => ({ fileId: c.fileId, language: c.language, release: c.release });

interface Setup {
  candidates?: Candidate[];
  /** Rating per file id; 'quota' / 'error' make the download fail; a number is the last line's start. */
  files: Record<FileId, Rating | 'quota' | 'error' | number>;
  memory?: Memory;
  sync?: boolean;
  search?: 'error';
  duration?: number;
  year?: number;
  languages?: string[];
  /** Turn stale after this many downloads. */
  staleAfter?: number;
}

async function run(s: Setup) {
  const calls: string[] = [];
  let memory: Memory = s.memory ?? { misfits: [] };
  const fileOf = (cues: Cue[]): FileId => {
    const raw = cues[0].text.split(' ')[1];
    return /^\d+$/.test(raw) ? Number(raw) : raw;
  };
  const io: Io = {
    search: async () => {
      calls.push('search');
      return s.search ? { ok: false, error: 'offline' } : { ok: true, candidates: s.candidates ?? [] };
    },
    download: async (fileId): Promise<DownloadResponse> => {
      calls.push(`dl ${fileId}`);
      const f = s.files[fileId];
      if (f === 'quota') return { ok: false, error: 'limit', quota: true };
      if (f === 'error' || f === undefined) return { ok: false, error: 'network' };
      return { ok: true, text: srt(fileId, typeof f === 'number' ? f : undefined), remaining: 4 };
    },
    sync: s.sync === false ? undefined : (cues) => ({ cues, rating: (s.files[fileOf(cues)] as Rating) ?? 'good' }),
    load: async () => memory,
    save: async (m) => {
      memory = m;
    },
    step: () => {},
    log: () => {},
    stale: () => s.staleAfter !== undefined && calls.filter((c) => c.startsWith('dl')).length >= s.staleAfter,
  };
  const outcome = await chooseFile({ year: s.year ?? 2022, languages: s.languages ?? ['en'], duration: s.duration ?? FILM }, io);
  return { outcome, calls, memory };
}

const shownId = (o: Outcome) => (o.kind === 'shown' ? o.file.fileId : undefined);
const ids = (m: Memory) => m.misfits.map((f) => f.fileId);

test('no film-length video: nothing is searched or downloaded', async () => {
  for (const duration of [NaN, 0, 120, 600, Infinity]) {
    const r = await run({ candidates: [cand(1)], files: { 1: 'excellent' }, duration });
    assert.equal(r.outcome.kind, 'no-film');
    assert.deepEqual(r.calls, []);
  }
});

test('stops at the first excellent or good fit, in rank order', async () => {
  const r = await run({ candidates: [cand(2, 'b', 50), cand(1, 'a', 90), cand(3, 'c', 70)], files: { 1: 'poor', 3: 'good', 2: 'excellent' } });
  assert.equal(shownId(r.outcome), 3);
  assert.deepEqual(r.calls, ['search', 'dl 1', 'dl 3']);
  assert.equal(r.memory.pick?.fileId, 3);
  assert.deepEqual(ids(r.memory), [1]);
  assert.equal(r.outcome.kind === 'shown' && r.outcome.rating, 'good');
});

test('skips the same release as a misfit and another year, also for the first candidate', async () => {
  const r = await run({
    candidates: [cand(9, 'Film.1999.DVDRip'), cand(1, 'Film.2022.WEB-DL'), cand(2, 'film 2022 web dl'), cand(3, 'Film.2014.BluRay'), cand(4, 'Film.2022.BluRay')],
    files: { 9: 'excellent', 1: 'poor', 2: 'excellent', 3: 'excellent', 4: 'excellent' },
  });
  assert.equal(shownId(r.outcome), 4);
  assert.deepEqual(r.calls, ['search', 'dl 1', 'dl 4']);
  assert.equal(r.outcome.kind === 'shown' && r.outcome.downloads, 2);
});

test('a release year one off still counts as the same film', async () => {
  const r = await run({ candidates: [cand(1, 'Film.2021.WEB')], files: { 1: 'good' } });
  assert.equal(shownId(r.outcome), 1);
});

test('at most 3 new downloads; the next search goes on past file 3', async () => {
  const candidates = [1, 2, 3, 4, 5, 6, 7].map((id) => cand(id));
  const files = { 1: 'poor', 2: 'poor', 3: 'poor', 4: 'poor', 5: 'excellent', 6: 'good', 7: 'good' } as const;
  const first = await run({ candidates, files });
  assert.equal(first.outcome.kind, 'no-fit');
  assert.equal(first.outcome.downloads, 3);
  assert.equal(first.outcome.untried, 4);
  assert.deepEqual(ids(first.memory), [1, 2, 3]);
  const second = await run({ candidates, files, memory: first.memory });
  assert.deepEqual(second.calls, ['search', 'dl 4', 'dl 5']);
  assert.equal(shownId(second.outcome), 5);
  assert.deepEqual(ids(second.memory), [1, 2, 3, 4]);
  assert.equal(second.memory.pick?.fileId, 5);
});

test('nothing left to try: no-fit with 0 untried', async () => {
  const r = await run({ candidates: [cand(1)], files: { 1: 'excellent' }, memory: { misfits: [ref(cand(1))] } });
  assert.deepEqual(r.outcome, { kind: 'no-fit', downloads: 0, untried: 0 });
  assert.deepEqual(r.calls, ['search']);
});

test('keeps the first uncertain fit when nothing fits well; the others become misfits', async () => {
  const r = await run({ candidates: [cand(1), cand(2), cand(3)], files: { 1: 'uncertain', 2: 'poor', 3: 'uncertain' } });
  assert.equal(shownId(r.outcome), 1);
  assert.equal(r.outcome.kind === 'shown' && r.outcome.rating, 'uncertain');
  assert.equal(r.memory.pick?.fileId, 1);
  assert.deepEqual(ids(r.memory).sort(), [2, 3]);
});

test('a good fit after an uncertain one wins', async () => {
  const r = await run({ candidates: [cand(1), cand(2)], files: { 1: 'uncertain', 2: 'excellent' } });
  assert.equal(shownId(r.outcome), 2);
  assert.deepEqual(ids(r.memory), [1]);
});

test('files far longer or much shorter than the video are rejected before syncing', async () => {
  const r = await run({ candidates: [cand(1), cand(2), cand(3)], files: { 1: FILM + 500, 2: FILM * 0.4, 3: 'good' } });
  assert.equal(shownId(r.outcome), 3);
  assert.deepEqual(ids(r.memory), [1, 2]);
});

test('lengthMismatch allows a 25 fps stretch and a 2 minute spare, not more', () => {
  const ending = (last: number): Cue[] => [{ start: last, end: last + 2, text: 'x' }];
  assert.equal(lengthMismatch(ending(FILM - 400), FILM), undefined);
  assert.equal(lengthMismatch(ending(FILM * 1.0427 + 100), FILM), undefined);
  assert.match(lengthMismatch(ending(FILM * 1.0427 + 200), FILM) ?? '', /^last line at 1:47:36.200, video is 1:40:00.000$/);
  assert.equal(lengthMismatch(ending(FILM * 0.55), FILM), undefined);
  assert.ok(lengthMismatch(ending(FILM * 0.45), FILM));
  assert.ok(lengthMismatch([], FILM));
});

test('the file shown last time is reused with no search when it still fits well', async () => {
  const r = await run({ candidates: [cand(1)], files: { 7: 'excellent', 1: 'excellent' }, memory: { pick: ref(cand(7)), misfits: [] } });
  assert.deepEqual(r.calls, ['dl 7']);
  assert.equal(shownId(r.outcome), 7);
  assert.equal(r.outcome.kind === 'shown' && r.outcome.downloads, 0);
});

test('a stored pick that no longer fits becomes a misfit, and the search goes on without it', async () => {
  const r = await run({ candidates: [cand(7), cand(1)], files: { 7: 'poor', 1: 'good' }, memory: { pick: ref(cand(7)), misfits: [] } });
  assert.deepEqual(r.calls, ['dl 7', 'search', 'dl 1']);
  assert.equal(shownId(r.outcome), 1);
  assert.deepEqual(ids(r.memory), [7]);
});

test('an uncertain stored pick is kept unless a new file fits better', async () => {
  const memory = { pick: ref(cand(7)), misfits: [] };
  const kept = await run({ candidates: [cand(7), cand(1)], files: { 7: 'uncertain', 1: 'poor' }, memory });
  assert.equal(shownId(kept.outcome), 7);
  assert.deepEqual(kept.calls, ['dl 7', 'search', 'dl 1']);
  const beaten = await run({ candidates: [cand(7), cand(1)], files: { 7: 'uncertain', 1: 'good' }, memory });
  assert.equal(shownId(beaten.outcome), 1);
  assert.deepEqual(ids(beaten.memory), [7]);
});

test('a stored pick in a language no longer wanted is not used', async () => {
  const pick = { fileId: 7, language: 'nl', release: 'x' };
  const r = await run({ candidates: [cand(1)], files: { 7: 'excellent', 1: 'good' }, memory: { pick, misfits: [] } });
  assert.deepEqual(r.calls, ['search', 'dl 1']);
});

test('quota: stop downloading; show an uncertain fit found before it', async () => {
  const none = await run({ candidates: [cand(1), cand(2)], files: { 1: 'quota', 2: 'good' } });
  assert.deepEqual(none.outcome, { kind: 'quota', error: 'limit' });
  assert.deepEqual(none.calls, ['search', 'dl 1']);
  const some = await run({ candidates: [cand(1), cand(2), cand(3)], files: { 1: 'uncertain', 2: 'quota', 3: 'good' } });
  assert.equal(shownId(some.outcome), 1);
});

test('failed downloads are not misfits: they are tried again next time', async () => {
  const r = await run({ candidates: [cand(1), cand(2)], files: { 1: 'error', 2: 'error' } });
  assert.deepEqual(r.outcome, { kind: 'download-failed', error: 'network' });
  assert.deepEqual(ids(r.memory), []);
});

test('without a Prime track the first usable file is shown unsynced', async () => {
  const r = await run({ candidates: [cand(1), cand(2), cand(3)], files: { 1: FILM + 900, 2: 'poor', 3: 'good' }, sync: false });
  assert.equal(shownId(r.outcome), 2);
  assert.equal(r.outcome.kind === 'shown' && r.outcome.rating, undefined);
});

test('switching to a language with nothing that fits keeps the pick of the other language', async () => {
  const pick = { fileId: 7, language: 'en', release: 'x' };
  const none = await run({ candidates: [], files: {}, languages: ['bg'], memory: { pick, misfits: [] } });
  assert.deepEqual(none.memory.pick, pick);
  const shown = await run({ candidates: [{ ...cand(1), language: 'bg' }], files: { 1: 'good' }, languages: ['bg'], memory: { pick, misfits: [] } });
  assert.equal(shown.memory.pick?.fileId, 1);
});

test('search failure and no results', async () => {
  assert.deepEqual((await run({ files: {}, search: 'error' })).outcome, { kind: 'search-failed', error: 'offline' });
  assert.deepEqual((await run({ candidates: [], files: {} })).outcome, { kind: 'no-results' });
});

test('quota: skips remaining files from the same source, falls back to another source', async () => {
  const r = await run({
    candidates: [cand(1, 'Film.2022.a', 90), cand(2, 'Film.2022.b', 80), cand('os3:9', 'Film.2022.c', 70)],
    files: { 1: 'quota', 2: 'excellent', 'os3:9': 'good' },
  });
  assert.equal(shownId(r.outcome), 'os3:9');
  assert.deepEqual(r.calls, ['search', 'dl 1', 'dl os3:9']);
});

test('no-fit reports a valid-length poor fallback so the UI can still offer it unsynced', async () => {
  const r = await run({ candidates: [cand(1), cand(2)], files: { 1: FILM + 500, 2: 'poor' } });
  assert.equal(r.outcome.kind, 'no-fit');
  assert.equal(r.outcome.fallback?.file.fileId, 2);
  assert.equal(r.outcome.fallback?.cues.length, 20);
});

test('cancelled mid-way: nothing shown, what was learnt is kept', async () => {
  const r = await run({ candidates: [cand(1), cand(2), cand(3)], files: { 1: 'poor', 2: 'poor', 3: 'good' }, staleAfter: 2 });
  assert.deepEqual(r.outcome, { kind: 'cancelled' });
  assert.deepEqual(r.calls, ['search', 'dl 1', 'dl 2']);
  assert.deepEqual(ids(r.memory), [1]);
});
