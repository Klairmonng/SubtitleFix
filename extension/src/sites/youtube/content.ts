// YouTube, content script: YouTube's caption layer, and the title when no player response was read.
import { cssHider } from '../hide.ts';
import type { Site } from '../types.ts';
import { videoTitle } from './page.ts';

/** Pages that play one video; elsewhere (home, search, a channel) there is nothing to name. */
const VIDEO_PAGE = /^\/(?:watch$|embed\/|shorts\/|live\/)/;

export const site: Site = {
  name: 'YouTube',
  // The player draws its captions in this layer (assumed from the 2026 web player; the same in embeds).
  hideCaptions: cssHider('.ytp-caption-window-container'),
  /** The player response's title, else the tab's ("(3) Fall (2022) - YouTube": unread notifications go first). */
  guessTitle(sniffed) {
    if (!VIDEO_PAGE.test(location.pathname)) return undefined;
    return sniffed ?? videoTitle(document.title.replace(/^\(\d+\+?\)\s*/, ''));
  },
};
