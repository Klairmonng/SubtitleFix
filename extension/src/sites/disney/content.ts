// Disney+, content script: the title in the player, and Disney's caption layer.
// The player is a <disney-web-player> element whose shadow root may hold the captions, so they are hidden there too.
// Selectors are assumptions from other projects (Firefox's picture-in-picture wrapper, subtitle stylers):
// .TimedTextOverlay / hive-* (Disney's own player, US), .shaka-text-container (Shaka, elsewhere), dss-* (older builds).
import { parseTitle } from '../../core/title.ts';
import { cssHider } from '../hide.ts';
import type { Site, TitleGuess } from '../types.ts';

const PLAYER = 'disney-web-player';
const CAPTIONS =
  '.TimedTextOverlay, .hive-subtitle-renderer-wrapper, .hive-subtitle-renderer-cue, .dss-subtitle-renderer-wrapper, .dss-subtitle-renderer-cue, .shaka-text-container';
/** "S1:E3", "T1:E3": an episode label. */
const EPISODE = /\p{L}\d+\s*:\s*\p{L}\d+/u;

const hideInPage = cssHider(CAPTIONS);
const shadowStyle = document.createElement('style');
shadowStyle.textContent = `${CAPTIONS} { display: none !important; }`;

function hideCaptions(hide: boolean) {
  hideInPage(hide);
  const root = document.querySelector(PLAYER)?.shadowRoot;
  if (hide && root) root.appendChild(shadowStyle);
  else shadowStyle.remove();
}

/** Text of the first match in the page or the player's shadow root. */
function text(selector: string): string {
  const el = document.querySelector(selector) ?? document.querySelector(PLAYER)?.shadowRoot?.querySelector(selector);
  return el?.textContent?.trim() ?? '';
}

/** The player's title overlay (assumption): `.title-field`, over `.subtitle-field` "S1:E3 Name" for an episode. */
function playerTitle(): TitleGuess | undefined {
  const parsed = parseTitle(text('.title-field'));
  if (!parsed) return undefined;
  return EPISODE.test(text('.subtitle-field')) ? { title: parsed.title, episode: true } : parsed;
}

export const site: Site = {
  name: 'Disney+',
  hideCaptions,
  /** Sources, best first: Disney's content API (read by the page-world sniffer), the player's title, the tab title. */
  guessTitle(sniffed) {
    // The tab title also names the home page and lists: only trust it where a film can play.
    const watchPage = document.querySelector('video') || /\/(video|play)\//.test(location.pathname);
    return sniffed ?? playerTitle() ?? (watchPage ? parseTitle(document.title) : undefined);
  },
};
