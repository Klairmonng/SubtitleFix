"""Reading, cleaning and writing subtitle files (any common format -> clean UTF-8 SRT).

Internally a cue's text is kept as SRT text (with <i>/<b> tags, line breaks as \n).
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import List, Optional, Tuple

import pysubs2
import srt

from .languages import guess_text_language

log = logging.getLogger("subfix")

# Lines that are advertising/credits inserted by subtitle sites. They sit on
# silent parts of the movie and would only confuse the sync.
_AD_PATTERNS = re.compile(
    r"opensubtitles|osdb\.link|advertise your product|become vip member|subtitles? (?:by|ripped|downloaded)"
    r"|sync(?:ed|hronized)? (?:and|&) correct|please rate this subtitle|addic7ed|podnapisi|subscene"
    r"|yts\.|yify|www\.|https?://|\.com\b|\.org\b|\.net\b",
    re.IGNORECASE,
)
_TAG = re.compile(r"<[^>]+>|\{[^}]*\}")


@dataclass
class Cue:
    start: float
    end: float
    text: str


def decode_bytes(data: bytes) -> str:
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        pass
    try:
        from charset_normalizer import from_bytes

        best = from_bytes(data).best()
        if best is not None and best.encoding:
            return data.decode(best.encoding, errors="replace")
    except Exception:
        pass
    return data.decode("cp1252", errors="replace")


def _fix_centiseconds(text: str) -> str:
    # Some tools write "00:01:02,34" (2 digits); SRT wants milliseconds.
    return re.sub(r"(\d\d:\d\d:\d\d[,.])(\d\d)(?=\s*(?:-->|\n|$))", r"\g<1>\g<2>0", text)


def _to_srt_text(text: str, fps: Optional[float]) -> str:
    """Any format pysubs2 understands (srt, ass, ssa, vtt, microdvd, mpl2, tmp) -> SRT text."""
    try:
        subs = pysubs2.SSAFile.from_string(text, fps=fps) if fps else pysubs2.SSAFile.from_string(text)
    except pysubs2.exceptions.UnknownFPSError:
        subs = pysubs2.SSAFile.from_string(text, fps=fps or 23.976)
    subs.events = [e for e in subs.events if not e.is_comment]
    return subs.to_string("srt")


def parse(data: bytes | str, fps: Optional[float] = None) -> List[Cue]:
    text = data if isinstance(data, str) else decode_bytes(data)
    text = _fix_centiseconds(text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff"))
    srt_text = _to_srt_text(text, fps)
    cues = []
    for s in srt.parse(srt_text, ignore_errors=True):
        body = s.content.strip()
        if not _TAG.sub("", body).strip():
            continue
        cues.append(Cue(s.start.total_seconds(), s.end.total_seconds(), body))
    cues.sort(key=lambda c: c.start)
    return cues


def plain(text: str) -> str:
    return re.sub(r"\s+", " ", _TAG.sub("", text)).strip()


def remove_ads(cues: List[Cue]) -> Tuple[List[Cue], int]:
    kept = [c for c in cues if not _AD_PATTERNS.search(plain(c.text))]
    return kept, len(cues) - len(kept)


def plain_text(cues: List[Cue], limit: int = 400) -> str:
    return "\n".join(plain(c.text) for c in cues[:limit])


def guess_language(cues: List[Cue]) -> Optional[str]:
    return guess_text_language(plain_text(cues))


def to_srt(cues: List[Cue]) -> str:
    items = [
        srt.Subtitle(index=i + 1, start=timedelta(seconds=max(0.0, c.start)),
                     end=timedelta(seconds=max(0.0, c.end)), content=c.text)
        for i, c in enumerate(cues)
    ]
    return srt.compose(items, reindex=False, strict=True)


def write_srt(cues: List[Cue], path: Path, bom: bool = False) -> None:
    text = to_srt(cues)
    if bom:
        text = text.replace("\n", "\r\n")  # friendlier for Windows apps
    path.write_bytes((b"\xef\xbb\xbf" if bom else b"") + text.encode("utf-8"))


def read_file(path: Path, fps: Optional[float] = None) -> List[Cue]:
    return parse(path.read_bytes(), fps=fps)


def normalize(data: bytes | str, out_path: Path, fps: Optional[float] = None) -> List[Cue]:
    """Any subtitle -> cleaned UTF-8 .srt at out_path. Returns the cues written."""
    cues = parse(data, fps=fps)
    cues, removed = remove_ads(cues)
    if removed:
        log.info("Removed %d advertising line(s) from the subtitle", removed)
    for c in cues:
        if c.end <= c.start:
            c.end = c.start + 1.0
    write_srt(cues, out_path)
    return cues


# --- id tagging, so cues can be matched up again after the timing engine re-orders them ----
_ID = re.compile(r"<x(\d+)>\s*$")


def write_tagged(cues: List[Cue], path: Path) -> None:
    """Append an invisible <xN> tag to every cue (ffsubsync ignores <...> markup)."""
    write_srt([Cue(c.start, c.end, f"{c.text}<x{k}>") for k, c in enumerate(cues)], path)


def read_tagged(path: Path) -> dict:
    """{cue id: (start, end)} from a file written by write_tagged (after the engine shifted it)."""
    out = {}
    raw = path.read_bytes().decode("utf-8", errors="replace").lstrip("\ufeff")
    for s in srt.parse(raw, ignore_errors=True):
        m = _ID.search(s.content)
        if m:
            out[int(m.group(1))] = (s.start.total_seconds(), s.end.total_seconds())
    return out
