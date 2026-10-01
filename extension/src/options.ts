// Options page: subtitle languages and look, OpenSubtitles API key and optional account, host access (Firefox).
import type { BgRequest, LoginResponse } from './shared/bg-messages.ts';
import { LANGUAGES, languageName } from './shared/languages.ts';
import type { Look } from './shared/look.ts';
import { loadSettings, saveSettings } from './shared/settings.ts';

const ORIGINS = chrome.runtime.getManifest().host_permissions ?? [];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const lang1 = $<HTMLSelectElement>('lang1');
const lang2 = $<HTMLSelectElement>('lang2');
const apiKey = $<HTMLInputElement>('apiKey');
const saved = $('saved');
const account = $('account');
const logout = $('logout');

for (const [name, code] of LANGUAGES.map((c) => [languageName(c), c]).sort(([a], [b]) => a.localeCompare(b))) {
  lang1.add(new Option(name, code));
  lang2.add(new Option(name, code));
}

const textSize = $<HTMLInputElement>('textSize');
const position = $<HTMLInputElement>('position');
const textColor = $<HTMLInputElement>('textColor');
const backgroundOpacity = $<HTMLInputElement>('backgroundOpacity');
const liftAboveControls = $<HTMLInputElement>('liftAboveControls');

function showLook(l: Look) {
  textSize.valueAsNumber = l.textSize;
  position.valueAsNumber = l.position;
  textColor.value = l.textColor;
  backgroundOpacity.valueAsNumber = l.backgroundOpacity;
  liftAboveControls.checked = l.liftAboveControls;
  for (const out of document.querySelectorAll<HTMLOutputElement>('#look output')) {
    out.value = `${$<HTMLInputElement>(out.htmlFor.value).value}%`;
  }
}

// The look is saved as it changes, so the video shows it live.
$('look').addEventListener('input', () => {
  const look: Look = {
    textSize: textSize.valueAsNumber,
    position: position.valueAsNumber,
    textColor: textColor.value,
    backgroundOpacity: backgroundOpacity.valueAsNumber,
    liftAboveControls: liftAboveControls.checked,
  };
  showLook(look);
  void saveSettings(look);
});

async function show() {
  const s = await loadSettings();
  lang1.value = s.languages[0] ?? 'en';
  lang2.value = s.languages[1] ?? '';
  for (const list of [lang1, lang2]) {
    const chosen = list.selectedOptions[0];
    if (chosen) list.scrollTop += chosen.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 2;
  }
  showLook(s);
  apiKey.value = s.apiKey;
  account.textContent = s.token ? `Logged in${s.username ? ` as ${s.username}` : ''}.` : 'Not logged in.';
  logout.hidden = !s.token;
}

const languages = () => [...new Set([lang1.value, lang2.value].filter(Boolean))];

async function save() {
  await saveSettings({ languages: languages(), apiKey: apiKey.value.trim() });
}

// Languages are saved as they change, like the look: the card offers them right away.
for (const list of [lang1, lang2]) list.addEventListener('change', () => void saveSettings({ languages: languages() }));

async function checkAccess() {
  $('access').hidden = await chrome.permissions.contains({ origins: ORIGINS });
}

$('grant').addEventListener('click', () => {
  // Must be called straight from the click (a user gesture), before any await.
  chrome.permissions.request({ origins: ORIGINS }).then(checkAccess, checkAccess);
});

$('settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  await save();
  saved.textContent = apiKey.value.trim() ? 'Saved.' : 'Saved. Add an API key to search for subtitles.';
});

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $<HTMLInputElement>('username');
  const password = $<HTMLInputElement>('password');
  if (!apiKey.value.trim()) {
    account.textContent = 'Add your API key first.';
    return;
  }
  await save(); // the login needs the API key
  account.textContent = 'Logging in…';
  let res: LoginResponse;
  try {
    res = await chrome.runtime.sendMessage({ type: 'login', username: username.value.trim(), password: password.value } satisfies BgRequest);
  } catch (err) {
    res = { ok: false, error: String(err) };
  }
  password.value = '';
  if (!res?.ok) {
    account.textContent = `Login failed: ${res?.error ?? 'no answer'}`;
    return;
  }
  await show();
  if (res.allowedDownloads !== undefined) account.textContent += ` ${res.allowedDownloads} downloads a day.`;
});

logout.addEventListener('click', async () => {
  await chrome.storage.local.remove('os-login'); // the background's token + API host (background/opensubtitles.ts)
  await saveSettings({ username: '', token: '' });
  await show();
});

void show();
void checkAccess();
