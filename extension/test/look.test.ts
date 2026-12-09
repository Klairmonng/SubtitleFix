import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, baseLang, iso639_2Codes, languageName, matchRequestedLanguage } from '../src/shared/languages.ts';
import { DEFAULT_LOOK, hotkey, layout } from '../src/shared/look.ts';

test('languages: any OpenSubtitles language, Bulgarian included, each with a name and listed once', () => {
  assert.ok(LANGUAGES.length > 60);
  assert.equal(new Set(LANGUAGES).size, LANGUAGES.length);
  assert.equal(languageName('bg'), 'Bulgarian');
  assert.equal(languageName('zh-TW'), 'Chinese (traditional)');
  for (const code of LANGUAGES) assert.notEqual(languageName(code), code, code);
});

test('languages: every language maps to ISO-639-2 codes and matches provider codes back', () => {
  for (const code of LANGUAGES) {
    const codes = iso639_2Codes(code);
    assert.ok(codes.length >= 1, code);
    for (const c of codes) assert.match(c, /^[a-z]{3}$/, `${code} -> ${c}`);
    assert.equal(matchRequestedLanguage(codes[0], [code]), code, `${code} <-> ${codes[0]}`);
  }
  assert.equal(matchRequestedLanguage('bul', ['en', 'bg']), 'bg');
  assert.equal(matchRequestedLanguage('nld', ['nl']), 'nl');
  assert.equal(matchRequestedLanguage('dut', ['nl']), 'nl');
  assert.equal(matchRequestedLanguage('pob', ['pt-PT', 'pt-BR']), 'pt-BR');
  assert.equal(matchRequestedLanguage('por', ['pt-PT', 'pt-BR']), 'pt-PT');
  assert.equal(matchRequestedLanguage('fre', ['bg']), undefined);
  assert.equal(baseLang('pt-BR'), 'pt');
  assert.equal(baseLang('bg'), 'bg');
});

test('layout: size scales with the video height and the setting', () => {
  assert.equal(layout(DEFAULT_LOOK, 1000).fontPx, 45);
  assert.equal(layout({ ...DEFAULT_LOOK, textSize: 150 }, 1000).fontPx, 67.5);
  assert.equal(layout(DEFAULT_LOOK, 100).fontPx, 12, 'never below 12 px');
});

test('layout: lines sit just above the control bar while it shows, unless already higher or turned off', () => {
  assert.equal(layout(DEFAULT_LOOK, 1000).bottomPct, DEFAULT_LOOK.position);
  assert.equal(layout(DEFAULT_LOOK, 1000, 15).bottomPct, 16);
  assert.equal(layout(DEFAULT_LOOK, 1000, 3).bottomPct, DEFAULT_LOOK.position, 'a thin bar below the lines changes nothing');
  assert.equal(layout({ ...DEFAULT_LOOK, position: 30 }, 1000, 15).bottomPct, 30);
  assert.equal(layout({ ...DEFAULT_LOOK, liftAboveControls: false }, 1000, 15).bottomPct, DEFAULT_LOOK.position);
});

test('hotkeys: [ ] nudge 0.1 s, with Shift 1 s; Alt+arrows move; other keys and Ctrl/Cmd are left alone', () => {
  const key = (code: string, mods: { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}) =>
    hotkey({ code, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods });
  assert.deepEqual(key('BracketLeft'), { nudge: -0.1 });
  assert.deepEqual(key('BracketRight'), { nudge: 0.1 });
  assert.deepEqual(key('BracketRight', { shiftKey: true }), { nudge: 1 });
  assert.deepEqual(key('BracketLeft', { shiftKey: true }), { nudge: -1 });
  assert.deepEqual(key('ArrowUp', { altKey: true }), { move: 1 });
  assert.deepEqual(key('ArrowDown', { altKey: true }), { move: -1 });
  assert.equal(key('ArrowUp'), undefined, 'plain arrows stay Prime’s (volume)');
  assert.equal(key('BracketLeft', { ctrlKey: true }), undefined);
  assert.equal(key('KeyF'), undefined);
});
