/**
 * Seeded generator of realistic subtitle films and of "wrong" candidate files with known ground truth.
 *
 * Everything here is pure and deterministic: the same seed always gives the same output, so a failing
 * sync test can be reproduced and tuned against. No real subtitle text is used (see fixtures/README.md);
 * the films are synthetic but follow real cue statistics: cues of 1-6.5 s whose length follows the text
 * length, quick back-and-forth inside scenes, 3-90 s between scenes, and the odd 40-200 s silence.
 *
 * Time conventions
 *   reference time  the timeline of the reference file (the one that is correct for the video)
 *   film time       reference time after cuts (a different cut of the film)
 *   candidate time  film time / ratio + offset, which is what the candidate file contains
 * So a variant with `ratio` r and `offset` o follows  t_cand = (t_ref + shift) / r + o,  where `shift` is
 * the net length of footage inserted (+) or removed (-) before that point. The engine's Piece maps back:
 * t_ref = t_cand * r + (-o * r - shift).
 */
import type { Cue } from '../src/core/cues.ts';
import type { Piece } from '../src/core/sync.ts';

// ---------------------------------------------------------------------------------------------------
// Seeded PRNG
// ---------------------------------------------------------------------------------------------------

export class Rng {
  readonly seed: number;
  private a: number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.a = this.seed;
  }

  /** Uniform in [0, 1). mulberry32. */
  next(): number {
    this.a = (this.a + 0x6d2b79f5) >>> 0;
    let t = this.a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }

  /** Integer in [lo, hi], both inclusive. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Standard normal (Box-Muller). */
  normal(): number {
    const u = 1 - this.next();
    const v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  logNormal(median: number, sigma: number): number {
    return median * Math.exp(sigma * this.normal());
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }

  /** Independent stream derived from this seed and a tag. Does not consume this stream. */
  fork(tag: string): Rng {
    let h = (0x811c9dc5 ^ this.seed) >>> 0;
    for (let i = 0; i < tag.length; i++) {
      h ^= tag.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return new Rng(h);
  }
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Round to milliseconds, like a subtitle file does. */
const ms = (t: number) => Math.round(t * 1000) / 1000;

// ---------------------------------------------------------------------------------------------------
// Pseudo-languages. Text is gibberish with a per-language syllable inventory, so two "translations" of
// the same cue share almost nothing except the character names, like real subtitle files.
// ---------------------------------------------------------------------------------------------------

export type Lang = 'en' | 'nl' | 'fr' | 'es';

const LANGS: Record<Lang, { onsets: string[]; vowels: string[]; codas: string[]; short: string[] }> = {
  en: {
    onsets: ['b', 'br', 'c', 'd', 'dr', 'f', 'g', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'r', 's', 'st', 't', 'th', 'w', 'sh', 'ch', ''],
    vowels: ['a', 'e', 'i', 'o', 'u', 'ea', 'oo', 'ou', 'ai'],
    codas: ['', '', 'n', 'r', 's', 't', 'nd', 'st', 'll', 'ck', 'ng'],
    short: ['the', 'a', 'I', 'you', 'it', 'is', 'to', 'of', 'in', 'no', 'we', 'he', 'and', 'that'],
  },
  nl: {
    onsets: ['b', 'd', 'g', 'h', 'k', 'l', 'm', 'n', 'p', 'r', 's', 'sch', 't', 'v', 'w', 'z', 'vr', 'br', 'kl'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'aa', 'ee', 'oo', 'ui', 'ij', 'ou', 'eu'],
    codas: ['', 'n', 'r', 't', 'k', 'ng', 'st', 'cht', 'nd', 'l'],
    short: ['de', 'het', 'een', 'ik', 'je', 'we', 'is', 'en', 'dat', 'niet', 'ja', 'nee', 'van'],
  },
  fr: {
    onsets: ['b', 'c', 'd', 'f', 'g', 'j', 'l', 'm', 'n', 'p', 'qu', 'r', 's', 't', 'v', 'ch', 'pr', 'tr'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'é', 'ou', 'au', 'eu', 'ai', 'oi'],
    codas: ['', '', 'n', 'r', 's', 't', 'l', 'x', 'nt'],
    short: ['le', 'la', 'un', 'je', 'tu', 'il', 'on', 'et', 'de', 'ne', 'pas', 'oui', 'que'],
  },
  es: {
    onsets: ['b', 'c', 'd', 'f', 'g', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'z', 'll', 'ñ', 'br', 'tr', 'ch'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'ia', 'ue', 'io'],
    codas: ['', '', '', 'n', 's', 'r', 'l', 'z'],
    short: ['el', 'la', 'un', 'yo', 'tú', 'es', 'y', 'no', 'sí', 'de', 'que', 'en', 'lo'],
  },
};

/** Character names are the one thing that survives translation. */
const NAMES = ['Mara', 'Teun', 'Ilse', 'Bram', 'Josi', 'Dante', 'Kovac', 'Ruben'];

function makeWord(rng: Rng, lang: Lang): string {
  const L = LANGS[lang];
  if (rng.chance(0.3)) return rng.pick(L.short);
  const syllables = rng.pick([1, 1, 1, 1, 2, 2, 2, 3]);
  let w = '';
  for (let i = 0; i < syllables; i++) w += rng.pick(L.onsets) + rng.pick(L.vowels) + rng.pick(L.codas);
  return w;
}

function makeSentence(rng: Rng, lang: Lang, targetChars: number, names: readonly string[] = []): string {
  const words: string[] = [];
  let len = 0;
  while (len < targetChars || words.length < 1) {
    const w = rng.chance(0.06) ? rng.pick(NAMES) : makeWord(rng, lang);
    words.push(w);
    len += w.length + 1;
  }
  for (const n of names) words[rng.int(0, words.length - 1)] = n;
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  const r = rng.next();
  return words.join(' ') + (r < 0.62 ? '.' : r < 0.78 ? '?' : r < 0.9 ? '!' : '...');
}

/** One or two lines of subtitle text. `chars` is the approximate length. */
function makeText(rng: Rng, lang: Lang, opts: { chars?: number; names?: string[] } = {}): string {
  const target = opts.chars ?? clamp(Math.round(rng.logNormal(30, 0.55)), 5, 86);
  if (opts.chars === undefined && target > 14 && rng.chance(0.1)) {
    return `- ${makeSentence(rng, lang, target * 0.45)}\n- ${makeSentence(rng, lang, target * 0.45)}`;
  }
  const s = makeSentence(rng, lang, target, opts.names);
  if (s.length <= 38) return s;
  // Break at the space nearest the middle, as subtitle editors do.
  let best = -1;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === ' ' && (best < 0 || Math.abs(i - s.length / 2) < Math.abs(best - s.length / 2))) best = i;
  }
  return best < 0 ? s : `${s.slice(0, best)}\n${s.slice(best + 1)}`;
}

const SDH_PHRASES = [
  '[music playing]', '[tense music]', '(door slams)', '[footsteps approaching]', '(sighs)', '[engine roaring]',
  '[indistinct chatter]', '♪ ♪', '[explosion in distance]', '[wind howling]', '(phone buzzing)', '[crowd murmuring]',
  '[glass shatters]', '(laughs)', '[dramatic music swells]', '(gunshot)',
];

// ---------------------------------------------------------------------------------------------------
// Synthetic films
// ---------------------------------------------------------------------------------------------------

interface FilmOptions {
  /** Running time in seconds. Default 6000 (100 min). */
  duration?: number;
  lang?: Lang;
}

function textDuration(rng: Rng, text: string): number {
  const chars = text.replace(/\s+/g, '').length;
  return clamp(chars / rng.range(11, 17.5) + 0.2, 1, 6.5);
}

/**
 * Cues for a stretch of footage [from, to): dialogue scenes, sparse scenes and silences.
 * `leadIn` is the silent time before the first cue.
 */
function generateScenes(rng: Rng, lang: Lang, from: number, to: number, leadIn: [number, number]): Cue[] {
  const out: Cue[] = [];
  let t = from + rng.range(leadIn[0], leadIn[1]);
  while (t < to - 1.5) {
    const kind = rng.next();
    if (kind < 0.12 && out.length) {
      t += rng.range(40, 200); // action, music, landscape
      continue;
    }
    const sparse = kind < 0.35;
    const n = sparse ? rng.int(1, 4) : Math.min(60, 4 + Math.round(rng.logNormal(9, 0.7)));
    for (let i = 0; i < n && t < to - 1.5; i++) {
      const text = makeText(rng, lang);
      const dur = textDuration(rng, text);
      if (t + dur > to) break;
      out.push({ start: ms(t), end: ms(t + dur), text });
      let gap: number;
      if (sparse) gap = rng.logNormal(4, 0.6);
      else if (rng.chance(0.08)) gap = rng.range(2, 8); // a pause in the conversation
      else if (rng.chance(0.1)) gap = rng.range(0.04, 0.1); // chained lines
      else gap = clamp(rng.logNormal(0.5, 0.7), 0.1, 5);
      t += dur + gap;
    }
    t += clamp(rng.logNormal(9, 0.9), 2.5, 90); // between scenes
  }
  return out;
}

/** A synthetic feature film's subtitles: ~1000 cues for 100 minutes. Cues end at 96 % of the running time (credits). */
export function generateFilm(seed: number, opts: FilmOptions = {}): Cue[] {
  const duration = opts.duration ?? 6000;
  const rng = new Rng(seed).fork('film');
  return generateScenes(rng, opts.lang ?? 'en', 0, duration * 0.96, [25, 110]);
}

/** Add SDH-style cues ("[music playing]") in the gaps of a reference. Rate is the target share of extra cues. */
function addSdhCues(reference: Cue[], rng: Rng, rate: number): Cue[] {
  const slots: { from: number; to: number }[] = [];
  for (let i = 0; i + 1 < reference.length; i++) {
    const from = reference[i].end + 0.3;
    const to = reference[i + 1].start - 0.3;
    if (to - from >= 2.2) slots.push({ from, to });
  }
  const p = slots.length ? clamp((rate * reference.length) / slots.length, 0, 1) : 0;
  const extra: Cue[] = [];
  for (const s of slots) {
    if (!rng.chance(p)) continue;
    const dur = Math.min(rng.range(1.2, 3.5), s.to - s.from);
    const start = rng.range(s.from, s.to - dur);
    const phrase = rng.pick(SDH_PHRASES);
    extra.push({ start: ms(start), end: ms(start + dur), text: rng.chance(0.4) ? phrase.toUpperCase() : phrase });
  }
  return [...reference, ...extra].sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------------------------------
// Variants
// ---------------------------------------------------------------------------------------------------

/** Frame rates that really get mixed up between releases. */
const FPS = { '23.976': 24000 / 1001, '24': 24, '25': 25, '29.97': 30000 / 1001 } as const;
type FpsName = keyof typeof FPS;
export const FPS_NAMES = Object.keys(FPS) as FpsName[];
/** Ratio for a candidate made for `cand` fps against a reference for `ref` fps: t_cand = t_ref / ratio. */
export const fpsRatio = (cand: FpsName, ref: FpsName): number => FPS[cand] / FPS[ref];

/**
 * A different cut of the film, in reference time. `remove`: the candidate lacks `remove` seconds of the
 * reference starting at `at`. `insert`: the candidate has `insert` seconds of extra footage at `at`
 * (`fill`: it also has subtitle cues for it, default true).
 */
interface Cut {
  at: number;
  remove?: number;
  insert?: number;
  fill?: boolean;
}

interface VariantSpec {
  /** t_cand = t_film / ratio. Default 1. */
  ratio?: number;
  /** Seconds added last. Default 0. */
  offset?: number;
  cuts?: Cut[];
  /** Share of candidate cues removed. */
  dropRate?: number;
  /** Share of cues split in two / pairs of neighbours merged. */
  splitRate?: number;
  mergeRate?: number;
  /** Max absolute random error added to every cue start and end, seconds. */
  jitter?: number;
  /** Extra SDH-like cues added to the REFERENCE, as a share of its length. */
  sdhRate?: number;
  /** A different translation of the same film. */
  translate?: { lang: Lang };
  /** Language for text made for inserted footage. Default 'en'. */
  lang?: Lang;
}

export interface Variant {
  /** Human-readable parameters, for failure messages. */
  label: string;
  spec: VariantSpec;
  /** The reference the engine is given (the input plus SDH extras, if any). */
  reference: Cue[];
  candidate: Cue[];
  /**
   * Per candidate cue: the reference time its start should be retimed to, or null when the cue is in
   * footage the reference does not have (inserted footage) and so cannot be checked.
   */
  truth: (number | null)[];
  /** The exact mapping in the engine's format. */
  truePieces: Piece[];
  /** The cuts as applied (positions are reference time). */
  cuts: Cut[];
}

interface Item {
  start: number; // film time
  end: number;
  text: string;
  truth: number | null; // reference start of the cue this came from
  tdur: number; // reference duration of that cue
}

interface Seg {
  refFrom: number;
  refTo: number;
  shift: number;
}

function buildSegments(cuts: Cut[]): { segs: Seg[]; extras: { filmFrom: number; filmTo: number; fill: boolean }[] } {
  const segs: Seg[] = [];
  const extras: { filmFrom: number; filmTo: number; fill: boolean }[] = [];
  let cursor = 0;
  let shift = 0;
  for (const c of cuts) {
    if (c.remove && c.insert) throw new Error('A cut either removes or inserts, not both');
    if (c.at < cursor) throw new Error(`Cuts overlap: cut at ${c.at} starts before ${cursor}`);
    segs.push({ refFrom: cursor, refTo: c.at, shift });
    if (c.remove) {
      cursor = c.at + c.remove;
      shift -= c.remove;
    } else if (c.insert) {
      extras.push({ filmFrom: c.at + shift, filmTo: c.at + shift + c.insert, fill: c.fill ?? true });
      shift += c.insert;
      cursor = c.at;
    }
  }
  segs.push({ refFrom: cursor, refTo: Infinity, shift });
  return { segs, extras };
}

function translateText(rng: Rng, text: string, lang: Lang): string {
  const names = NAMES.filter((n) => text.includes(n));
  const chars = text.replace(/\s+/g, '').length;
  return makeText(rng, lang, { chars: Math.max(5, Math.round(chars * rng.range(0.85, 1.3))), names });
}

function translateItems(items: Item[], rng: Rng, lang: Lang): Item[] {
  const spread = 0.1; // std-dev of the start difference between two translations of a line (clipped at 3x)
  const wild = 0.02; // share of lines whose start differs by 0.4-0.9 s (another shot-change convention)
  const omit = 0.04; // share of lines the other translation leaves out
  const out: Item[] = [];
  for (const it of items) {
    if (it.truth === null) {
      out.push(it);
      continue;
    }
    if (rng.chance(omit)) continue;
    let ds = clamp(rng.normal() * spread, -3 * spread, 3 * spread);
    if (rng.chance(wild)) ds = (rng.chance(0.5) ? -1 : 1) * rng.range(0.4, 0.9);
    const start = Math.max(0, it.start + ds);
    const dur = Math.max(0.8, (it.end - it.start) * rng.range(0.85, 1.25) + rng.range(-0.15, 0.15));
    out.push({ start, end: start + dur, text: translateText(rng, it.text, lang), truth: it.truth, tdur: it.tdur });
  }
  return out;
}

function resegment(items: Item[], rng: Rng, splitRate: number, mergeRate: number): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const next = items[i + 1];
    if (it.truth !== null && next && next.truth !== null && next.start - it.end <= 1.5 && rng.chance(mergeRate)) {
      out.push({
        start: it.start,
        end: Math.max(it.end, next.end),
        text: `${it.text}\n${next.text}`,
        truth: it.truth,
        tdur: next.truth + next.tdur - it.truth,
      });
      i++;
      continue;
    }
    const dur = it.end - it.start;
    if (it.truth !== null && dur >= 2 && it.text.replace(/\s+/g, '').length >= 14 && rng.chance(splitRate)) {
      // Split at the line break if there is one, else at a space near the middle.
      let cut = it.text.indexOf('\n');
      if (cut < 0) {
        const mid = it.text.length * rng.range(0.4, 0.6);
        for (let k = 0; k < it.text.length; k++) {
          if (it.text[k] === ' ' && (cut < 0 || Math.abs(k - mid) < Math.abs(cut - mid))) cut = k;
        }
      }
      if (cut > 3 && cut < it.text.length - 3) {
        const frac = cut / (it.text.length - 1); // share of the characters (not counting the separator) in the first half
        // The split point follows the reference duration, so the second half's start differs from its truth only by the start difference.
        const mid = clamp(it.start + frac * it.tdur, it.start + 0.3, it.end - 0.3);
        out.push({ start: it.start, end: ms(mid - 0.05), text: it.text.slice(0, cut).trim(), truth: it.truth, tdur: frac * it.tdur - 0.05 });
        out.push({ start: mid, end: it.end, text: it.text.slice(cut + 1).trim(), truth: it.truth + frac * it.tdur, tdur: (1 - frac) * it.tdur });
        continue;
      }
    }
    out.push(it);
  }
  return out;
}

function describeSpec(spec: VariantSpec, cuts: Cut[]): string {
  const parts: string[] = [];
  if (spec.ratio && spec.ratio !== 1) parts.push(`ratio ${spec.ratio.toFixed(5)}`);
  if (spec.offset) parts.push(`offset ${spec.offset >= 0 ? '+' : ''}${spec.offset.toFixed(3)}s`);
  for (const c of cuts) parts.push(`${c.remove ? `remove ${c.remove.toFixed(1)}s` : `insert ${c.insert!.toFixed(1)}s${c.fill === false ? ' (no cues)' : ''}`} @${c.at.toFixed(1)}`);
  if (spec.dropRate) parts.push(`drop ${(spec.dropRate * 100).toFixed(0)}%`);
  if (spec.splitRate) parts.push(`split ${(spec.splitRate * 100).toFixed(0)}%`);
  if (spec.mergeRate) parts.push(`merge ${(spec.mergeRate * 100).toFixed(0)}%`);
  if (spec.jitter) parts.push(`jitter ±${spec.jitter}s`);
  if (spec.sdhRate) parts.push(`sdh +${(spec.sdhRate * 100).toFixed(0)}% ref cues`);
  if (spec.translate) parts.push(`translated to ${spec.translate.lang}`);
  return parts.join(', ') || 'identical';
}

/** Build a candidate (and ground truth) from a reference. See the file header for the time model. */
export function makeVariant(reference: Cue[], spec: VariantSpec, seed: number, name = 'custom'): Variant {
  const root = new Rng(seed);
  const ratio = spec.ratio ?? 1;
  const offset = spec.offset ?? 0;
  const cuts = [...(spec.cuts ?? [])].sort((a, b) => a.at - b.at);
  const { segs, extras } = buildSegments(cuts);

  // 1. Cuts: drop cues in removed footage, shift the rest into film time.
  let items: Item[] = [];
  for (const c of reference) {
    const seg = segs.find((s) => c.start >= s.refFrom && c.start < s.refTo);
    if (!seg) continue;
    const end = Math.min(c.end, seg.refTo);
    items.push({ start: c.start + seg.shift, end: end + seg.shift, text: c.text, truth: c.start, tdur: end - c.start });
  }

  // 2. Another translation, 3. re-segmentation.
  if (spec.translate) items = translateItems(items, root.fork('translate'), spec.translate.lang);
  const splitRate = spec.splitRate ?? (spec.translate ? 0.08 : 0);
  const mergeRate = spec.mergeRate ?? (spec.translate ? 0.1 : 0);
  if (splitRate > 0 || mergeRate > 0) items = resegment(items, root.fork('reseg'), splitRate, mergeRate);

  // 4. Cues for inserted footage: no reference counterpart, so no truth.
  extras.forEach((x, i) => {
    if (!x.fill) return;
    const rng = root.fork(`fill${i}`);
    for (const c of generateScenes(rng, spec.translate?.lang ?? spec.lang ?? 'en', 0, x.filmTo - x.filmFrom, [0.5, 4])) {
      items.push({ start: x.filmFrom + c.start, end: x.filmFrom + c.end, text: c.text, truth: null, tdur: 0 });
    }
  });

  // 5. Missing lines.
  if (spec.dropRate) {
    const rng = root.fork('drop');
    items = items.filter(() => !rng.chance(spec.dropRate!));
  }

  // 6. To candidate time, with jitter. Cues that would start before 0 do not exist in a real file.
  const jitter = spec.jitter ?? 0;
  const jr = root.fork('jitter');
  const mapped: { cue: Cue; truth: number | null }[] = [];
  for (const it of items) {
    const js = jitter ? jr.range(-jitter, jitter) : 0;
    const je = jitter ? jr.range(-jitter, jitter) : 0;
    const start = ms(it.start / ratio + offset + js);
    if (start < 0) continue;
    const end = Math.max(ms(it.end / ratio + offset + je), ms(start + 0.2));
    mapped.push({ cue: { start, end, text: it.text }, truth: it.truth });
  }
  mapped.sort((a, b) => a.cue.start - b.cue.start);

  // 7. The exact inverse mapping.
  const truePieces: Piece[] = [];
  segs.forEach((s, k) => {
    if (s.refTo <= s.refFrom && k < segs.length - 1) return;
    truePieces.push({ from: truePieces.length === 0 ? 0 : (s.refFrom + s.shift) / ratio + offset, ratio, offset: -offset * ratio - s.shift || 0 });
  });

  const ref = spec.sdhRate ? addSdhCues(reference, root.fork('sdh'), spec.sdhRate) : reference;
  return {
    label: `${name} [${describeSpec(spec, cuts)}]`,
    spec,
    reference: ref,
    candidate: mapped.map((m) => m.cue),
    truth: mapped.map((m) => m.truth),
    truePieces,
    cuts,
  };
}

/** Apply pieces (engine format) to a candidate time. */
export function applyPieces(pieces: Piece[], t: number): number {
  let p = pieces[0];
  for (const q of pieces) if (q.from <= t) p = q;
  return t * p.ratio + p.offset;
}

// ---------------------------------------------------------------------------------------------------
// Random specs for each kind of difference
// ---------------------------------------------------------------------------------------------------

export type VariantKind = 'offset' | 'fps' | 'cuts' | 'fps+cuts' | 'missing' | 'reseg' | 'jitter' | 'sdh' | 'cross-language';
export const VARIANT_KINDS: VariantKind[] = ['offset', 'fps', 'cuts', 'fps+cuts', 'missing', 'reseg', 'jitter', 'sdh', 'cross-language'];

/** Midpoints of the gaps between cues that are at least `minGap` long, where a cut cannot split a line. */
function gapMidpoints(ref: Cue[], minGap: number): number[] {
  const mids: number[] = [];
  for (let i = 0; i + 1 < ref.length; i++) {
    if (ref[i + 1].start - ref[i].end >= minGap) mids.push((ref[i].end + ref[i + 1].start) / 2);
  }
  return mids;
}

function nearest(sorted: number[], t: number): number {
  let best = sorted[0];
  for (const m of sorted) if (Math.abs(m - t) < Math.abs(best - t)) best = m;
  return best;
}

/**
 * `n` cuts of 10-120 s spread over the film, each in a gap between cues (so no line is cut in half),
 * in reference time. `mode` 'mixed' picks remove or insert for each cut at random.
 */
export function randomCuts(ref: Cue[], rng: Rng, n: number, mode: 'remove' | 'insert' | 'mixed' = 'mixed'): Cut[] {
  const mids = gapMidpoints(ref, 1);
  if (mids.length < 4) return [];
  const D = ref[ref.length - 1].end;
  const lo = D * 0.08;
  const width = (D * 0.84) / n;
  const cuts: Cut[] = [];
  let prevEnd = 0;
  for (let k = 0; k < n; k++) {
    const at = nearest(mids, lo + width * (k + rng.range(0.2, 0.8)));
    if (at < prevEnd + 30) continue;
    const kind = mode === 'mixed' ? (rng.chance(0.5) ? 'remove' : 'insert') : mode;
    const len = rng.range(10, 120);
    if (kind === 'insert') {
      cuts.push({ at, insert: ms(len), fill: rng.chance(0.75) });
      prevEnd = at;
    } else {
      const ends = mids.filter((m) => m >= at + 10);
      if (!ends.length) continue;
      const end = nearest(ends, at + len);
      cuts.push({ at, remove: ms(end - at) });
      prevEnd = end;
    }
  }
  return cuts;
}

function randomOffset(rng: Rng, lo = 0.5, hi = 60): number {
  const mag = Math.exp(rng.range(Math.log(lo), Math.log(hi)));
  return ms(rng.chance(0.5) ? mag : -mag);
}

function randomRatio(rng: Rng): number {
  let a: FpsName;
  let b: FpsName;
  do {
    a = rng.pick(FPS_NAMES);
    b = rng.pick(FPS_NAMES);
  } while (a === b);
  return fpsRatio(a, b);
}

/** Pick parameters for one kind of difference. `lang` is the reference language. */
function randomSpec(ref: Cue[], kind: VariantKind, seed: number, lang: Lang = 'en'): VariantSpec {
  const rng = new Rng(seed).fork(`spec:${kind}`);
  switch (kind) {
    case 'offset':
      return { offset: randomOffset(rng), lang };
    case 'fps':
      return { ratio: randomRatio(rng), lang };
    case 'cuts':
      return { cuts: randomCuts(ref, rng, rng.int(1, 3)), offset: randomOffset(rng, 0.5, 30), lang };
    case 'fps+cuts':
      return { ratio: randomRatio(rng), cuts: randomCuts(ref, rng, rng.int(1, 3)), offset: randomOffset(rng, 0.5, 30), lang };
    case 'missing':
      return { dropRate: rng.range(0.1, 0.2), offset: randomOffset(rng), lang };
    case 'reseg':
      return { splitRate: 0.15, mergeRate: 0.15, offset: randomOffset(rng), lang };
    case 'jitter':
      return { jitter: 0.15, offset: randomOffset(rng), lang };
    case 'sdh':
      return { sdhRate: 0.25, offset: randomOffset(rng), lang };
    case 'cross-language': {
      const other: Lang = lang === 'en' ? 'nl' : 'en';
      return { translate: { lang: other }, offset: randomOffset(rng), ratio: rng.chance(0.3) ? randomRatio(rng) : 1, lang: other };
    }
  }
}

export function generateVariant(ref: Cue[], kind: VariantKind, seed: number, lang: Lang = 'en'): Variant {
  return makeVariant(ref, randomSpec(ref, kind, seed, lang), seed, `${kind} seed ${seed}`);
}

// ---------------------------------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------------------------------

export interface Evaluation {
  /** Share of truthful candidate cues retimed to within TOLERANCE of the truth (1 when there are none to check). */
  accuracy: number;
  /** Candidate cues that have a truth. */
  evaluated: number;
  within: number;
  maxError: number;
  /** Indexes (into candidate) of cues outside tolerance, in order. */
  bad: number[];
}

/** How close a retimed start must be to the truth to count as right, seconds. */
const TOLERANCE = 0.3;

/** Accuracy = share of truthful candidate cues whose retimed start is within 0.3 s of the truth. */
export function evaluate(v: Variant, retimedStarts: number[]): Evaluation {
  if (retimedStarts.length !== v.truth.length) {
    throw new Error(`Expected ${v.truth.length} retimed starts, got ${retimedStarts.length}`);
  }
  let evaluated = 0;
  let within = 0;
  let maxError = 0;
  const bad: number[] = [];
  v.truth.forEach((truth, i) => {
    if (truth === null) return;
    evaluated++;
    const error = Math.abs(retimedStarts[i] - truth);
    if (!(error <= TOLERANCE)) bad.push(i); // NaN counts as bad
    else within++;
    if (error > maxError || Number.isNaN(error)) maxError = error;
  });
  return { accuracy: evaluated ? within / evaluated : 1, evaluated, within, maxError, bad };
}

/** Multi-line description of where the retiming went wrong, for assertion messages. */
export function explain(v: Variant, retimedStarts: number[]): string {
  const e = evaluate(v, retimedStarts);
  const lines = [
    `${v.label}`,
    `  ${e.within}/${e.evaluated} cues within ${TOLERANCE}s = ${(e.accuracy * 100).toFixed(2)}% (candidate ${v.candidate.length} cues, reference ${v.reference.length}, max error ${e.maxError.toFixed(2)}s)`,
  ];
  // Runs of consecutive bad cues, so a wrong piece shows up as one line.
  const runs: { from: number; to: number }[] = [];
  for (const i of e.bad) {
    const last = runs[runs.length - 1];
    if (last && i - last.to <= 3) last.to = i;
    else runs.push({ from: i, to: i });
  }
  for (const r of runs.slice(0, 6)) {
    const err = (i: number) => (retimedStarts[i] - (v.truth[i] ?? NaN)).toFixed(2);
    lines.push(`  bad run: candidate cues ${r.from}-${r.to} (t=${v.candidate[r.from].start.toFixed(1)}-${v.candidate[r.to].start.toFixed(1)}s), error at first ${err(r.from)}s, at last ${err(r.to)}s`);
  }
  if (runs.length > 6) lines.push(`  ... and ${runs.length - 6} more runs`);
  lines.push(`  true pieces: ${v.truePieces.map((p) => `{from ${p.from.toFixed(1)}, ratio ${p.ratio.toFixed(5)}, offset ${p.offset.toFixed(3)}}`).join(' ')}`);
  return lines.join('\n');
}
