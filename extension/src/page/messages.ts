/** Messages between the page-world hook and the content script (window.postMessage). */
import type { TitleGuess } from '../sites/types.ts';

export interface Track {
  url: string;
  language: string;
  /** The site's label, e.g. "English [CC]". */
  name: string;
  /** subtitle, sdh, forced, … */
  kind: string;
  format: string;
}

export type HookMessage =
  | { source: 'subfix-hook'; type: 'tracks'; tracks: Track[]; endpoint: string }
  /** What is playing, as the site's sniffer read it. */
  | { source: 'subfix-hook'; type: 'title'; guess: TitleGuess }
  /** The player itself fetched this track: it is the one the site is showing. */
  | { source: 'subfix-hook'; type: 'track-used'; url: string }
  | { source: 'subfix-hook'; type: 'tracks-scan'; done: boolean }
  | { source: 'subfix-hook'; type: 'loaded'; id: number; text?: string; error?: string };

export type ContentMessage = { source: 'subfix-content'; type: 'load'; id: number; track: Track };

/** postMessage's target origin for messages to this window: its origin, or any when that is opaque ("null", a
 * sandboxed frame), which postMessage refuses. The message reaches this window alone either way. */
export const selfOrigin = () => (location.origin === 'null' ? '*' : location.origin);
