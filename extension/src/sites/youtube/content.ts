// YouTube, content script: not built yet.
import { parseTitle } from '../../core/title.ts';
import { cssHider } from '../hide.ts';
import type { Site } from '../types.ts';

export const site: Site = {
  name: 'YouTube',
  hideCaptions: cssHider('.ytp-caption-window-container'),
  guessTitle: (sniffed) => sniffed ?? parseTitle(document.title),
};
