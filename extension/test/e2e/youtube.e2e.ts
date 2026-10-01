// End-to-end on a mocked YouTube watch page (harness in helpers.ts). Run with `npm run build && node --test test/e2e/youtube.e2e.ts`.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Page } from 'playwright';
import { REF, VIDEO, card, cardShows, click, confirm, launch, logs, openPage, osCalls, overlayLine, resetStorage, seek, starts, until } from './helpers.ts';

const YT = 'https://www.youtube.com';

interface MockTrack {
  lang: string;
  name: string;
  asr?: boolean;
}

/** Fall has a manual Dutch and an auto-generated English track, both timed like REF (the mock's film track). */
const VIDEOS: Record<string, { title: string; tracks: MockTrack[]; times: number[] }> = {
  fall: { title: 'Fall (2022)', tracks: [{ lang: 'en', name: 'English (auto-generated)', asr: true }, { lang: 'nl', name: 'Nederlands' }], times: REF },
  other: { title: 'Another Film (2019)', tracks: [{ lang: 'de', name: 'Deutsch' }], times: starts(20, 1700) },
  nocaptions: { title: 'Fall (2022)', tracks: [], times: [] },
};

const baseUrl = (id: string, t: MockTrack) =>
  `${YT}/api/timedtext?v=${id}&caps=asr&xoaf=5&hl=en&ip=0.0.0.0&ipbits=0&expire=9999999999` +
  `&sparams=ip,ipbits,expire,v,caps,xoaf&signature=SIG&key=yt8${t.asr ? '&kind=asr' : ''}&lang=${t.lang}`;

function playerResponse(id: string) {
  const { title, tracks } = VIDEOS[id];
  const captionTracks = tracks.map((t) => ({
    baseUrl: baseUrl(id, t), name: { simpleText: t.name }, vssId: `${t.asr ? 'a' : ''}.${t.lang}`, languageCode: t.lang,
    ...(t.asr ? { kind: 'asr' } : {}), isTranslatable: true,
  }));
  return {
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId: id, title, lengthSeconds: '1800', author: 'Films' },
    ...(tracks.length ? { captions: { playerCaptionsTracklistRenderer: { captionTracks } } } : {}),
  };
}

/** YouTube's json3: a window definition, then a line and a newline-only event per cue. */
const json3 = (times: number[], word: string) =>
  JSON.stringify({
    wireMagic: 'pb3',
    events: [
      { tStartMs: 0, dDurationMs: 1_800_000, id: 1, wpWinPosId: 1, wsWinStyleId: 1 },
      ...times.flatMap((s, i) => [
        { tStartMs: Math.round(s * 1000), dDurationMs: 1400, wWinId: 1, segs: [{ utf8: word }, { utf8: ` ${i + 1}`, tOffsetMs: 300 }] },
        { tStartMs: Math.round(s * 1000) + 1400, dDurationMs: 10, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
      ]),
    ],
  });

// The watch page: the first player response inline, the player turning captions on (`cc`, a vssId, or "off"),
// and window.navigate / window.preview to act like in-app navigation and a thumbnail preview.
const page = (id: string) => `<!doctype html><html><head><title>${VIDEOS[id].title} - YouTube</title>
<script>
window.hookMessages = [];
addEventListener('message', (e) => e.data?.source === 'subfix-hook' && hookMessages.push(e.data));
</script></head>
<body style="margin:0;background:#000"><div id="movie_player" style="position:relative;width:960px;height:540px">
<video id="v" muted style="width:960px;height:540px"></video>
<div class="ytp-caption-window-container" style="position:absolute;bottom:20px;width:100%;color:#ff0">YT CAPTION</div></div>
<script>
var ytInitialPlayerResponse = ${JSON.stringify(playerResponse(id))};
const tracksOf = (r) => r.captions?.playerCaptionsTracklistRenderer.captionTracks ?? [];
const player = (id) => fetch('/youtubei/v1/player?prettyPrint=false', { method: 'POST', body: JSON.stringify({ videoId: id }) }).then((r) => r.json());
/** Captions on: the player fetches the track with its proof-of-origin token. */
window.captionsOn = (r, vss) => {
  const t = tracksOf(r).find((t) => t.vssId === vss);
  if (t) fetch(t.baseUrl + '&fmt=json3&xorb=2&xobt=3&xovt=3&c=WEB&pot=TOKEN');
};
/** In-app navigation: the player response, later the URL and YouTube's event; or (urlFirst) the URL first, no event. */
window.navigate = async (id, vss, urlFirst) => {
  if (urlFirst) history.pushState({}, '', '/watch?v=' + id);
  const r = await player(id);
  if (!urlFirst) {
    await new Promise((done) => setTimeout(done, 300));
    history.pushState({}, '', '/watch?v=' + id);
    document.dispatchEvent(new CustomEvent('yt-navigate-finish', { detail: { pageType: 'watch' } }));
  }
  document.title = r.videoDetails.title + ' - YouTube';
  captionsOn(r, vss);
};
/** A thumbnail preview or an ad: another video's player response and captions; the URL stays. */
window.preview = async (id) => {
  const r = await player(id);
  captionsOn(r, tracksOf(r)[0]?.vssId);
};
fetch('/media/film.webm').then((r) => r.blob()).then((b) => { document.getElementById('v').src = URL.createObjectURL(b); });
setTimeout(() => captionsOn(ytInitialPlayerResponse, new URLSearchParams(location.search).get('cc') ?? '.nl'), 200);
</script></body></html>`;

/** Query strings of the timedtext requests, by the page and by SubFix. */
const timedtext: URLSearchParams[] = [];

launch(async (ctx) => {
  await ctx.route(`${YT}/**`, (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/youtubei/v1/player') return route.fulfill({ json: playerResponse(req.postDataJSON().videoId) });
    if (url.pathname === '/api/timedtext') {
      const q = url.searchParams;
      timedtext.push(q);
      // Without the player's token YouTube answers 200 with nothing.
      const body = q.has('pot') ? json3(VIDEOS[q.get('v')!].times, q.get('kind') === 'asr' ? 'auto' : 'Regel') : '';
      return route.fulfill({ contentType: 'application/json', body });
    }
    if (url.pathname.endsWith('film.webm')) return route.fulfill({ contentType: 'video/webm', body: VIDEO });
    return route.fulfill({ contentType: 'text/html', body: page(url.searchParams.get('v') ?? 'fall') });
  });
});

beforeEach(() => {
  timedtext.length = 0;
});

const openYouTube = (id = 'fall', cc?: string): Promise<Page> =>
  openPage(`${YT}/watch?v=${id}${cc ? `&cc=${cc}` : ''}`, VIDEOS[id].tracks.length ? 'subtitle tracks in' : 'no caption tracks');

const count = (text: string) => logs.filter((l) => l.includes(text)).length;
/** Wait for the n-th "<site> is showing <track>" line: the player fetched that track. */
const showing = (name: string, n = 1) => until(() => count(`YouTube is showing ${name};`) >= n, `YouTube showing ${name} (${n})`);

async function captionsHidden(page: Page) {
  return page.evaluate(() => getComputedStyle(document.querySelector('.ytp-caption-window-container')!).display === 'none');
}

// --- Tests -----------------------------------------------------------------------------

test('tracks and title from the page; the captions YouTube shows are read as the timing reference', async () => {
  await resetStorage();
  await openYouTube();
  assert.ok(count('[SubFix] YouTube video fall "Fall (2022)", 1800 s; tracks: nl subtitle "Nederlands", en auto-generated "English (auto-generated)"'), logs.join('\n'));
  assert.ok(count('Found 2 subtitle tracks in https://www.youtube.com/watch: nl, en'), logs.join('\n'));
  await showing('Nederlands');
  await until(() => count(`Track Nederlands (nl, subtitle, json3): ${REF.length} cues`) > 0, 'Dutch track read');
  assert.ok(timedtext.every((q) => q.has('pot')), 'SubFix used the text the player fetched');
});

test('confirm: synced excellent to YouTube’s captions, our line in time, YouTube’s captions hidden until Turn off subtitles', async () => {
  await resetStorage();
  const page = await openYouTube();
  await showing('Nederlands');
  assert.match(await confirm(page), /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  assert.equal(await osCalls(), 'search, download 1, download 4');
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent \(×1\.0417, \+6\.42 s\)/.test(l)), logs.join('\n'));
  assert.equal(await captionsHidden(page), true);
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  await click(page, 'Turn off subtitles');
  await cardShows(page, 'Is this Fall (2022)?');
  assert.equal(await captionsHidden(page), false);
  assert.equal(await overlayLine(page), '');
});

test('auto-generated captions YouTube shows are the reference', async () => {
  await resetStorage();
  const page = await openYouTube('fall', 'a.en');
  await showing('English (auto-generated)');
  assert.match(await confirm(page), /In time · excellent/);
  assert.ok(logs.some((l) => /synced to English \(auto-generated\) in \d+ ms: excellent/.test(l)), logs.join('\n'));
});

test('captions off: the file is shown unsynced and the error says to turn them on; turned on, YouTube’s track is read', async () => {
  await resetStorage();
  const page = await openYouTube('fall', 'off');
  assert.match(await confirm(page), /Shown as is · not synced Fall\.2022\.1080p\.WEB-DL Could not read YouTube’s Nederlands track: Turn on YouTube’s captions once so SubFix can read them/);
  const errors = await page.evaluate(() => (window as any).hookMessages.filter((m: any) => m.type === 'loaded').map((m: any) => m.error));
  assert.deepEqual(errors, ['Error: Turn on YouTube’s captions once so SubFix can read them']);
  // SubFix asked for the Dutch track itself, as json3, without the player's token.
  assert.deepEqual(timedtext.map((q) => [q.get('v'), q.get('lang'), q.get('fmt'), q.get('signature'), q.has('pot')]), [['fall', 'nl', 'json3', 'SIG', false]]);
  await page.evaluate(() => (window as any).captionsOn((window as any).ytInitialPlayerResponse, '.nl'));
  await showing('Nederlands');
  await until(() => count(`Track Nederlands (nl, subtitle, json3): ${REF.length} cues`) > 0, 'Dutch track read');
});

test('a video without captions: its title is asked, the file shown unsynced', async () => {
  await resetStorage();
  const page = await openYouTube('nocaptions');
  assert.match(await confirm(page), /Shown as is · not synced Fall\.2022\.1080p\.WEB-DL YouTube has no subtitle track here to sync to\./);
});

test('in-app navigation: the next video’s tracks and title replace the last, ours are cleared; back again, in time', async () => {
  await resetStorage();
  const page = await openYouTube();
  await showing('Nederlands');
  await confirm(page);
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');

  // The player response arrives before the URL changes: reported on yt-navigate-finish (the page URL as endpoint).
  await page.evaluate(() => (window as any).navigate('other', '.de'));
  await cardShows(page, 'Is this Another Film (2019)?');
  assert.ok(count('Found 1 subtitle tracks in https://www.youtube.com/watch: de') && count('YouTube video other "Another Film (2019)"'), logs.join('\n'));
  assert.equal(await overlayLine(page), '');
  assert.equal(await captionsHidden(page), false);
  await showing('Deutsch');

  // Back, with the URL changed first and no event: reported as the response is read.
  await page.evaluate(() => (window as any).navigate('fall', '.nl', true));
  await cardShows(page, 'Is this Fall (2022)?');
  assert.ok(count('Found 2 subtitle tracks in /youtubei/v1/player: nl, en'), logs.join('\n'));
  await showing('Nederlands', 2);
  await click(page, 'Yes');
  assert.match(await cardShows(page, 'In time'), /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  await seek(page, REF[200] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 201', 'line 201 on the video');

  // On to a video without captions: its empty track list clears ours too.
  await page.evaluate(() => (window as any).navigate('nocaptions', ''));
  await until(async () => (await overlayLine(page)) === '', 'our lines cleared');
  assert.equal(await captionsHidden(page), false);
});

test('player responses of other videos (previews, ads) leave the page’s video alone', async () => {
  await resetStorage();
  const page = await openYouTube();
  await showing('Nederlands');
  await confirm(page);
  await page.evaluate(() => (window as any).preview('other'));
  await until(() => timedtext.some((q) => q.get('v') === 'other'), 'preview captions fetched');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(count('subtitle tracks in'), 1, logs.join('\n'));
  assert.equal(count('YouTube video other'), 0, logs.join('\n'));
  assert.match(await card(page), /In time · excellent/);
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
});
