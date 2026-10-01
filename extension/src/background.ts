chrome.action.onClicked.addListener((tab) => {
  // Callback form works in both Chrome and Firefox; reading lastError silences "no receiver".
  if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, 'toggle-panel', () => chrome.runtime.lastError);
});
