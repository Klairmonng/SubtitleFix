/** Cleaning of movie titles scraped from streaming pages. Pure: no DOM. */

/**
 * A cleaned title and its release year, when one was found. `episode`: a series episode, `title` is the series';
 * `season` and `number` are the episode's, when found.
 */
interface ParsedTitle {
  title: string;
  year?: number;
  episode?: boolean;
  season?: number;
  number?: number;
}

const SITE = String.raw`(?:Amazon\.[a-z.]+|(?:Amazon )?Prime Video|Netflix|Disney\+|YouTube)`;
const SEP = String.raw`\s*[|:\-–—]\s*`;
const SITE_PREFIX = new RegExp(`^${SITE}${SEP}`, 'i');
const SITE_SUFFIX = new RegExp(`${SEP}${SITE}$`, 'i');
/** Only these site-only strings are left after stripping: not a title. */
const GENERIC = /^(?:Amazon(?:\.[a-z.]+)?|(?:Amazon )?Prime Video|Netflix|Disney\+|YouTube)$/i;
/** "Watch Fall | Prime Video", "Fall bekijken | Prime Video": verbs (en, nl, de, fr, es, it, pt) around the title. */
const WATCH_PREFIX = /^(?:watch|stream|bekijk|kijk naar|schau|regarder|ver|guarda|assistir|assista a)\s+/i;
const WATCH_SUFFIX = /\s+(?:bekijken|kijken|streamen|ansehen|online ansehen|anschauen|schauen)$/i;
/** Trailing "(...)" or "[...]" group. Needs text before it, so a title like "[REC]" survives. */
const TRAILING_GROUP = /^(.*\S)\s*([(\[])([^()\[\]]*)[)\]]$/;
/** Content of a "(...)" group that is a format or language tag: "(4K UHD)", "(OmU)", "(Dutch Subtitled)". */
const FORMAT_TAG = /\b(?:4K|UHD|HD|SD|HDR|OV|OmU|OmeU|dt|dubbed|subbed|subtitled|subtitles?|audio|ondertiteld)\b/i;
const YEAR = /^(?:19|20)\d{2}$/;
/**
 * An episode label: "S01E02", "S1 E3", "1x02", "Season 1, Episode 2", Disney+'s "S1:E3" / "T1:E3" (any letters,
 * a colon between), or standalone "Episode 1" / "Ep. 1" (season defaults to 1). Not inside a word or number,
 * so "4x4", "Se7en", "E1", and Roman-numeral "Episode IV" stay titles.
 */
const EPISODE_LABEL = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:` +
    String.raw`S(\d{1,2})[ .]?E(\d{1,3})|\p{L}(\d{1,2})\s*:\s*\p{L}(\d{1,3})|(\d{1,2})x(\d{2,3})|season\s*(\d{1,2})\W{0,3}episode\s*(\d{1,3})|(?:ep\.?|episode)\s*(\d{1,4})` +
    String.raw`)(?![\p{L}\p{N}])`,
  'iu',
);

/** Season and episode number from an episode label in `text`, or undefined. Standalone "Episode N" defaults to season 1. */
export function episodeNumbers(text: string): { season: number; number: number } | undefined {
  const m = text.match(EPISODE_LABEL);
  if (!m) return undefined;
  if (m[9]) return { season: 1, number: Number(m[9]) };
  const [season, number] = m.slice(1, 9).filter(Boolean).map(Number);
  return { season, number };
}

/** "S01E03". */
export const episodeCode = (season: number, number: number) => `S${String(season).padStart(2, '0')}E${String(number).padStart(2, '0')}`;

const count = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);

/** A series episode guess; season and number are kept when they are positive whole numbers. */
export function seriesGuess(title: string, season?: unknown, number?: unknown): ParsedTitle {
  const s = count(season);
  const n = count(number);
  return { title, episode: true, ...(s && { season: s }), ...(n && { number: n }) };
}

/**
 * Cleans a page or player title for searching: drops site prefixes and suffixes,
 * watch verbs and format tags, and reads a trailing "(2022)" as the year.
 * With an episode label ("Show S01E02 Name"), the text before it is the series: no year, no episode name.
 * Undefined when nothing but site text is left.
 */
export function parseTitle(raw: string): ParsedTitle | undefined {
  let s = raw.replace(/\s+/g, ' ').trim().replace(SITE_PREFIX, '');
  // Verbs are only dropped next to a "| Prime Video"-style site marker, so "Prime Video: Watch Dogs" survives.
  if (SITE_SUFFIX.test(s)) s = s.replace(SITE_SUFFIX, '').replace(WATCH_PREFIX, '').replace(WATCH_SUFFIX, '');
  const label = s.match(EPISODE_LABEL);
  if (label) {
    const series = parseTitle(s.slice(0, label.index));
    const { season, number } = episodeNumbers(label[0])!;
    return series && seriesGuess(series.title, season, number);
  }
  let year: number | undefined;
  for (let m = s.match(TRAILING_GROUP); m; m = s.match(TRAILING_GROUP)) {
    if (YEAR.test(m[3])) year ??= Number(m[3]);
    else if (m[2] === '(' && !FORMAT_TAG.test(m[3])) break;
    s = m[1];
  }
  s = s.replace(/^[\s|:\-–—]+|[\s|:\-–—]+$/g, '');
  if (!s || GENERIC.test(s)) return undefined;
  return year === undefined ? { title: s } : { title: s, year };
}

/** A year from a year, an epoch in seconds or milliseconds, or text holding a date ("2022-09-02"). */
export function toYear(value: unknown): number | undefined {
  if (typeof value === 'string') {
    if (!/^\d+$/.test(value)) return Number(value.match(/\b(?:19|20)\d{2}\b/)?.[0]) || undefined;
    value = Number(value);
  }
  if (typeof value !== 'number') return undefined;
  const year = value >= 1e9 ? new Date(value >= 1e11 ? value : value * 1000).getUTCFullYear() : value;
  return year >= 1900 && year <= 2099 ? year : undefined;
}

const kind = (e: Record<string, unknown>) => `${e.type} ${e.entityType}`;

/**
 * The title from the catalog entries in Prime's playback resources: the title played first,
 * then (for episodes) its season and series. Episodes give the series title (else their own), no year, and
 * `episodeNumber` and `seasonNumber` (on the episode, or the season entry) when there.
 */
export function catalogGuess(entries: readonly Record<string, unknown>[]): ParsedTitle | undefined {
  const [main, ...ancestors] = entries;
  if (!main) return undefined;
  if (/episode/i.test(kind(main))) {
    const series = ancestors.find((e) => /show|series/i.test(kind(e)));
    const season = main.seasonNumber ?? ancestors.find((e) => /season/i.test(kind(e)))?.seasonNumber;
    const parsed = parseTitle(String((series ?? main).title));
    return parsed && seriesGuess(parsed.title, season, main.episodeNumber);
  }
  const parsed = parseTitle(String(main.title));
  if (!parsed) return undefined;
  const year =
    parsed.year ??
    Object.entries(main)
      .filter(([key]) => /year|release/i.test(key))
      .map(([, value]) => toYear(value))
      .find((y) => y !== undefined);
  return year === undefined ? parsed : { title: parsed.title, year };
}
