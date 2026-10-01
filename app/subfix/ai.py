"""Optional AI fallback: create subtitles from the audio with Whisper (faster-whisper).

Only used when no downloadable subtitle fits. Whisper can write subtitles in the
language that is spoken in the movie, or translate speech into English.
Install with:  pip install faster-whisper   (the installers offer this as an option)
"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Callable, List, Optional

from babelfish import Language

from .subtitles import Cue

log = logging.getLogger("subfix")


def available() -> bool:
    try:
        import faster_whisper  # noqa: F401

        return True
    except Exception:
        return False


def transcribe(
    video: Path,
    wanted: Language,
    model_name: str = "small",
    report: Callable[[str], None] = lambda s: None,
    progress: Callable[[Optional[float]], None] = lambda f: None,
    should_stop: Callable[[], bool] = lambda: False,
) -> Optional[List[Cue]]:
    """Returns cues in the `wanted` language, or None if Whisper can't produce that language."""
    from faster_whisper import WhisperModel, decode_audio

    report(f"Loading the AI speech model '{model_name}' (downloaded once, may take a few minutes)...")
    model = WhisperModel(model_name, device="auto", compute_type="int8")
    report("AI: reading the movie's audio...")
    audio = decode_audio(str(video), sampling_rate=16000)
    total = len(audio) / 16000.0
    want = getattr(wanted, "alpha2", None) or str(wanted)

    segments, info = model.transcribe(audio, task="transcribe", vad_filter=True, beam_size=5)
    spoken = info.language
    report(f"AI: the movie is spoken in '{spoken}'.")
    if spoken != want:
        if want != "en":
            report("The AI can only write subtitles in the spoken language or in English.")
            return None
        segments, info = model.transcribe(audio, task="translate", language=spoken, vad_filter=True, beam_size=5)
    report("AI is writing subtitles from the audio (on a normal computer this takes a while)...")
    cues: List[Cue] = []
    for seg in segments:
        if should_stop():
            return None
        text = seg.text.strip()
        if text:
            cues.append(Cue(seg.start, seg.end, text))
        progress(min(1.0, seg.end / total) if total else None)
    return cues or None
