// The YouTube adapter loaded by a click into an embed on another site: what start() reads from the page, with
// stand-ins for the DOM. Its own file: start() sets the sniffer's page video for good.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSubtitles } from '../src/core/choose.ts';
import type { Sniffed } from '../src/sites/types.ts';
import { sniffer } from '../src/sites/youtube/page.ts';

const EMBED = 'https://www.youtube-nocookie.com';
const BASE = `${EMBED}/api/timedtext?v=emb1&lang=nl&signature=S`;
/** The captions the player fetched before SubFix came. */
const FETCHED = `${BASE}&fmt=json3&pot=TOKEN`;
const LINE = JSON.stringify({ events: [{ tStartMs: 1500, dDurationMs: 2000, segs: [{ utf8: 'Hallo' }] }] });
const response = {
  videoDetails: { videoId: 'emb1', title: 'Fall (2022)', lengthSeconds: '1800' },
  captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: BASE, name: { simpleText: 'Nederlands' }, vssId: '.nl', languageCode: 'nl' }] } },
};

test('an embed: tracks and title from its player element, the captions fetched before read again', async () => {
  const fetched: string[] = [];
  const reported: Sniffed[] = [];
  Object.assign(globalThis, {
    window: globalThis,
    location: { href: `${EMBED}/embed/emb1?autoplay=1` },
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById: (id: string) => (id === 'movie_player' ? { getPlayerResponse: () => response } : null),
    },
    // The hook's fetch: the sniffer reads what it wants.
    fetch: async (url: string) => {
      fetched.push(url);
      const found = sniffer.wants(url) ? sniffer.read(url, LINE) : undefined;
      if (found) reported.push(found);
    },
  });
  const entries = performance.getEntriesByType;
  performance.getEntriesByType = ((type: string) => (type === 'resource' ? [{ name: `${EMBED}/s/player/base.js` }, { name: FETCHED }] : [])) as never;
  try {
    sniffer.start!((found) => reported.push(found));
    await new Promise((r) => setTimeout(r, 0));
  } finally {
    performance.getEntriesByType = entries;
  }
  assert.deepEqual(fetched, [FETCHED]);
  const [first, captions] = reported;
  assert.deepEqual(first.tracks?.map((t) => [t.language, t.name]), [['nl', 'Nederlands']]);
  assert.deepEqual(first.title, { title: 'Fall', year: 2022 });
  assert.equal(captions.used, first.tracks![0].url);
  const text = await sniffer.load!(first.tracks![0], async (url) => assert.fail(`fetched ${url}`));
  assert.deepEqual(parseSubtitles(text), [{ start: 1.5, end: 3.5, text: 'Hallo' }]);
});
