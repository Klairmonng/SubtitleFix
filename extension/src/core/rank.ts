import type { Candidate, FileId } from '../shared/bg-messages.ts';

/** One `data[]` item of OpenSubtitles' `GET /subtitles` (only the fields used here). */
export interface OsSubtitle {
  attributes: {
    language?: string;
    download_count?: number;
    hearing_impaired?: boolean;
    ai_translated?: boolean;
    machine_translated?: boolean;
    release?: string;
    from_trusted?: boolean;
    feature_details?: { title?: string; movie_name?: string; year?: number; parent_title?: string; season_number?: number; episode_number?: number };
    files?: { file_id: number; file_name?: string }[];
  };
}

/** Source-agnostic subtitle item before ranking. */
export interface RawCandidate {
  fileId: FileId;
  language: string;
  release: string;
  downloads?: number;
  trusted?: boolean;
  hearingImpaired?: boolean;
  titleMatch?: boolean;
  year?: number;
  /** True when downloading draws from a daily quota (ties prefer non-quota sources). */
  quotaLimited?: boolean;
  /** True when translated or hosted by a machine-translation mirror (ranks below human subs in the same language). */
  machineTranslated?: boolean;
}

/** What the user is watching. `languages` most wanted first. With `season` and `number`, an episode of series `title`. */
export interface Wanted {
  title: string;
  year?: number;
  season?: number;
  number?: number;
  languages: string[];
}

/** Release-name tags, as whole words (Prime Video files are AMZN). */
const AMAZON = /(?<![a-z\d])amzn(?![a-z\d])/i;
const STREAMING = /(?<![a-z\d])(web[-. _]?(dl|rip)|nf|dsnp)(?![a-z\d])/i;
const EXPLICIT_CJK_TAG = /(?<![a-z])(?:chs|cht|big5)(?![a-z])/i;
const releaseKey = (language: string, release: string) => `${language.toLowerCase()}|${normalize(release)}`;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Removes title numbers, codecs, resolutions, hashes, years and decimals before extracting episode numbers. */
function stripNonEpisodeNoise(release: string, title?: string): string {
  let s = release.replace(/\.(?:srt|vtt|ass|ssa|sub|txt|mp4|mkv|avi)$/i, '');
  if (title) {
    const clean = title.trim();
    if (clean) {
      const pattern = clean.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(escapeRegex).join('[^\\p{L}\\p{N}]+');
      if (pattern) s = s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu'), ' ');
    }
  }
  return s
    .replace(/\[(?=[^\]]*[a-f])(?=[^\]]*\d)[0-9a-f]{8}\]/gi, ' ')
    .replace(/\b\d{3,4}x\d{3,4}\b/gi, ' ')
    .replace(/\b(?:\d{3,4}[pi]|4k|(?:8|10|12)bit|[xh]\.?26[45]|ddp?\d(?:\.\d)?|aac(?:\d(?:\.\d)?)?|\dch)\b/gi, ' ')
    .replace(/(?<=\d)(?:v\d+|bg|eng?|rus?)(?![a-z\d])/gi, ' ')
    .replace(/(?<!\d)(?:19\d\d|20\d\d)(?!\d)/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\b\d+\.\d+\b/g, ' ');
}

/**
 * False when `release` explicitly identifies a different episode than `(season, number)`
 * (e.g. anime absolute episode `101` mis-indexed as `S01E01`). Releases without contradicting numbers pass.
 */
export function releaseMatchesEpisode(release: string, season: number, number: number, title?: string): boolean {
  if (!release.trim()) return true;
  const s = stripNonEpisodeNoise(release, title);

  const pairs: { s: number; from: number; to: number }[] = [];
  for (const m of s.matchAll(/(?<![a-z\d])s(\d{1,2})\s*[.\-_ ]?\s*e(\d{1,4})(?:\s*[-e._ ]+\s*e?(\d{1,4}))?(?!\d)/gi)) {
    const sn = Number(m[1]);
    const e1 = Number(m[2]);
    const e2 = m[3] ? Number(m[3]) : e1;
    pairs.push({ s: sn, from: Math.min(e1, e2), to: Math.max(e1, e2) });
  }
  for (const m of s.matchAll(/(?<![a-z\d])(\d{1,2})x(\d{1,4})(?!\d)/gi)) {
    pairs.push({ s: Number(m[1]), from: Number(m[2]), to: Number(m[2]) });
  }
  if (pairs.length) return pairs.some((p) => p.s === season && number >= p.from && number <= p.to);

  if (season !== 1) return true;
  const nums: number[] = [];
  for (const m of s.matchAll(/(?:(?<![a-z\d])|(?:e|ep\.?\s*|episode\s*|episodul\s*))(\d{1,4})(?![a-z\d])/gi)) {
    const n = Number(m[1]);
    if (n > 0) nums.push(n);
  }
  return !nums.length || nums.includes(number);
}

/**
 * Scores, deduplicates and sorts candidates from any set of sources on metadata alone.
 * When any item's title matches exactly, items from other titles are dropped. Identical
 * (language, release) pairs keep the non-quota-limited (or higher-ranked) entry.
 */
export function scoreCandidates(items: RawCandidate[], wanted: Wanted): Candidate[] {
  const languages = wanted.languages.map((l) => l.toLowerCase());
  const episode = wanted.season !== undefined && wanted.number !== undefined;
  const wantsChinese = languages.some((l) => l.startsWith('zh'));
  const seenIds = new Set<FileId>();
  const scored: { candidate: Candidate; titleMatch: boolean; hearingImpaired: boolean; quotaLimited: boolean }[] = [];

  for (const item of items) {
    if (seenIds.has(item.fileId)) continue;
    seenIds.add(item.fileId);
    if (episode && !releaseMatchesEpisode(item.release, wanted.season!, wanted.number!, wanted.title)) continue;
    const place = languages.indexOf(item.language.toLowerCase());
    const rank =
      (wanted.year && item.year === wanted.year ? 500 : 0) +
      (place < 0 ? 0 : 100 * (languages.length - place)) +
      (AMAZON.test(item.release) ? 30 : STREAMING.test(item.release) ? 20 : 0) +
      (item.trusted ? 10 : 0) +
      (item.machineTranslated ? -60 : 0) +
      (!wantsChinese && EXPLICIT_CJK_TAG.test(item.release) ? -500 : 0) +
      5 * Math.log10((item.downloads ?? 0) + 1);
    scored.push({
      candidate: { fileId: item.fileId, language: item.language, release: item.release, rank },
      titleMatch: !!item.titleMatch,
      hearingImpaired: !!item.hearingImpaired,
      quotaLimited: !!item.quotaLimited,
    });
  }

  const kept = scored.some((s) => s.titleMatch) ? scored.filter((s) => s.titleMatch) : scored;
  const sourceOf = (id: FileId) => (typeof id === 'number' ? 'os' : id.split(':')[0]);

  // Across different sources, identical (language, release) prefers non-quota-limited copies while keeping the best rank.
  const bestByRelease = new Map<string, (typeof kept)[number]>();
  const deduped: typeof kept = [];
  for (const entry of kept) {
    if (!entry.candidate.release) {
      deduped.push(entry);
      continue;
    }
    const k = releaseKey(entry.candidate.language, entry.candidate.release);
    const prev = bestByRelease.get(k);
    if (!prev || sourceOf(prev.candidate.fileId) === sourceOf(entry.candidate.fileId)) {
      if (!prev) bestByRelease.set(k, entry);
      deduped.push(entry);
      continue;
    }
    const maxRank = Math.max(prev.candidate.rank, entry.candidate.rank);
    const preferEntry = prev.quotaLimited && !entry.quotaLimited ? true : !prev.quotaLimited && entry.quotaLimited ? false : entry.candidate.rank > prev.candidate.rank;
    if (preferEntry) {
      const idx = deduped.indexOf(prev);
      const merged = { ...entry, candidate: { ...entry.candidate, rank: maxRank } };
      deduped[idx] = merged;
      bestByRelease.set(k, merged);
    } else {
      prev.candidate.rank = maxRank;
    }
  }

  deduped.sort(
    (x, y) =>
      y.candidate.rank - x.candidate.rank ||
      Number(x.quotaLimited) - Number(y.quotaLimited) ||
      Number(x.hearingImpaired) - Number(y.hearingImpaired),
  );
  return deduped.map((s) => s.candidate);
}

/**
 * Converts OpenSubtitles REST v1 search results into source-agnostic RawCandidates,
 * dropping machine/AI translations, multi-part uploads, wrong episodes and mismatched series.
 */
export function toRawCandidates(items: OsSubtitle[], wanted: Wanted): RawCandidate[] {
  const title = normalize(wanted.title);
  const episode = wanted.season !== undefined && wanted.number !== undefined;
  const raw: RawCandidate[] = [];
  for (const { attributes: a } of items) {
    const file = a.files?.length === 1 ? a.files[0] : undefined;
    if (!file || a.machine_translated || a.ai_translated) continue;
    const f = a.feature_details ?? {};
    if (episode && ((f.season_number ?? wanted.season) !== wanted.season || (f.episode_number ?? wanted.number) !== wanted.number)) continue;
    const seriesName = f.parent_title?.replace(/\((?:19|20)\d{2}\)\s*$/, '');
    const titleMatch = (episode ? [seriesName] : [f.title, f.movie_name]).some((t) => t && normalize(t) === title);
    if (episode && f.parent_title && !titleMatch) continue;
    raw.push({
      fileId: file.file_id,
      language: a.language ?? '',
      release: a.release || file.file_name || '',
      downloads: a.download_count,
      trusted: a.from_trusted,
      hearingImpaired: a.hearing_impaired,
      titleMatch,
      year: f.year,
      quotaLimited: true,
    });
  }
  return raw;
}

/**
 * Turns OpenSubtitles REST v1 search results into ranked candidates from metadata only.
 */
export function rankCandidates(items: OsSubtitle[], wanted: Wanted): Candidate[] {
  return scoreCandidates(toRawCandidates(items, wanted), wanted);
}

/** Lowercase letters and digits of any script, single spaces, no accents. */
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** True when a release title begins with `wantedTitle` (after optional leading `[group]` tags), followed by year/episode/delimiter. */
export function matchesTitlePrefix(release: string, wantedTitle: string): boolean {
  const normWanted = normalize(wantedTitle);
  if (!normWanted) return false;
  const cleaned = release.replace(/^(?:\[[^\]]*\]|\([^)]*\)|[._\s-])+/g, '');
  const normRelease = normalize(cleaned);
  if (!normRelease.startsWith(normWanted)) return false;
  const rest = normRelease.slice(normWanted.length).trim();
  return /^(?:$|s\d{1,2}\s*e?\d|e\d|ep?\b|\d|us\b|uk\b)/.test(rest);
}
