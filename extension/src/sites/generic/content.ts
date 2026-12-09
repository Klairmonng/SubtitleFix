// Any other site, content script: hides the page's own captions while ours show (text tracks the browser shows,
// and the caption layers common web players draw themselves), and reads the title from the page.
import { parseTitle } from '../../core/title.ts';
import { cssHider } from '../hide.ts';
import type { Site, TitleGuess } from '../types.ts';

declare global {
  /** The tab's title, set by the background's probe: a player in a frame often has a title of its own. */
  var subfixTabTitle: string | undefined;
}

/** Caption layers drawn by video.js, JW Player, Plyr, Shaka, MediaElement, Flowplayer and Bitmovin. */
const PLAYER_CAPTIONS =
  '.vjs-text-track-display, .jw-captions, .plyr__captions, .shaka-text-container, .mejs__captions-layer, .fp-captions, .bmpui-ui-subtitle-overlay';
/** Separators between a page title and the site's name. */
const SITE_SEP = /\s+(?:\||·|•|—|::)\s+/;
const DASH_SEP = /\s+[-–]\s+/;
const YEAR_GROUP = /[(\[](?:19|20)\d{2}[)\]]/;
const WATCH = /^(?:watch|stream)\s+/i;
const TRAILING_SITE = /\s+(?:at|on)\s+[\p{L}\p{N}.-]+$/iu;
const TRAILING_WORD = /\s+(?:(?:english|eng|raw|multi)\s+)?(?:subbed|dubbed|sub|dub|online|free|full movie|full film|in hd|hd|streaming)$/i;

/**
 * The part of a page title that names the film: "Watch Fall (2022) Online Free | Mock Movies" → "Fall (2022)".
 * Of the parts around "|"-style separators, the one with a "(2022)"-style year, else the first; " - " parts after
 * that year go too. "Watch" is only dropped next to such site text, so "Watch Dogs" survives on its own.
 */
export function filmTitle(raw: string): string {
  const parts = raw.trim().split(SITE_SEP);
  const part = parts.find((p) => YEAR_GROUP.test(p)) ?? parts[0];
  const dashes = part.split(DASH_SEP);
  const year = dashes.findIndex((p) => YEAR_GROUP.test(p));
  let s = year >= 0 ? dashes.slice(0, year + 1).join(' - ') : part;
  let siteText = parts.length > 1 || (year >= 0 && year < dashes.length - 1);
  if ((siteText || WATCH.test(s)) && TRAILING_SITE.test(s)) {
    s = s.replace(TRAILING_SITE, '');
    siteText = true;
  }
  for (let t = s.replace(TRAILING_WORD, ''); t !== s; t = s.replace(TRAILING_WORD, '')) {
    s = t;
    siteText = true;
  }
  return (siteText ? s.replace(WATCH, '') : s).trim();
}

const sameTitle = (a: TitleGuess, b: TitleGuess) => a.title.toLowerCase() === b.title.toLowerCase();

/** Guesses from page titles, best first; a year missing from the best is taken from a later guess for the same title. */
export function bestGuess(titles: (string | undefined)[], sniffed?: TitleGuess): TitleGuess | undefined {
  const guesses = [sniffed, ...titles.map((t) => (t ? parseTitle(filmTitle(t)) : undefined))].filter((g) => g !== undefined);
  const [best] = guesses;
  if (!best || best.year !== undefined) return best;
  const year = guesses.find((g) => g.year !== undefined && sameTitle(g, best))?.year;
  return year === undefined ? best : { ...best, year };
}

const isDialogue = (t: TextTrack) => t.kind === 'subtitles' || t.kind === 'captions';
/** Text tracks we switched from showing to hidden, to show again. */
const hidden = new Set<TextTrack>();
const watched = new WeakSet<TextTrackList>();
let hiding = false;
let hideLayers: ((hide: boolean) => void) | undefined;

/** Hide every dialogue text track the browser shows; again whenever the page shows one while ours are on. */
function hideShowing() {
  for (const video of document.querySelectorAll('video')) {
    const list = video.textTracks;
    if (!watched.has(list)) {
      watched.add(list);
      for (const type of ['change', 'addtrack']) list.addEventListener(type, () => hiding && hideShowing());
    }
    for (const t of Array.from(list)) {
      if (!isDialogue(t) || t.mode !== 'showing') continue;
      t.mode = 'hidden';
      hidden.add(t);
    }
  }
}

const meta = (selector: string) => document.querySelector<HTMLMetaElement>(selector)?.content;

export const site: Site = {
  get name() {
    return location.hostname.replace(/^www\./, '') || 'This site';
  },
  hideCaptions(hide) {
    hiding = hide;
    (hideLayers ??= cssHider(PLAYER_CAPTIONS))(hide);
    if (hide) return hideShowing();
    for (const t of hidden) if (t.mode === 'hidden') t.mode = 'showing';
    hidden.clear();
  },
  /** og:title, then (in a frame) the tab's title, then this document's title. Undefined: the card asks. */
  guessTitle(sniffed) {
    const inFrame = window !== window.top;
    return bestGuess([meta('meta[property="og:title"]'), inFrame ? globalThis.subfixTabTitle : undefined, document.title], sniffed);
  },
};
