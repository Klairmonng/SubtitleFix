// hook.js: the page-world hook (hook.ts), run once per document, whether the manifest or a toolbar click
// (background.ts) put it there: a second copy would wrap fetch twice and report everything twice.
const RUNNING = Symbol.for('subfix.hook');

if (!(RUNNING in window)) {
  Object.defineProperty(window, RUNNING, { value: true });
  // Bundled into this file; runs right after it (a microtask), before any page script.
  void import('./hook.ts');
}

export {};
