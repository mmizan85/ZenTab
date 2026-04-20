/**
 * ZenTab — tab-logic.js
 * Client-side tab utilities: messaging bridge, search/filter,
 * drag-to-reorder state, and session UI helpers.
 * Loaded before content.js so its symbols are available globally.
 */

// ─── Messaging Bridge ─────────────────────────────────────────────────────────

/** Send a message to the background service worker and return a Promise. */
function zt_sendMessage(action, payload = {}) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage({ action, ...payload }, (response) => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
        } else {
          resolve(response);
        }
      });
    } catch (e) {
      reject(e);
    }
  });
}

// ─── Tab Fetch & Enrichment ───────────────────────────────────────────────────

/** Fetch all tabs in the current window, enriched with meta. */
async function zt_getTabs() {
  const res = await zt_sendMessage('GET_TABS');
  return res.tabs || [];
}

/** Switch to a tab by ID. */
async function zt_switchTab(tabId) {
  return zt_sendMessage('SWITCH_TAB', { tabId });
}

/** Close a tab by ID. */
async function zt_closeTab(tabId) {
  return zt_sendMessage('CLOSE_TAB', { tabId });
}

/** Open a new blank tab. */
async function zt_newTab() {
  return zt_sendMessage('NEW_TAB');
}

/** Hibernate (discard) a tab to free memory. */
async function zt_hibernateTab(tabId) {
  return zt_sendMessage('HIBERNATE_TAB', { tabId });
}

/** Pin or unpin a tab. */
async function zt_pinTab(tabId) {
  return zt_sendMessage('PIN_TAB', { tabId });
}

/** Mute or unmute a tab. */
async function zt_muteTab(tabId, muted) {
  return zt_sendMessage('MUTE_TAB', { tabId, muted });
}

/** Duplicate a tab. */
async function zt_duplicateTab(tabId) {
  return zt_sendMessage('DUPLICATE_TAB', { tabId });
}

/** Move a tab to a new index. */
async function zt_moveTab(tabId, index) {
  return zt_sendMessage('MOVE_TAB', { tabId, index });
}

// ─── Search & Filter ──────────────────────────────────────────────────────────

/**
 * Filter an array of tab objects by a query string.
 * Matches against title, URL, and hostname.
 * @param {Array} tabs - Raw tab objects from chrome.tabs API
 * @param {string} query - User's search string
 * @returns {Array} Filtered and ranked tabs
 */
function zt_filterTabs(tabs, query) {
  if (!query || !query.trim()) return tabs;
  const q = query.trim().toLowerCase();

  return tabs
    .map(tab => {
      const title = (tab.title || '').toLowerCase();
      const url = (tab.url || '').toLowerCase();
      let hostname = '';
      try { hostname = new URL(tab.url).hostname.toLowerCase(); } catch {}

      // Score matches: title match scores higher
      let score = 0;
      if (title.startsWith(q)) score += 100;
      else if (title.includes(q)) score += 60;
      if (hostname.includes(q)) score += 40;
      if (url.includes(q)) score += 20;

      return { tab, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ tab }) => tab);
}

// ─── Session Management ───────────────────────────────────────────────────────

async function zt_getSessions() {
  const res = await zt_sendMessage('GET_SESSIONS');
  return res.sessions || [];
}

async function zt_saveSession(name) {
  return zt_sendMessage('SAVE_SESSION', { name });
}

async function zt_restoreSession(sessionId) {
  return zt_sendMessage('RESTORE_SESSION', { sessionId });
}

async function zt_deleteSession(sessionId) {
  return zt_sendMessage('DELETE_SESSION', { sessionId });
}

// ─── Settings ─────────────────────────────────────────────────────────────────

async function zt_getSettings() {
  const res = await zt_sendMessage('GET_SETTINGS');
  return res.settings || {};
}

async function zt_saveSettings(settings) {
  return zt_sendMessage('SAVE_SETTINGS', { settings });
}

// ─── Drag-to-Reorder State Machine ────────────────────────────────────────────

/**
 * Minimal drag state manager for reordering tabs within the floating bar.
 * Attach to a container of tab elements.
 */
class ZenTabDragReorder {
  constructor({ container, onReorder }) {
    this.container = container;
    this.onReorder = onReorder;
    this.dragSrcEl = null;
    this._bind();
  }

  _bind() {
    this.container.addEventListener('dragstart', this._onDragStart.bind(this));
    this.container.addEventListener('dragover',  this._onDragOver.bind(this));
    this.container.addEventListener('drop',      this._onDrop.bind(this));
    this.container.addEventListener('dragend',   this._onDragEnd.bind(this));
  }

  _onDragStart(e) {
    const item = e.target.closest('[data-tab-id]');
    if (!item) return;
    this.dragSrcEl = item;
    item.classList.add('zt-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.dataset.tabId);
  }

  _onDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const target = e.target.closest('[data-tab-id]');
    if (!target || target === this.dragSrcEl) return;

    // Visual placeholder
    this.container.querySelectorAll('[data-tab-id]').forEach(el => {
      el.classList.remove('zt-drop-before', 'zt-drop-after');
    });
    const rect = target.getBoundingClientRect();
    const midpoint = rect.left + rect.width / 2;
    target.classList.add(e.clientX < midpoint ? 'zt-drop-before' : 'zt-drop-after');
  }

  _onDrop(e) {
    e.preventDefault();
    const target = e.target.closest('[data-tab-id]');
    if (!target || target === this.dragSrcEl) return;

    const srcId = parseInt(this.dragSrcEl.dataset.tabId, 10);
    const rect = target.getBoundingClientRect();
    const midpoint = rect.left + rect.width / 2;
    const before = e.clientX < midpoint;

    const items = Array.from(this.container.querySelectorAll('[data-tab-id]'));
    let targetIdx = items.indexOf(target);
    if (!before) targetIdx++;
    const srcIdx  = items.indexOf(this.dragSrcEl);
    if (srcIdx < targetIdx) targetIdx--;

    if (this.onReorder) this.onReorder(srcId, targetIdx);
  }

  _onDragEnd() {
    this.container.querySelectorAll('[data-tab-id]').forEach(el => {
      el.classList.remove('zt-dragging', 'zt-drop-before', 'zt-drop-after');
    });
    this.dragSrcEl = null;
  }

  destroy() {
    // Remove listeners (simplified — replace with stored references for production)
    this.container.replaceWith(this.container.cloneNode(true));
  }
}

// ─── Utility Helpers ──────────────────────────────────────────────────────────

/** Truncate text to a maximum length with an ellipsis. */
function zt_truncate(str, max = 28) {
  if (!str) return '';
  return str.length <= max ? str : str.slice(0, max - 1) + '…';
}

/** Safely get the hostname from a URL string. */
function zt_hostname(url) {
  try { return new URL(url).hostname; } catch { return url || ''; }
}

/** Format a date string to a readable format. */
function zt_formatDate(iso) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/** Check if the current page is in the whitelist. */
function zt_isWhitelisted(whitelist = [], url = '') {
  try {
    const hostname = new URL(url).hostname;
    return whitelist.some(entry => hostname === entry || hostname.endsWith('.' + entry));
  } catch {
    return false;
  }
}

/** Debounce a function. */
function zt_debounce(fn, delay) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}
