"""Finding subtitles online (via subliminal's providers)."""
from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, List, Optional

from babelfish import Language

log = logging.getLogger("subfix")

_configured = False

# Providers that work without an account. OpenSubtitles.com is used through a small
# wrapper (below) that also allows anonymous downloads and survives paging errors.
DEFAULT_PROVIDERS = [
    "opensubtitlescom_subfix",
    "podnapisi",
    "gestdown",
    "tvsubtitles",
    "bsplayer",
    "subtis",
    "subtitulamos",
    "napiprojekt",
]


def _setup() -> None:
    global _configured
    if _configured:
        return
    from subliminal import region
    from subliminal.extensions import provider_manager

    try:
        region.configure("dogpile.cache.memory")
    except Exception:
        pass  # already configured
    if "opensubtitlescom_subfix" not in provider_manager.names():
        provider_manager.register("opensubtitlescom_subfix = subfix.finder:OpenSubtitlesComSubFix")
    _configured = True


# --- OpenSubtitles.com wrapper ----------------------------------------------------------
from subliminal.providers.opensubtitlescom import (  # noqa: E402
    OpenSubtitlesComProvider,
    OpenSubtitlesComSubtitle,
)
from subliminal.exceptions import ProviderError  # noqa: E402
from subliminal.video import Episode, Movie  # noqa: E402


class OpenSubtitlesComSubFixSubtitle(OpenSubtitlesComSubtitle):
    provider_name = "opensubtitlescom_subfix"


class OpenSubtitlesComSubFix(OpenSubtitlesComProvider):
    """OpenSubtitles.com: anonymous downloads allowed, year used for movies, paging-safe."""

    subtitle_class = OpenSubtitlesComSubFixSubtitle

    def __init__(self, username=None, password=None, *, apikey=None, max_result_pages=2, timeout=20):
        super().__init__(username or None, password or None, apikey=apikey or None,
                         max_result_pages=max_result_pages, timeout=timeout)

    def _search(self, **params: Any):
        page = 1
        while True:
            try:
                response = self.api_get("subtitles", {"page": page, **params})
            except ProviderError:
                if page == 1:
                    raise
                break
            if not response or not response.get("data"):
                break
            yield from response["data"]
            page += 1
            if self.max_result_pages > 0 and page > self.max_result_pages:
                break
            if page > int(response.get("total_pages") or 0):
                break

    def list_subtitles(self, video, languages):
        query = season = episode = year = None
        if isinstance(video, Episode):
            query, season, episode = video.series, video.season, video.episode
        elif isinstance(video, Movie):
            query, year = video.title, video.year
        return self.query(
            languages,
            moviehash=video.hashes.get("opensubtitles"),
            imdb_id=video.imdb_id,
            query=query,
            season=season,
            episode=episode,
            year=year,
            allow_machine_translated=False,
            sort_by_download_count=True,
        )

    def download_subtitle(self, subtitle):
        """Download with or without an account; a used-up daily quota raises DownloadLimitExceeded."""
        from subliminal.exceptions import AuthenticationError, DownloadLimitExceeded

        if self.username and self.password and not self.check_token():
            self.login()
        body = {"file_id": subtitle.file_id, "file_name": subtitle.file_name, "sub_format": self.subtitle_format}
        r = self.session.post(self.server_url + "download", json=body, timeout=self.timeout)
        try:
            data = r.json()
        except ValueError:
            data = {}
        message = str(data.get("message", ""))
        remaining = data.get("remaining")
        if (remaining is not None and int(remaining) < 0) or "allowed" in message.lower() or r.status_code == 407:
            raise DownloadLimitExceeded(message or "OpenSubtitles daily download limit reached")
        if r.status_code == 401:
            raise AuthenticationError("OpenSubtitles.com login failed - check the account in Settings")
        if r.status_code != 200 or "link" not in data:
            raise ProviderError(f"OpenSubtitles download failed ({r.status_code}) {message}".strip())
        dl = self.session.get(data["link"], timeout=self.timeout)
        if dl.status_code == 200 and dl.content:
            subtitle.set_content(dl.content)


# --- search -----------------------------------------------------------------------------
@dataclass
class Candidate:
    subtitle: Any  # subliminal Subtitle
    score: int
    provider: str
    language: Language
    release: str
    hash_match: bool

    @property
    def label(self) -> str:
        rel = self.release or "(no release name)"
        return f"{self.provider}: {rel}"


def _release_name(sub) -> str:
    for attr in ("release", "movie_release_name", "releases", "version", "release_group", "filename", "file_name"):
        v = getattr(sub, attr, None)
        if v:
            if isinstance(v, (list, tuple, set)):
                v = next(iter(v), "")
            return str(v)[:90]
    return ""


def make_video(path: Path):
    _setup()
    from subliminal import scan_video, refine

    video = scan_video(str(path))
    try:
        refine(video, refiners=("hash", "metadata"))
    except Exception as e:
        log.debug("refine failed: %s", e)
    return video


def search(video, languages: Iterable[Language], provider_configs: dict,
           providers: Optional[List[str]] = None) -> List[Candidate]:
    """All matching subtitles, best first (release/hash match, then popularity)."""
    _setup()
    from subliminal import AsyncProviderPool, compute_score

    langs = set(languages)
    out: List[Candidate] = []
    with AsyncProviderPool(max_workers=6, providers=providers or DEFAULT_PROVIDERS,
                           provider_configs=provider_configs) as pool:
        found = pool.list_subtitles(video, langs)
    for s in found:
        if getattr(s, "foreign_only", False):
            continue  # "forced" subs only cover foreign-language parts
        try:
            score = compute_score(s, video)
        except Exception:
            score = 0
        matches = set()
        try:
            matches = s.get_matches(video)
        except Exception:
            pass
        out.append(Candidate(s, score, s.provider_name.replace("_subfix", ""), s.language,
                             _release_name(s), "hash" in matches))
    out.sort(key=lambda c: (c.hash_match, c.score, not getattr(c.subtitle, "hearing_impaired", False)), reverse=True)
    return out


class DownloadLimit(Exception):
    pass


def download(candidate: Candidate, provider_configs: dict) -> Optional[bytes]:
    """Download one subtitle. Raises DownloadLimit when the site's daily quota is used up."""
    _setup()
    from subliminal import ProviderPool
    from subliminal.exceptions import DownloadLimitExceeded

    name = candidate.subtitle.provider_name
    with ProviderPool(providers=[name], provider_configs=provider_configs) as pool:
        try:
            pool[name].download_subtitle(candidate.subtitle)
        except DownloadLimitExceeded as e:
            raise DownloadLimit(str(e) or name) from e
        except Exception as e:
            if "DownloadLimitReached" in type(e).__name__ or "quota" in str(e).lower():
                raise DownloadLimit(str(e) or name) from e
            log.info("Download from %s failed: %s", candidate.provider, e)
            return None
    content = candidate.subtitle.content
    if not content:
        return None
    try:
        if not candidate.subtitle.is_valid():
            log.info("Downloaded subtitle from %s is not valid", candidate.provider)
            return None
    except Exception:
        pass
    return content


def provider_configs(settings) -> dict:
    cfg = {}
    os_cfg = {}
    if settings.opensubtitles_username and settings.opensubtitles_password:
        os_cfg.update(username=settings.opensubtitles_username, password=settings.opensubtitles_password)
    if settings.opensubtitles_apikey:
        os_cfg["apikey"] = settings.opensubtitles_apikey
    cfg["opensubtitlescom_subfix"] = os_cfg
    return cfg
