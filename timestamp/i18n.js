// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage (shared
// key with the viewer / calib pages, so the preference follows the user).
(function () {
  const I18N = {
    zh: {
      'ts.title': 'UTC 时间戳转换',
      'ts.titleSub': 'Timestamp Converter',
      'ts.tagline': '时间戳 ⇄ 日期时间双向转换，支持秒 / 毫秒 / 微秒 / 纳秒，BigInt 保证纳秒级精度不丢失。',
      'ts.back': '← 返回首页',
      'ts.now': '当前时间',
      'ts.nowSub': 'Now',
      'ts.utc': 'UTC',
      'ts.local': '本地',
      'ts.tsSec': '时间戳 (s)',
      'ts.copy': '复制',
      'ts.copied': '已复制',
      'ts.copyFail': '复制失败',
      'ts.ts2date': '时间戳 → 时间',
      'ts.ts2dateSub': 'Timestamp → Date',
      'ts.tsPlaceholder': '输入时间戳，如 1797412200123',
      'ts.unit': '时间戳单位',
      'ts.auto': '自动识别',
      'ts.unitS': '秒 (s)',
      'ts.unitMs': '毫秒 (ms)',
      'ts.unitUs': '微秒 (µs)',
      'ts.unitNs': '纳秒 (ns)',
      'ts.detected': '自动识别：{unit}',
      'ts.relative': '相对时间',
      'ts.date2ts': '时间 → 时间戳',
      'ts.date2tsSub': 'Date → Timestamp',
      'ts.datePlaceholder': '如 2026-12-16 08:30:00.123456789',
      'ts.modeLabel': '无时区后缀时按',
      'ts.asUtc': 'UTC 解释',
      'ts.asLocal': '本地时区解释',
      'ts.nowBtn': '现在',
      'ts.errTs': '请输入整数时间戳（可带正负号）',
      'ts.errRange': '超出可表示的日期范围（约 ±27 万年）',
      'ts.errDate': '无法解析，格式如 2026-12-16 08:30:00.123（可带 Z 或 +08:00 后缀）',
      'ts.errDateInvalid': '日期无效：请检查月 / 日 / 时 / 分 / 秒是否越界',
      'ts.hint': '支持 ISO 8601（T 或空格分隔），小数秒最多 9 位；带 Z 或 ±HH:MM 后缀时按后缀时区解释。',
    },
    en: {
      'ts.title': 'UTC Timestamp Converter',
      'ts.titleSub': 'UTC 时间戳转换',
      'ts.tagline': 'Bidirectional timestamp ⇄ date conversion with s / ms / µs / ns units; BigInt keeps nanosecond precision intact.',
      'ts.back': '← Back to home',
      'ts.now': 'Current time',
      'ts.nowSub': '当前时间',
      'ts.utc': 'UTC',
      'ts.local': 'Local',
      'ts.tsSec': 'Timestamp (s)',
      'ts.copy': 'Copy',
      'ts.copied': 'Copied',
      'ts.copyFail': 'Copy failed',
      'ts.ts2date': 'Timestamp → Date',
      'ts.ts2dateSub': '时间戳 → 时间',
      'ts.tsPlaceholder': 'Enter a timestamp, e.g. 1797412200123',
      'ts.unit': 'Timestamp unit',
      'ts.auto': 'Auto-detect',
      'ts.unitS': 'Seconds (s)',
      'ts.unitMs': 'Milliseconds (ms)',
      'ts.unitUs': 'Microseconds (µs)',
      'ts.unitNs': 'Nanoseconds (ns)',
      'ts.detected': 'Auto-detected: {unit}',
      'ts.relative': 'Relative',
      'ts.date2ts': 'Date → Timestamp',
      'ts.date2tsSub': '时间 → 时间戳',
      'ts.datePlaceholder': 'e.g. 2026-12-16 08:30:00.123456789',
      'ts.modeLabel': 'Without a zone suffix, interpret as',
      'ts.asUtc': 'UTC',
      'ts.asLocal': 'Local time zone',
      'ts.nowBtn': 'Now',
      'ts.errTs': 'Enter an integer timestamp (optional sign)',
      'ts.errRange': 'Out of representable date range (~±275,000 years)',
      'ts.errDate': 'Cannot parse; try 2026-12-16 08:30:00.123 (optional Z or +08:00 suffix)',
      'ts.errDateInvalid': 'Invalid date: check month / day / hour / minute / second bounds',
      'ts.hint': 'Accepts ISO 8601 (T or space separator), up to 9 fractional digits; a Z or ±HH:MM suffix overrides the interpretation setting.',
    },
  };

  let currentLang = localStorage.getItem('lidar-tool-lang') || 'zh';

  function t(key, params) {
    // only a MISSING key falls back to zh: an intentionally EMPTY translation
    // must win, otherwise `||` resurrects the Chinese text in the English UI
    const dict = I18N[currentLang];
    let text = dict && Object.prototype.hasOwnProperty.call(dict, key)
      ? dict[key]
      : (I18N.zh[key] != null ? I18N.zh[key] : key);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp('\\{' + k + '\\}', 'g'), String(v));
      }
    }
    return text;
  }

  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.title = t(el.dataset.i18nTitle);
    });
    const zhBtn = document.getElementById('lang-zh');
    const enBtn = document.getElementById('lang-en');
    if (zhBtn && enBtn) {
      zhBtn.classList.toggle('active', currentLang === 'zh');
      enBtn.classList.toggle('active', currentLang === 'en');
    }
  }

  function setLang(lang) {
    if (!I18N[lang]) return;
    currentLang = lang;
    localStorage.setItem('lidar-tool-lang', lang);
    applyI18n();
    document.dispatchEvent(new CustomEvent('lang-changed'));
  }

  function getLang() {
    return currentLang;
  }

  window.i18n = { t, setLang, getLang, applyI18n };
})();