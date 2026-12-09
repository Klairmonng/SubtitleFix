// Prime Video, content script: the title on the page, and Prime's caption layer.
import { parseTitle, toYear } from '../../core/title.ts';
import { cssHider } from '../hide.ts';
import type { Site, TitleGuess } from '../types.ts';

const text = (selector: string) => document.querySelector(selector)?.textContent ?? '';
const sameTitle = (a: TitleGuess, b: TitleGuess) => a.title.toLowerCase() === b.title.toLowerCase();

export const site: Site = {
  name: 'Prime Video',
  hideCaptions: cssHider('.atvwebplayersdk-captions-overlay'),
  /**
   * Sources, best first: the catalog entry in the playback resources, the player overlay title, the detail page,
   * the tab title. A year missing from the best guess is taken from a later guess for the same title.
   */
  guessTitle(sniffed) {
    const detail = parseTitle(text('h1[data-automation-id="title"]'));
    // The tab title also names search results and the home page: only trust it where a film can play.
    const watchPage = document.querySelector('video') || /\/(detail|dp)\//.test(location.pathname);
    const guesses = [
      sniffed,
      parseTitle(text('.atvwebplayersdk-title-text')),
      detail && { ...detail, year: detail.year ?? toYear(text('[data-automation-id="release-year-badge"]')) },
      watchPage ? parseTitle(document.title) : undefined,
    ].filter((g) => g !== undefined);
    const [best] = guesses;
    if (!best || best.year !== undefined) return best;
    const year = guesses.find((g) => g.year !== undefined && sameTitle(g, best))?.year;
    return year === undefined ? best : { ...best, year };
  },
};
