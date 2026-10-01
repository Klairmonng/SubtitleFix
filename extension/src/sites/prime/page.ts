// Prime Video, page world: the player's playback-resources responses list the subtitle tracks
// and hold the title's catalog entry.
import { catalogGuess } from '../../core/title.ts';
import type { Track } from '../../page/messages.ts';
import type { Sniffed, Sniffer } from '../types.ts';

const RESOURCES = /playbackresources/i;
const SUBTITLE_FILE = /\.(dfxp|ttml2?|xml|vtt|srt)(\?|$)/i;

/** Scalar fields of one `catalog` object (title, type, …). */
type CatalogEntry = Record<string, string | number | boolean>;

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

/** One catalog entry as `key=value` pairs, values cut short. */
const describe = (e: CatalogEntry) =>
  Object.entries(e)
    .map(([k, v]) => `${k}=${String(v).slice(0, 40)}`)
    .join(' ');

let loggedTitle: unknown;

export const sniffer: Sniffer = {
  wants: (url) => RESOURCES.test(url),
  read(url, body) {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return undefined;
    }
    const out: Sniffed = {};
    const catalog: CatalogEntry[] = [];
    findCatalog(json, '', catalog);
    if (catalog.length) {
      out.title = catalogGuess(catalog.slice(0, 4));
      // Playback resources are fetched several times per film: log once per title.
      if (catalog[0].title !== loggedTitle) {
        loggedTitle = catalog[0].title;
        out.note = `Prime catalog: ${catalog.slice(0, 4).map(describe).join(' | ')}`;
      }
    }
    const tracks = new Map<string, Track>();
    findTracks(json, '', tracks);
    if (tracks.size) out.tracks = [...tracks.values()];
    else out.note = `Playback resources without subtitle tracks (${url.split('?')[0]}); top-level keys: ${Object.keys(json ?? {}).join(', ')}`;
    return out;
  },
};
