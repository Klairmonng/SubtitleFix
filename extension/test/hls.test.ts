import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isMasterPlaylist, joinWebVtt, loadWebVtt, mediaSegments, parseAttributes, subtitleRenditions } from '../src/core/hls.ts';
import { parseSrt } from '../src/core/srt.ts';

const MASTER_URL = 'https://cdn.example.com/ps01/disney/abc/ctr-all.m3u8?token=x';

/** A WebVTT segment with this X-TIMESTAMP-MAP value (none when undefined) and cues [start, end, text]. */
function vtt(map: string | undefined, ...cues: [string, string, string][]): string {
  const head = map === undefined ? 'WEBVTT' : `WEBVTT\nX-TIMESTAMP-MAP=${map}`;
  return [head, ...cues.map(([s, e, t]) => `${s} --> ${e} line:85%\n${t}`)].join('\n\n') + '\n';
}

const cuesOf = (text: string) => parseSrt(text).map((c) => [c.start, c.end, c.text]);

// --- Playlists --------------------------------------------------------------------------

test('attributes: quoted values keep their commas and equals signs; quotes are removed', () => {
  assert.deepEqual(
    parseAttributes('TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="Español, Latinoamérica",URI="r/es.m3u8?a=1,b=2",DEFAULT=NO'),
    { TYPE: 'SUBTITLES', 'GROUP-ID': 'sub-main', NAME: 'Español, Latinoamérica', URI: 'r/es.m3u8?a=1,b=2', DEFAULT: 'NO' },
  );
  assert.deepEqual(parseAttributes('BANDWIDTH=2000000,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1280x720'), {
    BANDWIDTH: '2000000', CODECS: 'avc1.640028,mp4a.40.2', RESOLUTION: '1280x720',
  });
});

test('master playlist: subtitle renditions only, URIs resolved against the playlist URL', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",LANGUAGE="en",URI="r/audio_en.m3u8"',
    '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="CC1",INSTREAM-ID="CC1"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="English [CC]",LANGUAGE="en",DEFAULT=YES,FORCED=NO,' +
      'CHARACTERISTICS="public.accessibility.transcribes-spoken-dialog,public.accessibility.describes-music-and-sound",URI="r/en_CC.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="Nederlands",LANGUAGE="nl",URI="../subs/nl.m3u8?x=1"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-forced",NAME="English [Forced]",LANGUAGE="en",FORCED=YES,URI="/abs/en_forced.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="Deutsch",LANGUAGE="de",URI="https://other.example.com/de.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO="aac",SUBTITLES="sub-main"',
    'r/video_720.m3u8',
  ].join('\r\n');
  assert.equal(isMasterPlaylist(master), true);
  assert.deepEqual(subtitleRenditions(master, MASTER_URL), [
    {
      url: 'https://cdn.example.com/ps01/disney/abc/r/en_CC.m3u8', language: 'en', name: 'English [CC]', groupId: 'sub-main', forced: false,
      characteristics: 'public.accessibility.transcribes-spoken-dialog,public.accessibility.describes-music-and-sound',
    },
    { url: 'https://cdn.example.com/ps01/disney/subs/nl.m3u8?x=1', language: 'nl', name: 'Nederlands', groupId: 'sub-main', forced: false, characteristics: '' },
    { url: 'https://cdn.example.com/abs/en_forced.m3u8', language: 'en', name: 'English [Forced]', groupId: 'sub-forced', forced: true, characteristics: '' },
    { url: 'https://other.example.com/de.m3u8', language: 'de', name: 'Deutsch', groupId: 'sub-main', forced: false, characteristics: '' },
  ]);
});

test('media playlist: segments with durations and discontinuity counts; tags and comments skipped', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:6.006,',
    'seg_00000.vtt',
    '# a comment',
    '#EXTINF:6.006,',
    '../other/seg_00001.vtt?t=1',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:2.5,title',
    'https://cdn2.example.com/seg_00002.vtt',
    '#EXT-X-ENDLIST',
  ].join('\n');
  assert.equal(isMasterPlaylist(playlist), false);
  assert.deepEqual(mediaSegments(playlist, 'https://cdn.example.com/a/r/en.m3u8?token=x'), [
    { url: 'https://cdn.example.com/a/r/seg_00000.vtt', duration: 6.006, discontinuity: 0 },
    { url: 'https://cdn.example.com/a/other/seg_00001.vtt?t=1', duration: 6.006, discontinuity: 0 },
    { url: 'https://cdn2.example.com/seg_00002.vtt', duration: 2.5, discontinuity: 1 },
  ]);
});

test('a master playlist has no segments: its variant URIs have no #EXTINF', () => {
  assert.deepEqual(mediaSegments('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n', MASTER_URL), []);
});

// --- Joining WebVTT segments -------------------------------------------------------------

test('one map in every segment, cues timed from the start: times kept (Disney+ style)', () => {
  const map = 'MPEGTS:900000,LOCAL:00:00:00.000';
  const joined = joinWebVtt([
    vtt(map, ['00:00:01.000', '00:00:02.000', 'One']),
    vtt(map, ['00:00:07.500', '00:00:09.000', 'Two']),
    vtt(map, ['01:00:00.250', '01:00:01.000', 'Three']),
  ]);
  assert.deepEqual(cuesOf(joined.text), [[1, 2, 'One'], [7.5, 9, 'Two'], [3600.25, 3601, 'Three']]);
  assert.equal(joined.cues, 3);
  assert.equal(joined.first, 1);
  assert.equal(joined.map, map);
});

test('segments on their own clock (MPEGTS rising, LOCAL 0) move onto the video clock, the first segment at 0', () => {
  const joined = joinWebVtt([
    vtt('MPEGTS:900000,LOCAL:00:00:00.000', ['00:00:01.000', '00:00:02.000', 'One']),
    vtt('MPEGTS:1440000,LOCAL:00:00:00.000', ['00:00:00.500', '00:00:01.500', 'Two']),
    vtt('LOCAL:00:00:00.000,MPEGTS:1980000', ['00:00:02.000', '00:00:03.000', 'Three']),
  ]);
  // 1440000 − 900000 = 540000 ticks = 6 s; 1980000 − 900000 = 12 s.
  assert.deepEqual(cuesOf(joined.text), [[1, 2, 'One'], [6.5, 7.5, 'Two'], [14, 15, 'Three']]);
});

test('LOCAL rising with MPEGTS: cues timed from the start keep their times', () => {
  const joined = joinWebVtt([
    vtt('MPEGTS:900000,LOCAL:00:00:00.000', ['00:00:01.000', '00:00:02.000', 'One']),
    vtt('MPEGTS:1440000,LOCAL:00:00:06.000', ['00:00:06.500', '00:00:07.500', 'Two']),
  ]);
  assert.deepEqual(cuesOf(joined.text), [[1, 2, 'One'], [6.5, 7.5, 'Two']]);
});

test('segments without a map keep their times', () => {
  const joined = joinWebVtt([vtt(undefined, ['00:01.000', '00:02.000', 'Short stamps']), vtt(undefined, ['00:00:05.000', '00:00:06.000', 'Long'])]);
  assert.deepEqual(cuesOf(joined.text), [[1, 2, 'Short stamps'], [5, 6, 'Long']]);
  assert.equal(joined.map, undefined);
});

test('the 33-bit MPEG-TS clock wrapping between segments', () => {
  const near = 2 ** 33 - 90_000; // 1 s before the wrap
  const joined = joinWebVtt([
    vtt(`MPEGTS:${near},LOCAL:00:00:00.000`, ['00:00:00.200', '00:00:00.800', 'Before']),
    vtt('MPEGTS:90000,LOCAL:00:00:00.000', ['00:00:00.500', '00:00:01.000', 'After']),
  ]);
  assert.deepEqual(cuesOf(joined.text), [[0.2, 0.8, 'Before'], [2.5, 3, 'After']]);
});

test('a cue written in two segments is kept once', () => {
  const map = 'MPEGTS:900000,LOCAL:00:00:00.000';
  const joined = joinWebVtt([
    vtt(map, ['00:00:01.000', '00:00:02.000', 'One'], ['00:00:05.500', '00:00:07.000', 'Across']),
    vtt(map, ['00:00:05.500', '00:00:07.000', 'Across'], ['00:00:08.000', '00:00:09.000', 'Three']),
  ]);
  assert.deepEqual(cuesOf(joined.text), [[1, 2, 'One'], [5.5, 7, 'Across'], [8, 9, 'Three']]);
  assert.equal(joined.cues, 3);
});

test('a cue cut at a segment boundary is joined into one, also on segment clocks', () => {
  const joined = joinWebVtt([
    vtt('MPEGTS:900000,LOCAL:00:00:00.000', ['00:00:05.000', '00:00:06.000', 'Long line\nsecond row']),
    vtt('MPEGTS:1440000,LOCAL:00:00:00.000', ['00:00:00.000', '00:00:06.000', 'Long line\nsecond row']),
    vtt('MPEGTS:1980000,LOCAL:00:00:00.000', ['00:00:00.000', '00:00:00.400', 'Long line\nsecond row']),
  ]);
  assert.deepEqual(cuesOf(joined.text), [[5, 12.4, 'Long line\nsecond row']]);
});

test('the same words again later, or twice in one segment, are separate cues', () => {
  const map = 'MPEGTS:900000,LOCAL:00:00:00.000';
  const joined = joinWebVtt([
    vtt(map, ['00:00:01.000', '00:00:02.000', 'No.'], ['00:00:02.000', '00:00:03.000', 'No.']),
    vtt(map, ['00:00:07.000', '00:00:08.000', 'No.']),
  ]);
  assert.deepEqual(cuesOf(joined.text), [[1, 2, 'No.'], [2, 3, 'No.'], [7, 8, 'No.']]);
});

test('cue settings, identifiers, NOTE and STYLE blocks, BOM and CRLF: only times and text are kept', () => {
  const segment =
    '﻿WEBVTT\r\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\r\n\r\nNOTE made by a packager\r\n\r\n' +
    'STYLE\r\n::cue { color: yellow }\r\n\r\ncue-7\r\n00:00:01.000 --> 00:00:02.000 align:start position:10%\r\n<i>Hello</i>\r\nthere\r\n\r\n\r\n' +
    '00:00:03.000 --> 00:00:04.000\r\n\r\n';
  const joined = joinWebVtt([segment]);
  assert.equal(joined.text, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<i>Hello</i>\nthere\n');
  assert.deepEqual(cuesOf(joined.text), [[1, 2, 'Hello\nthere']]);
});

test('output is WebVTT with two-digit hours, sorted, past 10 hours too', () => {
  const map = 'MPEGTS:900000,LOCAL:00:00:00.000';
  const joined = joinWebVtt([vtt(map, ['10:00:00.000', '10:00:01.500', 'Late'], ['00:00:00.000', '00:00:00.040', 'Early'])]);
  assert.equal(joined.text, 'WEBVTT\n\n00:00:00.000 --> 00:00:00.040\nEarly\n\n10:00:00.000 --> 10:00:01.500\nLate\n');
});

test('cues before the video starts are cut at 0 or dropped', () => {
  const joined = joinWebVtt([
    vtt('MPEGTS:900000,LOCAL:00:00:02.000', ['00:00:00.500', '00:00:01.000', 'Gone'], ['00:00:01.500', '00:00:03.000', 'Cut']),
  ]);
  assert.deepEqual(cuesOf(joined.text), [[0, 1, 'Cut']]);
});

test('no segments or no cues: an empty WebVTT', () => {
  assert.deepEqual(joinWebVtt([]), { text: 'WEBVTT\n\n', cues: 0, first: undefined, map: undefined });
  assert.equal(joinWebVtt(['WEBVTT\n\n']).cues, 0);
});

// --- Loading a rendition ------------------------------------------------------------------

const PLAYLIST_URL = 'https://cdn.example.com/r/en.m3u8';

function server(count: number, delay = 5) {
  const map = 'MPEGTS:900000,LOCAL:00:00:00.000';
  const playlist = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', ...Array.from({ length: count }, (_, i) => `#EXTINF:6.0,\nseg_${i}.vtt`), '#EXT-X-ENDLIST'].join('\n');
  const stats = { calls: [] as string[], inFlight: 0, maxInFlight: 0 };
  const fetchText = async (url: string) => {
    stats.calls.push(url.replace('https://cdn.example.com/r/', ''));
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    // Later segments answer sooner: the result must still be in playlist order.
    const i = Number(url.match(/seg_(\d+)/)?.[1] ?? -1);
    await new Promise((r) => setTimeout(r, i < 0 ? 0 : delay + (count - i)));
    stats.inFlight--;
    if (url === PLAYLIST_URL) return playlist;
    if (i < 0) throw new Error(`HTTP 404 ${url}`);
    const s = (n: number) => `00:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000`;
    return vtt(map, [s(i * 6 + 1), s(i * 6 + 2), `Line ${i}`]);
  };
  return { fetchText, stats, playlist };
}

test('loading a rendition: the playlist, then every segment a few at a time, joined in playlist order', async () => {
  const { fetchText, stats } = server(9);
  const joined = await loadWebVtt(PLAYLIST_URL, fetchText, { concurrency: 3 });
  assert.equal(stats.calls[0], 'en.m3u8');
  assert.equal(stats.calls.length, 10);
  assert.equal(stats.maxInFlight, 3);
  assert.equal(joined.segments, 9);
  assert.equal(joined.discontinuities, 0);
  assert.deepEqual(parseSrt(joined.text).map((c) => c.text), Array.from({ length: 9 }, (_, i) => `Line ${i}`));
  assert.equal(joined.first, 1);
});

test('loading with the playlist at hand fetches only the segments, each URL once', async () => {
  const { fetchText, stats, playlist } = server(3);
  const joined = await loadWebVtt(PLAYLIST_URL, fetchText, { playlist: playlist + '\n#EXTINF:6.0,\nseg_2.vtt\n' });
  assert.deepEqual([...stats.calls].sort(), ['seg_0.vtt', 'seg_1.vtt', 'seg_2.vtt']);
  assert.equal(joined.cues, 3);
});

test('a failed segment fails the load and stops fetching the rest', async () => {
  const { fetchText, stats } = server(20);
  const playlist = '#EXTM3U\n#EXTINF:6,\nseg_0.vtt\n#EXTINF:6,\nmissing.vtt\n' + Array.from({ length: 20 }, (_, i) => `#EXTINF:6,\nseg_${i + 1}.vtt`).join('\n');
  await assert.rejects(loadWebVtt(PLAYLIST_URL, fetchText, { playlist, concurrency: 2 }), /HTTP 404/);
  assert.ok(stats.calls.length < 6, stats.calls.join(', '));
});

test('subtitles in MP4 segments are refused before any segment is fetched', async () => {
  const { fetchText, stats } = server(3);
  const playlist = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6,\nseg_0.m4s\n';
  await assert.rejects(loadWebVtt(PLAYLIST_URL, fetchText, { playlist }), /EXT-X-MAP/);
  assert.deepEqual(stats.calls, []);
});
