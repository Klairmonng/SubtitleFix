import assert from 'node:assert/strict';
import { test } from 'node:test';
import { download, login, search, type Deps } from '../src/background/opensubtitles.ts';
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/settings.ts';
import pkg from '../package.json' with { type: 'json' };

const DAY = 24 * 3600_000;
const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHi\n';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

/** Mock browser: `route` answers each request with [status, JSON body or file text]. */
function setup(route: (call: Call) => [number, unknown], settings: Partial<Settings> = { apiKey: 'key' }) {
  const calls: Call[] = [];
  const stored = new Map<string, unknown>();
  let current: Settings = { ...DEFAULT_SETTINGS, ...settings };
  const env = { calls, stored, now: 0, settings: () => current };
  const deps: Deps = {
    fetch: (async (url: string, init: RequestInit = {}) => {
      const call: Call = {
        url,
        method: init.method ?? 'GET',
        headers: (init.headers ?? {}) as Record<string, string>,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      };
      calls.push(call);
      const [status, body] = route(call);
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
    now: () => env.now,
  };
  return { env, deps };
}

function result(fileId: number, a: Record<string, unknown> = {}) {
  return {
    attributes: {
      language: 'en',
      download_count: 10,
      release: 'Fall.2022.WEB-DL',
      feature_details: { title: 'Fall', year: 2022 },
      files: [{ file_id: fileId, file_name: `${fileId}.srt` }],
      ...a,
    },
  };
}

/** Search answers: 5 pages of 2 results, one machine-translated. */
function searchRoute(call: Call): [number, unknown] {
  const page = Number(new URL(call.url).searchParams.get('page'));
  return [200, { total_pages: 5, data: [result(page * 10, { machine_translated: page === 1 }), result(page * 10 + 1)] }];
}

const FALL = { title: 'Fall', year: 2022, languages: ['nl', 'EN'] };

test('without an API key nothing is requested and Settings are named', async () => {
  const { env, deps } = setup(searchRoute, {});
  for (const res of [await search(FALL, deps), await download(1, deps), await login('u', 'p', deps)]) {
    assert.equal(res.ok, false);
    assert.match(!res.ok ? res.error : '', /API key in SubFix Settings/);
  }
  assert.equal(env.calls.length, 0);
});

test('search reads at most 2 pages, sorted lowercase params and headers, drops machine translations', async () => {
  const { env, deps } = setup(searchRoute);
  const res = await search(FALL, deps);
  assert.equal(env.calls.length, 2);
  const [first] = env.calls;
  assert.equal(
    first.url,
    'https://api.opensubtitles.com/api/v1/subtitles?ai_translated=exclude&languages=en%2Cnl&page=1&query=fall&type=movie&year=2022',
  );
  assert.equal(first.method, 'GET');
  assert.deepEqual(first.headers, {
    'Api-Key': 'key',
    'User-Agent': `SubFix v${pkg.version}`,
    'X-User-Agent': `SubFix v${pkg.version}`,
    Accept: 'application/json',
  });
  assert.ok(res.ok);
  assert.deepEqual(res.candidates.map((c) => c.fileId).sort(), [11, 20, 21]);
});

test('episode search: series title, season and episode numbers, no year; cached per episode', async () => {
  const { env, deps } = setup(() => [200, { total_pages: 1, data: [result(1)] }]);
  const episode = { title: 'The Boys', season: 1, number: 3, languages: ['en'] };
  assert.ok((await search(episode, deps)).ok);
  assert.equal(
    env.calls[0].url,
    'https://api.opensubtitles.com/api/v1/subtitles?ai_translated=exclude&episode_number=3&languages=en&page=1&query=the+boys&season_number=1&type=episode',
  );
  await search(episode, deps);
  assert.equal(env.calls.length, 1, 'cached');
  await search({ ...episode, number: 4 }, deps);
  assert.equal(env.calls.length, 2, 'another episode is another search');
});

test('search stops at the last page; a failing second page keeps the first', async () => {
  const one = setup(() => [200, { total_pages: 1, data: [result(1)] }]);
  assert.ok((await search(FALL, one.deps)).ok);
  assert.equal(one.env.calls.length, 1);

  const flaky = setup((call) => (call.url.includes('page=2') ? [503, {}] : searchRoute(call)));
  const res = await search(FALL, flaky.deps);
  assert.ok(res.ok);
  assert.deepEqual(res.candidates.map((c) => c.fileId), [11]);

  const down = setup(() => [500, { message: 'Server error' }]);
  assert.deepEqual(await search(FALL, down.deps), { ok: false, error: 'OpenSubtitles search failed (500): Server error' });
});

test('search results are cached for 7 days per title, year and languages', async () => {
  const { env, deps } = setup(searchRoute);
  const first = await search(FALL, deps);
  env.now = 6 * DAY;
  assert.deepEqual(await search({ ...FALL, title: ' fall ' }, deps), first);
  assert.equal(env.calls.length, 2);
  await search({ ...FALL, languages: ['en', 'nl'] }, deps);
  assert.equal(env.calls.length, 4);
  env.now = 8 * DAY;
  await search(FALL, deps);
  assert.equal(env.calls.length, 6);
});

test('download posts the file id, fetches the link, and a cached file spends no quota', async () => {
  const { env, deps } = setup((call) =>
    call.url.endsWith('/download')
      ? [200, { link: 'https://www.opensubtitles.com/download/abc/subfile/fall.srt', remaining: 4 }]
      : [200, SRT],
  );
  assert.deepEqual(await download(7, deps), { ok: true, text: SRT, remaining: 4 });
  assert.equal(env.calls[0].method, 'POST');
  assert.deepEqual(env.calls[0].body, { file_id: 7, sub_format: 'srt' });
  assert.equal(env.calls[0].headers['Content-Type'], 'application/json');
  assert.equal(env.calls[1].url, 'https://www.opensubtitles.com/download/abc/subfile/fall.srt');
  env.now = 365 * DAY;
  assert.deepEqual(await download(7, deps), { ok: true, text: SRT });
  assert.equal(env.calls.length, 2);
});

test('download quota: remaining < 0, "allowed" message, HTTP 406/407', async () => {
  const answers: [number, unknown][] = [
    [200, { link: 'x', remaining: -1, reset_time: '5 hours and 2 minutes' }],
    [406, { message: 'You have downloaded your allowed 5 subtitles for 24h.', reset_time: '1 hours' }],
    [406, {}],
    [407, { message: 'Quota renewed in 3 hours', reset_time: '3 hours' }],
  ];
  const errors = [];
  for (const answer of answers) {
    const { env, deps } = setup(() => answer);
    const res = await download(1, deps);
    assert.equal(env.calls.length, 1);
    assert.ok(!res.ok && res.quota);
    errors.push(res.error);
  }
  assert.deepEqual(errors, [
    'OpenSubtitles daily download limit reached. Resets in 5 hours and 2 minutes.',
    'You have downloaded your allowed 5 subtitles for 24h. Resets in 1 hours.',
    'OpenSubtitles daily download limit reached.',
    'Quota renewed in 3 hours',
  ]);
});

test('expired login: forgotten, retried once anonymously', async () => {
  const LINK = 'https://www.opensubtitles.com/download/f.srt';
  const route = (anonymous: [number, unknown]) => (call: Call): [number, unknown] =>
    call.url === LINK ? [200, SRT] : call.headers.Authorization ? [401, { message: 'Unauthorized' }] : anonymous;
  const loggedIn = { apiKey: 'key', username: 'me', token: 'old' };

  const ok = setup(route([200, { link: LINK, remaining: 4 }]), loggedIn);
  await ok.deps.store.set({ 'os-login': { token: 'old', host: 'vip-api.opensubtitles.com' } });
  assert.deepEqual(await download(1, ok.deps), { ok: true, text: SRT, remaining: 4 });
  const [first, retry] = ok.env.calls;
  assert.equal(first.url, 'https://vip-api.opensubtitles.com/api/v1/download');
  assert.equal(retry.url, 'https://api.opensubtitles.com/api/v1/download');
  assert.equal(retry.headers.Authorization, undefined);
  assert.equal(ok.env.settings().token, '');
  assert.equal(ok.env.stored.get('os-login'), null);

  const RELOGIN = ' Your OpenSubtitles login expired - log in again in Settings.';
  const quota = setup(route([406, { message: 'You have downloaded your allowed 5 subtitles' }]), loggedIn);
  assert.deepEqual(await download(1, quota.deps), {
    ok: false,
    quota: true,
    error: `You have downloaded your allowed 5 subtitles${RELOGIN}`,
  });
  const twice = setup(route([401, {}]), loggedIn);
  assert.deepEqual(await download(1, twice.deps), { ok: false, error: `OpenSubtitles download failed (401).${RELOGIN}` });
  assert.equal(twice.env.calls.length, 2);
});

test('one file asked for twice at once is downloaded once', async () => {
  const { env, deps } = setup((call) => (call.url.endsWith('/download') ? [200, { link: 'https://x.opensubtitles.com/f', remaining: 1 }] : [200, SRT]));
  const [a, b] = await Promise.all([download(9, deps), download(9, deps)]);
  assert.deepEqual(a, { ok: true, text: SRT, remaining: 1 });
  assert.deepEqual(b, a);
  assert.equal(env.calls.length, 2);
  await download(9, deps); // cached now
  assert.equal(env.calls.length, 2);
});

test('a file that cannot be cached is still returned', async () => {
  const { deps } = setup((call) => (call.url.endsWith('/download') ? [200, { link: 'https://x.opensubtitles.com/f', remaining: 1 }] : [200, SRT]));
  deps.store.set = async () => {
    throw new Error('QUOTA_BYTES quota exceeded');
  };
  assert.deepEqual(await download(2, deps), { ok: true, text: SRT, remaining: 1 });
});

test('download errors: bad response, network down', async () => {
  const noLink = setup(() => [200, {}]);
  assert.deepEqual(await download(1, noLink.deps), { ok: false, error: 'OpenSubtitles download failed (200).' });

  const { deps } = setup(() => [200, {}]);
  deps.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  assert.deepEqual(await download(1, deps), { ok: false, error: 'Could not reach OpenSubtitles (Failed to fetch).' });
});

test('login saves the token; downloads then use it on the host login gave', async () => {
  const { env, deps } = setup((call) => {
    if (call.url.endsWith('/login')) return [200, { token: 'T', base_url: 'vip-api.opensubtitles.com', user: { allowed_downloads: 20 } }];
    if (call.url.endsWith('/download')) return [200, { link: 'https://dl.example/f.srt', remaining: 19 }];
    return [200, SRT];
  });
  assert.deepEqual(await login('me', 'pw', deps), { ok: true, allowedDownloads: 20 });
  assert.equal(env.calls[0].url, 'https://api.opensubtitles.com/api/v1/login');
  assert.deepEqual(env.calls[0].body, { username: 'me', password: 'pw' });
  assert.equal(env.calls[0].headers.Authorization, undefined);
  assert.equal(env.settings().token, 'T');
  assert.equal(env.settings().username, 'me');

  await download(3, deps);
  assert.equal(env.calls[1].url, 'https://vip-api.opensubtitles.com/api/v1/download');
  assert.equal(env.calls[1].headers.Authorization, 'Bearer T');
  // Search needs no login.
  await search(FALL, deps);
  assert.equal(env.calls[3].headers.Authorization, undefined);
});

test('login ignores a base_url outside opensubtitles.com', async () => {
  for (const baseUrl of ['https://evil.example/api/v1', 'opensubtitles.com.evil.example', 'https://api.opensubtitles.com@evil.example', undefined]) {
    const { env, deps } = setup((call) =>
      call.url.endsWith('/login') ? [200, { token: 'T', base_url: baseUrl }] : [200, { link: 'https://www.opensubtitles.com/f' }],
    );
    assert.ok((await login('me', 'pw', deps)).ok);
    await download(4, deps);
    assert.equal(env.calls[1].url, 'https://api.opensubtitles.com/api/v1/download', String(baseUrl));
  }
});

test('login failure says to check the account', async () => {
  const { env, deps } = setup(() => [401, { message: 'Error, invalid username/password' }]);
  assert.deepEqual(await login('me', 'bad', deps), {
    ok: false,
    error: 'OpenSubtitles login failed - check the username and password.',
  });
  assert.equal(env.settings().token, '');
});
