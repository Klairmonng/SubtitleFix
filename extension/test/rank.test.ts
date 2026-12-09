import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankCandidates, scoreCandidates, type OsSubtitle, type RawCandidate } from '../src/core/rank.ts';

let nextId = 1;
/** A search result for Fall (2022) in English unless overridden. */
function item(a: Partial<OsSubtitle['attributes']> = {}, fileId = nextId++): OsSubtitle {
  return {
    attributes: {
      language: 'en',
      download_count: 100,
      release: 'Fall.2022.1080p.BluRay.x264',
      feature_details: { title: 'Fall', movie_name: 'Fall', year: 2022 },
      files: [{ file_id: fileId, file_name: 'fall.srt' }],
      ...a,
    },
  };
}

const order = (items: OsSubtitle[], languages = ['en']) =>
  rankCandidates(items, { title: 'Fall', year: 2022, languages }).map((c) => c.fileId);

test('other films are dropped when the title matches; the year counts most', () => {
  const items = [
    item({ feature_details: { title: 'Free Fall', year: 2022 }, download_count: 90_000 }, 1),
    item({ feature_details: { title: 'Fall', year: 2019 }, release: 'Fall.AMZN', from_trusted: true }, 2),
    item({}, 3),
  ];
  assert.deepEqual(order(items), [3, 2]);
  // No exact title at all: keep everything, ranked as usual.
  assert.deepEqual(order([item({ feature_details: { title: 'Fall Out' }, download_count: 1 }, 4), item({ feature_details: { title: 'Free Fall' } }, 5)]), [5, 4]);
});

test('title matches ignore case, accents and punctuation', () => {
  const items = [item({ feature_details: { title: 'Amelia' } }, 1), item({ feature_details: { title: 'Amélie!' } }, 2)];
  assert.deepEqual(rankCandidates(items, { title: 'amelie', languages: [] }).map((c) => c.fileId), [2]);
});

test('first language first, even against a better release', () => {
  const items = [item({ language: 'nl', release: 'Fall.AMZN.WEB-DL', from_trusted: true }, 1), item({}, 2)];
  assert.deepEqual(order(items, ['en', 'nl']), [2, 1]);
  assert.deepEqual(order(items, ['nl', 'en']), [1, 2]);
});

test('AMZN beats other streaming tags beats no tag', () => {
  const items = [
    item({ release: 'Fall.2022.BluRay' }, 1),
    item({ release: 'Fall.2022.1080p.NF.WEBRip' }, 2),
    item({ release: 'Fall.2022.1080p.AMZN.WEB-DL.DDP5.1' }, 3),
    item({ release: 'Fall.2022.DSNP_WEB-DL' }, 4),
  ];
  assert.deepEqual(order(items), [3, 2, 4, 1]);
  // A tag only counts as a whole word.
  assert.deepEqual(order([item({ release: 'Fall.NFO.WEBDLX' }, 5), item({ release: 'Fall.NF' }, 6)]), [6, 5]);
});

test('more downloads and trusted uploads rank higher (downloads on a log scale)', () => {
  assert.deepEqual(order([item({ download_count: 10 }, 1), item({ download_count: 10_000 }, 2)]), [2, 1]);
  assert.deepEqual(order([item({}, 1), item({ from_trusted: true }, 2)]), [2, 1]);
  // 1000x the downloads does not outweigh an AMZN release.
  assert.deepEqual(order([item({ download_count: 100_000 }, 1), item({ download_count: 100, release: 'Fall.AMZN' }, 2)]), [2, 1]);
});

test('on a tie, not hearing impaired first', () => {
  assert.deepEqual(order([item({ hearing_impaired: true }, 1), item({}, 2)]), [2, 1]);
  assert.deepEqual(order([item({ hearing_impaired: true, download_count: 1000 }, 1), item({}, 2)]), [1, 2]);
});

test('drops machine/AI translations and multi-part uploads; each file once', () => {
  const items = [
    item({ machine_translated: true }, 1),
    item({ ai_translated: true }, 2),
    item({ files: [{ file_id: 3 }, { file_id: 4 }] }),
    item({ files: [] }),
    item({ release: '', download_count: 0 }, 5),
    item({}, 5),
  ];
  assert.deepEqual(rankCandidates(items, { title: 'Fall', year: 2022, languages: ['en'] }), [
    { fileId: 5, language: 'en', release: 'fall.srt', rank: 600 },
  ]);
});

test('episodes: matched by series title, other episodes and other series dropped', () => {
  const ep = (season: number, episode: number, parent = 'The Boys') => ({ feature_details: { title: 'Pilot', movie_name: `"${parent}" Pilot`, parent_title: parent, season_number: season, episode_number: episode, year: 2019 } });
  const items = [
    item({ ...ep(1, 1), download_count: 10 }, 1),
    item({ ...ep(1, 2), download_count: 90_000 }, 2),
    item({ ...ep(1, 1, 'The Boys Presents: Diabolical') }, 3),
    item({ ...ep(1, 1), download_count: 500 }, 4),
  ];
  const wanted = { title: 'The Boys', season: 1, number: 1, languages: ['en'] };
  assert.deepEqual(rankCandidates(items, wanted).map((c) => c.fileId), [4, 1]);

  // Different series (like Naruto: Shippuden when searching Naruto) are dropped even when 0 exact series match.
  assert.deepEqual(
    rankCandidates([item({ ...ep(1, 1, 'Naruto: Shippuden'), release: 'Naruto.Shippuuden.001' }, 5)], {
      title: 'Naruto',
      season: 1,
      number: 1,
      languages: ['bg'],
    }),
    [],
  );

  // A trailing release year in parent_title still matches.
  assert.deepEqual(
    rankCandidates([item({ ...ep(1, 1, 'The Flash (2014)'), release: 'The.Flash.S01E01' }, 6)], {
      title: 'The Flash',
      season: 1,
      number: 1,
      languages: ['en'],
    }).map((c) => c.fileId),
    [6],
  );
});

test('scoreCandidates merges multiple sources, deduplicates releases preferring free/no-quota, and ranks uniformly', () => {
  const raw: RawCandidate[] = [
    { fileId: 101, language: 'bg', release: 'Naruto.S01E01.WEB-DL', downloads: 50, titleMatch: true, quotaLimited: true },
    { fileId: 'os3:101', language: 'bg', release: 'Naruto S01E01 WEB-DL', downloads: 50, titleMatch: true },
    { fileId: 'gestdown:1', language: 'en', release: 'Naruto.S01E01.AMZN.WEB-DL', downloads: 20, titleMatch: true },
    { fileId: 'os3:other', language: 'bg', release: 'Other.Show.S01E01', downloads: 9999, titleMatch: false },
  ];
  const ranked = scoreCandidates(raw, { title: 'Naruto', season: 1, number: 1, languages: ['bg', 'en'] });
  assert.deepEqual(ranked.map((c) => c.fileId), ['os3:101', 'gestdown:1']);
});

test('episodes: drops candidates whose release names a different episode (e.g. anime 101 mis-indexed as S01E01)', () => {
  const wrongReleases = [
    '[52wy][Naruto][101][Chs_Cht][x264_aac][DVDRip][VFR][7A118F78]',
    '[HorribleSubs] Naruto Shippuuden 101v2 - 480p',
    'Naruto (TV) 02bg.srt',
    'Naruto (TV) 26-27bg.srt',
    'Naruto - 101',
    '[ANBU-AonE]_Naruto_94_[D12852D2]',
    'Naruto 022 - Chuunin Challenge, Rock Lee vs. Sasuke',
    '22. Naruto Shippuden - 074',
    'Naruto.S02E01.WEB-DL',
    'Naruto.2x01.HDTV',
  ];
  const goodReleases = [
    'Naruto.S01E01.Enter.Naruto.Uzumaki',
    'Naruto 01',
    'Naruto (TV) 01bg.srt',
    'Naruto.S01E001.WEBRip.Netflix',
    '[SOFCJ-Raws] Naruto - 001 (DVDRip 768x576 x264 10bit AC3)',
    'Naruto Episode 1 Seizoen 1',
    'Naruto.E01E01.WS.VTV',
    'Naruto',
    '1.srt',
  ];
  const raw: RawCandidate[] = [
    ...wrongReleases.map((release, i) => ({ fileId: `os3:bad${i}`, language: 'en', release, downloads: 5000, titleMatch: true })),
    ...goodReleases.map((release, i) => ({ fileId: `os3:good${i}`, language: 'en', release, downloads: 10, titleMatch: true })),
  ];
  const ranked = scoreCandidates(raw, { title: 'Naruto', season: 1, number: 1, languages: ['en'] });
  assert.deepEqual(
    new Set(ranked.map((c) => c.fileId)),
    new Set(goodReleases.map((_, i) => `os3:good${i}`)),
  );

  // Number inside the show title itself (like "Mob Psycho 100") does not trip episode matching.
  const mob = scoreCandidates(
    [
      { fileId: 1, language: 'en', release: 'Mob.Psycho.100.01.720p', titleMatch: true },
      { fileId: 2, language: 'en', release: 'Mob.Psycho.100.101.720p', titleMatch: true },
    ],
    { title: 'Mob Psycho 100', season: 1, number: 1, languages: ['en'] },
  );
  assert.deepEqual(mob.map((c) => c.fileId), [1]);

  // Later seasons allow absolute episode numbering unless an explicit SxxEyy contradicts.
  const s3 = scoreCandidates(
    [
      { fileId: 1, language: 'en', release: 'Naruto - 101', titleMatch: true },
      { fileId: 2, language: 'en', release: 'Naruto.S02E01.WEB-DL', titleMatch: true },
    ],
    { title: 'Naruto', season: 3, number: 1, languages: ['en'] },
  );
  assert.deepEqual(s3.map((c) => c.fileId), [1]);
});

test('penalizes releases with explicit Chinese Chs/Cht tags when Chinese is not requested', () => {
  const ranked = scoreCandidates(
    [
      { fileId: 1, language: 'en', release: '[52wy][Naruto][001][Chs_Cht][x264]', downloads: 90_000, titleMatch: true },
      { fileId: 2, language: 'en', release: 'Naruto.001.DVDRip', downloads: 10, titleMatch: true },
    ],
    { title: 'Naruto', season: 1, number: 1, languages: ['en'] },
  );
  assert.deepEqual(ranked.map((c) => c.fileId), [2, 1]);
});

test('machineTranslated candidates rank after human subtitles in the same language, while preserving language priority', () => {
  const ranked = scoreCandidates(
    [
      { fileId: 'sc:tx:bg', language: 'bg', release: 'Naruto.S01E01.AMZN.WEB-DL', downloads: 5000, titleMatch: true, machineTranslated: true },
      { fileId: 'sc:tx:en', language: 'en', release: 'Naruto.S01E01.AMZN.WEB-DL', downloads: 5000, titleMatch: true, machineTranslated: true },
      { fileId: 'os3:en', language: 'en', release: 'Naruto.S01E01.DVDRip', downloads: 10, titleMatch: true },
    ],
    { title: 'Naruto', season: 1, number: 1, languages: ['bg', 'en'] },
  );
  assert.deepEqual(
    ranked.map((c) => c.fileId),
    ['sc:tx:bg', 'os3:en', 'sc:tx:en'],
  );
});
