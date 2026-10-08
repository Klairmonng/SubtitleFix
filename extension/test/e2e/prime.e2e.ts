// End-to-end on a mocked Prime Video page (harness in helpers.ts). Run with `npm run test:e2e`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import {
  FILES, REF, VIDEO, attr, background, card, cardShows, click, confirm, ctx, dom, extensionId, launch, lineBottom, logs, openPage,
  osCalls, osQueries, overlayLine, resetStorage, seek, setMock, srt, starts, toastText, toggle, type, until,
} from './helpers.ts';

const PRIME = 'https://www.primevideo.com';


// --- Mock Prime pages: /detail/fall (a film with a Dutch track), /detail/notracks, /detail/episode.
const PAGE = `<!doctype html><html><head><title>Prime Video: Fall</title></head>
<body style="margin:0;background:#000"><div id="player" style="position:relative;width:960px;height:540px">
<video id="v" muted style="width:960px;height:540px"></video>
<div class="atvwebplayersdk-captions-overlay" style="position:absolute;bottom:20px;width:100%;color:#ff0">PRIME CAPTION</div>
<div id="controls" style="position:absolute;left:0;bottom:0;width:100%;height:81px;background:#222;opacity:0"><button>Play</button></div></div>
<script>
fetch('${PRIME}/media/film.webm').then((r) => r.blob()).then((b) => { document.getElementById('v').src = URL.createObjectURL(b); });
const x = new XMLHttpRequest();
x.open('GET', '${PRIME}/playback/GetVodPlaybackResources?page=' + location.pathname.split('/').pop());
x.onload = () => setTimeout(() => fetch('${PRIME}/tt/nl-nl.srt'), 200);
x.send();
</script></body></html>`;
const TRACKS = { timedTextUrls: { result: { subtitleUrls: [
  { url: `${PRIME}/tt/nl-nl.srt`, languageCode: 'nl-nl', displayName: 'Nederlands', type: 'subtitle', format: 'SRT' },
] } } };
const RESOURCES: Record<string, object> = {
  fall: { catalogMetadata: { catalog: { title: 'Fall', type: 'MOVIE', releaseYear: 2022 } }, ...TRACKS },
  notracks: { catalogMetadata: { catalog: { title: 'Fall', type: 'MOVIE', releaseYear: 2022 } } },
  /** The track list of a trailer, left over while the film plays. */
  trailer: {
    catalogMetadata: { catalog: { title: 'Fall', type: 'MOVIE', releaseYear: 2022 } },
    timedTextUrls: { result: { subtitleUrls: [{ url: `${PRIME}/tt/trailer.srt`, languageCode: 'nl-nl', displayName: 'Trailer NL', type: 'subtitle' }] } },
  },
  episode: {
    catalogMetadata: { catalog: { title: 'Pilot', type: 'EPISODE' }, family: { tvAncestors: [{ catalog: { title: 'The Boys', type: 'SHOW' } }] } },
    ...TRACKS,
  },
};

launch(async (ctx) => {
  await ctx.route(`${PRIME}/**`, (route) => {
    const url = route.request().url();
    if (url.includes('PlaybackResources')) return route.fulfill({ json: RESOURCES[new URL(url).searchParams.get('page') ?? ''] });
    if (url.endsWith('nl-nl.srt')) return route.fulfill({ contentType: 'text/plain', body: srt(REF, 'Regel') });
    if (url.endsWith('trailer.srt')) return route.fulfill({ contentType: 'text/plain', body: srt(starts(5, 110), 'Trailer') });
    if (url.endsWith('film.webm')) return route.fulfill({ contentType: 'video/webm', body: VIDEO });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
});

const openPrime = (name = 'fall'): Promise<Page> =>
  openPage(`${PRIME}/detail/${name}`, name === 'notracks' ? 'without subtitle tracks' : 'subtitle tracks in');

async function captionsHidden(page: Page) {
  return page.evaluate(() => getComputedStyle(document.querySelector('.atvwebplayersdk-captions-overlay')!).display === 'none');
}

// --- Tests -----------------------------------------------------------------------------

test('no API key: the card asks for one; Open settings opens the options page', async () => {
  await resetStorage(null);
  const page = await openPrime();
  await toggle();
  assert.match(await cardShows(page, 'API key'), /Add your OpenSubtitles API key .* Open settings/);
  const options = ctx.waitForEvent('page');
  await click(page, 'Open settings');
  assert.equal((await options).url(), `chrome-extension://${extensionId}/options.html`);
});

test('confirm: wrong files skipped, the right one synced excellent and shown in time, also in fullscreen', async () => {
  await resetStorage();
  const page = await openPrime();
  await page.evaluate(() => {
    (window as any).clicks = 0;
    document.addEventListener('click', () => (window as any).clicks++);
  });
  const shown = await confirm(page);
  assert.match(shown, /In time · excellent Fall\.2022\.720p\.BluRay\.x264 2 downloads left today Other language… Turn off subtitles/);
  // 1 doesn't fit, 2 is the same release, 3 is from 2014: only two downloads.
  assert.equal(await osCalls(), 'search, download 1, download 4');
  assert.ok(logs.some((l) => /synced to Nederlands in \d+ ms: excellent \(×1\.0417, \+6\.42 s\)/.test(l)), logs.join('\n'));
  assert.equal(await captionsHidden(page), true);
  assert.equal(await page.evaluate(() => (window as any).clicks), 0, 'clicks on the card reach the page');
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  await page.evaluate(() => document.getElementById('player')!.requestFullscreen());
  await page.waitForFunction(() => document.fullscreenElement?.querySelectorAll('subfix-ui').length === 2);
  await seek(page, REF[200] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 201', 'line 201 in fullscreen');
});

test('second language: the card offers it; switching searches only it and offers the first back; Settings changes show at once', async () => {
  await resetStorage({ languages: ['en', 'bg'], apiKey: 'test-key', username: '', token: '' });
  const page = await openPrime();
  assert.match(await confirm(page), /In time · excellent .* Show in Bulgarian/);
  await click(page, 'Show in Bulgarian');
  assert.match(await cardShows(page, 'Show in English'), /In time · excellent/);
  assert.ok(logs.some((l) => l.includes('searching bg,')), logs.join('\n'));
  assert.ok(logs.some((l) => /Showing .* \(bg\)/.test(l)), logs.join('\n'));
  await (await background()).evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object), languages: ['bg', 'de'] } });
  });
  assert.match(await cardShows(page, 'Show in German'), /In time · excellent .* Show in German Other language… Turn off subtitles/);
});

test('turn off: lines gone, Prime captions back, the question again; the stored pick is reused without a new download', async () => {
  await resetStorage();
  const page = await openPrime();
  await confirm(page);
  await click(page, 'Turn off subtitles');
  await cardShows(page, 'Is this Fall (2022)?');
  assert.equal(await captionsHidden(page), false);
  await seek(page, REF[150] + 0.5);
  assert.equal(await overlayLine(page), '');
  const before = await osCalls();
  await click(page, 'Yes');
  assert.match(await cardShows(page, 'In time'), /In time · excellent Fall\.2022\.720p\.BluRay\.x264/);
  assert.equal(await osCalls(), before, 'no new search or download');
  assert.ok(logs.some((l) => l.includes('Trying the file shown last time')));
});

test('No: the title and year typed in the form are searched with Enter', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, 'No');
  await cardShows(page, 'Which film is this?');
  await type(page, 'title', 'fall');
  await type(page, 'year', '2022');
  await page.keyboard.press('Enter');
  assert.match(await cardShows(page, 'In time'), /In time · excellent/);
  assert.ok(logs.some((l) => l.startsWith('[SubFix] fall (2022): searching en')), logs.join('\n'));
});

test('× closes the card; pressed during a search, it shows nothing from that search', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, '×');
  await until(async () => (await card(page)) === '', 'card closed');
  await setMock({ searchDelay: 1500 });
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  await click(page, 'Yes');
  await cardShows(page, 'Searching…');
  await click(page, '×');
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await card(page), '');
  assert.equal(await captionsHidden(page), false);
  assert.ok(!logs.some((l) => l.includes('Showing')), logs.join('\n'));
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
});

test('quota: the limit message, with OpenSubtitles’ words and the login hint', async () => {
  await resetStorage();
  await setMock({ quota: true });
  const page = await openPrime();
  const shown = await confirm(page);
  assert.match(shown, /Daily download limit reached You have downloaded your allowed 5 subtitles for 24h .*log in .* for 20\. Open settings/);
  assert.equal(await osCalls(), 'search, download 1');
});

test('no Prime track: the top file is shown unsynced, and the card says so', async () => {
  await resetStorage();
  const page = await openPrime('notracks');
  const shown = await confirm(page);
  assert.match(shown, /Shown as is · not synced Fall\.2022\.1080p\.WEB-DL Prime Video has no subtitle track here to sync to\./);
  assert.equal(await osCalls(), 'search, download 1');
});

test('a trailer’s track is not used to sync the film', async () => {
  await resetStorage();
  const page = await openPrime('trailer');
  const shown = await confirm(page);
  assert.match(shown, /Shown as is · not synced Fall\.2022\.1080p\.WEB-DL/);
  assert.ok(logs.some((l) => /Track Trailer NL is not this video's \(last line at 0:01:\d\d/.test(l)), logs.join('\n'));
});

test('Load file…: a local file is synced to Prime’s track', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  const chooser = page.waitForEvent('filechooser');
  await click(page, 'Load file…');
  await (await chooser).setFiles({ name: 'Fall.en.srt', mimeType: 'text/plain', buffer: Buffer.from(FILES[4]) });
  assert.match(await cardShows(page, 'In time'), /In time · excellent Fall\.en\.srt Show in English Other language… Turn off subtitles/);
  assert.equal(await osCalls(), '');
  await seek(page, REF[100] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 101', 'line 101 on the video');
});

test('episode without its numbers: the form asks for season and episode, then that episode is searched', async () => {
  await resetStorage();
  const page = await openPrime('episode');
  await toggle();
  await cardShows(page, 'Which episode is this?');
  assert.equal(await osCalls(), '');
  await type(page, 'season', '1');
  await type(page, 'episode', '1');
  await page.keyboard.press('Enter');
  assert.match(await cardShows(page, 'In time'), /In time · excellent/);
  assert.match((await osQueries())[0], /episode_number=1&languages=en&page=1&query=the\+boys&season_number=1&type=episode$/);
  assert.ok(logs.some((l) => l.startsWith('[SubFix] The Boys S01E01: searching en')), logs.join('\n'));
});

test('page scripts cannot reach or press the card', async () => {
  await resetStorage();
  const page = await openPrime();
  await toggle();
  await cardShows(page, 'Is this Fall (2022)?');
  const roots = await page.evaluate(() => [...document.querySelectorAll('subfix-ui')].map((h) => h.shadowRoot));
  assert.deepEqual(roots, [null]);
  await page.evaluate(() => {
    for (const h of document.querySelectorAll('subfix-ui')) {
      h.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    }
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.match(await card(page), /Is this Fall \(2022\)\?/);
  assert.equal(await osCalls(), '');
});


test('look and keys: lines sit above the control bar only while it shows; settings restyle them live; ] nudges later; Alt+↑ moves up', async () => {
  await resetStorage();
  const page = await openPrime();
  await page.evaluate(() => {
    (window as any).keys = 0;
    document.addEventListener('keydown', (e) => /^(Shift|Alt)$/.test(e.key) || (window as any).keys++, true);
  });
  await confirm(page);
  await seek(page, REF[150] + 0.5);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 on the video');
  const bar = (opacity: number) => page.evaluate((o) => (document.getElementById('controls')!.style.opacity = String(o)), opacity);
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.92) < 2, 'lines at 8% with the bar hidden');
  // The bar shows: 81 px = 15% of the video, so the lines sit at 16%.
  await bar(1);
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.84) < 2, 'lines above the bar');
  assert.ok(logs.some((l) => l.includes('Player controls found: div#controls')), logs.join('\n'));
  await bar(0);
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.92) < 2, 'lines back down with the bar hidden');
  await bar(1);

  const sw = await background();
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object), liftAboveControls: false, textColor: '#ffff00' } });
  });
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.92) < 2, 'lines back at 8%');
  const line = (await dom(page)).find((n) => n.nodeName === 'SPAN' && attr(n, 'class') === 'line')!;
  assert.match(attr(line, 'style') ?? '', /color: rgb\(255, 255, 0\)/);

  // Shift+] = 1 s later: at 2 s into line 151 (which lasts 1.4 s), line 151 shows.
  await page.keyboard.press('Shift+BracketRight');
  assert.equal(await toastText(page), 'Subtitles +1.0 s (later)');
  await seek(page, REF[150] + 2);
  await until(async () => (await overlayLine(page)) === 'Line 151', 'line 151 a second later');

  await page.keyboard.press('Alt+ArrowUp');
  await until(async () => (await toastText(page)) === 'Position 9%', 'position toast');
  await until(async () => Math.abs((await lineBottom(page)) - 540 * 0.91) < 2, 'lines moved up');
  assert.equal((await sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { position: number }).position)), 9);
  assert.equal(await page.evaluate(() => (window as any).keys), 0, 'our keys reach the player');
});

test('options: languages and key are saved; logging out forgets the token and the background login', async () => {
  await resetStorage({ languages: ['en'], apiKey: '', username: 'bob', token: 'tok' });
  const sw = await background();
  await sw.evaluate(() => chrome.storage.local.set({ 'os-login': { token: 'tok', host: 'vip-api.opensubtitles.com' } }));
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.locator('#account').filter({ hasText: 'Logged in as bob.' }).waitFor();
  assert.equal(await page.locator('#access').isHidden(), true, 'host access is granted in Chromium');
  // Lists, not dropdowns; the saved choice is scrolled into view.
  await page.locator('#lang1 option[value=en]').waitFor();
  assert.equal(await page.evaluate(() => (document.getElementById('lang1') as HTMLSelectElement).size), 8);
  assert.ok(await page.evaluate(() => {
    const list = document.getElementById('lang1')!.getBoundingClientRect();
    const en = document.querySelector('#lang1 option[value=en]')!.getBoundingClientRect();
    return en.top >= list.top && en.bottom <= list.bottom;
  }), 'English visible in the first list');
  await page.selectOption('#lang1', 'bg');
  await page.selectOption('#lang2', 'en');
  await until(
    async () => (await sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { languages: string[] }).languages.join())) === 'bg,en',
    'languages saved without Save',
  );
  await page.locator('#textSize').fill('150');
  await page.fill('#apiKey', '  my-key ');
  await page.click('#settings button[type=submit]');
  await page.locator('#saved').filter({ hasText: 'Saved.' }).waitFor();
  await page.click('#logout');
  await page.locator('#account').filter({ hasText: 'Not logged in.' }).waitFor();
  const stored = await sw.evaluate(() => chrome.storage.local.get(['settings', 'os-login']));
  assert.deepEqual(stored, {
    settings: {
      languages: ['bg', 'en'], apiKey: 'my-key', username: '', token: '',
      textSize: 150, position: 8, textColor: '#ffffff', backgroundOpacity: 60, liftAboveControls: true,
    },
  });
});
