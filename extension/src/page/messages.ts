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

export type HookMessage =
  | { source: 'subfix-hook'; type: 'tracks'; tracks: Track[]; endpoint: string }
  | { source: 'subfix-hook'; type: 'resources-without-tracks'; endpoint: string; keys: string[] }
  /** The player itself fetched this track: it is the one Prime is showing. */
  | { source: 'subfix-hook'; type: 'track-used'; url: string }
  | { source: 'subfix-hook'; type: 'fetched'; id: number; text?: string; error?: string };

export type ContentMessage = { source: 'subfix-content'; type: 'fetch'; id: number; url: string };
