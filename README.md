# SubFix – subtitles that fit

SubFix finds subtitles in your language and fixes their timing to the movie's actual audio, so
you don't have to download, test and shift subtitles by hand. It saves the fixed file next to
the video, so VLC, Windows Media Player / Films & TV, mpv, MPC-HC, IINA, Kodi, Plex and
Jellyfin load it automatically.

## What it fixes

| Problem you see while watching | What SubFix does |
|---|---|
| Subtitles are always a few seconds early or late | Finds the exact shift |
| They start fine but drift further off as the movie goes on | Detects the frame-rate mismatch (23.976 / 24 / 25 fps) and stretches the timing |
| They're fine, then suddenly off after a certain scene | Detects a different cut (added or removed scenes, ad breaks) and corrects each part separately |
| Wrong subtitle file (another version or another movie) | Scores how well each file matches the speech, and tries the next download |
| Garbled characters (Ã¤ instead of ä) | Saves everything as clean UTF-8 |
| Ads like "Subtitles by … www…" | Removes them |

**How it works:** SubFix listens to the movie's soundtrack and maps where people speak, down to
1/100 s. It then lines up the subtitle file against that map. This works for any spoken
language and subtitle language, because it matches *when* people speak, not *what* they say. The
map is cached, so a second run on the same video takes a few seconds.

**Where subtitles come from (in this order):**
1. A subtitle track already inside the video file, in your language.
2. A subtitle file next to the video (for example `Movie.srt`, `Movie.de.srt`, `Subs/German.srt`).
3. Subtitle sites: OpenSubtitles.com, Podnapisi, Addic7ed/Gestdown (TV), TVsubtitles, BSPlayer and others.
   If the first download doesn't fit well, SubFix tries the next one (up to 4 by default).
4. (Optional AI add-on) If nothing fits, SubFix writes subtitles from the audio with Whisper, in the
   spoken language or translated into English.

## Install

Unzip the folder anywhere, then:

- **Windows:** double-click **`Install SubFix (Windows).bat`**. If Windows says "Windows protected
  your PC", click *More info → Run anyway*. If you don't have Python, the installer gets
  Python 3.12 for you through winget.
- **Mac:** double-click **`Install SubFix (Mac).command`**. If macOS blocks it, right-click it →
  *Open → Open*. If you don't have Python, the installer offers to download a private copy.
- **Linux:** run `bash install-linux.sh`.

Installation needs no admin rights and takes a few minutes, mostly downloading. SubFix brings its
own ffmpeg. To remove SubFix on Windows, run `Uninstall SubFix (Windows).bat`.

## Use

**First time:** open SubFix, pick your subtitle language (and a second one if you like), and press
*Fix subtitles*. SubFix remembers the languages.

Then use whichever way you prefer:

- **From VLC, while the movie plays:** *View → SubFix* (on a Mac: *VLC menu → Extensions → SubFix*)
  → *Fix subtitles for this video*. After about a minute on the first run, the fixed subtitles
  load into the running movie. Restart VLC once after installing so the menu entry shows up.
- **Right-click the video (Windows):** *Send to → SubFix (fix subtitles)*.
  **Mac:** drag the video onto SubFix.app. **Linux:** *Open with → SubFix*.
- **A whole season:** in SubFix, click *Add folder*, choose the season folder, and press
  *Fix subtitles*. Episodes it already handled are skipped.
- **You already have a subtitle file:** choose it under *Use my own subtitle file*. SubFix only
  fixes its timing and downloads nothing.
- **Command line:** `subfix "Movie.mkv" -l de`, `subfix "Season 1" -l de -l en`,
  `subfix Movie.mkv --sub old.srt`, `subfix --help`.

**What you get:** `Movie.srt` next to `Movie.mkv`, plus `Movie.en.srt` and so on for extra
languages. If a subtitle file with the same name already existed, SubFix keeps it as
`Movie.srt.bak`. Old out-of-sync files it used are renamed to `….bak`, so your player doesn't load
them. In Settings you can switch to `Movie.de.srt`-style names for every language.

**Fit rating:** each result is rated *excellent*, *good*, *uncertain* or *poor*. *Uncertain* or *poor*
usually means that no subtitle online matches your version of the video.

## Downloads and accounts

SubFix works without any account. OpenSubtitles.com limits how many subtitles one internet
connection can download per day. If you reach that limit, create a free account at
opensubtitles.com and enter it under *Settings*. The password is stored in plain text in your
user settings file on this computer.

## Good to know

- The first run on a movie takes about 20 to 60 seconds while SubFix listens to the audio.
  After that, it's instant.
- SubFix needs video files on your computer. It doesn't work on streams.
- VLC installed from Snap or Flatpak on Linux is sandboxed and can't start SubFix. Use
  *Open with → SubFix* instead.
- If SubFix can't write into the video folder (for example on a read-only drive), it saves the
  subtitle to its settings folder and tells you where.
- Settings and the log are in `%APPDATA%\SubFix` (Windows), `~/Library/Application Support/SubFix`
  (Mac) or `~/.config/subfix` (Linux).

## Credits

SubFix is built on [ffsubsync](https://github.com/smacke/ffsubsync) (audio-based sync),
[subliminal](https://github.com/Diaoul/subliminal) (subtitle search), [ffmpeg](https://ffmpeg.org),
and optionally [faster-whisper](https://github.com/SYSTRAN/faster-whisper).
