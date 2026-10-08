# SubFix extension: progress

## Status

Version 0.3.0. `package.json` holds it (bump with `npm version patch` or `npm version minor --no-git-tag-version`); the build copies it into the manifest.

| Phase | State |
|---|---|
| 1. Prime proof | Go: tracks read for 2 languages on 2 titles; overlay in time |
| 2. Sub-to-sub sync engine | Done: works on real Prime (Fall, 2022: excellent, one piece, in time) |
| 3. Detection + search | Done: works on real Prime (title right on 2 films, subtitles in ~5 s) |
| Settings: any language + subtitle look | Done: merged as 0.2.0 |
| 4. Audio path | Paused: more sites first |
| 5. More sites | Netflix, Disney+, YouTube and any other video built (0.2.1), waiting for your test |
| 6. Series episodes | Built (0.3.0), waiting for your test |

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
- `src/content/prime.ts` + `src/core/title.ts`: guesses title and year from Prime's catalog metadata (seen by the page hook), the player title, the detail page or the tab title. Logs `[SubFix] Prime catalog: …` once per title so we can tune it. Episodes: see Phase 6.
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

## Phase 5: more sites

What it does:
- `src/sites/`: one adapter per site, each a page-world sniffer (`page.ts`: reads the player's responses for tracks and title, loads a track) and a content-world part (`content.ts`: hides the site's captions, guesses the title from the page). `hosts.ts` maps hosts to adapters; any other site gets the generic one.
- Netflix: tracks from the playback manifest (`timedtexttracks`, read by wrapping `JSON.parse`, an idea from Subadub, MIT), the title from the metadata response or the player's title bar, the shown track from the player API. DFXP/IMSC tracks are read for timing.
- Disney+: WebVTT subtitle renditions from the HLS master playlist (`src/core/hls.ts`: playlist, segments, X-TIMESTAMP-MAP), loaded as one track; the rendition whose playlist or segments the player fetches is the one shown. Title from the content API.
- YouTube: tracks and title from the player response (also after in-app navigation), and the captions YouTube already fetched (json3) as the timing reference. YouTube's captions must be on for a sync. Also in a YouTube embed on another site, once YouTube is allowed.
- Any other site: the toolbar icon loads SubFix into the frame with the largest video, also a player frame from another origin (the first time, SubFix says so, and the next click asks the browser for that origin only). It reads the page's text tracks, subtitle files (.vtt, .srt, .ttml/.dfxp) and HLS subtitle renditions, also those loaded before the click.
- The card names the site ("YouTube has no subtitle track here to sync to.") and says when a site track could not be read.

Results:
- `npm test`: 282 pass.
- `npm run test:e2e` (mocked sites): 38/38: Prime 14, Netflix 5, Disney+ 4, YouTube 7, other sites 8 (a `<track>`, a cross-origin player frame, one load per page, no track, a file fetched after the click, a track found while ours show, HLS read before the click, the permission ask).
- `web-ext lint`: 0 errors.
- Not run here: the real sites, Firefox. The adapters follow the sites' known shapes, checked against mocks only.

## Phase 6: series episodes

What it does:
- `src/core/title.ts`: `episodeNumbers` reads an episode label: `S01E02`, `S1 E3`, `1x02`, `Season 1, Episode 2`, Disney+'s `S1:E3` / `T1:E3`. `parseTitle` turns "Show S01E02 Name" into the series, season and episode (no year, no episode name), so tab, page and YouTube titles work on any site.
- Sites: Prime from the catalog's `episodeNumber` / `seasonNumber` (on the episode or its season entry); Netflix from the metadata's `seasons[].seq` / `episodes[].seq` for the episode playing (also the next one), else the player's "S1:E1" label; Disney+ from DmcVideo's `seasonSequenceNumber` / `episodeSequenceNumber`, playerExperience's `seasonNumber` / `episodeNumber` or its "S1:E3" subtitle. All assumed shapes; the console lines now show the episode (`… , episode S01E03`).
- Card: "Is this The Boys S01E03?"; when the season or episode isn't known, "Which episode is this?" with Season and Ep. fields (also in the film form, so a wrong guess can be corrected either way).
- Search: `type=episode` with `season_number` and `episode_number`, the series title as query, no year; cached per episode. Ranking matches the series (`parent_title`) and drops results for other episodes. The chosen file and misfits are remembered per episode.

Results:
- `npm test`: 287 pass (new: episode labels and titles, Prime catalog numbers, Netflix and Disney+ numbers, episode ranking, episode search params and cache).
- `npm run test:e2e`: 38/38 (episode tests now search: Prime asks for season and episode, Netflix and Disney+ confirm "S02E05" / "S01E01" and sync in time).
- Not run here: real sites, real OpenSubtitles.

## Test series episodes

Build and reload as above. On Prime, Netflix and Disney+, play an episode and open the card.

1. The card should ask "Is this <Show> S01E03?" with the right numbers. Yes: lines in time.
2. If it asks "Which episode is this?", type the season and episode and press Search.

Report back, per site: the card's question, and the console line naming the title (Prime: `Prime catalog: …`; Netflix: `Netflix metadata …`; Disney+: `Disney+ title: …`).

## Test on Prime

Build: in `extension/`, `npm install`, `npm run build`, then reload SubFix (`chrome://extensions` → reload, or `about:debugging` → Reload).

1. Settings: pick Bulgarian as second choice. Search a film: English shows, and the card offers *Show in Bulgarian*. Click it: Bulgarian lines in time, and *Show in English* to go back.
2. With subtitles showing, change size, position, colour and background in Settings: the video should update right away.
3. Fullscreen: move the mouse so Prime's control bar shows. The lines should sit just above it, and drop back as soon as it hides, paused or playing.
4. Press `]` / `[` (and with Shift): the note shows the shift, and lines move later / earlier. Alt+↑ / ↓ moves them up / down.

Report back: browser and version; the `[SubFix] Player controls found:` console line; whether the lines follow the bar; whether any key clashes with Prime's own.

## Test on other sites

Build and reload as above. On Netflix, Disney+ and YouTube the card opens from the toolbar icon as on Prime; anywhere else, click the icon on the page with the video.

1. Play a film (on YouTube, a video with captions, and turn YouTube's captions on). Open the card, confirm the title: lines in time, the site's own captions hidden.
2. Any other site: same, after a click on the icon. If the video plays from another site's player, click again and allow it.

Report back, per site: browser and version, the card's text, and the `[SubFix]` console lines (Netflix: `Netflix metadata …`; Disney+: `Disney+ … subtitle renditions …` and the segment line with the first cue's time; YouTube: the track list line; other sites: `Page text tracks …`, `Subtitle file …` or `HLS subtitles in …`).

## Open work
- Remember nudges per title.
- A player frame that needs allowing: the browser stops SubFix's background after about 30 s idle, so a click after that shows the notice once more before the browser asks.
- Phase 4 on Firefox: `chrome.tabCapture` doesn't exist there. Prime doesn't need audio (it has its own tracks). For other sites, Firefox needs another audio source, e.g. `captureStream()` / Web Audio on the `<video>`, which only works on non-DRM video.
