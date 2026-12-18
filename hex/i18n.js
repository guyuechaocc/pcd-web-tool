// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage (shared
// key with the viewer / calib / timestamp pages, so the preference follows
// the user).
(function () {
  const I18N = {
    zh: {
      'hx.title': 'Hex 查看',
      'hx.titleSub': 'Hex Viewer',
      'hx.tagline': '任意文件十六进制查看：偏移跳转、字节详情（整数 / 浮点、大小端）、hex / 文本搜索；按需读取，大文件也流畅。',
      'hx.back': '← 返回首页',
      'hx.drop': '将任意文件拖到这里，或点击选择',
      'hx.dropSub': '纯浏览器本地查看，文件不会上传；大文件按需读取，不整读入内存',
      'hx.dropReplace': '拖入新文件以替换，或点击重新选择',
      'hx.remove': '移除文件',
      'hx.goto': '偏移跳转',
      'hx.gotoPh': '如 0x1A2B 或 6699',
      'hx.gotoBtn': '跳转',
      'hx.searchLabel': '搜索',
      'hx.searchMode': '搜索模式',
      'hx.modeText': '文本',
      'hx.searchPhHex': 'hex 序列，如 DE AD BE EF',
      'hx.searchPhText': '输入文本（UTF-8，区分大小写）',
      'hx.search': '搜索',
      'hx.cancel': '取消',
      'hx.prev': '上一处命中',
      'hx.next': '下一处命中',
      'hx.scanning': '搜索中… {pct}%',
      'hx.hits': '{i} / {n} 处命中',
      'hx.hitsTrunc': '仅统计前 {n} 处',
      'hx.noHits': '无命中',
      'hx.canceled': '搜索已取消',
      'hx.errOffset': '无法解析偏移量（支持 0x1A2B、1A2Bh 或十进制）',
      'hx.errHex': 'hex 序列需为偶数个十六进制字符（可含空格 / 0x 前缀）',
      'hx.errEmpty': '请输入搜索内容',
      'hx.errTooLong': '搜索序列过长（最多 {n} 字节）',
      'hx.view': '十六进制视图',
      'hx.viewSub': 'Hex View',
      'hx.viewHint': '每行 16 字节；点击任意字节查看详情，搜索命中以黄色标出。',
      'hx.inspector': '字节详情',
      'hx.inspectorSub': 'Byte Inspector',
      'hx.offset': '偏移',
      'hx.endian': '字节序',
      'hx.le': '小端 (LE)',
      'hx.be': '大端 (BE)',
      'hx.char': '字符',
      'hx.binary': '二进制',
      'hx.selectHint': '多字节数值从所选偏移开始读取；靠近文件末尾时不足宽度的类型显示 —。',
      'hx.empty': '空文件（0 字节）',
      'hx.footer': '纯浏览器本地解析 · 文件不会上传',
    },
    en: {
      'hx.title': 'Hex Viewer',
      'hx.titleSub': 'Hex 查看',
      'hx.tagline': 'Hex dump for any file: offset jump, byte inspector (ints / floats, endianness), hex / text search; lazy reads keep huge files smooth.',
      'hx.back': '← Back to home',
      'hx.drop': 'Drop any file here, or click to choose',
      'hx.dropSub': 'Viewed locally in your browser, never uploaded; large files are read lazily, never fully into memory',
      'hx.dropReplace': 'Drop a new file to replace, or click to choose',
      'hx.remove': 'Remove file',
      'hx.goto': 'Go to offset',
      'hx.gotoPh': 'e.g. 0x1A2B or 6699',
      'hx.gotoBtn': 'Go',
      'hx.searchLabel': 'Search',
      'hx.searchMode': 'Search mode',
      'hx.modeText': 'Text',
      'hx.searchPhHex': 'hex bytes, e.g. DE AD BE EF',
      'hx.searchPhText': 'Enter text (UTF-8, case-sensitive)',
      'hx.search': 'Search',
      'hx.cancel': 'Cancel',
      'hx.prev': 'Previous hit',
      'hx.next': 'Next hit',
      'hx.scanning': 'Searching… {pct}%',
      'hx.hits': 'hit {i} / {n}',
      'hx.hitsTrunc': 'first {n} hits only',
      'hx.noHits': 'No hits',
      'hx.canceled': 'Search canceled',
      'hx.errOffset': 'Cannot parse offset (accepts 0x1A2B, 1A2Bh or decimal)',
      'hx.errHex': 'Hex pattern needs an even number of hex digits (spaces / 0x prefixes allowed)',
      'hx.errEmpty': 'Enter something to search for',
      'hx.errTooLong': 'Search pattern too long (max {n} bytes)',
      'hx.view': 'Hex View',
      'hx.viewSub': '十六进制视图',
      'hx.viewHint': '16 bytes per row; click any byte for details, search hits are highlighted in yellow.',
      'hx.inspector': 'Byte Inspector',
      'hx.inspectorSub': '字节详情',
      'hx.offset': 'Offset',
      'hx.endian': 'Endianness',
      'hx.le': 'Little (LE)',
      'hx.be': 'Big (BE)',
      'hx.char': 'Char',
      'hx.binary': 'Binary',
      'hx.selectHint': 'Multi-byte values are read starting at the selected offset; types wider than the remaining bytes show —.',
      'hx.empty': 'Empty file (0 bytes)',
      'hx.footer': 'Parsed locally in your browser · files never uploaded',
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