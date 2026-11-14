# SubFix – subtitles that fit

SubFix gets you subtitles in your language that are in time with what you're watching. It comes
in two parts:

- **Desktop app**, for video files on your computer. It finds subtitles and fixes their timing to
  the movie's audio.
- **Browser extension**, for Prime Video in Chrome, Edge or Firefox. It takes a subtitle file you
  load and puts it in time over the video. It's still in development and not on the extension
  stores yet.

## Desktop app

### What it fixes

| Problem you see | What SubFix does |
|---|---|
| Subtitles are always a few seconds early or late | Finds the exact shift |
| They drift further off as the movie goes on | Fixes the frame-rate mismatch (23.976 / 24 / 25 fps) |
| They're fine, then suddenly off after a scene | Finds the different cut and corrects each part separately |
| Wrong subtitle file (another version or movie) | Notices the bad fit and tries the next download |
| Garbled characters (Ã¤ instead of ä) | Saves everything as clean UTF-8 |
| Ads like "Subtitles by … www…" | Removes them |

SubFix listens to the soundtrack and maps where people speak, then lines the subtitles up with
that map. This works for any language, because it matches *when* people speak, not *what* they
say.

Subtitles come from, in this order:
1. A subtitle track inside the video file.
2. A subtitle file next to the video (`Movie.srt`, `Movie.de.srt`, `Subs/German.srt`).
3. Subtitle sites such as OpenSubtitles.com, Podnapisi and Addic7ed. If a download doesn't fit,
   SubFix tries the next one (up to 4).
4. Optional AI add-on (the installer asks about it): if nothing fits, SubFix writes subtitles
   from the audio with Whisper.

### Install

Unzip the folder anywhere, then:

- **Windows:** double-click `Install SubFix (Windows).bat`. If Windows says "Windows protected
  your PC", click *More info → Run anyway*. To remove SubFix, run `Uninstall SubFix (Windows).bat`.
- **Mac:** double-click `Install SubFix (Mac).command`. If macOS blocks it, right-click it →
  *Open → Open*.
- **Linux:** run `bash install-linux.sh`.

You don't need admin rights or ffmpeg. If Python is missing, the installer offers to get it.

### Use

The first time, open SubFix, pick your subtitle language (and a second one if you like), and press
*Fix subtitles*. SubFix remembers your languages. After that, use whichever way you like:

- **VLC, while the movie plays:** *View → SubFix* (Mac: *VLC menu → Extensions → SubFix*) →
  *Fix subtitles for this video*. Restart VLC once after installing so the menu shows up.
- **Right-click the video:** *Send to → SubFix* (Windows), drag it onto SubFix.app (Mac), or
  *Open with → SubFix* (Linux).
- **A whole season:** click *Add folder* and pick the season folder. Episodes already done are
  skipped.
- **Your own subtitle file:** choose it under *Use my own subtitle file*. SubFix only fixes its
  timing.
- **Command line:** `subfix "Movie.mkv" -l de`, `subfix "Season 1" -l de -l en`,
  `subfix Movie.mkv --sub old.srt`, `subfix --help`.

You get `Movie.srt` next to `Movie.mkv` (plus `Movie.en.srt` and so on for extra languages), so
VLC, mpv, MPC-HC, IINA, Kodi, Plex, Jellyfin and Windows players load it automatically. Files
SubFix replaces are kept as `….bak`.

Each result is rated *excellent*, *good*, *uncertain* or *poor*. *Uncertain* or *poor* usually
means no subtitle online matches your version of the video.

### Good to know

- The first run on a movie takes 20 to 60 seconds while SubFix listens to the audio. After that,
  it's instant.
- No account is needed. If you hit OpenSubtitles' daily download limit, create a free account at
  opensubtitles.com and enter it under *Settings* (the password is stored in plain text on this
  computer).
- VLC from Snap or Flatpak on Linux can't start SubFix. Use *Open with → SubFix* instead.
- Settings and the log are in `%APPDATA%\SubFix` (Windows), `~/Library/Application Support/SubFix`
  (Mac) or `~/.config/subfix` (Linux).

## Browser extension (Prime Video)

The extension finds subtitles in your language on OpenSubtitles and syncs them to Prime Video's
own subtitle timing, so they show over the video in time, and Prime's subtitles are hidden. This
works on primevideo.com and Prime Video on Amazon sites, for films and series episodes.

### Install

The extension isn't on the Chrome Web Store or Firefox Add-ons yet, so you build it once and
load it yourself.

1. **Get the code.** On this GitHub page, click *Code → Download ZIP*, then unzip it.
2. **Install Node.js.** Get the LTS version from [nodejs.org](https://nodejs.org) (version 20 or
   newer) and install it.
3. **Build the extension.** Open a terminal in the `extension` folder and run:
   ```
   npm install
   npm run build
   ```
   This creates the `extension/dist` folder.
4. **Load it into your browser:**
   - **Chrome or Edge:** go to `chrome://extensions` (Edge: `edge://extensions`), turn on
     *Developer mode*, click *Load unpacked*, and pick the `extension/dist` folder.
   - **Firefox (140 or newer) — permanent install (`.xpi`):**
     1. Create free Mozilla Add-ons API keys at [addons.mozilla.org/developers/addon/api/key](https://addons.mozilla.org/developers/addon/api/key/) and set `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` in `.env` (see `.env.example`).
     2. In `extension`, run `npm run sign:firefox`. This signs an unlisted build and writes `extension/web-ext-artifacts/*.xpi`.
     3. Open `about:addons` → gear icon → *Install Add-on From File…* and pick that `.xpi`. (For Firefox Developer Edition / Nightly / ESR with `xpinstall.signatures.required` set to `false` in `about:config`, `npm run pack` builds an unsigned `.zip` you can install directly the same way.)
   - **Firefox — quick temporary test:** go to `about:debugging#/runtime/this-firefox`, click
     *Load Temporary Add-on…*, and pick `extension/dist/manifest.json`. Firefox removes temporary add-ons when it restarts.
5. **Pin it.** Click the puzzle-piece icon in the toolbar and pin SubFix.

To update, download the new code, run `npm run build` again, and click *Reload* on SubFix in
`chrome://extensions` or `about:debugging`.

### Use

The first time, click the SubFix icon and open *Settings* at the bottom of the card:
- Pick your subtitle language (and a second one if you like).
- Paste your OpenSubtitles API key. It's free: log in at opensubtitles.com, open *API consumers*,
  and create one.
- Optionally log in with a free OpenSubtitles account: 20 downloads a day instead of 5.
- In Firefox, click *Grant access to OpenSubtitles* if it shows.

Then:
1. Start a film on Prime Video. Any of Prime's subtitles can stay on; SubFix uses them for timing.
2. Click the SubFix icon. The card asks *Is this <Title> (<Year>)?* Click *Yes*, or *No* to type
   the title and year.
3. Within a few seconds your subtitles appear in time, including in fullscreen. The card shows
   the fit (*excellent* or *good*) and the release it used. SubFix remembers that file for the
   film, so next time it's instant and uses no download.

*Turn off subtitles* brings Prime's own back; × closes the card. If no file fits, *Search* again
to try the next files. *Load file…* syncs a subtitle file from your computer the same way.

If nothing happens in Firefox, open `about:addons` → SubFix → *Permissions* and allow the Prime
Video and Amazon sites.

## For developers

- Desktop app: `cd app && pip install -e . pytest ruff`, then `ruff check .` and `pytest`.
- Extension: `cd extension && npm install`, then `npm test`, `npm run typecheck` and
  `npm run test:e2e` (browser tests; run `npx playwright install chromium` once first). Progress
  and test notes are in `extension/PROGRESS.md`.

## Credits

SubFix is built on [ffsubsync](https://github.com/smacke/ffsubsync) (audio-based sync),
[subliminal](https://github.com/Diaoul/subliminal) (subtitle search), [ffmpeg](https://ffmpeg.org),
and optionally [faster-whisper](https://github.com/SYSTRAN/faster-whisper).
