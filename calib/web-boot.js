// Page bootstrap for the static calibration page: the few things that are
// web-only (language toggle, toast). Everything else is the unmodified
// calib.js + api-shim.js.
'use strict';
(function () {
  const WEB_TEXT = {
    zh: {
      langBtn: 'EN',
      langTitle: 'Switch to English',
    },
    en: {
      langBtn: '中',
      langTitle: '切换到中文',
    },
  };
  const wt = (k) => (WEB_TEXT[window.i18n.getLang()] || WEB_TEXT.zh)[k];

  // ---- toast (kept for parity with the viewer page; the shim rarely needs it) ----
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

  // ---- language toggle (the Electron calib window follows the main window;
  // the web page owns its own switch, persisted by i18n.js in localStorage) ----
  const langBtn = document.getElementById('btn-lang');
  langBtn.addEventListener('click', () => {
    window.i18n.setLang(window.i18n.getLang() === 'zh' ? 'en' : 'zh');
  });

  function syncWebTexts() {
    langBtn.textContent = wt('langBtn');
    langBtn.title = wt('langTitle');
  }
  document.addEventListener('lang-changed', syncWebTexts);
  syncWebTexts();
})();