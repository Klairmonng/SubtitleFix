/** One subtitle line, times in seconds. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** Index of the cue showing at time t, or -1. Cues must be sorted by start. */
export function cueAt(cues: Cue[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // Overlapping cues: walk back to the latest one still showing.
  for (let i = found; i >= 0 && i > found - 5; i--) {
    if (cues[i].end > t) return i;
  }
  return -1;
}

export function formatTime(s: number): string {
  const ms = Math.round(s * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const sec = Math.floor(ms / 1000) % 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${h}:${pad(m)}:${pad(sec)}.${pad(ms % 1000, 3)}`;
}

export function sortCues(cues: Cue[]): Cue[] {
  return cues.filter((c) => c.end > c.start && c.text).sort((a, b) => a.start - b.start);
}
