import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankCandidates, type OsSubtitle } from '../src/core/rank.ts';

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

test('title + year beats title only beats another film', () => {
  const items = [
    item({ feature_details: { title: 'Free Fall', year: 2022 }, download_count: 90_000 }, 1),
    item({ feature_details: { title: 'Fall', year: 2019 } }, 2),
    item({}, 3),
  ];
  assert.deepEqual(order(items), [3, 2, 1]);
});

test('title matches ignore case, accents and punctuation', () => {
  const [c] = rankCandidates([item({ feature_details: { title: 'Amélie!' } }, 1)], { title: 'amelie', languages: [] });
  assert.ok(c.rank >= 1000);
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

test('drops machine/AI translations and multi-part uploads; each file once', () => {
  const items = [
    item({ machine_translated: true }, 1),
    item({ ai_translated: true }, 2),
    item({ files: [{ file_id: 3 }, { file_id: 4 }] }),
    item({ files: [] }),
    item({ hearing_impaired: true, fps: 23.976, download_count: 5 }, 5),
    item({}, 5),
  ];
  const out = rankCandidates(items, { title: 'Fall', year: 2022, languages: ['en'] });
  assert.equal(out.length, 1);
  assert.deepEqual({ ...out[0], rank: 0 }, {
    fileId: 5,
    language: 'en',
    release: 'Fall.2022.1080p.BluRay.x264',
    fps: 23.976,
    downloads: 5,
    hearingImpaired: true,
    rank: 0,
  });
});
