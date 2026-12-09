import { type Cue, sortCues } from './cues.ts';
import { type XmlElement, findFirst, parseXml } from './xml.ts';

interface Rates {
  frameRate: number;
  subFrameRate: number;
  tickRate: number;
}

function rates(tt: XmlElement): Rates {
  const base = parseFloat(tt.attrs.frameRate) || 30;
  const [num, den] = (tt.attrs.frameRateMultiplier ?? '1 1').split(/\s+/).map(Number);
  const frameRate = base * ((num || 1) / (den || 1));
  const subFrameRate = parseFloat(tt.attrs.subFrameRate) || 1;
  const tickRate = parseFloat(tt.attrs.tickRate) || (tt.attrs.frameRate ? frameRate * subFrameRate : 1);
  return { frameRate, subFrameRate, tickRate };
}

/** TTML time expression in seconds, or undefined. */
export function parseTtmlTime(v: string | undefined, r: Rates): number | undefined {
  if (!v) return undefined;
  v = v.trim();
  const clock = /^(\d+):(\d{2}):(\d{2})(?:(\.\d+)|:(\d+)(?:\.(\d+))?)?$/.exec(v);
  if (clock) {
    const [, h, m, s, frac, frames, sub] = clock;
    let t = +h * 3600 + +m * 60 + +s;
    if (frac) t += +frac;
    if (frames) t += (+frames + (sub ? +sub / r.subFrameRate : 0)) / r.frameRate;
    return t;
  }
  const offset = /^(\d+(?:\.\d+)?)(h|ms|m|s|f|t)$/.exec(v);
  if (offset) {
    const n = +offset[1];
    switch (offset[2]) {
      case 'h': return n * 3600;
      case 'm': return n * 60;
      case 's': return n;
      case 'ms': return n / 1000;
      case 'f': return n / r.frameRate;
      case 't': return n / r.tickRate;
    }
  }
  return undefined;
}

function textOf(el: XmlElement): string {
  let out = '';
  for (const c of el.children) {
    if (typeof c === 'string') out += c.replace(/\s+/g, ' ');
    else if (c.name === 'br') out += '\n';
    else if (c.name !== 'metadata') out += textOf(c);
  }
  return out;
}

/** Parse TTML / DFXP into cues. Child times are relative to the parent's begin. */
export function parseTtml(xml: string): Cue[] {
  const doc = parseXml(xml);
  const tt = findFirst(doc, 'tt');
  const body = tt && findFirst(tt, 'body');
  if (!tt || !body) throw new Error('Not a TTML document');
  const r = rates(tt);
  const cues: Cue[] = [];

  const walk = (el: XmlElement, offset: number) => {
    const begin = offset + (parseTtmlTime(el.attrs.begin, r) ?? 0);
    if (el.name === 'p') {
      const endRel = parseTtmlTime(el.attrs.end, r);
      const dur = parseTtmlTime(el.attrs.dur, r);
      const end = endRel !== undefined ? offset + endRel : dur !== undefined ? begin + dur : undefined;
      const text = textOf(el).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
      if (end !== undefined) cues.push({ start: begin, end, text });
      return;
    }
    for (const c of el.children) if (typeof c !== 'string') walk(c, begin);
  };
  walk(body, 0);
  return sortCues(cues);
}
