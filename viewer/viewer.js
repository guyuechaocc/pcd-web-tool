// Point cloud viewer (three.js): receives [x,y,z,intensity] Float32 frames over
// IPC and renders them as THREE.Points with an intensity color ramp.
import * as THREE from './vendor/three.module.js';
import { TrackballControls } from './vendor/TrackballControls.js';
import { createCameraNav, isTypingTarget } from './camera-nav.js';

const wrap = document.getElementById('canvas-wrap');
const waitingEl = document.getElementById('waiting');
const frameEl = document.getElementById('m-frame');
const pointsEl = document.getElementById('m-points');
const pcdFileEl = document.getElementById('m-pcd-file');
const pcdStatusEl = document.getElementById('pcd-status');

const t = (key, params) => window.i18n.t(key, params);
window.i18n.applyI18n();
// follow the main window's language switch (forwarded via the main process)
window.api.lang.onChanged((lang) => {
  window.i18n.setLang(lang);
  if (selectedIdx.length > 0) {
    showSelection(selectedIdx);  // re-render dynamic panel content in the new language
  }
  if (measureMode) updateMeasureHint();
  const exMask = document.getElementById('extrin-mask');
  if (exMask && !exMask.classList.contains('hidden')) renderExtrinPanel();
  if (!filterPanel.classList.contains('hidden')) renderFilterPanel();
  if (sourceMode === 'pcd') updatePcdStatusText();
});

// ---------------------------------------------------------------------------
// scene setup
// ---------------------------------------------------------------------------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0f0e);

const camera = new THREE.PerspectiveCamera(60, wrap.clientWidth / wrap.clientHeight, 0.1, 2000);
// view frame presets (see setZForward): default = right-handed lidar frame,
// X forward, Y left, Z up; camera sits behind the lidar (-X), slightly
// elevated, looking down +X. The zForward option swaps to Z forward, Y right,
// X up (camera at -Z, up = +X). HOME_POS is mutated in place so resetView()
// and fitCameraToCloud() always follow the active preset.
const HOME_POS = new THREE.Vector3(-6, 0, 1);
camera.position.copy(HOME_POS);
camera.up.set(0, 0, 1); // lidar frame: Z up

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(wrap.clientWidth, wrap.clientHeight);
renderer.setPixelRatio(window.devicePixelRatio);
wrap.appendChild(renderer.domElement);

// TrackballControls instead of OrbitControls: free rotation with no polar
// clamp, so vertical dragging keeps going past straight-up/straight-down
// (OrbitControls stops at the poles). camera.up rotates with the view;
// resetView()/fitCameraToCloud() restore the preset up afterwards.
const controls = new TrackballControls(camera, renderer.domElement);
controls.target.set(0, 0, 0);
controls.keys = [];           // viewer has its own WASD/arrow navigation; the
                              // default A/S/D modifiers would hijack mouse drags
controls.staticMoving = true; // no inertia - drag is 1:1 like the old OrbitControls
controls.rotateSpeed = 1.5;   // ~match the old full-height-drag = 180° feel
controls.panSpeed = 2.0;      // ~match the old OrbitControls right-drag pan speed
controls.zoomSpeed = 2.0;     // ~match the old ~5% per wheel notch
controls.update();

// range rings on the ground plane of the active view frame: XY when Z is up
// (default), YZ when X is up (zForward) - setZForward() rotates the mesh.
// Fixed metric: 10m steps, max 400m.
// A single ground plane + fragment shader draws the rings with screen-space
// constant width via fwidth, so they stay visible ("bold") at any zoom;
// every 50m ring is pure white and thicker. No text labels.
function buildRangeGrid() {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    extensions: { derivatives: true },
    uniforms: {
      uMaxR: { value: 400.0 },
      uMinorStep: { value: 10.0 },
      uMajorStep: { value: 50.0 },
      uMinorColor: { value: new THREE.Color(0.62, 0.68, 0.66) },
      uMajorColor: { value: new THREE.Color(1.0, 1.0, 1.0) },
      uMinorPx: { value: 0.9 },   // half-width in pixels
      uMajorPx: { value: 1.9 },
      uMinorAlpha: { value: 0.5 },
      uMajorAlpha: { value: 0.95 },
    },
    vertexShader: `
      varying vec2 vXY;
      void main() {
        vXY = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vXY;
      uniform float uMaxR;
      uniform float uMinorStep;
      uniform float uMajorStep;
      uniform vec3 uMinorColor;
      uniform vec3 uMajorColor;
      uniform float uMinorPx;
      uniform float uMajorPx;
      uniform float uMinorAlpha;
      uniform float uMajorAlpha;
      void main() {
        float r = length(vXY);
        if (r > uMaxR) discard;
        float wMinor = max(fwidth(r) * uMinorPx, 1e-4);
        float dMinor = abs(fract(r / uMinorStep + 0.5) - 0.5) * uMinorStep;
        float aMinor = (1.0 - smoothstep(0.0, wMinor, dMinor)) * uMinorAlpha;
        float wMajor = max(fwidth(r) * uMajorPx, 1e-4);
        float dMajor = abs(fract(r / uMajorStep + 0.5) - 0.5) * uMajorStep;
        float aMajor = (1.0 - smoothstep(0.0, wMajor, dMajor)) * uMajorAlpha;
        float alpha = max(aMinor, aMajor);
        if (alpha <= 0.003) discard;
        vec3 col = aMajor >= aMinor ? uMajorColor : uMinorColor;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  // plane spans the full 400m radius (plus margin so the outer ring isn't clipped)
  return new THREE.Mesh(new THREE.PlaneGeometry(820, 820, 1, 1), material);
}
const rangeGrid = buildRangeGrid();
scene.add(rangeGrid);

// ---------------------------------------------------------------------------
// point cloud object (interleaved [x,y,z,intensity] buffer, per-frame swap)
// ---------------------------------------------------------------------------
const geometry = new THREE.BufferGeometry();
// shared by both materials so the point-size slider drives either one
const uPointSize = { value: 2.0 };
const material = new THREE.ShaderMaterial({
  uniforms: {
    valueMin: { value: 0.0 },
    valueMax: { value: 255.0 },
    pointSize: uPointSize,
  },
  vertexShader: `
    attribute float value;
    uniform float valueMin;
    uniform float valueMax;
    uniform float pointSize;
    varying float vT;
    void main() {
      vT = clamp((value - valueMin) / max(valueMax - valueMin, 1e-6), 0.0, 1.0);
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = pointSize;
    }
  `,
  fragmentShader: `
    varying float vT;
    void main() {
      vec3 lo = vec3(0.05, 0.25, 1.0);
      vec3 mid = vec3(0.0, 1.0, 0.45);
      vec3 hi = vec3(1.0, 0.2, 0.05);
      vec3 c = vT < 0.5 ? mix(lo, mid, vT * 2.0) : mix(mid, hi, (vT - 0.5) * 2.0);
      gl_FragColor = vec4(c, 1.0);
    }
  `,
});
const points = new THREE.Points(geometry, material);
scene.add(points);

// True-color material for PCD files with an rgb/rgba field: the color column is
// a separate 3-float attribute, never packed into the scalar `value` channel
// (a packed uint32 reinterpreted as float is NaN and would break the ramp).
const materialRgb = new THREE.ShaderMaterial({
  uniforms: {
    pointSize: uPointSize,
  },
  vertexShader: `
    attribute vec3 pcdColor;
    uniform float pointSize;
    varying vec3 vRgb;
    void main() {
      vRgb = pcdColor;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = pointSize;
    }
  `,
  fragmentShader: `
    varying vec3 vRgb;
    void main() {
      gl_FragColor = vec4(vRgb / 255.0, 1.0);
    }
  `,
});

// ---------------------------------------------------------------------------
// multi-lidar stream layers
// Every stream key (lidar ip, or 'file' for a replay) owns one Points object
// with its own material/range uniforms, so several lidars can be shown in the
// same scene. Their raw coordinates all share the same origin for now; adding
// an extrinsic later only means setting layer.pts.matrix here.
// The PCD file mode below keeps using the single `points` object: a loaded PCD
// file owns the view and hides every stream layer.
// ---------------------------------------------------------------------------
const streamLayers = new Map();  // key -> layer
const imuByKey = new Map();      // key -> { accel, gyro }
const sessionLabels = new Map(); // key -> display label (alias / model / file name)
let primaryKey = null;           // layer that owns the HUD / IMU / point detail
let legendAt = 0;                // last legend refresh (stats are throttled)

// ---------------------------------------------------------------------------
// extrinsic transform (per lidar, display only)
// Stored on the lidar record as `extrinsic: { enabled, matrix }` (row-major
// 4x4, same convention as the calibration window: p_out = R * p_in + t).
// A transformed layer moves as a whole; picking / measuring must therefore
// go through the same matrix (see entryMatrix() below).
// ---------------------------------------------------------------------------
const CM = window.CalibMath;
const EXTRIN_IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const extrinByIp = new Map();    // ip -> { enabled, matrix: number[16] }
let extrinFile = null;           // replay layer ("file"): live only, never saved
let lidarRecords = [];           // last list.get() snapshot (panel rows)
const _exV = new THREE.Vector3();

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function makeStreamMaterial(colorHex) {
  return new THREE.ShaderMaterial({
    uniforms: {
      valueMin: { value: 0.0 },
      valueMax: { value: 255.0 },
      pointSize: uPointSize,
    },
    vertexShader: `
      attribute float value;
      uniform float valueMin;
      uniform float valueMax;
      uniform float pointSize;
      varying float vT;
      void main() {
        vT = clamp((value - valueMin) / max(valueMax - valueMin, 1e-6), 0.0, 1.0);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = pointSize;
      }
    `,
    fragmentShader: `
      varying float vT;
      void main() {
        vec3 lo = vec3(0.05, 0.25, 1.0);
        vec3 mid = vec3(0.0, 1.0, 0.45);
        vec3 hi = vec3(1.0, 0.2, 0.05);
        vec3 c = vT < 0.5 ? mix(lo, mid, vT * 2.0) : mix(mid, hi, (vT - 0.5) * 2.0);
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
}

function getStreamLayer(key) {
  let l = streamLayers.get(key);
  if (l) return l;
  const geom = new THREE.BufferGeometry();
  const mat = makeStreamMaterial();
  const pts = new THREE.Points(geom, mat);
  pts.frustumCulled = false;  // per-frame buffers change size constantly
  scene.add(pts);
  l = {
    key, geom, mat, pts,
    data: null, count: 0, index: 0,
    visible: true, label: sessionLabels.get(key) || key, fps: 0, arrivals: [],
    extrinM: null,   // THREE.Matrix4 when a transform is applied, else null
  };
  streamLayers.set(key, l);
  if (!primaryKey) primaryKey = key;
  applyExtrin(l);
  renderLegend();
  return l;
}

function removeStreamLayer(key) {
  const l = streamLayers.get(key);
  if (!l) return;
  scene.remove(l.pts);
  l.geom.dispose();
  l.mat.dispose();
  streamLayers.delete(key);
  imuByKey.delete(key);
  if (primaryKey === key) primaryKey = streamLayers.keys().next().value || null;
  syncPrimary();
  renderLegend();
}

function clearStreamLayers() {
  for (const key of [...streamLayers.keys()]) removeStreamLayer(key);
}

function legendLabelFor(key) {
  const l = streamLayers.get(key);
  return l ? (l.label || l.key) : key;
}

// Active sessions come from the main process, which knows the display label
// (lidar alias/model, or the replay file name). A layer whose session vanished
// (stopped test) is dropped here; the last frames of a stopped test must not
// linger as a ghost cloud in a multi-lidar view.
window.api.viewer.onSessions((list) => {
  const seen = new Set();
  for (const s of list || []) {
    if (!s || !s.key) continue;
    seen.add(s.key);
    sessionLabels.set(s.key, s.label || s.key);
    const l = streamLayers.get(s.key);
    if (l) l.label = s.label || s.key;  // layer itself is created by its first frame
  }
  for (const key of [...streamLayers.keys()]) {
    if (!seen.has(key)) removeStreamLayer(key);
  }
  // a new replay file (or none) drops the previous temporary transform
  if (!seen.has('file')) extrinFile = null;
  const mask = document.getElementById('extrin-mask');
  if (mask && !mask.classList.contains('hidden')) renderExtrinPanel();
  // the replay layer is only listed while a replay is running; drop a stale bar
  if (!seen.has('file') && replayTotal && sourceMode !== 'pcd') setReplayBar(false, 0);
  renderLegend();
});

function setStreamLayersVisible(on) {
  for (const l of streamLayers.values()) l.pts.visible = on && l.visible;
}

function applyStreamFrame(layer, f32, index, count) {
  const firstData = !layer.data;
  const interleaved = new THREE.InterleavedBuffer(f32, 4);
  interleaved.setUsage(THREE.DynamicDrawUsage);
  layer.geom.setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0));
  layer.geom.setAttribute('value', new THREE.InterleavedBufferAttribute(interleaved, 1, 3));
  layer.geom.setDrawRange(0, count);
  layer.geom.computeBoundingSphere();
  layer.data = f32;
  layer.count = count;
  layer.index = index;
  applyNormalization(f32, count, layer.mat, COLOR_FIELDS);
  // the layer was announced before its first frame; refresh the row so the
  // point count shows up immediately (throttling starts after this)
  if (firstData) renderLegend();

  // fps over the last N arrivals: N samples span N-1 intervals (same rule as
  // the native rate calculation)
  const now = performance.now();
  layer.arrivals.push(now);
  if (layer.arrivals.length > 20) layer.arrivals.shift();
  if (layer.arrivals.length >= 2) {
    const span = (layer.arrivals[layer.arrivals.length - 1] - layer.arrivals[0]) / 1000;
    layer.fps = span > 0 ? (layer.arrivals.length - 1) / span : 0;
  }
}

// HUD + IMU view follow the primary layer (the one clicked in the legend).
// While a PCD file owns the view its frame data must stay untouched (a stream
// session ending mid-PCD must not swap the picking source underneath it).
function syncPrimary() {
  if (sourceMode === 'pcd') return;
  const l = streamLayers.get(primaryKey);
  lastFrameData = l ? l.data : null;
  lastPointCount = l ? l.count : 0;
  lastFrameIndex = l ? l.index : 0;
  frameEl.textContent = l ? String(l.index) : '-';
  pointsEl.textContent = l ? l.count.toLocaleString('en-US') : '-';
  imu = imuByKey.get(primaryKey) || null;
  updateImuReadout();
}

function renderLegend() {
  const el = document.getElementById('cloud-legend');
  if (!el) return;
  if (sourceMode === 'pcd' || streamLayers.size === 0) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  el.classList.remove('hidden');
  const rows = [...streamLayers.values()].map((l) => {
    const active = l.key === primaryKey ? ' active' : '';
    const stats = l.fps > 0
      ? `${l.fps.toFixed(1)} Hz · ${l.count.toLocaleString('en-US')}`
      : (l.count ? l.count.toLocaleString('en-US') : '');
    return `<div class="legend-row${active}" data-key="${escHtml(l.key)}">
      <input type="checkbox" ${l.visible ? 'checked' : ''} title="${escHtml(t('viewer.showLayer'))}" />
      <span class="legend-dot"></span>
      <span class="legend-name">${escHtml(l.label)}</span>
      ${l.extrinM ? `<span class="legend-extrin" title="${escHtml(t('extrin.legend'))}">T</span>` : ''}
      <span class="legend-stats">${stats}</span>
    </div>`;
  }).join('');
  el.innerHTML = rows;
  el.querySelectorAll('.legend-row').forEach((row) => {
    const key = row.dataset.key;
    const chk = row.querySelector('input');
    chk.addEventListener('change', () => {
      const l = streamLayers.get(key);
      if (!l) return;
      l.visible = chk.checked;
      l.pts.visible = chk.checked;
    });
    row.addEventListener('click', (e) => {
      if (e.target === chk) return;  // the checkbox has its own handler
      primaryKey = key;
      syncPrimary();
      renderLegend();
    });
  });
}

// ---------------------------------------------------------------------------
// extrinsic transform helpers
// ---------------------------------------------------------------------------
function validExtrinMatrix(m) {
  return Array.isArray(m) && m.length === 16 && m.every((v) => Number.isFinite(v));
}

function extrinEntryFor(key) {
  return key === 'file' ? extrinFile : (extrinByIp.get(key) || null);
}

function extrinMatrixFor(key) {
  const e = extrinEntryFor(key);
  if (!e || !e.enabled || !validExtrinMatrix(e.matrix)) return null;
  // an identity matrix is the same as "off": skip the per-point multiply and
  // the legend badge
  for (let i = 0; i < 16; i++) {
    if (Math.abs(e.matrix[i] - EXTRIN_IDENTITY[i]) > 1e-12) return e.matrix;
  }
  return null;
}

function applyExtrin(layer) {
  const m = extrinMatrixFor(layer.key);
  layer.pts.matrixAutoUpdate = false;
  if (m) {
    layer.pts.matrix.set(...m);      // Matrix4.set() takes row-major values
    layer.extrinM = layer.pts.matrix;
  } else {
    layer.pts.matrix.identity();
    layer.extrinM = null;
  }
  layer.pts.matrixWorldNeedsUpdate = true;
}

function applyExtrinKey(key) {
  const l = streamLayers.get(key);
  if (l) {
    applyExtrin(l);
    renderLegend();
  }
}

function entryMatrix(entry) {
  if (!entry || entry.key === '__pcd') return null;
  const l = streamLayers.get(entry.key);
  return l ? l.extrinM : null;
}

// world-space (display) coordinates of a raw frame point, honouring the layer
// transform; used by the selection overlay, the point table and the marker
function displayXYZ(m, x, y, z) {
  if (!m) return [x, y, z];
  _exV.set(x, y, z).applyMatrix4(m);
  return [_exV.x, _exV.y, _exV.z];
}

function fmtMatrixText(m) {
  const rows = [];
  for (let r = 0; r < 4; r++) {
    rows.push(m.slice(r * 4, r * 4 + 4).map((v) => Number(v).toFixed(6)).join('  '));
  }
  return rows.join('\n');
}

function parseMatrixText(text) {
  const nums = String(text).match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g);
  if (!nums) return null;
  const a = nums.map(Number);
  let m = null;
  if (a.length === 16) {
    m = a;
  } else if (a.length === 12) {   // 3x4: append the homogeneous row
    m = a.concat([0, 0, 0, 1]);
  }
  if (!m || !validExtrinMatrix(m) || !CM.isMat4RowMajor(m)) return null;
  return m;
}

// ---------------------------------------------------------------------------
// extrinsic panel (one card per lidar, plus the replay layer)
// ---------------------------------------------------------------------------
const extrinMask = document.getElementById('extrin-mask');
const extrinBody = document.getElementById('extrin-body');
const extrinStatusEl = document.getElementById('extrin-status');
const extrinBtn = document.getElementById('btn-extrin');

function setExtrinStatus(text, isError) {
  extrinStatusEl.textContent = text || '';
  extrinStatusEl.classList.toggle('error', !!isError);
}

async function refreshLidars(force) {
  let list;
  try {
    list = await window.api.list.get();
  } catch (e) {
    return;   // keep the in-memory config if the IPC failed
  }
  lidarRecords = list;
  const seen = new Set();
  for (const rec of list) {
    seen.add(rec.ip);
    const ex = rec.extrinsic;
    if (force || !extrinByIp.has(rec.ip)) {
      extrinByIp.set(rec.ip, {
        enabled: !!(ex && ex.enabled),
        matrix: ex && validExtrinMatrix(ex.matrix) ? ex.matrix.slice() : EXTRIN_IDENTITY.slice(),
      });
    }
  }
  for (const ip of [...extrinByIp.keys()]) {
    if (!seen.has(ip)) extrinByIp.delete(ip);
  }
  for (const l of streamLayers.values()) applyExtrin(l);
  renderLegend();
}

function extrinField(label, axis, value, unit) {
  return `<label class="extrin-field">${label}` +
    `<input class="ex-num" data-axis="${axis}" type="number" step="0.001" value="${value}" />` +
    `${unit}</label>`;
}

function extrinCardHtml(key, name, ipText, online, isFile) {
  const e = extrinEntryFor(key);
  const enabled = !!(e && e.enabled);
  const m = e && validExtrinMatrix(e.matrix) ? e.matrix : EXTRIN_IDENTITY;
  const t3 = [m[3], m[7], m[11]];
  const rpy = CM.matToRpy(CM.mat4ToRt(m).R);
  const state = isFile
    ? `<span class="extrin-note">${escHtml(t('extrin.replayNoSave'))}</span>`
    : `<span class="extrin-state ${online ? 'online' : 'offline'}">` +
      `${escHtml(online ? t('extrin.online') : t('extrin.offline'))}</span>`;
  return `<div class="extrin-card" data-key="${escHtml(key)}">
    <div class="extrin-head">
      <span class="extrin-name" title="${escHtml(ipText)}">${escHtml(name)} ` +
        `<span class="extrin-ip">· ${escHtml(ipText)}</span></span>
      ${state}
      <label class="extrin-enable"><input type="checkbox" class="ex-enabled"` +
        `${enabled ? ' checked' : ''} />${escHtml(t('extrin.enabled'))}</label>
    </div>
    <div class="extrin-grid">
      ${extrinField('X', 0, t3[0].toFixed(3), 'm')}
      ${extrinField('Y', 1, t3[1].toFixed(3), 'm')}
      ${extrinField('Z', 2, t3[2].toFixed(3), 'm')}
      ${extrinField('R', 3, rpy[0].toFixed(3), '°')}
      ${extrinField('P', 4, rpy[1].toFixed(3), '°')}
      ${extrinField('Y', 5, rpy[2].toFixed(3), '°')}
    </div>
    <details class="extrin-matrix-box">
      <summary>${escHtml(t('extrin.matrix'))}</summary>
      <textarea class="extrin-matrix" spellcheck="false">${fmtMatrixText(m)}</textarea>
    </details>
    <div class="extrin-actions"><button class="ex-reset">${escHtml(t('extrin.reset'))}</button></div>
  </div>`;
}

function renderExtrinPanel() {
  if (extrinMask.classList.contains('hidden')) return;
  const cards = [];
  for (const rec of lidarRecords) {
    const online = streamLayers.has(rec.ip);
    const name = rec.alias || rec.model || rec.ip;
    cards.push(extrinCardHtml(rec.ip, name, rec.ip, online, false));
  }
  if (streamLayers.has('file')) {
    cards.push(extrinCardHtml('file', sessionLabels.get('file') || 'file',
      sessionLabels.get('file') || 'file', false, true));
  }
  extrinBody.innerHTML = cards.length
    ? cards.join('')
    : `<div class="extrin-empty">${escHtml(t('extrin.empty'))}</div>`;
}

function cardKey(card) { return card.dataset.key; }

// xyz/rpy inputs -> row-major matrix; null when any field is not a number
function matrixFromCard(card) {
  const vals = [...card.querySelectorAll('.ex-num')].map((i) => parseFloat(i.value));
  if (vals.length !== 6 || vals.some((v) => !Number.isFinite(v))) return null;
  return CM.rtToMat4(CM.rpyToMat([vals[3], vals[4], vals[5]]), [vals[0], vals[1], vals[2]]);
}

function storeCardMatrix(key, m) {
  let e = extrinEntryFor(key);
  if (!e) {
    e = { enabled: true, matrix: m };
    if (key === 'file') extrinFile = e;
    else extrinByIp.set(key, e);
  }
  e.matrix = m;
  e.enabled = true;
  applyExtrinKey(key);
}

function writeCardFields(card, m) {
  const t3 = [m[3], m[7], m[11]];
  const rpy = CM.matToRpy(CM.mat4ToRt(m).R);
  const nums = card.querySelectorAll('.ex-num');
  const vals = [...t3, ...rpy];
  nums.forEach((inp, i) => { inp.value = Number(vals[i]).toFixed(3); inp.classList.remove('bad'); });
  const ta = card.querySelector('.extrin-matrix');
  ta.value = fmtMatrixText(m);
  ta.classList.remove('bad');
}

async function persistExtrin(key) {
  if (key === 'file') {
    setExtrinStatus(t('extrin.replayNoSave'));
    return;
  }
  const e = extrinByIp.get(key);
  if (!e) return;
  try {
    await window.api.list.update(key, {
      extrinsic: { enabled: e.enabled, matrix: e.matrix.slice() },
    });
    const rec = lidarRecords.find((r) => r.ip === key);
    if (rec) rec.extrinsic = { enabled: e.enabled, matrix: e.matrix.slice() };
    setExtrinStatus(t('extrin.saved'));
  } catch (err) {
    setExtrinStatus(t('extrin.saveFail', { err: err && err.message ? err.message : String(err) }), true);
  }
}

async function openExtrinPanel() {
  if (sourceMode === 'pcd') return;
  extrinMask.classList.remove('hidden');
  setExtrinStatus('');
  await refreshLidars(true);   // pick up edits made elsewhere / after restart
  renderExtrinPanel();
}

function closeExtrinPanel() {
  extrinMask.classList.add('hidden');
}

extrinBtn.addEventListener('click', () => {
  if (sourceMode === 'pcd') {
    setExtrinStatus(t('extrin.pcdDisabled'), true);
    return;
  }
  openExtrinPanel();
});
document.getElementById('extrin-close').addEventListener('click', closeExtrinPanel);
extrinMask.addEventListener('click', (e) => {
  if (e.target === extrinMask) closeExtrinPanel();
});

// live preview while typing, persist on change (blur / Enter)
extrinBody.addEventListener('input', (e) => {
  const card = e.target.closest('.extrin-card');
  if (!card || !e.target.classList.contains('ex-num')) return;
  const m = matrixFromCard(card);
  if (!m) {
    e.target.classList.add('bad');
    return;
  }
  card.querySelectorAll('.ex-num.bad').forEach((i) => i.classList.remove('bad'));
  storeCardMatrix(cardKey(card), m);
  card.querySelector('.ex-enabled').checked = true;
  card.querySelector('.extrin-matrix').value = fmtMatrixText(m);
});
extrinBody.addEventListener('change', (e) => {
  const card = e.target.closest('.extrin-card');
  if (!card) return;
  const key = cardKey(card);
  if (e.target.classList.contains('ex-num')) {
    const m = matrixFromCard(card);
    if (m) persistExtrin(key);
    return;
  }
  if (e.target.classList.contains('extrin-matrix')) {
    const m = parseMatrixText(e.target.value);
    if (!m) {
      e.target.classList.add('bad');
      setExtrinStatus(t('extrin.invalid'), true);
      return;
    }
    e.target.classList.remove('bad');
    storeCardMatrix(key, m);
    card.querySelector('.ex-enabled').checked = true;
    writeCardFields(card, m);
    persistExtrin(key);
    return;
  }
  if (e.target.classList.contains('ex-enabled')) {
    const enabled = e.target.checked;
    let entry = extrinEntryFor(key);
    if (!entry) {
      entry = { enabled, matrix: EXTRIN_IDENTITY.slice() };
      if (key === 'file') extrinFile = entry;
      else extrinByIp.set(key, entry);
    } else {
      entry.enabled = enabled;
    }
    applyExtrinKey(key);
    persistExtrin(key);
    return;
  }
});
extrinBody.addEventListener('click', (e) => {
  if (!e.target.classList.contains('ex-reset')) return;
  const card = e.target.closest('.extrin-card');
  if (!card) return;
  const key = cardKey(card);
  storeCardMatrix(key, EXTRIN_IDENTITY.slice());
  card.querySelector('.ex-enabled').checked = true;
  writeCardFields(card, EXTRIN_IDENTITY);
  persistExtrin(key);
});

// ---------------------------------------------------------------------------
// display filter panel (per-field [min,max] ranges, AND-combined)
// ---------------------------------------------------------------------------
// The filtering itself happens at the data source: stream frames are compacted
// in the native packing loop (api.viewer.setFilters, global like the color
// field), PCD frames in the worker / main process (api.pcd.setFilters). The
// viewer only owns the panel state; it is session-scoped (never persisted) and
// reset whenever the data source changes (stream <-> PCD, another PCD file).
const filterPanel = document.getElementById('filter-panel');
const filterBody = document.getElementById('filter-body');
const filterStatusEl = document.getElementById('filter-status');
const filterBtn = document.getElementById('btn-filter');

// field -> { enabled, lo, hi, defLo, defHi }; lo/hi are the last VALID values,
// def* the current data range (empty/invalid input snaps back to it)
let filterRows = new Map();
let filterTimer = null;       // input debounce (~200 ms)
let filterRanges = null;      // stream mode: last native per-field range query
let filterPcdRangesSig = null;  // last rendered PCD running-ranges signature

function filterFields() {
  return sourceMode === 'pcd'
    ? (pcdFields || []).filter((f) => f.id !== 'rgb')
    : COLOR_FIELDS;
}

function setFilterStatus(text, isError) {
  filterStatusEl.textContent = text || '';
  filterStatusEl.classList.toggle('error', !!isError);
}

function fmtFilterNum(v) {
  if (!Number.isFinite(v)) return '0';
  return Number.isInteger(v) ? String(v) : String(parseFloat(v.toFixed(3)));
}

// Current data range of one field: PCD = whole-file / running ranges from the
// meta; stream = the on-demand native scan of the latest forwarded frame
// (intensity keeps its fixed 0-255 display range). null = unknown (no frame).
function filterDefaultRange(field) {
  if (sourceMode === 'pcd') {
    const r = pcdMeta && pcdMeta.fieldRanges && pcdMeta.fieldRanges[field];
    return r && Number.isFinite(r[0]) && Number.isFinite(r[1]) ? [r[0], r[1]] : null;
  }
  const def = COLOR_FIELDS.find((f) => f.id === field);
  if (def && def.fixed) return def.fixed.slice();
  const r = filterRanges && filterRanges[field];
  return r ? [r[0], r[1]] : null;
}

// one-shot native query: per-field [min,max] of the primary session's latest
// frame (ALL points, before filtering). null result = no frame forwarded yet.
async function queryStreamRanges() {
  if (sourceMode === 'pcd') return;
  const key = primaryKey || (streamLayers.has('file') ? 'file' : null);
  filterRanges = null;
  if (!key) return;
  try {
    const arr = await window.api.viewer.getFieldRanges(key);
    if (Array.isArray(arr)) {
      filterRanges = {};
      for (const r of arr) filterRanges[r.field] = [r.min, r.max];
    }
  } catch (e) {
    console.warn('getFieldRanges failed:', e && e.message);
  }
}

function renderFilterPanel() {
  if (filterPanel.classList.contains('hidden')) return;
  const fields = filterFields();
  // keep existing rows: user values survive a re-render (language switch etc.)
  const seen = new Set();
  for (const f of fields) {
    seen.add(f.id);
    if (!filterRows.has(f.id)) {
      const r = filterDefaultRange(f.id) || [0, 0];
      filterRows.set(f.id, { enabled: false, lo: r[0], hi: r[1], defLo: r[0], defHi: r[1] });
    }
  }
  for (const k of [...filterRows.keys()]) if (!seen.has(k)) filterRows.delete(k);
  const rows = [];
  for (const f of fields) {
    const r = filterRows.get(f.id);
    const def = filterDefaultRange(f.id);
    if (def) { r.defLo = def[0]; r.defHi = def[1]; }
    const hint = def
      ? t('filter.range', { lo: fmtFilterNum(def[0]), hi: fmtFilterNum(def[1]) })
      : t('filter.noData');
    rows.push(`<div class="fp-row" data-field="${escHtml(f.id)}" title="${escHtml(hint)}">` +
      `<input type="checkbox" class="fp-on"${r.enabled ? ' checked' : ''} />` +
      `<span class="fp-name">${escHtml(f.id)}</span>` +
      `<input class="fp-num fp-lo" type="number" step="any" value="${fmtFilterNum(r.lo)}"` +
        `${r.enabled ? '' : ' disabled'} title="${escHtml(t('filter.min'))}" />` +
      `<span class="fp-sep">~</span>` +
      `<input class="fp-num fp-hi" type="number" step="any" value="${fmtFilterNum(r.hi)}"` +
        `${r.enabled ? '' : ' disabled'} title="${escHtml(t('filter.max'))}" />` +
      `<button class="fp-reset" title="${escHtml(t('filter.reset'))}">↺</button>` +
      `</div>`);
  }
  filterBody.innerHTML = rows.join('');
}

function dispatchFilters() {
  const list = [];
  for (const [field, r] of filterRows) {
    if (!r.enabled || !Number.isFinite(r.lo) || !Number.isFinite(r.hi)) continue;
    list.push({ field, lo: Math.min(r.lo, r.hi), hi: Math.max(r.lo, r.hi) });
  }
  const fail = (err) => setFilterStatus(String((err && err.message) || err), true);
  if (sourceMode === 'pcd') {
    // the shown frame is about to be re-compacted (even while paused): old
    // compacted indices would highlight / resolve the WRONG points afterwards
    clearSelection();
    clearMeasure();
    window.api.pcd.setFilters(list).catch(fail);
  } else {
    // stream: while paused no new frame arrives, so the selection stays valid
    // on the frozen frame; resume already clears it (togglePause)
    window.api.viewer.setFilters(list).catch(fail);
  }
}

function scheduleFilterDispatch() {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => { filterTimer = null; dispatchFilters(); }, 200);
}

async function refreshFilterDefaults() {
  if (sourceMode !== 'pcd') await queryStreamRanges();
  const have = sourceMode === 'pcd'
    ? !!(pcdMeta && pcdMeta.fieldRanges)
    : !!filterRanges;
  setFilterStatus(have ? '' : t('filter.noData'));
}

async function openFilterPanel() {
  filterPanel.classList.remove('hidden');
  filterBtn.classList.add('active');
  await refreshFilterDefaults();
  renderFilterPanel();
}

function closeFilterPanel() {
  filterPanel.classList.add('hidden');
  filterBtn.classList.remove('active');
}

// Source changed (stream <-> PCD / another PCD file): drop all filter state.
// The data side is already unfiltered: main clears the native stream filters
// on PCD load and every fresh pcdState starts with filters: [].
function resetFilterPanel() {
  clearTimeout(filterTimer);
  filterTimer = null;
  filterRows.clear();
  filterRanges = null;
  filterPcdRangesSig = null;
  if (!filterPanel.classList.contains('hidden')) {
    refreshFilterDefaults().then(() => renderFilterPanel());
  }
}

filterBtn.addEventListener('click', () => {
  if (filterPanel.classList.contains('hidden')) openFilterPanel();
  else closeFilterPanel();
});
document.getElementById('filter-close').addEventListener('click', closeFilterPanel);

// checkbox / committed input (blur or Enter): apply immediately
filterBody.addEventListener('change', (e) => {
  const row = e.target.closest('.fp-row');
  if (!row) return;
  const r = filterRows.get(row.dataset.field);
  if (!r) return;
  // a pending debounce dispatch is superseded by this immediate one
  clearTimeout(filterTimer);
  filterTimer = null;
  if (e.target.classList.contains('fp-on')) {
    r.enabled = e.target.checked;
    if (r.enabled) {
      // enabling seeds the inputs with the current data range (= show all)
      const def = filterDefaultRange(row.dataset.field) || [r.defLo, r.defHi];
      r.lo = def[0]; r.hi = def[1];
      r.defLo = def[0]; r.defHi = def[1];
    }
    renderFilterPanel();   // enable/disable the range inputs
    dispatchFilters();
    return;
  }
  if (e.target.classList.contains('fp-num')) {
    const isLo = e.target.classList.contains('fp-lo');
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v)) {
      e.target.classList.remove('bad');
      if (isLo) r.lo = v; else r.hi = v;
    } else {
      // empty / invalid snaps back to the data-range default (never blank)
      const def = isLo ? r.defLo : r.defHi;
      e.target.value = fmtFilterNum(def);
      e.target.classList.remove('bad');
      if (isLo) r.lo = def; else r.hi = def;
    }
    dispatchFilters();
  }
});

// typing: live preview with a ~200 ms debounce; invalid values are marked and
// simply not dispatched (the change handler snaps them back on blur/Enter)
filterBody.addEventListener('input', (e) => {
  const row = e.target.closest('.fp-row');
  if (!row || !e.target.classList.contains('fp-num')) return;
  const r = filterRows.get(row.dataset.field);
  if (!r) return;
  const v = parseFloat(e.target.value);
  if (!Number.isFinite(v)) { e.target.classList.add('bad'); return; }
  e.target.classList.remove('bad');
  if (e.target.classList.contains('fp-lo')) r.lo = v; else r.hi = v;
  scheduleFilterDispatch();
});

// per-row reset: re-query the live data range (it moves while streaming) and
// refill, keeping the enabled state - "back to show-all, then narrow again"
filterBody.addEventListener('click', async (e) => {
  if (!e.target.classList.contains('fp-reset')) return;
  const row = e.target.closest('.fp-row');
  if (!row) return;
  const r = filterRows.get(row.dataset.field);
  if (!r) return;
  if (sourceMode !== 'pcd') await queryStreamRanges();
  const def = filterDefaultRange(row.dataset.field) || [0, 0];
  r.lo = def[0]; r.hi = def[1];
  r.defLo = def[0]; r.defHi = def[1];
  renderFilterPanel();
  dispatchFilters();
});

// entries the picking code may test: every visible stream layer, or the PCD
// file if one is loaded
function pickableLayers() {
  if (sourceMode === 'pcd') {
    return lastFrameData
      ? [{ key: '__pcd', data: lastFrameData, count: lastPointCount, index: lastFrameIndex, matrix: null }]
      : [];
  }
  return [...streamLayers.values()]
    .filter((l) => l.visible && l.data && l.count > 0)
    .map((l) => ({ key: l.key, data: l.data, count: l.count, index: l.index, matrix: l.extrinM }));
}

function entryData(entry) {
  if (entry.key === '__pcd') return lastFrameData;
  const l = streamLayers.get(entry.key);
  return l ? l.data : null;
}

function entryLayerIndex(entry) {
  if (entry.key === '__pcd') return lastFrameIndex;
  const l = streamLayers.get(entry.key);
  return l ? l.index : 0;
}

const markerGeom = new THREE.BufferGeometry();
markerGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0]), 3));
const marker = new THREE.Points(
  markerGeom,
  new THREE.PointsMaterial({ color: 0xff3030, size: 5, sizeAttenuation: false, depthTest: false, transparent: true })
);
marker.renderOrder = 999;
marker.visible = false;
// its single vertex is moved by setMarkerPosition(), but three.js caches the
// bounding sphere from the FIRST render position - with culling on, the dot is
// discarded as soon as that stale position drops out of the frustum (the
// "disappears when I get close" bug). One point is not worth culling anyway.
marker.frustumCulled = false;
scene.add(marker);

function setMarkerPosition(x, y, z) {
  const attr = markerGeom.getAttribute('position');
  attr.setXYZ(0, x, y, z);
  attr.needsUpdate = true;
  marker.visible = true;
}

// overlay Points for the box-selected point set (highlighted). depthTest off so
// the highlight stays visible when the camera is inside the cloud (otherwise
// nearer points hide it), depthWrite off so it never occludes other overlays.
// renderOrder 999 is REQUIRED: stream-layer materials are created at runtime
// (first frame), so their material.id is larger than this init-time material;
// three.js sorts opaque objects by renderOrder then material.id, and without
// it the highlight draws FIRST and the cloud points paint over it (only a
// ~0.5px yellow rim survived). Same pattern as marker / measure overlays.
const selGeometry = new THREE.BufferGeometry();
const selPoints = new THREE.Points(
  selGeometry,
  new THREE.PointsMaterial({ color: 0xffdd55, size: 4, sizeAttenuation: false, depthTest: false, depthWrite: false })
);
selPoints.visible = false;
selPoints.frustumCulled = false;  // re-selected sets must never be culled by a stale sphere
selPoints.renderOrder = 999;
scene.add(selPoints);

let firstFrame = true;
let isPaused = false;
let lastFrameData = null;   // Float32Array view of the latest frame [x,y,z,i]*N
let lastFrameIndex = 0;
let lastPointCount = 0;

// 'stream' = live/replayed lidar frames from the native layer, 'pcd' = a static
// cloud parsed from a local file (src/pcd.js). The PCD file owns the view until
// it is closed: stream frames are suppressed in the main process meanwhile.
let sourceMode = 'stream';
let pcdMeta = null;         // last pcd-meta payload
let pcdMulti = false;       // frame_id runs > 1 => 10 Hz replay with a seek bar
let pcdFrameIdx = 0;        // frame currently shown (used by the decimation HUD)
let pcdPaused = false;      // replay paused (independent of the stream pause)
let pcdFitPending = false;  // fit the camera on the next PCD cloud only
let streamColor = 'intensity';  // color field to restore when leaving PCD mode

// Shared by the stream and PCD paths. rgbF32 is null for the scalar ramp; for a
// PCD with an rgb field it is a 3-float-per-point 0..255 column.
function applyCloud(f32, pointCount, rgbF32) {
  const interleaved = new THREE.InterleavedBuffer(f32, 4);
  interleaved.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0));
  geometry.setAttribute('value', new THREE.InterleavedBufferAttribute(interleaved, 1, 3));
  if (rgbF32) {
    geometry.setAttribute('pcdColor', new THREE.BufferAttribute(rgbF32, 3));
  } else if (geometry.getAttribute('pcdColor')) {
    geometry.deleteAttribute('pcdColor');
  }
  points.material = rgbF32 ? materialRgb : material;
  geometry.setDrawRange(0, pointCount);
  geometry.computeBoundingSphere();

  if (!rgbF32) applyNormalization(f32, pointCount);

  lastFrameData = f32;
  lastPointCount = pointCount;
}

function onCloudFrame(key, buf, index, pointCount, replayPos, frameCount) {
  if (sourceMode === 'pcd') return;  // a loaded file owns the view
  // Buffer -> Float32Array view [x,y,z,value] * pointCount (value = the selected
  // coloring field, filled by the native layer; see COLOR_FIELDS below)
  const f32 = new Float32Array(buf.buffer, buf.byteOffset, pointCount * 4);
  const layer = getStreamLayer(key);
  applyStreamFrame(layer, f32, index, pointCount);

  // the HUD / IMU / detail follow the primary layer (click a legend row to switch)
  if (!primaryKey) primaryKey = key;
  if (key === primaryKey) syncPrimary();

  // file-replay progress bar: only the replay layer reports frameCount > 0
  if (key === 'file' && frameCount > 0) {
    setReplayBar(true, frameCount);
    updateSeekUi(replayPos);
  } else if (key === 'file' && replayTotal) {
    setReplayBar(false, 0);
  }

  const now = performance.now();
  if (now - legendAt > 1000) { legendAt = now; renderLegend(); }

  if (firstFrame) {
    firstFrame = false;
    waitingEl.style.display = 'none';
  }
}

// ---------------------------------------------------------------------------
// PCD file mode
// ---------------------------------------------------------------------------
function setPcdStatus(text, isError) {
  pcdStatusEl.textContent = text || '';
  pcdStatusEl.classList.toggle('error', !!isError);
  pcdStatusEl.classList.toggle('hidden', !text);
}

// The HUD line under the file name. A multi-frame file is decimated PER FRAME
// (src/pcd.js planSampling), so every frame can have a different 1/N and the
// line is refreshed whenever the shown frame changes.
function updatePcdStatusText() {
  if (sourceMode !== 'pcd' || !pcdMeta) return;
  const frames = pcdMeta.frames;
  if (Array.isArray(frames) && frames.length > 1) {
    const f = frames[pcdFrameIdx] || frames[0];
    if (!f || !(f.step > 1)) {
      setPcdStatus('', false);
      return;
    }
    const text = t('viewer.pcdFrameDecimated', {
      step: f.step,
      shown: f.count.toLocaleString('en-US'),
      total: (f.sourceCount || f.count).toLocaleString('en-US'),
      fileTotal: pcdMeta.sourcePoints.toLocaleString('en-US'),
    });
    setPcdStatus(text, false);
    return;
  }
  if (pcdMeta.step > 1) {
    setPcdStatus(t('viewer.pcdDecimated', {
      shown: pcdMeta.points.toLocaleString('en-US'),
      total: pcdMeta.sourcePoints.toLocaleString('en-US'),
    }), false);
  } else if (pcdMeta.frameTooMany) {
    setPcdStatus(t('viewer.pcdTooManyFrames', { max: 10000 }), false);
  } else {
    setPcdStatus('', false);
  }
}

// Drop the file mode and hand the view back to the live/replay stream.
async function exitPcdMode() {
  try { await window.api.pcd.clear(); } catch (e) { /* ignore */ }
  sourceMode = 'stream';
  pcdMeta = null;
  pcdFields = null;
  pcdMulti = false;
  pcdFrameIdx = 0;
  pcdPaused = false;
  pcdFitPending = false;
  document.body.classList.remove('pcd-mode');
  document.body.classList.remove('pcd-multi');
  document.querySelectorAll('.pcd-only').forEach((el) => el.classList.add('hidden'));
  setPcdStatus('', false);
  setReplayBar(false, 0);
  seekText.textContent = '- / -';
  // the pause button belongs to the stream again: mirror its real state
  pauseBtn.classList.toggle('paused', isPaused);
  pauseBtn.title = isPaused ? t('viewer.resume') : t('viewer.pause');
  extrinBtn.disabled = false;
  extrinBtn.removeAttribute('title');
  resetFilterPanel();   // back to the stream field list, filters cleared
  frameEl.textContent = '-';
  clearSelection();
  clearMeasure();
  geometry.setDrawRange(0, 0);
  geometry.deleteAttribute('pcdColor');
  points.material = material;
  lastFrameData = null;
  lastPointCount = 0;
  // hand the scene back to the (still running) stream layers
  setStreamLayersVisible(true);
  renderLegend();
  syncPrimary();

  // restore the stream coloring field (PCD mode never persists cfg.color)
  selColor.setOptions(COLOR_FIELDS.map((f) => ({ value: f.id, label: f.id })));
  cfg.color = fieldDefIn(COLOR_FIELDS, streamColor).id;
  selColor.value = cfg.color;
  mColor.textContent = cfg.color;
  window.api.viewer.setColorField(cfg.color)
    .catch((err) => console.warn('setColorField failed:', err && err.message));

  resetView();
  document.title = 'Point Cloud Viewer';
  waitingEl.textContent = t('viewer.waiting');
  waitingEl.style.display = '';
}

async function loadPcd(filePath) {
  if (!filePath) return;
  waitingEl.textContent = t('viewer.pcdLoading');
  waitingEl.style.display = '';
  setPcdStatus('', false);
  try {
    const res = await window.api.pcd.load(filePath);
    if (!res || !res.ok) {
      if (sourceMode === 'pcd') {
        waitingEl.style.display = 'none';   // keep the cloud that is already shown
      } else {
        waitingEl.textContent = t('viewer.waiting');
        waitingEl.style.display = '';
      }
      setPcdStatus(t('viewer.pcdFail', { err: (res && res.error) || '?' }), true);
    }
    // on success pcd-meta / pcd-cloud already arrived over their IPC channels
  } catch (e) {
    if (sourceMode === 'pcd') {
      waitingEl.style.display = 'none';
    } else {
      waitingEl.textContent = t('viewer.waiting');
      waitingEl.style.display = '';
    }
    setPcdStatus(t('viewer.pcdFail', { err: e && e.message ? e.message : String(e) }), true);
  }
}

function onPcdMeta(meta) {
  if (!meta) return;
  clearMeasure();   // another file: old frame-space points are meaningless
  if (sourceMode === 'stream') streamColor = cfg.color;
  sourceMode = 'pcd';
  pcdMeta = meta;
  pcdMulti = meta.frameCount > 1;
  pcdFrameIdx = 0;
  pcdPaused = false;
  pcdFitPending = true;
  // a loaded file owns the view: the running stream layers keep updating but
  // stay hidden until the file is closed
  setStreamLayersVisible(false);
  renderLegend();
  clearSelection();

  pcdFields = meta.fields.map((f) => ({ id: f.name, decimals: f.decimals || 0 }));
  if (meta.hasRgb) pcdFields.push({ id: 'rgb', decimals: 0 });

  document.body.classList.add('pcd-mode');
  document.body.classList.toggle('pcd-multi', pcdMulti);
  document.querySelectorAll('.pcd-only').forEach((el) => el.classList.remove('hidden'));
  setPcdStatus('', false);   // keep the (now visible) status slot empty by default
  // a PCD file has no lidar record, so the extrinsic panel does not apply
  extrinBtn.disabled = true;
  extrinBtn.title = t('extrin.pcdDisabled');
  closeExtrinPanel();
  resetFilterPanel();   // another source: the panel rebuilds with the file fields
  // .inno_pc carries a lidar model name (meta.lidarName): show it beside the
  // file name so the source device is visible at a glance
  const fileLabel = meta.lidarName ? `${meta.fileName} · ${meta.lidarName}` : meta.fileName;
  pcdFileEl.textContent = fileLabel;
  pcdFileEl.title = fileLabel;

  // multi-frame: the replay bar doubles as the frame selector
  if (pcdMulti) {
    pauseBtn.classList.remove('paused');
    pauseBtn.title = t('viewer.pause');
    frameEl.textContent = '1';
    clearSelection();
    setReplayBar(true, meta.frameCount);
    updateSeekUi(0);
  } else {
    setReplayBar(false, 0);
    seekText.textContent = '- / -';
  }

  selColor.setOptions(pcdFields.map((f) => ({ value: f.id, label: f.id })));
  // same default as the main process (pickDefaultPcdColor): intensity, then the
  // first non-axis field, then whatever comes first
  const preferred = (pcdFields.find((f) => f.id.toLowerCase() === 'intensity') ||
                     pcdFields.find((f) => !/^[xyz]$/i.test(f.id)) ||
                     pcdFields[0]).id;
  cfg.color = preferred;
  selColor.value = preferred;
  mColor.textContent = preferred;

  updatePcdStatusText();
  document.title = `Point Cloud Viewer - ${meta.fileName}`;
}

function onPcdCloud(buf, rgbBuf, pointCount, colorField, frameIndex, frameCount, ranges) {
  if (sourceMode !== 'pcd') return;
  // streaming multi-frame files send the running whole-file ranges with every
  // frame (they are only known as frames are decoded); a static file sends null
  // and keeps meta.fieldRanges
  if (ranges) pcdMeta.fieldRanges = ranges;
  // keep the filter panel's range hints / defaults fresh while the running
  // ranges grow - but only when they actually changed (they stabilize after a
  // few frames) and never rebuild it under the user's fingers
  if (ranges && !filterPanel.classList.contains('hidden') &&
      !filterBody.contains(document.activeElement)) {
    const sig = JSON.stringify(ranges);
    if (sig !== filterPcdRangesSig) {
      filterPcdRangesSig = sig;
      renderFilterPanel();
    }
  }
  // set the color field BEFORE applyCloud(): the ramp normalization reads it
  cfg.color = colorField;
  selColor.value = colorField;
  mColor.textContent = colorField;

  const f32 = new Float32Array(buf.buffer, buf.byteOffset, pointCount * 4);
  const rgb = rgbBuf
    ? new Float32Array(rgbBuf.buffer, rgbBuf.byteOffset, pointCount * 3)
    : null;
  applyCloud(f32, pointCount, rgb);

  pointsEl.textContent = pointCount.toLocaleString('en-US');
  waitingEl.style.display = 'none';

  pcdFrameIdx = frameIndex || 0;
  if (pcdMulti) {
    frameEl.textContent = String(frameIndex + 1);
    updateSeekUi(frameIndex);
  }
  updatePcdStatusText();

  if (pcdFitPending && pcdMeta) {
    pcdFitPending = false;
    fitCameraToCloud();
  }
}

// TrackballControls rotates camera.up along with the view (that is what allows
// continuous vertical rotation past the poles), so framing helpers must restore
// the preset up - otherwise reset/fit could land on an upside-down view.
function restoreCameraUp() {
  if (cfg.zForward) camera.up.set(1, 0, 0);
  else camera.up.set(0, 0, 1);
}

// Frame the CURRENT frame by its bounding sphere (applyCloud computes it).
// Coordinates are raw file values, so the target is the cloud's own center -
// not the world origin, which for a geo-referenced cloud can be km away. The
// default HOME_POS is a lidar-scale viewpoint and would be far too close for
// e.g. a 200 m city scan.
function fitCameraToCloud() {
  const sphere = geometry.boundingSphere;
  if (!sphere) return;
  const radius = Math.max(1e-3, sphere.radius);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const dist = radius / Math.sin(fov / 2) * 1.05;
  const dir = HOME_POS.clone().normalize();
  camera.position.copy(sphere.center).add(dir.multiplyScalar(dist));
  restoreCameraUp();
  controls.target.copy(sphere.center);
  camera.near = Math.max(0.01, radius / 1e4);
  camera.far = Math.max(2000, radius * 20);
  camera.updateProjectionMatrix();
  controls.update();

  // The range grid is a FIXED metric reference (400 m extent, 10 m minor /
  // 50 m major rings), exactly like the stream view: it must NOT scale with
  // the cloud. An earlier adaptive scale (radius/200) shrank the ring spacing
  // to radius/20 (0.25 m on a 10 m scan) - the rings stopped being a distance
  // reference at all. Small scans simply show the inner 10 m ring(s).
}

function resetView() {
  // PCD coordinates are raw file values: "home" re-frames the shown cloud;
  // the world origin can be far away from a geo-referenced cloud.
  if (sourceMode === 'pcd' && lastPointCount > 0 && geometry.boundingSphere) {
    fitCameraToCloud();
    return;
  }
  camera.position.copy(HOME_POS);
  restoreCameraUp();
  controls.target.set(0, 0, 0);
  camera.near = 0.1;
  camera.far = 2000;
  camera.updateProjectionMatrix();
  controls.update();
}

// ---------------------------------------------------------------------------
// ui
// ---------------------------------------------------------------------------
document.getElementById('btn-reset').addEventListener('click', () => resetView());

// fullscreen toggle: same action as the F11 shortcut (window-level fullscreen,
// handled by the main process)
document.getElementById('btn-fullscreen').addEventListener('click', () => {
  window.api.viewer.toggleFullscreen();
});

// PCD file: drag & drop onto the cloud only (no toolbar button - the intended
// entry point is dropping a .pcd onto the tool window, see app.js).
document.getElementById('btn-pcd-clear').addEventListener('click', exitPcdMode);
window.FileDrop.bind(wrap, loadPcd, () => setPcdStatus(t('viewer.pcdDropFail'), true));
// data file (.pcap): replay is not available in the web viewer - the shim
// shows a "not supported" toast. FileDrop consults window.ReplayDrop before
// treating a drop as a PCD.
window.ReplayDrop = {
  matches: (p) => /\.pcap$/i.test(String(p || '')),
  load: (path) => { if (path) window.api.replay.open(path); },
  noPath: () => setPcdStatus(t('replay.dropFail'), true),
};
// two or more .pcd files dropped together belong to the calibration workbench
// (capture phase: FileDrop handles a single file on the wrap, and stops the
// event, so this must run before it)
window.addEventListener('drop', (e) => {
  const files = e.dataTransfer && e.dataTransfer.files ? [...e.dataTransfer.files] : [];
  const pcds = files.filter((f) => /\.pcd$/i.test(f.name || ''));
  if (pcds.length < 2) return;
  e.preventDefault();
  e.stopPropagation();
  const paths = pcds.map((f) => window.api.file.path(f)).filter(Boolean);
  if (paths.length > 0) {
    window.api.calib.open(paths);
  } else {
    setPcdStatus(t('viewer.pcdDropFail'), true);
  }
}, true);
// a stray drop outside the cloud must never navigate the window to file://...
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const files = e.dataTransfer && e.dataTransfer.files ? [...e.dataTransfer.files] : [];
  if (files.length === 0) return;
  const data = files.find((f) => window.ReplayDrop.matches(f.name || ''));
  if (!data) return;
  const path = window.api.file.path(data);
  if (path) window.ReplayDrop.load(path);
  else window.ReplayDrop.noPath();
});

// pause / resume (two-level: viewer freeze + driver stop/start keeps position).
// In PCD mode this drives the 10 Hz replay timer instead (multi-frame only).
const pauseBtn = document.getElementById('btn-pause');
let pausing = false;  // guard rapid toggles while the IPC round-trip is in flight
async function togglePause() {
  if (pausing) return;
  if (sourceMode === 'pcd') {
    if (!pcdMulti) return;          // static cloud: nothing to pause
    pausing = true;
    try {
      pcdPaused = !pcdPaused;
      await window.api.pcd.pause(pcdPaused);
      pauseBtn.classList.toggle('paused', pcdPaused);
      pauseBtn.title = pcdPaused ? t('viewer.resume') : t('viewer.pause');
      if (!pcdPaused) { clearSelection(); clearMeasure(); }  // resume => points move again
    } catch (e) {
      console.warn('pcd pause failed:', e && e.message);
    } finally {
      pausing = false;
    }
    return;
  }
  pausing = true;
  try {
    const paused = await window.api.viewer.togglePause();
    isPaused = paused;
    pauseBtn.classList.toggle('paused', paused);
    pauseBtn.title = paused ? t('viewer.resume') : t('viewer.pause');
    if (!paused) {
      clearSelection();  // resume => data moves again, drop the selection
      clearMeasure();    // the measured pair belonged to the frozen frame
    }
  } catch (e) {
    console.warn('togglePause failed:', e && e.message);
  } finally {
    pausing = false;
  }
}
pauseBtn.addEventListener('click', togglePause);

// ---------------------------------------------------------------------------
// file-replay progress bar: the frame count arrives with every cloud frame
// (0 = online source => the bar stays hidden). Drag = preview, release = seek
// (the native side always resumes playback after a seek).
// ---------------------------------------------------------------------------
const seekBar = document.getElementById('seek-bar');
const seekRange = document.getElementById('seek-range');
const seekText = document.getElementById('seek-text');
let replayTotal = 0;    // frames in the replayed file (0 = not a file replay)
let dragging = false;   // user holds the thumb (auto-follow paused during drag)
let lastReplayPos = 0;  // position of the last received frame

function seekTextFor(pos) {
  return `${pos + 1} / ${replayTotal}`;
}

function setReplayBar(on, total) {
  const want = !!on && total > 0;
  if (want === (replayTotal > 0) && (!want || replayTotal === total)) return;
  replayTotal = want ? total : 0;
  seekBar.classList.toggle('hidden', !want);
  document.body.classList.toggle('has-seek', want);
  measureRect = null;   // the canvas is offset by the bar (see body.has-seek)
  if (want) {
    seekRange.max = String(total - 1);
  }
}

function updateSeekUi(pos) {
  lastReplayPos = pos;
  if (dragging) return;  // the input handler owns the thumb/text while dragging
  seekRange.value = String(pos);
  seekText.textContent = seekTextFor(pos);
}

seekRange.addEventListener('input', () => {
  dragging = true;
  seekText.textContent = seekTextFor(Number(seekRange.value));
});
seekRange.addEventListener('change', async () => {
  dragging = false;
  if (!replayTotal) return;
  const idx = Number(seekRange.value);
  if (sourceMode === 'pcd') {
    try {
      await window.api.pcd.seek(idx);
      lastReplayPos = idx;
      pcdPaused = false;             // a seek resumes the replay
      pauseBtn.classList.remove('paused');
      pauseBtn.title = t('viewer.pause');
      clearSelection();
      clearMeasure();
    } catch (err) {
      console.warn('pcd seek failed:', err && err.message);
      updateSeekUi(lastReplayPos);
    }
    return;
  }
  try {
    const paused = await window.api.viewer.seek('file', idx);
    lastReplayPos = idx;
    isPaused = !!paused;  // a seek resumes playback => button flips to "playing"
    pauseBtn.classList.toggle('paused', isPaused);
    pauseBtn.title = isPaused ? t('viewer.resume') : t('viewer.pause');
    if (!isPaused) clearSelection();
    clearMeasure();
  } catch (err) {
    console.warn('seek failed:', err && err.message);
    updateSeekUi(lastReplayPos);  // snap back to the real position
  }
});

// replay stopped/finished in the main window: drop the bar (online sources and
// no replay keep frameCount 0 on every frame, which hides it as well)
window.api.viewer.onReplayCleared(() => {
  setReplayBar(false, 0);
  seekText.textContent = '- / -';
  // the replay layer is keyed 'file': a new replay would otherwise start on top
  // of the last frame of the previous one (and a stop must not leave a ghost)
  removeStreamLayer('file');
});

// ---------------------------------------------------------------------------
// viewer configuration: point-coloring field, point size, range-grid / axes
// ---------------------------------------------------------------------------
// field id -> packed into the 4th column by the native layer. Order/ids MUST
// match the kFields table in native/addon.cc (and the ColorField enum).
// decimals: value formatting in the box-select list (integer fields = 0).
// A PCD file replaces this list with its own fields (pcdFields below).
const COLOR_FIELDS = [
  { id: 'intensity', fixed: [0, 255], decimals: 0 },
  { id: 'radius', decimals: 2 },
  { id: 'h_angle', decimals: 2 },
  { id: 'v_angle', decimals: 2 },
  { id: 'channel', decimals: 0 },
  { id: 'facet', decimals: 0 },
  { id: 'scan_id', decimals: 0 },
  { id: 'scan_idx', decimals: 0 },
  { id: 'confidence_level', decimals: 0 },
  { id: 'elongation', decimals: 0 },
  { id: 'is_2nd_return', decimals: 0 },
  { id: 'multi_return', decimals: 0 },
  { id: 'in_roi', decimals: 0 },
];
let pcdFields = null;   // PCD color fields, set on pcd-meta (null = stream mode)
function fieldDefIn(fields, id) {
  return fields.find((f) => f.id === id) || fields[0];
}
function fieldDef(id) {
  return fieldDefIn(pcdFields || COLOR_FIELDS, id);
}

// color normalization: intensity has a fixed 0-255 range, every other field is
// auto-scaled per frame from its actual [min,max] (better contrast at short
// range). The rgb material does its own true-color shading, no ramp.
// `mat` is the layer material whose range uniforms are updated (each stream
// layer has its own), `fields` the field table the color name belongs to.
function applyNormalization(f32, pointCount, mat = material, fields = pcdFields || COLOR_FIELDS) {
  if (fields === pcdFields && pcdFields && cfg.color === 'rgb') return;
  const fixed = fieldDefIn(fields, cfg.color).fixed;
  // multi-frame PCD: use a whole-file range, a per-frame min/max would make
  // the same object change color from frame to frame. Static files carry it in
  // meta.fieldRanges; a streaming replay sends the RUNNING whole-file range
  // with every cloud (onPcdCloud stores it into pcdMeta.fieldRanges).
  const global = (fields === pcdFields && sourceMode === 'pcd' && pcdMulti && pcdMeta && pcdMeta.fieldRanges)
    ? pcdMeta.fieldRanges[cfg.color] : null;
  let lo;
  let hi;
  if (fixed) {
    lo = fixed[0];
    hi = fixed[1];
  } else if (global && Number.isFinite(global[0]) && Number.isFinite(global[1]) &&
             global[1] > global[0]) {
    lo = global[0];
    hi = global[1];
  } else {
    lo = Infinity;
    hi = -Infinity;
    for (let i = 0; i < pointCount; i++) {
      const v = f32[i * 4 + 3];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) {
      lo = 0;
      hi = 1;
    }
  }
  const target = mat || material;
  target.uniforms.valueMin.value = lo;
  target.uniforms.valueMax.value = hi;
}

const CFG_KEY = 'viewer-cfg';
function loadCfg() {
  try {
    return JSON.parse(localStorage.getItem(CFG_KEY)) || {};
  } catch (e) {
    return {};
  }
}
const cfg = Object.assign({ color: 'intensity', psize: 2, mspeed: 8, grid: true, axes: true, imu: true, zForward: false }, loadCfg());
function saveCfg() {
  try {
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
  } catch (e) { /* ignore quota/private-mode errors */ }
}

const configPop = document.getElementById('config-pop');
const sizeRange = document.getElementById('cfg-psize');
const sizeVal = document.getElementById('cfg-psize-val');
const speedRange = document.getElementById('cfg-mspeed');
const speedVal = document.getElementById('cfg-mspeed-val');
const chkGrid = document.getElementById('cfg-grid');
const chkAxes = document.getElementById('cfg-axes');
const chkImu = document.getElementById('cfg-imu');
const chkZfwd = document.getElementById('cfg-zfwd');
const mColor = document.getElementById('m-color');
const axisGizmo = document.getElementById('axis-gizmo');
// IMU panel elements (the section below uses them; resolved here so
// setImuVisible() can run with the other persisted settings)
const imuPanel = document.getElementById('imu-panel');
const imuGizmo = document.getElementById('imu-gizmo');
// one fixed-width cell per axis (x/y/z): fixed cells keep the digits and the
// decimal point in place when a value flips sign (see updateImuReadout)
const imuAccelCells = [...document.querySelectorAll('#imu-accel .v')];
const imuGyroCells = [...document.querySelectorAll('#imu-gyro .v')];
const selColor = window.createDropdown({
  options: COLOR_FIELDS.map((f) => ({ value: f.id, label: f.id })),
  value: cfg.color,
  size: 'row',
  onChange: (v) => setColorField(v),
});
document.getElementById('cfg-color').appendChild(selColor.el);

function setColorField(id) {
  cfg.color = fieldDef(id).id;
  selColor.value = cfg.color;
  mColor.textContent = cfg.color;
  if (sourceMode === 'pcd') {
    // the PCD columns live in the main process: it rebuilds the value column
    window.api.pcd.setColorField(cfg.color)
      .catch((err) => console.warn('pcd.setColorField failed:', err && err.message));
  } else {
    // frames already on screen keep the old column; new frames recolour
    window.api.viewer.setColorField(cfg.color)
      .catch((err) => console.warn('setColorField failed:', err && err.message));
    saveCfg();
  }
  if (sourceMode === 'pcd') {
    if (lastFrameData) applyNormalization(lastFrameData, lastPointCount, material);
  } else {
    // every stream layer has its own range uniforms
    for (const l of streamLayers.values()) {
      if (l.data) applyNormalization(l.data, l.count, l.mat, COLOR_FIELDS);
    }
  }
}
function setPointSize(n) {
  cfg.psize = Math.min(5, Math.max(1, n | 0));
  sizeRange.value = String(cfg.psize);
  sizeVal.textContent = String(cfg.psize);
  material.uniforms.pointSize.value = cfg.psize;
  marker.material.size = cfg.psize + 3;      // focus marker: bigger than the selection halo
  selPoints.material.size = cfg.psize + 2;   // +2: a clear halo over the cloud dots (still < marker)
  saveCfg();
}
function setMoveSpeed(n) {
  cfg.mspeed = Math.min(15, Math.max(0.1, Number(n) || 0.1));
  speedRange.value = String(cfg.mspeed);
  speedVal.textContent = cfg.mspeed.toFixed(1);
  saveCfg();
}
function setGridVisible(on) {
  cfg.grid = !!on;
  rangeGrid.visible = cfg.grid;
  chkGrid.checked = cfg.grid;
  saveCfg();
}
function setAxesVisible(on) {
  cfg.axes = !!on;
  axisGizmo.style.display = cfg.axes ? '' : 'none';
  chkAxes.checked = cfg.axes;
  saveCfg();
}
function setImuVisible(on) {
  cfg.imu = !!on;
  imuPanel.classList.toggle('hidden', !cfg.imu);
  chkImu.checked = cfg.imu;
  saveCfg();
}
// switch the view frame and reset the view immediately. The camera (up + home
// position) and the grid plane move; point data, picking and extrinsics are
// untouched. The preset up is the starting roll reference; TrackballControls
// then rotates it freely with the view (no fixed orbit axis).
function setZForward(on) {
  cfg.zForward = !!on;
  if (cfg.zForward) {
    HOME_POS.set(1, 0, -6);   // camera at -Z looking +Z, slightly "above" (+X)
    camera.up.set(1, 0, 0);   // X up => screen right = Z x X = +Y
  } else {
    HOME_POS.set(-6, 0, 1);
    camera.up.set(0, 0, 1);
  }
  // ground plane follows the up axis: XY (Z up) -> YZ (X up). Rotation only,
  // never scale: the shader works in object space (position.xy), so the rings
  // keep their fixed 10m/50m/400m metric in either frame.
  rangeGrid.rotation.y = cfg.zForward ? Math.PI / 2 : 0;
  chkZfwd.checked = cfg.zForward;
  saveCfg();
  resetView();
}

document.getElementById('btn-config').addEventListener('click', (e) => {
  e.stopPropagation();
  configPop.classList.toggle('hidden');
});
configPop.addEventListener('click', (e) => e.stopPropagation());
window.addEventListener('click', () => configPop.classList.add('hidden'));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    configPop.classList.add('hidden');
    closeExtrinPanel();
    closeFilterPanel();
  }
});
sizeRange.addEventListener('input', () => setPointSize(Number(sizeRange.value)));
speedRange.addEventListener('input', () => setMoveSpeed(Number(speedRange.value)));
chkGrid.addEventListener('change', () => setGridVisible(chkGrid.checked));
chkAxes.addEventListener('change', () => setAxesVisible(chkAxes.checked));
chkImu.addEventListener('change', () => setImuVisible(chkImu.checked));
chkZfwd.addEventListener('change', () => setZForward(chkZfwd.checked));

// apply persisted settings on open (push color field to native too, so the very
// first frames received already carry the right 4th column)
setColorField(cfg.color);
setPointSize(cfg.psize);
setMoveSpeed(cfg.mspeed);
setGridVisible(cfg.grid);
setAxesVisible(cfg.axes);
setImuVisible(cfg.imu);
setZForward(cfg.zForward);

// ---------------------------------------------------------------------------
// corner axis-orientation gizmo (SVG): orthographic projection of the world
// X/Y/Z axes onto the view plane (rotation only, camera-position independent)
// ---------------------------------------------------------------------------
const GIZMO_R = 30;
const GIZMO_AXES = [
  { v: new THREE.Vector3(1, 0, 0), c: '#ff5c5c', label: 'X' },
  { v: new THREE.Vector3(0, 1, 0), c: '#4fd07a', label: 'Y' },
  { v: new THREE.Vector3(0, 0, 1), c: '#5b9bff', label: 'Z' },
];
(function buildGizmo() {
  const svg = axisGizmo;
  svg.setAttribute('viewBox', '-42 -42 84 84');
  const ns = 'http://www.w3.org/2000/svg';
  const stub = document.createElementNS(ns, 'circle');
  stub.setAttribute('r', '2');
  stub.setAttribute('fill', '#8a9a93');
  svg.appendChild(stub);
  for (const ax of GIZMO_AXES) {
    ax.line = document.createElementNS(ns, 'line');
    ax.line.setAttribute('x1', 0);
    ax.line.setAttribute('y1', 0);
    ax.line.setAttribute('stroke', ax.c);
    ax.text = document.createElementNS(ns, 'text');
    ax.text.setAttribute('fill', ax.c);
    ax.text.setAttribute('text-anchor', 'middle');
    ax.text.setAttribute('dominant-baseline', 'middle');
    ax.text.textContent = ax.label;
    svg.appendChild(ax.line);
    svg.appendChild(ax.text);
  }
})();
// shared by BOTH gizmos (the corner axis gizmo and the IMU panel's body axes):
// project a world direction onto the gizmo plane using view-space rotation only
// (no camera translation), so the indicators follow the point cloud view
const _projV = new THREE.Vector3();
function projectGizmoDir(v) {
  _projV.copy(v).transformDirection(camera.matrixWorldInverse);
  return { x: _projV.x, y: -_projV.y, z: _projV.z };  // screen y points down
}
// label slides outward along the projected direction (continuous, no sign-flip
// jitter); when the axis points at/away from the camera the in-plane direction
// is ~0, so it parks at the center instead of teleporting side to side
function placeGizmoLabel(el, tipX, tipY, gap) {
  const len = Math.hypot(tipX, tipY);
  const ux = len > 1e-3 ? tipX / len : 0;
  const uy = len > 1e-3 ? tipY / len : 0;
  el.setAttribute('x', (tipX + ux * gap).toFixed(1));
  el.setAttribute('y', (tipY + uy * gap).toFixed(1));
}
function updateAxisGizmo() {
  for (const ax of GIZMO_AXES) {
    const p = projectGizmoDir(ax.v);
    const tipX = p.x * GIZMO_R;
    const tipY = p.y * GIZMO_R;
    const op = p.z > 0 ? '1' : '0.4';  // axis end pointing toward the camera => bright, into the screen => faded
    ax.line.setAttribute('x2', tipX.toFixed(1));
    ax.line.setAttribute('y2', tipY.toFixed(1));
    ax.line.setAttribute('opacity', op);
    placeGizmoLabel(ax.text, tipX, tipY, 9);
    ax.text.setAttribute('opacity', op);
  }
}

// ---------------------------------------------------------------------------
// IMU attitude indicator (from status packets): camera-following body axes +
// the accel vector, plus the raw accel/gyro readings. accel is in m/s^2 and its
// direction is the only attitude hint observable (gravity => roll/pitch; yaw is
// not observable), gyro is in rad/s. Frozen on the last sample while paused.
// ---------------------------------------------------------------------------
// The body axes use the SAME camera projection as the corner axis gizmo
// (projectGizmoDir), so rotating the point cloud view turns both indicators
// together and the IMU panel always agrees with the lidar frame shown below.
const IMU_AXES = [
  { v: new THREE.Vector3(1, 0, 0), c: '#ff5c5c', label: 'X' },
  { v: new THREE.Vector3(0, 1, 0), c: '#4fd07a', label: 'Y' },
  { v: new THREE.Vector3(0, 0, 1), c: '#5b9bff', label: 'Z' },
];
const IMU_ARROW_COLOR = '#ffd24a';
const imuArrow = {};

(function buildImuGizmo() {
  const ns = 'http://www.w3.org/2000/svg';
  const stub = document.createElementNS(ns, 'circle');
  stub.setAttribute('r', '2');
  stub.setAttribute('fill', '#8a9a93');
  imuGizmo.appendChild(stub);
  for (const ax of IMU_AXES) {
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', 0);
    line.setAttribute('y1', 0);
    line.setAttribute('stroke', ax.c);
    line.setAttribute('class', 'imu-body-axis');
    imuGizmo.appendChild(line);
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('fill', ax.c);
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'middle');
    text.textContent = ax.label;
    imuGizmo.appendChild(text);
    // endpoints are re-projected every frame by updateImuGizmo()
    ax.line = line;
    ax.text = text;
  }
  // accel vector arrow (over the axes)
  imuArrow.line = document.createElementNS(ns, 'line');
  imuArrow.line.setAttribute('x1', 0);
  imuArrow.line.setAttribute('y1', 0);
  imuArrow.line.setAttribute('stroke', IMU_ARROW_COLOR);
  imuArrow.line.setAttribute('stroke-width', '2.5');
  imuArrow.line.setAttribute('stroke-linecap', 'round');
  imuGizmo.appendChild(imuArrow.line);
  imuArrow.tip = document.createElementNS(ns, 'circle');
  imuArrow.tip.setAttribute('r', '3');
  imuArrow.tip.setAttribute('fill', IMU_ARROW_COLOR);
  imuGizmo.appendChild(imuArrow.tip);
  imuArrow.label = document.createElementNS(ns, 'text');
  imuArrow.label.setAttribute('fill', IMU_ARROW_COLOR);
  imuArrow.label.setAttribute('text-anchor', 'middle');
  imuArrow.label.setAttribute('dominant-baseline', 'middle');
  imuArrow.label.textContent = 'a';
  imuGizmo.appendChild(imuArrow.label);
})();

let imu = null;  // last received sample: { accel: [x,y,z] m/s^2, gyro: [x,y,z] rad/s }
const _imuV = new THREE.Vector3();

// normalized accel direction, or null when there is no usable reading (a model
// without an IMU reports all-zero accel, not an error). Returns a shared scratch
// vector - consume it before the next call.
function imuAccelDir() {
  if (!imu) return null;
  _imuV.set(imu.accel[0], imu.accel[1], imu.accel[2]);
  const mag = _imuV.length();
  if (mag < 1e-3) return null;
  return _imuV.divideScalar(mag);
}

// Driven every frame from animate(): the body axes follow the camera (same
// projection as the corner gizmo), the accel arrow follows the camera AND the
// latest sample. With no data the arrow stays dim while the axes keep tracking.
function updateImuGizmo() {
  for (const ax of IMU_AXES) {
    const p = projectGizmoDir(ax.v);
    const tipX = p.x * GIZMO_R;
    const tipY = p.y * GIZMO_R;
    ax.line.setAttribute('x2', tipX.toFixed(1));
    ax.line.setAttribute('y2', tipY.toFixed(1));
    ax.line.setAttribute('opacity', p.z > 0 ? '0.75' : '0.35');
    placeGizmoLabel(ax.text, tipX, tipY, 8);
    ax.text.setAttribute('opacity', p.z > 0 ? '0.9' : '0.45');
  }
  const a = imuAccelDir();
  if (!a) {
    imuArrow.line.setAttribute('opacity', '0.25');
    imuArrow.tip.setAttribute('opacity', '0.25');
    imuArrow.label.setAttribute('opacity', '0.25');
    return;
  }
  const p = projectGizmoDir(a);
  const tipX = p.x * GIZMO_R;
  const tipY = p.y * GIZMO_R;
  const op = p.z > 0 ? '1' : '0.6';  // pointing at the camera => bright, away => faded
  imuArrow.line.setAttribute('x2', tipX.toFixed(1));
  imuArrow.line.setAttribute('y2', tipY.toFixed(1));
  imuArrow.line.setAttribute('opacity', op);
  imuArrow.tip.setAttribute('cx', tipX.toFixed(1));
  imuArrow.tip.setAttribute('cy', tipY.toFixed(1));
  imuArrow.tip.setAttribute('opacity', op);
  placeGizmoLabel(imuArrow.label, tipX, tipY, 8);
  imuArrow.label.setAttribute('opacity', op);
}

// 3 decimals for every axis; "-0.000" is normalised to "0.000" so a value
// hovering around zero does not flicker between signed and unsigned zero
function fmtImuValue(v) {
  if (!Number.isFinite(v)) return '-';  // defensive: never let a bad frame break the row
  const s = v.toFixed(3);
  return s === '-0.000' ? '0.000' : s;
}
function fillImuCells(cells, values) {
  for (let i = 0; i < cells.length; i++) cells[i].textContent = fmtImuValue(values[i]);
}
function updateImuReadout() {
  if (!imu) return;
  if (!imuAccelDir()) {
    // no IMU on this lidar model: keep the placeholder inside the same fixed
    // cells (the layout must not change), never a misleading 0 0 0
    imuAccelCells.forEach((c) => { c.textContent = '-'; });
    imuGyroCells.forEach((c) => { c.textContent = '-'; });
    return;
  }
  fillImuCells(imuAccelCells, imu.accel);
  fillImuCells(imuGyroCells, imu.gyro);
}

// NOTE: pausing freezes the values (the driver stops, so no status packets
// arrive) but deliberately does NOT dim the panel - the last attitude must stay
// readable while inspecting a paused frame.
window.api.viewer.onImu((key, ax, ay, az, gx, gy, gz) => {
  imuByKey.set(key, { accel: [ax, ay, az], gyro: [gx, gy, gz] });
  // the indicator follows the primary layer; until one exists any sample may
  // establish the display
  if (key === primaryKey || !primaryKey) {
    imu = imuByKey.get(key);
    updateImuReadout();  // the gizmo is refreshed every frame by animate()
  }
});
// language switch: the static labels refresh via data-i18n, the dynamic
// "no data" placeholder needs a manual re-render
document.addEventListener('lang-changed', () => {
  if (imu) updateImuReadout();
});

// ---------------------------------------------------------------------------
// box select (Shift + left-drag, only while paused)
// ---------------------------------------------------------------------------
const infoPanel = document.getElementById('point-info');
const listEl = document.getElementById('pi-list');
const detailEl = document.getElementById('pi-detail');
const selectRect = document.getElementById('select-rect');
let selectedIdx = [];  // indices into the current frame
let selecting = false;
let selStart = null;

// A static PCD file has no "playing" state, so picking is always available
// there; a multi-frame replay must be paused (the cloud moves 10x/s otherwise).
// A live/replay stream must be paused too.
function canPick() {
  if (sourceMode === 'pcd') return !pcdMulti || pcdPaused;
  return isPaused;
}

function fmtNum(v, digits = 3) {
  return Number(v).toFixed(digits);
}

function clearSelection() {
  selectedIdx = [];
  marker.visible = false;
  selPoints.visible = false;
  infoPanel.classList.add('hidden');
  detailEl.classList.add('hidden');
}

// render the full-field detail of one point (row click in the list)
// entry = { key, idx }: key is a stream layer key or '__pcd'
async function showPointDetail(entry) {
  if (!entry) return;
  const idx = entry.idx;
  const data = entryData(entry);
  const count = entry.key === '__pcd'
    ? lastPointCount
    : (streamLayers.get(entry.key) ? streamLayers.get(entry.key).count : 0);
  // place the red focus dot immediately, straight from the frame already on
  // screen: it must not wait for the detail IPC round-trip
  if (data && idx >= 0 && idx < count) {
    const [mx, my, mz] = displayXYZ(entryMatrix(entry),
      data[idx * 4], data[idx * 4 + 1], data[idx * 4 + 2]);
    setMarkerPosition(mx, my, mz);
  }
  const row = (k, v) => `<div class="pi-row"><span class="pk">${k}</span><span class="pv">${v}</span></div>`;
  const src = entry.key === '__pcd' ? '' : ` · ${escHtml(legendLabelFor(entry.key))}`;
  if (entry.key === '__pcd' || sourceMode === 'pcd') {
    try {
      const d = await window.api.pcd.pointDetail(idx);
      let html = `<div class="pi-sec">${t('viewer.point')} #${idx}</div>`;
      for (const r of d.rows) html += row(r.name, r.value);
      if (d.rgb) html += row('rgb', d.rgb);
      detailEl.innerHTML = html;
      detailEl.classList.remove('hidden');
    } catch (err) {
      console.warn('pcd pointDetail failed:', err && err.message);
    }
    return;
  }
  try {
    const d = await window.api.viewer.pointDetail(entry.key, entryLayerIndex(entry), idx);
    const ts = Number(d.timestamp);
    const date = new Date(ts * 1000);
    const pad = (n, w) => String(n).padStart(w, '0');
    const timeStr = `${pad(date.getHours(), 2)}:${pad(date.getMinutes(), 2)}:${pad(date.getSeconds(), 2)}.${pad(date.getMilliseconds(), 3)}`;
    // the detail panel reports DISPLAY coordinates: with a transform applied
    // the x/y/z rows are the transformed values (same frame the user sees)
    const [dx, dy, dz] = displayXYZ(entryMatrix(entry), d.x, d.y, d.z);
    detailEl.innerHTML =
      `<div class="pi-sec">${t('viewer.point')} #${idx}${src}</div>` +
      row('x / y / z', `${fmtNum(dx)} / ${fmtNum(dy)} / ${fmtNum(dz)}`) +
      row('radius', `${fmtNum(d.radius)} m`) +
      row('h_angle / v_angle', `${fmtNum(d.hAngle, 2)}° / ${fmtNum(d.vAngle, 2)}°`) +
      row('intensity', d.intensity) +
      row('confidence_level', d.confidenceLevel) +
      row('scan_id / scan_idx', `${d.scanId} / ${d.scanIdx}`) +
      row('facet / channel', `${d.facet} / ${d.channel}`) +
      row('is_2nd_return', d.is2ndReturn) +
      row('multi_return', d.multiReturn) +
      row('elongation', d.elongation) +
      row('in_roi', d.inRoi) +
      row('timestamp', `${fmtNum(ts, 6)} (${timeStr})`);
    detailEl.classList.remove('hidden');
  } catch (err) {
    console.warn('pointDetail failed:', err && err.message);
  }
}

function showSelection(entries) {
  selectedIdx = entries;
  if (entries.length === 0) {
    clearSelection();
    return;
  }
  // color semantics: yellow = the whole (box-)selected set, red = the single
  // focused point. A one-point selection is shown by the red marker ALONE
  // (placed by showPointDetail for a pick / row click) - drawing a lone yellow
  // dot there would be indistinguishable from a box-selected point.
  const single = entries.length === 1;
  marker.visible = false;  // re-placed by showPointDetail for the focus case
  // highlight overlay (display coordinates: the layer transform is applied
  // here too, otherwise the dots would sit at the untransformed positions)
  const arr = new Float32Array(entries.length * 3);
  const mv = new THREE.Vector3();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const d = entryData(e);
    const j = e.idx * 4;
    mv.set(d[j], d[j + 1], d[j + 2]);
    const m = entryMatrix(e);
    if (m) mv.applyMatrix4(m);
    arr[i * 3] = mv.x;
    arr[i * 3 + 1] = mv.y;
    arr[i * 3 + 2] = mv.z;
  }
  selGeometry.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  selGeometry.computeBoundingSphere();
  selPoints.visible = !single;  // a single point is marked by the red focus dot only

  // summary + list (cap rendered rows to keep the DOM light)
  const MAX_ROWS = 1000;
  document.getElementById('pi-heading').textContent = t('viewer.selected', { n: entries.length });
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const e of entries) {
    const d = entryData(e);
    mv.set(d[e.idx * 4], d[e.idx * 4 + 1], d[e.idx * 4 + 2]);
    const m = entryMatrix(e);
    if (m) mv.applyMatrix4(m);
    const x = mv.x, y = mv.y, z = mv.z;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  document.getElementById('pi-summary').textContent =
    `${t('viewer.range')} X[${fmtNum(minX, 1)}, ${fmtNum(maxX, 1)}] Y[${fmtNum(minY, 1)}, ${fmtNum(maxY, 1)}] Z[${fmtNum(minZ, 1)}, ${fmtNum(maxZ, 1)}]`;

  const capped = entries.slice(0, MAX_ROWS);
  const rgbMode = sourceMode === 'pcd' && cfg.color === 'rgb';
  const valDigits = fieldDef(cfg.color).decimals;
  // with several layers on screen the source becomes a real column: the same
  // point index exists in every lidar
  const multi = sourceMode !== 'pcd' && streamLayers.size > 1;
  let html = `<table><thead><tr><th>#</th>${multi ? '<th>src</th>' : ''}<th>x</th><th>y</th><th>z</th><th>${cfg.color}</th></tr></thead><tbody>`;
  for (const e of capped) {
    const d = entryData(e);
    const [px, py, pz] = displayXYZ(entryMatrix(e), d[e.idx * 4], d[e.idx * 4 + 1], d[e.idx * 4 + 2]);
    const srcCell = multi
      ? `<td class="pi-src" title="${escHtml(legendLabelFor(e.key))}">${escHtml(legendLabelFor(e.key))}</td>`
      : '';
    html += `<tr data-key="${escHtml(e.key)}" data-idx="${e.idx}"><td>${e.idx}</td>${srcCell}` +
      `<td>${fmtNum(px, 2)}</td>` +
      `<td>${fmtNum(py, 2)}</td>` +
      `<td>${fmtNum(pz, 2)}</td>` +
      `<td>${rgbMode ? '-' : fmtNum(d[e.idx * 4 + 3], valDigits)}</td></tr>`;
  }
  html += '</tbody></table>';
  if (entries.length > MAX_ROWS) {
    html += `<div style="padding:6px 10px;color:#8a9a93">${t('viewer.onlyFirst', { n: MAX_ROWS, total: entries.length })}</div>`;
  }
  listEl.innerHTML = html;
  listEl.querySelectorAll('tr[data-idx]').forEach((tr) => {
    tr.addEventListener('click', () => {
      listEl.querySelectorAll('tr.active').forEach((r) => r.classList.remove('active'));
      tr.classList.add('active');
      showPointDetail({ key: tr.dataset.key, idx: Number(tr.dataset.idx) });
    });
  });
  infoPanel.classList.remove('hidden');
  if (entries.length === 1) {
    // single pick => expand the full-field detail right away (also keeps it
    // expanded across the language-switch re-render at the top of this file)
    showPointDetail(entries[0]);
  } else {
    detailEl.classList.add('hidden');
  }
}

// project every point of every visible layer to screen space and keep those
// inside the rect
function boxSelect(x1, y1, x2, y2) {
  const layers = pickableLayers();
  if (layers.length === 0) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const v = new THREE.Vector3();
  const result = [];
  for (const layer of layers) {
    const data = layer.data;
    for (let i = 0; i < layer.count; i++) {
      v.set(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      if (layer.matrix) v.applyMatrix4(layer.matrix);   // layer extrinsic
      // view space (camera looks along -Z): skip points behind the camera
      v.applyMatrix4(camera.matrixWorldInverse);
      if (v.z > -0.1) continue;
      // project to NDC - multiply the projection matrix directly; do NOT use
      // Vector3.project() here, it would apply matrixWorldInverse a second time
      v.applyMatrix4(camera.projectionMatrix);
      const sx = rect.left + ((v.x + 1) / 2) * rect.width;
      const sy = rect.top + ((1 - v.y) / 2) * rect.height;
      if (sx >= x1 && sx <= x2 && sy >= y1 && sy <= y2) {
        result.push({ key: layer.key, idx: i });
      }
    }
  }
  showSelection(result);
}

// nearest point to the click position within PICK_PX screen pixels; among the
// candidates the one closest to the camera wins (it is what the user actually
// sees on top). Same projection math as boxSelect(): view space, then NDC via
// the projection matrix directly - do NOT use Vector3.project() (it would
// apply matrixWorldInverse a second time).
const PICK_PX = 8;
function pickPointAt(clientX, clientY) {
  const layers = pickableLayers();
  if (layers.length === 0) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const v = new THREE.Vector3();
  let best = null;
  let bestDepth = Infinity;
  for (const layer of layers) {
    const data = layer.data;
    for (let i = 0; i < layer.count; i++) {
      v.set(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      if (layer.matrix) v.applyMatrix4(layer.matrix);   // layer extrinsic
      v.applyMatrix4(camera.matrixWorldInverse);
      if (v.z > -0.1) continue;
      const depth = -v.z;
      v.applyMatrix4(camera.projectionMatrix);
      const dx = rect.left + ((v.x + 1) / 2) * rect.width - clientX;
      const dy = rect.top + ((1 - v.y) / 2) * rect.height - clientY;
      if (dx * dx + dy * dy <= PICK_PX * PICK_PX && depth < bestDepth) {
        best = { key: layer.key, idx: i };
        bestDepth = depth;
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// distance measurement: press the ruler button, then pick two points on the
// (frozen) cloud. Only two points are kept; a third pick starts a new pair.
// The pair belongs to the current frame, so resuming playback / seeking /
// loading another file clears it (same rule as the point selection).
// ---------------------------------------------------------------------------
const measureLineGeom = new THREE.BufferGeometry();
measureLineGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
const measureLine = new THREE.Line(
  measureLineGeom,
  new THREE.LineBasicMaterial({ color: 0xffd24a, depthTest: false, transparent: true })
);
measureLine.renderOrder = 999;
measureLine.frustumCulled = false;
measureLine.visible = false;
scene.add(measureLine);

const measureDotGeom = new THREE.BufferGeometry();
measureDotGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
const measureDots = new THREE.Points(
  measureDotGeom,
  new THREE.PointsMaterial({
    color: 0xffd24a, size: 6, sizeAttenuation: false, depthTest: false, transparent: true,
  })
);
measureDots.renderOrder = 999;
measureDots.frustumCulled = false;
measureDots.visible = false;
scene.add(measureDots);

const measureBtn = document.getElementById('btn-measure');
const measurePanel = document.getElementById('measure-panel');
const measureLabel = document.getElementById('measure-label');
const mpDist = document.getElementById('mp-dist');
const mpH = document.getElementById('mp-h');
const mpDx = document.getElementById('mp-dx');
const mpDy = document.getElementById('mp-dy');
const mpDz = document.getElementById('mp-dz');
const mpA = document.getElementById('mp-a');
const mpB = document.getElementById('mp-b');
const mpHint = document.getElementById('mp-hint');

const measurePts = [];      // 0..2 picked positions, in frame/display space
let measureMode = false;
let measureHasPair = false;
let measureRect = null;     // cached canvas rect; invalidated on layout changes

const fmtM = (v) => `${v.toFixed(3)} m`;
const fmtPoint = (p) => `${fmtNum(p.x, 2)}, ${fmtNum(p.y, 2)}, ${fmtNum(p.z, 2)}`;

function updateMeasureHint() {
  if (measurePts.length === 2) {
    mpHint.textContent = t('viewer.measureAgain');
    mpHint.classList.add('done');
  } else if (measurePts.length === 1) {
    mpHint.textContent = t('viewer.measurePick2');
    mpHint.classList.remove('done');
  } else if (measureMode && !canPick()) {
    mpHint.textContent = t('viewer.measureNeedPause');
    mpHint.classList.remove('done');
  } else {
    mpHint.textContent = t('viewer.measurePick1');
    mpHint.classList.remove('done');
  }
}

function clearMeasure() {
  measurePts.length = 0;
  measureHasPair = false;
  measureLine.visible = false;
  measureDots.visible = false;
  measureDotGeom.setDrawRange(0, 0);
  measureLabel.classList.add('hidden');
  mpDist.textContent = '-';
  mpH.textContent = '-';
  mpDx.textContent = '-';
  mpDy.textContent = '-';
  mpDz.textContent = '-';
  mpA.textContent = '-';
  mpB.textContent = '-';
  updateMeasureHint();
}

function refreshMeasure() {
  const linePos = measureLineGeom.getAttribute('position');
  const dotPos = measureDotGeom.getAttribute('position');
  measurePts.forEach((p, i) => dotPos.setXYZ(i, p.x, p.y, p.z));
  dotPos.needsUpdate = true;
  measureDotGeom.setDrawRange(0, measurePts.length);
  measureDots.visible = measurePts.length > 0;

  if (measurePts.length === 2) {
    const [a, b] = measurePts;
    linePos.setXYZ(0, a.x, a.y, a.z);
    linePos.setXYZ(1, b.x, b.y, b.z);
    linePos.needsUpdate = true;
    measureLine.visible = true;
    measureHasPair = true;
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const d = Math.hypot(dx, dy, dz);
    const sign = (v) => (v >= 0 ? '+' : '') + v.toFixed(3);
    mpDist.textContent = fmtM(d);
    mpH.textContent = fmtM(Math.hypot(dx, dy));
    mpDx.textContent = sign(dx);
    mpDy.textContent = sign(dy);
    mpDz.textContent = sign(dz);
    mpA.textContent = fmtPoint(a);
    mpB.textContent = fmtPoint(b);
    measureLabel.textContent = fmtM(d);
  } else {
    measureLine.visible = false;
    mpDist.textContent = '-';
    mpH.textContent = '-';
    mpDx.textContent = '-';
    mpDy.textContent = '-';
    mpDz.textContent = '-';
    mpA.textContent = measurePts[0] ? fmtPoint(measurePts[0]) : '-';
    mpB.textContent = '-';
  }
  measureLabel.classList.toggle('hidden', !measureHasPair);
  updateMeasureHint();
}

function addMeasurePoint(entry) {
  if (!entry || entry.idx < 0) return;
  const data = entryData(entry);
  if (!data) return;
  if (measurePts.length >= 2) clearMeasure();   // third pick starts a new pair
  const j = entry.idx * 4;
  const p = new THREE.Vector3(data[j], data[j + 1], data[j + 2]);
  const m = entryMatrix(entry);
  if (m) p.applyMatrix4(m);   // distances in the display (vehicle) frame
  measurePts.push(p);
  refreshMeasure();
}

function setMeasureMode(on) {
  if (measureMode === on) return;
  measureMode = on;
  document.body.classList.toggle('measuring', on);
  measureBtn.classList.toggle('active', on);
  measurePanel.classList.toggle('hidden', !on);
  measureRect = null;
  clearMeasure();
}

measureBtn.addEventListener('click', async () => {
  if (measureMode) {
    setMeasureMode(false);
    return;
  }
  clearSelection();   // the pick panel is redundant here and sits in the way
  setMeasureMode(true);
  if (!canPick()) {
    await togglePause();   // entering the tool freezes the cloud for picking
    updateMeasureHint();
  }
});
document.getElementById('mp-close').addEventListener('click', () => setMeasureMode(false));

// midpoint label follows the segment every frame (view space -> NDC via the
// projection matrix directly; Vector3.project() would apply the view matrix
// twice, exactly like boxSelect()/pickPointAt())
const _measureV = new THREE.Vector3();
function updateMeasureLabel() {
  if (!measureHasPair || measurePts.length !== 2) return;
  if (!measureRect) measureRect = renderer.domElement.getBoundingClientRect();
  _measureV.copy(measurePts[0]).add(measurePts[1]).multiplyScalar(0.5);
  _measureV.applyMatrix4(camera.matrixWorldInverse);
  if (_measureV.z > -0.1) {           // midpoint behind the camera
    measureLabel.classList.add('hidden');
    return;
  }
  _measureV.applyMatrix4(camera.projectionMatrix);
  const x = measureRect.left + ((_measureV.x + 1) / 2) * measureRect.width;
  const y = measureRect.top + ((1 - _measureV.y) / 2) * measureRect.height;
  if (x < measureRect.left || x > measureRect.right ||
      y < measureRect.top || y > measureRect.bottom) {
    measureLabel.classList.add('hidden');   // off screen
    return;
  }
  measureLabel.classList.remove('hidden');
  measureLabel.style.left = `${x}px`;
  measureLabel.style.top = `${y}px`;
}

// plain left-click (paused, no Z held) picks a single point; a click on empty
// space clears the selection. Down/up displacement < 5px counts as a click -
// anything more is a TrackballControls drag rotation and is ignored. The Z +
// drag box-select path below keeps its own tiny-box=clear behaviour.
let clickStart = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!canPick() || e.button !== 0 || zPressed) { clickStart = null; return; }
  clickStart = [e.clientX, e.clientY];
});
window.addEventListener('pointerup', (e) => {
  if (!clickStart || e.button !== 0) return;
  const [sx, sy] = clickStart;
  clickStart = null;
  if (zPressed || selecting) return;
  if (Math.abs(e.clientX - sx) >= 5 || Math.abs(e.clientY - sy) >= 5) return;
  const pick = pickPointAt(e.clientX, e.clientY);
  if (measureMode) {
    if (pick) addMeasurePoint(pick);
    else if (measurePts.length === 1) clearMeasure();   // empty click cancels the start
    return;
  }
  if (pick) {
    showSelection([pick]);
  } else {
    clearSelection();
  }
});

// Z + drag to box-select (paused only). Z keydown disables TrackballControls right
// away so its handlers never see the gesture.
// (isTypingTarget - the "don't hijack input editing" guard - lives in camera-nav.js)
let zPressed = false;
window.addEventListener('keydown', (e) => {
  if (isTypingTarget(e.target)) return;
  if (e.key && e.key.toLowerCase() === 'z' && !e.repeat) {
    zPressed = true;
    if (canPick()) controls.enabled = false;
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key && e.key.toLowerCase() === 'z') {
    zPressed = false;
    selecting = false;
    selStart = null;
    selectRect.classList.add('hidden');
    controls.enabled = true;
  }
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!canPick() || e.button !== 0 || !zPressed) return;
  selecting = true;
  selStart = [e.clientX, e.clientY];
  controls.enabled = false;
  e.preventDefault();
}, true);
window.addEventListener('pointermove', (e) => {
  if (!selecting) return;
  const x = Math.min(selStart[0], e.clientX);
  const y = Math.min(selStart[1], e.clientY);
  const w = Math.abs(e.clientX - selStart[0]);
  const h = Math.abs(e.clientY - selStart[1]);
  selectRect.style.left = x + 'px';
  selectRect.style.top = y + 'px';
  selectRect.style.width = w + 'px';
  selectRect.style.height = h + 'px';
  selectRect.classList.remove('hidden');
});
window.addEventListener('pointerup', (e) => {
  if (!selecting) return;
  selecting = false;
  selectRect.classList.add('hidden');
  if (!zPressed) controls.enabled = true;
  const x1 = Math.min(selStart[0], e.clientX);
  const y1 = Math.min(selStart[1], e.clientY);
  const x2 = Math.max(selStart[0], e.clientX);
  const y2 = Math.max(selStart[1], e.clientY);
  selStart = null;
  if (x2 - x1 < 5 || y2 - y1 < 5) {  // tiny box = click => clear
    clearSelection();
    return;
  }
  boxSelect(x1, y1, x2, y2);
});
document.getElementById('pi-close').addEventListener('click', clearSelection);

window.addEventListener('resize', () => {
  measureRect = null;
  camera.aspect = wrap.clientWidth / wrap.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(wrap.clientWidth, wrap.clientHeight);
  controls.handleResize();   // TrackballControls caches the canvas rect
});

// ---------------------------------------------------------------------------
// keyboard navigation: shared with the calibration window (camera-nav.js).
// WASD move (view-relative) + arrow keys first-person rotation + Q/E roll;
// Space = pause toggle, crosshair lights up while any nav key is held.
// ---------------------------------------------------------------------------
const cameraNav = createCameraNav({
  camera,
  controls,
  moveSpeed: () => cfg.mspeed,
  crosshairEl: document.getElementById('crosshair'),
  onSpace: togglePause,
});

const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  cameraNav.handleKeys(dt);
  controls.update();
  updateAxisGizmo();
  if (cfg.imu) updateImuGizmo();  // body axes follow the camera, like updateAxisGizmo
  if (measureMode) updateMeasureLabel();  // keep the midpoint label on the segment
  renderer.render(scene, camera);
}

// Debug / automation hook (same idea as window.__calib in the calibration
// window): only what a scripted check needs, nothing in the UI depends on it.
window.__viewer = {
  scene,
  camera,
  renderer,
  canPick,
  pickAt: (x, y) => pickPointAt(x, y),   // same math as a real click (display space)
  selectBox: (x1, y1, x2, y2) => boxSelect(x1, y1, x2, y2),
  selPoints,              // highlight overlay: positions are display coordinates
  layers: streamLayers,   // multi-lidar stream layers (key -> { pts, mat, count, ... })
  extrin: {
    map: extrinByIp,
    get file() { return extrinFile; },
    // automation hook: apply a row-major 4x4 without touching the panel
    set(key, m16, enabled = true) {
      const e = { enabled, matrix: (m16 || EXTRIN_IDENTITY).slice() };
      if (key === 'file') extrinFile = e;
      else extrinByIp.set(key, e);
      applyExtrinKey(key);
    },
  },
  pushFrame: onCloudFrame, // test/automation hook: feed a synthetic frame
  getPrimary: () => primaryKey,
  // display-filter panel state / automation (rows: field -> {enabled,lo,hi,...})
  filter: {
    rows: filterRows,
    open: openFilterPanel,
    close: closeFilterPanel,
    dispatch: dispatchFilters,
  },
  get measure() {
    return {
      mode: measureMode,
      points: measurePts.map((p) => [p.x, p.y, p.z]),
      distance: measurePts.length === 2 ? measurePts[0].distanceTo(measurePts[1]) : null,
    };
  },
  // screen position of a frame point index (same projection as pickPointAt);
  // pass a stream key to target a specific layer, omit to use the primary one
  screenOf(index, key) {
    const layer = key ? streamLayers.get(key) : null;
    const data = layer ? layer.data : lastFrameData;
    const count = layer ? layer.count : lastPointCount;
    if (!data || index < 0 || index >= count) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3(data[index * 4], data[index * 4 + 1], data[index * 4 + 2]);
    if (layer && layer.extrinM) v.applyMatrix4(layer.extrinM);
    v.applyMatrix4(camera.matrixWorldInverse);
    if (v.z > -0.1) return null;
    v.applyMatrix4(camera.projectionMatrix);
    return {
      x: rect.left + ((v.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - v.y) / 2) * rect.height,
    };
  },
};

window.api.viewer.onFrame(onCloudFrame);
window.api.pcd.onMeta(onPcdMeta);
window.api.pcd.onCloud(onPcdCloud);
refreshLidars();   // seed extrinsic transforms before the first layer arrives
animate();
