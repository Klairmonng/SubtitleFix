import type { Candidate } from '../shared/bg-messages.ts';

/** One `data[]` item of OpenSubtitles' `GET /subtitles` (only the fields used here). */
export interface OsSubtitle {
  attributes: {
    language?: string;
    download_count?: number;
    hearing_impaired?: boolean;
    ai_translated?: boolean;
    machine_translated?: boolean;
    fps?: number;
    release?: string;
    from_trusted?: boolean;
    feature_details?: { title?: string; movie_name?: string; year?: number };
    files?: { file_id: number; file_name?: string }[];
  };
}

/** What the user is watching. `languages` most wanted first. */
export interface Wanted {
  title: string;
  year?: number;
  languages: string[];
}

/** Release-name tags, as whole words (Prime Video files are AMZN). */
const AMAZON = /(?<![a-z\d])amzn(?![a-z\d])/i;
const STREAMING = /(?<![a-z\d])(web[-. _]?(dl|rip)|nf|dsnp)(?![a-z\d])/i;

/**
 * Turns search results into candidates, best first. Points (metadata only, nothing downloaded):
 * exact title 1000, +500 when the year matches too; 100 per language place from the end of the
 * list (first language highest); release tag AMZN 30, WEB-DL/WEBRip/NF/DSNP 20; trusted uploader 10;
 * 5 per tenfold downloads (log scale). So title beats language beats the rest.
 * Machine/AI translations and multi-part uploads (each file covers only part of the film) are left
 * out, and every file appears once.
 */
export function rankCandidates(items: OsSubtitle[], wanted: Wanted): Candidate[] {
  const title = normalize(wanted.title);
  const languages = wanted.languages.map((l) => l.toLowerCase());
  const seen = new Set<number>();
  const out: Candidate[] = [];
  for (const { attributes: a } of items) {
    const file = a.files?.length === 1 ? a.files[0] : undefined;
    if (!file || seen.has(file.file_id) || a.machine_translated || a.ai_translated) continue;
    seen.add(file.file_id);

    const f = a.feature_details ?? {};
    const titleMatch = [f.title, f.movie_name].some((t) => t && normalize(t) === title);
    const language = a.language ?? '';
    const place = languages.indexOf(language.toLowerCase());
    const release = a.release || file.file_name || '';
    const downloads = a.download_count ?? 0;
    const rank =
      (titleMatch ? 1000 + (wanted.year && f.year === wanted.year ? 500 : 0) : 0) +
      (place < 0 ? 0 : 100 * (languages.length - place)) +
      (AMAZON.test(release) ? 30 : STREAMING.test(release) ? 20 : 0) +
      (a.from_trusted ? 10 : 0) +
      5 * Math.log10(downloads + 1);
    out.push({
      fileId: file.file_id,
      language,
      release,
      fps: a.fps || undefined,
      downloads,
      hearingImpaired: !!a.hearing_impaired,
      rank,
    });
  }
  return out.sort((x, y) => y.rank - x.rank);
}

/** Lowercase letters and digits of any script, single spaces, no accents. */
function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
