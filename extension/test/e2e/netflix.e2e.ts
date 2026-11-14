// End-to-end on a mocked Netflix watch page (harness in helpers.ts). Run with `npm run build && node --test test/e2e/netflix.e2e.ts`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import {
  REF, VIDEO, WRONG, cardShows, click, confirm, launch, logs, openPage, osCalls, osQueries, overlayLine, resetStorage, seek, toggle, until,
} from './helpers.ts';

const NETFLIX = 'https://www.netflix.com';
const CDN = 'https://ipv4-c001-test-ix.1.oca.nflxvideo.net';

/** Mock titles by /watch id. */
const FILM = '81000001';
/** The player doesn't fetch the track it shows (e.g. cached); only its API names it. */
const API = '81000002';
const EPISODE = '81000003';
/** No metadata: the title comes from the player's title bar. */
const NO_METADATA = '81000004';

// --- Subtitles as Netflix serves them: DFXP in 10 MHz ticks (assumed close to `dfxp-ls-sdh`).
const ticks = (s: number) => `${Math.round(s * 10_000_000)}t`;
const dfxp = (times: number[], word: string) => `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns:tt="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:tickRate="10000000" ttp:timeBase="media" xmlns="http://www.w3.org/ns/ttml">
<head><layout><region xml:id="region.after.center"/></layout></head>
<body><div xml:space="preserve">
${times.map((s, i) => `<p begin="${ticks(s)}" end="${ticks(s + 1.4)}" region="region.after.center">${word} ${i + 1}</p>`).join('\n')}
</div></body></tt>`;
/** Dutch is the track the player shows; German (listed first) is another film's timing, so syncing to it fails. */
const SUBTITLES: Record<string, string> = { nl: dfxp(REF, 'Regel'), de: dfxp(WRONG, 'Zeile') };

const url = (track: string, profile: string, id: string) => `${CDN}/?o=1&v=12&e=1900000000&t=${track}-${profile}-${id}`;

/** The decrypted playback manifest (assumed shape): Off, German, Dutch, forced English, image-only Japanese. */
const manifest = (id: string) => ({
  version: 2,
  result: {
    movieId: Number(id),
    timedtexttracks: [
      { new_track_id: 'T:1:1;1;NONE;0;0;0;', language: 'none', languageDescription: 'Off', isNoneTrack: true, ttDownloadables: {} },
      {
        new_track_id: 'T:1:0;1;de;0;0;0;', language: 'de', languageDescription: 'Deutsch', trackType: 'PRIMARY', isNoneTrack: false, isForcedNarrative: false,
        ttDownloadables: { 'dfxp-ls-sdh': { urls: [{ cdn_id: 1, url: url('de', 'dfxp', id) }] }, 'nflx-cmisc': { isImage: true, urls: [{ url: url('de', 'img', id) }] } },
      },
      {
        new_track_id: 'T:1:0;1;nl;0;0;0;', language: 'nl', languageDescription: 'Nederlands', trackType: 'PRIMARY', isNoneTrack: false, isForcedNarrative: false,
        ttDownloadables: { 'imsc1.1': { downloadUrls: { 1: url('nl', 'imsc', id) } }, 'dfxp-ls-sdh': { downloadUrls: { 1: url('nl', 'dfxp', id) } } },
      },
      {
        new_track_id: 'T:1:0;1;en;0;1;0;', language: 'en', languageDescription: 'English', trackType: 'PRIMARY', isNoneTrack: false, isForcedNarrative: true,
        ttDownloadables: { 'dfxp-ls-sdh': { urls: [{ url: url('en', 'dfxp', id) }] } },
      },
      {
        new_track_id: 'T:1:0;1;ja;0;0;0;', language: 'ja', languageDescription: '日本語', trackType: 'PRIMARY', isNoneTrack: false, isForcedNarrative: false,
        ttDownloadables: { 'nflx-cmisc': { isImage: true, urls: [{ url: url('ja', 'img', id) }] } },
      },
    ],
  },
});

const METADATA: Record<string, object> = {
  [FILM]: { version: '2.1', video: { id: Number(FILM), title: 'Fall', type: 'movie', year: 2022 } },
  [API]: { version: '2.1', video: { id: Number(API), title: 'Fall', type: 'movie', year: 2022 } },
  [EPISODE]: { version: '2.1', video: { id: 81000300, title: 'The Crown', type: 'show', currentEpisode: Number(EPISODE), seasons: [{ seq: 2, episodes: [{ id: Number(EPISODE), seq: 5 }] }] } },
};

// The watch page: the tab title is just "Netflix". The player loads metadata, then the manifest (parsed with
// JSON.parse, as after MSL decryption), then fetches the Dutch track it shows; on API it only names it through
// a mock of Netflix's player API.
const PAGE = `<!doctype html><html><head><title>Netflix</title></head>
<body style="margin:0;background:#000"><div id="player" style="position:relative;width:960px;height:540px">
<video id="v" muted style="width:960px;height:540px"></video>
<div class="player-timedtext" style="position:absolute;bottom:20px;width:100%;color:#ff0">NETFLIX CAPTION</div>
<div data-uia="video-title" style="position:absolute;top:0;color:#fff"><h4>Fall</h4></div></div>
<script>
const id = location.pathname.split('/').pop();
fetch('${NETFLIX}/media/film.webm').then((r) => r.blob()).then((b) => { document.getElementById('v').src = URL.createObjectURL(b); });
if (id !== '${NO_METADATA}') fetch('${NETFLIX}/nq/website/memberapi/release/metadata?movieid=' + id + '&imageFormat=webp').then((r) => r.json());
fetch('${NETFLIX}/msl/playapi/cadmium/licensedmanifest/1?movieid=' + id).then((r) => r.text()).then((text) => {
  const nl = JSON.parse(text).result.timedtexttracks.find((t) => t.language === 'nl');
  if (id === '${API}') {
    const player = { getMovieId: () => Number(id), getTimedTextTrack: () => ({ trackId: nl.new_track_id, bcp47: 'nl', trackType: 'PRIMARY', isNoneTrack: false }) };
    const videoPlayer = { getAllPlayerSessionIds: () => ['watch-1'], getVideoPlayerBySessionId: () => player };
    window.netflix = { appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer }) } } } };
    return;
  }
  setTimeout(() => { const x = new XMLHttpRequest(); x.open('GET', nl.ttDownloadables['imsc1.1'].downloadUrls[1]); x.send(); }, 200);
});
</script></body></html>`;

/** The `t` of every subtitle URL fetched, by the player or by us. */
const fetchedTracks: string[] = [];

launch(async (ctx) => {
  await ctx.route(`${NETFLIX}/**`, (route) => {
    const u = new URL(route.request().url());
    const id = u.searchParams.get('movieid') ?? '';
    if (u.pathname.endsWith('/metadata')) return route.fulfill({ json: METADATA[id] ?? {} });
    if (u.pathname.includes('/licensedmanifest/')) return route.fulfill({ contentType: 'application/octet-stream', body: JSON.stringify(manifest(id)) });
    if (u.pathname.endsWith('film.webm')) return route.fulfill({ contentType: 'video/webm', body: VIDEO });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  await ctx.route(/nflxvideo\.net/, (route) => {
    const t = new URL(route.request().url()).searchParams.get('t') ?? '';
    fetchedTracks.push(t);
    const body = SUBTITLES[t.split('-')[0]];
    if (!body || t.includes('-img-')) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({ contentType: 'text/xml', headers: { 'access-control-allow-origin': '*' }, body });
  });
});

const openWatch = (id: string, ready = 'Netflix is showing Nederlands'): Promise<Page> => openPage(`${NETFLIX}/watch/${id}`, ready);

async function captionsHidden(page: Page) {
  return page.evaluate(() => getComputedStyle(document.querySelector('.player-timedtext')!).display === 'none');
}

// --- Tests -----------------------------------------------------------------------------

test('tracks and title found; synced to the track Netflix shows, in time, with Netflix’s captions hidden', async () => {
  await resetStorage();
  fetchedTracks.length = 0;
  const page = await openWatch(FILM);
  assert.ok(logs.some((l) => l.includes(`Found 3 subtitle tracks in ${NETFLIX}/watch/${FILM}: de, nl, en`)), logs.join('\n'));
  assert.ok(logs.some((l) => l.includes(`Netflix metadata: id=${FILM} type=movie title=Fall year=2022`)), logs.join('\n'));
  assert.ok(
    logs.some((l) => l.includes(`Netflix manifest ${FILM}: 3 text tracks:`) && l.includes('skipped: off, ja (nflx-cmisc only)')),
    logs.join('\n'),
  );
  assert.equal(await captionsHidden(page), false);
  const shown = await confirm(page, 'Is this Fall (2022)?');
  assert.match(shown, /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  assert.equal(await osCalls(), 'search, download 1, download 4');
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent \(×1\.0417, \+6\.42 s\)/.test(l)), logs.join('\n'));
  // The player's own fetch (IMSC), then ours of the best text profile (DFXP); German is never loaded.
  assert.deepEqual(fetchedTracks, [`nl-imsc-${FILM}`, `nl-dfxp-${FILM}`]);
  assert.equal(await captionsHidden(page), true);
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
});

test('turn off: our lines gone, Netflix’s captions back', async () => {
  await resetStorage();
  const page = await openWatch(FILM);
  await confirm(page);
  assert.equal(await captionsHidden(page), true);
  await click(page, 'Turn off subtitles');
  await cardShows(page, 'Is this Fall (2022)?');
  assert.equal(await captionsHidden(page), false);
  await seek(page, REF[150] + 0.5);
  assert.equal(await overlayLine(page), '');
});

test('the player API names the track Netflix shows when the player doesn’t fetch it', async () => {
  await resetStorage();
  const page = await openWatch(API);
  assert.ok(logs.some((l) => l.includes(`Netflix manifest ${API}:`) && l.includes('player API: yes')), logs.join('\n'));
  assert.match(await confirm(page), /In time · excellent/);
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent/.test(l)), logs.join('\n'));
});

test('series episode: the show, season and episode are asked about, and that episode is searched', async () => {
  await resetStorage();
  const page = await openWatch(EPISODE, `Netflix manifest ${EPISODE}`);
  assert.match(await confirm(page, 'Is this The Crown S02E05?'), /In time · excellent/);
  assert.match((await osQueries())[0], /episode_number=5&.*season_number=2&type=episode$/);
});

test('no metadata: the title comes from the player’s title bar', async () => {
  await resetStorage();
  const page = await openWatch(NO_METADATA);
  assert.ok(logs.some((l) => l.includes(`Netflix manifest ${NO_METADATA}:`) && l.includes('title: no metadata for it yet')), logs.join('\n'));
  await toggle();
  await cardShows(page, 'Is this Fall?');
});
