# Test fixtures

No real subtitle files are checked in yet. They could not be downloaded when the sync tests were written:
the build environment's proxy answered 403 for `download.blender.org`, `mango.blender.org` and
`durian.blender.org`. Until real files are added, `sync.test.ts` runs on synthetic films from
`../variants.ts` (seeded, modelled on real cue statistics, no real text, so no licence question).

## Adding real files

Use the open Blender movies, which allow redistribution under CC BY:

| Film | Licence | Attribution line | Where to look (not verified from here) |
|---|---|---|---|
| Tears of Steel (2012) | CC BY 3.0 | (CC) Blender Foundation, mango.blender.org | https://mango.blender.org/download/ , https://download.blender.org/demo/movies/ToS/ |
| Sintel (2010) | CC BY 3.0 | (CC) Blender Foundation, durian.blender.org | https://durian.blender.org/download/ , https://download.blender.org/durian/ |

Save subtitles as `<film>.<language>.srt`, for example `tears-of-steel.en.srt`, `tears-of-steel.nl.srt`,
`sintel.en.srt`, `sintel.es.srt`. Convert VTT or other formats to SRT first. Check the licence note next to the
subtitle files too, since translations can carry their own terms; keep this table in step with what is added.
Never add subtitles of commercial films.

`sync.test.ts` finds the files itself. For each film it runs offset and frame-rate variants, and each extra
language as a candidate against the first language (the real use case). Every pair of films is a wrong-movie
check. Set `SUBFIX_FIXTURES_DIR` to point the tests at another folder.
