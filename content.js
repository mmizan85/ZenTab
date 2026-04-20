/**
 * ZenTab — content.js  (v2 — optimized)
 * ─────────────────────────────────────
 * Fixes in this version:
 *  1. Master toggle: checks `enabled` on boot; tears down fully when disabled.
 *  2. Performance:
 *     - rAF-gated mouseenter (no per-pixel cost)
 *     - Debounced search input (120 ms)
 *     - DocumentFragment for single-pass DOM writes
 *     - Lazy refreshes only on real tab-change messages (no polling)
 *  3. Event delegation: ONE click + ONE contextmenu listener on #zt-tab-list
 *     instead of per-tab listeners.
 *  4. AbortController tears down ALL document-level listeners in one call.
 *
 * Depends on tab-logic.js (zt_* globals) being loaded first.
 */

(async () => {
  'use strict';

  // ─── Guard: one instance only ────────────────────────────────────────────
  if (window.__ztLoaded) return;
  window.__ztLoaded = true;

  // ─── Module-level state ──────────────────────────────────────────────────
  let settings         = {};
  let tabs             = [];
  let activeTabId      = null;
  let searchQuery      = '';
  let barVisible       = false;
  let hideTimer        = null;
  let sessionPanelOpen = false;
  let dragReorder      = null;

  // AbortController removes ALL document-level listeners at once on teardown
  let globalAC = new AbortController();

  // DOM refs
  let root, trigger, bar, tabList, searchInput, tabCountEl, sessionPanel;

  // ─── Bootstrap ───────────────────────────────────────────────────────────
  async function init() {
    settings = await zt_getSettings();

    if (settings.enabled === false) return; // master toggle off
    if (zt_isWhitelisted(settings.whitelist, window.location.href)) return;

    buildDOM();
    applySettings(settings);
    await refreshTabs();
    bindEvents();
    listenForMessages();
  }

  // ─── Teardown ─────────────────────────────────────────────────────────────
  // Called when the master toggle is flipped OFF from the popup.
  function teardown() {
    clearTimeout(hideTimer);
    globalAC.abort();           // removes every { signal } listener
    root?.remove();
    root = trigger = bar = tabList = searchInput = tabCountEl = sessionPanel = null;
    barVisible = sessionPanelOpen = false;
    tabs = []; searchQuery = '';
    window.__ztLoaded = false;  // allow future re-init
  }

  // ─── DOM Construction ────────────────────────────────────────────────────
  function buildDOM() {
    root    = el('div', { id: 'zt-root' });
    trigger = el('div', { id: 'zt-trigger' });
    bar     = el('div', { id: 'zt-bar' });

    const barInner   = el('div', { id: 'zt-bar-inner' });
    const searchRow  = el('div', { id: 'zt-search-row' });
    const searchWrap = el('div', { id: 'zt-search-wrap' });

    searchInput = el('input', {
      id: 'zt-search-input',
      type: 'text',
      placeholder: 'Search tabs…',
      autocomplete: 'off',
      spellcheck: false,
    });

    const searchIcon = svgIcon('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>');
    searchIcon.id = 'zt-search-icon';
    searchWrap.append(searchIcon, searchInput);

    const btnNewTab = actionBtn(
      svgIcon('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
      'New Tab', 'zt-accent-btn'
    );
    btnNewTab.title = 'Open new tab';
    btnNewTab.addEventListener('click', async () => { await zt_newTab(); showToast('New tab opened'); });

    const btnSession = actionBtn(
      svgIcon('<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>'),
      'Sessions'
    );
    btnSession.id    = 'zt-sessions-btn';
    btnSession.title = 'Manage sessions';
    btnSession.addEventListener('click', toggleSessionPanel);

    searchRow.append(searchWrap, btnNewTab, btnSession);

    // Tab list — no per-item listeners; see delegated handlers
    tabList = el('div', { id: 'zt-tab-list' });

    const statusBar = el('div', { id: 'zt-status-bar' });
    tabCountEl      = el('span', { id: 'zt-tab-count-badge' });
    statusBar.append(tabCountEl, el('span', {}, html('<span class="zt-kbd">Alt+T</span> toggle')));

    barInner.append(searchRow, tabList, statusBar);
    bar.appendChild(barInner);

    sessionPanel = buildSessionPanel();
    bar.appendChild(sessionPanel);

    root.append(trigger, bar, el('div', { id: 'zt-toast-container' }));
    document.documentElement.appendChild(root);
  }

  function buildSessionPanel() {
    const panel = el('div', { id: 'zt-session-panel' });
    panel.style.display = 'none';

    const titleRow = el('div', { className: 'zt-panel-title' });
    titleRow.append(textNode('Sessions'), btnClose(() => toggleSessionPanel(false)));

    const saveRow   = el('div', { id: 'zt-session-save-row' });
    const nameInput = el('input', { id: 'zt-session-name-input', type: 'text', placeholder: 'Session name…' });
    const saveBtn   = actionBtn(null, 'Save Current', 'zt-accent-btn');
    saveBtn.style.flexShrink = '0';
    saveBtn.addEventListener('click', async () => {
      const name = nameInput.value.trim() || `Session ${zt_formatDate(new Date().toISOString())}`;
      const res  = await zt_saveSession(name);
      if (res?.success) { nameInput.value = ''; showToast(`"${name}" saved`); renderSessionList(); }
      else showToast(res?.error || 'Could not save', 'error');
    });

    saveRow.append(nameInput, saveBtn);
    panel.append(titleRow, saveRow, el('div', { id: 'zt-session-list' }));
    return panel;
  }

  async function renderSessionList() {
    const list = document.getElementById('zt-session-list');
    if (!list) return;
    list.innerHTML = '';

    const sessions = await zt_getSessions();
    if (!sessions.length) {
      list.appendChild(el('div', { className: 'zt-empty-state' }, html('No sessions saved yet.')));
      return;
    }

    sessions.forEach(s => {
      const item   = el('div', { className: 'zt-session-item' });
      const info   = el('div', { className: 'zt-session-info' });
      info.append(
        el('div', { className: 'zt-session-name' }, textNode(s.name)),
        el('div', { className: 'zt-session-meta' }, textNode(`${s.tabs.length} tabs · ${zt_formatDate(s.createdAt)}`))
      );
      const actions = el('div', { className: 'zt-session-actions' });

      const restoreBtn = el('button', { className: 'zt-session-btn' }, textNode('Restore'));
      restoreBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await zt_restoreSession(s.id);
        showToast(`Restoring "${s.name}"…`);
      });

      const delBtn = el('button', { className: 'zt-session-btn zt-danger' }, textNode('Delete'));
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await zt_deleteSession(s.id);
        showToast(`Deleted "${s.name}"`);
        renderSessionList();
      });

      actions.append(restoreBtn, delBtn);
      item.append(info, actions);
      list.appendChild(item);
    });
  }

  // ─── Tab Rendering ───────────────────────────────────────────────────────

  async function refreshTabs() {
    tabs        = await zt_getTabs();
    activeTabId = (tabs.find(t => t.active) ?? {}).id ?? null;
    renderTabs();
  }

  /**
   * Render tab pills via a DocumentFragment (single reflow/paint).
   * NO per-item listeners — all handled by the delegated handlers below.
   */
  function renderTabs() {
    if (!tabList) return;

    const filtered = zt_filterTabs(tabs, searchQuery);
    const frag     = document.createDocumentFragment();

    if (!filtered.length) {
      frag.appendChild(
        el('div', { className: 'zt-empty-state' },
          textNode(searchQuery ? 'No tabs match your search.' : 'No open tabs.'))
      );
    } else {
      filtered.forEach((tab, idx) => frag.appendChild(buildTabItem(tab, idx)));
    }

    tabList.innerHTML = '';     // single reflow
    tabList.appendChild(frag); // single paint

    updateTabCount(tabs.length);

    dragReorder = new ZenTabDragReorder({
      container: tabList,
      onReorder: async (tabId, newIdx) => { await zt_moveTab(tabId, newIdx); await refreshTabs(); },
    });
  }

  /** Builds a tab pill. No listeners attached — delegation handles clicks. */
  function buildTabItem(tab, idx) {
    const item = el('div', {
      className: [
        'zt-tab-item',
        tab.id === activeTabId ? 'zt-active'     : '',
        tab.pinned             ? 'zt-pinned'     : '',
        tab.audible            ? 'zt-audible'    : '',
        tab.isHibernated       ? 'zt-hibernated' : '',
      ].filter(Boolean).join(' '),
      draggable: 'true',
    });
    item.dataset.tabId = tab.id;
    item.style.animationDelay = `${Math.min(idx * 16, 180)}ms`;

    const favicon = el('div', { className: 'zt-favicon-placeholder' });
    const src = tab.favIconUrl || tab.faviconUrl;
    if (src) {
      const img = el('img', { className: 'zt-favicon', src, alt: '' });
      img.addEventListener('error', () => { img.remove(); favicon.textContent = (tab.title || 'T')[0].toUpperCase(); });
      favicon.appendChild(img);
    } else {
      favicon.textContent = (tab.title || tab.url || 'T')[0].toUpperCase();
    }

    const title = el('span', { className: 'zt-tab-title' },
      textNode(zt_truncate(tab.title || tab.url || 'New Tab', 30)));
    title.title = tab.title || tab.url || '';

    // Close button — data-action="close" is the delegation hook
    const closeBtn = el('button', { className: 'zt-tab-close' });
    closeBtn.dataset.action = 'close';
    closeBtn.title = 'Close tab';
    closeBtn.appendChild(svgIcon('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'));

    item.append(favicon, title, closeBtn);
    return item;
  }

  function updateTabCount(n) {
    if (tabCountEl) tabCountEl.innerHTML = `<strong>${n}</strong> tab${n !== 1 ? 's' : ''} open`;
  }

  // ─── Visibility ───────────────────────────────────────────────────────────
  function showBar()      { clearTimeout(hideTimer); if (barVisible) return; barVisible = true;  bar.classList.add('zt-visible'); }
  function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(hideBar, settings.autoHideDelay ?? 600); }
  function hideBar()      { if (!barVisible) return; barVisible = false; bar.classList.remove('zt-visible'); closeContextMenu(); if (sessionPanelOpen) toggleSessionPanel(false); }
  function toggleBar()    { barVisible ? hideBar() : showBar(); }

  // ─── Apply Settings ───────────────────────────────────────────────────────
  function applySettings(s) {
    settings = s;
    if (!root) return;

    trigger.style.height = `${s.triggerZoneHeight ?? 4}px`;
    root.classList.toggle('zt-sidebar',       s.mode === 'sidebar');
    root.classList.toggle('zt-solid',         s.theme === 'solid');
    root.classList.toggle('zt-glassmorphism', s.theme !== 'solid');

    const R = document.documentElement;
    R.style.setProperty('--zt-glass-blur',  `${s.blurAmount ?? 12}px`);
    if (s.accentColor) {
      R.style.setProperty('--zt-accent',      s.accentColor);
      R.style.setProperty('--zt-accent-glow', hexToRgba(s.accentColor, 0.45));
      R.style.setProperty('--zt-accent-dim',  hexToRgba(s.accentColor, 0.15));
    }

    root.classList.remove('zt-speed-slow', 'zt-speed-normal', 'zt-speed-fast');
    root.classList.add(`zt-speed-${s.animationSpeed ?? 'normal'}`);
  }

  // ─── Event Binding ────────────────────────────────────────────────────────
  function bindEvents() {
    const O = { signal: globalAC.signal }; // auto-removed by teardown()

    // ── 1. rAF-gated hover trigger (fires once per animation frame max) ───
    let rafPending = false;
    trigger.addEventListener('mouseenter', () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => { rafPending = false; showBar(); });
    }, O);
    trigger.addEventListener('mouseleave', scheduleHide, O);
    bar.addEventListener('mouseenter', () => clearTimeout(hideTimer), O);
    bar.addEventListener('mouseleave', scheduleHide, O);

    // ── 2. Debounced search ───────────────────────────────────────────────
    searchInput.addEventListener('input', zt_debounce(e => {
      searchQuery = e.target.value;
      renderTabs();
    }, 120), O);

    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Escape') { searchQuery = ''; searchInput.value = ''; renderTabs(); hideBar(); }
    }, O);

    // ── 3. Alt+T keyboard shortcut ────────────────────────────────────────
    document.addEventListener('keydown', e => {
      if (e.altKey && e.key.toLowerCase() === 't') { e.preventDefault(); toggleBar(); }
    }, O);

    // ── 4. Delegated tab list events (single listener each) ───────────────
    tabList.addEventListener('click',       handleTabListClick,       O);
    tabList.addEventListener('contextmenu', handleTabListContextMenu, O);

    // ── 5. Outside-click dismissals ───────────────────────────────────────
    document.addEventListener('click', e => {
      if (!e.target.closest('#zt-context-menu')) closeContextMenu();
      if (sessionPanelOpen && !e.target.closest('#zt-session-panel') && !e.target.closest('#zt-sessions-btn'))
        toggleSessionPanel(false);
    }, O);
  }

  // ── Delegated click handler ───────────────────────────────────────────────
  async function handleTabListClick(e) {
    const tabItem = e.target.closest('[data-tab-id]');
    if (!tabItem) return;

    const tabId = parseInt(tabItem.dataset.tabId, 10);

    if (e.target.closest('[data-action="close"]')) {
      tabItem.style.transition = 'transform 140ms ease, opacity 140ms ease';
      tabItem.style.transform  = 'scale(0.9)';
      tabItem.style.opacity    = '0';
      setTimeout(async () => { await zt_closeTab(tabId); await refreshTabs(); }, 140);
      return;
    }

    await zt_switchTab(tabId);
  }

  // ── Delegated right-click handler ─────────────────────────────────────────
  function handleTabListContextMenu(e) {
    const tabItem = e.target.closest('[data-tab-id]');
    if (!tabItem) return;
    e.preventDefault();
    const tab = tabs.find(t => t.id === parseInt(tabItem.dataset.tabId, 10));
    if (tab) showContextMenu(e.clientX, e.clientY, tab);
  }

  // ─── Context Menu ────────────────────────────────────────────────────────
  function showContextMenu(x, y, tab) {
    closeContextMenu();
    const menu  = el('div', { id: 'zt-context-menu' });
    const items = [
      { icon: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>', label: tab.pinned ? 'Unpin Tab' : 'Pin Tab', action: async () => { await zt_pinTab(tab.id); await refreshTabs(); } },
      { icon: tab.mutedInfo?.muted ? '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>' : '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>', label: tab.mutedInfo?.muted ? 'Unmute Tab' : 'Mute Tab', action: async () => { await zt_muteTab(tab.id, !tab.mutedInfo?.muted); await refreshTabs(); } },
      { icon: '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', label: 'Duplicate Tab', action: async () => { await zt_duplicateTab(tab.id); await refreshTabs(); showToast('Tab duplicated'); } },
      { icon: '<path d="M18 20V10"/><path d="M12 20V4"/><path d="M6 20v-6"/>', label: 'Hibernate (Free RAM)', disabled: !!tab.active, action: async () => { const r = await zt_hibernateTab(tab.id); r?.success ? (showToast('Tab hibernated'), await refreshTabs()) : showToast(r?.error || 'Cannot hibernate', 'error'); } },
      'sep',
      { icon: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>', label: 'Close Tab', danger: true, action: async () => { await zt_closeTab(tab.id); await refreshTabs(); } },
    ];

    items.forEach(item => {
      if (item === 'sep') { menu.appendChild(el('div', { className: 'zt-menu-sep' })); return; }
      const row = el('div', { className: ['zt-menu-item', item.danger ? 'zt-danger' : ''].filter(Boolean).join(' ') });
      if (item.disabled) { row.style.opacity = '0.4'; row.style.pointerEvents = 'none'; }
      row.append(svgIcon(item.icon), textNode(item.label));
      row.addEventListener('click', () => { closeContextMenu(); item.action?.(); });
      menu.appendChild(row);
    });

    root.appendChild(menu);
    const { offsetWidth: mw, offsetHeight: mh } = menu;
    menu.style.left = `${Math.min(x, window.innerWidth  - mw - 8)}px`;
    menu.style.top  = `${Math.min(y, window.innerHeight - mh - 8)}px`;
  }

  function closeContextMenu() { document.getElementById('zt-context-menu')?.remove(); }

  // ─── Session Panel ───────────────────────────────────────────────────────
  function toggleSessionPanel(force) {
    sessionPanelOpen = typeof force === 'boolean' ? force : !sessionPanelOpen;
    sessionPanel.style.display = sessionPanelOpen ? 'block' : 'none';
    if (sessionPanelOpen) renderSessionList();
  }

  // ─── Toast ───────────────────────────────────────────────────────────────
  function showToast(msg, type = 'success') {
    const c = document.getElementById('zt-toast-container');
    if (!c) return;
    const t = el('div', { className: 'zt-toast' });
    t.append(el('span', { className: `zt-toast-dot${type === 'error' ? ' zt-error' : type === 'warn' ? ' zt-warn' : ''}` }), textNode(msg));
    c.appendChild(t);
    setTimeout(() => { t.classList.add('zt-toast-exit'); setTimeout(() => t.remove(), 200); }, 2800);
  }

  // ─── Message Listener ─────────────────────────────────────────────────────
  function listenForMessages() {
    chrome.runtime.onMessage.addListener(async (message) => {
      if (!message?.action) return;
      switch (message.action) {

        // Event-driven tab refreshes (no polling)
        case 'TAB_CREATED':
        case 'TAB_REMOVED':
        case 'TAB_MOVED':
        case 'TAB_ACTIVATED':
        case 'TAB_UPDATE':
          await refreshTabs();
          break;

        case 'SETTINGS_UPDATED': {
          const s = message.settings;
          if (!s) break;
          // ── Master toggle ────────────────────────────────────────────────
          if (s.enabled === false && root) { teardown(); break; }
          if (s.enabled === true  && !root) {
            window.__ztLoaded = false;
            globalAC = new AbortController();
            await init();
            break;
          }
          applySettings(s);
          break;
        }

        case 'TOGGLE_TAB_BAR':
          toggleBar();
          break;
      }
    });
  }

  // ─── DOM Helpers ─────────────────────────────────────────────────────────
  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k in e) e[k] = v; else e.setAttribute(k, v); }
    children.forEach(c => c && e.appendChild(c));
    return e;
  }
  const textNode = s => document.createTextNode(s);
  function html(s) { const d = document.createElement('span'); d.innerHTML = s; return d; }
  function svgIcon(p) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox','0 0 24 24'); s.setAttribute('fill','none');
    s.setAttribute('stroke','currentColor'); s.setAttribute('stroke-width','2');
    s.setAttribute('stroke-linecap','round'); s.setAttribute('stroke-linejoin','round');
    s.innerHTML = p; return s;
  }
  function actionBtn(icon, label, cls = '') {
    const b = el('button', { className: `zt-action-btn ${cls}`.trim() });
    if (icon)  b.appendChild(icon);
    if (label) b.appendChild(textNode(label));
    return b;
  }
  function btnClose(fn) { const b = el('button', {}, textNode('✕')); b.addEventListener('click', fn); return b; }
  function hexToRgba(hex, a) {
    try { const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16); return `rgba(${r},${g},${b},${a})`; }
    catch { return `rgba(110,231,247,${a})`; }
  }

  // ─── Go ───────────────────────────────────────────────────────────────────
  await init();
})();
