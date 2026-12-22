// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage (shared
// key with the viewer / calib / timestamp pages, so the preference follows
// the user).
(function () {
  const I18N = {
    zh: {
      'dev.title': '雷达 HTTP 命令',
      'dev.titleSub': 'Lidar Http Commands',
      'dev.tagline': '拼接雷达 HTTP 命令链接，在新标签页直接查看返回；命令建议词库与桌面版配置管理一致。',
      'dev.back': '← 返回首页',
      'dev.device': '目标设备',
      'dev.deviceSub': 'Target',
      'dev.ip': 'IP 地址',
      'dev.port': '端口',
      'dev.cmd': '命令',
      'dev.cmdSub': 'Command',
      'dev.cmdPlaceholder': '输入 /command/? 之后的部分，如 get_fw_version',
      'dev.targetPreview': '→ http://{host}:{port}/command/?',
      'dev.open': '打开',
      'dev.copy': '复制',
      'dev.copied': '已复制',
      'dev.copyFail': '复制失败',
      'dev.suggestHint': '↑/↓ 选择 · Tab 补全 · Enter 打开',
      'dev.errIp': '请输入有效的 IPv4 地址',
      'dev.errPort': '端口需为 1–65535 的整数',
      'dev.errCmd': '请输入命令（/command/? 之后的部分）',
      'dev.hint': '输入 /command/? 之后的部分（如 get_fw_version、set_reflectance_mode=2），前缀自动拼接。本页仅打开链接、不读取响应，需与雷达处于同一网段。set_ / reg_wr 类命令会修改设备状态，打开即执行。',
      'dev.dlTitle': '快捷下载',
      'dev.dlTitleSub': 'Quick Downloads',
      'dev.dlHv': '角度表',
      'dev.dlYaml': '配置文件',
      'dev.dlHint': '使用上方目标设备的 IP/端口。本站为 HTTPS，浏览器会拦截对 HTTP 设备的直接下载（点击后新标签页一闪而过），请右键按钮选择「链接另存为」，并按按钮上的名称保存（如 HVtable.bin）。HVtable.bin 可作为角度表上传到「pcap 解析」页；返回 buffer busy 时稍候重试。',
    },
    en: {
      'dev.title': 'Lidar Http Commands',
      'dev.titleSub': '雷达 HTTP 命令',
      'dev.tagline': 'Build lidar HTTP command links and view the reply in a new tab; the suggestion list matches the desktop tool\'s config panel.',
      'dev.back': '← Back to home',
      'dev.device': 'Target device',
      'dev.deviceSub': '目标设备',
      'dev.ip': 'IP address',
      'dev.port': 'Port',
      'dev.cmd': 'Command',
      'dev.cmdSub': '命令',
      'dev.cmdPlaceholder': 'The part after /command/?, e.g. get_fw_version',
      'dev.targetPreview': '→ http://{host}:{port}/command/?',
      'dev.open': 'Open',
      'dev.copy': 'Copy',
      'dev.copied': 'Copied',
      'dev.copyFail': 'Copy failed',
      'dev.suggestHint': '↑/↓ navigate · Tab complete · Enter open',
      'dev.errIp': 'Enter a valid IPv4 address',
      'dev.errPort': 'Port must be an integer in 1–65535',
      'dev.errCmd': 'Enter a command (the part after /command/?)',
      'dev.hint': 'Type the part after /command/? (e.g. get_fw_version, set_reflectance_mode=2); the prefix is always prepended. This page only opens the link and never reads the response; the lidar must be on the same network. set_ / reg_wr commands change device state and run as soon as the link is opened.',
      'dev.dlTitle': 'Quick Downloads',
      'dev.dlTitleSub': '快捷下载',
      'dev.dlHv': 'Angle table',
      'dev.dlYaml': 'Config file',
      'dev.dlHint': 'Uses the target IP/port above. This site is HTTPS, and browsers block direct downloads from HTTP devices (the new tab flashes and closes) - right-click the button and choose "Save link as...", saving under the name shown on the button (e.g. HVtable.bin). HVtable.bin can be uploaded as an angle table on the pcap page. If the device replies "buffer busy", retry shortly.',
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