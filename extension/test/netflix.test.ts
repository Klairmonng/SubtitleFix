import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSniffer, downloadUrls, findManifest, listingOf, readMetadata, shownTrack, trackUrl } from '../src/sites/netflix/page.ts';

const CDN = 'https://ipv4-c001-ams001-ix.1.oca.nflxvideo.net/?o=1&v=99&e=1700000000';
const CDN2 = 'https://ipv4-c002-ams001-ix.1.oca.nflxvideo.net/?o=1&v=99&e=1700000000';
const urls = (key: string) => ({ urls: [{ cdn_id: 1, url: `${CDN}&t=${key}` }, { cdn_id: 2, url: `${CDN2}&t=${key}` }] });

/** A decrypted playback manifest, as the player parses it (assumed shape). */
function manifest(movieId: number, key = 'a') {
  return {
    version: 2,
    result: {
      movieId,
      duration: 6_458_000,
      timedtexttracks: [
        {
          new_track_id: 'T:1:0;1;de;0;0;0;', language: 'de', languageDescription: 'Deutsch', trackType: 'PRIMARY',
          isForcedNarrative: false, isNoneTrack: false,
          ttDownloadables: { 'imsc1.1': urls(`de-imsc-${key}`), 'dfxp-ls-sdh': urls(`de-dfxp-${key}`), 'nflx-cmisc': { isImage: true, ...urls(`de-img-${key}`) } },
        },
        {
          new_track_id: 'T:1:0;1;en;1;0;0;', language: 'en', languageDescription: 'English', trackType: 'ASSISTIVE', rawTrackType: 'closedcaptions',
          isForcedNarrative: false, isNoneTrack: false,
          ttDownloadables: { 'dfxp-ls-sdh': { downloadUrls: { 1: `${CDN}&t=en-${key}` } } },
        },
        {
          new_track_id: 'T:1:0;1;en;0;1;0;', language: 'en', languageDescription: 'English', trackType: 'PRIMARY',
          isForcedNarrative: true, isNoneTrack: false,
          ttDownloadables: { 'webvtt-lssdh-ios8': urls(`en-forced-${key}`) },
        },
        { new_track_id: 'T:1:0;1;ja;0;0;0;', language: 'ja', trackType: 'PRIMARY', isNoneTrack: false, ttDownloadables: { 'nflx-cmisc': { isImage: true, ...urls('ja') } } },
        { new_track_id: 'T:1:0;1;fr;0;0;0;', language: 'fr', trackType: 'PRIMARY', isNoneTrack: false, hydrated: false },
        { new_track_id: 'T:1:1;1;NONE;0;0;0;', language: 'none', languageDescription: 'Off', isNoneTrack: true, ttDownloadables: {} },
      ],
    },
  };
}

const film = { version: '2.1', video: { id: 81000001, title: 'Fall', type: 'movie', year: 2022 } };
const show = {
  video: {
    id: 80057281, title: 'Stranger Things', type: 'show', currentEpisode: 80077209,
    seasons: [{ seq: 1, year: 2016, episodes: [{ id: 80077209, episodeId: 80077209, seq: 1, title: 'Chapter One' }, { id: 80077210, seq: 2, title: 'Chapter Two' }] }],
  },
};
const METADATA = 'https://www.netflix.com/nq/website/memberapi/release/metadata?movieid=81000001&imageFormat=webp';

const de = trackUrl('81000001', 'T:1:0;1;de;0;0;0;');
const cc = trackUrl('81000001', 'T:1:0;1;en;1;0;0;');

test('manifest: text tracks listed with language, Netflix’s name, kind and the best text format', () => {
  const l = listingOf(findManifest(manifest(81000001))!);
  assert.deepEqual([...l.entries.values()].map((e) => e.track), [
    { url: de, language: 'de', name: 'Deutsch', kind: 'subtitle', format: 'dfxp-ls-sdh' },
    { url: cc, language: 'en', name: 'English [CC]', kind: 'cc', format: 'dfxp-ls-sdh' },
    { url: trackUrl('81000001', 'T:1:0;1;en;0;1;0;'), language: 'en', name: 'English (forced)', kind: 'forced', format: 'webvtt-lssdh-ios8' },
  ]);
});

test('manifest: Off, image-only and not yet loaded tracks are left out, with the reason', () => {
  const l = listingOf(findManifest(manifest(81000001))!);
  assert.deepEqual(l.skipped, ['ja (nflx-cmisc only)', 'fr (no downloads)', 'off']);
});

test('manifest: a track loads from its best text profile’s CDNs first, then the other text profile', () => {
  const l = listingOf(findManifest(manifest(81000001))!);
  assert.deepEqual(l.entries.get(de)!.load, [`${CDN}&t=de-dfxp-a`, `${CDN2}&t=de-dfxp-a`, `${CDN}&t=de-imsc-a`, `${CDN2}&t=de-imsc-a`]);
});

test('download URLs in both manifest shapes; anything else gives none', () => {
  assert.deepEqual(downloadUrls({ urls: [{ url: 'https://a/?o=1' }, 'https://b/?o=1', { cdn_id: 3 }] }), ['https://a/?o=1', 'https://b/?o=1']);
  assert.deepEqual(downloadUrls({ downloadUrls: { 12: 'https://a/?o=1', 13: 'https://b/?o=1' } }), ['https://a/?o=1', 'https://b/?o=1']);
  assert.deepEqual(downloadUrls({ size: 12 }), []);
  assert.deepEqual(downloadUrls(null), []);
});

test('the manifest is found in parsed JSON up to two levels down; other JSON is no manifest', () => {
  assert.equal(findManifest(manifest(1))?.movieId, 1);
  assert.equal(findManifest(manifest(1).result)?.movieId, 1);
  assert.equal(findManifest({ payload: [manifest(1).result] })?.movieId, 1);
  assert.equal(findManifest({ a: { b: { c: manifest(1).result } } }), undefined);
  assert.equal(findManifest({ timedtexttracks: [] }), undefined, 'no movie id');
  assert.equal(findManifest(film), undefined);
  assert.equal(findManifest('text'), undefined);
  assert.equal(findManifest(null), undefined);
});

test('tracks are reported once their movie plays, with its title; nothing off /watch', () => {
  const s = createSniffer();
  s.read(METADATA, JSON.stringify(film));
  assert.equal(s.parsed(manifest(81000001)), true);
  assert.equal(s.check({}), undefined);
  const found = s.check({ movieId: '81000001' })!;
  assert.deepEqual(found.tracks?.map((t) => `${t.language} ${t.kind}`), ['de subtitle', 'en cc', 'en forced']);
  assert.deepEqual(found.title, { title: 'Fall', year: 2022 });
  assert.equal(s.check({ movieId: '81000001' }), undefined, 'not again');
});

test('a prefetched manifest of another title is kept, and reported when that title plays', () => {
  const s = createSniffer();
  s.parsed(manifest(81000001));
  s.check({ movieId: '81000001' });
  s.parsed(manifest(81000002));
  assert.match(s.check({ movieId: '81000001' })?.note ?? '', /manifest 81000002 is not the title playing \(81000001\)/);
  assert.equal(s.check({ movieId: '81000001' }), undefined);
  const next = s.check({ movieId: '81000002' })!;
  assert.equal(next.tracks?.[0].url, trackUrl('81000002', 'T:1:0;1;de;0;0;0;'));
});

test('the same movie’s manifest again (a refresh) is no new list, and loads from its fresh URLs', async () => {
  const s = createSniffer();
  s.parsed(manifest(81000001, 'old'));
  const { tracks } = s.check({ movieId: '81000001' })!;
  s.parsed(manifest(81000001, 'new'));
  assert.equal(s.check({ movieId: '81000001' }), undefined);
  const asked: string[] = [];
  await s.load!(tracks![0], async (u) => (asked.push(u), 'WEBVTT'));
  assert.deepEqual(asked, [`${CDN}&t=de-dfxp-new`]);
});

test('load tries the track’s URLs in order until one answers; an unknown track fails', async () => {
  const s = createSniffer();
  s.parsed(manifest(81000001));
  const { tracks } = s.check({ movieId: '81000001' })!;
  const asked: string[] = [];
  const text = await s.load!(tracks![0], async (u) => {
    asked.push(u);
    if (asked.length < 3) throw new Error('HTTP 403');
    return '<tt/>';
  });
  assert.equal(text, '<tt/>');
  assert.deepEqual(asked, [`${CDN}&t=de-dfxp-a`, `${CDN2}&t=de-dfxp-a`, `${CDN}&t=de-imsc-a`]);
  await assert.rejects(s.load!({ ...tracks![0], url: 'netflix-track:1/x' }, async () => ''), /no longer listed/);
});

test('the player fetching any URL of a listed track (any profile or CDN) reports that track as shown, once', () => {
  const s = createSniffer();
  s.parsed(manifest(81000001));
  s.check({ movieId: '81000001' });
  assert.equal(s.wants(`${CDN2}&t=de-img-a`), true);
  assert.deepEqual(s.read(`${CDN2}&t=de-img-a`, ''), { used: de });
  assert.equal(s.read(`${CDN}&t=de-dfxp-a`, ''), undefined, 'same track');
  assert.deepEqual(s.read(`${CDN}&t=en-a`, ''), { used: cc });
});

test('a track the player fetched before its movie was reported comes with the track list', () => {
  const s = createSniffer();
  s.parsed(manifest(81000001));
  assert.equal(s.read(`${CDN}&t=en-a`, ''), undefined);
  assert.equal(s.check({ movieId: '81000001' })?.used, cc);
});

test('the player API names the shown track by id, else by language and kind; Off names none', () => {
  const l = listingOf(findManifest(manifest(81000001))!);
  assert.equal(shownTrack(l, { trackId: 'T:1:0;1;en;1;0;0;', bcp47: 'en' }), cc);
  assert.equal(shownTrack(l, { trackId: 'other', bcp47: 'en', trackType: 'ASSISTIVE' }), cc);
  assert.equal(shownTrack(l, { bcp47: 'de', trackType: 'PRIMARY' }), de);
  assert.equal(shownTrack(l, { bcp47: 'en', trackType: 'PRIMARY', isForcedNarrative: true }), trackUrl('81000001', 'T:1:0;1;en;0;1;0;'));
  assert.equal(shownTrack(l, { trackId: 'T:1:1;1;NONE;0;0;0;', isNoneTrack: true }), undefined);
  assert.equal(shownTrack(l, { bcp47: 'nl' }), undefined);
  assert.equal(shownTrack(l, undefined), undefined);
});

test('a change of the track the player API names is reported, once', () => {
  const s = createSniffer();
  s.parsed(manifest(81000001));
  assert.equal(s.check({ movieId: '81000001', shown: { trackId: 'T:1:0;1;de;0;0;0;' }, api: true })?.used, de);
  assert.equal(s.check({ movieId: '81000001', shown: { trackId: 'T:1:0;1;de;0;0;0;' }, api: true }), undefined);
  assert.deepEqual(s.check({ movieId: '81000001', shown: { trackId: 'T:1:0;1;en;1;0;0;' }, api: true }), { used: cc });
});

test('metadata: a film’s title and year; a show’s title as a series episode, with its episodes’ ids', () => {
  assert.deepEqual(readMetadata(film)?.guess, { title: 'Fall', year: 2022 });
  const m = readMetadata(show)!;
  assert.deepEqual(m.guess, { title: 'Stranger Things', episode: true, season: 1, number: 1 });
  assert.deepEqual(m.ids, ['80057281', '80077209', '80077210']);
  assert.equal(readMetadata({ video: { id: 1 } }), undefined);
  assert.equal(readMetadata({ videos: {} }), undefined);
});

test('metadata of another title (e.g. what plays next) waits for that title’s tracks', () => {
  const s = createSniffer();
  s.parsed(manifest(81000001));
  s.check({ movieId: '81000001' });
  const other = { video: { id: 81000002, title: 'Night', type: 'movie', year: 2021 } };
  assert.equal(s.read(METADATA.replace('81000001', '81000002'), JSON.stringify(other))?.title, undefined);
  s.parsed(manifest(81000002));
  assert.deepEqual(s.check({ movieId: '81000002' })?.title, { title: 'Night', year: 2021 });
});

test('metadata read while nothing plays (e.g. on the browse page) is no title until its movie plays, tracks or not', () => {
  const s = createSniffer();
  assert.equal(s.read(METADATA, JSON.stringify(film))?.title, undefined);
  assert.equal(s.check({}), undefined);
  assert.deepEqual(s.check({ movieId: '81000001' }), { title: { title: 'Fall', year: 2022 } });
  assert.equal(s.check({ movieId: '81000001' }), undefined, 'not again');
});

test('metadata of the movie playing is its title at once', () => {
  const s = createSniffer();
  s.check({ movieId: '81000001' });
  assert.deepEqual(s.read(METADATA, JSON.stringify(film))?.title, { title: 'Fall', year: 2022 });
  assert.equal(s.check({ movieId: '81000001' }), undefined);
});

test('an episode’s tracks come with its show’s title', () => {
  const s = createSniffer();
  s.read(METADATA, JSON.stringify(show));
  s.parsed(manifest(80077210));
  assert.deepEqual(s.check({ movieId: '80077210' })?.title, { title: 'Stranger Things', episode: true, season: 1, number: 2 });
});

test('console notes: one line per track list and per title', () => {
  const s = createSniffer();
  assert.equal(s.read(METADATA, JSON.stringify(film))?.note, 'Netflix metadata: id=81000001 type=movie title=Fall year=2022');
  assert.equal(s.read(METADATA, JSON.stringify(film))?.note, undefined);
  s.parsed(manifest(81000001));
  assert.equal(
    s.check({ movieId: '81000001', api: true })?.note,
    'Netflix manifest 81000001: 3 text tracks: de "Deutsch" subtitle dfxp-ls-sdh (4 URLs), en "English [CC]" cc dfxp-ls-sdh (1 URLs), ' +
      'en "English (forced)" forced webvtt-lssdh-ios8 (2 URLs); skipped: ja (nflx-cmisc only), fr (no downloads), off; title: Fall (2022); player API: yes',
  );
  assert.match(s.read(METADATA, '{"x":1}')?.note ?? '', /without a video title .* top-level keys: x/);
});

test('console notes: the player API answering later is one line of its own', () => {
  const s = createSniffer();
  s.parsed(manifest(81000001));
  assert.match(s.check({ movieId: '81000001' })?.note ?? '', /player API: not yet$/);
  assert.equal(s.check({ movieId: '81000001', api: true })?.note, 'Netflix player API answers: it names the track shown.');
  assert.equal(s.check({ movieId: '81000001', api: true }), undefined);
});

test('wants the metadata and listed track URLs only', () => {
  const s = createSniffer();
  assert.equal(s.wants(METADATA), true);
  assert.equal(s.wants('/nq/website/memberapi/v9a/metadata?movieid=80057281&_=1'), true);
  assert.equal(s.wants(`${CDN}&t=de-dfxp-a`), false, 'not listed yet');
  s.parsed(manifest(81000001));
  assert.equal(s.wants(`${CDN}&t=de-dfxp-a`), true);
  assert.equal(s.wants(`${CDN}&t=video`), false);
  assert.equal(s.wants('https://www.netflix.com/msl/playapi/cadmium/licensedmanifest/1'), false);
});
