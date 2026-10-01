// Guesses which movie Prime Video is playing (title + year) for the subtitle search.
import { catalogGuess, parseTitle, toYear } from '../core/title.ts';
import type { CatalogEntry, HookMessage } from '../page/messages.ts';

export interface TitleGuess {
  title: string;
  year?: number;
  /** A series episode (`title` is the series'): the search covers films only. */
  episode?: boolean;
}

/** From the latest playback-resources response the page hook saw. */
let hookGuess: TitleGuess | undefined;
let loggedTitle: unknown;

/** One catalog entry as `key=value` pairs, values cut short. */
const describe = (e: CatalogEntry) =>
  Object.entries(e)
    .map(([k, v]) => `${k}=${String(v).slice(0, 40)}`)
    .join(' ');

window.addEventListener('message', (e: MessageEvent<HookMessage>) => {
  if (e.source !== window || e.data?.source !== 'subfix-hook' || e.data.type !== 'catalog') return;
  const { entries } = e.data;
  // Playback resources are fetched several times per film: log once per title.
  if (entries[0].title !== loggedTitle) {
    loggedTitle = entries[0].title;
    console.log(`[SubFix] Prime catalog: ${entries.map(describe).join(' | ')}`);
  }
  hookGuess = catalogGuess(entries);
});

const text = (selector: string) => document.querySelector(selector)?.textContent ?? '';
const sameTitle = (a: TitleGuess, b: TitleGuess) => a.title.toLowerCase() === b.title.toLowerCase();

/**
 * Best current guess for the movie on screen, or undefined if nothing usable is found.
 * Sources, best first: the hook's catalog entry, the player overlay title, the detail page, the tab title.
 * A year missing from the best guess is taken from a later guess for the same title.
 */
export function guessTitle(): TitleGuess | undefined {
  const detail = parseTitle(text('h1[data-automation-id="title"]'));
  // The tab title also names search results and the home page: only trust it where a film can play.
  const watchPage = document.querySelector('video') || /\/(detail|dp)\//.test(location.pathname);
  const guesses = [
    hookGuess,
    parseTitle(text('.atvwebplayersdk-title-text')),
    detail && { ...detail, year: detail.year ?? toYear(text('[data-automation-id="release-year-badge"]')) },
    watchPage ? parseTitle(document.title) : undefined,
  ].filter((g) => g !== undefined);
  const [best] = guesses;
  if (!best || best.year !== undefined) return best;
  const year = guesses.find((g) => g.year !== undefined && sameTitle(g, best))?.year;
  return year === undefined ? best : { ...best, year };
}
