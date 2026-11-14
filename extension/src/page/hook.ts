// Runs in the page's own JS world at document_start, before the player loads.
// Hands the player's network responses to the site's sniffer (sites/*/page.ts) for the subtitle track list
// and the title, notes which listed track the player fetches (the one it shows),
// and loads a track on request with the page's own fetch (same CORS as the player).
import { snifferFor } from '../sites/sniffers.ts';
import type { Sniffed } from '../sites/types.ts';
import { type ContentMessage, type HookMessage, type Track, selfOrigin } from './messages.ts';

const sniffer = snifferFor(location.hostname);
const origFetch = window.fetch.bind(window);
/** Listed track URLs without query string. */
const trackPaths = new Set<string>();
const path = (url: string) => url.split('?')[0];

function post(msg: HookMessage) {
  window.postMessage(msg, selfOrigin());
}

function report(found: Sniffed, endpoint: string) {
  if (found.note) console.log(`[SubFix] ${found.note}`);
  if (found.title) post({ source: 'subfix-hook', type: 'title', guess: found.title });
  // An empty list counts too: another video without tracks, so the last one's subtitles go.
  if (found.tracks) {
    for (const t of found.tracks) trackPaths.add(path(t.url));
    post({ source: 'subfix-hook', type: 'tracks', tracks: found.tracks, endpoint });
  }
  if (found.used) post({ source: 'subfix-hook', type: 'track-used', url: found.used });
  if (found.ready !== undefined) post({ source: 'subfix-hook', type: 'tracks-scan', done: found.ready });
}

function inspect(endpoint: string, body: string) {
  let found;
  try {
    found = sniffer.read(endpoint, body);
  } catch (err) {
    console.log(`[SubFix] Could not read ${path(endpoint)}: ${err}`);
    return;
  }
  if (found) report(found, endpoint);
}

window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
  const res = await origFetch(input, init);
  const url = input instanceof Request ? input.url : String(input);
  if (sniffer.wants(url)) res.clone().text().then((t) => inspect(url, t), () => {});
  else if (trackPaths.has(path(url))) post({ source: 'subfix-hook', type: 'track-used', url });
  return res;
};

const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
  const u = String(url);
  if (sniffer.wants(u)) {
    this.addEventListener('load', () => {
      const t = this.responseType;
      if (t === '' || t === 'text') inspect(u, this.responseText);
      else if (t === 'json') inspect(u, JSON.stringify(this.response));
    });
  } else if (trackPaths.has(path(u))) {
    post({ source: 'subfix-hook', type: 'track-used', url: u });
  }
  return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
} as typeof XMLHttpRequest.prototype.open;

async function fetchText(url: string): Promise<string> {
  const res = await origFetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

window.addEventListener('message', async (e: MessageEvent<ContentMessage>) => {
  if (e.source !== window || e.data?.source !== 'subfix-content' || e.data.type !== 'load') return;
  const { id, track } = e.data;
  try {
    const text = sniffer.load ? await sniffer.load(track as Track, fetchText) : await fetchText(track.url);
    post({ source: 'subfix-hook', type: 'loaded', id, text });
  } catch (err) {
    post({ source: 'subfix-hook', type: 'loaded', id, error: String(err) });
  }
});

sniffer.start?.((found) => report(found, location.href));
