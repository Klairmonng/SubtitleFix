/** Messages between the page-world hook and the content script (window.postMessage). */
export interface Track {
  url: string;
  language: string;
  /** Prime's label, e.g. "English [CC]". */
  name: string;
  /** subtitle, sdh, forced, … */
  kind: string;
  format: string;
}

/** Scalar fields of one `catalog` object in Prime's playback resources (title, type, …). */
export type CatalogEntry = Record<string, string | number | boolean>;

export type HookMessage =
  | { source: 'subfix-hook'; type: 'tracks'; tracks: Track[]; endpoint: string }
  /** What is playing: the title's own catalog entry first, then e.g. its season and series. */
  | { source: 'subfix-hook'; type: 'catalog'; entries: CatalogEntry[] }
  | { source: 'subfix-hook'; type: 'resources-without-tracks'; endpoint: string; keys: string[] }
  /** The player itself fetched this track: it is the one Prime is showing. */
  | { source: 'subfix-hook'; type: 'track-used'; url: string }
  | { source: 'subfix-hook'; type: 'fetched'; id: number; text?: string; error?: string };

export type ContentMessage = { source: 'subfix-content'; type: 'fetch'; id: number; url: string };
