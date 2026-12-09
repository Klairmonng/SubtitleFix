/**
 * Which frame of a tab gets SubFix on a toolbar click: the one holding the main video. chooseTarget is pure;
 * probeFrame and showNotice are injected into the page (scripting.executeScript), so they use nothing outside themselves.
 */
import { HOSTS } from '../sites/hosts.ts';

/** A frame of another origin that looks like a video player: it may go fullscreen. */
export interface PlayerFrame {
  origin: string;
  width: number;
  height: number;
}

/** What probeFrame reports about one frame. */
export interface FrameInfo {
  origin: string;
  /** SubFix's content script already runs in this document. */
  loaded: boolean;
  /** Area (CSS px²) of the largest video with media loaded; 0 if none. */
  video: number;
  /** Area of the largest video element, loaded or not. */
  anyVideo: number;
  /** Its child frames that look like players. */
  players: PlayerFrame[];
}

export type Frame = FrameInfo & { frameId: number };

/** Where the card goes, or the origin to ask access to first (a player frame SubFix can't reach yet). */
export type Target = { frameId: number } | { ask: string };

/** Smaller frames are ads or thumbnails, not the film. */
const MIN_PLAYER = { width: 320, height: 180 };

function largest<T>(items: T[], size: (t: T) => number): T | undefined {
  let best: T | undefined;
  for (const t of items) if (size(t) > 0 && (!best || size(t) > size(best))) best = t;
  return best;
}

/**
 * The frame with the largest loaded video, else the largest video, else the top frame. A player frame SubFix
 * can't reach and that is larger than any video it can see is asked for instead, unless `ask` is off or its
 * origin is in `skip` (refused, or granted and still out of reach).
 */
export function chooseTarget(frames: Frame[], ask = true, skip: readonly string[] = []): Target {
  // Player frames are child frames: one from the page's own origin may be out of reach too (Firefox's activeTab).
  const reachable = new Set(frames.filter((f) => f.frameId !== 0).map((f) => f.origin));
  const shown = Math.max(0, ...frames.map((f) => f.anyVideo));
  const blocked = largest(
    frames.flatMap((f) => f.players).filter((p) => !reachable.has(p.origin) && !skip.includes(p.origin)),
    (p) => (p.width >= MIN_PLAYER.width && p.height >= MIN_PLAYER.height ? p.width * p.height : 0),
  );
  if (ask && blocked && blocked.width * blocked.height > shown) return { ask: blocked.origin };
  const frame = largest(frames, (f) => f.video) ?? largest(frames, (f) => f.anyVideo);
  return { frameId: frame?.frameId ?? 0 };
}

/** Whether a page's origin is a site with its own adapter: its scripts are declared, and other frames are never asked for. */
export function hasAdapter(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return Object.values(HOSTS).some((h) => h.test(host));
  } catch {
    return false; // an opaque origin ("null")
  }
}

/** The host permission pattern for an origin (any port). */
export function originPattern(origin: string): string {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}

/** Host name without "www.", for the notice. */
export const siteName = (origin: string) => new URL(origin).hostname.replace(/^www\./, '');

/**
 * Runs in each frame (content-script world): reports its videos and player frames, removes a notice shown by
 * an earlier click, and keeps the tab's title for the generic site's title guess.
 */
export function probeFrame(tabTitle: string): FrameInfo {
  const g = globalThis as { subfixContent?: () => boolean; subfixTabTitle?: string };
  g.subfixTabTitle = tabTitle;
  document.querySelector('subfix-notice')?.remove();
  const size = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  };
  let video = 0;
  let anyVideo = 0;
  for (const v of document.querySelectorAll('video')) {
    const { width, height } = size(v);
    anyVideo = Math.max(anyVideo, width * height);
    if (v.readyState > 0) video = Math.max(video, width * height);
  }
  const players: PlayerFrame[] = [];
  for (const f of document.querySelectorAll('iframe')) {
    const fullscreen = ['allowfullscreen', 'webkitallowfullscreen', 'mozallowfullscreen'].some((a) => f.hasAttribute(a));
    if (!fullscreen && !/fullscreen/.test(f.getAttribute('allow') ?? '')) continue;
    let origin: string;
    try {
      origin = new URL(f.src).origin;
    } catch {
      continue;
    }
    if (/^https?:/.test(origin)) players.push({ origin, ...size(f) });
  }
  return { origin: location.origin, loaded: g.subfixContent?.() === true, video, anyVideo, players };
}

/** Runs in the top frame: says the video plays in a frame from `site`, which SubFix may read after the next click. */
export function showNotice(site: string) {
  document.querySelector('subfix-notice')?.remove();
  const host = document.createElement('subfix-notice');
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 12px; right: 12px;';
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'keydown', 'keyup']) {
    host.addEventListener(type, (e) => e.stopPropagation());
  }
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    .card { width: 300px; box-sizing: border-box; padding: 10px 12px 12px 14px; border-radius: 10px; background: #1c1c1e;
            color: #eee; font: 13px/1.45 system-ui, Arial, sans-serif; box-shadow: 0 6px 24px #000a; }
    .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
    .brand { font-weight: 600; color: #fff; }
    .x { background: none; border: 0; color: #aaa; font: 22px/1 Arial, sans-serif; cursor: pointer; padding: 0 2px; }
    .text { color: #fff; font-size: 15px; margin: 0 0 6px; } .detail { color: #aaa; font-size: 12px; margin: 0; }
  </style><div class="card"><div class="head"><span class="brand">SubFix</span><button class="x" title="Close">×</button></div>
  <p class="text"></p><p class="detail"></p></div>`;
  root.querySelector('.text')!.textContent = `Allow SubFix on ${site}?`;
  root.querySelector('.detail')!.textContent =
    `This video plays from ${site}. Click the SubFix icon again and allow access to show subtitles on it.`;
  root.querySelector('.x')!.addEventListener('click', () => host.remove());
  document.documentElement.appendChild(host);
}
