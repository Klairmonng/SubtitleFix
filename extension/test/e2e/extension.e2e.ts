// End-to-end: the built extension (dist/) in headless Chromium on a mocked Prime page,
// with OpenSubtitles mocked inside the real background. Run with `npm run test:e2e`.
// Once per machine: `npx playwright install chromium`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type BrowserContext, type CDPSession, type Page, type Worker, chromium } from 'playwright';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const DIST = here('../../dist');
/** A black 30-minute video, 16×16 px. */
const VIDEO = readFileSync(here('film.webm'));
const PRIME = 'https://www.primevideo.com';

// --- Subtitles: Prime's Dutch track, a file that fits it (25 fps release, +6.42 s) and one of another film.
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function starts(from: number, to: number): number[] {
  const out: number[] = [];
  for (let t = from + 1.5 + random() * 6; t < to; t += 1.5 + random() * 6) out.push(t);
  return out;
}
const stamp = (s: number) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace('.', ',');
const srt = (times: number[], word: string) => times.map((s, i) => `${i + 1}\n${stamp(s)} --> ${stamp(s + 1.4)}\n${word} ${i + 1}\n`).join('\n');

const REF = starts(10, 1750);
const RATIO = 25 / 24;
const OFFSET = 6.42;
const RIGHT = REF.map((t) => (t - OFFSET) / RATIO);
const WRONG = starts(5, 1700);
const FILES: Record<number, string> = { 1: srt(WRONG, 'Wrong'), 2: srt(WRONG, 'Again'), 3: srt(RIGHT, 'Year'), 4: srt(RIGHT, 'Line') };
/** OpenSubtitles results, in the order the background ranks them (by downloads here). */
const RESULTS = [
  { id: 1, release: 'Fall.2022.1080p.WEB-DL', downloads: 900 },
  { id: 2, release: 'Fall 2022 1080p WEB DL', downloads: 800 },
  { id: 3, release: 'Fall.2014.DVDRip', downloads: 700 },
  { id: 4, release: 'Fall.2022.720p.BluRay.x264', downloads: 600 },
];

// --- Mock Prime pages: /detail/fall (a film with a Dutch track), /detail/notracks, /detail/episode.
const PAGE = `<!doctype html><html><head><title>Prime Video: Fall</title></head>
<body style="margin:0;background:#000"><div id="player" style="position:relative;width:960px;height:540px">
<video id="v" muted style="width:960px;height:540px"></video>
<div class="atvwebplayersdk-captions-overlay" style="position:absolute;bottom:20px;width:100%;color:#ff0">PRIME CAPTION</div>
<div id="controls" style="position:absolute;left:0;bottom:0;width:100%;height:81px;background:#222;opacity:0"><button>Play</button></div></div>
<script>
fetch('${PRIME}/media/film.webm').then((r) => r.blob()).then((b) => { document.getElementById('v').src = URL.createObjectURL(b); });
const x = new XMLHttpRequest();
x.open('GET', '${PRIME}/playback/GetVodPlaybackResources?page=' + location.pathname.split('/').pop());
x.onload = () => setTimeout(() => fetch('${PRIME}/tt/nl-nl.srt'), 200);
x.send();
</script></body></html>`;
const TRACKS = { timedTextUrls: { result: { subtitleUrls: [
  { url: `${PRIME}/tt/nl-nl.srt`, languageCode: 'nl-nl', displayName: 'Nederlands', type: 'subtitle', format: 'SRT' },
] } } };
const RESOURCES: Record<string, object> = {
  fall: { catalogMetadata: { catalog: { title: 'Fall', type: 'MOVIE', releaseYear: 2022 } }, ...TRACKS },
  notracks: { catalogMetadata: { catalog: { title: 'Fall', type: 'MOVIE', releaseYear: 2022 } } },
  /** The track list of a trailer, left over while the film plays. */
  trailer: {
    catalogMetadata: { catalog: { title: 'Fall', type: 'MOVIE', releaseYear: 2022 } },
    timedTextUrls: { result: { subtitleUrls: [{ url: `${PRIME}/tt/trailer.srt`, languageCode: 'nl-nl', displayName: 'Trailer NL', type: 'subtitle' }] } },
  },
  episode: {
    catalogMetadata: { catalog: { title: 'Pilot', type: 'EPISODE' }, family: { tvAncestors: [{ catalog: { title: 'The Boys', type: 'SHOW' } }] } },
    ...TRACKS,
  },
};

let ctx: BrowserContext;
let extensionId: string;
const sessions = new WeakMap<Page, CDPSession>();
let logs: string[] = [];

before(async () => {
  ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1000, height: 600 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  await ctx.route(`${PRIME}/**`, (route) => {
    const url = route.request().url();
    if (url.includes('PlaybackResources')) return route.fulfill({ json: RESOURCES[new URL(url).searchParams.get('page') ?? ''] });
    if (url.endsWith('nl-nl.srt')) return route.fulfill({ contentType: 'text/plain', body: srt(REF, 'Regel') });
    if (url.endsWith('trailer.srt')) return route.fulfill({ contentType: 'text/plain', body: srt(starts(5, 110), 'Trailer') });
    if (url.endsWith('film.webm')) return route.fulfill({ contentType: 'video/webm', body: VIDEO });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  extensionId = (await background()).url().split('/')[2];
});

after(() => ctx?.close());

afterEach(async () => {
  for (const p of ctx.pages().slice(1)) await p.close();
});

/** The background service worker, with OpenSubtitles mocked (network is not used). */
async function background(): Promise<Worker> {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  await sw.evaluate(
    ({ files, results }) => {
      const g = globalThis as any;
      if (g.os) return;
      g.os = { calls: [], quota: false, searchDelay: 0 };
      const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      g.fetch = async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/subtitles?')) {
          g.os.calls.push('search');
          await new Promise((r) => setTimeout(r, g.os.searchDelay));
          const asked = new URL(url).searchParams.get('languages')!.split(',');
          const language = asked.includes('en') ? 'en' : asked[0];
          const data = results.map((r) => ({
            attributes: {
              language, release: r.release, download_count: r.downloads,
              feature_details: { title: 'Fall', year: 2022 }, files: [{ file_id: r.id }],
            },
          }));
          return json(200, { total_pages: 1, data });
        }
        if (url.endsWith('/download')) {
          const id = JSON.parse(String(init?.body)).file_id;
          g.os.calls.push(`download ${id}`);
          if (g.os.quota) return json(406, { message: 'You have downloaded your allowed 5 subtitles for 24h', remaining: -1 });
          return json(200, { link: `https://www.opensubtitles.com/download/x/subfile/${id}.srt`, remaining: 2 });
        }
        const file = url.match(/subfile\/(\d+)\.srt$/);
        return file ? new Response(files[Number(file[1])]) : json(404, {});
      };
    },
    { files: FILES, results: RESULTS },
  );
  return sw;
}

async function resetStorage(settings: object | null = { languages: ['en'], apiKey: 'test-key', username: '', token: '' }) {
  const sw = await background();
  await sw.evaluate(async (settings) => {
    (globalThis as any).os.calls = [];
    (globalThis as any).os.quota = false;
    (globalThis as any).os.searchDelay = 0;
    await chrome.storage.local.clear();
    if (settings) await chrome.storage.local.set({ settings });
  }, settings);
}

const osCalls = async () => (await background()).evaluate(() => (globalThis as any).os.calls.join(', ') as string);
const setMock = async (change: object) => (await background()).evaluate((c) => Object.assign((globalThis as any).os, c), change);

async function openPrime(name = 'fall'): Promise<Page> {
  const page = await ctx.newPage();
  logs = [];
  page.on('console', (m) => m.text().startsWith('[SubFix]') && logs.push(m.text()));
  await page.goto(`${PRIME}/detail/${name}`);
  await page.waitForFunction(() => (document.getElementById('v') as HTMLVideoElement).duration > 0);
  const ready = name === 'notracks' ? 'without subtitle tracks' : 'subtitle tracks in';
  await until(() => logs.some((l) => l.includes(ready)), 'playback resources read');
  return page;
}

/** What the toolbar icon does. */
async function toggle() {
  await (await background()).evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) chrome.tabs.sendMessage(tab.id!, 'toggle-panel').catch(() => {});
  });
}

async function until(check: () => boolean | Promise<boolean>, what: string | (() => string), ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${typeof what === 'string' ? what : what()}\n${logs.join('\n')}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// --- Our UI lives in closed shadow roots: read and click it through the DevTools protocol, with real (trusted) input.
interface DomNode {
  nodeId: number;
  nodeType: number;
  nodeName: string;
  nodeValue: string;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
}

async function dom(page: Page): Promise<DomNode[]> {
  let s = sessions.get(page);
  if (!s) sessions.set(page, (s = await ctx.newCDPSession(page)));
  const { root } = (await s.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: DomNode };
  const all: DomNode[] = [];
  const walk = (n: DomNode) => {
    all.push(n);
    for (const c of [...(n.shadowRoots ?? []), ...(n.children ?? [])]) walk(c);
  };
  walk(root);
  return all;
}

const attr = (n: DomNode, name: string) => {
  const a = n.attributes ?? [];
  for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1];
};

function textOf(n: DomNode): string {
  if (n.nodeType === 3) return n.nodeValue;
  if (n.nodeName === 'STYLE') return '';
  return (n.children ?? []).map(textOf).join(' ');
}

const squash = (s: string) => s.replace(/\s+/g, ' ').replace(/ ([?.,])/g, '$1').trim();

/** The card's text, or '' when it is closed. */
async function card(page: Page): Promise<string> {
  const node = (await dom(page)).find((n) => attr(n, 'class') === 'card');
  return node ? squash(textOf(node)) : '';
}

async function cardShows(page: Page, text: string | RegExp) {
  let last = '';
  await until(async () => {
    last = await card(page);
    return typeof text === 'string' ? last.includes(text) : text.test(last);
  }, () => `card showing ${text} (last: "${last}")`);
  return last;
}

/** The overlay's current line ('' when none shows). */
async function overlayLine(page: Page): Promise<string> {
  const line = (await dom(page)).find((n) => n.nodeName === 'SPAN' && attr(n, 'class') === 'line');
  return line && attr(line, 'hidden') === undefined ? squash(textOf(line)) : '';
}

async function center(page: Page, match: (n: DomNode) => boolean, what: string) {
  const node = (await dom(page)).find(match);
  if (!node) assert.fail(`${what} not found in: ${await card(page)}`);
  const { model } = (await sessions.get(page)!.send('DOM.getBoxModel', { nodeId: node.nodeId })) as { model: { content: number[] } };
  const [x1, y1, , , x3, y3] = model.content;
  return { x: (x1 + x3) / 2, y: (y1 + y3) / 2 };
}

/** Click the card's button or link with this text, with the mouse. */
async function click(page: Page, label: string) {
  const { x, y } = await center(page, (n) => ['BUTTON', 'LABEL'].includes(n.nodeName) && squash(textOf(n)) === label, `"${label}"`);
  await page.mouse.click(x, y);
}

async function type(page: Page, field: string, value: string) {
  const { x, y } = await center(page, (n) => n.nodeName === 'INPUT' && attr(n, 'name') === field, `input ${field}`);
  await page.mouse.click(x, y);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(value);
}

async function captionsHidden(page: Page) {
  return page.evaluate(() => getComputedStyle(document.querySelector('.atvwebplayersdk-captions-overlay')!).display === 'none');
}

async function seek(page: Page, t: number) {
  await page.evaluate((t) => ((document.getElementById('v') as HTMLVideoElement).currentTime = t), t);
  await page.waitForFunction(() => !(document.getElementById('v') as HTMLVideoElement).seeking);
}

/** Open the card, confirm the title and wait for subtitles. */
async function confirm(page: Page) {
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, 'Yes');
  return cardShows(page, /In time|Shown|fits|failed|limit/);
}

// --- Tests -----------------------------------------------------------------------------

test('no API key: the card asks for one; Open settings opens the options page', async () => {
  await resetStorage(null);
  const page = await openPrime();
  await toggle();
  assert.match(await cardShows(page, 'API key'), /Add your OpenSubtitles API key .* Open settings/);
  const options = ctx.waitForEvent('page');
  await click(page, 'Open settings');
  assert.equal((await options).url(), `chrome-extension://${extensionId}/options.html`);
});

test('confirm: wrong files skipped, the right one synced excellent and shown in time, also in fullscreen', async () => {
  await resetStorage();
  const page = await openPrime();
  await page.evaluate(() => {
    (window as any).clicks = 0;
    document.addEventListener('click', () => (window as any).clicks++);
  });
  const shown = await confirm(page);
  assert.match(shown, /In time · excellent Fall\.2022\.720p\.BluRay\.x264 2 downloads left today Other language… Turn off subtitles/);
  // 1 doesn't fit, 2 is the same release, 3 is from 2014: only two downloads.
  assert.equal(await osCalls(), 'search, download 1, download 4');
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent \(×1\.0417, \+6\.42 s\)/.test(l)), logs.join('\n'));
  assert.equal(await captionsHidden(page), true);
  assert.equal(await page.evaluate(() => (window as any).clicks), 0, 'clicks on the card reach the page');
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  await page.evaluate(() => document.getElementById('player')!.requestFullscreen());
  await page.waitForFunction(() => document.fullscreenElement?.querySelectorAll('subfix-ui').length === 2);
  await seek(page, REF[200] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 201', 'line 201 in fullscreen');
});

test('second language: the card offers it; switching searches only it and offers the first back; Settings changes show at once', async () => {
  await resetStorage({ languages: ['en', 'bg'], apiKey: 'test-key', username: '', token: '' });
  const page = await openPrime();
  assert.match(await confirm(page), /In time · excellent .* Show in Bulgarian/);
  await click(page, 'Show in Bulgarian');
  assert.match(await cardShows(page, 'Show in English'), /In time · excellent/);
  assert.ok(logs.some((l) => l.includes('searching bg,')), logs.join('\n'));
  assert.ok(logs.some((l) => /Showing .* \(bg\)/.test(l)), logs.join('\n'));
  await (await background()).evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object), languages: ['bg', 'de'] } });
  });
  assert.match(await cardShows(page, 'Show in German'), /In time · excellent .* Show in German Other language… Turn off subtitles/);
});

test('turn off: lines gone, Prime captions back, the question again; the stored pick is reused without a new download', async () => {
  await resetStorage();
  const page = await openPrime();
  await confirm(page);
  await click(page, 'Turn off subtitles');
  await cardShows(page, 'Is this Fall (2022)?');
  assert.equal(await captionsHidden(page), false);
  await seek(page, REF[150] + 0.5);
  assert.equal(await overlayLine(page), '');
  const before = await osCalls();
  await click(page, 'Yes');
  assert.match(await cardShows(page, 'In time'), /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  assert.equal(await osCalls(), before, 'no new search or download');
  assert.ok(logs.some((l) => l.includes('Trying the file shown last time')));
});

test('No: the title and year typed in the form are searched with Enter', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, 'No');
  await cardShows(page, 'Which film is this?');
  await type(page, 'title', 'fall');
  await type(page, 'year', '2022');
  await page.keyboard.press('Enter');
  assert.match(await cardShows(page, 'In time'), /In time · excellent/);
  assert.ok(logs.some((l) => l.startsWith('[SubFix] fall (2022): searching en')), logs.join('\n'));
});

test('× closes the card; pressed during a search, it shows nothing from that search', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, '×');
  await until(async () => (await card(page)) === '', 'card closed');
  await setMock({ searchDelay: 1500 });
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, 'Yes');
  await cardShows(page, 'Searching…');
  await click(page, '×');
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await card(page), '');
  assert.equal(await captionsHidden(page), false);
  assert.ok(!logs.some((l) => l.includes('Showing')), logs.join('\n'));
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
});

test('quota: the limit message, with OpenSubtitles’ words and the login hint', async () => {
  await resetStorage();
  await setMock({ quota: true });
  const page = await openPrime();
  const shown = await confirm(page);
  assert.match(shown, /Daily download limit reached You have downloaded your allowed 5 subtitles for 24h .*log in .* for 20\. Open settings/);
  assert.equal(await osCalls(), 'search, download 1');
});

test('no Prime track: the top file is shown unsynced, and the card says so', async () => {
  await resetStorage();
  const page = await openPrime('notracks');
  const shown = await confirm(page);
  assert.match(shown, /Shown as is · not synced Fall\.2022\.1080p\.WEB-DL Prime has no subtitle track here to sync to\./);
  assert.equal(await osCalls(), 'search, download 1');
});

test('a trailer’s track is not used to sync the film', async () => {
  await resetStorage();
  const page = await openPrime('trailer');
  const shown = await confirm(page);
  assert.match(shown, /Shown as is · not synced Fall\.2022\.1080p\.WEB-DL/);
  assert.ok(logs.some((l) => /Track Trailer NL is not this video's \(last line at 0:01:\d\d/.test(l)), logs.join('\n'));
});

test('Load file…: a local file is synced to Prime’s track', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  const chooser = page.waitForEvent('filechooser');
  await click(page, 'Load file…');
  await (await chooser).setFiles({ name: 'Fall.en.srt', mimeType: 'text/plain', buffer: Buffer.from(FILES[4]) });
  assert.match(await cardShows(page, 'In time'), /In time · excellent Fall\.en\.srt Show in English Other language… Turn off subtitles/);
  assert.equal(await osCalls(), '');
  await seek(page, REF[100] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 101', 'line 101 on the video');
});

test('episode: no search, the card says episodes are not supported yet', async () => {
  await resetStorage();
  const page = await openPrime('episode');
  await toggle();
  assert.match(await cardShows(page, 'aren’t supported'), /Series episodes aren’t supported yet The Boys is a series/);
  assert.equal(await osCalls(), '');
});

test('page scripts cannot reach or press the card', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  const roots = await page.evaluate(() => [...document.querySelectorAll('subfix-ui')].map((h) => h.shadowRoot));
  assert.deepEqual(roots, [null]);
  await page.evaluate(() => {
    for (const h of document.querySelectorAll('subfix-ui')) {
      h.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    }
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.match(await card(page), /Is this Fall \(2022\)\?/);
  assert.equal(await osCalls(), '');
});

/** The bottom edge of our lines, in px from the top of the page (the video is at the top). */
async function lineBottom(page: Page): Promise<number> {
  const node = (await dom(page)).find((n) => attr(n, 'class') === 'box');
  const { model } = (await sessions.get(page)!.send('DOM.getBoxModel', { nodeId: node!.nodeId })) as { model: { content: number[] } };
  return model.content[5];
}

async function toastText(page: Page): Promise<string> {
  const node = (await dom(page)).find((n) => attr(n, 'class') === 'toast');
  return node && attr(node, 'hidden') === undefined ? squash(textOf(node)) : '';
}

test('look and keys: lines sit above the control bar only while it shows; settings restyle them live; ] nudges later; Alt+↑ moves up', async () => {
  await resetStorage();
  const page = await openPrime();
  await page.evaluate(() => {
    (window as any).keys = 0;
    document.addEventListener('keydown', (e) => /^(Shift|Alt)$/.test(e.key) || (window as any).keys++, true);
  });
  await confirm(page);
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  const bar = (opacity: number) => page.evaluate((o) => (document.getElementById('controls')!.style.opacity = String(o)), opacity);
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.92) < 2, 'lines at 8% with the bar hidden');
  // The bar shows: 81 px = 15% of the video, so the lines sit at 16%.
  await bar(1);
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.84) < 2, 'lines above the bar');
  assert.ok(logs.some((l) => l.includes('Player controls found: div#controls')), logs.join('\n'));
  await bar(0);
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.92) < 2, 'lines back down with the bar hidden');
  await bar(1);

  const sw = await background();
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object), liftAboveControls: false, textColor: '#ffff00' } });
  });
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.92) < 2, 'lines back at 8%');
  const line = (await dom(page)).find((n) => n.nodeName === 'SPAN' && attr(n, 'class') === 'line')!;
  assert.match(attr(line, 'style') ?? '', /color: rgb\(255, 255, 0\)/);

  // Shift+] = 1 s later: at 2 s into line 151 (which lasts 1.4 s), line 151 shows.
  await page.keyboard.press('Shift+BracketRight');
  assert.equal(await toastText(page), 'Subtitles +1.0 s (later)');
  await seek(page, REF[150] + 2);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 a second later');

  await page.keyboard.press('Alt+ArrowUp');
  await until(async () => (await toastText(page)) === 'Position 9%', 'position toast');
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.91) < 2, 'lines moved up');
  assert.equal((await sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { position: number }).position)), 9);
  assert.equal(await page.evaluate(() => (window as any).keys), 0, 'our keys reach the player');
});

test('options: languages and key are saved; logging out forgets the token and the background login', async () => {
  await resetStorage({ languages: ['en'], apiKey: '', username: 'bob', token: 'tok' });
  const sw = await background();
  await sw.evaluate(() => chrome.storage.local.set({ 'os-login': { token: 'tok', host: 'vip-api.opensubtitles.com' } }));
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.locator('#account').filter({ hasText: 'Logged in as bob.' }).waitFor();
  assert.equal(await page.locator('#access').isHidden(), true, 'host access is granted in Chromium');
  // Lists, not dropdowns; the saved choice is scrolled into view.
  await page.locator('#lang1 option[value=en]').waitFor();
  assert.equal(await page.evaluate(() => (document.getElementById('lang1') as HTMLSelectElement).size), 8);
  assert.ok(await page.evaluate(() => {
    const list = document.getElementById('lang1')!.getBoundingClientRect();
    const en = document.querySelector('#lang1 option[value=en]')!.getBoundingClientRect();
    return en.top >= list.top && en.bottom <= list.bottom;
  }), 'English visible in the first list');
  await page.selectOption('#lang1', 'bg');
  await page.selectOption('#lang2', 'en');
  await until(
    async () => (await sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { languages: string[] }).languages.join())) === 'bg,en',
    'languages saved without Save',
  );
  await page.locator('#textSize').fill('150');
  await page.fill('#apiKey', '  my-key ');
  await page.click('#settings button[type=submit]');
  await page.locator('#saved').filter({ hasText: 'Saved.' }).waitFor();
  await page.click('#logout');
  await page.locator('#account').filter({ hasText: 'Not logged in.' }).waitFor();
  const stored = await sw.evaluate(() => chrome.storage.local.get(['settings', 'os-login']));
  assert.deepEqual(stored, {
    settings: {
      languages: ['bg', 'en'], apiKey: 'my-key', username: '', token: '',
      textSize: 150, position: 8, textColor: '#ffffff', backgroundOpacity: 60, liftAboveControls: true,
    },
  });
});
