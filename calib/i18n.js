// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage.
(function () {
  const I18N = {
    zh: {
      'calib.title': '外参标定',
      'calib.clouds': '点云',
      'calib.points': '点数',
      'calib.hint': '左键单击点云拾取点；拖拽旋转视角，滚轮缩放，WASD移动，QE顺/逆时针翻滚，方向键视角调整，F11 全屏',
      'calib.pointSize': '点大小',
      'calib.resetView': '重置视角',
      'calib.addPcd': '添加 PCD',
      'calib.capture': '从雷达获取',
      'calib.captureHint': '为每台可收流的雷达各抓取一帧输入',
      'calib.capturing': '正在从雷达获取点云…',
      'calib.capturingOne': '正在获取 {label} 的一帧…',
      'calib.captured': '已获取 {n} 朵雷达点云',
      'calib.captureNone': '没有可收流的雷达（仅绿色状态可抓取）',
      'calib.capturePaused': '点云查看已暂停，请先恢复再获取',
      'calib.captureFailed': '没有获取到任何雷达帧',
      'calib.captureOneFail': '获取 {label} 失败：{err}',
      'calib.captureFail': '获取雷达帧失败：{err}',
      'calib.fullscreen': '全屏',
      'calib.cloudList': '点云列表',
      'calib.noClouds': '拖入 .pcd 文件（可多选），或点击“添加 PCD”/“从雷达获取”',
      'calib.cloudFooterShare': '多朵云按各自文件坐标叠加显示。',
      'calib.cloudFooterApply': '变换',
      'calib.cloudFooterApplyHint': '勾选后该云按当前变换显示',
      'calib.waiting': '等待点云…拖入一个或多个 .pcd 文件',
      'calib.pointUnit': '点',
      'calib.applyAll': '全部应用',
      'calib.applyNone': '全部取消',
      'calib.decimated': '抽稀 1/{step}',
      'calib.showCloud': '显示/隐藏该点云',
      'calib.apply': '变换',
      'calib.applyHint': '按当前变换显示该点云',
      'calib.removeCloud': '移除该点云',
      'calib.pairs': '点对',
      'calib.srcPoint': '源点',
      'calib.dstPoint': '目标点',
      'calib.residual': '误差',
      'calib.noPairs': '在点云上单击即可依次采集“源点 → 目标点”，至少需要 3 对',
      'calib.addPair': '手动添加一对',
      'calib.clearPairs': '清空点对',
      'calib.pair': '第',
      'calib.pairSuffix': '对',
      'calib.source': '源点',
      'calib.target': '目标点',
      'calib.pickSrc': '拾取源点',
      'calib.pickDst': '拾取目标点',
      'calib.deletePair': '删除',
      'calib.nextPick': '下一次点击 → 第 {n} 对 · {side}',
      'calib.transform': '变换',
      'calib.solve': '求解',
      'calib.translation': '平移 (m)',
      'calib.rpy': 'RPY (°)',
      'calib.matrixHint': '矩阵按行主序，p_target = T · p_source；rpy 为 ZYX 内旋（R = Rz·Ry·Rx），单位度。',
      'calib.notRotation': '当前矩阵的旋转部分不是正交矩阵（含缩放/剪切），rpy 仅为近似值。',
      'calib.matrixInvalid': '矩阵格式无效，请粘贴 16 个数（或 3×4 的 12 个数）',
      'calib.identity': '重置为单位阵',
      'calib.identityDone': '已重置为单位阵',
      'calib.copyMatrix': '复制矩阵',
      'calib.copied': '矩阵已复制',
      'calib.copyFail': '复制失败',
      'calib.exportJson': '导出 JSON',
      'calib.exportTxt': '导出 TXT',
      'calib.errIncomplete': '存在只填了源点或目标点的未完成点对',
      'calib.errTooFew': '至少需要 3 对完整的点对',
      'calib.solveOk': '求解完成：{n} 对，RMS {rms} m，最大误差 {max} m',
      'calib.solveFail': '求解失败：{err}',
      'calib.loading': '正在解析 {file}…',
      'calib.loadFail': '加载失败：{err}',
      'calib.loaded': '已添加 {n} 个点云',
      'calib.loadedPartial': '已添加 {n} 个点云，{failed} 个失败',
      'calib.saved': '已保存：{file}',
      'calib.saveFail': '保存失败：{err}',
      'calib.dropNoPath': '无法获取拖入文件的路径',
    },
    en: {
      'calib.title': 'Extrinsic Calibration',
      'calib.clouds': 'Clouds',
      'calib.points': 'Points',
      'calib.hint': 'Left-click a cloud to pick a point; drag to orbit, wheel to zoom, WASD to move, Q/E to roll, arrow keys to adjust view, F11 for fullscreen',
      'calib.pointSize': 'Point size',
      'calib.resetView': 'Reset view',
      'calib.addPcd': 'Add PCD',
      'calib.capture': 'From LiDAR',
      'calib.captureHint': 'Grab one frame from every receiving LiDAR as a cloud',
      'calib.capturing': 'Capturing LiDAR clouds…',
      'calib.capturingOne': 'Capturing one frame from {label}…',
      'calib.captured': 'Captured {n} LiDAR cloud(s)',
      'calib.captureNone': 'No LiDAR is receiving data (only green status can be captured)',
      'calib.capturePaused': 'Point cloud view is paused; resume before capturing',
      'calib.captureFailed': 'No LiDAR frame was captured',
      'calib.captureOneFail': 'Failed to capture {label}: {err}',
      'calib.captureFail': 'Failed to capture LiDAR frames: {err}',
      'calib.fullscreen': 'Fullscreen',
      'calib.cloudList': 'Clouds',
      'calib.noClouds': 'Drop .pcd files here (multiple allowed), or click “Add PCD” / “From LiDAR”',
      'calib.cloudFooterShare': 'All clouds are shown in their own file coordinates.',
      'calib.cloudFooterApply': 'T',
      'calib.cloudFooterApplyHint': 'Show this cloud through the current transform',
      'calib.waiting': 'Waiting for point clouds… drop one or more .pcd files',
      'calib.pointUnit': 'pts',
      'calib.applyAll': 'Apply all',
      'calib.applyNone': 'Clear all',
      'calib.decimated': 'decimated 1/{step}',
      'calib.showCloud': 'Show/hide this cloud',
      'calib.apply': 'T',
      'calib.applyHint': 'Show this cloud through the current transform',
      'calib.removeCloud': 'Remove this cloud',
      'calib.pairs': 'Point pairs',
      'calib.srcPoint': 'Source',
      'calib.dstPoint': 'Target',
      'calib.residual': 'Residual',
      'calib.noPairs': 'Click the cloud to pick a source point, then a target point; at least 3 pairs are needed',
      'calib.addPair': 'Add pair',
      'calib.clearPairs': 'Clear pairs',
      'calib.pair': 'Pair',
      'calib.pairSuffix': '',
      'calib.source': 'source',
      'calib.target': 'target',
      'calib.pickSrc': 'Pick source',
      'calib.pickDst': 'Pick target',
      'calib.deletePair': 'Delete',
      'calib.nextPick': 'Next click → pair {n} · {side}',
      'calib.transform': 'Transform',
      'calib.solve': 'Solve',
      'calib.translation': 'Translation (m)',
      'calib.rpy': 'RPY (°)',
      'calib.matrixHint': 'Matrix is row-major, p_target = T · p_source; rpy is ZYX intrinsic (R = Rz·Ry·Rx) in degrees.',
      'calib.notRotation': 'The rotation block of this matrix is not orthonormal (scale/shear): rpy is only approximate.',
      'calib.matrixInvalid': 'Invalid matrix: paste 16 numbers (or 12 numbers of a 3x4)',
      'calib.identity': 'Reset to identity',
      'calib.identityDone': 'Reset to identity',
      'calib.copyMatrix': 'Copy matrix',
      'calib.copied': 'Matrix copied',
      'calib.copyFail': 'Copy failed',
      'calib.exportJson': 'Export JSON',
      'calib.exportTxt': 'Export TXT',
      'calib.errIncomplete': 'Some pairs have only a source or only a target point',
      'calib.errTooFew': 'At least 3 complete point pairs are required',
      'calib.solveOk': 'Solved: {n} pairs, RMS {rms} m, max {max} m',
      'calib.solveFail': 'Solve failed: {err}',
      'calib.loading': 'Parsing {file}…',
      'calib.loadFail': 'Load failed: {err}',
      'calib.loaded': 'Added {n} cloud(s)',
      'calib.loadedPartial': 'Added {n} cloud(s), {failed} failed',
      'calib.saved': 'Saved: {file}',
      'calib.saveFail': 'Save failed: {err}',
      'calib.dropNoPath': 'Could not resolve the dropped file path',
    },
  };

  let currentLang = localStorage.getItem('lidar-tool-lang') || 'zh';

  function t(key, params) {
    // only a MISSING key falls back to zh: an intentionally EMPTY translation
    // (e.g. en 'calib.pairSuffix') must win, otherwise `||` resurrects the
    // Chinese text in the English UI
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
    // main window only (viewer window reuses this script without these buttons)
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
