// Live Styler background: toolbar button, right-click menu, and fetching
// stylesheets the page itself is not allowed to read (other domains).
const api = globalThis.browser ?? globalThis.chrome;

async function makeMenu() {
  try { await api.contextMenus.removeAll(); } catch (e) {}
  api.contextMenus.create({
    id: 'live-styler-edit',
    title: 'Edit style of this element',
    contexts: ['all']
  });
  api.contextMenus.create({
    id: 'live-styler-colors',
    title: 'Show colors of this element',
    contexts: ['all']
  });
}
api.runtime.onInstalled.addListener(makeMenu);
api.runtime.onStartup?.addListener(makeMenu);

async function send(tab, msg) {
  if (!tab || tab.id === undefined) return;
  try {
    await api.tabs.sendMessage(tab.id, msg);
  } catch (e) {
    // Tab was open before the extension was installed: inject, then retry.
    try {
      await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      await api.tabs.sendMessage(tab.id, msg);
    } catch (e2) {
      // Browser pages (about:, addons store, settings) can't be styled.
    }
  }
}

api.action.onClicked.addListener(tab => send(tab, { cmd: 'toggle' }));
api.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'live-styler-edit') send(tab, { cmd: 'inspectLast' });
  if (info.menuItemId === 'live-styler-colors') send(tab, { cmd: 'colorsLast' });
});

api.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.cmd === 'fetchCss' && typeof msg.url === 'string' && /^https?:/.test(msg.url)) {
    fetch(msg.url, { credentials: 'omit' })
      .then(r => r.text())
      .then(text => reply({ text }), err => reply({ error: String(err) }));
    return true; // reply comes later
  }
  return false;
});
