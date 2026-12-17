// Extrinsic calibration window.
//
// Several PCD files are loaded at once (main process parses them and ships
// interleaved [x,y,z,0] Float32 buffers). The user picks point pairs - source
// points and target points - either by clicking the cloud or by typing
// coordinates, then solves the rigid transform p_target = R * p_source + t.
//
// Coordinates kept in `pairs` are the file's ORIGINAL coordinates (pcd.js no
// longer centers: vertices are raw and cloud.center is [0,0,0]); the 3D view
// works in a shared frame (raw - origin, origin = first file's raw origin) and
// each cloud carries an optional preview transform.
import * as THREE from './vendor/three.module.js';
import { TrackballControls } from './vendor/TrackballControls.js';
import { createCameraNav } from './camera-nav.js';

const CM = window.CalibMath;
const t = (key, params) => window.i18n.t(key, params);
window.i18n.applyI18n();
document.title = t('calib.title');

const $ = (id) => document.getElementById(id);
const wrap = $('canvas-wrap');
const waitingEl = $('waiting');
const statusEl = $('calib-status');
const cloudListEl = $('cloud-list');
const cloudEmptyEl = $('cloud-empty');
const mCloudsEl = $('m-clouds');
const mPointsEl = $('m-points');
const mPairsEl = $('m-pairs');
const pairBodyEl = $('pair-body');
const pairEmptyEl = $('pair-empty');
const pickModeEl = $('pick-mode');
const editorEl = $('pair-editor');
const edIndexEl = $('ed-index');
const edSrc = [$('ed-src-x'), $('ed-src-y'), $('ed-src-z')];
const edDst = [$('ed-dst-x'), $('ed-dst-y'), $('ed-dst-z')];
const btnPickSrc = $('btn-pick-src');
const btnPickDst = $('btn-pick-dst');
const tX = $('t-x');
const tY = $('t-y');
const tZ = $('t-z');
const tRoll = $('t-roll');
const tPitch = $('t-pitch');
const tYaw = $('t-yaw');
const matrixEl = $('t-matrix');
const tWarnEl = $('t-warn');
const solveStatusEl = $('solve-status');
const btnSolve = $('btn-solve');
const psizeEl = $('cfg-psize');
const psizeValEl = $('cfg-psize-val');
const applyAllBtn = $('btn-apply-all');
const applyNoneBtn = $('btn-apply-none');

// ---------------------------------------------------------------------------
// scene
// ---------------------------------------------------------------------------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0f0e);

const camera = new THREE.PerspectiveCamera(60, wrap.clientWidth / wrap.clientHeight, 0.1, 5000);
camera.up.set(0, 0, 1);                 // lidar frame: Z up
camera.position.set(-6, 0, 2);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(wrap.clientWidth, wrap.clientHeight);
renderer.setPixelRatio(window.devicePixelRatio);
wrap.appendChild(renderer.domElement);

// TrackballControls (same as the viewer): free rotation, vertical dragging is
// not clamped at the poles. camera.up rotates with the view; fitView() restores
// the Z-up preset so framing never lands upside-down.
const controls = new TrackballControls(camera, renderer.domElement);
controls.target.set(0, 0, 0);
controls.keys = [];           // no A/S/D mouse modifiers (window has its own keys)
controls.staticMoving = true; // no inertia - drag is 1:1 like the old OrbitControls
controls.rotateSpeed = 1.5;   // ~match the old full-height-drag = 180° feel
controls.panSpeed = 2.0;      // ~match the old OrbitControls right-drag pan speed
controls.zoomSpeed = 2.0;     // ~match the old ~5% per wheel notch
controls.update();

// ground grid in the XY plane (GridHelper is authored in XZ), scaled to the
// cloud size by fitView(); a plain helper keeps this window dependency-free.
const grid = new THREE.GridHelper(200, 40, 0x2f4438, 0x1b2622);
grid.rotation.x = Math.PI / 2;
grid.material.transparent = true;
grid.material.opacity = 0.6;
scene.add(grid);
const axes = new THREE.AxesHelper(2);
scene.add(axes);

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------
const IDENTITY4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const clouds = new Map();   // id -> { id, positions, count, center, offset, color, bounds, visible, applyT, obj }
let origin = null;          // shared display origin (first cloud's center = [0,0,0])
let currentMat = IDENTITY4.slice();
// point pairs, in file (raw) coordinates. cloudId is kept so the marker can
// follow that cloud's preview transform; hand-typed points have cloudId null.
let pairs = [];             // { src: {x,y,z,cloudId}|null, dst: ...|null }
let activeRow = 0;          // next pick lands here...
let activeSide = 'src';     // ...on this side
let selectedRow = -1;       // row shown in the editor
let pointSize = 2;
let statusTimer = null;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function numText(v) {
  if (!Number.isFinite(v)) return '';
  const r = Math.round(v * 1e6) / 1e6;
  return String(r);
}

function fmtCoord(v) {
  return Number.isFinite(v) ? v.toFixed(3) : '-';
}

function fmtPoint(p) {
  return p ? `${fmtCoord(p.x)}, ${fmtCoord(p.y)}, ${fmtCoord(p.z)}` : '-';
}

function fmtMatrix(m) {
  const rows = [];
  for (let r = 0; r < 4; r++) {
    rows.push([0, 1, 2, 3].map((c) => m[r * 4 + c].toFixed(6).padStart(12)).join(' '));
  }
  return rows.join('\n');
}

function parseMatrix(text) {
  const tokens = String(text || '')
    .replace(/[[\]]/g, ' ')
    .split(/[\s,;]+/)
    .filter(Boolean);
  let nums = tokens.map(Number);
  if (nums.some((v) => !Number.isFinite(v))) return null;
  if (nums.length === 12) nums = nums.concat([0, 0, 0, 1]);   // pasted 3x4
  if (nums.length !== 16) return null;
  return nums;
}

function setStatus(text, kind) {
  statusEl.textContent = text || '';
  statusEl.className = kind || '';
  if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
  if (text && kind !== 'error') {
    statusTimer = setTimeout(() => { statusEl.textContent = ''; statusEl.className = ''; }, 6000);
  }
}

function setSolveStatus(text, kind) {
  solveStatusEl.textContent = text || '';
  solveStatusEl.className = kind || '';
}

// Geometry vertices are (raw - cloud.center); pcd.js keeps raw coordinates, so
// center is [0,0,0] and the compensation below degenerates to A = [R | t -
// origin]. Kept generic. The view shows the shared frame (raw - origin), so
// with transform M (raw -> raw, `p_target = M * p_source`) a vertex must land
// at M * raw - origin:
//   A * (raw - center) + ... = R * raw + t - origin
//   A = [R | R * center + t - origin]
function cloudDisplayMatrix(center, m4) {
  const [ox, oy, oz] = origin || [0, 0, 0];
  const [cx, cy, cz] = center;
  const R = [
    m4[0], m4[1], m4[2],
    m4[4], m4[5], m4[6],
    m4[8], m4[9], m4[10],
  ];
  const px = R[0] * cx + R[1] * cy + R[2] * cz + m4[3] - ox;
  const py = R[3] * cx + R[4] * cy + R[5] * cz + m4[7] - oy;
  const pz = R[6] * cx + R[7] * cy + R[8] * cz + m4[11] - oz;
  return new THREE.Matrix4().set(
    R[0], R[1], R[2], px,
    R[3], R[4], R[5], py,
    R[6], R[7], R[8], pz,
    0, 0, 0, 1,
  );
}

// no preview: place the cloud in the shared frame (identity with raw coordinates)
function cloudBaseMatrix(center) {
  const [ox, oy, oz] = origin || [0, 0, 0];
  return new THREE.Matrix4().makeTranslation(center[0] - ox, center[1] - oy, center[2] - oz);
}

function setCloudMatrix(c) {
  if (c.applyT) c.obj.matrix.copy(cloudDisplayMatrix(c.center, currentMat));
  else c.obj.matrix.copy(cloudBaseMatrix(c.center));
  c.obj.matrixWorldNeedsUpdate = true;
}

function refreshPreview() {
  for (const c of clouds.values()) setCloudMatrix(c);
}

// display position of a pair entry (applies that cloud's preview, if any)
function displayPoint(entry) {
  const c = entry.cloudId ? clouds.get(entry.cloudId) : null;
  if (c && c.applyT) {
    const v = new THREE.Vector3(entry.x - c.center[0], entry.y - c.center[1], entry.z - c.center[2]);
    return v.applyMatrix4(cloudDisplayMatrix(c.center, currentMat));
  }
  const [ox, oy, oz] = origin || [0, 0, 0];
  return new THREE.Vector3(entry.x - ox, entry.y - oy, entry.z - oz);
}

// ---------------------------------------------------------------------------
// cloud rendering
// ---------------------------------------------------------------------------
function onCloud(payload, buf) {
  if (!buf) return;
  const n = payload.points;
  const f32 = new Float32Array(buf.buffer, buf.byteOffset, n * 4);
  if (!origin) origin = payload.origin.slice();

  const geo = new THREE.BufferGeometry();
  const interleaved = new THREE.InterleavedBuffer(f32, 4);
  geo.setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0));
  geo.setDrawRange(0, n);
  geo.computeBoundingSphere();

  const mat = new THREE.PointsMaterial({
    color: new THREE.Color(payload.color || '#4ea3ff'),
    size: pointSize,
    sizeAttenuation: false,
  });
  const obj = new THREE.Points(geo, mat);
  obj.matrixAutoUpdate = false;
  obj.frustumCulled = false;   // placement lives in the cloud matrix; culling stays off
  scene.add(obj);

  const cloud = {
    id: payload.id,
    fileName: payload.fileName,
    positions: f32,
    count: n,
    center: payload.center,
    offset: payload.offset,
    bounds: payload.bounds,
    color: payload.color,
    step: payload.step || 1,
    sourcePoints: payload.sourcePoints || n,
    visible: true,
    applyT: false,
    geo,
    obj,
  };
  clouds.set(cloud.id, cloud);
  setCloudMatrix(cloud);

  waitingEl.classList.add('hidden');
  renderCloudList();
  updateHud();
  updateMarkers();
  // frame everything: a newly added cloud may sit far from the current view
  fitView();
}

async function removeCloud(id) {
  const c = clouds.get(id);
  if (!c) return;
  dropLocalCloud(id);
  try { await window.api.calib.remove(id); } catch (e) { /* window closing */ }
}

// removal without telling main again (main initiated it: re-capture of the same
// lidar replaces its cloud, and `calib.remove` would just be a no-op round trip)
function dropLocalCloud(id) {
  const c = clouds.get(id);
  if (!c) return;
  scene.remove(c.obj);
  c.geo.dispose();
  c.obj.material.dispose();
  clouds.delete(id);
  renderCloudList();
  updateHud();
  updateMarkers();
  updateErrors();
  if (clouds.size === 0) {
    waitingEl.classList.remove('hidden');
    origin = null;
  }
}

function renderCloudList() {
  cloudListEl.innerHTML = '';
  cloudEmptyEl.classList.toggle('hidden', clouds.size > 0);
  applyAllBtn.disabled = clouds.size === 0;
  applyNoneBtn.disabled = clouds.size === 0;
  for (const c of clouds.values()) {
    const row = document.createElement('div');
    row.className = 'cloud-row';

    const vis = document.createElement('input');
    vis.type = 'checkbox';
    vis.checked = c.visible;
    vis.title = t('calib.showCloud');
    vis.addEventListener('change', () => {
      c.visible = vis.checked;
      c.obj.visible = c.visible;
    });

    const swatch = document.createElement('span');
    swatch.className = 'cloud-swatch';
    swatch.style.background = c.color;

    const info = document.createElement('div');
    info.className = 'cloud-info';
    const name = document.createElement('div');
    name.className = 'cloud-name';
    name.textContent = c.fileName;
    name.title = c.fileName;
    const sub = document.createElement('div');
    sub.className = 'cloud-sub';
    sub.textContent = `${c.count.toLocaleString('en-US')} ${t('calib.pointUnit')}` +
      (c.step > 1 ? ` · ${t('calib.decimated', { step: c.step })}` : '');
    info.append(name, sub);

    const applyWrap = document.createElement('label');
    applyWrap.className = 'cloud-apply';
    applyWrap.title = t('calib.applyHint');
    const apply = document.createElement('input');
    apply.type = 'checkbox';
    apply.checked = c.applyT;
    apply.addEventListener('change', () => {
      c.applyT = apply.checked;
      setCloudMatrix(c);
      updateMarkers();
      updateErrors();
    });
    applyWrap.append(apply, document.createTextNode(t('calib.apply')));

    const del = document.createElement('button');
    del.className = 'cloud-del';
    del.textContent = '✕';
    del.title = t('calib.removeCloud');
    del.addEventListener('click', () => removeCloud(c.id));

    row.append(vis, swatch, info, applyWrap, del);
    cloudListEl.appendChild(row);
  }
}

function updateHud() {
  let pts = 0;
  for (const c of clouds.values()) pts += c.count;
  mCloudsEl.textContent = String(clouds.size);
  mPointsEl.textContent = pts.toLocaleString('en-US');
}

// ---------------------------------------------------------------------------
// camera
// ---------------------------------------------------------------------------
function fitView() {
  // free rotation may have tilted camera.up - restore the Z-up preset first
  camera.up.set(0, 0, 1);
  if (clouds.size === 0) {
    camera.position.set(-6, 0, 2);
    controls.target.set(0, 0, 0);
    camera.near = 0.1;
    camera.far = 5000;
    camera.updateProjectionMatrix();
    controls.update();
    grid.scale.setScalar(1);
    axes.scale.setScalar(1);
    return;
  }
  const box = new THREE.Box3();
  for (const c of clouds.values()) {
    const A = c.applyT ? cloudDisplayMatrix(c.center, currentMat) : cloudBaseMatrix(c.center);
    const b = c.bounds;
    for (const x of [b.min[0], b.max[0]]) {
      for (const y of [b.min[1], b.max[1]]) {
        for (const z of [b.min[2], b.max[2]]) {
          box.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(A));
        }
      }
    }
  }
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(1e-3, box.getSize(new THREE.Vector3()).length() / 2);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const dist = (radius / Math.sin(fov / 2)) * 1.05;
  const dir = new THREE.Vector3(-1, 0, 0.35).normalize();
  camera.position.copy(center).addScaledVector(dir, dist);
  controls.target.copy(center);
  camera.near = Math.max(0.01, radius / 1e4);
  camera.far = Math.max(5000, radius * 40);
  camera.updateProjectionMatrix();
  controls.update();

  const s = Math.max(0.01, radius / 100);
  grid.scale.setScalar(s);
  axes.scale.setScalar(Math.max(0.01, radius / 20));
}

// ---------------------------------------------------------------------------
// picking
// ---------------------------------------------------------------------------
const PICK_PX = 8;

function pickPoint(clientX, clientY) {
  if (clouds.size === 0) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();

  const v = new THREE.Vector3();
  const mv = new THREE.Matrix4();
  let best = null;
  let bestDepth = Infinity;

  for (const c of clouds.values()) {
    if (!c.visible) continue;
    mv.multiplyMatrices(camera.matrixWorldInverse, c.obj.matrixWorld);
    const arr = c.positions;
    for (let i = 0; i < c.count; i++) {
      const j = i * 4;
      v.set(arr[j], arr[j + 1], arr[j + 2]).applyMatrix4(mv);
      if (v.z > -0.1) continue;              // behind the camera
      const depth = -v.z;
      if (depth >= bestDepth) continue;      // a nearer point already matches
      v.applyMatrix4(camera.projectionMatrix);
      const dx = rect.left + ((v.x + 1) / 2) * rect.width - clientX;
      const dy = rect.top + ((1 - v.y) / 2) * rect.height - clientY;
      if (dx * dx + dy * dy > PICK_PX * PICK_PX) continue;
      bestDepth = depth;
      best = {
        cloudId: c.id,
        index: i,
        raw: [arr[j] + c.center[0], arr[j + 1] + c.center[1], arr[j + 2] + c.center[2]],
      };
    }
  }
  return best;
}

let downPoint = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) { downPoint = null; return; }
  downPoint = [e.clientX, e.clientY];
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downPoint || e.button !== 0) return;
  const [sx, sy] = downPoint;
  downPoint = null;
  // a drag rotates the view (TrackballControls) - only a real click picks
  if (Math.abs(e.clientX - sx) >= 5 || Math.abs(e.clientY - sy) >= 5) return;
  const hit = pickPoint(e.clientX, e.clientY);
  if (hit) handlePick(hit);
});

// ---------------------------------------------------------------------------
// point pairs
// ---------------------------------------------------------------------------
function ensureRow(i) {
  while (pairs.length <= i) pairs.push({ src: null, dst: null });
}

function handlePick(hit) {
  ensureRow(activeRow);
  const row = pairs[activeRow];
  const entry = { x: hit.raw[0], y: hit.raw[1], z: hit.raw[2], cloudId: hit.cloudId };
  row[activeSide] = entry;

  const filledRow = activeRow;
  if (activeSide === 'src') {
    activeSide = 'dst';
  } else {
    activeRow += 1;
    activeSide = 'src';
  }
  selectedRow = filledRow;
  renderPairTable();
  updateEditor();
  updateMarkers();
  updateErrors();
}

function updatePickBadge() {
  if (clouds.size === 0) {
    pickModeEl.textContent = '';
    return;
  }
  const side = activeSide === 'src' ? t('calib.source') : t('calib.target');
  pickModeEl.textContent = t('calib.nextPick', { n: activeRow + 1, side });
}

function completePairs() {
  return pairs.filter((p) => p.src && p.dst);
}

function renderPairTable() {
  pairBodyEl.innerHTML = '';
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    const tr = document.createElement('tr');
    tr.dataset.row = String(i);
    if (i === selectedRow) tr.classList.add('active');
    tr.addEventListener('click', () => selectRow(i));

    const idx = document.createElement('td');
    idx.textContent = String(i + 1);
    const src = document.createElement('td');
    src.textContent = fmtPoint(p.src);
    const dst = document.createElement('td');
    dst.textContent = fmtPoint(p.dst);
    const err = document.createElement('td');
    err.className = 'err';
    err.textContent = '-';
    const delCell = document.createElement('td');
    delCell.className = 'pair-del';
    const del = document.createElement('button');
    del.textContent = '✕';
    del.title = t('calib.deletePair');
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deletePair(i);
    });
    delCell.appendChild(del);

    tr.append(idx, src, dst, err, delCell);
    pairBodyEl.appendChild(tr);
  }
  pairEmptyEl.classList.toggle('hidden', pairs.length > 0);
  mPairsEl.textContent = String(completePairs().length);
  btnSolve.disabled = completePairs().length < 3;
  updatePickBadge();
  updateErrors();
}

function selectRow(i) {
  selectedRow = Math.max(0, Math.min(pairs.length - 1, i));
  renderPairTable();
  updateEditor();
}

function deletePair(i) {
  pairs.splice(i, 1);
  if (selectedRow >= pairs.length) selectedRow = pairs.length - 1;
  if (activeRow > pairs.length) activeRow = pairs.length;
  renderPairTable();
  updateEditor();
  updateMarkers();
}

function readTriple(inputs) {
  const text = inputs.map((el) => el.value.trim());
  // a side is either fully filled or empty: a blank axis must not silently
  // become 0 (Number('') === 0)
  if (text.some((v) => v === '')) return null;
  const nums = text.map(Number);
  if (nums.some((v) => !Number.isFinite(v))) return null;
  return { x: nums[0], y: nums[1], z: nums[2], cloudId: null };
}

function updateEditor() {
  const p = pairs[selectedRow];
  if (!p) {
    editorEl.classList.add('hidden');
    return;
  }
  editorEl.classList.remove('hidden');
  edIndexEl.textContent = String(selectedRow + 1);
  const s = p.src;
  const d = p.dst;
  edSrc[0].value = s ? numText(s.x) : '';
  edSrc[1].value = s ? numText(s.y) : '';
  edSrc[2].value = s ? numText(s.z) : '';
  edDst[0].value = d ? numText(d.x) : '';
  edDst[1].value = d ? numText(d.y) : '';
  edDst[2].value = d ? numText(d.z) : '';
  const armedSrc = activeRow === selectedRow && activeSide === 'src';
  const armedDst = activeRow === selectedRow && activeSide === 'dst';
  btnPickSrc.classList.toggle('pick-on', armedSrc);
  btnPickDst.classList.toggle('pick-on', armedDst);
}

function samePoint(a, b) {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;
}

function onEditorInput() {
  const p = pairs[selectedRow];
  if (!p) return;
  const src = readTriple(edSrc);
  const dst = readTriple(edDst);
  // keep the cloud link only while the coordinates are those of the picked
  // vertex (the link makes the marker follow that cloud's preview transform)
  if (samePoint(p.src, src)) src.cloudId = p.src.cloudId;
  if (samePoint(p.dst, dst)) dst.cloudId = p.dst.cloudId;
  p.src = src;
  p.dst = dst;
  // table + markers only: updateEditor() would overwrite what is being typed
  renderPairTable();
  updateMarkers();
}

function updateErrors() {
  const valid = [];
  pairs.forEach((p, i) => { if (p.src && p.dst) valid.push(i); });
  let res = null;
  if (valid.length > 0) {
    res = CM.residuals(
      currentMat,
      valid.map((i) => [pairs[i].src.x, pairs[i].src.y, pairs[i].src.z]),
      valid.map((i) => [pairs[i].dst.x, pairs[i].dst.y, pairs[i].dst.z]),
    );
  }
  const rows = pairBodyEl.children;
  for (let i = 0; i < rows.length; i++) {
    const cell = rows[i].querySelector('td.err');
    if (!cell) continue;
    const p = pairs[i];
    if (!p.src || !p.dst) { cell.textContent = '-'; cell.classList.remove('bad'); continue; }
    const err = res ? res.errors[valid.indexOf(i)] : NaN;
    cell.textContent = Number.isFinite(err) ? err.toFixed(3) : '-';
    const bad = Number.isFinite(err) && err > Math.max(0.02, 5 * (res ? res.rms : 0));
    cell.classList.toggle('bad', bad);
  }
}

// ---------------------------------------------------------------------------
// pair markers + lines
// ---------------------------------------------------------------------------
const srcGeo = new THREE.BufferGeometry();
const dstGeo = new THREE.BufferGeometry();
const lineGeo = new THREE.BufferGeometry();
const srcMarker = new THREE.Points(srcGeo, new THREE.PointsMaterial({
  color: 0x22e0ff, size: 9, sizeAttenuation: false, depthTest: false, depthWrite: false,
}));
const dstMarker = new THREE.Points(dstGeo, new THREE.PointsMaterial({
  color: 0xff45e0, size: 9, sizeAttenuation: false, depthTest: false, depthWrite: false,
}));
const pairLines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({
  color: 0xe8b93e, transparent: true, opacity: 0.5, depthTest: false, depthWrite: false,
}));
for (const o of [srcMarker, dstMarker, pairLines]) {
  o.frustumCulled = false;
  scene.add(o);
}

function setPointCloudData(geo, pts) {
  if (pts.length === 0) {
    geo.setDrawRange(0, 0);
    return;
  }
  const attr = new THREE.Float32BufferAttribute(pts, 3);
  geo.setAttribute('position', attr);
  geo.setDrawRange(0, pts.length / 3);
}

// an empty position attribute keeps the very first (empty) render valid
for (const g of [srcGeo, dstGeo, lineGeo]) {
  g.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  g.setDrawRange(0, 0);
}

function updateMarkers() {
  const sp = [];
  const dp = [];
  const lp = [];
  for (const p of pairs) {
    let a = null;
    let b = null;
    if (p.src) {
      const v = displayPoint(p.src);
      sp.push(v.x, v.y, v.z);
      a = v;
    }
    if (p.dst) {
      const v = displayPoint(p.dst);
      dp.push(v.x, v.y, v.z);
      b = v;
    }
    if (a && b) lp.push(a.x, a.y, a.z, b.x, b.y, b.z);
  }
  setPointCloudData(srcGeo, sp);
  setPointCloudData(dstGeo, dp);
  setPointCloudData(lineGeo, lp);
}

// ---------------------------------------------------------------------------
// transform fields (xyz / rpy / 4x4 matrix stay in sync)
// ---------------------------------------------------------------------------
function setNumberInput(el, v) {
  // never clobber the field the user is currently typing in
  if (document.activeElement === el) return;
  el.value = numText(v);
}

function updateOrthoNote(R) {
  if (!tWarnEl) return;
  const Rt = CM.mat3Transpose(R);
  const G = CM.mat3Mul(Rt, R);
  let dev = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) dev = Math.max(dev, Math.abs(G[i][j] - (i === j ? 1 : 0)));
  }
  const warn = dev > 1e-4;
  tWarnEl.classList.toggle('hidden', !warn);
  tWarnEl.textContent = warn ? t('calib.notRotation') : '';
  return warn;
}

// syncFields: { xyz, rpy, matrix } - which editors to rewrite
function commitMat(m4, syncFields) {
  currentMat = m4;
  const { R, t: tr } = CM.mat4ToRt(m4);
  if (syncFields.matrix) matrixEl.value = fmtMatrix(m4);
  if (syncFields.xyz) {
    setNumberInput(tX, tr[0]);
    setNumberInput(tY, tr[1]);
    setNumberInput(tZ, tr[2]);
  }
  if (syncFields.rpy) {
    const rpy = CM.matToRpy(R);
    setNumberInput(tRoll, rpy[0]);
    setNumberInput(tPitch, rpy[1]);
    setNumberInput(tYaw, rpy[2]);
  }
  updateOrthoNote(R);
  refreshPreview();
  updateMarkers();
  updateErrors();
}

function onXyzInput() {
  const text = [tX.value, tY.value, tZ.value].map((v) => String(v).trim());
  if (text.some((v) => v === '')) return;    // mid-edit, do not zero the axis
  const tv = text.map(Number);
  if (tv.some((v) => !Number.isFinite(v))) return;
  const { R } = CM.mat4ToRt(currentMat);
  commitMat(CM.rtToMat4(R, tv), { matrix: true });
}

function onRpyInput() {
  const text = [tRoll.value, tPitch.value, tYaw.value].map((v) => String(v).trim());
  if (text.some((v) => v === '')) return;
  const rpy = text.map(Number);
  if (rpy.some((v) => !Number.isFinite(v))) return;
  const { t: tr } = CM.mat4ToRt(currentMat);
  commitMat(CM.rtToMat4(CM.rpyToMat(rpy), tr), { matrix: true });
}

function onMatrixInput() {
  const m = parseMatrix(matrixEl.value);
  if (!m) {
    setStatus(t('calib.matrixInvalid'), 'error');
    return;
  }
  setStatus('', '');
  commitMat(m, { xyz: true, rpy: true });
}

// ---------------------------------------------------------------------------
// solve / export
// ---------------------------------------------------------------------------
function autoApplyPreview() {
  const srcIds = new Set();
  const dstIds = new Set();
  for (const p of pairs) {
    if (p.src && p.src.cloudId) srcIds.add(p.src.cloudId);
    if (p.dst && p.dst.cloudId) dstIds.add(p.dst.cloudId);
  }
  if (srcIds.size === 0 && dstIds.size === 0) {
    // hand-typed pairs carry no cloud information: move everything except the
    // first cloud (or the only cloud, when there is just one)
    if (clouds.size === 0) return false;
    let first = clouds.size > 1;
    for (const c of clouds.values()) {
      c.applyT = !first;
      if (first) first = false;
    }
  } else {
    for (const c of clouds.values()) c.applyT = srcIds.has(c.id) && !dstIds.has(c.id);
  }
  renderCloudList();
  refreshPreview();
  return true;
}

function solve() {
  const partial = pairs.some((p) => (p.src && !p.dst) || (!p.src && p.dst));
  if (partial) {
    setSolveStatus(t('calib.errIncomplete'), 'error');
    return;
  }
  const rows = completePairs();
  if (rows.length < 3) {
    setSolveStatus(t('calib.errTooFew'), 'error');
    return;
  }
  const src = rows.map((p) => [p.src.x, p.src.y, p.src.z]);
  const dst = rows.map((p) => [p.dst.x, p.dst.y, p.dst.z]);
  let res;
  try {
    res = CM.solveRigid(src, dst);
  } catch (e) {
    setSolveStatus(t('calib.solveFail', { err: e && e.message ? e.message : String(e) }), 'error');
    return;
  }
  // respect a preview the user already configured; otherwise move the clouds
  // the source points came from
  if (![...clouds.values()].some((c) => c.applyT)) autoApplyPreview();
  commitMat(res.matrix, { xyz: true, rpy: true, matrix: true });
  setSolveStatus(t('calib.solveOk', {
    n: rows.length,
    rms: res.rms.toFixed(4),
    max: res.maxError.toFixed(4),
  }), 'ok');
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function calibrationData() {
  const rows = completePairs();
  const { R, t: tr } = CM.mat4ToRt(currentMat);
  const rpy = CM.matToRpy(R);
  const src = rows.map((p) => [p.src.x, p.src.y, p.src.z]);
  const dst = rows.map((p) => [p.dst.x, p.dst.y, p.dst.z]);
  const res = rows.length ? CM.residuals(currentMat, src, dst) : { errors: [], rms: 0, maxError: 0 };
  return {
    createdAt: new Date().toISOString(),
    clouds: [...clouds.values()].map((c) => ({
      fileName: c.fileName,
      points: c.count,
      sourcePoints: c.sourcePoints,
      step: c.step,
      center: c.center,
    })),
    transform: {
      translation: tr,
      rpy,
      // 4 rows of 4 (row-major)
      matrix: [0, 1, 2, 3].map((r) => currentMat.slice(r * 4, r * 4 + 4)),
    },
    stats: { pairs: rows.length, rms: res.rms, maxError: res.maxError },
    pairs: rows.map((p, i) => ({
      source: src[i],
      target: dst[i],
      residual: res.errors[i],
      sourceCloud: p.src.cloudId || null,
      targetCloud: p.dst.cloudId || null,
    })),
  };
}

async function exportResult(kind) {
  const data = calibrationData();
  const rows = data.transform.matrix;
  const name = `calibration-${timestamp()}.${kind}`;
  let text;
  let filters;
  if (kind === 'json') {
    text = JSON.stringify({
      tool: 'pcd-web-tool',
      type: 'extrinsic-calibration',
      convention: {
        transform: 'p_target = R * p_source + t',
        rpy: 'ZYX intrinsic: R = Rz(yaw) * Ry(pitch) * Rx(roll), degrees',
        matrix: '4x4 row-major, translation in the 4th column',
        units: 'm',
      },
      ...data,
    }, null, 2);
    filters = [{ name: 'JSON', extensions: ['json'] }];
  } else {
    const lines = [];
    lines.push('PCD Web Tool - Extrinsic Calibration');
    lines.push(`Date: ${data.createdAt}`);
    lines.push('Convention: p_target = R * p_source + t');
    lines.push('RPY: ZYX intrinsic (R = Rz(yaw) * Ry(pitch) * Rx(roll)), unit: deg');
    lines.push('Units: m (file coordinates)');
    lines.push('');
    lines.push('Clouds:');
    for (const c of data.clouds) {
      lines.push(`  ${c.fileName}  ${c.points} points` + (c.step > 1 ? ` (decimated 1/${c.step})` : ''));
    }
    lines.push('');
    lines.push('Translation (m) : ' + data.transform.translation.map((v) => v.toFixed(6)).join('  '));
    lines.push('RPY (deg)       : ' + data.transform.rpy.map((v) => v.toFixed(6)).join('  '));
    lines.push('Matrix (row-major):');
    for (const r of rows) lines.push('  ' + r.map((v) => v.toFixed(9).padStart(14)).join(' '));
    lines.push('');
    lines.push(`Pairs: ${data.stats.pairs}  RMS: ${data.stats.rms.toFixed(6)} m  Max: ${data.stats.maxError.toFixed(6)} m`);
    lines.push('');
    lines.push('Point pairs (source -> target, residual m):');
    for (let i = 0; i < data.pairs.length; i++) {
      const p = data.pairs[i];
      lines.push(`  #${i + 1} (${p.source.map((v) => v.toFixed(4)).join(', ')}) -> ` +
                 `(${p.target.map((v) => v.toFixed(4)).join(', ')})  err=${p.residual.toFixed(6)}`);
    }
    lines.push('');
    text = lines.join('\n');
    filters = [{ name: 'Text', extensions: ['txt'] }];
  }
  try {
    const saved = await window.api.calib.saveResult(name, filters, text);
    if (saved) setStatus(t('calib.saved', { file: saved }), 'ok');
  } catch (e) {
    setStatus(t('calib.saveFail', { err: e && e.message ? e.message : String(e) }), 'error');
  }
}

// ---------------------------------------------------------------------------
// UI wiring
// ---------------------------------------------------------------------------
$('btn-add-pcd').addEventListener('click', async () => {
  try {
    await window.api.calib.addFiles();
  } catch (e) {
    setStatus(t('calib.loadFail', { err: e && e.message ? e.message : String(e) }), 'error');
  }
});

// one frame from every lidar that is currently receiving (green). Main decides
// whom it can reach; the clouds arrive through the same `calib-cloud` channel
// as PCD files, so picking / solving / exporting is unchanged.
$('btn-capture').addEventListener('click', async () => {
  const btn = $('btn-capture');
  if (btn.disabled) return;
  btn.disabled = true;
  setStatus(t('calib.capturing'), '');
  try {
    const res = await window.api.calib.capture();
    if (res && res.paused) {
      setStatus(t('calib.capturePaused'), 'error');
    } else if (res && res.none) {
      setStatus(t('calib.captureNone'), 'error');
    } else if (res && res.added > 0) {
      setStatus(t('calib.captured', { n: res.added }), 'ok');
    } else {
      setStatus(t('calib.captureFailed'), 'error');
    }
  } catch (e) {
    setStatus(t('calib.captureFail', { err: e && e.message ? e.message : String(e) }), 'error');
  } finally {
    btn.disabled = false;
  }
});
$('btn-reset').addEventListener('click', () => fitView());
function setAllApply(on) {
  for (const c of clouds.values()) c.applyT = on;
  renderCloudList();
  refreshPreview();
  updateMarkers();
  updateErrors();
}
applyAllBtn.addEventListener('click', () => setAllApply(true));
applyNoneBtn.addEventListener('click', () => setAllApply(false));
$('btn-fullscreen').addEventListener('click', () => window.api.viewer.toggleFullscreen());
btnSolve.addEventListener('click', solve);
$('btn-add-pair').addEventListener('click', () => {
  ensureRow(pairs.length);
  selectedRow = pairs.length - 1;
  activeRow = selectedRow;
  activeSide = 'src';
  renderPairTable();
  updateEditor();
  updateMarkers();
});
$('btn-clear-pairs').addEventListener('click', () => {
  pairs = [];
  activeRow = 0;
  activeSide = 'src';
  selectedRow = -1;
  renderPairTable();
  updateEditor();
  updateMarkers();
});
$('btn-del-pair').addEventListener('click', () => {
  if (selectedRow >= 0) deletePair(selectedRow);
});
btnPickSrc.addEventListener('click', () => {
  if (selectedRow < 0) return;
  activeRow = selectedRow;
  activeSide = 'src';
  updatePickBadge();
  updateEditor();
});
btnPickDst.addEventListener('click', () => {
  if (selectedRow < 0) return;
  activeRow = selectedRow;
  activeSide = 'dst';
  updatePickBadge();
  updateEditor();
});
for (const el of [...edSrc, ...edDst]) {
  el.addEventListener('change', onEditorInput);
}
[tX, tY, tZ].forEach((el) => el.addEventListener('change', onXyzInput));
[tRoll, tPitch, tYaw].forEach((el) => el.addEventListener('change', onRpyInput));
matrixEl.addEventListener('change', onMatrixInput);
$('btn-reset-t').addEventListener('click', () => {
  commitMat(IDENTITY4.slice(), { xyz: true, rpy: true, matrix: true });
  setStatus(t('calib.identityDone'), 'ok');
});
$('btn-copy').addEventListener('click', async () => {
  try {
    await window.api.copyText(matrixEl.value);
    setStatus(t('calib.copied'), 'ok');
  } catch (e) {
    setStatus(t('calib.copyFail'), 'error');
  }
});
$('btn-export-json').addEventListener('click', () => exportResult('json'));
$('btn-export-txt').addEventListener('click', () => exportResult('txt'));
psizeEl.addEventListener('input', () => {
  pointSize = Number(psizeEl.value) || 2;
  psizeValEl.textContent = String(pointSize);
  for (const c of clouds.values()) c.obj.material.size = pointSize;
});

// ---------------------------------------------------------------------------
// IPC: clouds + load status
// ---------------------------------------------------------------------------
window.api.calib.onCloud((payload, buf) => {
  try {
    onCloud(payload, buf);
  } catch (e) {
    console.error('calib cloud failed:', e);
    setStatus(t('calib.loadFail', { err: e && e.message ? e.message : String(e) }), 'error');
  }
});

// main replaced a cloud (re-capturing the same lidar) or dropped it itself
window.api.calib.onCloudRemoved((id) => {
  dropLocalCloud(id);
});

window.api.calib.onStatus((m) => {
  if (!m) return;
  if (m.phase === 'start') {
    setStatus(t('calib.loading', { file: m.file }), '');
  } else if (m.phase === 'fail') {
    setStatus(t('calib.loadFail', { err: `${m.file}: ${m.error || '?'}` }), 'error');
  } else if (m.phase === 'capture-start') {
    setStatus(t('calib.capturingOne', { label: m.label }), '');
  } else if (m.phase === 'capture-fail') {
    setStatus(t('calib.captureOneFail', { label: m.label, err: m.error || '?' }), 'error');
  } else if (m.phase === 'done') {
    const n = Array.isArray(m.added) ? m.added.length : 0;
    const failed = Number(m.failed) || 0;
    if (n > 0) {
      setStatus(
        failed > 0 ? t('calib.loadedPartial', { n, failed }) : t('calib.loaded', { n }),
        failed > 0 ? '' : 'ok',
      );
    }
    // when everything failed the per-file error is already on screen
  }
});

window.api.lang.onChanged((lang) => {
  window.i18n.setLang(lang);
  document.title = t('calib.title');
  renderCloudList();
  renderPairTable();
  updateEditor();
});

// ---------------------------------------------------------------------------
// drag & drop: any number of .pcd files
// ---------------------------------------------------------------------------
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  wrap.classList.add('drop-hover');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) wrap.classList.remove('drop-hover');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  wrap.classList.remove('drop-hover');
  const files = e.dataTransfer && e.dataTransfer.files ? [...e.dataTransfer.files] : [];
  const paths = [];
  let noPath = 0;
  for (const f of files) {
    if (!/\.pcd$/i.test(f.name)) continue;
    const p = window.api.file.path(f);
    if (!p) { noPath++; continue; }
    paths.push(p);
  }
  if (noPath > 0) setStatus(t('calib.dropNoPath'), 'error');
  if (paths.length > 0) {
    window.api.calib.addPaths(paths).catch((err) => {
      setStatus(t('calib.loadFail', { err: err && err.message ? err.message : String(err) }), 'error');
    });
  }
});

// ---------------------------------------------------------------------------
// resize + render loop
// ---------------------------------------------------------------------------
function onResize() {
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (w <= 0 || h <= 0) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  controls.handleResize();   // TrackballControls caches the canvas rect
}
window.addEventListener('resize', onResize);

// keyboard navigation, shared with the viewer (camera-nav.js): WASD move,
// arrow keys first-person rotation, Q/E roll. No crosshair / Space here;
// move speed = the viewer's default 8 m/s. Input editing (pair coordinates,
// transform fields) is guarded by isTypingTarget inside the module.
const cameraNav = createCameraNav({ camera, controls });
const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  cameraNav.handleKeys(dt);
  controls.update();
  renderer.render(scene, camera);
}

// initial state
matrixEl.value = fmtMatrix(currentMat);
commitMat(currentMat, { xyz: true, rpy: true, matrix: false });
renderPairTable();
updateEditor();
updateHud();
animate();

// scene access for debugging/automation (the window has no other introspection
// path: everything above is module scoped)
window.__calib = {
  scene,
  camera,
  renderer,
  clouds,
  get pairs() { return pairs; },
  get origin() { return origin; },
  get matrix() { return currentMat; },
};
