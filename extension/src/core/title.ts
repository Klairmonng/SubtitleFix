/** Cleaning of movie titles scraped from streaming pages. Pure: no DOM. */

/** A cleaned title and its release year, when one was found. `episode`: a series episode, `title` is the series'. */
interface ParsedTitle {
  title: string;
  year?: number;
  episode?: boolean;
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
 * Cleans a page or player title for searching: drops site prefixes and suffixes,
 * watch verbs and format tags, and reads a trailing "(2022)" as the year.
 * Undefined when nothing but site text is left.
 */
export function parseTitle(raw: string): ParsedTitle | undefined {
  let s = raw.replace(/\s+/g, ' ').trim().replace(SITE_PREFIX, '');
  // Verbs are only dropped next to a "| Prime Video"-style site marker, so "Prime Video: Watch Dogs" survives.
  if (SITE_SUFFIX.test(s)) s = s.replace(SITE_SUFFIX, '').replace(WATCH_PREFIX, '').replace(WATCH_SUFFIX, '');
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
 * then (for episodes) its season and series. Episodes give the series title (else their own) and no year.
 */
export function catalogGuess(entries: readonly Record<string, unknown>[]): ParsedTitle | undefined {
  const [main, ...ancestors] = entries;
  if (!main) return undefined;
  if (/episode/i.test(kind(main))) {
    const series = ancestors.find((e) => /show|series/i.test(kind(e)));
    const parsed = parseTitle(String((series ?? main).title));
    return parsed && { title: parsed.title, episode: true };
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
