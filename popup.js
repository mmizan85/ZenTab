/**
 * ZenTab — popup.js  (v2)
 * Drives the settings dashboard.
 * Key addition: master toggle syncs via SETTINGS_UPDATED message so all open
 * tabs respond instantly without a page reload.
 */

'use strict';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sendMsg(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...payload }, res => {
      chrome.runtime.lastError ? reject(chrome.runtime.lastError) : resolve(res);
    });
  });
}

const $  = id => document.getElementById(id);
const $$ = sel => document.querySelectorAll(sel);

function showSaveStatus(msg = 'Saved') {
  const el = $('save-status');
  el.textContent = msg;           // text after the ✓ pseudo-element
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2200);
}

function escHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fmtDate(iso) {
  try { return new Intl.DateTimeFormat(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }).format(new Date(iso)); }
  catch { return iso; }
}

// ─── State ────────────────────────────────────────────────────────────────────

let currentSettings = {};

// ─── Tab Navigation ───────────────────────────────────────────────────────────

$$('.tnb').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.tnb').forEach(b => b.classList.remove('active'));
    $$('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    $(`panel-${btn.dataset.tab}`)?.classList.add('active');

    // Lazy-load sessions when that tab is opened
    if (btn.dataset.tab === 'sessions') loadSessions();
  });
});

// ─── Master Toggle ────────────────────────────────────────────────────────────

function syncMasterToggleUI(enabled) {
  const block   = $('master-block');
  const text    = $('master-status-text');
  const sub     = $('master-sub');
  const toggle  = $('toggle-enabled');

  toggle.checked = enabled;
  block.classList.toggle('is-on', enabled);
  text.textContent = enabled ? 'Enabled' : 'Disabled';
  sub.textContent  = enabled
    ? 'Floating tab bar is active on all pages'
    : 'ZenTab is fully paused — no CPU or RAM used';
}

// Clicking the whole block also toggles
$('master-block').addEventListener('click', e => {
  // Don't double-fire when clicking directly on the input
  if (e.target.tagName === 'INPUT') return;
  const toggle = $('toggle-enabled');
  toggle.checked = !toggle.checked;
  toggle.dispatchEvent(new Event('change'));
});

$('toggle-enabled').addEventListener('change', async () => {
  const enabled = $('toggle-enabled').checked;
  currentSettings.enabled = enabled;
  syncMasterToggleUI(enabled);
  const res = await sendMsg('SAVE_SETTINGS', { settings: { enabled } });
  if (res?.success) showSaveStatus(enabled ? '✓ Enabled' : '✓ Disabled');
});

// ─── Load & Populate Settings ─────────────────────────────────────────────────

async function loadSettings() {
  const res = await sendMsg('GET_SETTINGS');
  currentSettings = res.settings || {};
  populateUI(currentSettings);
}

function populateUI(s) {
  // Master toggle
  syncMasterToggleUI(s.enabled !== false);

  // Control sliders
  setSlider('trigger-height',  'trigger-height-val',  s.triggerZoneHeight ?? 4,   'px');
  setSlider('auto-hide-delay', 'auto-hide-delay-val', s.autoHideDelay     ?? 600, 'ms');

  // Mode
  const mode  = document.querySelector(`input[name="mode"][value="${s.mode ?? 'topbar'}"]`);
  if (mode)  mode.checked  = true;

  // Animation speed
  const speed = document.querySelector(`input[name="speed"][value="${s.animationSpeed ?? 'normal'}"]`);
  if (speed) speed.checked = true;

  // Show tab count
  $('show-tab-count').checked = s.showTabCount !== false;

  // Theme
  const theme = document.querySelector(`input[name="theme"][value="${s.theme ?? 'glassmorphism'}"]`);
  if (theme) theme.checked = true;
  toggleBlurSection(s.theme ?? 'glassmorphism');

  // Blur
  setSlider('blur-amount', 'blur-amount-val', s.blurAmount ?? 12, 'px');

  // Accent color
  const accent = s.accentColor ?? '#6ee7f7';
  $('custom-color').value = accent;
  $$('.csw').forEach(sw => sw.classList.toggle('sel', sw.dataset.color?.toLowerCase() === accent.toLowerCase()));

  // Whitelist
  renderWhitelist(s.whitelist ?? []);
}

function setSlider(id, valId, value, unit) {
  const s = $(id); const l = $(valId);
  if (!s || !l) return;
  s.value = value; l.textContent = `${value}${unit}`;
}

// ─── Slider Live Updates ──────────────────────────────────────────────────────

[['trigger-height','trigger-height-val','px'],
 ['auto-hide-delay','auto-hide-delay-val','ms'],
 ['blur-amount','blur-amount-val','px']].forEach(([sid, vid, unit]) => {
  $(sid)?.addEventListener('input', () => {
    $(vid).textContent = `${$(sid).value}${unit}`;
  });
});

// ─── Theme Change ─────────────────────────────────────────────────────────────

$$('input[name="theme"]').forEach(r => r.addEventListener('change', () => toggleBlurSection(r.value)));

function toggleBlurSection(theme) {
  const s = $('blur-section');
  if (s) s.style.display = theme === 'glassmorphism' ? '' : 'none';
}

// ─── Color Swatches ───────────────────────────────────────────────────────────

$$('.csw').forEach(sw => {
  sw.addEventListener('click', () => {
    $$('.csw').forEach(s => s.classList.remove('sel'));
    sw.classList.add('sel');
    $('custom-color').value = sw.dataset.color;
  });
});

$('custom-color').addEventListener('input', () => {
  $$('.csw').forEach(s => s.classList.remove('sel'));
});

// ─── Collect Settings from UI ─────────────────────────────────────────────────

function collectSettings() {
  return {
    enabled:          $('toggle-enabled').checked,
    triggerZoneHeight: parseInt($('trigger-height').value, 10),
    autoHideDelay:    parseInt($('auto-hide-delay').value, 10),
    mode:             document.querySelector('input[name="mode"]:checked')?.value ?? 'topbar',
    animationSpeed:   document.querySelector('input[name="speed"]:checked')?.value ?? 'normal',
    showTabCount:     $('show-tab-count').checked,
    theme:            document.querySelector('input[name="theme"]:checked')?.value ?? 'glassmorphism',
    blurAmount:       parseInt($('blur-amount').value, 10),
    accentColor:      $('custom-color').value,
    whitelist:        currentSettings.whitelist ?? [],
  };
}

// ─── Save ─────────────────────────────────────────────────────────────────────

$('btn-save').addEventListener('click', async () => {
  const settings = collectSettings();
  currentSettings = { ...currentSettings, ...settings };
  const res = await sendMsg('SAVE_SETTINGS', { settings });
  showSaveStatus(res?.success ? '✓ Saved' : '✗ Error');
});

// ─── Reset ────────────────────────────────────────────────────────────────────

$('btn-reset').addEventListener('click', async () => {
  if (!confirm('Reset all ZenTab settings to defaults?')) return;
  const res = await sendMsg('RESET_SETTINGS');
  if (res?.success) { currentSettings = res.settings; populateUI(res.settings); showSaveStatus('✓ Reset'); }
});

// ─── Whitelist ────────────────────────────────────────────────────────────────

function renderWhitelist(list) {
  const el = $('whitelist-list');
  el.innerHTML = '';
  if (!list.length) {
    el.innerHTML = '<div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>No sites added.</div>';
    return;
  }
  list.forEach(domain => {
    const item = document.createElement('div');
    item.className = 'wl-item';
    item.innerHTML = `<span class="wl-domain">${escHtml(domain)}</span><button class="wl-rm" title="Remove">✕</button>`;
    item.querySelector('.wl-rm').addEventListener('click', async () => {
      currentSettings.whitelist = (currentSettings.whitelist || []).filter(d => d !== domain);
      await sendMsg('SAVE_SETTINGS', { settings: { whitelist: currentSettings.whitelist } });
      renderWhitelist(currentSettings.whitelist);
      showSaveStatus('✓ Removed');
    });
    el.appendChild(item);
  });
}

function addDomain(raw) {
  if (!raw?.trim()) return;
  const domain = raw.trim().replace(/^https?:\/\//,'').replace(/\/.*/,'');
  if (!domain) return;
  if (!currentSettings.whitelist) currentSettings.whitelist = [];
  if (currentSettings.whitelist.includes(domain)) { showSaveStatus('Already listed'); return; }
  currentSettings.whitelist.push(domain);
  sendMsg('SAVE_SETTINGS', { settings: { whitelist: currentSettings.whitelist } });
  renderWhitelist(currentSettings.whitelist);
  showSaveStatus(`✓ Added ${domain}`);
}

$('btn-add-whitelist').addEventListener('click', () => {
  const inp = $('whitelist-input');
  addDomain(inp.value); inp.value = '';
});

$('whitelist-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { addDomain(e.target.value); e.target.value = ''; }
});

$('btn-add-current').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { addDomain(new URL(tab.url).hostname); } catch { showSaveStatus('✗ Invalid URL'); }
});

// ─── Sessions ─────────────────────────────────────────────────────────────────

async function loadSessions() {
  const res = await sendMsg('GET_SESSIONS');
  renderSessionList(res.sessions || []);
}

function renderSessionList(sessions) {
  const el = $('popup-session-list');
  el.innerHTML = '';

  if (!sessions.length) {
    el.innerHTML = '<div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/></svg>No sessions saved yet.</div>';
    return;
  }

  sessions.forEach(s => {
    const item = document.createElement('div');
    item.className = 'sess-item';
    item.innerHTML = `
      <div class="sess-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
          <polyline points="17 21 17 13 7 13 7 21"/>
        </svg>
      </div>
      <div class="sess-info">
        <div class="sess-name">${escHtml(s.name)}</div>
        <div class="sess-meta">${s.tabs.length} tab${s.tabs.length !== 1 ? 's' : ''} · ${fmtDate(s.createdAt)}</div>
      </div>
      <div class="sess-acts">
        <button class="btn btn-accent btn-xs" data-action="restore">Open</button>
        <button class="btn btn-danger btn-xs"  data-action="delete">Del</button>
      </div>`;

    item.querySelector('[data-action="restore"]').addEventListener('click', async () => {
      await sendMsg('RESTORE_SESSION', { sessionId: s.id });
      showSaveStatus('✓ Restoring…');
    });
    item.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      await sendMsg('DELETE_SESSION', { sessionId: s.id });
      await loadSessions();
      showSaveStatus('✓ Deleted');
    });
    el.appendChild(item);
  });
}

$('btn-save-session').addEventListener('click', async () => {
  const inp  = $('session-name-input');
  const name = inp.value.trim() || `Session ${new Date().toLocaleString()}`;
  const res  = await sendMsg('SAVE_SESSION', { name });
  if (res?.success) { inp.value = ''; showSaveStatus(`✓ "${name}" saved`); await loadSessions(); }
});

// ─── Init ─────────────────────────────────────────────────────────────────────

loadSettings();
