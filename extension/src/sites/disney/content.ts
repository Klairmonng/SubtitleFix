// Disney+, content script: not built yet.
import { parseTitle } from '../../core/title.ts';
import { cssHider } from '../hide.ts';
import type { Site } from '../types.ts';

export const site: Site = {
  name: 'Disney+',
  hideCaptions: cssHider('.dss-subtitle-renderer-wrapper'),
  guessTitle: (sniffed) => sniffed ?? parseTitle(document.title),
};
