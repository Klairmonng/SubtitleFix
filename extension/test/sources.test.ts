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
});
