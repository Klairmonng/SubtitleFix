import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Frame, chooseTarget, hasAdapter, originPattern, siteName } from '../src/background/frames.ts';
import { parseSubtitles } from '../src/core/choose.ts';
import { bestGuess, filmTitle } from '../src/sites/generic/content.ts';
import { fileTrack, genericSniffer, isSubtitleUrl, languageOf, subtitleFormat, toWebVtt } from '../src/sites/generic/page.ts';

const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 23);
const vtt = (n: number, header = 'WEBVTT') =>
  `${header}\n\n${Array.from({ length: n }, (_, i) => `${stamp(10 + i * 3)} --> ${stamp(11 + i * 3)}\nLine ${i + 1}`).join('\n\n')}\n`;
const srt = (n: number) =>
  Array.from({ length: n }, (_, i) => `${i + 1}\n${stamp(10 + i * 3).replace('.', ',')} --> ${stamp(11 + i * 3).replace('.', ',')}\nLine ${i + 1}\n`).join('\n');
const TTML = '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="2s">Hi</p></div></body></tt>';

// --- Page world: subtitle files the page fetches -----------------------------------------

test('subtitle file URLs are wanted; other XML only with a subtitle word in its path', () => {
  for (const url of [
    'https://cdn.example/fall.en.vtt',
    'https://cdn.example/subs/fall.srt?token=abc',
    'https://cdn.example/fall.webvtt#t=1',
    'https://cdn.example/fall.dfxp',
    'https://cdn.example/fall.ttml2',
    'https://cdn.example/captions/fall.xml',
    '/subtitles/en.xml',
  ]) {
    assert.ok(isSubtitleUrl(url), url);
  }
  for (const url of [
    'https://cdn.example/sitemap.xml',
    'https://cdn.example/feed.xml',
    'https://cdn.example/master.m3u8',
    'https://cdn.example/vtt.js',
    'https://cdn.example/x.srt.json',
    'https://cdn.example/preview/thumbnails.vtt',
    'https://cdn.example/storyboard.vtt',
  ]) {
    assert.ok(!isSubtitleUrl(url), url);
  }
});

test('whole subtitle files are recognised by their text; HLS segments, thumbnail sprites, short pieces and other text are not', () => {
  assert.equal(subtitleFormat(vtt(20)), 'vtt');
  assert.equal(subtitleFormat(`\uFEFF${vtt(20)}`), 'vtt');
  assert.equal(subtitleFormat(srt(20)), 'srt');
  assert.equal(subtitleFormat(`\r\n${srt(20).replace(/\n/g, '\r\n')}`), 'srt');
  assert.equal(subtitleFormat(TTML), 'ttml');
  assert.equal(subtitleFormat('<tt:tt xmlns:tt="http://www.w3.org/ns/ttml"></tt:tt>'), 'ttml');
  assert.equal(subtitleFormat(vtt(20, 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000')), undefined);
  const spriteVtt = `WEBVTT\n\n${Array.from({ length: 15 }, (_, i) => `${stamp(i * 5)} --> ${stamp(i * 5 + 5)}\nsprite.jpg#xywh=${i * 160},0,160,90`).join('\n\n')}\n`;
  assert.equal(subtitleFormat(spriteVtt), undefined);
  const thumbVtt = `WEBVTT\n\n${Array.from({ length: 15 }, (_, i) => `${stamp(i * 5)} --> ${stamp(i * 5 + 5)}\nhttps://cdn.example/thumbs/${i}.webp`).join('\n\n')}\n`;
  assert.equal(subtitleFormat(thumbVtt), undefined);
  assert.equal(subtitleFormat(vtt(3)), undefined);
  assert.equal(subtitleFormat('<?xml version="1.0"?><urlset></urlset>'), undefined);
  assert.equal(subtitleFormat('{"subtitles": []}'), undefined);
});

test('the language comes from the query or the file name, else und', () => {
  assert.equal(languageOf('https://cdn.example/sub.vtt?lang=de'), 'de');
  assert.equal(languageOf('https://cdn.example/sub.vtt?x=1&language=pt-BR'), 'pt-BR');
  assert.equal(languageOf('https://cdn.example/Fall.2022.720p.en.srt'), 'en');
  assert.equal(languageOf('https://cdn.example/tt/nl-nl.srt?sig=1'), 'nl-nl');
  assert.equal(languageOf('https://cdn.example/subs_en-US.vtt'), 'en-US');
  assert.equal(languageOf('https://cdn.example/en/subtitles.vtt'), 'und');
  assert.equal(languageOf('https://cdn.example/fall.vtt'), 'und');
});

test('a fetched file is a track named after the file; "forced" in its URL marks it forced', () => {
  assert.deepEqual(fileTrack('https://cdn.example/subs/Fall%20(2022).en.vtt?t=1', 'vtt'), {
    url: 'https://cdn.example/subs/Fall%20(2022).en.vtt?t=1',
    language: 'en',
    name: 'Fall (2022).en.vtt',
    kind: 'subtitle',
    format: 'vtt',
  });
  assert.equal(fileTrack('https://cdn.example/en.forced.srt', 'srt').kind, 'forced');
});

test('read: each new file joins the list once, is the one shown, and is noted once', () => {
  const sniffer = genericSniffer();
  assert.equal(sniffer.read('https://cdn.example/notes.xml', '<notes/>'), undefined);
  const first = sniffer.read('https://cdn.example/fall.nl.vtt?sig=1', vtt(20))!;
  assert.deepEqual(first.tracks?.map((t) => t.name), ['fall.nl.vtt']);
  assert.equal(first.used, 'https://cdn.example/fall.nl.vtt?sig=1');
  assert.equal(first.note, 'Subtitle file https://cdn.example/fall.nl.vtt (vtt, nl)');
  const again = sniffer.read('https://cdn.example/fall.nl.vtt?sig=2', vtt(20))!;
  assert.deepEqual(again.tracks?.map((t) => t.url), ['https://cdn.example/fall.nl.vtt?sig=2']);
  assert.equal(again.note, undefined);
  const second = sniffer.read('https://cdn.example/fall.en.srt', srt(20))!;
  assert.deepEqual(second.tracks?.map((t) => `${t.language} ${t.format}`), ['nl vtt', 'en srt']);
  assert.equal(second.used, 'https://cdn.example/fall.en.srt');
});

test('load: a file track is fetched as is, or reused from read() without fetching again', async () => {
  const sniffer = genericSniffer();
  const text = await sniffer.load!(fileTrack('https://cdn.example/fall.vtt', 'vtt'), async (url) => `got ${url}`);
  assert.equal(text, 'got https://cdn.example/fall.vtt');

  const body = vtt(20);
  sniffer.read('https://cdn.example/cached.vtt?token=1', body);
  const reused = await sniffer.load!(fileTrack('https://cdn.example/cached.vtt?token=1', 'vtt'), async () => {
    throw new Error('should not fetch again');
  });
  assert.equal(reused, body);
});

// --- Page world: cues a script added to a text track ---------------------------------------

test('HLS: a master playlist lists its subtitle renditions; a rendition playlist being fetched is the one shown', () => {
  const sniffer = genericSniffer();
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="nl",NAME="Nederlands",URI="subs/nl.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="en",NAME="English",FORCED=YES,URI="subs/en-forced.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,SUBTITLES="subs"',
    'video/720.m3u8',
  ].join('\n');
  assert.ok(sniffer.wants('https://cdn.example/film/master.m3u8?token=1'));
  const found = sniffer.read('https://cdn.example/film/master.m3u8', master)!;
  assert.deepEqual(found.tracks?.map((t) => [t.url, t.language, t.kind]), [
    ['https://cdn.example/film/subs/nl.m3u8', 'nl', 'subtitle'],
    ['https://cdn.example/film/subs/en-forced.m3u8', 'en', 'forced'],
  ]);
  assert.match(found.note!, /HLS subtitles in .*master\.m3u8: Nederlands/);
  assert.equal(sniffer.read('https://cdn.example/film/master.m3u8', master), undefined, 'the same list again says nothing');
  assert.deepEqual(sniffer.read('https://cdn.example/film/subs/nl.m3u8?t=2', '#EXTM3U\n#EXTINF:6,\nnl-1.vtt'), { used: 'https://cdn.example/film/subs/nl.m3u8' });
  assert.equal(sniffer.read('https://cdn.example/film/video/720.m3u8', '#EXTM3U\n#EXTINF:6,\n1.ts'), undefined);
});

test('HLS: a rendition loads as one WebVTT from its playlist and segments', async () => {
  const sniffer = genericSniffer();
  sniffer.read('https://cdn.example/master.m3u8', '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="nl",NAME="NL",URI="nl.m3u8"\n');
  const files: Record<string, string> = {
    'https://cdn.example/nl.m3u8': '#EXTM3U\n#EXTINF:6,\nnl-1.vtt\n#EXTINF:6,\nnl-2.vtt\n#EXT-X-ENDLIST\n',
    'https://cdn.example/nl-1.vtt': 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOne\n',
    'https://cdn.example/nl-2.vtt': 'WEBVTT\n\n00:00:07.000 --> 00:00:08.000\nTwo\n',
  };
  const text = await sniffer.load!({ url: 'https://cdn.example/nl.m3u8', language: 'nl', name: 'NL', kind: 'subtitle', format: 'vtt' }, async (u) => files[u]);
  assert.deepEqual(parseSubtitles(text).map((c) => [c.start, c.text]), [[1, 'One'], [7, 'Two']]);
});

test('cues become WebVTT that parses back to the same lines; text-less cues and blank lines in text go', () => {
  const cues = [
    { startTime: 3725.5, endTime: 3727.25, text: '<i>Hello</i>\r\nthere' },
    { startTime: 1, endTime: 2.004, text: 'First\n\nline' },
    { startTime: 5, endTime: 6, text: 'A --> B' },
    { startTime: 7, endTime: 8 },
    { startTime: 9, endTime: 9, text: 'empty span' },
  ];
  const text = toWebVtt(cues);
  assert.equal(
    text,
    'WEBVTT\n\n01:02:05.500 --> 01:02:07.250\n<i>Hello</i>\nthere\n\n00:00:01.000 --> 00:00:02.004\nFirst\nline\n\n00:00:05.000 --> 00:00:06.000\nA -> B\n',
  );
  assert.deepEqual(parseSubtitles(text), [
    { start: 1, end: 2.004, text: 'First\nline' },
    { start: 5, end: 6, text: 'A -> B' },
    { start: 3725.5, end: 3727.25, text: 'Hello\nthere' },
  ]);
  assert.equal(toWebVtt([]), 'WEBVTT\n');
});

// --- Content script: the title from the page -------------------------------------------------

test('the part of a page title that names the film', () => {
  assert.equal(filmTitle('Fall (2022) | Mock Movies'), 'Fall (2022)');
  assert.equal(filmTitle('Mock Movies | Fall (2022)'), 'Fall (2022)');
  assert.equal(filmTitle('Watch Fall (2022) Online Free | Mock Movies'), 'Fall (2022)');
  assert.equal(filmTitle('Watch Fall (2022) Full Movie Online'), 'Fall (2022)');
  assert.equal(filmTitle('Fall (2022) - Watch online - Mock Movies'), 'Fall (2022)');
  assert.equal(filmTitle('Mission: Impossible - Fallout (2018) - Mock Movies'), 'Mission: Impossible - Fallout (2018)');
  assert.equal(filmTitle('Spider-Man: No Way Home'), 'Spider-Man: No Way Home');
  assert.equal(filmTitle('Watch Dogs'), 'Watch Dogs');
  assert.equal(filmTitle('Free Guy (2021)'), 'Free Guy (2021)');
  assert.equal(filmTitle('Fall — Mock Movies'), 'Fall');
  assert.equal(filmTitle('Watch Naruto Episode 1 English Subbed at Gogoanime'), 'Naruto Episode 1');
  assert.equal(filmTitle('Watch One Piece Episode 1050 English Dubbed on HiAnime'), 'One Piece Episode 1050');
  assert.equal(filmTitle('Watch Naruto Episode 1 at Gogoanime'), 'Naruto Episode 1');
  assert.equal(filmTitle('Attack on Titan Ep. 5 Online Free'), 'Attack on Titan Ep. 5');
  assert.equal(filmTitle('Night at the Museum'), 'Night at the Museum');
});

test('title guess: the first source that has one, with a year from a later source for the same film', () => {
  assert.deepEqual(bestGuess(['Fall (2022) | Mock Movies']), { title: 'Fall', year: 2022 });
  assert.deepEqual(bestGuess(['Watch Naruto Episode 1 English Subbed at Gogoanime']), { title: 'Naruto', episode: true, season: 1, number: 1 });
  assert.deepEqual(bestGuess([undefined, 'Fall', 'Fall (2022) | Mock Movies']), { title: 'Fall', year: 2022 });
  assert.deepEqual(bestGuess(['Fall', 'Other (2020)']), { title: 'Fall' });
  assert.deepEqual(bestGuess(['Fall (2022)'], { title: 'Sniffed', year: 2001 }), { title: 'Sniffed', year: 2001 });
  assert.equal(bestGuess([undefined, '', 'YouTube']), undefined);
});

// --- Background: which frame gets the card --------------------------------------------------

const frame = (frameId: number, origin: string, video = 0, extra: Partial<Frame> = {}): Frame => ({
  frameId, origin, loaded: false, video, anyVideo: video, players: [], ...extra,
});
const player = (origin: string, width = 960, height = 540) => ({ origin, width, height });

test('the card goes to the frame with the largest loaded video, else the largest video, else the top frame', () => {
  const page = 'https://site.example';
  assert.deepEqual(chooseTarget([frame(0, page, 100), frame(3, 'https://player.example', 500_000)]), { frameId: 3 });
  assert.deepEqual(chooseTarget([frame(0, page, 0, { anyVideo: 20_000 }), frame(3, page, 0, { anyVideo: 90_000 })]), { frameId: 3 });
  assert.deepEqual(chooseTarget([frame(0, page), frame(5, page)]), { frameId: 0 });
  assert.deepEqual(chooseTarget([]), { frameId: 0 });
});

test('a player frame out of reach is asked for when it is larger than any video in reach', () => {
  const page = 'https://site.example';
  const top = (video: number) => frame(0, page, video, { players: [player('https://embed.example')] });
  assert.deepEqual(chooseTarget([top(0)]), { ask: 'https://embed.example' });
  assert.deepEqual(chooseTarget([top(320 * 180)]), { ask: 'https://embed.example' });
  assert.deepEqual(chooseTarget([top(1280 * 720)]), { frameId: 0 }, 'a larger video in reach wins');
  // Reachable once granted; refused or not to be asked (sites with their own adapter): the card goes where it can.
  assert.deepEqual(chooseTarget([top(0), frame(4, 'https://embed.example', 500_000)]), { frameId: 4 });
  assert.deepEqual(chooseTarget([top(0)], true, ['https://embed.example']), { frameId: 0 });
  assert.deepEqual(chooseTarget([top(0)], false), { frameId: 0 });
});

test('a player frame from the page’s own origin is asked for when only the top frame answered', () => {
  const page = 'https://site.example';
  const top = frame(0, page, 0, { players: [player(page)] });
  assert.deepEqual(chooseTarget([top]), { ask: page });
  assert.deepEqual(chooseTarget([top, frame(2, page, 500_000)]), { frameId: 2 });
});

test('small player frames (ads, thumbnails) are not asked for; the largest player frame is', () => {
  const page = 'https://site.example';
  const players = [player('https://ads.example', 300, 250), player('https://small.example', 400, 120), player('https://big.example', 640, 360)];
  assert.deepEqual(chooseTarget([frame(0, page, 0, { players })]), { ask: 'https://big.example' });
  assert.deepEqual(chooseTarget([frame(0, page, 0, { players: players.slice(0, 2) })]), { frameId: 0 });
});

test('sites with their own adapter are told apart by the top frame origin', () => {
  assert.equal(hasAdapter('https://www.primevideo.com'), true);
  assert.equal(hasAdapter('https://www.youtube-nocookie.com'), true);
  assert.equal(hasAdapter('https://movies.example'), false);
  assert.equal(hasAdapter('null'), false);
});

test('the permission asked for is the frame origin on any port; the notice names the host', () => {
  assert.equal(originPattern('https://embed.example'), 'https://embed.example/*');
  assert.equal(originPattern('http://localhost:8080'), 'http://localhost/*');
  assert.equal(siteName('https://www.player.example'), 'player.example');
});
