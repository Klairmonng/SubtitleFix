import { type Cue, cueAt } from '../core/cues.ts';
import { DEFAULT_LOOK, type Look, layout } from '../shared/look.ts';
import { createHost, keepMounted } from './mount.ts';

const TOAST_MS = 1500;
/** Frames between looks for the player's controls (~4 a second). */
const CONTROLS_EVERY = 15;
/** What a control bar holds; one of these must show for the bar to count as shown. */
const CONTROL_PARTS = 'button, svg, img, input, [role=slider], [role=button], [role=progressbar]';

// Prime's own caption layer.
const HIDE_NATIVE = '.atvwebplayersdk-captions-overlay { display: none !important; }';

/** The biggest video on the page that has media loaded. */
export function mainVideo(): HTMLVideoElement | undefined {
  let best: HTMLVideoElement | undefined;
  let bestArea = 0;
  for (const v of document.querySelectorAll('video')) {
    const r = v.getBoundingClientRect();
    const area = r.width * r.height;
    if (v.readyState > 0 && area > bestArea) {
      best = v;
      bestArea = area;
    }
  }
  return best;
}

/** Shown, counting opacity 0 and visibility: hidden on it or any ancestor (players fade their controls out). */
function shows(el: Element): boolean {
  return el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true } as CheckVisibilityOptions);
}

/** The element holding the video and the player's controls: the fullscreen element, Prime's player, or the video's box. */
function playerOf(video: HTMLVideoElement): Element {
  const fs = document.fullscreenElement;
  if (fs?.contains(video)) return fs;
  const prime = video.closest('#dv-web-player');
  if (prime) return prime;
  const v = video.getBoundingClientRect();
  let root: Element = video;
  for (let el = video.parentElement; el && el !== document.body; el = el.parentElement) {
    const r = el.getBoundingClientRect();
    if (r.width > v.width * 1.1 || r.height > v.height * 1.1) break;
    root = el;
  }
  return root;
}

/**
 * Top of the player's control bar while it shows, as % of the video height above the video's bottom;
 * undefined when no bar shows. A bar: a wide box in the bottom half that shows, with a visible button,
 * slider or icon in it.
 */
function controlsTop(video: HTMLVideoElement): { pct: number; bar: Element } | undefined {
  const v = video.getBoundingClientRect();
  let top = Infinity;
  let bar: Element | undefined;
  for (const el of playerOf(video).querySelectorAll('*')) {
    if (el.contains(video) || el.tagName === 'SUBFIX-UI') continue;
    const r = el.getBoundingClientRect();
    if (r.width < v.width * 0.5 || r.height < 4 || r.top < v.top + v.height / 2 || r.top >= top) continue;
    if (!shows(el) || ![...el.querySelectorAll(CONTROL_PARTS)].some(shows)) continue;
    top = r.top;
    bar = el;
  }
  return bar && { pct: ((v.bottom - top) / v.height) * 100, bar };
}

const describeEl = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${[...el.classList].map((c) => `.${c}`).join('')}`;

/** Draws cues over the main video, timed to video.currentTime. */
export class Overlay {
  /** Seconds added to every cue (the nudge hotkeys); reset with new cues. */
  offset = 0;
  private cues: Cue[] = [];
  private shown = -1;
  private frame = 0;
  private video?: HTMLVideoElement;
  private look = DEFAULT_LOOK;
  /** Top of the player's controls (% of the video height from its bottom) while they show. */
  private controls?: number;
  /** Logged once, to tune detection on real sites. */
  private barLogged = false;
  private toastTimer = 0;
  private readonly host: HTMLElement;
  private readonly area: HTMLElement;
  private readonly box: HTMLElement;
  private readonly toastBox: HTMLElement;
  private readonly hideStyle = document.createElement('style');

  constructor() {
    const { host, root } = createHost();
    this.host = host;
    host.style.pointerEvents = 'none';
    root.innerHTML = `<style>
      .box { position: absolute; left: 5%; right: 5%; text-align: center; transition: bottom .2s; }
      .line { display: inline; white-space: pre-line; font-family: Arial, sans-serif; line-height: 1.35;
              padding: .05em .3em; text-shadow: 0 0 .15em #000, 0 0 .15em #000;
              box-decoration-break: clone; -webkit-box-decoration-break: clone; }
      .toast { position: absolute; top: 6%; left: 50%; transform: translateX(-50%); padding: 4px 12px; border-radius: 6px;
               background: rgba(0,0,0,.75); color: #fff; font: 16px/1.4 system-ui, Arial, sans-serif; }
      [hidden] { display: none !important; }
    </style><div class="box"><span class="line" hidden></span></div><div class="toast" hidden></div>`;
    this.area = root.querySelector('.box')!;
    this.box = root.querySelector('.line')!;
    this.toastBox = root.querySelector('.toast')!;
    this.hideStyle.textContent = HIDE_NATIVE;
    this.setLook(DEFAULT_LOOK);
  }

  get active(): boolean {
    return this.cues.length > 0;
  }

  setLook(look: Look) {
    this.look = look;
    this.box.style.color = look.textColor;
    this.box.style.background = `rgba(0,0,0,${look.backgroundOpacity / 100})`;
  }

  /** A short note over the video, e.g. "Subtitles +0.3 s". */
  toast(text: string) {
    this.toastBox.textContent = text;
    this.toastBox.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastBox.hidden = true), TOAST_MS);
  }

  setCues(cues: Cue[]) {
    this.cues = cues;
    this.shown = -1;
    this.offset = 0;
    document.head.appendChild(this.hideStyle);
    if (!this.frame) this.tick();
  }

  /** Remove our lines and show Prime's own captions again. */
  clear() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.cues = [];
    this.shown = -1;
    this.box.hidden = true;
    this.toastBox.hidden = true;
    this.host.remove();
    this.hideStyle.remove();
  }

  private tick = () => {
    this.frame = requestAnimationFrame(this.tick);
    if (!this.video?.isConnected || this.frame % 30 === 0) this.video = mainVideo() ?? this.video;
    const v = this.video;
    if (!v) return;
    if (this.frame % CONTROLS_EVERY === 0) {
      const found = this.look.liftAboveControls ? controlsTop(v) : undefined;
      this.controls = found?.pct;
      if (found && !this.barLogged) {
        this.barLogged = true;
        console.log(`[SubFix] Player controls found: ${describeEl(found.bar)}, top at ${found.pct.toFixed(0)}% of the video height`);
      }
    }
    keepMounted(this.host);
    const r = v.getBoundingClientRect();
    Object.assign(this.host.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    const { fontPx, bottomPct } = layout(this.look, r.height, this.controls);
    this.box.style.fontSize = `${fontPx}px`;
    this.area.style.bottom = `${bottomPct}%`;
    const i = cueAt(this.cues, v.currentTime - this.offset);
    if (i !== this.shown) {
      this.shown = i;
      this.box.hidden = i < 0;
      this.box.textContent = i < 0 ? '' : this.cues[i].text;
    }
  };
}
