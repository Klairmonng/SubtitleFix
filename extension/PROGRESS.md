# SubFix extension: progress

## Status

| Phase | State |
|---|---|
| 1. Prime proof | Built, waiting for your test on real Prime |
| 2. Sub-to-sub sync engine | Not started |
| 3. Detection + search | Not started |
| 4. Audio path | Not started |
| 5. More sites + polish | Not started |

## Phase 1: Prime proof

What it does:
- `src/page/hook.ts` runs in the page at `document_start`, wraps `fetch` and `XMLHttpRequest`, and reads every response whose URL contains `PlaybackResources`. It collects any object with a `url` + `languageCode` that looks like a subtitle file. Tracks are fetched with the page's own `fetch`.
- `src/core/ttml.ts` + `src/core/xml.ts` parse TTML/DFXP (ticks, clock time, frames, `dur`, nested containers) with no DOM, so they run in Node. `src/core/srt.ts` parses SRT/VTT.
- `src/content/overlay.ts` draws cues over the largest video, timed to `video.currentTime`, hides `.atvwebplayersdk-captions-overlay`, and moves into the fullscreen element.
- `src/content/panel.ts` is a temporary test panel (toolbar icon toggles it).
- `src/content/timingcheck.ts` is a diagnostic: when Prime shows a caption line that matches a cue in a track we read, it logs `video.currentTime` minus that cue's start. Near 0 means Prime's track times map straight onto `video.currentTime`.

Results so far:
- Unit tests (`npm test`): 5/5 pass (SRT, VTT, TTML ticks/frames/offsets, cue lookup).
- Mock Prime page in headless Chromium: 2 tracks found from a `GetVodPlaybackResources` XHR, both parsed, SRT shown over the video in fullscreen, native caption layer hidden.
- One build runs in Chrome/Edge (and other Chromium browsers) and Firefox 140+. `web-ext lint`: 0 errors; 2 expected warnings (Firefox ignores `service_worker` and uses `scripts`; Firefox for Android not targeted).
- Real Prime (your test, Chrome, 2026-10-01): tracks read for 2 languages on 2 titles (Fall: nl-nl 873 cues, fr-fr forced 10; second title: en-us SDH 2360, es-es 1517). Overlay showed `Fall 2022.en-en.srt` at wrong times: the file starts 24 s before and ends 4 min before Prime's Dutch track, so it is from a different release. An empty box showed between lines (fixed).
- Firefox not run here (no Firefox in the build container).

### Test on Prime

Build:
1. Install Node 20+. In `extension/`: `npm install`, then `npm run build`.
2. Load it:
   - Firefox: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, pick `extension/dist/manifest.json`. It stays loaded until Firefox restarts. Pin SubFix from the puzzle-piece menu. If nothing happens on Prime, open `about:addons` → SubFix → Permissions and allow the Prime/Amazon sites.
   - Chrome/Edge: open `chrome://extensions`, turn on Developer mode, **Load unpacked**, pick `extension/dist`. Pin the SubFix icon.

Test A, reading tracks (2 titles):
1. Open a Prime title page, press F12 (Firefox: Ctrl+Shift+K), go to Console, type `SubFix` in the filter box.
2. Start playback. Expect `[SubFix] Found N subtitle tracks …` and one `[SubFix] Track … N cues, first …, last …` line.
3. Click the SubFix icon. Click **Read** on a second language. Expect another `Track …` line.
4. Repeat on a second title.

Test B, overlay:
1. Get an `.srt` for that title that you know is in time (or any `.srt`; a constant offset is the file's fault, not the overlay's).
2. In the panel click **Load subtitle file…** and pick it. Lines appear at the bottom of the video and Prime's own subtitles disappear.
3. Go fullscreen. The lines must still show. Pause, seek back and forward: the lines must follow.

Test C, timing check (tells whether the overlay clock is right):
1. Reload the page, don't load a file. Turn on Prime's Dutch subtitles in the player.
2. Open the panel and click **Read** on the Dutch track. Play for a minute.
3. Expect `[SubFix] Timing check: … offset +0.xx s` lines.

Report back:
- Which browser and version you tested in.
- The `[SubFix]` console lines for both titles (copy/paste).
- If no `Found … tracks` line: any `Playback resources without subtitle tracks …` line, and the site URL you used (primevideo.com or amazon.xx).
- A few `Timing check` lines.
- Overlay: visible in fullscreen (yes/no), follows pause/seek (yes/no), Prime's subtitles hidden (yes/no), and a screenshot if something looks wrong.

## Open work
- Phase 1 go/no-go depends on the real Prime test above.
- The test panel is temporary; it is replaced by the real UI in Phase 3.
- Phase 4 on Firefox: `chrome.tabCapture` doesn't exist there. Prime doesn't need audio (it has its own tracks). For other sites, Firefox needs another audio source, e.g. `captureStream()` / Web Audio on the `<video>`, which only works on non-DRM video.
