// End-to-end on a mocked Disney+ page (harness in helpers.ts): an HLS master playlist with WebVTT subtitle
// renditions on a CDN host, Disney's content API for the title. Run with `npm run build && node --test test/e2e/disney.e2e.ts`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { formatTime } from '../../src/core/cues.ts';
import { REF, VIDEO, cardShows, click, confirm, launch, logs, openPage, osCalls, osQueries, overlayLine, resetStorage, seek, stamp, until } from './helpers.ts';

const DISNEY = 'https://www.disneyplus.com';
const CDN = 'https://vod-mock.media.dssott.com/ps01/disney';
const DMC = 'https://disney.content.edge.bamgrid.com/svc/content/DmcVideo/version/5.1/region/US/audience/k-false,l-true/maturity/1850/language/en/contentId';
const EXPLORE = 'https://disney.api.edge.bamgrid.com/explore/v1.4/playerExperience';
const CORS = { 'access-control-allow-origin': '*' };

// --- Mock Disney+ pages: /play/fall (a film), /play/episode. The player is a <disney-web-player> with captions
// in the page and in its shadow root. Like a player that loads every subtitle playlist, it fetches all three,
// English first, then segments of the one it shows: Nederlands. With ?lazy it fetches only Nederlands' playlist.
const PAGE = `<!doctype html><html><head><title>Fall | Disney+</title></head>
<body style="margin:0;background:#000">
<disney-web-player id="player" style="display:block;position:relative;width:960px;height:540px">
<video id="v" muted style="width:960px;height:540px"></video>
<div class="TimedTextOverlay" style="position:absolute;bottom:20px;width:100%;color:#ff0">DISNEY CAPTION</div>
</disney-web-player>
<script>
const name = location.pathname.split('/').pop();
document.getElementById('player').attachShadow({ mode: 'open' }).innerHTML =
  '<slot></slot><div class="hive-subtitle-renderer-cue" style="position:absolute;top:20px;color:#0ff">SHADOW CAPTION</div>';
fetch('${DISNEY}/media/film.webm').then((r) => r.blob()).then((b) => { document.getElementById('v').src = URL.createObjectURL(b); });
fetch(name === 'fall' ? '${DMC}/fall' : '${EXPLORE}/' + name);
const x = new XMLHttpRequest();
x.open('GET', '${CDN}/' + name + '/ctr-all.m3u8?r=1');
x.onload = async () => {
  if (location.search === '?lazy') return fetch('${CDN}/' + name + '/r/nl.m3u8');
  for (const r of ['en_CC', 'nl', 'en_FORCED']) await fetch('${CDN}/' + name + '/r/' + r + '.m3u8').then((res) => res.text());
  setTimeout(() => { for (const i of [0, 1]) fetch('${CDN}/' + name + '/r/nl/seg_0000' + i + '.vtt'); }, 300);
};
x.send();
</script></body></html>`;

const MASTER = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac-128k",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="r/audio_en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="English [CC]",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,CHARACTERISTICS="public.accessibility.transcribes-spoken-dialog,public.accessibility.describes-music-and-sound",URI="r/en_CC.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-main",NAME="Nederlands",LANGUAGE="nl",AUTOSELECT=YES,FORCED=NO,URI="r/nl.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub-forced",NAME="English [Forced]",LANGUAGE="en",AUTOSELECT=YES,FORCED=YES,URI="r/en_FORCED.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1280x720,AUDIO="aac-128k",SUBTITLES="sub-main"
r/video_720.m3u8
`;

/** 30 one-minute WebVTT segments, Disney+ style (assumption): one X-TIMESTAMP-MAP, times from the start, a line across a boundary in both. */
const SEGMENT = 60;
function segments(times: number[], word: string): string[] {
  return Array.from({ length: 30 }, (_, k) => {
    const cues = times
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t < (k + 1) * SEGMENT && t + 1.4 > k * SEGMENT)
      .map(({ t, i }) => `${stamp(t).replace(',', '.')} --> ${stamp(t + 1.4).replace(',', '.')} line:85%\n${word} ${i + 1}`);
    return ['WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000', ...cues].join('\n\n') + '\n';
  });
}
const RENDITIONS: Record<string, string[]> = {
  en_CC: segments(REF.map((t) => t * 0.9 + 37), 'Wrong'),
  nl: segments(REF, 'Regel'),
  en_FORCED: segments([100, 500, 900], 'Forced'),
};
const playlist = (r: string) =>
  `#EXTM3U\n#EXT-X-TARGETDURATION:${SEGMENT}\n#EXT-X-VERSION:3\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n` +
  RENDITIONS[r].map((_, k) => `#EXTINF:${SEGMENT}.000,\n${r}/seg_${String(k).padStart(5, '0')}.vtt\n`).join('') + '#EXT-X-ENDLIST\n';

const TITLES: Record<string, object> = {
  fall: { data: { DmcVideo: { video: {
    contentId: 'fall', programType: 'movie', releases: [{ releaseType: 'original', releaseYear: 2022 }],
    text: { title: { full: { program: { default: { content: 'Fall', language: 'en' } } } } },
  } } } },
  episode: { data: { playerExperience: { title: 'The Mandalorian', subtitle: 'S1:E1 Chapter 1: The Mandalorian', availId: 'a1' } } },
};

/** CDN requests by path (after /ps01/disney/fall). */
const hits = new Map<string, number>();

launch(async (ctx) => {
  await ctx.route(`${DISNEY}/**`, (route) => {
    const url = route.request().url();
    if (url.endsWith('film.webm')) return route.fulfill({ contentType: 'video/webm', body: VIDEO });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  await ctx.route(/bamgrid\.com\//, (route) => {
    const name = route.request().url().split('/').pop()!;
    return route.fulfill({ headers: CORS, json: TITLES[name] });
  });
  await ctx.route(`${CDN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/ps01\/disney\/\w+/, '');
    hits.set(path, (hits.get(path) ?? 0) + 1);
    const seg = path.match(/^\/r\/(\w+)\/seg_(\d+)\.vtt$/);
    const list = path.match(/^\/r\/(\w+)\.m3u8$/);
    const body =
      path === '/ctr-all.m3u8' ? MASTER
      : seg ? RENDITIONS[seg[1]]?.[Number(seg[2])]
      : list && RENDITIONS[list[1]] ? playlist(list[1])
      : undefined;
    if (body === undefined) return route.fulfill({ status: 404, headers: CORS, body: '' });
    return route.fulfill({ headers: CORS, contentType: path.endsWith('.vtt') ? 'text/vtt' : 'application/vnd.apple.mpegurl', body });
  });
});

const openDisney = (name = 'fall'): Promise<Page> => {
  hits.clear();
  return openPage(`${DISNEY}/play/${name}`, 'is showing Nederlands');
};
const has = (s: string) => logs.some((l) => l.includes(s));

/** CSS display of Disney's captions: in the page, and in the player's shadow root. */
const captions = (page: Page) =>
  page.evaluate(() => [
    getComputedStyle(document.querySelector('.TimedTextOverlay')!).display,
    getComputedStyle(document.querySelector('disney-web-player')!.shadowRoot!.querySelector('.hive-subtitle-renderer-cue')!).display,
  ]);

// --- Tests -----------------------------------------------------------------------------

test('renditions and title found; the segments the player fetches show Nederlands is on; it loads as one track with few requests', async () => {
  await resetStorage();
  await openDisney();
  assert.ok(has(`Found 3 subtitle tracks in ${CDN}/fall/ctr-all.m3u8: en, nl, en`), logs.join('\n'));
  assert.ok(has('subtitle renditions: en English [CC] (sdh), nl Nederlands, en English [Forced] (forced)'), logs.join('\n'));
  assert.ok(has(`Disney+ title: Fall (2022), from ${DMC}/fall`), logs.join('\n'));
  // All three playlists fetched at once: none is taken for the one shown, so English is never loaded.
  assert.ok(!has('is showing English'), logs.join('\n'));
  assert.ok(![...hits.keys()].some((p) => p.startsWith('/r/en_CC/')), 'English segments fetched');
  const note = `Disney+ Nederlands: 30 segments, ${REF.length} cues, first at ${formatTime(REF[0])} (X-TIMESTAMP-MAP MPEGTS:900000,LOCAL:00:00:00.000)`;
  await until(() => has(note), `log "${note}"`);
  assert.ok(has(`Track Nederlands (nl, subtitle, vtt): ${REF.length} cues, first ${formatTime(REF[0])}`), logs.join('\n'));
  // The playlist the player fetched is reused; each segment is fetched once by us (and twice for the two the player had).
  assert.equal(hits.get('/r/nl.m3u8'), 1);
  const nl = [...hits].filter(([p]) => p.startsWith('/r/nl/'));
  assert.equal(nl.length, 30);
  assert.deepEqual(nl.filter(([, n]) => n > 1).map(([p, n]) => `${p} ${n}`), ['/r/nl/seg_00000.vtt 2', '/r/nl/seg_00001.vtt 2']);
  assert.ok(![...hits.keys()].some((p) => p.startsWith('/r/en_FORCED/')), 'the forced rendition is not loaded');
});

test('confirm: synced to the rendition shown, our line in time; Disney’s captions hidden in the page and player, back after Turn off', async () => {
  await resetStorage();
  const page = await openDisney();
  assert.deepEqual(await captions(page), ['block', 'block']);
  const shown = await confirm(page);
  assert.match(shown, /In time · excellent Fall\.2022\.720p\.BluRay\.x264 2 downloads left today/);
  assert.equal(await osCalls(), 'search, download 1, download 4');
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent \(×1\.0417, \+6\.42 s\)/.test(l)), logs.join('\n'));
  assert.deepEqual(await captions(page), ['none', 'none']);
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  await seek(page, REF[300] + 1);
  await until(async () => (await overlayLine(page)) === 'Line 301', 'line 301 on the video');
  await click(page, 'Turn off subtitles');
  await cardShows(page, 'Is this Fall (2022)?');
  assert.deepEqual(await captions(page), ['block', 'block']);
  assert.equal(await overlayLine(page), '');
});

test('a player that fetches only the playlist it shows: that rendition is the reference', async () => {
  await resetStorage();
  hits.clear();
  const page = await openPage(`${DISNEY}/play/fall?lazy`, 'is showing Nederlands');
  assert.match(await confirm(page), /In time · excellent/);
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent/.test(l)), logs.join('\n'));
  assert.equal(hits.get('/r/nl.m3u8'), 1);
});

test('episode: the series, season and episode are named, and that episode is searched', async () => {
  await resetStorage();
  const page = await openDisney('episode');
  assert.ok(logs.some((l) => l.includes('Disney+ title: The Mandalorian, episode S01E01')), logs.join('\n'));
  assert.match(await confirm(page, 'Is this The Mandalorian S01E01?'), /In time · excellent/);
  assert.match((await osQueries())[0], /episode_number=1&.*query=the\+mandalorian&season_number=1&type=episode$/);
});
