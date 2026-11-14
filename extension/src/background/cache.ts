/** Shared browser deps, chrome.storage.local cache, timeout fetch and in-flight deduplication for subtitle sources. */
import type { DownloadResponse } from '../shared/bg-messages.ts';
import type { Settings } from '../shared/settings.ts';

export const TIMEOUT_MS = 20_000;
export const SEARCH_MAX_AGE_MS = 7 * 24 * 3600_000;

/** The browser parts subtitle sources use; tests pass mocks. */
export interface Deps {
  fetch: typeof fetch;
  /** chrome.storage.local in the extension. */
  store: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  loadSettings(): Promise<Settings>;
  saveSettings(change: Partial<Settings>): Promise<void>;
  now(): number;
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The value cached under `key`, unless older than `maxAgeMs`. */
export async function cacheGet<T>(deps: Deps, key: string, maxAgeMs = Infinity): Promise<T | undefined> {
  const entry = (await deps.store.get(key))[key] as { at: number; value: T } | undefined;
  return entry && deps.now() - entry.at <= maxAgeMs ? entry.value : undefined;
}

/** Best effort: a full or failing storage must not lose a good result. */
export async function cachePut(deps: Deps, key: string, value: unknown): Promise<void> {
  try {
    await deps.store.set({ [key]: { at: deps.now(), value } });
  } catch {
    // not cached; asked again, it is fetched again
  }
}

/** fetch with a timeout and a readable network error naming `label`. */
export async function fetchTimed(deps: Deps, url: string, label: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await deps.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`Could not reach ${label} (${errorText(e)}).`);
  }
}

/** Deduplicates concurrent calls for the same key. */
export function dedupeInFlight<K, V>(map: Map<K, Promise<V>>, key: K, run: () => Promise<V>): Promise<V> {
  let pending = map.get(key);
  if (!pending) {
    pending = run().finally(() => map.delete(key));
    map.set(key, pending);
  }
  return pending;
}

/** Fetches and caches a plain-text subtitle file forever under `cacheKey`. */
export async function fetchTextCached(
  deps: Deps,
  cacheKey: string,
  url: string,
  label: string,
  init: RequestInit = {},
): Promise<DownloadResponse> {
  try {
    const cached = await cacheGet<string>(deps, cacheKey);
    if (cached !== undefined) return { ok: true, text: cached };
    const res = await fetchTimed(deps, url, label, init);
    if (!res.ok) throw new Error(`${label} download failed (${res.status}).`);
    const text = await res.text();
    if (!text.trim()) throw new Error(`${label} sent an empty file.`);
    await cachePut(deps, cacheKey, text);
    return { ok: true, text };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}
