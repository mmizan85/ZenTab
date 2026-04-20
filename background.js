/**
 * ZenTab — background.js (Service Worker)
 * Handles tab management, messaging, session storage, and tab hibernation.
 */

// ─── Default Settings ────────────────────────────────────────────────────────

const DEFAULT_SETTINGS = {
  triggerZoneHeight: 4,       // px — invisible hover trigger zone height
  autoHideDelay: 600,         // ms — delay before tab bar hides after mouse leave
  theme: 'glassmorphism',     // 'glassmorphism' | 'solid'
  mode: 'topbar',             // 'topbar' | 'sidebar'
  blurAmount: 12,             // px — backdrop-filter blur amount
  accentColor: '#6ee7f7',     // CSS color string
  whitelist: [],              // array of hostnames to disable on
  enabled: true,              // global on/off switch
  showTabCount: true,
  animationSpeed: 'normal',   // 'slow' | 'normal' | 'fast'
};

// ─── Initialization ──────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS, sessions: [] });
    console.log('[ZenTab] Extension installed, defaults set.');
  }
});

// ─── Message Router ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handlers = {
    GET_TABS:          () => handleGetTabs(sendResponse),
    SWITCH_TAB:        () => handleSwitchTab(message.tabId, sendResponse),
    CLOSE_TAB:         () => handleCloseTab(message.tabId, sendResponse),
    NEW_TAB:           () => handleNewTab(sendResponse),
    HIBERNATE_TAB:     () => handleHibernateTab(message.tabId, sendResponse),
    SAVE_SESSION:      () => handleSaveSession(message.name, sendResponse),
    GET_SESSIONS:      () => handleGetSessions(sendResponse),
    RESTORE_SESSION:   () => handleRestoreSession(message.sessionId, sendResponse),
    DELETE_SESSION:    () => handleDeleteSession(message.sessionId, sendResponse),
    GET_SETTINGS:      () => handleGetSettings(sendResponse),
    SAVE_SETTINGS:     () => handleSaveSettings(message.settings, sendResponse),
    RESET_SETTINGS:    () => handleResetSettings(sendResponse),
    PIN_TAB:           () => handlePinTab(message.tabId, sendResponse),
    MUTE_TAB:          () => handleMuteTab(message.tabId, message.muted, sendResponse),
    DUPLICATE_TAB:     () => handleDuplicateTab(message.tabId, sendResponse),
    MOVE_TAB:          () => handleMoveTab(message.tabId, message.index, sendResponse),
    GET_TAB_FAVICON:   () => handleGetFavicon(message.url, sendResponse),
  };

  const handler = handlers[message.action];
  if (handler) {
    handler();
    return true; // Keep message channel open for async response
  }
  sendResponse({ error: 'Unknown action: ' + message.action });
});

// ─── Command Listener (keyboard shortcuts) ────────────────────────────────────

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'toggle-tab-bar') {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id) {
      chrome.tabs.sendMessage(activeTab.id, { action: 'TOGGLE_TAB_BAR' }).catch(() => {});
    }
  }
});

// ─── Tab Event Broadcasts ────────────────────────────────────────────────────

/**
 * Broadcasts tab-change events to the active tab's content script
 * so the floating bar can update without polling.
 */
async function broadcastTabUpdate(eventType, data = {}) {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id) {
      chrome.tabs.sendMessage(activeTab.id, { action: 'TAB_UPDATE', eventType, ...data }).catch(() => {});
    }
  } catch (e) {
    // Silently ignore — content script may not be ready
  }
}

chrome.tabs.onCreated.addListener((tab) => broadcastTabUpdate('TAB_CREATED', { tab }));
chrome.tabs.onRemoved.addListener((tabId, info) => broadcastTabUpdate('TAB_REMOVED', { tabId }));
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' || changeInfo.title || changeInfo.favIconUrl) {
    broadcastTabUpdate('TAB_UPDATED', { tabId, tab });
  }
});
chrome.tabs.onActivated.addListener((info) => broadcastTabUpdate('TAB_ACTIVATED', { tabId: info.tabId }));
chrome.tabs.onMoved.addListener((tabId, info) => broadcastTabUpdate('TAB_MOVED', { tabId }));
chrome.tabs.onAttached.addListener((tabId) => broadcastTabUpdate('TAB_MOVED', { tabId }));

// ─── Handler Implementations ──────────────────────────────────────────────────

async function handleGetTabs(sendResponse) {
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    // Annotate with hibernate status from storage
    const { hibernated = {} } = await chrome.storage.local.get('hibernated');
    const enriched = tabs.map(t => ({
      ...t,
      isHibernated: !!hibernated[t.id],
      faviconUrl: t.favIconUrl || getFallbackFavicon(t.url),
    }));
    sendResponse({ tabs: enriched });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleSwitchTab(tabId, sendResponse) {
  try {
    await chrome.tabs.update(tabId, { active: true });
    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleCloseTab(tabId, sendResponse) {
  try {
    await chrome.tabs.remove(tabId);
    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleNewTab(sendResponse) {
  try {
    const tab = await chrome.tabs.create({});
    sendResponse({ success: true, tab });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

/**
 * Tab Hibernation: discard the tab from memory using chrome.tabs.discard().
 * The tab remains in the bar but its content is unloaded.
 */
async function handleHibernateTab(tabId, sendResponse) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active) {
      sendResponse({ error: 'Cannot hibernate the active tab.' });
      return;
    }
    await chrome.tabs.discard(tabId);

    // Record hibernate state
    const { hibernated = {} } = await chrome.storage.local.get('hibernated');
    hibernated[tabId] = { url: tab.url, title: tab.title, timestamp: Date.now() };
    await chrome.storage.local.set({ hibernated });

    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleSaveSession(name, sendResponse) {
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const sessionTabs = tabs.map(t => ({ url: t.url, title: t.title, pinned: t.pinned }));

    const { sessions = [] } = await chrome.storage.local.get('sessions');
    const session = {
      id: `session_${Date.now()}`,
      name: name || `Session ${sessions.length + 1}`,
      tabs: sessionTabs,
      createdAt: new Date().toISOString(),
    };
    sessions.unshift(session);
    // Keep max 20 sessions
    if (sessions.length > 20) sessions.pop();
    await chrome.storage.local.set({ sessions });
    sendResponse({ success: true, session });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleGetSessions(sendResponse) {
  try {
    const { sessions = [] } = await chrome.storage.local.get('sessions');
    sendResponse({ sessions });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleRestoreSession(sessionId, sendResponse) {
  try {
    const { sessions = [] } = await chrome.storage.local.get('sessions');
    const session = sessions.find(s => s.id === sessionId);
    if (!session) {
      sendResponse({ error: 'Session not found.' });
      return;
    }
    // Open tabs in a new window
    const newWindow = await chrome.windows.create({});
    const promises = session.tabs.map((t, i) =>
      chrome.tabs.create({ windowId: newWindow.id, url: t.url, pinned: t.pinned, index: i })
    );
    // Remove the blank tab that Chrome opens by default
    const blankTabs = await chrome.tabs.query({ windowId: newWindow.id, url: 'chrome://newtab/' });
    if (blankTabs.length) await chrome.tabs.remove(blankTabs.map(t => t.id));

    await Promise.all(promises);
    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleDeleteSession(sessionId, sendResponse) {
  try {
    const { sessions = [] } = await chrome.storage.local.get('sessions');
    const updated = sessions.filter(s => s.id !== sessionId);
    await chrome.storage.local.set({ sessions: updated });
    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleGetSettings(sendResponse) {
  try {
    const { settings } = await chrome.storage.local.get('settings');
    sendResponse({ settings: { ...DEFAULT_SETTINGS, ...settings } });
  } catch (e) {
    sendResponse({ settings: DEFAULT_SETTINGS });
  }
}

async function handleSaveSettings(newSettings, sendResponse) {
  try {
    const { settings } = await chrome.storage.local.get('settings');
    const merged = { ...DEFAULT_SETTINGS, ...settings, ...newSettings };
    await chrome.storage.local.set({ settings: merged });
    sendResponse({ success: true, settings: merged });
    // Notify all content scripts of settings change
    const tabs = await chrome.tabs.query({});
    tabs.forEach(tab => {
      chrome.tabs.sendMessage(tab.id, { action: 'SETTINGS_UPDATED', settings: merged }).catch(() => {});
    });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleResetSettings(sendResponse) {
  try {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
    sendResponse({ success: true, settings: DEFAULT_SETTINGS });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handlePinTab(tabId, sendResponse) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { pinned: !tab.pinned });
    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleMuteTab(tabId, muted, sendResponse) {
  try {
    await chrome.tabs.update(tabId, { muted });
    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleDuplicateTab(tabId, sendResponse) {
  try {
    const tab = await chrome.tabs.duplicate(tabId);
    sendResponse({ success: true, tab });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleMoveTab(tabId, index, sendResponse) {
  try {
    await chrome.tabs.move(tabId, { index });
    sendResponse({ success: true });
  } catch (e) {
    sendResponse({ error: e.message });
  }
}

async function handleGetFavicon(url, sendResponse) {
  try {
    const faviconUrl = `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`;
    sendResponse({ faviconUrl });
  } catch (e) {
    sendResponse({ faviconUrl: null });
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getFallbackFavicon(url) {
  try {
    const hostname = new URL(url).hostname;
    return `https://www.google.com/s2/favicons?domain=${hostname}&sz=32`;
  } catch {
    return null;
  }
}
