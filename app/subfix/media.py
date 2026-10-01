"""Everything that touches the video file: ffmpeg, stream info, embedded subs, speech map."""
from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, List, Optional

import numpy as np

from .config import cache_dir

log = logging.getLogger("subfix")

VIDEO_EXTENSIONS = {
    ".mkv", ".mp4", ".m4v", ".avi", ".mov", ".wmv", ".mpg", ".mpeg", ".ts", ".m2ts",
    ".webm", ".flv", ".ogv", ".divx", ".vob", ".3gp", ".mts", ".rmvb", ".asf",
}
SUB_EXTENSIONS = {".srt", ".ass", ".ssa", ".vtt", ".sub", ".txt", ".smi", ".mpl"}
TEXT_SUB_CODECS = {"subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text", "microdvd", "subviewer", "sami"}
SAMPLE_RATE = 100  # speech map resolution: 10 ms


def _no_window() -> dict:
    """Keep ffmpeg from flashing console windows on Windows."""
    if sys.platform == "win32":
        return {"creationflags": 0x08000000}  # CREATE_NO_WINDOW
    return {}


_FFMPEG: Optional[str] = None


def ffmpeg_path() -> str:
    """System ffmpeg if installed, otherwise the copy bundled with the imageio-ffmpeg package."""
    global _FFMPEG
    if _FFMPEG:
        return _FFMPEG
    env = os.environ.get("SUBFIX_FFMPEG")
    if env and Path(env).exists():
        _FFMPEG = env
        return env
    found = shutil.which("ffmpeg")
    if found:
        _FFMPEG = found
        return found
    try:
        import imageio_ffmpeg

        _FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
        return _FFMPEG
    except Exception as e:  # pragma: no cover
        raise RuntimeError(
            "ffmpeg was not found. Re-run the SubFix installer, or install ffmpeg and make sure it is on your PATH."
        ) from e


def is_video(path: Path) -> bool:
    return path.suffix.lower() in VIDEO_EXTENSIONS and not path.name.startswith("._")


@dataclass
class SubStream:
    index: int  # position among subtitle streams -> ffmpeg map "0:s:<index>"
    language: Optional[str]  # 3-letter code from the container, e.g. "ger", "eng"
    codec: str
    title: str = ""
    forced: bool = False
    hearing_impaired: bool = False

    @property
    def is_text(self) -> bool:
        return self.codec.lower() in TEXT_SUB_CODECS


@dataclass
class MediaInfo:
    duration: Optional[float] = None
    fps: Optional[float] = None
    audio_streams: int = 0
    subtitle_streams: List[SubStream] = field(default_factory=list)


def probe(path: Path) -> MediaInfo:
    """Read duration, frame rate and subtitle tracks from `ffmpeg -i` (no ffprobe needed)."""
    try:
        proc = subprocess.run(
            [ffmpeg_path(), "-hide_banner", "-nostdin", "-i", str(path)],
            capture_output=True, **_no_window(),
        )
        text = proc.stderr.decode("utf-8", errors="replace")
    except Exception as e:
        log.warning("Could not read media info: %s", e)
        return MediaInfo()
    info = MediaInfo()
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", text)
    if m:
        info.duration = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    lines = text.splitlines()
    sub_idx = 0
    current: Optional[SubStream] = None
    for line in lines:
        sm = re.match(r"\s*Stream #\d+:\d+(?:\[[^\]]*\])?(?:\(([A-Za-z]{2,3})\))?(?:\[[^\]]*\])?:\s*(\w+):\s*([\w-]+)(.*)", line)
        if sm:
            current = None
            lang, kind, codec, rest = sm.groups()
            if kind == "Video" and info.fps is None and "attached pic" not in rest:
                fm = re.search(r"([\d.]+) fps", rest)
                if fm:
                    info.fps = float(fm.group(1))
            elif kind == "Audio":
                info.audio_streams += 1
            elif kind == "Subtitle":
                current = SubStream(
                    index=sub_idx,
                    language=(lang or "").lower() or None,
                    codec=codec,
                    forced="(forced)" in rest,
                    hearing_impaired="(hearing impaired)" in rest,
                )
                if current.language == "und":
                    current.language = None
                info.subtitle_streams.append(current)
                sub_idx += 1
            continue
        if current is not None:
            tm = re.match(r"\s+title\s*:\s*(.*)", line)
            if tm:
                current.title = tm.group(1).strip()
                low = current.title.lower()
                if "forced" in low or "signs" in low:
                    current.forced = True
                if "sdh" in low:
                    current.hearing_impaired = True
    if info.fps:
        for exact in (24000 / 1001, 30000 / 1001, 60000 / 1001):
            if abs(info.fps - exact) < 0.01:
                info.fps = exact
    return info


def extract_subtitle_stream(video: Path, stream: SubStream, out_path: Path) -> bool:
    """Copy an embedded text subtitle track out to an .srt file."""
    try:
        proc = subprocess.run(
            [ffmpeg_path(), "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i", str(video),
             "-map", f"0:s:{stream.index}", "-f", "srt", str(out_path)],
            capture_output=True, timeout=600, **_no_window(),
        )
        return proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 50
    except Exception as e:
        log.warning("Could not extract subtitle track %s: %s", stream.index, e)
        return False


def _cache_key(path: Path) -> str:
    st = path.stat()
    raw = f"{path.resolve()}|{st.st_size}|{int(st.st_mtime)}|v1"
    return hashlib.sha1(raw.encode("utf-8", errors="replace")).hexdigest()[:20]


def speech_map(
    video: Path,
    progress: Optional[Callable[[float], None]] = None,
    duration: Optional[float] = None,
) -> Path:
    """Detect where people speak in the video's audio (100 samples/second).

    The result is cached, so running SubFix again on the same file is instant.
    Returns the path of a .npz file that ffsubsync can use as its reference.
    """
    out = cache_dir() / f"speech_{_cache_key(video)}.npz"
    if out.exists():
        return out
    from ffsubsync.speech_transformers import VideoSpeechTransformer

    def on_progress(p):
        if progress is None:
            return
        total = p.total_seconds or duration
        if total:
            progress(min(1.0, p.processed_seconds / total))

    vst = VideoSpeechTransformer(
        vad="webrtc",
        sample_rate=SAMPLE_RATE,
        frame_rate=48000,
        non_speech_label=0.0,
        ffmpeg_path=ffmpeg_path(),
        progress_handler=on_progress,
    )
    import contextlib
    import io

    with contextlib.redirect_stderr(io.StringIO()):  # hide the library's console progress bar
        vst.fit(str(video))
    speech = vst.transform(str(video))
    if speech is None or len(speech) == 0 or float(np.sum(speech)) < SAMPLE_RATE * 5:
        raise RuntimeError("Could not hear any speech in this video's audio track.")
    tmp = out.with_name(out.stem + ".part.npz")
    np.savez_compressed(tmp, speech=speech.astype(np.float32))
    os.replace(tmp, out)
    _prune_cache()
    return out


def _prune_cache(keep: int = 300) -> None:
    try:
        files = sorted(cache_dir().glob("speech_*.npz"), key=lambda p: p.stat().st_mtime, reverse=True)
        for f in files[keep:]:
            f.unlink(missing_ok=True)
    except Exception:
        pass


def load_speech(npz: Path) -> np.ndarray:
    with np.load(npz) as d:
        return np.asarray(d["speech"], dtype=np.float32)
