import { DEFAULT_LOOK, type Look } from './look.ts';

/** User settings, kept in chrome.storage.local. */
export interface Settings extends Look {
  /** 1–2 OpenSubtitles language codes, most wanted first, e.g. ['en'] or ['en', 'nl']. */
  languages: string[];
  /** OpenSubtitles API consumer key (opensubtitles.com → API consumers). */
  apiKey: string;
  /** Optional OpenSubtitles account: 20 downloads/day instead of 5. */
  username: string;
  token: string;
}

export const DEFAULT_SETTINGS: Settings = { languages: ['en'], apiKey: '', username: '', token: '', ...DEFAULT_LOOK };

export async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(stored.settings as Partial<Settings> | undefined) };
}

export async function saveSettings(change: Partial<Settings>): Promise<void> {
  await chrome.storage.local.set({ settings: { ...(await loadSettings()), ...change } });
}
