// Any other site, content script: not built yet.
import { parseTitle } from '../../core/title.ts';
import type { Site } from '../types.ts';

export const site: Site = {
  name: 'This site',
  hideCaptions: () => {},
  guessTitle: (sniffed) => sniffed ?? parseTitle(document.title),
};
