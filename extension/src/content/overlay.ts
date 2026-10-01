import { type Cue, cueAt } from '../core/cues.ts';
import { DEFAULT_LOOK, type Look, layout } from '../shared/look.ts';
import { createHost, keepMounted } from './mount.ts';

/** Prime shows its controls for a few seconds after the mouse moves. */
const CONTROLS_MS = 3000;
const TOAST_MS = 1500;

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

/** Draws cues over the main video, timed to video.currentTime. */
export class Overlay {
  /** Seconds added to every cue (the nudge hotkeys); reset with new cues. */
  offset = 0;
  private cues: Cue[] = [];
  private shown = -1;
  private frame = 0;
  private video?: HTMLVideoElement;
  private look = DEFAULT_LOOK;
  private lastPointer = -Infinity;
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
    window.addEventListener('pointermove', () => (this.lastPointer = performance.now()), { capture: true, passive: true });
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
    keepMounted(this.host);
    const r = v.getBoundingClientRect();
    Object.assign(this.host.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    const controls = v.paused || performance.now() - this.lastPointer < CONTROLS_MS;
    const { fontPx, bottomPct } = layout(this.look, r.height, controls);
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
