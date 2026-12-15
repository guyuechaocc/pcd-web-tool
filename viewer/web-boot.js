// Page bootstrap for the static web viewer: the few things that are web-only
// (open-file button, language toggle, waiting hint, toast). Everything else is
// the unmodified viewer.js + api-shim.js.
'use strict';
(function () {
  const WEB_TEXT = {
    zh: {
      open: '打开文件',
      openTitle: '选择 .pcd / .inno_pc 文件',
      waiting: '拖入 .pcd / .inno_pc 文件，或点击右上角「打开文件」',
      langBtn: 'EN',
      langTitle: 'Switch to English',
    },
    en: {
      open: 'Open File',
      openTitle: 'Choose a .pcd / .inno_pc file',
      waiting: 'Drop a .pcd / .inno_pc file here, or click "Open File" in the top right',
      langBtn: '中',
      langTitle: '切换到中文',
    },
  };
  const wt = (k) => (WEB_TEXT[window.i18n.getLang()] || WEB_TEXT.zh)[k];

  // ---- toast (used by api-shim for unsupported-drop messages) ----
  let toastEl = null;
  let toastTimer = null;
  window.__webToast = (msg) => {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'web-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  };

  // ---- open-file button: feed the picker's File through the SAME drop path
  // viewer.js uses, so loadPcd's loading/error UX is reused as-is ----
  const wrap = document.getElementById('canvas-wrap');
  const input = document.getElementById('file-input');
  document.getElementById('btn-open').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const f = input.files && input.files[0];
    input.value = '';   // allow re-selecting the same file
    if (f) dropFileOnWrap(f);
  });

  function dropFileOnWrap(file) {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      wrap.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    } catch (e) {
      // DataTransfer constructor unavailable: load directly (same endpoint)
      window.api.pcd.load(file);
    }
  }

  // a .pcd / .inno_pc dropped OUTSIDE the cloud area (e.g. on the HUD) still
  // loads: FileDrop only covers #canvas-wrap, and viewer.js's window-level
  // handler only routes replay files. Drops on the wrap itself never reach
  // this listener (FileDrop stops propagation).
  window.addEventListener('drop', (e) => {
    const files = e.dataTransfer && e.dataTransfer.files ? [...e.dataTransfer.files] : [];
    if (files.length !== 1) return;
    const f = files[0];
    if (!/\.(pcd|inno_pc)$/i.test(f.name || '')) return;
    if (wrap.contains(e.target)) return;
    e.preventDefault();
    dropFileOnWrap(f);
  });

  // ---- language toggle (the Electron viewer follows the main window; the
  // web page owns its own switch, persisted by i18n.js in localStorage) ----
  const langBtn = document.getElementById('btn-lang');
  const openBtn = document.getElementById('btn-open');
  langBtn.addEventListener('click', () => {
    window.i18n.setLang(window.i18n.getLang() === 'zh' ? 'en' : 'zh');
  });

  // ---- waiting hint: viewer.js resets #waiting to t('viewer.waiting') (the
  // Electron "start a test in the main window" text) on exitPcdMode / failed
  // load; swap it back to the web hint whenever that happens ----
  const waitingEl = document.getElementById('waiting');
  const isWebHint = (s) => s === WEB_TEXT.zh.waiting || s === WEB_TEXT.en.waiting;
  function setWebWaiting() { waitingEl.textContent = wt('waiting'); }
  new MutationObserver(() => {
    if (waitingEl.textContent === window.i18n.t('viewer.waiting')) setWebWaiting();
  }).observe(waitingEl, { childList: true, characterData: true, subtree: true });

  function syncWebTexts() {
    openBtn.textContent = wt('open');
    openBtn.title = wt('openTitle');
    langBtn.textContent = wt('langBtn');
    langBtn.title = wt('langTitle');
    if (isWebHint(waitingEl.textContent)) setWebWaiting();
  }
  document.addEventListener('lang-changed', syncWebTexts);
  syncWebTexts();
})();