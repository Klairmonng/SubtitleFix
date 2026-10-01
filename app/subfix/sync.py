"""Timing correction.

The movie's audio is turned into a "speech map" (where people talk, 10 ms steps).
The subtitle file is turned into the same kind of map (where text is on screen).
ffsubsync then finds the shift (and frame-rate stretch) that lines the two up best.

On top of that SubFix adds:
  * a second, piece-wise pass that can follow cuts (scenes added/removed, ad breaks),
    with guard rails - it's only kept when it clearly beats the single-shift result
    and doesn't split the movie into implausibly many pieces;
  * a fit score that says how well the result matches the speech, so wrong
    subtitles (other movie / other cut) are detected and another one is tried.
"""
from __future__ import annotations

import logging
import math
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional

import numpy as np

from . import subtitles as subs_mod
from .media import SAMPLE_RATE, ffmpeg_path, load_speech

log = logging.getLogger("subfix")

MAX_OFFSET_SECONDS = 90
SPLIT_PENALTIES = (20.0, 45.0)
MIN_Z_FOR_CUTS = 4.0
MAX_CUE_SECONDS = 10.0  # same cap ffsubsync uses when building the subtitle map


@dataclass
class Fit:
    z: float  # how far above chance the overlap with speech is (higher = better)
    lift: float  # 0..1 share of on-screen time that lands on speech, above chance
    precision: float
    # share of 5-minute stretches whose own best shift is ~0 (None = too short to tell).
    # This catches files that fit one part of the movie but not another.
    local: Optional[float] = None

    def _local_ok(self, need: float) -> bool:
        return self.local is None or self.local >= need

    # z grows with the length of the video; lift doesn't. Short episodes rely more on lift.
    @property
    def is_excellent(self) -> bool:
        return (self.z >= 9 or (self.z >= 6 and self.lift >= 0.25)) and self._local_ok(0.85)

    @property
    def is_good(self) -> bool:
        return self.is_excellent or (
            (self.z >= 7 or (self.z >= 4.5 and self.lift >= 0.10)) and self._local_ok(0.7))

    @property
    def is_usable(self) -> bool:
        return self.is_good or (self.z >= 3.5 and self._local_ok(0.3))

    @property
    def rank(self) -> float:
        """Single number for picking between results (local agreement matters most)."""
        return self.z + 8.0 * (self.local if self.local is not None else 0.5)

    @property
    def label(self) -> str:
        if self.is_excellent:
            return "excellent"
        if self.is_good:
            return "good"
        if self.is_usable:
            return "uncertain"
        return "poor"


@dataclass
class SyncResult:
    cues: List[subs_mod.Cue]
    offset: float
    scale: float
    segments: int
    fit: Fit
    fit_before: Fit

    def describe(self) -> str:
        parts = []
        if abs(self.scale - 1.0) > 0.001:
            parts.append(f"frame-rate drift fixed (x{self.scale:.4f})")
        if self.segments > 1:
            parts.append(f"{self.segments - 1} cut(s)/scene change(s) followed")
        if abs(self.offset) >= 0.05 or not parts:
            sign = "+" if self.offset >= 0 else "-"
            parts.insert(0, f"shifted {sign}{abs(self.offset):.2f} s")
        return ", ".join(parts)


def fit_score(speech: np.ndarray, cues: List[subs_mod.Cue], trials: int = 200) -> Fit:
    """Compare where subtitles are shown with where people actually speak."""
    n = len(speech)
    ref = (speech > 0.5).astype(np.float32)
    sub = np.zeros(n, dtype=np.float32)
    for c in cues:
        i = int(max(0.0, c.start) * SAMPLE_RATE)
        j = int(max(0.0, min(c.end, c.start + MAX_CUE_SECONDS)) * SAMPLE_RATE)
        if j > i and i < n:
            sub[i:min(j, n)] = 1.0
    total = float(sub.sum())
    if total < SAMPLE_RATE or n < 120 * SAMPLE_RATE:
        return Fit(0.0, 0.0, 0.0)
    prec = float((sub * ref).sum() / total)
    # chance level: the same subtitle pattern slid to random other places
    rng = np.random.default_rng(12345)
    lo = 30 * SAMPLE_RATE
    shifts = rng.integers(lo, max(lo + 1, n - lo), trials)
    fr = np.fft.rfft(ref)
    fs = np.fft.rfft(sub)
    circ = np.fft.irfft(fr * np.conj(fs), n)  # circ[k] = sum ref[t+k]*sub[t]
    null = circ[shifts] / total
    mu, sd = float(null.mean()), float(null.std()) + 1e-6
    return Fit(z=round((prec - mu) / sd, 2), lift=round((prec - mu) / max(1e-6, 1 - mu), 3), precision=round(prec, 3))


def local_agreement(speech: np.ndarray, cues: List[subs_mod.Cue], win: float = 300.0, search: float = 8.0,
                    tol: float = 0.35) -> Optional[float]:
    """Check the result stretch by stretch: in each 5-minute window, which small extra shift
    would line the subtitles up best with the speech? In a truly synced file that's ~0 everywhere."""
    w = (speech > 0.5).astype(np.float32)
    w -= w.mean()
    n = len(w)
    K = int(search * SAMPLE_RATE)
    ok = total = 0
    end = max((c.end for c in cues), default=0.0)
    t0 = 0.0
    while t0 < end:
        sel = [c for c in cues if t0 <= c.start < t0 + win]
        if len(sel) >= 12:
            a = int(t0 * SAMPLE_RATE)
            b = int(min(t0 + win + MAX_CUE_SECONDS, n / SAMPLE_RATE) * SAMPLE_RATE)
            if b - a > SAMPLE_RATE * 60:
                sub = np.zeros(b - a, dtype=np.float32)
                for c in sel:
                    i = int(c.start * SAMPLE_RATE) - a
                    j = int(min(c.end, c.start + MAX_CUE_SECONDS) * SAMPLE_RATE) - a
                    sub[max(0, i):max(0, min(b - a, j))] = 1.0
                seg = np.zeros(b - a + 2 * K, dtype=np.float32)
                lo, hi = a - K, b + K
                seg[max(0, -lo):len(seg) - max(0, hi - n)] = w[max(0, lo):min(n, hi)]
                corr = np.correlate(seg, sub, mode="valid")  # index j -> extra shift j-K
                shift = (int(np.argmax(corr)) - K) / SAMPLE_RATE
                total += 1
                ok += abs(shift) <= tol
        t0 += win
    if total < 3:
        return None
    return round(ok / total, 2)


def evaluate(speech: np.ndarray, cues: List[subs_mod.Cue]) -> Fit:
    f = fit_score(speech, cues)
    f.local = local_agreement(speech, cues)
    return f


def _run_ffsubsync(ref_npz: Path, srt_in: Path, srt_out: Path, split_penalty: Optional[float],
                   max_offset: float = MAX_OFFSET_SECONDS) -> dict:
    from ffsubsync.ffsubsync import make_parser, run

    argv = [str(ref_npz), "-i", str(srt_in), "-o", str(srt_out),
            "--max-offset-seconds", str(max_offset), "--ffmpeg-path", ffmpeg_path()]
    if split_penalty is not None:
        argv += ["--split-penalty", str(split_penalty)]
    args = make_parser().parse_args(argv)
    result = run(args)
    if not srt_out.exists():
        raise RuntimeError("Timing engine produced no output")
    return result


def _segments(before: List[subs_mod.Cue], times: dict, scale: float) -> Optional[List[int]]:
    """Sizes of runs of consecutive cues (in original order) that received the same shift."""
    if not times or len(times) < 0.95 * len(before):
        return None
    offs = [times[k][0] - before[k].start * scale for k in sorted(times)]
    sizes = [1]
    for k in range(1, len(offs)):
        if abs(offs[k] - offs[k - 1]) > 0.06:
            sizes.append(1)
        else:
            sizes[-1] += 1
    return sizes


def _apply(before: List[subs_mod.Cue], times: dict) -> List[subs_mod.Cue]:
    return [subs_mod.Cue(times[k][0], times[k][1], before[k].text) for k in sorted(times) if k < len(before)]


def _piece_offsets(before: List[subs_mod.Cue], times: dict, scale: float, sizes: List[int]) -> List[float]:
    ids = sorted(times)
    out, k = [], 0
    for size in sizes:
        seg = ids[k:k + size]
        out.append(float(np.median([times[i][0] - before[i].start * scale for i in seg])))
        k += size
    return out


def _plausible_split(sizes: Optional[List[int]], offsets: List[float], duration: float,
                     max_off: float = MAX_OFFSET_SECONDS) -> bool:
    if not sizes:
        return False
    allowed = 1 + math.ceil(duration / 60.0 / 15.0)
    if len(sizes) > max(3, min(8, allowed)):
        return False
    inner = sizes[1:-1]
    if any(s < 8 for s in inner):
        return False
    # a piece pinned to the edge of the search range is a sign of a false match
    if any(abs(o) > max_off - 2 for o in offsets):
        return False
    return True


def _piece_strengths(speech: np.ndarray, before: List[subs_mod.Cue], times: dict, scale: float,
                     sizes: List[int], offsets: List[float], max_off: float) -> List[float]:
    """How clearly each piece's own shift stands out against every other shift it could have had.

    A real piece (a stretch of the movie between two cuts) lines up with the speech at exactly
    one shift - a sharp peak. A false piece is just noise that happened to score a bit higher.
    """
    ids = sorted(times)
    n = len(speech)
    w = (speech > 0.5).astype(np.float64)
    w -= w.mean()
    fw = np.fft.rfft(w)
    K = int(max_off * SAMPLE_RATE)
    lags = np.r_[-K:K + 1]
    out, k0 = [], 0
    for size, off in zip(sizes, offsets):
        sub = np.zeros(n)
        for idx in ids[k0:k0 + size]:
            a = int(before[idx].start * scale * SAMPLE_RATE)
            b = int(min(before[idx].end * scale, before[idx].start * scale + MAX_CUE_SECONDS) * SAMPLE_RATE)
            if 0 <= a < n:
                sub[a:min(b, n)] = 1.0
        k0 += size
        corr = np.fft.irfft(fw * np.conj(np.fft.rfft(sub)), n)  # corr[k] = sum w[t+k] sub[t]
        vals = corr[lags % n]
        # the chosen shift: best value within +-0.5 s of it (pieces are refined afterwards)
        c = int(round(off * SAMPLE_RATE))
        near = corr[np.r_[c - 50:c + 51] % n].max()
        med, sd = float(np.median(vals)), float(vals.std()) + 1e-9
        out.append(round((near - med) / sd, 2))
    return out


def _merge_weak_pieces(speech, before, times, scale, sizes, offsets, max_off, min_z):
    """Drop pieces that don't stand out; their lines go to the neighbour they fit better."""
    sizes, offsets = list(sizes), list(offsets)
    while len(sizes) > 1:
        z = _piece_strengths(speech, before, times, scale, sizes, offsets, max_off)
        log.debug("piece strengths %s offsets %s", z, [round(o, 1) for o in offsets])
        weakest = int(np.argmin(z))
        if z[weakest] >= min_z:
            break
        # merge into the neighbour with the larger piece (simple and stable)
        if weakest == 0:
            nb = 1
        elif weakest == len(sizes) - 1:
            nb = weakest - 1
        else:
            nb = weakest - 1 if sizes[weakest - 1] >= sizes[weakest + 1] else weakest + 1
        sizes[nb] += sizes[weakest]
        del sizes[weakest]
        del offsets[weakest]
        times = _refine_boundaries(speech, before, times, scale, sizes, offsets)
        sizes = _segments(before, times, scale) or sizes
        offsets = _piece_offsets(before, times, scale, sizes)
    return times, sizes, offsets


def _refine_boundaries(speech: np.ndarray, before: List[subs_mod.Cue], times: dict, scale: float,
                       sizes: List[int], offsets: List[float]) -> dict:
    """Move each cut to the cue position where the speech really changes over.

    The piece-wise engine sometimes places a cut a few dozen lines too early/late. For each
    boundary we try every position between the neighbouring pieces and keep the one where
    the lines before it fit best with the left shift and the lines after it with the right one.
    """
    ids = sorted(times)
    n = len(speech)
    w = (speech > 0.5).astype(np.float64)
    w -= w.mean()  # speech counts +, silence counts -, so random placement scores ~0
    cum = np.concatenate([[0.0], np.cumsum(w)])
    starts = np.array([before[i].start * scale for i in ids])
    ends = np.array([min(before[i].end * scale, before[i].start * scale + MAX_CUE_SECONDS) for i in ids])

    def score(o: float) -> np.ndarray:
        a = np.clip(((starts + o) * SAMPLE_RATE).astype(int), 0, n)
        b = np.clip(((ends + o) * SAMPLE_RATE).astype(int), 0, n)
        return cum[b] - cum[a]

    bounds = list(np.cumsum(sizes)[:-1])  # index where each new piece starts
    for j in range(len(bounds)):
        lo = bounds[j - 1] + 1 if j > 0 else 1  # every piece keeps at least one line
        hi = bounds[j + 1] - 2 if j + 1 < len(bounds) else len(ids) - 2
        if hi < lo:
            continue
        sl, sr = score(offsets[j]), score(offsets[j + 1])
        # total(b) = sum(sl[lo-?..b-1]) + sum(sr[b..hi]) -> compare positions within [lo, hi]
        left = np.concatenate([[0.0], np.cumsum(sl[lo:hi + 1])])
        right = np.concatenate([np.cumsum(sr[lo:hi + 1][::-1])[::-1], [0.0]])
        total = left + right  # index m -> boundary at lo + m
        bounds[j] = lo + int(np.argmax(total))
    new = {}
    edges = [0] + bounds + [len(ids)]
    for j in range(len(edges) - 1):
        o = offsets[j]
        for idx in range(edges[j], edges[j + 1]):
            i = ids[idx]
            dur = (before[i].end - before[i].start) * scale
            new[i] = (before[i].start * scale + o, before[i].start * scale + o + dur)
    return new


def _tidy(cues: List[subs_mod.Cue]) -> List[subs_mod.Cue]:
    out = [c for c in cues if c.end > 0]
    for c in out:
        c.start = max(0.0, c.start)
    out.sort(key=lambda c: c.start)
    for a, b in zip(out, out[1:]):
        if a.end > b.start and b.start - a.start > 0.3:
            a.end = b.start - 0.04
    return out


MIN_PIECE_Z = 2.0
WIDE_OFFSET_SECONDS = 400


def synchronize(ref_npz: Path, srt_in: Path, fix_cuts: bool = True) -> SyncResult:
    """Sync a (clean UTF-8) .srt to the movie's speech map. Returns corrected cues + diagnostics."""
    speech = load_speech(ref_npz)
    duration = len(speech) / SAMPLE_RATE
    before = subs_mod.read_file(srt_in)
    fit_before = evaluate(speech, before)

    with tempfile.TemporaryDirectory(prefix="subfix_") as td:
        td = Path(td)
        tagged = td / "tagged.srt"
        subs_mod.write_tagged(before, tagged)

        def single(max_off: float) -> Optional[SyncResult]:
            out = td / f"global_{int(max_off)}.srt"
            try:
                r = _run_ffsubsync(ref_npz, tagged, out, None, max_off)
            except Exception as e:
                log.debug("single-shift pass failed: %s", e)
                return None
            cues = _apply(before, subs_mod.read_tagged(out))
            return SyncResult(cues, float(r.get("offset_seconds") or 0.0),
                              float(r.get("framerate_scale_factor") or 1.0), 1, evaluate(speech, cues), fit_before)

        def pieces(pen: float, max_off: float) -> Optional[SyncResult]:
            out = td / f"split_{int(pen)}_{int(max_off)}.srt"
            try:
                r = _run_ffsubsync(ref_npz, tagged, out, pen, max_off)
            except Exception as e:  # never let an optional pass break the main result
                log.debug("split pass failed: %s", e)
                return None
            times = subs_mod.read_tagged(out)
            scale = float(r.get("framerate_scale_factor") or 1.0)
            sizes = _segments(before, times, scale)
            if sizes is None or len(sizes) == 1:
                return None
            offs = _piece_offsets(before, times, scale, sizes)
            if not _plausible_split(sizes, offs, duration, max_off):
                log.debug("split (pen %s, range %s) implausible: %s", pen, max_off, [round(o) for o in offs])
                return None
            times = _refine_boundaries(speech, before, times, scale, sizes, offs)
            times, sizes, offs = _merge_weak_pieces(speech, before, times, scale, sizes, offs, max_off, MIN_PIECE_Z)
            cues = _apply(before, times)
            return SyncResult(cues, float(np.median(offs)), scale, len(sizes), evaluate(speech, cues), fit_before)

        best = single(MAX_OFFSET_SECONDS)
        if best is None:
            raise RuntimeError("The timing engine could not process this subtitle")
        options = [best]
        log.debug("single shift: %s z=%s local=%s", best.describe(), best.fit.z, best.fit.local)
        # Piece-wise passes for different cuts - only once the single shift shows it's the right
        # movie at all (otherwise extra freedom just lets a wrong subtitle "fit" better).
        if fix_cuts and len(before) >= 30 and best.fit.z >= MIN_Z_FOR_CUTS:
            options += [r for r in (pieces(p, MAX_OFFSET_SECONDS) for p in SPLIT_PENALTIES) if r]
            if not max(options, key=lambda r: r.fit.rank).fit.is_excellent:
                # big differences between versions (director's cut, TV cut): search much wider
                wide = [single(WIDE_OFFSET_SECONDS)] + [pieces(p, WIDE_OFFSET_SECONDS) for p in SPLIT_PENALTIES]
                options += [r for r in wide if r]
        for r in options:
            log.debug("option: %s segs=%s z=%s local=%s rank=%.1f", r.describe(), r.segments, r.fit.z,
                      r.fit.local, r.fit.rank)
        # every extra piece has to earn its place
        best = max(options, key=lambda r: r.fit.rank - 0.3 * (r.segments - 1))

    best.cues = _tidy(best.cues)
    return best
