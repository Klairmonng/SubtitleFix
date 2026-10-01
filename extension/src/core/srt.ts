import { type Cue, sortCues } from './cues.ts';

const TIMING = /(\d+):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/;
const VTT_SHORT = /(?:^|\s)(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(\d{2}):(\d{2})\.(\d{3})/;

function secs(h: string, m: string, s: string, frac: string): number {
  return +h * 3600 + +m * 60 + +s + +frac.padEnd(3, '0') / 1000;
}

/** Parse SRT or WebVTT text. Markup tags are stripped. */
export function parseSrt(text: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    let start: number;
    let end: number;
    const long = TIMING.exec(lines[i]);
    if (long) {
      start = secs(long[1], long[2], long[3], long[4]);
      end = secs(long[5], long[6], long[7], long[8]);
    } else {
      const short = VTT_SHORT.exec(lines[i]);
      if (!short) continue;
      start = secs('0', short[1], short[2], short[3]);
      end = secs('0', short[4], short[5], short[6]);
    }
    const body = lines
      .slice(i + 1)
      .map((l) => l.replace(/<[^>]*>|\{\\[^}]*\}/g, '').trim())
      .filter(Boolean)
      .join('\n');
    cues.push({ start, end, text: body });
  }
  return sortCues(cues);
}
