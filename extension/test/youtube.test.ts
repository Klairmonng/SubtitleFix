import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSubtitles } from '../src/core/choose.ts';
import type { Track } from '../src/page/messages.ts';
import { sniffer, toWebVtt, videoIdIn, videoTitle } from '../src/sites/youtube/page.ts';
import type { Sniffed } from '../src/sites/types.ts';

// The sniffer keeps state (the page's video, the text the player fetched): each test uses its own video ids.
const YT = 'https://www.youtube.com';
const PLAYER = `${YT}/youtubei/v1/player?prettyPrint=false`;

/** A caption track's baseUrl, shaped like YouTube's. */
const base = (v: string, lang: string, extra = '') =>
  `${YT}/api/timedtext?v=${v}&ei=E&caps=asr&opi=1&xoaf=5&hl=en&ip=0.0.0.0&ipbits=0&expire=1&sparams=ip,ipbits,expire,v,ei,caps,opi,xoaf&signature=S&key=yt8${extra}&lang=${lang}`;
/** What the player asks for: the baseUrl plus format, client fields and its token. */
const request = (baseUrl: string, extra = '') => `${baseUrl}&fmt=json3&xorb=2&xobt=3&xovt=3&cbr=Chrome&c=WEB&cver=2.20260930&pot=TOKEN${extra}`;

const manual = (v: string, lang: string, name: string, extra = '') => ({
  baseUrl: base(v, lang, extra), name: { runs: [{ text: name }] }, vssId: `.${lang}`, languageCode: lang, isTranslatable: true,
});
const asr = (v: string, lang: string, name: string) => ({
  baseUrl: base(v, lang, '&kind=asr'), name: { simpleText: name }, vssId: `a.${lang}`, languageCode: lang, kind: 'asr', isTranslatable: true,
});

function player(id: string, title: string, captionTracks: object[] = []): string {
  const captions = captionTracks.length ? { playerCaptionsTracklistRenderer: { captionTracks, translationLanguages: [] } } : undefined;
  return JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id, title, lengthSeconds: '1800' }, captions });
}

const json3 = (events: object[]) => JSON.stringify({ wireMagic: 'pb3', pens: [{}], events });
const LINE = json3([{ tStartMs: 1500, dDurationMs: 2000, segs: [{ utf8: 'Hello' }] }]);

const read = (url: string, body: string): Sniffed => sniffer.read(url, body) ?? {};
const tracksOf = (id: string, title: string, captions: object[]): Track[] => read(PLAYER, player(id, title, captions)).tracks ?? [];
const path = (url: string) => url.split('?')[0];
const unused = async (url: string): Promise<string> => assert.fail(`fetched ${url}`);

test('wants the player response and the timedtext requests only', () => {
  assert.ok(sniffer.wants(PLAYER));
  assert.ok(sniffer.wants(`${YT}/youtubei/v1/player`));
  assert.ok(sniffer.wants(request(base('a', 'en'))));
  assert.ok(sniffer.wants('/api/timedtext?v=a&lang=en&fmt=json3'));
  assert.ok(!sniffer.wants(`${YT}/youtubei/v1/player/heartbeat?alt=json`));
  assert.ok(!sniffer.wants(`${YT}/youtubei/v1/next?prettyPrint=false`));
  assert.ok(!sniffer.wants(`${YT}/api/stats/watchtime?ns=yt`));
});

test('player response: tracks with manual ones first, the title, and a note once per video', () => {
  const body = player('vid1', 'Fall (2022)', [asr('vid1', 'en', 'English (auto-generated)'), manual('vid1', 'nl', 'Dutch')]);
  const found = read(PLAYER, body);
  assert.deepEqual(
    found.tracks?.map((t) => [t.language, t.name, t.kind, t.format]),
    [['nl', 'Dutch', 'subtitle', 'json3'], ['en', 'English (auto-generated)', 'auto-generated', 'json3']],
  );
  assert.deepEqual(found.title, { title: 'Fall', year: 2022 });
  assert.equal(found.note, 'YouTube video vid1 "Fall (2022)", 1800 s; tracks: nl subtitle "Dutch", en auto-generated "English (auto-generated)"');
  assert.equal(found.used, undefined);
  const again = read(PLAYER, body);
  assert.deepEqual(again.tracks, found.tracks);
  assert.equal(again.note, undefined);
});

test('each video’s tracks have their own URL path, kept on YouTube’s host', () => {
  const [one] = tracksOf('vid2a', 'One', [manual('vid2a', 'en', 'English')]);
  const [two, auto] = tracksOf('vid2b', 'Two', [manual('vid2b', 'en', 'English'), asr('vid2b', 'en', 'English (auto-generated)')]);
  assert.notEqual(path(one.url), path(two.url));
  assert.notEqual(path(two.url), path(auto.url));
  assert.ok(one.url.startsWith(`${YT}/api/timedtext/`), one.url);
});

test('the track the player fetches is named as used: by video, language, auto-generated or not, and name', () => {
  const [plain, named, auto] = tracksOf('vid3', 'Three', [
    asr('vid3', 'en', 'English (auto-generated)'), manual('vid3', 'en', 'English'), manual('vid3', 'en', 'English - CC', '&name=CC'),
  ]).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual([plain.name, named.name, auto.name], ['English', 'English - CC', 'English (auto-generated)']);
  assert.equal(read(request(base('vid3', 'en', '&kind=asr')), LINE).used, auto.url);
  assert.equal(read(request(base('vid3', 'en', '&name=CC')), LINE).used, named.url);
  assert.equal(read('/api/timedtext?v=vid3&lang=en&fmt=json3', LINE).used, plain.url, 'relative URL');
});

test('captions fetched before their track list: the list names them as used', () => {
  assert.equal(sniffer.read(request(base('vid4', 'de')), LINE), undefined);
  const found = read(PLAYER, player('vid4', 'Four', [manual('vid4', 'en', 'English'), manual('vid4', 'de', 'German')]));
  assert.equal(found.used, found.tracks?.[1].url);
});

test('auto-translated captions count as their source track', () => {
  const [, auto] = tracksOf('vid5', 'Five', [asr('vid5', 'en', 'English (auto-generated)'), manual('vid5', 'fr', 'French')]);
  assert.equal(read(request(base('vid5', 'en', '&kind=asr'), '&tlang=bg'), LINE).used, auto.url);
});

test('captions of the page’s video that match no listed track are noted once', () => {
  tracksOf('vid6', 'Six', [manual('vid6', 'en', 'English')]);
  assert.match(read(request(base('vid6', 'fr')), LINE).note ?? '', /^YouTube captions vid6\/\.fr \(text\) match no listed track: vid6\/\.en$/);
  assert.deepEqual(read(request(base('vid6', 'fr')), LINE), {});
  // Another video's captions (a thumbnail preview): not ours to note.
  assert.deepEqual(read(request(base('other6', 'en')), LINE), {});
});

test('load: the player’s json3 as WebVTT, without window definitions and newline-only events', async () => {
  const [track] = tracksOf('vid7', 'Seven', [manual('vid7', 'en', 'English')]);
  read(request(base('vid7', 'en')), json3([
    { tStartMs: 0, dDurationMs: 1_800_000, id: 1, wpWinPosId: 1, wsWinStyleId: 1 },
    { tStartMs: 1500, dDurationMs: 2000, wWinId: 1, segs: [{ utf8: 'Hello' }, { utf8: ' there', tOffsetMs: 400, acAsrConf: 0 }] },
    { tStartMs: 3500, dDurationMs: 10, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 3600, dDurationMs: 900, wWinId: 1, segs: [{ utf8: ' ' }] },
    { tStartMs: 3_723_004, dDurationMs: 996, wWinId: 1, segs: [{ utf8: 'Rock --> <roll>\n\nline two' }] },
  ]));
  const vtt = await sniffer.load!(track, unused);
  assert.match(vtt, /^WEBVTT\n\n00:00:01\.500 --> 00:00:03\.500\nHello there\n\n01:02:03\.004 --> 01:02:04\.000\n/);
  assert.deepEqual(parseSubtitles(vtt), [
    { start: 1.5, end: 3.5, text: 'Hello there' },
    { start: 3723.004, end: 3724, text: 'Rock --&gt; &lt;roll&gt;\nline two' },
  ]);
});

test('srv3 and srv1 XML become WebVTT; WebVTT and TTML pass as they are', () => {
  const srv3 = '<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><head><pen id="1"/></head><body>' +
    '<p t="1500" d="2000">Hello <s t="400">there</s></p><p t="4000" d="1000" a="1"></p><p t="5000" d="1000">One<br/>Two</p></body></timedtext>';
  assert.deepEqual(parseSubtitles(toWebVtt(srv3)), [
    { start: 1.5, end: 3.5, text: 'Hello there' },
    { start: 5, end: 6, text: 'One\nTwo' },
  ]);
  const srv1 = '<?xml version="1.0" encoding="utf-8" ?><transcript><text start="1.5" dur="2">Hello</text><text start="62.25" dur="1.5">Bye</text></transcript>';
  assert.deepEqual(parseSubtitles(toWebVtt(srv1)), [
    { start: 1.5, end: 3.5, text: 'Hello' },
    { start: 62.25, end: 63.75, text: 'Bye' },
  ]);
  const vtt = 'WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n';
  assert.equal(toWebVtt(vtt), vtt);
  const ttml = '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="2s">Hi</p></div></body></tt>';
  assert.equal(toWebVtt(ttml), ttml);
});

test('load without the player’s text: the baseUrl as json3, and a clear error when that is empty too', async () => {
  const [track] = tracksOf('vid8', 'Eight', [manual('vid8', 'en', 'English')]);
  read(request(base('vid8', 'en')), ''); // the player's own request came back empty: not kept
  const asked: string[] = [];
  const empty = async (url: string) => (asked.push(url), '');
  await assert.rejects(sniffer.load!(track, empty), { message: 'Turn on YouTube’s captions once so SubFix can read them' });
  const u = new URL(asked[0]);
  assert.equal(`${u.origin}${u.pathname}`, `${YT}/api/timedtext`);
  assert.deepEqual([u.searchParams.get('v'), u.searchParams.get('lang'), u.searchParams.get('signature'), u.searchParams.get('fmt')], ['vid8', 'en', 'S', 'json3']);
  await assert.rejects(sniffer.load!(track, async () => assert.fail('HTTP 403')), /Turn on YouTube’s captions once/);
  assert.deepEqual(parseSubtitles(await sniffer.load!(track, async () => LINE)), [{ start: 1.5, end: 3.5, text: 'Hello' }]);
});

test('a video without captions: its title and a note, no tracks', () => {
  const found = read(PLAYER, player('vid9', 'Some Clip'));
  assert.deepEqual(found.tracks, []);
  assert.deepEqual(found.title, { title: 'Some Clip' });
  assert.match(found.note ?? '', /^YouTube video vid9 "Some Clip", 1800 s; no caption tracks$/);
});

test('responses that are not JSON or name no video are ignored', () => {
  assert.equal(sniffer.read(PLAYER, '<!doctype html>'), undefined);
  assert.equal(sniffer.read(PLAYER, '{"responseContext":{}}'), undefined);
  assert.equal(sniffer.read(`${YT}/api/timedtext?caps=asr&fmt=json3`, LINE), undefined);
});

test('video titles: full-movie markers dropped, the year only from the title', () => {
  assert.deepEqual(videoTitle('Fall (2022)'), { title: 'Fall', year: 2022 });
  assert.deepEqual(videoTitle('Fall'), { title: 'Fall' });
  assert.deepEqual(videoTitle('Fall (2022) | Full Movie'), { title: 'Fall', year: 2022 });
  assert.deepEqual(videoTitle('FALL - Full Movie HD | Thriller'), { title: 'FALL' });
  assert.deepEqual(videoTitle('Fall (Free Full Movie)'), { title: 'Fall' });
  assert.deepEqual(videoTitle('Fall (2022) [Full Length Movie]'), { title: 'Fall', year: 2022 });
  assert.deepEqual(videoTitle('Fall (2022) - YouTube'), { title: 'Fall', year: 2022 });
  assert.deepEqual(videoTitle('Spider-Man: No Way Home'), { title: 'Spider-Man: No Way Home' });
  assert.deepEqual(videoTitle('The Full Monty'), { title: 'The Full Monty' });
});

test('video ids in page URLs', () => {
  assert.equal(videoIdIn('https://www.youtube.com/watch?v=abc_-123&list=PL1&t=30s'), 'abc_-123');
  assert.equal(videoIdIn('https://m.youtube.com/watch?v=abc123'), 'abc123');
  assert.equal(videoIdIn('https://www.youtube-nocookie.com/embed/abc123?start=4'), 'abc123');
  assert.equal(videoIdIn('https://www.youtube.com/shorts/abc123'), 'abc123');
  assert.equal(videoIdIn('https://www.youtube.com/live/abc123?si=x'), 'abc123');
  assert.equal(videoIdIn('https://www.youtube.com/'), undefined);
  assert.equal(videoIdIn('https://www.youtube.com/results?search_query=fall&v=no'), undefined);
});
