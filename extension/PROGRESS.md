# SubFix extension: progress

## Status

| Phase | State |
|---|---|
| 1. Prime proof | Go: tracks read for 2 languages on 2 titles; overlay in time |
| 2. Sub-to-sub sync engine | Done: works on real Prime (Fall, 2022: excellent, one piece, in time) |
| 3. Detection + search | Not started |
| 4. Audio path | Not started |
| 5. More sites + polish | Not started |

## Phase 1: Prime proof

What it does:
- `src/page/hook.ts` runs in the page at `document_start`, wraps `fetch` and `XMLHttpRequest`, and reads every response whose URL contains `PlaybackResources`. It collects any object with a `url` + `languageCode` that looks like a subtitle file, and reports which listed track the player itself fetches (the one Prime shows). Tracks are fetched with the page's own `fetch`.
- `src/core/ttml.ts` + `src/core/xml.ts` parse TTML/DFXP (ticks, clock time, frames, `dur`, nested containers) with no DOM, so they run in Node. `src/core/srt.ts` parses SRT/VTT.
- `src/content/overlay.ts` draws cues over the largest video, timed to `video.currentTime`, hides `.atvwebplayersdk-captions-overlay`, and moves into the fullscreen element.
- `src/content/panel.ts` is a temporary test panel (toolbar icon toggles it).

Results so far:
- Parser unit tests (`test/parsers.test.ts`): 5/5 pass (SRT, VTT, TTML ticks/frames/offsets, cue lookup).
- Mock Prime page in headless Chromium: 2 tracks found from a `GetVodPlaybackResources` XHR, both parsed, SRT shown over the video in fullscreen, native caption layer hidden.
- One build runs in Chrome/Edge (and other Chromium browsers) and Firefox 140+. `web-ext lint`: 0 errors; 2 expected warnings (Firefox ignores `service_worker` and uses `scripts`; Firefox for Android not targeted).
- Real Prime (your test, Chrome, 2026-10-01): tracks read for 2 languages on 2 titles (Fall: nl-nl 873 cues, fr-fr forced 10; second title: en-us SDH 2360, es-es 1517). Overlay showed `Fall 2022.en-en.srt` at wrong times: the file is from a different release (fixed by Phase 2). An empty box showed between lines (fixed).
- Firefox not run here (no Firefox in the build container).

## Phase 2: subtitle-to-subtitle sync engine

What it does:
- `src/core/sync.ts` `syncToReference(reference, candidate)` returns retimed cues, the pieces applied (`t_ref = t_cand × ratio + offset` from a candidate time on) and a rating (excellent / good / uncertain / poor). Pure TypeScript, no browser APIs.
- Both cue lists become 0.5 s pulses on cue starts (line splits, durations and wording differ between subtitlers; start moments don't). `sync-match.ts`: best shift for every frame-rate ratio among 23.976/24/25/29.97 (both directions) within ±600 s, refined to 10 ms (frame-rate search idea from ffsubsync, MIT). `sync-pieces.ts`: piecewise pass for cuts with guard rails like `sync.py` (plausible split, every piece clearly stands out, beats one shift; shifts beyond ±600 s when two 40-line stretches agree). `sync-fit.ts`: fit and rating, recalibrated for subtitle references.
- `src/content/main.ts`: the reference is the track Prime is showing (else the first non-forced track). A loaded file is synced to it and shown; on a `poor` rating the file is shown as is.

Results (`npm test`, 134 pass, 1 skipped):
- Generated variants of seeded synthetic films (`test/variants.ts`): offset, all 12 frame-rate pairs, cuts, fps + cuts: 100% of lines within 0.3 s (bar 98%). Missing lines, re-segmentation, jitter, SDH extras: ≥ 95% bar. Other-language candidates: 96.7–99% (bar 95%). Cuts of 650–1500 s found.
- 300+ different-film pairs all rated `poor`; correct films ≥ 10 min rated `excellent`.
- 2-hour film: ~0.1 s to sync (bar 1 s); a wrong film is rejected in ~0.2 s.
- No real subtitle files in the tests: downloading the CC-BY Blender subtitles was blocked here. `test/fixtures/README.md` says how to add some; `SUBFIX_FIXTURES_DIR=<folder>` points the tests at a folder of `<film>.<lang>.srt` files (e.g. your testkit).

Real Prime (your test, Chrome, 2026-10-01): Fall (2022) English SRT (1141 cues) synced to Prime's French track (887 cues) in 117 ms, rated excellent, ×1.0417 (25 → 24 fps) +6.5 s, in time on screen. This also confirms Prime's track times map straight onto `video.currentTime`. It was split into 6 pieces with offsets within 0.3 s of each other (subtitler jitter, not cuts); pieces closer than a real cut now merge. It synced to French instead of the Dutch track you had on; it now uses the track Prime is showing.
- Retest after both fixes: synced to Prime's Dutch track (873 cues) in 107 ms, excellent, one piece ×1.0417 +6.42 s, in time.

Known limits:
- Clips under ~10 min with fewer than 20 matched lines rate `uncertain` even when right.
- Frame-rate drift that isn't one of the listed ratios (e.g. ×1.0005) rates `poor` (desktop has the same gap).
- Inner pieces shorter than ~14 lines aren't detected.

## Test on Prime

Build:
1. Install Node 20+. In `extension/`: `npm install`, then `npm run build`.
2. Load it:
   - Firefox: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, pick `extension/dist/manifest.json`. It stays loaded until Firefox restarts. Pin SubFix from the puzzle-piece menu. If nothing happens on Prime, open `about:addons` → SubFix → Permissions and allow the Prime/Amazon sites.
   - Chrome/Edge: open `chrome://extensions`, turn on Developer mode, **Load unpacked**, pick `extension/dist`. Pin the SubFix icon.

Test A, reading tracks (2 titles):
1. Open a Prime title page, press F12 (Firefox: Ctrl+Shift+K), go to Console, type `SubFix` in the filter box.
2. Turn on Prime's subtitles (e.g. Dutch) and start playback. Expect `[SubFix] Found N subtitle tracks …`, `[SubFix] Prime is showing Nederlands; files sync to it.` and a `[SubFix] Track … N cues, first …, last …` line.
3. Click the SubFix icon. Click **Read** on a second language. Expect another `Track …` line.
4. Repeat on a second title.

Test B, overlay + sync (Phase 2):
1. On Fall, click the SubFix icon, click **Load subtitle file…** and pick `Fall 2022.en-en.srt` (or any `.srt` for the title).
2. Expect `[SubFix] Synced to <the track Prime is showing> in N ms: excellent (…). Showing on video.` (or `good`). The part in brackets is the correction applied, e.g. `×1.0427, +3.20 s` for a 25 fps release. Lines appear at the bottom of the video, in time, and Prime's own subtitles disappear.
3. Go fullscreen. The lines must still show. Pause, seek back and forward: the lines must follow.

Report back:
- Which browser and version you tested in.
- The `[SubFix]` console lines for both titles (copy/paste).
- If no `Found … tracks` line: any `Playback resources without subtitle tracks …` line, and the site URL you used (primevideo.com or amazon.xx).
- The `Synced to …` line and whether the lines are in time from start to end of the film.
- Overlay: visible in fullscreen (yes/no), follows pause/seek (yes/no), Prime's subtitles hidden (yes/no), and a screenshot if something looks wrong.

## Open work
- The test panel is temporary; it is replaced by the real UI in Phase 3.
- Phase 4 on Firefox: `chrome.tabCapture` doesn't exist there. Prime doesn't need audio (it has its own tracks). For other sites, Firefox needs another audio source, e.g. `captureStream()` / Web Audio on the `<video>`, which only works on non-DRM video.
