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

Results so far:
- Unit tests (`npm test`): 5/5 pass (SRT, VTT, TTML ticks/frames/offsets, cue lookup).
- Mock Prime page in headless Chromium: 2 tracks found from a `GetVodPlaybackResources` XHR, both parsed, SRT shown over the video in fullscreen, native caption layer hidden.
- Real Prime: not tested yet.

### Test on Prime

Build:
1. Install Node 20+. In `extension/`: `npm install`, then `npm run build`.
2. Chrome or Edge: open `chrome://extensions`, turn on Developer mode, **Load unpacked**, pick `extension/dist`. Pin the SubFix icon.

Test A, reading tracks (2 titles):
1. Open a Prime title page, press F12, go to Console, type `SubFix` in the filter box.
2. Start playback. Expect `[SubFix] Found N subtitle tracks …` and one `[SubFix] Track … N cues, first …, last …` line.
3. Click the SubFix icon. Click **Read** on a second language. Expect another `Track …` line.
4. Repeat on a second title.

Test B, overlay:
1. Get an `.srt` for that title that you know is in time (or any `.srt`; a constant offset is the file's fault, not the overlay's).
2. In the panel click **Load subtitle file…** and pick it. Lines appear at the bottom of the video and Prime's own subtitles disappear.
3. Go fullscreen. The lines must still show. Pause, seek back and forward: the lines must follow.

Report back:
- The `[SubFix]` console lines for both titles (copy/paste).
- If no `Found … tracks` line: any `Playback resources without subtitle tracks …` line, and the site URL you used (primevideo.com or amazon.xx).
- Overlay: visible in fullscreen (yes/no), follows pause/seek (yes/no), Prime's subtitles hidden (yes/no), and a screenshot if something looks wrong.

## Open work
- Phase 1 go/no-go depends on the real Prime test above.
- The test panel is temporary; it is replaced by the real UI in Phase 3.
