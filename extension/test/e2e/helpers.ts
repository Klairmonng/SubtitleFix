// Shared harness for the end-to-end tests (one file per site, `*.e2e.ts`): the built extension (dist/)
// in headless Chromium, OpenSubtitles mocked inside the real background, a 30-minute film with its subtitles.
// Once per machine: `npx playwright install chromium`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, afterEach, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type BrowserContext, type CDPSession, type Page, type Worker, chromium } from 'playwright';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const DIST = here('../../dist');
/** A black 30-minute video, 16×16 px. */
export const VIDEO = readFileSync(here('film.webm'));

// --- Subtitles: the site's track (cue starts REF), a file that fits it (25 fps release, +6.42 s) and one of another film.
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
export function starts(from: number, to: number): number[] {
  const out: number[] = [];
  for (let t = from + 1.5 + random() * 6; t < to; t += 1.5 + random() * 6) out.push(t);
  return out;
}
export const stamp = (s: number) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace('.', ',');
export const srt = (times: number[], word: string) => times.map((s, i) => `${i + 1}\n${stamp(s)} --> ${stamp(s + 1.4)}\n${word} ${i + 1}\n`).join('\n');

export const REF = starts(10, 1750);
export const RATIO = 25 / 24;
export const OFFSET = 6.42;
export const RIGHT = REF.map((t) => (t - OFFSET) / RATIO);
export const WRONG = starts(5, 1700);
export const FILES: Record<number, string> = { 1: srt(WRONG, 'Wrong'), 2: srt(WRONG, 'Again'), 3: srt(RIGHT, 'Year'), 4: srt(RIGHT, 'Line') };
/** OpenSubtitles results, in the order the background ranks them (by downloads here). */
export const RESULTS = [
  { id: 1, release: 'Fall.2022.1080p.WEB-DL', downloads: 900 },
  { id: 2, release: 'Fall 2022 1080p WEB DL', downloads: 800 },
  { id: 3, release: 'Fall.2014.DVDRip', downloads: 700 },
  { id: 4, release: 'Fall.2022.720p.BluRay.x264', downloads: 600 },
];

export let ctx: BrowserContext;
export let extensionId: string;
const sessions = new WeakMap<Page, CDPSession>();
/** `[SubFix]` console lines of the page opened last. */
export const logs: string[] = [];

/** Starts Chromium with the extension for this test file; `routes` mocks the site (nothing reaches the network). */
export function launch(routes: (ctx: BrowserContext) => Promise<void>) {
  before(async () => {
    ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      viewport: { width: 1000, height: 600 },
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    });
    await routes(ctx);
    extensionId = (await background()).url().split('/')[2];
  });
  after(() => ctx?.close());
  afterEach(async () => {
    for (const p of ctx.pages().slice(1)) await p.close();
  });
}

/** Opens `url`, waits for its video to load and for `ready` (a `[SubFix]` log line containing it). */
export async function openPage(url: string, ready: string): Promise<Page> {
  const page = await ctx.newPage();
  logs.length = 0;
  page.on('console', (m) => m.text().startsWith('[SubFix]') && logs.push(m.text()));
  await page.goto(url);
  await page.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement | null)?.duration! > 0);
  await until(() => logs.some((l) => l.includes(ready)), `log "${ready}"`);
  return page;
}

/** The background service worker, with OpenSubtitles mocked (network is not used). */
export async function background(): Promise<Worker> {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  await sw.evaluate(
    ({ files, results }) => {
      const g = globalThis as any;
      if (g.os) return;
      g.os = { calls: [], queries: [], quota: false, searchDelay: 0 };
      const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      g.fetch = async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/subtitles?')) {
          g.os.calls.push('search');
          g.os.queries.push(new URL(url).search);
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
        if (file) return new Response(files[Number(file[1])]);
        if (url.includes('v3-cinemeta.strem.io')) {
          return json(200, { metas: g.os.free ? [{ id: 'tt15325794', name: 'Fall', releaseInfo: '2022' }] : [] });
        }
        if (url.includes('opensubtitles-v3.strem.io/subtitles/')) {
          return json(200, {
            subtitles: g.os.free
              ? [{ id: 'f4', url: 'https://subs5.strem.io/free/4.srt', lang: 'eng', movieReleaseName: 'Fall.2022.720p.BluRay.x264' }]
              : [],
          });
        }
        if (url === 'https://subs5.strem.io/free/4.srt') return new Response(files[4]);
        return json(404, {});
      };
    },
    { files: FILES, results: RESULTS },
  );
  return sw;
}

export async function resetStorage(settings: object | null = { languages: ['en'], apiKey: 'test-key', username: '', token: '' }) {
  const sw = await background();
  await sw.evaluate(async (settings) => {
    (globalThis as any).os.calls = [];
    (globalThis as any).os.queries = [];
    (globalThis as any).os.quota = false;
    (globalThis as any).os.free = false;
    (globalThis as any).os.searchDelay = 0;
    await chrome.storage.local.clear();
    if (settings) await chrome.storage.local.set({ settings });
  }, settings);
}

export const osCalls = async () => (await background()).evaluate(() => (globalThis as any).os.calls.join(', ') as string);
/** The query strings of the searches since the last reset. */
export const osQueries = async () => (await background()).evaluate(() => (globalThis as any).os.queries as string[]);
export const setMock = async (change: object) => (await background()).evaluate((c) => Object.assign((globalThis as any).os, c), change);

/** What the toolbar icon does. */
export async function toggle() {
  await (await background()).evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) chrome.tabs.sendMessage(tab.id!, 'toggle-panel', { frameId: 0 }).catch(() => {});
  });
}

export async function until(check: () => boolean | Promise<boolean>, what: string | (() => string), ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${typeof what === 'string' ? what : what()}\n${logs.join('\n')}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// --- Our UI lives in closed shadow roots: read and click it through the DevTools protocol, with real (trusted) input.
export interface DomNode {
  nodeId: number;
  nodeType: number;
  nodeName: string;
  nodeValue: string;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
}

export async function dom(page: Page): Promise<DomNode[]> {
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

export const attr = (n: DomNode, name: string) => {
  const a = n.attributes ?? [];
  for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1];
};

export function textOf(n: DomNode): string {
  if (n.nodeType === 3) return n.nodeValue;
  if (n.nodeName === 'STYLE') return '';
  return (n.children ?? []).map(textOf).join(' ');
}

export const squash = (s: string) => s.replace(/\s+/g, ' ').replace(/ ([?.,])/g, '$1').trim();

/** The card's text, or '' when it is closed. */
export async function card(page: Page): Promise<string> {
  const node = (await dom(page)).find((n) => attr(n, 'class') === 'card');
  return node ? squash(textOf(node)) : '';
}

export async function cardShows(page: Page, text: string | RegExp) {
  let last = '';
  await until(async () => {
    last = await card(page);
    return typeof text === 'string' ? last.includes(text) : text.test(last);
  }, () => `card showing ${text} (last: "${last}")`);
  return last;
}

/** The overlay's current line ('' when none shows). */
export async function overlayLine(page: Page): Promise<string> {
  const line = (await dom(page)).find((n) => n.nodeName === 'SPAN' && attr(n, 'class') === 'line');
  return line && attr(line, 'hidden') === undefined ? squash(textOf(line)) : '';
}

export async function center(page: Page, match: (n: DomNode) => boolean, what: string) {
  const node = (await dom(page)).find(match);
  if (!node) assert.fail(`${what} not found in: ${await card(page)}`);
  const { model } = (await sessions.get(page)!.send('DOM.getBoxModel', { nodeId: node.nodeId })) as { model: { content: number[] } };
  const [x1, y1, , , x3, y3] = model.content;
  return { x: (x1 + x3) / 2, y: (y1 + y3) / 2 };
}

/** Click the card's button or link with this text, with the mouse. */
export async function click(page: Page, label: string) {
  const { x, y } = await center(page, (n) => ['BUTTON', 'LABEL'].includes(n.nodeName) && squash(textOf(n)) === label, `"${label}"`);
  await page.mouse.click(x, y);
}

export async function type(page: Page, field: string, value: string) {
  const { x, y } = await center(page, (n) => n.nodeName === 'INPUT' && attr(n, 'name') === field, `input ${field}`);
  await page.mouse.click(x, y);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(value);
}

export async function seek(page: Page, t: number) {
  await page.evaluate((t) => ((document.querySelector('video') as HTMLVideoElement).currentTime = t), t);
  await page.waitForFunction(() => !(document.querySelector('video') as HTMLVideoElement).seeking);
}

/** Open the card, confirm the title and wait for subtitles. */
export async function confirm(page: Page, question = 'Is this Fall (2022)?') {
  await toggle();
  await cardShows(page, question);
  await click(page, 'Yes');
  return cardShows(page, /In time|Shown|fits|failed|limit/);
}

/** The bottom edge of our lines, in px from the top of the page (the video is at the top). */
export async function lineBottom(page: Page): Promise<number> {
  const node = (await dom(page)).find((n) => attr(n, 'class') === 'box');
  const { model } = (await sessions.get(page)!.send('DOM.getBoxModel', { nodeId: node!.nodeId })) as { model: { content: number[] } };
  return model.content[5];
}

export async function toastText(page: Page): Promise<string> {
  const node = (await dom(page)).find((n) => attr(n, 'class') === 'toast');
  return node && attr(node, 'hidden') === undefined ? squash(textOf(node)) : '';
}
