// Runs in the page's own JS world at document_start, before the player loads.
// Watches the player's playback-resources responses for the subtitle track list and the title's catalog entry,
// notes which listed track the player fetches (the one it shows),
// and fetches a track on request with the page's own fetch (same CORS as the player).
import type { CatalogEntry, ContentMessage, HookMessage, Track } from './messages.ts';

const RESOURCES = /playbackresources/i;
const SUBTITLE_FILE = /\.(dfxp|ttml2?|xml|vtt|srt)(\?|$)/i;
const origFetch = window.fetch.bind(window);
/** Listed track URLs without query string. */
const trackPaths = new Set<string>();
const path = (url: string) => url.split('?')[0];

function post(msg: HookMessage) {
  window.postMessage(msg, location.origin);
}

/** Collect objects that look like subtitle tracks anywhere in the JSON. */
function findTracks(node: unknown, parentKey: string, out: Map<string, Track>) {
  if (Array.isArray(node)) {
    for (const v of node) findTracks(v, parentKey, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  const lang = o.languageCode ?? o.language;
  if (typeof o.url === 'string' && typeof lang === 'string' && (SUBTITLE_FILE.test(o.url) || /subtitle|forced/i.test(parentKey))) {
    out.set(o.url, {
      url: o.url,
      language: lang,
      name: String(o.displayName ?? o.languageName ?? lang),
      kind: String(o.type ?? o.subtype ?? parentKey),
      format: String(o.format ?? o.url.match(SUBTITLE_FILE)?.[1] ?? '?'),
    });
  }
  for (const [k, v] of Object.entries(o)) findTracks(v, k, out);
}

/** Collect the scalar fields of every `catalog` object that has a title, in document order. */
function findCatalog(node: unknown, parentKey: string, out: CatalogEntry[]) {
  if (Array.isArray(node)) {
    for (const v of node) findCatalog(v, parentKey, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (/^catalog$/i.test(parentKey) && typeof o.title === 'string') {
    out.push(Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v !== 'object')) as CatalogEntry);
  }
  for (const [k, v] of Object.entries(o)) findCatalog(v, k, out);
}

function inspect(endpoint: string, body: unknown) {
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return;
    }
  }
  const catalog: CatalogEntry[] = [];
  findCatalog(body, '', catalog);
  if (catalog.length) post({ source: 'subfix-hook', type: 'catalog', entries: catalog.slice(0, 4) });
  const tracks = new Map<string, Track>();
  findTracks(body, '', tracks);
  for (const url of tracks.keys()) trackPaths.add(path(url));
  if (tracks.size) post({ source: 'subfix-hook', type: 'tracks', tracks: [...tracks.values()], endpoint });
  else post({ source: 'subfix-hook', type: 'resources-without-tracks', endpoint, keys: Object.keys(body ?? {}) });
}

window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
  const res = await origFetch(input, init);
  const url = input instanceof Request ? input.url : String(input);
  if (RESOURCES.test(url)) res.clone().text().then((t) => inspect(url, t), () => {});
  else if (trackPaths.has(path(url))) post({ source: 'subfix-hook', type: 'track-used', url });
  return res;
};

const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
  const u = String(url);
  if (RESOURCES.test(u)) {
    this.addEventListener('load', () => {
      const t = this.responseType;
      if (t === '' || t === 'text') inspect(u, this.responseText);
      else if (t === 'json') inspect(u, this.response);
    });
  } else if (trackPaths.has(path(u))) {
    post({ source: 'subfix-hook', type: 'track-used', url: u });
  }
  return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
} as typeof XMLHttpRequest.prototype.open;

window.addEventListener('message', async (e: MessageEvent<ContentMessage>) => {
  if (e.source !== window || e.data?.source !== 'subfix-content' || e.data.type !== 'fetch') return;
  const { id, url } = e.data;
  try {
    const res = await origFetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    post({ source: 'subfix-hook', type: 'fetched', id, text: await res.text() });
  } catch (err) {
    post({ source: 'subfix-hook', type: 'fetched', id, error: String(err) });
  }
});
