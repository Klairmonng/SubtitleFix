"""Sync engine tests on synthetic films: a speech map plus subtitle cues with known timing errors."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from subfix.media import SAMPLE_RATE
from subfix.subtitles import Cue, write_srt
from subfix.sync import _tidy, evaluate, synchronize

MINUTES = 40


def film(seed: int, minutes: int = MINUTES):
    """Random dialogue: lines of 1-4 s with 0.5-6 s gaps. Returns (speech map, cues timed to it)."""
    rng = np.random.default_rng(seed)
    n = minutes * 60 * SAMPLE_RATE
    speech = np.zeros(n, dtype=np.float32)
    cues, t = [], 5.0
    while True:
        dur = rng.uniform(1.0, 4.0)
        if (t + dur) * SAMPLE_RATE >= n:
            break
        speech[int(t * SAMPLE_RATE):int((t + dur) * SAMPLE_RATE)] = 1.0
        # subtitlers don't hit speech exactly: a little jitter and some linger
        cues.append(Cue(t + rng.normal(0, 0.05), t + dur + rng.uniform(0, 0.4), f"line {len(cues)}"))
        t += dur + rng.uniform(0.5, 6.0)
    return speech, cues


def moved(cues, fn):
    return [Cue(fn(c.start), fn(c.end), c.text) for c in cues]


def start_errors(result_cues, truth):
    want = {c.text: c.start for c in truth}
    return np.array([abs(c.start - want[c.text]) for c in result_cues])


def run_sync(tmp_path: Path, speech, cues, fix_cuts: bool = True):
    ref = tmp_path / "speech.npz"
    np.savez_compressed(ref, speech=speech)
    srt = tmp_path / "in.srt"
    write_srt(cues, srt)
    return synchronize(ref, srt, fix_cuts=fix_cuts)


def test_fit_rates_right_film_excellent_and_wrong_film_poor():
    speech, cues = film(1)
    _, other = film(2)
    assert evaluate(speech, cues).label == "excellent"
    assert evaluate(speech, other).label == "poor"


def test_local_agreement_drops_when_half_the_film_is_off():
    speech, cues = film(3)
    half = MINUTES * 30
    broken = [c for c in cues if c.start < half] + moved([c for c in cues if c.start >= half], lambda t: t + 5)
    assert evaluate(speech, cues).local == 1.0
    assert evaluate(speech, broken).local <= 0.6


def test_sync_fixes_a_fixed_shift(tmp_path):
    speech, cues = film(4)
    result = run_sync(tmp_path, speech, moved(cues, lambda t: t + 7.3))
    assert result.offset == pytest.approx(-7.3, abs=0.1)
    assert result.fit.label == "excellent"
    assert np.median(start_errors(result.cues, cues)) < 0.1


def test_sync_fixes_frame_rate_drift(tmp_path):
    speech, cues = film(5)
    result = run_sync(tmp_path, speech, moved(cues, lambda t: t * 25 / 23.976 + 2.0))
    assert result.scale == pytest.approx(23.976 / 25, abs=0.001)
    assert result.fit.label == "excellent"
    assert np.mean(start_errors(result.cues, cues) < 0.3) > 0.95


def test_sync_follows_a_cut(tmp_path):
    speech, cues = film(6)
    cut = MINUTES * 30
    # the downloaded release has an extra 20 s scene in the middle
    shifted = moved(cues, lambda t: t + 20 if t >= cut else t)
    result = run_sync(tmp_path, speech, shifted)
    assert result.segments >= 2
    assert np.mean(start_errors(result.cues, cues) < 0.3) > 0.95


def test_tidy_sorts_drops_negative_and_trims_overlaps():
    cues = [Cue(5.0, 8.0, "b"), Cue(-3.0, -1.0, "gone"), Cue(-0.5, 2.0, "a"), Cue(7.0, 9.0, "c")]
    out = _tidy(cues)
    assert [c.text for c in out] == ["a", "b", "c"]
    assert out[0].start == 0.0
    assert out[1].end == pytest.approx(6.96)
