import { type Cue, formatTime } from '../core/cues.ts';
import { NATIVE_CAPTIONS, mainVideo } from './overlay.ts';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Phase 1 diagnostic: when Prime shows a caption line, find the same line in the
 * tracks we read and log video.currentTime minus that cue's start. Near 0 means
 * cues map straight onto video.currentTime. Uses the site's text only to match.
 */
export function startTimingCheck(refCues: () => Cue[], log: (line: string) => void) {
  let last = '';
  setInterval(() => {
    const el = document.querySelector(NATIVE_CAPTIONS);
    const text = norm(el?.textContent ?? '');
    if (text === last) return;
    last = text;
    const v = mainVideo();
    if (text.length < 10 || !v) return;
    const now = v.currentTime;
    let best: Cue | undefined;
    for (const c of refCues()) {
      if (norm(c.text) === text && (!best || Math.abs(now - c.start) < Math.abs(now - best.start))) best = c;
    }
    if (!best) return;
    const offset = now - best.start;
    log(`Timing check: Prime showed a line at video time ${formatTime(now)}, track cue starts ${formatTime(best.start)}, offset ${offset >= 0 ? '+' : ''}${offset.toFixed(2)} s`);
  }, 100);
}
