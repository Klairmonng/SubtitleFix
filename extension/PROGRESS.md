# SubFix extension: progress

## Status

Version 0.1.3. `package.json` holds it (bump with `npm version patch` or `npm version minor --no-git-tag-version`); the build copies it into the manifest.

| Phase | State |
|---|---|
| 1. Prime proof | Go: tracks read for 2 languages on 2 titles; overlay in time |
| 2. Sub-to-sub sync engine | Done: works on real Prime (Fall, 2022: excellent, one piece, in time) |
| 3. Detection + search | Done: works on real Prime (title right on 2 films, subtitles in ~5 s) |
| Settings: any language + subtitle look | Built, waiting for your test on real Prime |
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

## Phase 3: movie detection + subtitle search

What it does:
- `src/content/prime.ts` + `src/core/title.ts`: guesses title and year from Prime's catalog metadata (seen by the page hook), the player title, the detail page or the tab title. Logs `[SubFix] Prime catalog: …` once per title so we can tune it. Episodes are detected and stopped ("not supported yet").
- `src/content/card.ts`: the toolbar icon opens a card: "Is this Fall (2022)?" Yes / No (type title + year), status lines, × close (also cancels a running search), *Turn off subtitles* (Prime's own come back), *Load file…*, *Settings*.
- `src/background/opensubtitles.ts`: OpenSubtitles REST v1 search (2 pages max, year in query, machine/AI translations excluded), download (`sub_format: srt`, quota detection, expired login → one anonymous retry), login (password not stored). Searches cached 7 days, downloaded files forever (a cached file never spends quota).
- `src/core/rank.ts`: metadata ranking before any download: other films dropped when the title matches, year match, language order, AMZN > WEB-DL/WEBRip/NF/DSNP release tags, trusted, downloads; hearing-impaired only as a tie-break.
- `src/core/choose.ts` (pure): only with a film-length video playing; tries at most 3 new downloads per click in rank order, skips files whose release repeats a misfit or whose year is off, rejects files far longer than the video, stops at the first excellent/good, else keeps the first uncertain. Misfits are remembered per title, so a second click tries the next files. The chosen file is remembered per title, so the next visit is instant with no download.
- `src/options.ts`: languages (1–2), API key, optional account login/logout, Firefox host-permission button.

Results:
- `npm test`: 190 pass, 1 skipped (incl. `choose.test.ts` 19, `rank.test.ts`, `opensubtitles.test.ts`, `title.test.ts`).
- `npm run test:e2e` (headless Chromium, unpacked extension, mocked Prime page and OpenSubtitles): 12/12: no API key, confirm → excellent in fullscreen, turn off + stored file reused without a download, typed title, × cancels, quota, no Prime track, trailer track ignored, Load file…, episode, page scripts can't press buttons, options/logout.
- `web-ext lint`: 0 errors.
- Not run here: real OpenSubtitles (blocked in the build container), real Prime, Firefox.

Real Prime (your test, 2026-10-01): title and year right on two films, subtitles in time within ~5 s. Feedback: Bulgarian wasn't offered (the list had 30 languages); the lines sat on Prime's control bar in fullscreen and couldn't be moved.

## Settings: any language + subtitle look

What it does:
- `src/shared/languages.ts`: all 69 OpenSubtitles languages (Bulgarian included) for both choices, sorted by name, in scrolling lists (the dropdowns needed a scroll before showing the rest). The card's "No … subtitles found" uses the same names.
- With subtitles showing, the card always offers *Show in <other language>* for your languages and *Other language…* (opens Settings; languages save as you pick and the card updates at once). Switching searches only that language; the other language's file stays remembered, so switching back costs no download.
- `src/shared/look.ts` + `src/content/overlay.ts`: text size (50–200 %), position (0–60 % of the video height from its bottom), text colour, background opacity, all applied live from Settings. While the player's control bar shows, the lines sit just above it, also in fullscreen; this can be turned off. The bar is found in the page about 4 times a second: a wide box in the bottom half of the player that shows (opacity and visibility, also of its ancestors) and holds a visible button, slider or icon. The first bar found is logged: `[SubFix] Player controls found: …`.
- Keys while our subtitles show: `[` / `]` 0.1 s earlier / later, with Shift 1 s; Alt+↑ / Alt+↓ move the lines up / down 1 % (saved). A short note over the video confirms each key. Prime doesn't see these keys. The nudge resets with the next file. The fit rating stays on the card (*In time · excellent*).

Results:
- `npm test`: 195 pass, 1 skipped (new `look.test.ts`: languages, layout, keys; `choose.test.ts`: switching language keeps the other pick).
- `npm run test:e2e`: 14/14 (new: *Show in Bulgarian* and back, then the card follows a Settings change; lines above a mock control bar only while it shows; look applied live, Shift+] nudge, Alt+↑ saved, keys not passed to the page; options saves Bulgarian and the text size).
- `web-ext lint`: 0 errors.
- Real Prime (your test, 2026-10-01, 0.1.1): positioning above the controls works. No way to switch to the second language, and the language dropdown needed a scroll; both fixed in 0.1.2.
- Real Prime (0.1.2): no language button on the card (cause not confirmed: languages only saved with the Save button, now saved as you pick; the card now always shows the language row). The lift followed pause/play, not the bar; 0.1.3 finds the bar itself.

## Test on Prime

Build: in `extension/`, `npm install`, `npm run build`, then reload SubFix (`chrome://extensions` → reload, or `about:debugging` → Reload).

1. Settings: pick Bulgarian as second choice. Search a film: English shows, and the card offers *Show in Bulgarian*. Click it: Bulgarian lines in time, and *Show in English* to go back.
2. With subtitles showing, change size, position, colour and background in Settings: the video should update right away.
3. Fullscreen: move the mouse so Prime's control bar shows. The lines should sit just above it, and drop back as soon as it hides, paused or playing.
4. Press `]` / `[` (and with Shift): the note shows the shift, and lines move later / earlier. Alt+↑ / ↓ moves them up / down.

Report back: browser and version; the `[SubFix] Player controls found:` console line; whether the lines follow the bar; whether any key clashes with Prime's own.

## Open work
- Series episodes: detection stops them; search is movie-only.
- Remember nudges per title (Phase 5).
- Phase 4 on Firefox: `chrome.tabCapture` doesn't exist there. Prime doesn't need audio (it has its own tracks). For other sites, Firefox needs another audio source, e.g. `captureStream()` / Web Audio on the `<video>`, which only works on non-DRM video.
