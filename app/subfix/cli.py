"""Command line: subfix MOVIE_OR_FOLDER [-l de -l en] ..."""
from __future__ import annotations

import argparse
import logging
import os
import sys
import threading
import time
from pathlib import Path
from typing import List, Optional

from . import __version__
from .config import Settings, app_dir

log = logging.getLogger("subfix")


def setup_logging(verbose: bool = False, to_console: bool = True) -> Path:
    """Log file always; console only when there is one (pythonw has no stderr)."""
    if sys.stderr is None or sys.stdout is None:
        # started without a console (pythonw / Send To / VLC): give libraries a safe place to write
        sink = open(app_dir() / "subfix-console.log", "a", encoding="utf-8", errors="replace")
        sys.stdout = sys.stdout or sink
        sys.stderr = sys.stderr or sink
        to_console = False
    log_path = app_dir() / "subfix.log"
    try:
        if log_path.exists() and log_path.stat().st_size > 2_000_000:
            log_path.replace(log_path.with_suffix(".old.log"))
    except OSError:
        pass
    root = logging.getLogger()
    for h in list(root.handlers):
        root.removeHandler(h)
    fh = logging.FileHandler(log_path, encoding="utf-8")
    fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    fh.setLevel(logging.DEBUG if verbose else logging.INFO)
    root.addHandler(fh)
    root.setLevel(logging.DEBUG if verbose else logging.INFO)
    if to_console and verbose:
        ch = logging.StreamHandler()
        ch.setLevel(logging.DEBUG)
        root.addHandler(ch)
    # third-party chatter stays in the log file only
    for name in ("ffsubsync", "subliminal", "urllib3", "stevedore", "rebulk", "guessit", "enzyme", "knowit"):
        logging.getLogger(name).setLevel(logging.DEBUG if verbose else logging.WARNING)
    os.environ.setdefault("TQDM_DISABLE", "1")
    return log_path


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="subfix",
        description="Find subtitles in your language and fix their timing automatically. "
                    "The result is saved next to the video, so VLC and other players load it by themselves.",
    )
    p.add_argument("paths", nargs="*", help="video files and/or folders (folders are searched, e.g. a whole season)")
    p.add_argument("-l", "--lang", action="append", default=[],
                   help="subtitle language, e.g. -l de or -l German. Repeat for more (-l de -l en). "
                        "Default: the languages saved in the app")
    p.add_argument("-s", "--sub", type=Path, help="only fix the timing of this subtitle file (no download)")
    p.add_argument("--offline", action="store_true", help="don't search online; only use subtitles already on disk")
    p.add_argument("--ai", action="store_true", help="if nothing fits, create subtitles from the audio with AI (needs the AI add-on)")
    p.add_argument("--no-cuts", action="store_true", help="only allow one overall shift/stretch (no scene-cut correction)")
    p.add_argument("--naming", choices=["plain", "lang"], help="plain: Movie.srt, lang: Movie.de.srt")
    p.add_argument("--redo", action="store_true", help="process videos again even if SubFix already did them")
    p.add_argument("--save-langs", action="store_true", help="remember the -l languages as the new default")
    p.add_argument("-v", "--verbose", action="store_true", help="show technical details")
    p.add_argument("--gui", action="store_true", help="open the window (optionally with the given videos)")
    p.add_argument("--auto", action="store_true", help="with --gui: start right away")
    p.add_argument("--vlc-request", type=Path, help=argparse.SUPPRESS)
    p.add_argument("--install-integrations", action="store_true",
                   help="(re)install the VLC extension and the right-click/Send To entries")
    p.add_argument("--uninstall-integrations", action="store_true", help=argparse.SUPPRESS)
    p.add_argument("--version", action="version", version=f"SubFix {__version__}")
    return p


def run_cli(args, settings: Settings) -> int:
    from .core import Cancelled, SubFix, find_videos, parse_languages

    if args.sub and len(args.paths) != 1:
        print("--sub works with exactly one video")
        return 2
    try:
        langs = parse_languages(args.lang or settings.languages)
    except ValueError as e:
        print(e)
        return 2
    if args.save_langs and args.lang:
        settings.languages = [str(l) for l in langs]
        settings.save()
    if args.offline:
        settings.search_online = False
    if args.ai:
        settings.ai_fallback = True
    if args.no_cuts:
        settings.fix_cuts = False
    if args.naming:
        settings.naming = args.naming
    videos = find_videos(Path(p) for p in args.paths)
    if not videos:
        print("No video files found in: " + ", ".join(args.paths))
        return 1

    def progress(f):
        if f is None or not sys.stdout.isatty():
            return
        bar = int(f * 30)
        sys.stdout.write("\r   [" + "#" * bar + "." * (30 - bar) + f"] {int(f * 100):3d}%")
        sys.stdout.flush()
        if f >= 1.0:
            sys.stdout.write("\r" + " " * 45 + "\r")

    def report(msg):
        if sys.stdout.isatty():
            sys.stdout.write("\r" + " " * 45 + "\r")
        print(msg, flush=True)

    fixer = SubFix(settings, report=report, progress=progress)
    failures = 0
    try:
        for v in videos:
            try:
                outcomes = fixer.process(v, langs, user_sub=args.sub, force=args.redo)
            except (KeyboardInterrupt, Cancelled):
                raise
            except Exception as e:
                log.exception("processing %s failed", v)
                print(f"   ✘ {v.name}: {e}", flush=True)
                failures += 1
                continue
            for o in outcomes:
                print(("   ✔ " if o.ok else "   ✘ ") + o.summary(), flush=True)
                failures += 0 if o.ok else 1
    except KeyboardInterrupt:
        print("\nStopped.")
        return 130
    except Cancelled:
        return 130
    return 1 if failures else 0


def run_vlc_request(req: Path, settings: Settings) -> int:
    """Called by the VLC extension in the background. Talks back through a status file."""
    from .core import SubFix, parse_languages

    status = req.with_name("subfix-status.txt")

    def write_status(*parts):
        tmp = status.with_suffix(".tmp")
        tmp.write_text("|".join(str(p).replace("|", "/").replace("\n", " ") for p in parts) + "\n", encoding="utf-8")
        os.replace(tmp, status)

    try:
        lines = req.read_text(encoding="utf-8-sig").splitlines()
        video = Path(lines[0].strip())
        lang_text = lines[1].strip() if len(lines) > 1 else ""
        langs = parse_languages([lang_text] if lang_text else settings.languages)
    except Exception as e:
        write_status("ERROR", f"bad request: {e}")
        return 2
    write_status("RUNNING", "Starting...")
    last = {"msg": "Working..."}

    def report(msg):
        msg = msg.strip().lstrip("▶ ").strip()
        if msg:
            last["msg"] = msg
            write_status("RUNNING", msg)

    def progress(f):
        if f is not None:
            write_status("RUNNING", f"{last['msg']} ({int(f * 100)}%)")

    try:
        outcomes = SubFix(settings, report=report, progress=progress).process(video, langs, force=True)
    except Exception as e:
        log.exception("vlc request failed")
        write_status("ERROR", str(e))
        return 1
    good = [o for o in outcomes if o.ok and o.out_path]
    if not good:
        write_status("ERROR", "; ".join(o.message for o in outcomes) or "nothing found")
        return 1
    o = good[0]
    write_status("DONE", str(o.out_path), f"{o.message}")
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    args = build_parser().parse_args(argv)
    setup_logging(args.verbose, to_console=not (args.gui or args.vlc_request))
    settings = Settings.load()
    if args.install_integrations:
        from .integrations import install_all

        for line in install_all():
            print(line)
        return 0
    if args.uninstall_integrations:
        from .integrations import uninstall_all

        for line in uninstall_all():
            print(line)
        return 0
    if args.vlc_request:
        return run_vlc_request(args.vlc_request, settings)
    if args.gui or not args.paths:
        try:
            from .gui import run_gui
        except ImportError as e:
            print(f"The SubFix window needs Tkinter, which this Python doesn't have ({e}).\n"
                  "Install Python from python.org (includes Tkinter) or your system's python3-tk package,\n"
                  "or use the command line: subfix MOVIE.mkv -l de")
            return 2
        return run_gui([Path(p) for p in args.paths], auto_start=args.auto)
    return run_cli(args, settings)


if __name__ == "__main__":
    sys.exit(main())
