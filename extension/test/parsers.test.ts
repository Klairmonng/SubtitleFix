import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cueAt } from '../src/core/cues.ts';
import { parseSrt } from '../src/core/srt.ts';
import { parseTtml } from '../src/core/ttml.ts';

test('SRT with BOM, CRLF and tags', () => {
  const cues = parseSrt('﻿1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Hello</i>\r\nthere\r\n\r\n2\r\n01:02:03,004 --> 01:02:04,000\r\nBye &amp;\r\n');
  assert.deepEqual(cues, [
    { start: 1.5, end: 3, text: 'Hello\nthere' },
    { start: 3723.004, end: 3724, text: 'Bye &amp;' },
  ]);
});

test('WebVTT short timestamps', () => {
  const cues = parseSrt('WEBVTT\n\n00:01.000 --> 00:02.500 align:start\nHi\n');
  assert.deepEqual(cues, [{ start: 1, end: 2.5, text: 'Hi' }]);
});

test('TTML ticks, br, entities, nested spans', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:tickRate="10000000">
  <head><styling/></head>
  <body><div>
    <p begin="40110000t" end="60000000t">Rock &amp; <span tts:fontStyle="italic">roll</span><br/>  line two </p>
    <p begin="00:01:00.500" end="00:01:02.000">Clock</p>
  </div></body>
</tt>`;
  assert.deepEqual(parseTtml(xml), [
    { start: 4.011, end: 6, text: 'Rock & roll\nline two' },
    { start: 60.5, end: 62, text: 'Clock' },
  ]);
});

test('TTML frames with 1000/1001 multiplier, dur, and div offset', () => {
  const xml = `<tt xmlns:ttp="p" ttp:frameRate="24" ttp:frameRateMultiplier="1000 1001"><body><div begin="10s">
    <p begin="00:00:01:12" dur="2s">A</p></div></body></tt>`;
  const [c] = parseTtml(xml);
  assert.ok(Math.abs(c.start - (11 + 12 / (24000 / 1001))) < 1e-9);
  assert.ok(Math.abs(c.end - c.start - 2) < 1e-9);
});

test('cueAt finds the showing cue', () => {
  const cues = [{ start: 1, end: 2, text: 'a' }, { start: 3, end: 4, text: 'b' }];
  assert.equal(cueAt(cues, 0.5), -1);
  assert.equal(cueAt(cues, 1.5), 0);
  assert.equal(cueAt(cues, 2.5), -1);
  assert.equal(cueAt(cues, 3), 1);
});
