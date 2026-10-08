// Netflix, content script: the title (the tab title is just "Netflix" on /watch), and Netflix's caption layer.
import { episodeNumbers, parseTitle, seriesGuess } from '../../core/title.ts';
import { cssHider } from '../hide.ts';
import type { Site, TitleGuess } from '../types.ts';

const sameTitle = (a: TitleGuess, b: TitleGuess) => a.title.toLowerCase() === b.title.toLowerCase();

/**
 * The title in the player's top bar, shown while the controls are. Assumed markup: `[data-uia="video-title"]`
 * holding `<h4>Show</h4><span>S1:E1</span><span>Episode</span>` for an episode, the film's title alone for a film.
 */
function playerTitle(): TitleGuess | undefined {
  const box = document.querySelector('[data-uia="video-title"]');
  if (!box) return undefined;
  const parsed = parseTitle(box.querySelector('h4')?.textContent ?? box.textContent ?? '');
  if (!parsed) return undefined;
  const label = box.querySelector('span');
  if (!label) return parsed;
  const episode = episodeNumbers(label.textContent ?? '');
  return seriesGuess(parsed.title, episode?.season, episode?.number);
}

export const site: Site = {
  name: 'Netflix',
  // Assumed: text captions are drawn in .player-timedtext, image-based ones (e.g. Japanese) in .image-based-timedtext.
  hideCaptions: cssHider('.player-timedtext, .image-based-timedtext'),
  /**
   * Sources, best first: the metadata the player loads (page-world sniffer), the player's title bar, the tab title
   * (a title only off /watch). A year missing from the best guess is taken from a later guess for the same title.
   */
  guessTitle(sniffed) {
    const guesses = [sniffed, playerTitle(), parseTitle(document.title)].filter((g) => g !== undefined);
    const [best] = guesses;
    if (!best || best.year !== undefined || best.episode) return best;
    const year = guesses.find((g) => g.year !== undefined && sameTitle(g, best))?.year;
    return year === undefined ? best : { ...best, year };
  },
};
