// Netflix, content script: not built yet.
import { parseTitle } from '../../core/title.ts';
import { cssHider } from '../hide.ts';
import type { Site } from '../types.ts';

export const site: Site = {
  name: 'Netflix',
  hideCaptions: cssHider('.player-timedtext'),
  guessTitle: (sniffed) => sniffed ?? parseTitle(document.title),
};
