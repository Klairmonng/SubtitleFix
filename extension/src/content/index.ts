// content.js: SubFix's content script (main.ts), run once per document, whether the manifest or a toolbar click
// (background.ts) put it there. The background's probe reads the same flag to inject only where it is missing.
declare global {
  /** Set in the content-script world of a document SubFix runs in: whether that copy still reaches the extension. */
  var subfixContent: (() => boolean) | undefined;
}

if (!globalThis.subfixContent?.()) {
  // A copy left behind by a reloaded extension can't hear the background any more: this one takes over.
  globalThis.subfixContent = () => chrome.runtime?.id !== undefined;
  // Bundled into this file; runs right after it, before any page script or message.
  void import('./main.ts');
}

export {};
