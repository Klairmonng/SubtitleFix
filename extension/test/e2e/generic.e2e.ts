// End-to-end on mocked sites without an adapter of their own (harness in helpers.ts): the toolbar click loads
// SubFix into the frame with the video. Tests can't click the toolbar or answer the browser's permission prompt,
// so they call the background's click handler, and the mock sites live on opensubtitles.com subdomains, which
// SubFix may read without a prompt (its one host permission): that stands in for the access a real click
// (activeTab) or the user's OK gives. embed.example stands for a player origin SubFix may not read yet.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CDPSession, Frame, Page } from 'playwright';
import { REF, VIDEO, background, ctx, launch, logs, osCalls, resetStorage, squash, srt, stamp, until } from './helpers.ts';

const SITE = 'https://movies.opensubtitles.com';
const PLAYER = 'https://player.opensubtitles.com';
const EMBED = 'https://embed.example';

const vtt = (times: number[], word: string) => `WEBVTT\n\n${srt(times, word).replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2')}`;

const loadVideo = (origin: string) =>
  `fetch('${origin}/media/film.webm').then((r) => r.blob()).then((b) => { document.getElementById('v').src = URL.createObjectURL(b); });`;

/** A page with the video and a <track> of its own (shown), or none. */
const trackPage = (track: boolean, script = '') => `<!doctype html><html><head><title>Fall (2022) | Mock Movies</title></head>
<body style="margin:0;background:#000"><video id="v" muted style="display:block;width:960px;height:540px">
${track ? '<track kind="subtitles" srclang="nl" label="Nederlands" src="/subs/fall.nl.vtt" default>' : ''}</video>
<script>${loadVideo(SITE)}${script}</script></body></html>`;

/** A page whose video plays in a frame from `origin`, at the top left. */
const framePage = (origin: string) => `<!doctype html><html><head><title>Fall (2022) | Mock Movies</title></head>
<body style="margin:0;background:#000"><iframe src="${origin}/player/fall" allowfullscreen
style="display:block;border:0;width:960px;height:540px"></iframe></body></html>`;

/** An embedded player: its script reads the subtitles before SubFix is there and adds them as cues of a text track. */
const playerPage = (origin: string) => `<!doctype html><html><head><title>Player</title></head>
<body style="margin:0;background:#000"><video id="v" muted style="display:block;width:960px;height:540px"></video><script>
${loadVideo(origin)}
const secs = (s) => s.split(':').reduce((a, x) => a * 60 + Number(x), 0);
fetch('/subs/fall.nl.vtt').then((r) => r.text()).then((text) => {
  const track = document.getElementById('v').addTextTrack('subtitles', 'Nederlands', 'nl');
  track.mode = 'showing';
  for (const block of text.trim().split('\\n\\n').slice(1)) {
    const [, time, line] = block.split('\\n');
    const [start, end] = time.split(' --> ').map(secs);
    track.addCue(new VTTCue(start, end, line));
  }
});
</script></body></html>`;

/** Fetches its subtitle file only when asked (as players do on play), with fetch: after SubFix is there. */
const LATER = `window.loadSubtitles = () => fetch('/subs/fall.nl.srt');`;

/** An HLS film: the master playlist lists a Dutch WebVTT rendition in 10 segments, each with its X-TIMESTAMP-MAP. */
const SEGMENTS = 10;
const SEGMENT_SECS = 180;
const segment = (k: number) =>
  'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n' +
  REF.map((t, i) => ({ t, i }))
    .filter(({ t }) => Math.floor(t / SEGMENT_SECS) === k)
    .map(({ t, i }) => `${stamp(t).replace(',', '.')} --> ${stamp(t + 1.4).replace(',', '.')}\nRegel ${i + 1}\n`)
    .join('\n');
const HLS: Record<string, string> = {
  '/hls/master.m3u8': `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="nl",NAME="Nederlands",URI="subs/nl.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,SUBTITLES="subs"
video/720.m3u8
`,
  '/hls/subs/nl.m3u8': `#EXTM3U\n#EXT-X-TARGETDURATION:${SEGMENT_SECS}\n${Array.from({ length: SEGMENTS }, (_, k) => `#EXTINF:${SEGMENT_SECS},\nnl-${k}.vtt\n`).join('')}#EXT-X-ENDLIST\n`,
  ...Object.fromEntries(Array.from({ length: SEGMENTS }, (_, k) => [`/hls/subs/nl-${k}.vtt`, segment(k)])),
};
/** Reads its subtitles as an HLS player does, at once: before SubFix is there. */
const HLS_PLAYER = `window.hlsRead = (async () => {
  for (const u of ['/hls/master.m3u8', '/hls/subs/nl.m3u8', ...Array.from({ length: ${SEGMENTS} }, (_, k) => '/hls/subs/nl-' + k + '.vtt')]) await fetch(u);
})();`;

const PAGES: Record<string, string> = {
  '/watch/fall': trackPage(true),
  '/watch/notrack': trackPage(false),
  '/watch/later': trackPage(false, LATER),
  '/watch/more': trackPage(true, LATER),
  '/watch/hls': trackPage(false, HLS_PLAYER),
  '/embed/fall': framePage(PLAYER),
  '/blocked/fall': framePage(EMBED),
};

launch(async (ctx) => {
  for (const origin of [SITE, PLAYER, EMBED]) {
    await ctx.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('.webm')) return route.fulfill({ contentType: 'video/webm', body: VIDEO });
      if (HLS[path]) return route.fulfill({ contentType: path.endsWith('.vtt') ? 'text/vtt' : 'application/vnd.apple.mpegurl', body: HLS[path] });
      if (path.endsWith('.vtt')) return route.fulfill({ contentType: 'text/vtt', body: vtt(REF, 'Regel') });
      if (path.endsWith('.srt')) return route.fulfill({ contentType: 'text/plain', body: srt(REF, 'Regel') });
      if (path.startsWith('/player/')) return route.fulfill({ contentType: 'text/html', body: playerPage(origin) });
      return route.fulfill({ contentType: 'text/html', body: PAGES[path] ?? '<!doctype html><title>Nothing here</title>' });
    });
  }
});

// --- Our UI, also inside frames: read and click it through the DevTools protocol (closed shadow roots). -------
interface Node {
  nodeId: number;
  nodeType: number;
  nodeName: string;
  nodeValue: string;
  attributes?: string[];
  children?: Node[];
  shadowRoots?: Node[];
  contentDocument?: Node;
}
const sessions = new WeakMap<Page, CDPSession>();

async function nodes(page: Page): Promise<Node[]> {
  let s = sessions.get(page);
  if (!s) sessions.set(page, (s = await ctx.newCDPSession(page)));
  const { root } = (await s.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: Node };
  const all: Node[] = [];
  const walk = (n: Node) => {
    all.push(n);
    for (const c of [...(n.shadowRoots ?? []), ...(n.children ?? []), ...(n.contentDocument ? [n.contentDocument] : [])]) walk(c);
  };
  walk(root);
  return all;
}

const attr = (n: Node, name: string) => {
  const a = n.attributes ?? [];
  for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1];
};
const textOf = (n: Node): string => (n.nodeType === 3 ? n.nodeValue : n.nodeName === 'STYLE' ? '' : (n.children ?? []).map(textOf).join(' '));

async function card(page: Page): Promise<string> {
  const node = (await nodes(page)).find((n) => attr(n, 'class') === 'card');
  return node ? squash(textOf(node)) : '';
}

async function cardShows(page: Page, text: string | RegExp): Promise<string> {
  let last = '';
  await until(async () => {
    last = await card(page);
    return typeof text === 'string' ? last.includes(text) : text.test(last);
  }, () => `card showing ${text} (last: "${last}")`);
  return last;
}

/** Click the card's button with this text (frames sit at the top left, so their coordinates are the page's).
 * The card re-renders when tracks arrive: a button gone before it was measured is looked up again. */
async function click(page: Page, label: string) {
  let box: number[] | undefined;
  await until(async () => {
    const node = (await nodes(page)).find((n) => n.nodeName === 'BUTTON' && squash(textOf(n)) === label);
    if (!node) assert.fail(`"${label}" not found in: ${await card(page)}`);
    const got = await sessions.get(page)!.send('DOM.getBoxModel', { nodeId: node.nodeId }).catch(() => undefined);
    box = (got as { model: { content: number[] } } | undefined)?.model.content;
    return !!box;
  }, `"${label}" measured`);
  const [x1, y1, , , x3, y3] = box!;
  await page.mouse.click((x1 + x3) / 2, (y1 + y3) / 2);
}

async function overlayLine(page: Page): Promise<string> {
  const line = (await nodes(page)).find((n) => n.nodeName === 'SPAN' && attr(n, 'class') === 'line');
  return line && attr(line, 'hidden') === undefined ? squash(textOf(line)) : '';
}

// --- Pages and the toolbar -------------------------------------------------------------------

/** The frame holding the page's video. */
async function videoFrame(page: Page): Promise<Frame | undefined> {
  for (const f of page.frames()) if (await f.evaluate(() => !!document.querySelector('video')).catch(() => false)) return f;
}

async function open(path: string): Promise<{ page: Page; frame: Frame }> {
  const page = await ctx.newPage();
  logs.length = 0;
  page.on('console', (m) => m.text().startsWith('[SubFix]') && logs.push(m.text()));
  await page.goto(SITE + path);
  let frame: Frame | undefined;
  await until(async () => {
    frame = await videoFrame(page);
    return !!frame && (await frame.evaluate(() => document.querySelector('video')!.duration > 0));
  }, 'the video loaded');
  return { page, frame: frame! };
}

/** What the toolbar icon does: the background's click handler, for the tab showing `page`. */
async function clickIcon(page: Page) {
  await (await background()).evaluate((url) => {
    void chrome.tabs.query({}).then((tabs) => (globalThis as any).subfixClick(tabs.find((t) => t.url === url)));
  }, page.url());
}

const trackMode = (frame: Frame) => frame.evaluate(() => (document.querySelector('video') as HTMLVideoElement).textTracks[0].mode);
const seek = (frame: Frame, t: number) =>
  frame.evaluate(async (t) => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.currentTime = t;
    await new Promise((r) => v.addEventListener('seeked', r, { once: true }));
  }, t);
/** Our UI elements in each frame (the card and the overlay when they show). */
const hosts = (page: Page) => Promise.all(page.frames().map((f) => f.evaluate(() => document.querySelectorAll('subfix-ui').length)));

async function confirm(page: Page) {
  await clickIcon(page);
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, 'Yes');
  return cardShows(page, /In time|Shown|fits|failed|limit/);
}

// --- Tests -------------------------------------------------------------------------------

test('a page with a <track>: the click loads SubFix, which syncs to that track and hides it while ours show', async () => {
  await resetStorage();
  const { page, frame } = await open('/watch/fall');
  assert.equal(logs.length, 0, 'SubFix is not on the page before the click');
  assert.match(await confirm(page), /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  assert.equal(await osCalls(), 'search, download 1, download 4');
  assert.ok(logs.some((l) => l.includes('Page text tracks (1 video): Nederlands (nl, subtitle, showing)')), logs.join('\n'));
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent \(×1\.0417, \+6\.42 s\)/.test(l)), logs.join('\n'));
  assert.equal(await trackMode(frame), 'hidden');
  await seek(frame, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  await click(page, 'Turn off subtitles');
  await cardShows(page, 'Is this Fall (2022)?');
  assert.equal(await trackMode(frame), 'showing');
});

test('a player in a frame from another origin: the card opens in that frame and syncs to the cues its script added', async () => {
  await resetStorage();
  const { page, frame } = await open('/embed/fall');
  assert.equal(frame.url(), `${PLAYER}/player/fall`);
  assert.match(await confirm(page), /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  assert.deepEqual(await hosts(page), [0, 2], 'card and lines in the player frame, nothing on the page around it');
  assert.ok(logs.some((l) => l.includes('Nederlands (nl, subtitle, showing, cues from script)')), logs.join('\n'));
  assert.equal(await trackMode(frame), 'hidden');
  await seek(frame, REF[200] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 201', 'line 201 on the video');
});

test('a second click closes the card and a third opens it again: SubFix is loaded once', async () => {
  await resetStorage();
  const { page, frame } = await open('/watch/fall');
  await clickIcon(page);
  await cardShows(page, 'Is this Fall (2022)?');
  await clickIcon(page);
  await until(async () => (await card(page)) === '', 'card closed');
  await clickIcon(page);
  await cardShows(page, 'Is this Fall (2022)?');
  assert.deepEqual(await hosts(page), [1]);
  assert.equal(logs.filter((l) => l.includes('Page text tracks')).length, 1, logs.join('\n'));
  assert.equal(await frame.evaluate(() => Symbol.for('subfix.hook') in window), true);
});

test('no track: the file is shown unsynced, and the card names the site', async () => {
  await resetStorage();
  const { page } = await open('/watch/notrack');
  assert.match(await confirm(page), /Shown as is · not synced Fall\.2022\.1080p\.WEB-DL movies\.opensubtitles\.com has no subtitle track here to sync to\./);
  assert.ok(logs.some((l) => l.includes('No subtitle text tracks on this page yet (1 video)')), logs.join('\n'));
});

test('a subtitle file the page fetches after the click is the track files sync to', async () => {
  await resetStorage();
  const { page } = await open('/watch/later');
  await clickIcon(page);
  await cardShows(page, 'Is this Fall (2022)?');
  await page.evaluate(() => (window as any).loadSubtitles());
  await until(() => logs.some((l) => l.includes('Subtitle file /subs/fall.nl.srt (srt, nl)')), 'the file seen');
  await click(page, 'Yes');
  assert.match(await cardShows(page, /In time|Shown/), /In time · excellent/);
  assert.ok(logs.some((l) => l.includes('is showing fall.nl.srt; files sync to it.')), logs.join('\n'));
});

test('a track found while ours show is the same film: our lines stay, no new search', async () => {
  await resetStorage();
  const { page, frame } = await open('/watch/more');
  assert.match(await confirm(page), /In time · excellent/);
  await page.evaluate(() => (window as any).loadSubtitles());
  await until(() => logs.some((l) => l.includes('Found 2 subtitle tracks')), 'the second track');
  await seek(frame, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  assert.match(await card(page), /In time · excellent/);
  assert.equal(await osCalls(), 'search, download 1, download 4');
});

test('an HLS player that read its subtitles before the click: its playlists are read again, files sync to its rendition', async () => {
  await resetStorage();
  const { page } = await open('/watch/hls');
  await page.evaluate(() => (window as any).hlsRead);
  assert.match(await confirm(page), /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  assert.ok(logs.some((l) => /HLS subtitles in \S+\/hls\/master\.m3u8: Nederlands/.test(l)), logs.join('\n'));
  assert.ok(logs.some((l) => l.includes('is showing Nederlands; files sync to it.')), logs.join('\n'));
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent \(×1\.0417, \+6\.42 s\)/.test(l)), logs.join('\n'));
});

test('a player frame SubFix may not read: the click says so, the next click asks for that origin only, during the click', async () => {
  await resetStorage();
  const page = await ctx.newPage();
  await page.goto(`${SITE}/blocked/fall`);
  await page.frames()[1].waitForFunction(() => (document.querySelector('video') as HTMLVideoElement | null)?.duration! > 0);
  await clickIcon(page);
  await cardShows(page, 'Allow SubFix on embed.example?');
  assert.match(await card(page), /This video plays from embed\.example\. Click the SubFix icon again/);

  // The browser's prompt can't be answered here: the request is recorded and refused.
  const sw = await background();
  try {
    const asked = await sw.evaluate(async (url) => {
      const g = globalThis as any;
      g.realRequest = chrome.permissions.request;
      g.asked = [];
      chrome.permissions.request = ((p: chrome.permissions.Permissions) => (g.asked.push(p.origins), Promise.resolve(false))) as any;
      const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
      g.subfixClick(tab);
      return g.asked; // read before anything is awaited after the click
    }, page.url());
    assert.deepEqual(asked, [['https://embed.example/*']]);
    // Refused: the card opens on the page itself, and that origin is not asked for again on this page.
    await cardShows(page, 'Is this Fall (2022)?');
    assert.deepEqual(await hosts(page), [1, 0]);
    await clickIcon(page);
    await until(async () => (await card(page)) === '', 'card closed');
    assert.deepEqual(await sw.evaluate(() => (globalThis as any).asked), [['https://embed.example/*']]);
  } finally {
    await sw.evaluate(() => {
      chrome.permissions.request = (globalThis as any).realRequest;
    });
  }
});
