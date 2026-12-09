import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadAny, searchAll } from '../src/background/sources.ts';
import type { Deps } from '../src/background/cache.ts';
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/settings.ts';

const SRT = '1\n00:00:01,000 --> 00:00:02,000\nЗдравей\n';

interface Call {
  url: string;
  method: string;
}

function setup(route: (url: string) => [number, unknown], settings: Partial<Settings> = {}) {
  const calls: Call[] = [];
  const stored = new Map<string, unknown>();
  let current: Settings = { ...DEFAULT_SETTINGS, ...settings };
  const deps: Deps = {
    fetch: (async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), method: init.method ?? 'GET' });
      const [status, body] = route(String(url));
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    }) as typeof fetch,
    store: {
      get: async (key) => (stored.has(key) ? { [key]: structuredClone(stored.get(key)) } : {}),
      set: async (items) => {
        for (const [k, v] of Object.entries(items)) stored.set(k, structuredClone(v));
      },
    },
    loadSettings: async () => current,
    saveSettings: async (change) => {
      current = { ...current, ...change };
    },
    now: () => 1_000_000,
  };
  return { calls, deps };
}

test('works without an OpenSubtitles API key using free sources for any requested language', async () => {
  const { calls, deps } = setup((url) => {
    if (url.includes('v3-cinemeta.strem.io/catalog/series/top/search=Naruto.json')) {
      return [200, { metas: [{ id: 'tt0409591', name: 'Naruto', releaseInfo: '2002-2007' }] }];
    }
    if (url.includes('opensubtitles-v3.strem.io/subtitles/series/tt0409591:1:1.json')) {
      return [
        200,
        {
          subtitles: [
            { id: '1', url: 'https://subs5.strem.io/bg1.srt', lang: 'bul', movieReleaseName: 'Naruto.S01E01.WEB-DL', season: 1, episode: 1 },
            { id: '2', url: 'https://subs5.strem.io/en1.srt', lang: 'eng', movieReleaseName: 'Naruto.S01E01.HDTV', season: 1, episode: 1 },
            { id: '3', url: 'https://subs5.strem.io/wrong-ep.srt', lang: 'bul', movieReleaseName: 'Naruto.S01E02', season: 1, episode: 2 },
            { id: '4', url: 'https://evil.example/sub.srt', lang: 'bul', movieReleaseName: 'Evil', season: 1, episode: 1 },
          ],
        },
      ];
    }
    if (url.includes('api.gestdown.info/shows/search/Naruto')) {
      return [200, { shows: [{ id: 'gd-naruto', name: 'Naruto' }] }];
    }
    if (url.includes('api.gestdown.info/subtitles/get/gd-naruto/1/1/bg')) {
      return [404, {}];
    }
    if (url.includes('api.gestdown.info/subtitles/get/gd-naruto/1/1/en')) {
      return [
        200,
        {
          matchingSubtitles: [
            { subtitleId: 'gd_1', version: 'Naruto.S01E01.AMZN.WEB-DL', completed: true, downloadCount: 100 },
            { subtitleId: 'gd_2', version: 'Incomplete', completed: false, downloadCount: 500 },
          ],
        },
      ];
    }
    if (url === 'https://subs5.strem.io/bg1.srt') return [200, SRT];
    if (url === 'https://api.gestdown.info/subtitles/download/gd_1') return [200, '1\n00:00:01,000 --> 00:00:02,000\nHi\n'];
    return [404, {}];
  });

  const res = await searchAll({ title: 'Naruto', season: 1, number: 1, languages: ['bg', 'en'] }, deps);
  assert.ok(res.ok);
  assert.deepEqual(
    res.candidates.map((c) => [c.fileId, c.language, c.release]),
    [
      ['os3:https://subs5.strem.io/bg1.srt', 'bg', 'Naruto.S01E01.WEB-DL'],
      ['gestdown:gd_1', 'en', 'Naruto.S01E01.AMZN.WEB-DL'],
      ['os3:https://subs5.strem.io/en1.srt', 'en', 'Naruto.S01E01.HDTV'],
    ],
  );
  assert.ok(!calls.some((c) => c.url.includes('api.opensubtitles.com')));

  assert.deepEqual(await downloadAny('os3:https://subs5.strem.io/bg1.srt', deps), { ok: true, text: SRT });
  assert.deepEqual(await downloadAny('gestdown:gd_1', deps), { ok: true, text: '1\n00:00:01,000 --> 00:00:02,000\nHi\n' });
  // Cached on second download:
  const before = calls.length;
  assert.deepEqual(await downloadAny('os3:https://subs5.strem.io/bg1.srt', deps), { ok: true, text: SRT });
  assert.equal(calls.length, before);
});

test('with an OpenSubtitles API key, merges all sources and prefers free copy of duplicate release', async () => {
  const { deps } = setup(
    (url) => {
      if (url.includes('api.opensubtitles.com/api/v1/subtitles')) {
        return [
          200,
          {
            total_pages: 1,
            data: [
              {
                attributes: {
                  language: 'bg',
                  download_count: 50,
                  release: 'Fall.2022.WEB-DL',
                  feature_details: { title: 'Fall', year: 2022 },
                  files: [{ file_id: 42 }],
                },
              },
              {
                attributes: {
                  language: 'bg',
                  download_count: 10,
                  release: 'Fall.2022.BluRay',
                  feature_details: { title: 'Fall', year: 2022 },
                  files: [{ file_id: 43 }],
                },
              },
            ],
          },
        ];
      }
      if (url.includes('v3-cinemeta.strem.io/catalog/movie/top/search=Fall.json')) {
        return [200, { metas: [{ id: 'tt15325794', name: 'Fall', releaseInfo: '2022' }] }];
      }
      if (url.includes('opensubtitles-v3.strem.io/subtitles/movie/tt15325794.json')) {
        return [
          200,
          {
            subtitles: [{ id: '9', url: 'https://subs5.strem.io/fall-bg.srt', lang: 'bul', movieReleaseName: 'Fall.2022.WEB-DL' }],
          },
        ];
      }
      return [404, {}];
    },
    { apiKey: 'test-key' },
  );

  const res = await searchAll({ title: 'Fall', year: 2022, languages: ['bg'] }, deps);
  assert.ok(res.ok);
  assert.deepEqual(
    res.candidates.map((c) => c.fileId),
    ['os3:https://subs5.strem.io/fall-bg.srt', 43],
  );
});

test('partial source failure still returns results from healthy sources; total failure returns error', async () => {
  const partial = setup((url) => {
    if (url.includes('v3-cinemeta.strem.io')) throw new Error('network down');
    if (url.includes('api.gestdown.info/shows/search/')) return [200, { shows: [{ id: 'g1', name: 'The Boys' }] }];
    if (url.includes('api.gestdown.info/subtitles/get/')) {
      return [200, { matchingSubtitles: [{ subtitleId: 'g_sub', version: 'The.Boys.S01E01.WEB', completed: true }] }];
    }
    return [404, {}];
  });
  const ok = await searchAll({ title: 'The Boys', season: 1, number: 1, languages: ['en'] }, partial.deps);
  assert.ok(ok.ok);
  assert.deepEqual(ok.candidates.map((c) => c.fileId), ['gestdown:g_sub']);

  const allDown = setup(() => {
    throw new Error('offline');
  });
  const fail = await searchAll({ title: 'Fall', year: 2022, languages: ['en'] }, allDown.deps);
  assert.equal(fail.ok, false);
});

test('rejects invalid download IDs or untrusted URLs', async () => {
  const { deps } = setup(() => [200, SRT]);
  const badUrl = await downloadAny('os3:https://evil.example/bad.srt', deps);
  assert.equal(badUrl.ok, false);
  const badId = await downloadAny('gestdown:../etc/passwd', deps);
  assert.equal(badId.ok, false);
  const badSc = await downloadAny('sc:https://evil.example/subs/1/a.srt', deps);
  assert.equal(badSc.ok, false);
  const badScTx = await downloadAny('sc:tx:bg:https://www.subtitlecat.com/not-subs/a.srt', deps);
  assert.equal(badScTx.ok, false);
  const badSunacs = await downloadAny('sunacs:/other.php?id=1', deps);
  assert.equal(badSunacs.ok, false);
});

const SUNACS_SEARCH_HTML = `<table>
  <tr><td><a href="/subtitles/Boruto_Naruto_Next_Generations_01x01_01x09-121449/">Boruto - Naruto Next Generations - 01x01 - 01x09</a></td><td>1</td><td>23.976</td></tr>
  <tr><td><a href="/subtitles/Naruto_Shippuuden_001_012-51686/">Naruto Shippuuden - 001 - 012</a></td><td>1</td><td>23.976</td></tr>
  <tr><td><a href="/subtitles/Naruto_051_100-48575/">Naruto - 051 - 100</a><span class="smGray"> (2002)</span></td><td>1</td><td>23.976</td></tr>
  <tr><td><a href="/subtitles/Naruto_001_050-48573/" title="<b>Филм: Naruto - 001 - 050</b><br>Превод: conquest">Naruto - 001 - 050</a><span class="smGray"> (2002)</span></td><td>1</td><td>23.976</td></tr>
</table>`;

const SUNACS_INFO_HTML = `
  <a href="/getentry.php?id=48573&ei=0">Naruto - 028.srt</a>
  <a href="/getentry.php?id=48573&ei=1">Naruto (TV) 01bg.srt</a>
  <a href="/getentry.php?id=48573&ei=2">Naruto (TV) 02bg.srt</a>
  <a href="/getentry.php?id=48573&ei=50">subsunacs.net_48573.txt</a>
`;

const WIN1251_BYTES = new Uint8Array([
  // "1\n00:00:01,000 --> 00:00:02,000\nЗдравей\n" in windows-1251 (З=0xC7 д=0xE4 р=0xF0 а=0xE0 в=0xE2 е=0xE5 й=0xE9)
  ...Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n', 'ascii'),
  0xc7, 0xe4, 0xf0, 0xe0, 0xe2, 0xe5, 0xe9, 0x0a,
]);

test('Subsunacs: searches bg-only packs, extracts matching episode .srt with windows-1251 decoding, and outranks machine translations', async () => {
  const calls: string[] = [];
  const stored = new Map<string, unknown>();
  const deps: Deps = {
    fetch: (async (url: string) => {
      const u = String(url);
      calls.push(u);
      if (u === 'https://subsunacs.net/search.php?m=Naruto+01x01&l=0&t=Submit' || u === 'https://subsunacs.net/search.php?m=Naruto%2001x01&l=0&t=Submit') {
        return new Response('<table></table>', { status: 200 });
      }
      if (u === 'https://subsunacs.net/search.php?m=Naruto&l=0&t=Submit') {
        return new Response(SUNACS_SEARCH_HTML, { status: 200 });
      }
      if (u === 'https://subsunacs.net/subtitles/Naruto_001_050-48573/!') {
        return new Response(SUNACS_INFO_HTML, { status: 200 });
      }
      if (u === 'https://subsunacs.net/getentry.php?id=48573&ei=1') {
        return new Response(WIN1251_BYTES, { status: 200 });
      }
      if (u === 'https://www.subtitlecat.com/index.php?search=Naruto%20S01E01') return new Response(SC_SEARCH_HTML, { status: 200 });
      if (u === 'https://www.subtitlecat.com/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en.html') {
        return new Response(SC_DETAIL_HTML, { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch,
    store: {
      get: async (k) => (stored.has(k) ? { [k]: stored.get(k) } : {}),
      set: async (items) => {
        for (const [k, v] of Object.entries(items)) stored.set(k, v);
      },
    },
    loadSettings: async () => ({ ...DEFAULT_SETTINGS, languages: ['bg'] }),
    saveSettings: async () => {},
    now: () => 1_000_000,
  };

  const bgRes = await searchAll({ title: 'Naruto', season: 1, number: 1, languages: ['bg'] }, deps);
  assert.ok(bgRes.ok);
  assert.equal(bgRes.candidates[0].fileId, 'sunacs:/getentry.php?id=48573&ei=1');
  assert.equal(bgRes.candidates[0].language, 'bg');
  assert.equal(bgRes.candidates[1].fileId, 'sc:tx:bg:https://www.subtitlecat.com/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en-orig.srt');

  const dl = await downloadAny(bgRes.candidates[0].fileId, deps);
  assert.deepEqual(dl, { ok: true, text: '1\n00:00:01,000 --> 00:00:02,000\nЗдравей\n' });

  // Cached on second download, and skipped completely when Bulgarian is not requested:
  const before = calls.length;
  assert.deepEqual(await downloadAny(bgRes.candidates[0].fileId, deps), dl);
  assert.equal(calls.length, before);

  calls.length = 0;
  await searchAll({ title: 'Naruto', season: 1, number: 1, languages: ['en'] }, deps);
  assert.ok(!calls.some((u) => u.includes('subsunacs.net')));
});

const SC_SEARCH_HTML = `<table>
  <tr><td><a href="subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en.html">Naruto.S01E01.Enter.Naruto.Uzumaki.en</a></td><td class="sub-table__metric"><span class="sub-table__metric-value">21<span class="sub-table__metric-unit"> downloads</span></span></td></tr>
  <tr><td><a href="subs/999/Naruto.Shippuuden.001.html">Naruto.Shippuuden.001</a></td><td class="sub-table__metric"><span class="sub-table__metric-value">50<span class="sub-table__metric-unit"> downloads</span></span></td></tr>
  <tr><td><a href="subs/888/Naruto.S01E02.html">Naruto.S01E02</a></td><td class="sub-table__metric"><span class="sub-table__metric-value">90<span class="sub-table__metric-unit"> downloads</span></span></td></tr>
</table>`;

const SC_DETAIL_HTML = `
  <a href="/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en-en.srt">Download</a>
  <button id="bg" onclick="translate_from_server_folder('bg', 'Naruto.S01E01.Enter.Naruto.Uzumaki.en-orig.srt', '/subs/1491/')">Translate</button>
`;

const ORIG_SRT = [
  '1\n00:00:01,000 --> 00:00:02,000\nHello world!',
  '2\n00:00:03,500 --> 00:00:05,000\nFirst line\nSecond line',
].join('\n\n');

test('SubtitleCat: searches existing .srt files and falls back to Google Translate when missing in target language', async () => {
  const { calls, deps } = setup((url) => {
    if (url === 'https://www.subtitlecat.com/index.php?search=Naruto%20S01E01') return [200, SC_SEARCH_HTML];
    if (url === 'https://www.subtitlecat.com/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en.html') return [200, SC_DETAIL_HTML];
    if (url === 'https://www.subtitlecat.com/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en-en.srt') return [200, ORIG_SRT];
    if (url === 'https://www.subtitlecat.com/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en-orig.srt') return [200, ORIG_SRT];
    if (url.startsWith('https://translate.googleapis.com/translate_a/single')) {
      const q = new URL(url).searchParams.get('q') ?? '';
      const out = q
        .split('\n')
        .map((line) => `[bg] ${line}`)
        .join('\n');
      return [200, [[[out, q]]]];
    }
    return [404, {}];
  });

  const bgRes = await searchAll({ title: 'Naruto', season: 1, number: 1, languages: ['bg'] }, deps);
  assert.ok(bgRes.ok);
  assert.deepEqual(
    bgRes.candidates.map((c) => [c.fileId, c.language]),
    [['sc:tx:bg:https://www.subtitlecat.com/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en-orig.srt', 'bg']],
  );

  const dl = await downloadAny(bgRes.candidates[0].fileId, deps);
  assert.ok(dl.ok);
  assert.match(dl.text, /00:00:01,000 --> 00:00:02,000\n\[bg\] Hello world!/);
  assert.match(dl.text, /00:00:03,500 --> 00:00:05,000\n\[bg\] First line Second line/);

  // Cached on second download: zero extra network calls.
  const count = calls.length;
  assert.deepEqual(await downloadAny(bgRes.candidates[0].fileId, deps), dl);
  assert.equal(calls.length, count);

  // Direct .srt link is used for English when already present on the page (no translate call).
  const enRes = await searchAll({ title: 'Naruto', season: 1, number: 1, languages: ['en'] }, deps);
  assert.ok(enRes.ok);
  assert.deepEqual(
    enRes.candidates.map((c) => c.fileId),
    ['sc:https://www.subtitlecat.com/subs/1491/Naruto.S01E01.Enter.Naruto.Uzumaki.en-en.srt'],
  );
  assert.deepEqual(await downloadAny(enRes.candidates[0].fileId, deps), { ok: true, text: ORIG_SRT });

  // Splits translation batches when Google Translate collapses a newline.
  const collapsed = setup((url) => {
    if (url === 'https://www.subtitlecat.com/subs/1/collapse-orig.srt') return [200, ORIG_SRT];
    if (url.startsWith('https://translate.googleapis.com/translate_a/single')) {
      const q = new URL(url).searchParams.get('q') ?? '';
      return [200, [[[q.replace(/\n/g, ' '), q]]]];
    }
    return [404, {}];
  });
  const splitDl = await downloadAny('sc:tx:bg:https://www.subtitlecat.com/subs/1/collapse-orig.srt', collapsed.deps);
  assert.ok(splitDl.ok);
  assert.match(splitDl.text, /Hello world!/);
  assert.match(splitDl.text, /First line Second line/);
});
