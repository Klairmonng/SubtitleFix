import { type Cue, cueAt } from '../core/cues.ts';
import { createHost, keepMounted } from './mount.ts';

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
  private cues: Cue[] = [];
  private shown = -1;
  private frame = 0;
  private video?: HTMLVideoElement;
  private readonly host: HTMLElement;
  private readonly box: HTMLElement;
  private readonly hideStyle = document.createElement('style');

  constructor() {
    const { host, root } = createHost();
    this.host = host;
    host.style.pointerEvents = 'none';
    root.innerHTML = `<style>
      .box { position: absolute; left: 5%; right: 5%; bottom: 8%; text-align: center; }
      .line { display: inline; white-space: pre-line; color: #fff; background: rgba(0,0,0,.6);
              font-family: Arial, sans-serif; line-height: 1.35; padding: .05em .3em;
              box-decoration-break: clone; -webkit-box-decoration-break: clone; }
      .line[hidden] { display: none; }
    </style><div class="box"><span class="line" hidden></span></div>`;
    this.box = root.querySelector('.line')!;
    this.hideStyle.textContent = HIDE_NATIVE;
  }

  setCues(cues: Cue[]) {
    this.cues = cues;
    this.shown = -1;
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
    this.box.style.fontSize = `${Math.max(14, r.height * 0.045)}px`;
    const i = cueAt(this.cues, v.currentTime);
    if (i !== this.shown) {
      this.shown = i;
      this.box.hidden = i < 0;
      this.box.textContent = i < 0 ? '' : this.cues[i].text;
    }
  };
}
