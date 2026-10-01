/** Where our UI must live so it stays visible: inside the fullscreen element when there is one. */
function mountTarget(): Element {
  const fs = document.fullscreenElement;
  return fs && !(fs instanceof HTMLVideoElement) ? fs : document.documentElement;
}

/** Keep `host` attached to the current mount target. */
export function keepMounted(host: Element) {
  const target = mountTarget();
  if (host.parentElement !== target) target.appendChild(host);
}

export function createHost(): { host: HTMLElement; root: ShadowRoot } {
  const host = document.createElement('subfix-ui');
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647;';
  // Clicks and typing on our UI must not reach the player (play/pause, shortcuts, hide controls).
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'keydown', 'keyup', 'keypress']) {
    host.addEventListener(type, (e) => e.stopPropagation());
  }
  // Closed, and only the user's own clicks and keys count: page scripts must not press Yes and spend download quota.
  const root = host.attachShadow({ mode: 'closed' });
  for (const type of ['click', 'submit', 'keydown', 'keyup', 'keypress']) {
    root.addEventListener(type, (e) => e.isTrusted || e.stopImmediatePropagation(), true);
  }
  return { host, root };
}
