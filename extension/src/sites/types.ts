/** What a site adapter provides. Each site has a page-world part (page.ts) and a content-script part (content.ts). */
import type { Track } from '../page/messages.ts';

export interface TitleGuess {
  title: string;
  year?: number;
  /** A series episode (`title` is the series'). */
  episode?: boolean;
  /** The episode's season and number, when known: an episode search needs both. */
  season?: number;
  number?: number;
}

/** What one network response says. */
export interface Sniffed {
  /** The subtitle tracks the player lists for the video. */
  tracks?: Track[];
  /** What is playing. */
  title?: TitleGuess;
  /** URL of the listed track the player is showing, when the default (the player fetches a listed track's URL path) can't tell. */
  used?: string;
  /** Logged to the console as `[SubFix] <note>`, to tune the adapter on the real site. */
  note?: string;
  /** False while an initial track scan is still running; true once it finishes. */
  ready?: boolean;
}

/**
 * Page world, at document_start: finds the site's subtitle tracks and title in the player's own
 * network responses (fetch and XHR are wrapped). No DOM or window use, so it is unit-testable in Node.
 */
export interface Sniffer {
  /** Response URLs worth reading. */
  wants(url: string): boolean;
  /** Reads one wanted response body (text; JSON responses arrive as JSON text). */
  read(url: string, body: string): Sniffed | undefined;
  /** Subtitle text (SRT, WebVTT or TTML) of a listed track, e.g. joining HLS segments. Default: fetch `track.url`. */
  load?(track: Track, fetchText: (url: string) => Promise<string>): Promise<string>;
  /**
   * Page world only, called once at document_start: for what network responses don't show, e.g. a page global,
   * JSON.parse of decrypted data, or the page's own text tracks. May use window and the DOM.
   */
  start?(report: (found: Sniffed) => void): void;
}

/** Content-script world: the site's page. */
export interface Site {
  /** Shown on the card and in logs, e.g. "Prime Video". */
  name: string;
  /** Hide (true) or show again (false) the site's own captions while ours are on. */
  hideCaptions(hide: boolean): void;
  /** Best guess of what is playing; `sniffed` is the latest title the page-world sniffer read. */
  guessTitle(sniffed?: TitleGuess): TitleGuess | undefined;
}
