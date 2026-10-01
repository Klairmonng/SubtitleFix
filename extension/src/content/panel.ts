import type { Track } from '../page/messages.ts';
import { createHost, keepMounted } from './mount.ts';

/** Phase 1 test panel: lists Prime's tracks and loads a subtitle file from disk. */
export class Panel {
  private readonly host: HTMLElement;
  private readonly tracksEl: HTMLElement;
  private readonly logEl: HTMLElement;
  private timer = 0;

  constructor(onRead: (t: Track) => void, onFile: (f: File) => void) {
    const { host, root } = createHost();
    this.host = host;
    Object.assign(host.style, { top: '12px', right: '12px' });
    root.innerHTML = `<style>
      .p { width: 340px; max-height: 70vh; overflow: auto; background: #1b1b1b; color: #eee;
           font: 13px/1.4 Arial, sans-serif; border-radius: 8px; padding: 10px; box-shadow: 0 4px 16px #0008; }
      h1 { font-size: 14px; margin: 0 0 8px; } button, label.f { cursor: pointer; }
      .t { display: flex; justify-content: space-between; gap: 6px; padding: 2px 0; }
      .log { white-space: pre-wrap; font-family: monospace; font-size: 12px; margin-top: 8px; }
      label.f { display: inline-block; background: #2d6cdf; color: #fff; padding: 4px 8px; border-radius: 4px; }
      input { display: none; }
    </style><div class="p">
      <h1>SubFix · Phase 1 test</h1>
      <label class="f">Load subtitle file…<input type="file" accept=".srt,.vtt,.ttml,.dfxp,.xml"></label>
      <div class="tracks">No subtitle tracks seen yet. Start playing a title.</div>
      <div class="log"></div>
    </div>`;
    this.tracksEl = root.querySelector('.tracks')!;
    this.logEl = root.querySelector('.log')!;
    const input = root.querySelector('input')!;
    input.addEventListener('change', () => {
      if (input.files?.[0]) onFile(input.files[0]);
      input.value = '';
    });
    this.tracksEl.addEventListener('click', (e) => {
      const i = (e.target as HTMLElement).dataset.i;
      if (i !== undefined) onRead(this.tracks[+i]);
    });
  }

  private tracks: Track[] = [];

  setTracks(tracks: Track[]) {
    this.tracks = tracks;
    this.tracksEl.replaceChildren(
      ...tracks.map((t, i) => {
        const row = document.createElement('div');
        row.className = 't';
        row.textContent = `${t.name} · ${t.kind} · ${t.format}`;
        const b = document.createElement('button');
        b.textContent = 'Read';
        b.dataset.i = String(i);
        row.append(b);
        return row;
      }),
    );
  }

  log(line: string) {
    this.logEl.textContent = `${line}\n${this.logEl.textContent}`;
  }

  toggle() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = 0;
      this.host.remove();
    } else {
      keepMounted(this.host);
      this.timer = window.setInterval(() => keepMounted(this.host), 500);
    }
  }
}
