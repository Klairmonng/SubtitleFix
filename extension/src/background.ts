import { download, login, search, type Deps } from './background/opensubtitles.ts';
import type { BgRequest } from './shared/bg-messages.ts';
import { loadSettings, saveSettings } from './shared/settings.ts';

chrome.action.onClicked.addListener((tab) => {
  // Callback form works in both Chrome and Firefox; reading lastError silences "no receiver".
  if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, 'toggle-panel', { frameId: 0 }, () => chrome.runtime.lastError);
});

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
      return search(req, deps);
    case 'download':
      return download(req.fileId, deps);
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
