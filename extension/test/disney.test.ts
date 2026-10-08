import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { renditionTrack } from '../src/core/hls.ts';
import { contentTitle, disneySniffer } from '../src/sites/disney/page.ts';
import { parseSrt } from '../src/core/srt.ts';
import type { Sniffed, Sniffer } from '../src/sites/types.ts';

const CDN = 'https://vod.example.com/ps01/disney/abc';
const MASTER = `${CDN}/ctr-all.m3u8?r=1`;
const master = (...renditions: string[]) =>
  ['#EXTM3U', ...renditions, '#EXT-X-STREAM-INF:BANDWIDTH=2000000,SUBTITLES="sub-main"', 'r/video_720.m3u8'].join('\n');
const EN = '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="English [CC]",LANGUAGE="en",FORCED=NO,URI="r/en_CC.m3u8"';
const NL = '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="Nederlands",LANGUAGE="nl",URI="r/nl.m3u8"';
const FORCED = '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-forced",NAME="English [Forced]",LANGUAGE="en",FORCED=YES,URI="r/en_F.m3u8"';
const MAP = 'X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000';
/** A subtitle playlist of `n` segments named `<lang>/seg_<i>.vtt`. */
const playlist = (lang: string, n = 2) =>
  ['#EXTM3U', '#EXT-X-TARGETDURATION:6', ...Array.from({ length: n }, (_, i) => `#EXTINF:6.0,\n${lang}/seg_${i}.vtt`), '#EXT-X-ENDLIST'].join('\n');

/** A fresh sniffer on mocked timers (`wait` moves them), and what it reported later through start(). */
function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sniffer = disneySniffer();
  const reported: Sniffed[] = [];
  sniffer.start!((found) => reported.push(found));
  return { sniffer, reported, wait: (ms: number) => t.mock.timers.tick(ms) };
}

const read = (s: Sniffer, url: string, body: string) => (s.wants(url) ? s.read(url, body) : 'not wanted');
const used = (url: string) => ({ used: url });

test('wants playlists, subtitle segments and the content API; not video segments or other calls', (t) => {
  const { sniffer } = setup(t);
  for (const url of [MASTER, `${CDN}/r/nl.m3u8`, `${CDN}/r/nl/seg_0.vtt?x=1`,
    'https://disney.content.edge.bamgrid.com/svc/content/DmcVideo/version/5.1/region/US/contentId/abc',
    'https://disney.api.edge.bamgrid.com/explore/v1.4/playerExperience/abc']) {
    assert.equal(sniffer.wants(url), true, url);
  }
  for (const url of [`${CDN}/r/video/seg_0.mp4`, `${CDN}/r/video/seg_0.ts`, 'https://disney.api.edge.bamgrid.com/explore/v1.4/page/x']) {
    assert.equal(sniffer.wants(url), false, url);
  }
});

test('master playlist: the subtitle renditions as tracks, forced and SDH told apart, and a note listing them', (t) => {
  const { sniffer } = setup(t);
  const found = sniffer.read(MASTER, master(EN, NL, FORCED));
  assert.deepEqual(found?.tracks, [
    { url: `${CDN}/r/en_CC.m3u8`, language: 'en', name: 'English [CC]', kind: 'sdh', format: 'vtt' },
    { url: `${CDN}/r/nl.m3u8`, language: 'nl', name: 'Nederlands', kind: 'subtitle', format: 'vtt' },
    { url: `${CDN}/r/en_F.m3u8`, language: 'en', name: 'English [Forced]', kind: 'forced', format: 'vtt' },
  ]);
  assert.equal(
    found?.note,
    `Disney+ ${CDN}/ctr-all.m3u8: 3 subtitle renditions: en English [CC] (sdh), nl Nederlands, en English [Forced] (forced)`,
  );
  assert.match(sniffer.read(MASTER, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n')?.note ?? '', /playlist without subtitles/);
});

test('track kinds: SDH from its characteristics, forced from its group', () => {
  const base = { url: 'u', language: 'en', name: 'English', groupId: 'sub-main', forced: false, characteristics: '' };
  assert.equal(renditionTrack({ ...base, characteristics: 'public.accessibility.describes-music-and-sound' }).kind, 'sdh');
  assert.equal(renditionTrack({ ...base, groupId: 'sub-forced' }).kind, 'forced');
  assert.equal(renditionTrack(base).kind, 'subtitle');
});

test('the player fetching one subtitle playlist: that rendition is shown, told 2 s later and once', (t) => {
  const { sniffer, reported, wait } = setup(t);
  sniffer.read(MASTER, master(EN, NL, FORCED));
  assert.equal(read(sniffer, `${CDN}/r/nl.m3u8`, playlist('nl')), undefined);
  wait(1999);
  assert.deepEqual(reported, []);
  wait(1);
  assert.deepEqual(reported, [used(`${CDN}/r/nl.m3u8`)]);
  wait(10_000);
  read(sniffer, `${CDN}/r/nl.m3u8?again`, playlist('nl'));
  // Forced subtitles play along with any track: never the one shown.
  wait(10_000);
  read(sniffer, `${CDN}/r/en_F.m3u8`, playlist('en_F'));
  wait(10_000);
  assert.deepEqual(reported, [used(`${CDN}/r/nl.m3u8`)]);
  // Another language picked later.
  read(sniffer, `${CDN}/r/en_CC.m3u8`, playlist('en'));
  wait(2000);
  assert.deepEqual(reported, [used(`${CDN}/r/nl.m3u8`), used(`${CDN}/r/en_CC.m3u8`)]);
  // Video and audio playlists say nothing.
  assert.equal(read(sniffer, `${CDN}/r/video_720.m3u8`, '#EXTM3U\n#EXTINF:6,\nv0.ts\n'), undefined);
});

test('the same playlist fetched twice in a row is still the one shown', (t) => {
  const { sniffer, reported, wait } = setup(t);
  sniffer.read(MASTER, master(EN, NL));
  read(sniffer, `${CDN}/r/nl.m3u8`, playlist('nl'));
  wait(500);
  read(sniffer, `${CDN}/r/nl.m3u8?x=2`, playlist('nl'));
  wait(2000);
  assert.deepEqual(reported, [used(`${CDN}/r/nl.m3u8`)]);
});

test('a player that fetches every subtitle playlist: none is told; the segments it fetches tell which rendition shows', (t) => {
  const { sniffer, reported, wait } = setup(t);
  sniffer.read(MASTER, master(EN, NL, FORCED));
  read(sniffer, `${CDN}/r/en_CC.m3u8`, playlist('en'));
  wait(300);
  read(sniffer, `${CDN}/r/en_F.m3u8`, playlist('en_F'));
  read(sniffer, `${CDN}/r/nl.m3u8`, playlist('nl'));
  wait(300);
  read(sniffer, `${CDN}/r/nl.m3u8`, playlist('nl'));
  wait(10_000);
  assert.deepEqual(reported, []);
  assert.deepEqual(read(sniffer, `${CDN}/r/nl/seg_0.vtt?t=9`, 'WEBVTT\n'), used(`${CDN}/r/nl.m3u8`));
  assert.equal(read(sniffer, `${CDN}/r/nl/seg_1.vtt`, 'WEBVTT\n'), undefined);
  assert.equal(read(sniffer, `${CDN}/r/en_F/seg_0.vtt`, 'WEBVTT\n'), undefined);
  assert.equal(read(sniffer, `${CDN}/r/unknown/seg_0.vtt`, 'WEBVTT\n'), undefined);
  assert.deepEqual(read(sniffer, `${CDN}/r/en/seg_1.vtt`, 'WEBVTT\n'), used(`${CDN}/r/en_CC.m3u8`));
});

test('a subtitle playlist before any master playlist is not ours to read', (t) => {
  const { sniffer, reported, wait } = setup(t);
  read(sniffer, `${CDN}/r/nl.m3u8`, playlist('nl'));
  assert.equal(read(sniffer, `${CDN}/r/nl/seg_0.vtt`, 'WEBVTT\n'), undefined);
  wait(5000);
  assert.deepEqual(reported, []);
});

test('another title’s master playlist: what the last one showed is dropped, the new one told again', (t) => {
  const { sniffer, reported, wait } = setup(t);
  sniffer.read(MASTER, master(EN, NL));
  read(sniffer, `${CDN}/r/nl.m3u8`, playlist('nl'));
  wait(500);
  const other = 'https://vod.example.com/ps01/disney/xyz/ctr-all.m3u8';
  assert.equal(sniffer.read(other, master(NL))?.tracks?.[0].url, 'https://vod.example.com/ps01/disney/xyz/r/nl.m3u8');
  read(sniffer, 'https://vod.example.com/ps01/disney/xyz/r/nl.m3u8', playlist('nl'));
  wait(2000);
  assert.deepEqual(reported, [used('https://vod.example.com/ps01/disney/xyz/r/nl.m3u8')]);
});

test('load: the playlist the player fetched is reused, segments joined into one WebVTT, a note with the first cue', async (t) => {
  const { sniffer, reported } = setup(t);
  const [, nl] = sniffer.read(MASTER, master(EN, NL))!.tracks!;
  sniffer.read(`${CDN}/r/nl.m3u8`, playlist('nl', 3));
  const calls: string[] = [];
  const fetchText = async (url: string) => {
    calls.push(url.slice(CDN.length));
    const i = Number(url.match(/seg_(\d)/)![1]);
    // The last line of each segment runs into the next, which repeats it.
    return `WEBVTT\n${MAP}\n\n00:00:0${i * 3 + 1}.000 --> 00:00:0${i * 3 + 2}.000\nLine ${i}\n\n00:00:0${i * 3 + 2}.500 --> 00:00:0${i * 3 + 3}.500\nAcross ${i}\n`
      + (i ? `\n00:00:0${i * 3 - 1}.500 --> 00:00:0${i * 3}.500\nAcross ${i - 1}\n` : '');
  };
  const text = await sniffer.load!(nl, fetchText);
  assert.deepEqual(calls, ['/r/nl/seg_0.vtt', '/r/nl/seg_1.vtt', '/r/nl/seg_2.vtt']);
  assert.deepEqual(parseSrt(text).map((c) => `${c.start} ${c.text}`), [
    '1 Line 0', '2.5 Across 0', '4 Line 1', '5.5 Across 1', '7 Line 2', '8.5 Across 2',
  ]);
  assert.deepEqual(reported, [{
    note: 'Disney+ Nederlands: 3 segments, 6 cues, first at 0:00:01.000 (X-TIMESTAMP-MAP MPEGTS:900000,LOCAL:00:00:00.000); '
      + "Disney+'s own first line should show at video.currentTime 1.0",
  }]);
  // Asked again (the content script timed out): nothing fetched again.
  assert.equal(await sniffer.load!(nl, fetchText), text);
  assert.equal(calls.length, 3);
});

test('load: the playlist is fetched when the player has not; a failed load is tried again next time', async (t) => {
  const { sniffer } = setup(t);
  const [en] = sniffer.read(MASTER, master(EN, NL))!.tracks!;
  const calls: string[] = [];
  let fail = true;
  const fetchText = async (url: string) => {
    calls.push(url.slice(CDN.length));
    if (url.endsWith('.m3u8')) return playlist('en', 1);
    if (fail) throw new Error('HTTP 503');
    return `WEBVTT\n${MAP}\n\n00:00:01.000 --> 00:00:02.000\nHi\n`;
  };
  await assert.rejects(sniffer.load!(en, fetchText), /HTTP 503/);
  fail = false;
  assert.match(await sniffer.load!(en, fetchText), /00:00:01.000 --> 00:00:02.000\nHi/);
  assert.deepEqual(calls, ['/r/en_CC.m3u8', '/r/en/seg_0.vtt', '/r/en_CC.m3u8', '/r/en/seg_0.vtt']);
});

// --- Titles -------------------------------------------------------------------------------

const DMC_MOVIE = {
  data: { DmcVideo: { video: {
    contentId: 'abc', programType: 'movie',
    text: { title: { full: { program: { default: { content: 'Fall', language: 'en' } } } } },
    releases: [{ releaseType: 'original', releaseYear: 2022 }],
  } } },
};
const DMC_EPISODE = {
  data: { DmcVideo: { video: {
    programType: 'episode', seasonSequenceNumber: 1, episodeSequenceNumber: 3,
    text: { title: { full: { program: { default: { content: 'Chapter 3: The Sin' } }, series: { default: { content: 'The Mandalorian' } } } } },
    releases: [{ releaseYear: 2019 }],
  } } },
};
const EXPLORE_EPISODE = { data: { playerExperience: { title: 'Andor', subtitle: 'S1:E3 Reckoning', availId: 'x' } } };
const EXPLORE_MOVIE = { data: { playerExperience: { title: 'Fall', availId: 'y' } } };

test('titles from DmcVideo: a film with its release year; an episode by its series, no year', () => {
  assert.deepEqual(contentTitle(DMC_MOVIE), { title: 'Fall', year: 2022 });
  assert.deepEqual(contentTitle(DMC_EPISODE), { title: 'The Mandalorian', episode: true, season: 1, number: 3 });
});

test('titles from playerExperience: an "S1:E3" subtitle marks an episode', () => {
  assert.deepEqual(contentTitle(EXPLORE_EPISODE), { title: 'Andor', episode: true, season: 1, number: 3 });
  assert.deepEqual(contentTitle(EXPLORE_MOVIE), { title: 'Fall' });
  assert.deepEqual(contentTitle({ data: { playerExperience: { title: 'Loki', subtitle: 'T2:E1 Ouroboros' } } }), { title: 'Loki', episode: true, season: 2, number: 1 });
  assert.deepEqual(contentTitle({ data: { playerExperience: { title: 'Loki', seasonNumber: 1, episodeNumber: 6 } } }), { title: 'Loki', episode: true, season: 1, number: 6 });
  assert.equal(contentTitle({ data: { page: { visuals: { title: 'Fall' } } } }), undefined);
});

test('content responses: the title, noted once per title; an unknown shape is noted', (t) => {
  const { sniffer } = setup(t);
  const url = 'https://disney.content.edge.bamgrid.com/svc/content/DmcVideo/version/5.1/contentId/abc?x=1';
  assert.deepEqual(sniffer.read(url, JSON.stringify(DMC_MOVIE)), {
    title: { title: 'Fall', year: 2022 },
    note: 'Disney+ title: Fall (2022), from https://disney.content.edge.bamgrid.com/svc/content/DmcVideo/version/5.1/contentId/abc',
  });
  assert.deepEqual(sniffer.read(url, JSON.stringify(DMC_MOVIE)), { title: { title: 'Fall', year: 2022 }, note: undefined });
  const player = 'https://disney.api.edge.bamgrid.com/explore/v1.4/playerExperience/x';
  assert.equal(sniffer.read(player, JSON.stringify(EXPLORE_EPISODE))?.note?.startsWith('Disney+ title: Andor, episode'), true);
  assert.deepEqual(sniffer.read(player, JSON.stringify({ data: { other: 1 } })), {
    note: 'Disney+ content without a title (https://disney.api.edge.bamgrid.com/explore/v1.4/playerExperience/x); top-level keys: data',
  });
  assert.equal(sniffer.read(player, 'not json'), undefined);
});
