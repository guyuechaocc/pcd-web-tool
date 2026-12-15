// Lightweight i18n: dictionary + t() + DOM refresh via data-i18n attributes.
// No third-party library. Language choice persists in localStorage.
(function () {
  const I18N = {
    zh: {
      'replay.dropFail': '无法获取拖入文件的路径',
      'viewer.frame': '帧号',
      'viewer.points': '点数',
      'viewer.colorBy': '着色',
      'viewer.reset': '重置视角',
      'viewer.pause': '暂停',
      'viewer.resume': '继续',
      'viewer.hint': '暂停后单击选点，按住 Z 拖拽框选；WASD移动，QE顺/逆时针翻滚，方向键视角调整，空格暂停/继续, F11 全屏',
      'viewer.waiting': '等待点云数据…（若无法显示，可尝试加上--disable-gpu启动）',
      'viewer.selected': '已选 {n} 点',
      'viewer.range': '范围',
      'viewer.point': '点',
      'viewer.onlyFirst': '仅显示前 {n} 条，共 {total} 条',
      'viewer.showLayer': '显示/隐藏该路点云',
      'viewer.config': '配置',
      'viewer.fullscreen': '全屏',
      'viewer.measure': '测距',
      'viewer.extrin': '外参',
      'extrin.title': '外参变换',
      'extrin.enabled': '启用',
      'extrin.online': '在线',
      'extrin.offline': '离线',
      'extrin.replayNoSave': '回放临时生效，不保存',
      'extrin.reset': '复位',
      'extrin.matrix': '矩阵（4×4，行主序）',
      'extrin.saved': '已保存',
      'extrin.saveFail': '保存失败：{err}',
      'extrin.empty': '还没有添加雷达',
      'extrin.invalid': '矩阵格式无效（需要 16 个数，或 3×4 矩阵 + 末行 0 0 0 1）',
      'extrin.pcdDisabled': 'PCD 模式下不可用',
      'extrin.legend': '已应用外参变换',
      'viewer.filter': '过滤',
      'filter.title': '点云过滤',
      'filter.hint': '勾选启用；仅显示范围内（含边界）的点，多字段同时生效',
      'filter.noData': '暂无点云数据（开始测试或回放后可查询范围）',
      'filter.range': '当前数据范围 {lo} ~ {hi}',
      'filter.reset': '恢复为当前数据范围',
      'filter.min': '最小值',
      'filter.max': '最大值',
      'viewer.measureDist': '距离',
      'viewer.measureHoriz': '水平距离',
      'viewer.measurePick1': '点击点云选择第一个点',
      'viewer.measurePick2': '点击点云选择第二个点',
      'viewer.measureAgain': '再点一次开始新的一对',
      'viewer.measureNeedPause': '请先暂停后再取点',
      'viewer.colorField': '着色字段',
      'viewer.pointSize': '点大小',
      'viewer.moveSpeed': '移动速度',
      'viewer.rangeGrid': '距离网格(10m)',
      'viewer.axes': '坐标轴方向',
      'viewer.zForward': '雷达坐标系',
      'viewer.zForwardHint': 'Z 向前 / Y 向右 / X 向上',
      'viewer.imu': 'IMU',
      'viewer.imuPanel': 'IMU 指示器',
      'viewer.imuAccel': '加速度 (m/s²)',
      'viewer.imuGyro': '角速度 (rad/s)',
      'viewer.closePcd': '关闭点云文件',
      'viewer.pcdFile': '文件',
      'viewer.pcdLoading': '正在解析点云文件…',
      'viewer.pcdFail': '点云加载失败：{err}',
      'viewer.pcdDropFail': '无法获取拖入文件的路径',
      'viewer.pcdDecimated': '已抽稀显示 {shown} / {total} 点',
      'viewer.pcdFrameDecimated': '按帧抽稀 1/{step} · 本帧 {shown} / {total} 点 · 全文件 {fileTotal} 点',
      'viewer.pcdTooManyFrames': '帧数超过 {max}，已按单帧显示',
    },
    en: {
      'replay.dropFail': 'Could not resolve the dropped file path',
      'viewer.frame': 'Frame',
      'viewer.points': 'Points',
      'viewer.colorBy': 'Color',
      'viewer.reset': 'Reset View',
      'viewer.pause': 'Pause',
      'viewer.resume': 'Resume',
      'viewer.hint': 'Pause, then click to pick a point or hold Z and drag to box-select; WASD to move, Q/E to roll, arrow keys to adjust view, Space to pause/resume, F11 for fullscreen',
      'viewer.waiting': 'Waiting for point cloud… (if not showing, try --disable-gpu)',
      'viewer.selected': '{n} points selected',
      'viewer.range': 'Range',
      'viewer.point': 'Point',
      'viewer.onlyFirst': 'Showing first {n} of {total}',
      'viewer.showLayer': 'Show/hide this point cloud',
      'viewer.config': 'Config',
      'viewer.fullscreen': 'Fullscreen',
      'viewer.measure': 'Measure',
      'viewer.extrin': 'Extrinsic',
      'extrin.title': 'Extrinsic Transform',
      'extrin.enabled': 'Enabled',
      'extrin.online': 'Online',
      'extrin.offline': 'Offline',
      'extrin.replayNoSave': 'Replay-only, not saved',
      'extrin.reset': 'Reset',
      'extrin.matrix': 'Matrix (4×4, row-major)',
      'extrin.saved': 'Saved',
      'extrin.saveFail': 'Save failed: {err}',
      'extrin.empty': 'No lidars added yet',
      'extrin.invalid': 'Invalid matrix (need 16 numbers, or 3×4 + last row 0 0 0 1)',
      'extrin.pcdDisabled': 'Not available in PCD mode',
      'extrin.legend': 'Extrinsic transform applied',
      'viewer.filter': 'Filter',
      'filter.title': 'Point Filter',
      'filter.hint': 'Enable a field to show only points inside [min, max] (inclusive); enabled fields combine with AND',
      'filter.noData': 'No point cloud data yet (start a test or replay to query ranges)',
      'filter.range': 'Current data range {lo} ~ {hi}',
      'filter.reset': 'Reset to current data range',
      'filter.min': 'Minimum',
      'filter.max': 'Maximum',
      'viewer.measureDist': 'Distance',
      'viewer.measureHoriz': 'Horizontal',
      'viewer.measurePick1': 'Click the cloud to pick the first point',
      'viewer.measurePick2': 'Click the cloud to pick the second point',
      'viewer.measureAgain': 'Click again to start a new pair',
      'viewer.measureNeedPause': 'Pause the cloud before picking points',
      'viewer.colorField': 'Color field',
      'viewer.pointSize': 'Point size',
      'viewer.moveSpeed': 'Move speed',
      'viewer.rangeGrid': 'Range grid (10m)',
      'viewer.axes': 'Axis orientation',
      'viewer.zForward': 'LiDAR coordinate',
      'viewer.zForwardHint': 'Z forward / Y right / X up',
      'viewer.imu': 'IMU',
      'viewer.imuPanel': 'IMU indicator',
      'viewer.imuAccel': 'accel (m/s²)',
      'viewer.imuGyro': 'gyro (rad/s)',
      'viewer.closePcd': 'Close point cloud file',
      'viewer.pcdFile': 'File',
      'viewer.pcdLoading': 'Parsing point cloud file…',
      'viewer.pcdFail': 'Failed to load point cloud: {err}',
      'viewer.pcdDropFail': 'Cannot resolve the dropped file path',
      'viewer.pcdDecimated': 'Decimated: showing {shown} / {total} points',
      'viewer.pcdFrameDecimated': 'Per-frame decimation 1/{step} · this frame {shown} / {total} points · file {fileTotal} points',
      'viewer.pcdTooManyFrames': 'More than {max} frames; showing as a single cloud',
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
