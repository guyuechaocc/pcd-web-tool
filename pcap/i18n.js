// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage (shared
// key with the viewer / calib / timestamp pages, so the preference follows
// the user).
(function () {
  const I18N = {
    zh: {
      'pc.title': '雷达数据解析',
      'pc.titleSub': 'Lidar Data Parser',
      'pc.tagline': '解析 Seyond 雷达 pcap 抓包与 .inno_pc 录制：查看文件信息 / 雷达流 / 丢包统计，按需导出 PCD 点云（pcap 还可导出 .inno_pc）。',
      'pc.back': '← 返回首页',
      'pc.drop': '将 pcap / inno_pc 文件拖到这里，或点击选择',
      'pc.dropSub': 'Seyond 雷达 UDP 抓包（classic pcap，pcapng 请先用 Wireshark 另存为 pcap）或 .inno_pc 录制文件',
      'pc.dropReplace': '拖入新 pcap / inno_pc 文件以替换，或点击重新选择',
      'pc.scanning': '解析中…',
      'pc.fileStats': '文件信息',
      'pc.streams': '雷达流',
      'pc.stream': '雷达流 {ip}',
      'pc.streamFile': '文件流',
      'pc.noStreams': '未找到 Seyond 雷达流',
      'pc.noStreamsSub': '文件中没有可识别的雷达 UDP packet（magic 0x176A / 0x186B）。',
      'pc.k.fileSize': '文件大小',
      'pc.k.tsRes': '时间戳精度',
      'pc.k.snaplen': 'Snaplen',
      'pc.k.records': '记录数',
      'pc.k.udp': 'UDP 数据报',
      'pc.k.frag': 'IP 分片重组',
      'pc.k.skipped': '跳过记录',
      'pc.k.truncated': '截断记录',
      'pc.k.badMagic': '非雷达 payload',
      'pc.k.timeRange': '时间范围',
      'pc.k.duration': '时长',
      'pc.k.model': '型号',
      'pc.k.addr': '地址',
      'pc.k.ports': '源端口 (数据/状态/消息)',
      'pc.k.packets': 'Packet 数',
      'pc.k.packetKinds': '数据 / 状态 / 表 / 消息',
      'pc.k.fragPackets': '分片 packet',
      'pc.k.streamBytes': '提取流大小',
      'pc.k.frames': '帧数',
      'pc.k.incomplete': '不完整帧',
      'pc.k.loss': '丢包 (丢/应收)',
      'pc.k.latency': '传输延迟 (pcap − 包内时间)',
      'pc.k.unknownModel': '未知型号',
      'pc.tableSection': '角度表',
      'pc.tableRequired': '{model} 为 Compact 系列，角度信息经 HTTP 下发，文件中没有角度表 packet。',
      'pc.tableHint': '未提供角度表时无法解码点云或导出 PCD；pcap 输入仍可导出 .inno_pc（原始 packet 原样保留），inno_pc 输入上传角度表后可合并导出。',
      'pc.tableUpload': '选择角度表文件…',
      'pc.tableDrop': '或将角度表文件拖到此面板',
      'pc.tableRemove': '移除角度表',
      'pc.tableRemoveBtn': '移除',
      'pc.tableLoaded': '已加载角度表：{name}（{type}，{size}）',
      'pc.tableEmbedded': '文件内已包含角度表 packet（内置），无需上传。',
      'pc.tableNotNeeded': '该型号的角度信息在 packet 内，无需角度表。',
      'pc.tableWrongType': '角度表类型不匹配：文件为 {got}，{model} 需要 {want}',
      'pc.tableInvalid': '不是有效的角度表文件（需带 InnoDataPacket 头的完整表 packet）',
      'pc.export': '导出',
      'pc.exportInno': '导出 .inno_pc',
      'pc.exportInnoHint': '提取所选流的原始 packet 流{tableNote}，可直接用 viewer 打开或交给 SDK 处理。',
      'pc.tableNoteWith': '（头部拼接角度表）',
      'pc.tableNoteWithout': '（不含角度表）',
      'pc.exportInnoMergeHint': '将上传的角度表拼接到文件头部后导出 .inno_pc，可直接用 viewer 打开或交给 SDK 处理。',
      'pc.exportInnoMergeNeedTable': '文件内没有角度表：上传角度表后，可将其拼接到文件头部导出 .inno_pc。',
      'pc.exportPcd': '导出 PCD',
      'pc.pcdNeedTable': '需要角度表才能解码点云。请上传角度表后再导出 PCD。',
      'pc.pcdFrame': '帧',
      'pc.pcdIncomplete': '不完整',
      'pc.pcdLoss': '丢 {n} 包',
      'pc.pcdOptions': '解码选项',
      'pc.opt.returns': '回波',
      'pc.opt.first': '第一回波',
      'pc.opt.second': '第二回波',
      'pc.opt.all': '双回波（全部）',
      'pc.opt.coordinate': '坐标系',
      'pc.opt.rightHand': '右手系 (X前 Y左 Z上)',
      'pc.opt.lidar': '雷达原生 (z前 x上 y右)',
      'pc.opt.nps': 'NPS 毫米级精修',
      'pc.opt.on': '开启',
      'pc.opt.off': '关闭',
      'pc.exporting': '导出中…',
      'pc.saved': '已保存 {name}',
      'pc.decoding': '解码中…',
      'pc.framesTruncated': '帧列表过长，仅列出前 {n} 帧（导出不受影响）',
      'pc.removeFile': '移除文件',
      'pc.err': '解析失败：{msg}',
      'pc.workerErr': '后台线程出错：{msg}',
      'pc.footer': '纯浏览器本地解析 · 文件不会上传 · 基于 seyond-parser',
    },
    en: {
      'pc.title': 'Lidar Data Parser',
      'pc.titleSub': '雷达数据解析',
      'pc.tagline': 'Parse Seyond lidar pcap captures and .inno_pc recordings: file / stream / packet-loss stats, on-demand PCD export (pcap can also export .inno_pc).',
      'pc.back': '← Back to home',
      'pc.drop': 'Drop a pcap / inno_pc file here, or click to choose',
      'pc.dropSub': 'Seyond lidar UDP capture (classic pcap; re-save pcapng as pcap in Wireshark) or .inno_pc recording',
      'pc.dropReplace': 'Drop a new pcap / inno_pc file to replace, or click to choose',
      'pc.scanning': 'Parsing…',
      'pc.fileStats': 'File Info',
      'pc.streams': 'Lidar Streams',
      'pc.stream': 'Stream {ip}',
      'pc.streamFile': 'File stream',
      'pc.noStreams': 'No Seyond lidar stream found',
      'pc.noStreamsSub': 'No recognizable lidar UDP packets (magic 0x176A / 0x186B) in this file.',
      'pc.k.fileSize': 'File size',
      'pc.k.tsRes': 'Timestamp resolution',
      'pc.k.snaplen': 'Snaplen',
      'pc.k.records': 'Records',
      'pc.k.udp': 'UDP datagrams',
      'pc.k.frag': 'Reassembled fragments',
      'pc.k.skipped': 'Skipped records',
      'pc.k.truncated': 'Truncated records',
      'pc.k.badMagic': 'Non-lidar payloads',
      'pc.k.timeRange': 'Time range',
      'pc.k.duration': 'Duration',
      'pc.k.model': 'Model',
      'pc.k.addr': 'Address',
      'pc.k.ports': 'Src ports (data/status/msg)',
      'pc.k.packets': 'Packets',
      'pc.k.packetKinds': 'Data / status / table / msg',
      'pc.k.fragPackets': 'Fragmented packets',
      'pc.k.streamBytes': 'Extracted size',
      'pc.k.frames': 'Frames',
      'pc.k.incomplete': 'Incomplete frames',
      'pc.k.loss': 'Lost packets (lost/expected)',
      'pc.k.latency': 'Latency (pcap − packet time)',
      'pc.k.unknownModel': 'Unknown model',
      'pc.tableSection': 'Angle Table',
      'pc.tableRequired': '{model} is a Compact-series lidar: angles are delivered over HTTP, so the file contains no angle-table packet.',
      'pc.tableHint': 'Without an angle table, points cannot be decoded and PCD export is disabled; pcap input can still be exported as .inno_pc (raw packets preserved), and inno_pc input can be exported with the uploaded table merged in.',
      'pc.tableUpload': 'Choose angle-table file…',
      'pc.tableDrop': 'or drop the angle-table file onto this panel',
      'pc.tableRemove': 'Remove angle table',
      'pc.tableRemoveBtn': 'Remove',
      'pc.tableLoaded': 'Angle table loaded: {name} ({type}, {size})',
      'pc.tableEmbedded': 'The file already contains an angle-table packet (built-in); no upload needed.',
      'pc.tableNotNeeded': 'This model carries angles inside its packets; no table needed.',
      'pc.tableWrongType': 'Angle-table type mismatch: file is {got}, {model} requires {want}',
      'pc.tableInvalid': 'Not a valid angle-table file (must be a full table packet with an InnoDataPacket header)',
      'pc.export': 'Export',
      'pc.exportInno': 'Export .inno_pc',
      'pc.exportInnoHint': 'Extracts the raw packet stream of the selected stream{tableNote}; open it in the viewer or feed it to the SDK.',
      'pc.tableNoteWith': ' (angle table prepended)',
      'pc.tableNoteWithout': ' (no angle table)',
      'pc.exportInnoMergeHint': 'Prepends the uploaded angle table to the file head and exports .inno_pc; open it in the viewer or feed it to the SDK.',
      'pc.exportInnoMergeNeedTable': 'The file has no angle table: upload one to export .inno_pc with the table prepended to the file head.',
      'pc.exportPcd': 'Export PCD',
      'pc.pcdNeedTable': 'An angle table is required to decode points. Upload one to enable PCD export.',
      'pc.pcdFrame': 'Frame',
      'pc.pcdIncomplete': 'incomplete',
      'pc.pcdLoss': '{n} lost',
      'pc.pcdOptions': 'Decode Options',
      'pc.opt.returns': 'Returns',
      'pc.opt.first': 'First',
      'pc.opt.second': 'Second',
      'pc.opt.all': 'Dual (all)',
      'pc.opt.coordinate': 'Coordinate',
      'pc.opt.rightHand': 'Right-handed (X fwd, Y left, Z up)',
      'pc.opt.lidar': 'Raw lidar (z fwd, x up, y right)',
      'pc.opt.nps': 'NPS refinement',
      'pc.opt.on': 'On',
      'pc.opt.off': 'Off',
      'pc.exporting': 'Exporting…',
      'pc.saved': 'Saved {name}',
      'pc.decoding': 'Decoding…',
      'pc.framesTruncated': 'Frame list truncated to the first {n} frames (export unaffected)',
      'pc.removeFile': 'Remove file',
      'pc.err': 'Parse failed: {msg}',
      'pc.workerErr': 'Worker error: {msg}',
      'pc.footer': 'Runs entirely in your browser · files never uploaded · powered by seyond-parser',
    },
  };

  const KEY = 'lidar-tool-lang';
  let lang = localStorage.getItem(KEY);
  if (lang !== 'zh' && lang !== 'en') {
    lang = (navigator.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  function t(key, vars) {
    let s = (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
    if (vars) for (const k in vars) s = s.replaceAll('{' + k + '}', vars[k]);
    return s;
  }

  function apply() {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    document.title = t('pc.title') + ' — Seyond';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.title = t(el.dataset.i18nTitle);
    });
    window.dispatchEvent(new CustomEvent('lang-changed', { detail: { lang } }));
  }

  window.i18n = {
    t,
    getLang: () => lang,
    setLang(l) {
      lang = l;
      localStorage.setItem(KEY, l);
      apply();
    },
    apply,
  };
})();