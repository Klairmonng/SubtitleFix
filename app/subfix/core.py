"""The main workflow: for each video and wanted language, find the best-fitting subtitle,
fix its timing, and save it next to the video so every player picks it up."""
from __future__ import annotations

import json
import logging
import re
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, List, Optional

from babelfish import Language

from . import ai, finder, media
from . import subtitles as subs_mod
from .config import Settings, app_dir
from .languages import display_name, parse_language, same_language, tag
from .sync import SyncResult, synchronize

log = logging.getLogger("subfix")

Report = Callable[[str], None]
Progress = Callable[[Optional[float]], None]


class Cancelled(Exception):
    pass


@dataclass
class Outcome:
    video: Path
    language: Language
    ok: bool
    message: str
    out_path: Optional[Path] = None
    source: str = ""
    sync: Optional[SyncResult] = None

    def summary(self) -> str:
        lang = display_name(self.language)
        if not self.ok:
            return f"{self.video.name} [{lang}]: {self.message}"
        return f"{self.video.name} [{lang}] -> {self.out_path.name}: {self.message}"


@dataclass
class _Source:
    label: str
    kind: str  # "embedded" | "local" | "online" | "user" | "ai"
    get_bytes: Callable[[], Optional[bytes]] = field(repr=False, default=lambda: None)
    path: Optional[Path] = None
    provider: str = ""


# ---------------------------------------------------------------------------------------
def find_videos(paths: Iterable[Path]) -> List[Path]:
    out: List[Path] = []
    for p in paths:
        p = Path(p)
        if p.is_dir():
            out.extend(sorted(x for x in p.rglob("*") if x.is_file() and media.is_video(x)))
        elif p.is_file() and media.is_video(p):
            out.append(p)
    seen, uniq = set(), []
    for v in out:
        k = str(v.resolve())
        if k not in seen:
            seen.add(k)
            uniq.append(v)
    return uniq


def _name_language(name_part: str) -> Optional[Language]:
    """Language hinted by a file name, e.g. 'Movie.de.srt', 'Movie.German.srt', '2_English.srt'."""
    tokens = [t for t in re.split(r"[.\s_\-\[\]()]+", name_part) if t]
    for tok in reversed(tokens):
        if tok.isdigit() or len(tok) < 2:
            continue
        if len(tok) <= 3 or tok.lower() in {
            "english", "german", "deutsch", "french", "spanish", "italian", "dutch", "polish", "portuguese",
            "brazilian", "russian", "turkish", "swedish", "danish", "norwegian", "finnish", "czech", "hungarian",
            "romanian", "croatian", "serbian", "greek", "arabic", "hebrew", "chinese", "japanese", "korean",
            "francais", "español", "espanol", "italiano", "nederlands", "polski", "svenska",
        }:
            lang = parse_language(tok)
            if lang is not None and tok.lower() not in {"sdh", "hi", "cc", "ass", "srt", "sub"}:
                return lang
    return None


def local_subtitles(video: Path) -> List[tuple]:
    """Subtitle files lying next to the video: [(path, language-or-None)]."""
    folder, stem = video.parent, video.stem.lower()
    found = []
    try:
        videos_here = [p for p in folder.iterdir() if p.is_file() and media.is_video(p)]
        for p in folder.iterdir():
            if p.is_file() and p.suffix.lower() in media.SUB_EXTENSIONS - {".txt"}:
                if p.stem.lower().startswith(stem):
                    found.append((p, _name_language(p.stem[len(stem):])))
                elif len(videos_here) == 1 and not p.stem.lower().endswith(".bak"):
                    found.append((p, _name_language(p.stem)))
        for d in folder.iterdir():
            if d.is_dir() and d.name.lower() in {"subs", "sub", "subtitles", "subtitle", "untertitel"}:
                for p in d.rglob("*"):
                    if p.is_file() and p.suffix.lower() in media.SUB_EXTENSIONS - {".txt"}:
                        rel = str(p.relative_to(d)).lower()
                        if stem in rel or len(videos_here) == 1:
                            found.append((p, _name_language(p.stem)))
    except OSError:
        pass
    return found


# ---------------------------------------------------------------------------------------
class History:
    """Remembers what SubFix wrote, so re-runs don't make backups of our own files."""

    def __init__(self):
        self.path = app_dir() / "history.json"
        try:
            self.data = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            self.data = {}

    def written_by_us(self, out_path: Path) -> bool:
        key = str(out_path.resolve())
        return any(v.get("out") == key for entry in self.data.values() for v in entry.values())

    def done(self, video: Path, lang: Language) -> Optional[dict]:
        entry = self.data.get(str(video.resolve()), {}).get(tag(lang))
        if entry and Path(entry.get("out", "")).exists():
            return entry
        return None

    def record(self, video: Path, lang: Language, out_path: Path, source: str, fit: float) -> None:
        self.data.setdefault(str(video.resolve()), {})[tag(lang)] = {
            "out": str(out_path.resolve()), "source": source, "fit": fit, "time": time.strftime("%Y-%m-%d %H:%M"),
        }
        try:
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.data, indent=1, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.path)
        except Exception as e:
            log.debug("could not save history: %s", e)


# ---------------------------------------------------------------------------------------
class SubFix:
    def __init__(self, settings: Settings, report: Report = print, progress: Progress = lambda f: None,
                 stop: Optional[threading.Event] = None):
        self.s = settings
        self.report = report
        self.progress = progress
        self.stop = stop or threading.Event()
        self.history = History()

    def _check(self):
        if self.stop.is_set():
            raise Cancelled()

    # -- naming ------------------------------------------------------------------------
    def output_path(self, video: Path, lang: Language, primary: bool) -> Path:
        if self.s.naming == "plain" and primary:
            return video.parent / f"{video.stem}.srt"
        return video.parent / f"{video.stem}.{tag(lang)}.srt"

    def _write(self, video: Path, lang: Language, primary: bool, cues: List[subs_mod.Cue]) -> Path:
        out = self.output_path(video, lang, primary)
        try:
            if out.exists() and not self.history.written_by_us(out):
                bak = out.with_name(out.name + ".bak")
                n = 2
                while bak.exists():
                    bak = out.with_name(f"{out.name}.bak{n}")
                    n += 1
                out.rename(bak)
                self.report(f"   Kept your previous file as {bak.name}")
            subs_mod.write_srt(cues, out, bom=True)
        except PermissionError:
            alt_dir = app_dir() / "subtitles"
            alt_dir.mkdir(exist_ok=True)
            out = alt_dir / out.name
            subs_mod.write_srt(cues, out, bom=True)
            self.report(f"   The video folder is read-only, saved to {out}")
        return out

    # -- main entry ----------------------------------------------------------------------
    def process(self, video: Path, languages: List[Language], user_sub: Optional[Path] = None,
                force: bool = False) -> List[Outcome]:
        video = Path(video)
        self._requested = list(languages)
        results: List[Outcome] = []
        todo = []
        for i, lang in enumerate(languages):
            prev = None if (force or self.s.reprocess or user_sub) else self.history.done(video, lang)
            if prev:
                results.append(Outcome(video, lang, True, "already done earlier (use 'redo' to run again)",
                                       Path(prev["out"]), prev.get("source", "")))
            else:
                todo.append((i, lang))
        if not todo:
            return results

        self.report(f"▶ {video.name}")
        info = media.probe(video)
        if info.audio_streams == 0:
            return results + [Outcome(video, lang, False, "this file has no audio track") for _, lang in todo]
        self.report("   Listening to the movie's audio to find where people speak...")
        self.progress(0.0)
        speech = media.speech_map(video, progress=lambda f: self.progress(f * 0.9), duration=info.duration)
        self._check()
        self.progress(0.9)
        online_cache: dict = {}

        for idx, lang in todo:
            self._check()
            try:
                results.append(self._one_language(video, info, speech, lang, idx == 0, user_sub, online_cache))
            except Cancelled:
                raise
            except Exception as e:
                log.exception("failed")
                results.append(Outcome(video, lang, False, f"error: {e}"))
        self.progress(1.0)
        return results

    # -- one language ----------------------------------------------------------------------
    def _sources(self, video: Path, info: media.MediaInfo, lang: Language, primary: bool,
                 user_sub: Optional[Path], online_cache: dict):
        """Yield subtitle sources to try, best first. Online search happens only if needed."""
        if user_sub:
            yield _Source(f"your file {user_sub.name}", "user", lambda: user_sub.read_bytes())
            return
        # 1) subtitle tracks inside the video file
        tracks = [t for t in info.subtitle_streams if t.is_text and t.language
                  and (parse_language(t.language) is not None)
                  and same_language(parse_language(t.language), lang)]
        tracks.sort(key=lambda t: (t.forced, t.hearing_impaired))
        for t in tracks:
            if t.forced:
                continue

            def grab(t=t):
                with tempfile.TemporaryDirectory() as td:
                    p = Path(td) / "track.srt"
                    return p.read_bytes() if media.extract_subtitle_stream(video, t, p) else None

            yield _Source(f"subtitle track #{t.index + 1} inside the video", "embedded", grab)
        # 2) subtitle files next to the video
        for path, name_lang in local_subtitles(video):
            if name_lang is not None:
                if not same_language(name_lang, lang):
                    continue
            else:
                try:
                    guessed = subs_mod.guess_language(subs_mod.read_file(path, fps=info.fps))
                except Exception:
                    continue
                g = parse_language(guessed) if guessed else None
                if g is not None and not same_language(g, lang):
                    continue
                if g is None and not primary:
                    continue
            yield _Source(f"file {path.name}", "local", lambda p=path: p.read_bytes(), path)
        # 3) online
        if not self.s.search_online:
            return
        key = "results"
        if key not in online_cache:
            self.report("   Searching subtitle sites...")
            try:
                v = finder.make_video(video)
                wanted = set(self._requested) | {lang}
                online_cache[key] = finder.search(v, wanted, finder.provider_configs(self.s))
            except Exception as e:
                self.report(f"   Online search failed: {e}")
                online_cache[key] = []
        cands = [c for c in online_cache[key] if same_language(c.language, lang)]
        if not cands:
            self.report(f"   No {display_name(lang)} subtitles found online.")
        for c in cands[: max(1, int(self.s.max_candidates))]:
            def get(c=c):
                return finder.download(c, finder.provider_configs(self.s))
            yield _Source(c.label + (" (exact file match)" if c.hash_match else ""), "online", get,
                          provider=c.provider)

    def _one_language(self, video, info, speech_npz, lang, primary, user_sub, online_cache) -> Outcome:
        name = display_name(lang)
        self.report(f"   Looking for {name} subtitles...")
        best: Optional[tuple] = None  # (SyncResult, source label)
        tried = 0
        tried_local: List[Path] = []
        limit_hit = False
        blocked = online_cache.setdefault("blocked", set())
        for src in self._sources(video, info, lang, primary, user_sub, online_cache):
            self._check()
            if src.provider and src.provider in blocked:
                continue
            try:
                data = src.get_bytes()
            except finder.DownloadLimit:
                limit_hit = True
                blocked.add(src.provider)
                self.report(f"   {src.provider}: daily download limit reached"
                            + (" (a free OpenSubtitles.com account in Settings raises it)."
                               if "opensubtitles" in src.provider else "."))
                continue
            except Exception as e:
                self.report(f"   Could not get {src.label}: {e}")
                continue
            if not data:
                continue
            tried += 1
            if src.path is not None:
                tried_local.append(src.path)
            self.report(f"   Trying {src.label} ...")
            with tempfile.TemporaryDirectory(prefix="subfix_") as td:
                clean = Path(td) / "in.srt"
                try:
                    cues = subs_mod.normalize(data, clean, fps=info.fps)
                except Exception as e:
                    self.report(f"     unreadable subtitle ({e}), skipping")
                    continue
                if len(cues) < 10:
                    self.report("     too few lines, skipping")
                    continue
                if src.kind in ("online", "local") and not user_sub:
                    g = subs_mod.guess_language(cues)
                    gl = parse_language(g) if g else None
                    if gl is not None and not same_language(gl, lang):
                        self.report(f"     this file is actually in '{g}', skipping")
                        continue
                try:
                    res = synchronize(speech_npz, clean, fix_cuts=self.s.fix_cuts)
                except Exception as e:
                    log.exception("sync failed")
                    self.report(f"     could not sync: {e}")
                    continue
            self.report(f"     fit: {res.fit.label} ({res.describe()})")
            if best is None or res.fit.z > best[0].fit.z:
                best = (res, src.label)
            if res.fit.is_excellent or (res.fit.is_good and (src.kind in ("user", "embedded")
                                                             or "exact file match" in src.label)):
                break
            if res.fit.is_good and tried >= 2:
                break

        if (best is None or not best[0].fit.is_usable) and self.s.ai_fallback and not user_sub:
            if ai.available():
                cues = ai.transcribe(video, lang, self.s.whisper_model, report=lambda m: self.report("   " + m),
                                     progress=lambda f: self.progress(f), should_stop=self.stop.is_set)
                if cues:
                    out = self._write(video, lang, primary, cues)
                    self.history.record(video, lang, out, "AI speech recognition", 99.0)
                    return Outcome(video, lang, True, "created by AI speech recognition (timed from the audio)",
                                   out, "AI speech recognition")
            else:
                self.report("   (AI fallback is on, but the AI add-on is not installed - see README)")

        if best is None:
            if limit_hit:
                return Outcome(video, lang, False, "download limit reached on the subtitle site - try again "
                                                   "tomorrow or add a free OpenSubtitles.com account in Settings")
            return Outcome(video, lang, False, f"no {name} subtitles found")
        res, label = best
        if not res.fit.is_usable:
            msg = (f"best candidate fits poorly ({res.fit.label}); saved anyway - it may belong to a different "
                   f"version of this video")
        elif res.segments == 1 and abs(res.offset) < 0.15 and abs(res.scale - 1.0) < 0.0005:
            msg = f"was already in sync (fit {res.fit.label})"
        else:
            msg = f"{res.describe()} - fit {res.fit.label}"
        out = self._write(video, lang, primary, res.cues)
        self._retire(tried_local, out)
        self.history.record(video, lang, out, label, res.fit.z)
        return Outcome(video, lang, True, f"{msg} [from {label}]", out, label, res)

    def _retire(self, files: List[Path], keep: Path) -> None:
        """Rename old out-of-sync files so players don't load them next to the fixed one."""
        for f in files:
            try:
                if not f.exists() or f.resolve() == keep.resolve() or self.history.written_by_us(f):
                    continue
                bak = f.with_name(f.name + ".bak")
                n = 2
                while bak.exists():
                    bak = f.with_name(f"{f.name}.bak{n}")
                    n += 1
                f.rename(bak)
                self.report(f"   Renamed your old file to {bak.name} so players load the fixed one")
            except OSError as e:
                log.debug("could not rename %s: %s", f, e)


def parse_languages(items: Iterable[str]) -> List[Language]:
    out = []
    for it in items:
        for part in re.split(r"[,;]", it):
            part = part.strip()
            if not part:
                continue
            lang = parse_language(part)
            if lang is None:
                raise ValueError(f"Unknown language: {part!r}")
            if not any(same_language(lang, o) and tag(lang) == tag(o) for o in out):
                out.append(lang)
    return out
