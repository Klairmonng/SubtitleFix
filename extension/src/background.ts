import { type Frame, type FrameInfo, chooseTarget, hasAdapter, originPattern, probeFrame, showNotice, siteName } from './background/frames.ts';
import type { Deps } from './background/cache.ts';
import { login } from './background/opensubtitles.ts';
import { downloadAny, searchAll } from './background/sources.ts';
import type { BgRequest } from './shared/bg-messages.ts';
import { loadSettings, saveSettings } from './shared/settings.ts';

// --- Toolbar click: SubFix in the frame with the video ----------------------------------
// The manifest declares SubFix's scripts on the sites with their own adapter; anywhere else (and in frames) the
// click injects them, with the access the click gives (activeTab). A player frame from another origin needs
// that origin's host permission, which is optional and asked for only then. The browser only lets a click ask,
// and only before anything is awaited, so the click that finds such a frame shows a notice and the next one asks.

/** Per tab: the player frame origin the last click could not reach, and the page it was on. */
const waiting = new Map<number, { url?: string; origin: string }>();
/** Per tab: origins the user refused on this page; not asked for again until the page changes. */
const refused = new Map<number, { url?: string; origins: string[] }>();
/** Tabs whose click is being handled; another click meanwhile is ignored. */
const busy = new Set<number>();

/** What `map` holds for the page the tab shows now. */
function onPage<T extends { url?: string }>(map: Map<number, T>, tabId: number, url?: string): T | undefined {
  const found = map.get(tabId);
  return found?.url === url ? found : undefined;
}

function onClicked(tab: chrome.tabs.Tab) {
  const tabId = tab.id;
  if (tabId === undefined) return;
  const want = onPage(waiting, tabId, tab.url);
  waiting.delete(tabId);
  let asked: Asked | undefined;
  if (want) {
    let granted: Promise<boolean>;
    try {
      granted = chrome.permissions.request({ origins: [originPattern(want.origin)] }).catch(() => false);
    } catch {
      granted = Promise.resolve(false);
    }
    asked = { origin: want.origin, granted };
  }
  void open(tab, tabId, asked);
}
chrome.action.onClicked.addListener(onClicked);
// The e2e tests call it: they can't click the toolbar.
(globalThis as { subfixClick?: typeof onClicked }).subfixClick = onClicked;

chrome.tabs.onRemoved.addListener((tabId) => {
  waiting.delete(tabId);
  refused.delete(tabId);
});

/** Access to a player frame's origin, asked for by this click. */
interface Asked {
  origin: string;
  granted: Promise<boolean>;
}

async function open(tab: chrome.tabs.Tab, tabId: number, asked?: Asked) {
  if (busy.has(tabId)) return;
  busy.add(tabId);
  try {
    if (asked && !(await asked.granted)) {
      const origins = onPage(refused, tabId, tab.url)?.origins ?? [];
      refused.set(tabId, { url: tab.url, origins: [...origins, asked.origin] });
    }
    const frames = await probe(tabId, tab.title ?? '');
    // Nothing reachable, e.g. a browser page: the declared scripts may still be there.
    if (!frames.length) return toggle(tabId, 0);
    const declared = frames.some((f) => f.frameId === 0 && hasAdapter(f.origin));
    let skip = onPage(refused, tabId, tab.url)?.origins ?? [];
    let target = chooseTarget(frames, !declared, skip);
    // Granted and still out of reach (e.g. the frame moved to another origin): asking again would change nothing.
    while ('ask' in target && (await granted(target.ask))) target = chooseTarget(frames, !declared, (skip = [...skip, target.ask]));
    if ('ask' in target) {
      waiting.set(tabId, { url: tab.url, origin: target.ask });
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: showNotice, args: [siteName(target.ask)] }).catch(() => {});
      return;
    }
    if (!frames.find((f) => f.frameId === target.frameId)?.loaded) await inject(tabId, target.frameId);
    toggle(tabId, target.frameId);
  } finally {
    busy.delete(tabId);
  }
}

const granted = (origin: string) => chrome.permissions.contains({ origins: [originPattern(origin)] }).catch(() => false);

/** What each frame of the tab that SubFix may access holds; [] when it may access none. */
async function probe(tabId: number, tabTitle: string): Promise<Frame[]> {
  const run = (target: chrome.scripting.InjectionTarget) => chrome.scripting.executeScript({ target, func: probeFrame, args: [tabTitle] });
  let results: chrome.scripting.InjectionResult<FrameInfo>[];
  try {
    results = await run({ tabId, allFrames: true });
  } catch {
    // A browser may refuse the lot when one frame is out of reach.
    results = await run({ tabId, frameIds: [0] }).catch(() => []);
  }
  return results.flatMap((r) => (r.result ? [{ ...r.result, frameId: r.frameId }] : []));
}

/** SubFix's scripts into one frame: the content script first, so it hears what the hook reports from the start. */
async function inject(tabId: number, frameId: number) {
  const target = { tabId, frameIds: [frameId] };
  try {
    await chrome.scripting.executeScript({ target, files: ['content.js'] });
    await chrome.scripting.executeScript({ target, files: ['hook.js'], world: 'MAIN' });
  } catch {
    // The frame went away or can't be scripted.
  }
}

function toggle(tabId: number, frameId: number) {
  // Callback form works in both Chrome and Firefox; reading lastError silences "no receiver".
  chrome.tabs.sendMessage(tabId, 'toggle-panel', { frameId }, () => chrome.runtime.lastError);
}

// --- Messages from the content script -----------------------------------------------------

const deps: Deps = {
  // Wrapped: fetch called as a method of `deps` throws "Illegal invocation".
  fetch: (input, init) => fetch(input, init),
  store: chrome.storage.local,
  loadSettings,
  saveSettings,
  now: Date.now,
};

/** Answers a BgRequest; undefined for messages that get no response. */
function handle(req: BgRequest): Promise<unknown> | undefined {
  switch (req?.type) {
    case 'search':
      return searchAll(req, deps);
    case 'download':
      return downloadAny(req.fileId, deps);
    case 'login':
      return login(req.username, req.password, deps);
    case 'open-options':
      chrome.runtime.openOptionsPage();
  }
}

chrome.runtime.onMessage.addListener((req: BgRequest, _sender, sendResponse) => {
  const reply = handle(req);
  if (!reply) return false;
  reply.then(sendResponse);
  return true; // keeps sendResponse open; works in Chrome and Firefox
});
