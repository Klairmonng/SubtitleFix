"""User settings and app folders (one JSON file per user)."""
from __future__ import annotations

import json
import os
import platform
from dataclasses import asdict, dataclass, field
from pathlib import Path


def app_dir() -> Path:
    if os.environ.get("SUBFIX_HOME"):
        d = Path(os.environ["SUBFIX_HOME"])
    elif platform.system() == "Windows":
        d = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "SubFix"
    elif platform.system() == "Darwin":
        d = Path.home() / "Library" / "Application Support" / "SubFix"
    else:
        d = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "subfix"
    d.mkdir(parents=True, exist_ok=True)
    return d


def cache_dir() -> Path:
    d = app_dir() / "cache"
    d.mkdir(parents=True, exist_ok=True)
    return d


@dataclass
class Settings:
    # Wanted subtitle languages, most wanted first ("de", "en", "pt-BR" ...)
    languages: list = field(default_factory=lambda: ["en"])
    # "plain": first language -> Movie.srt (works in every player, incl. Windows Media Player / Films & TV)
    # "lang":  always Movie.<lang>.srt
    naming: str = "plain"
    search_online: bool = True
    # How many downloaded candidates to try when the first one doesn't fit well
    max_candidates: int = 4
    # Allow correcting a different cut (scenes added/removed, ad breaks)
    fix_cuts: bool = True
    # Optional free OpenSubtitles.com account - raises the daily download limit
    opensubtitles_username: str = ""
    opensubtitles_password: str = ""
    opensubtitles_apikey: str = ""
    # AI fallback: generate subtitles from the audio when none can be found
    ai_fallback: bool = False
    whisper_model: str = "small"
    # Keep going in folder mode even if a video already has a SubFix subtitle
    reprocess: bool = False

    @classmethod
    def path(cls) -> Path:
        return app_dir() / "settings.json"

    @classmethod
    def load(cls) -> "Settings":
        s = cls()
        try:
            data = json.loads(cls.path().read_text(encoding="utf-8"))
            for k, v in data.items():
                if hasattr(s, k):
                    setattr(s, k, v)
        except FileNotFoundError:
            pass
        except Exception:
            pass
        if not s.languages:
            s.languages = ["en"]
        return s

    def save(self) -> None:
        p = self.path()
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(asdict(self), indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, p)
