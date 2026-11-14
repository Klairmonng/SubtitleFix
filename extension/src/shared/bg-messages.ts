/** Requests from content script / options page to the background (chrome.runtime.sendMessage). */

/** Identifier for a subtitle file across sources (number for OpenSubtitles REST v1, prefixed string for others). */
export type FileId = number | string;

/** One subtitle file found by any source, from search metadata only (nothing downloaded). */
export interface Candidate {
  fileId: FileId;
  /** OpenSubtitles language code, e.g. 'en'. */
  language: string;
  /** Release name, e.g. 'Fall.2022.1080p.AMZN.WEB-DL'. */
  release: string;
  /** Higher = more likely to fit; candidates come sorted by this. */
  rank: number;
}

export type BgRequest =
  /** With `season` and `number`: that episode of series `title`. */
  | { type: 'search'; title: string; year?: number; season?: number; number?: number; languages: string[] }
  | { type: 'download'; fileId: FileId }
  | { type: 'login'; username: string; password: string }
  /** Content scripts can't open the options page themselves. No response. */
  | { type: 'open-options' };

export type SearchResponse = { ok: true; candidates: Candidate[] } | { ok: false; error: string };
/** `quota` is true when the daily download limit is used up. */
export type DownloadResponse =
  | { ok: true; text: string; remaining?: number }
  | { ok: false; error: string; quota?: boolean };
export type LoginResponse = { ok: true; allowedDownloads?: number } | { ok: false; error: string };
