// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage (shared
// key with the other tool pages, so the preference follows the user).
(function () {
  const I18N = {
    zh: {
      'ip.title': '图片转点云',
      'ip.titleSub': 'Image → PCD',
      'ip.tagline': '逐像素生成 x y z rgb 原色点云：z = 0 平面，rgb 保留图片原始颜色；导出 binary PCD v0.7，拖入点云查看页直接真彩渲染。',
      'ip.back': '← 返回首页',
      'ip.input': '输入',
      'ip.inputSub': 'Input',
      'ip.drop': '将图片拖到这里，或点击选择',
      'ip.dropSub': '支持 PNG / JPG / WebP / BMP / GIF 等常见格式；纯浏览器本地转换，图片不会上传',
      'ip.dropReplace': '拖入其他图片，或点击替换',
      'ip.remove': '移除文件',
      'ip.dims': '{w} × {h} 像素',
      'ip.options': '选项',
      'ip.optionsSub': 'Options',
      'ip.scale': '像素间距',
      'ip.scaleUnit': '米 / 像素',
      'ip.scaleTitle': '相邻像素点的坐标间距（米）；x = 列号 × 间距，y = 行号 × 间距（上下翻转）',
      'ip.skipAlpha': '跳过透明像素（alpha = 0）',
      'ip.step': '降采样倍数',
      'ip.stepTitle': '每 N 个像素取 1 点（行、列同倍数），用于控制大图点数',
      'ip.output': '输出',
      'ip.outputSub': 'Output',
      'ip.points': '点数',
      'ip.fileSize': '文件大小',
      'ip.bounds': '坐标范围',
      'ip.download': '下载 .pcd',
      'ip.viewerLink': '打开点云查看 →',
      'ip.hint': '导出格式为 binary PCD v0.7（FIELDS x y z rgb，float32 小端，rgb 按 PCL 惯例打包 0xRRGGBB）；下载后拖入「点云查看」页即以原始颜色渲染。',
      'ip.decoding': '解码图片…',
      'ip.converting': '转换中… {pct}%',
      'ip.errDecode': '图片解码失败：{msg}',
      'ip.errTooManyPixels': '图片过大（{w} × {h}）：超过 {max} 像素上限，请先缩小图片再转换',
      'ip.errTooManyPoints': '点数超限（约 {n} 点，上限 {max}）：请调大降采样倍数',
      'ip.errNoPoints': '没有可生成的点（图片可能全透明，或取消「跳过透明像素」试试）',
      'ip.errScale': '像素间距无效：须为正数',
      'ip.errStep': '降采样倍数无效：须为正整数',
      'ip.footer': '纯浏览器本地转换 · 图片不会上传',
    },
    en: {
      'ip.title': 'Image → PCD',
      'ip.titleSub': '图片转点云',
      'ip.tagline': 'One point per pixel (x y z rgb): z = 0 plane, rgb keeps the original image color; exports binary PCD v0.7, rendered in true color by the point cloud viewer.',
      'ip.back': '← Back to home',
      'ip.input': 'Input',
      'ip.inputSub': '输入',
      'ip.drop': 'Drop an image here, or click to choose',
      'ip.dropSub': 'PNG / JPG / WebP / BMP / GIF and other common formats; converted locally in the browser, nothing uploaded',
      'ip.dropReplace': 'Drop another image, or click to replace',
      'ip.remove': 'Remove file',
      'ip.dims': '{w} × {h} px',
      'ip.options': 'Options',
      'ip.optionsSub': '选项',
      'ip.scale': 'Pixel spacing',
      'ip.scaleUnit': 'm / pixel',
      'ip.scaleTitle': 'Coordinate spacing between adjacent pixels (meters); x = column × spacing, y = row × spacing (flipped vertically)',
      'ip.skipAlpha': 'Skip transparent pixels (alpha = 0)',
      'ip.step': 'Decimation factor',
      'ip.stepTitle': 'Keep 1 of every N pixels (same factor for rows and columns) to cap the point count of large images',
      'ip.output': 'Output',
      'ip.outputSub': '输出',
      'ip.points': 'Points',
      'ip.fileSize': 'File size',
      'ip.bounds': 'Bounds',
      'ip.download': 'Download .pcd',
      'ip.viewerLink': 'Open the viewer →',
      'ip.hint': 'Export is binary PCD v0.7 (FIELDS x y z rgb, float32 little-endian, rgb packed 0xRRGGBB per PCL convention); drop the downloaded file into the PCD Viewer to render it in the original colors.',
      'ip.decoding': 'Decoding image…',
      'ip.converting': 'Converting… {pct}%',
      'ip.errDecode': 'Failed to decode the image: {msg}',
      'ip.errTooManyPixels': 'Image too large ({w} × {h}): exceeds the {max}-pixel cap; downscale it first',
      'ip.errTooManyPoints': 'Too many points (~{n}, cap {max}): increase the decimation factor',
      'ip.errNoPoints': 'No points to generate (the image may be fully transparent; try unchecking "skip transparent pixels")',
      'ip.errScale': 'Invalid pixel spacing: must be a positive number',
      'ip.errStep': 'Invalid decimation factor: must be a positive integer',
      'ip.footer': 'Converted locally in the browser · images never uploaded',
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