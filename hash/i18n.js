// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage (shared
// key with the other tool pages, so the preference follows the user).
(function () {
  const I18N = {
    zh: {
      'hs.title': '哈希计算',
      'hs.titleSub': 'Hash Calculator',
      'hs.tagline': '文本 / 文件一次算全 MD5 与 SHA-1 / SHA-256 / SHA-384 / SHA-512 摘要，可选 HMAC；hex / Base64 输出，逐行复制。',
      'hs.back': '← 返回首页',
      'hs.input': '输入',
      'hs.inputSub': 'Input',
      'hs.textMode': '文本编码',
      'hs.utf8': 'UTF-8 文本',
      'hs.hex': 'Hex 字节',
      'hs.textPh': '输入要计算哈希的文本…',
      'hs.textPhHex': 'hex 序列，如 DE AD BE EF（可含空格 / 0x 前缀）',
      'hs.byteInfo': '{n} 字节',
      'hs.drop': '将任意文件拖到这里，或点击选择',
      'hs.dropSub': '纯浏览器本地计算，文件不会上传；上限约 2 GiB（浏览器单 ArrayBuffer 限制）',
      'hs.dropReplace': '拖入其他文件，或点击替换',
      'hs.remove': '移除文件',
      'hs.options': '选项',
      'hs.optionsSub': 'Options',
      'hs.outFmt': '输出格式',
      'hs.hexLower': 'Hex（小写）',
      'hs.hexUpper': 'Hex（大写）',
      'hs.base64': 'Base64',
      'hs.hmacKey': 'HMAC 密钥',
      'hs.hmacKeyPh': '可选；留空则不计算 HMAC',
      'hs.keyMode': '密钥编码',
      'hs.results': '结果',
      'hs.resultsSub': 'Results',
      'hs.hmacGroup': 'HMAC（带密钥）',
      'hs.copy': '复制',
      'hs.copied': '已复制',
      'hs.copyFail': '复制失败',
      'hs.hint': 'MD5 与 SHA-1 的碰撞已被实际构造，仅适合非安全场景的指纹 / 校验；防篡改请用 SHA-256 及以上或 HMAC。',
      'hs.errHex': 'hex 无效：仅限 0-9 / a-f（可含空格、逗号或 0x 前缀），且字节数须为整数（偶数个 hex 字符）',
      'hs.errTooLarge': '文件过大（{size}）：浏览器单 ArrayBuffer 上限约 2046 MiB',
      'hs.errNoSubtle': '当前环境不支持 Web Crypto（crypto.subtle），SHA / HMAC 不可用；请用现代浏览器或通过 HTTP(S) 访问',
      'hs.errRead': '文件读取失败：{msg}',
      'hs.reading': '读取中… {pct}%',
      'hs.computing': '计算中… {pct}%',
      'hs.footer': '纯浏览器本地计算 · 文本 / 文件不会上传',
    },
    en: {
      'hs.title': 'Hash Calculator',
      'hs.titleSub': '哈希计算',
      'hs.tagline': 'Text / file digests in one pass: MD5, SHA-1 / SHA-256 / SHA-384 / SHA-512, optional HMAC; hex / Base64 output, per-row copy.',
      'hs.back': '← Back to home',
      'hs.input': 'Input',
      'hs.inputSub': '输入',
      'hs.textMode': 'Text encoding',
      'hs.utf8': 'UTF-8 text',
      'hs.hex': 'Hex bytes',
      'hs.textPh': 'Enter text to hash…',
      'hs.textPhHex': 'Hex sequence, e.g. DE AD BE EF (spaces / 0x prefixes allowed)',
      'hs.byteInfo': '{n} bytes',
      'hs.drop': 'Drop any file here, or click to choose',
      'hs.dropSub': 'Computed locally in the browser, nothing uploaded; limit ~2 GiB (single-ArrayBuffer browser cap)',
      'hs.dropReplace': 'Drop another file, or click to replace',
      'hs.remove': 'Remove file',
      'hs.options': 'Options',
      'hs.optionsSub': '选项',
      'hs.outFmt': 'Output format',
      'hs.hexLower': 'Hex (lowercase)',
      'hs.hexUpper': 'Hex (uppercase)',
      'hs.base64': 'Base64',
      'hs.hmacKey': 'HMAC key',
      'hs.hmacKeyPh': 'Optional; leave empty to skip HMAC',
      'hs.keyMode': 'Key encoding',
      'hs.results': 'Results',
      'hs.resultsSub': '结果',
      'hs.hmacGroup': 'HMAC (keyed)',
      'hs.copy': 'Copy',
      'hs.copied': 'Copied',
      'hs.copyFail': 'Copy failed',
      'hs.hint': 'MD5 and SHA-1 collisions have been constructed in practice; use them only as non-security fingerprints / checksums. For tamper resistance use SHA-256+ or HMAC.',
      'hs.errHex': 'Invalid hex: only 0-9 / a-f (spaces, commas or 0x prefixes allowed), with an even number of hex digits',
      'hs.errTooLarge': 'File too large ({size}): the browser caps a single ArrayBuffer at ~2046 MiB',
      'hs.errNoSubtle': 'Web Crypto (crypto.subtle) is unavailable here; SHA / HMAC are disabled. Use a modern browser or serve over HTTP(S)',
      'hs.errRead': 'Failed to read the file: {msg}',
      'hs.reading': 'Reading… {pct}%',
      'hs.computing': 'Computing… {pct}%',
      'hs.footer': 'Computed locally in the browser · text / files never uploaded',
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