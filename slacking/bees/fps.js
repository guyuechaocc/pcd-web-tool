/* 番外 · 悄悄打点云：第一人称点云射击（Three.js r185 · vendor 本地拷贝）
   PCD 解析复用 viewer 同款 pcd.js + pcd-web-worker.js（原样拷贝，worker 收 File）。
   命中判定：点云体素化 + 准星射线 3D-DDA 步进，首个 occupied 格整格爆散；
   碰撞判定：相机所在体素格 occupied 即坠机（打碎的格子可穿越）。
   视角：Pointer Lock（Esc 原生释放 → 暂停菜单），失败降级右键拖动。
   世界 Z-up（viewer 默认）；多帧回放文件取第 0 帧当静态竞技场。 */
import * as THREE from './vendor/three.module.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const canvas = $('game');
const el = {
  topfill: $('topfill'), banner: $('banner'), veil: $('veil'), tip: $('tip'),
  vignette: $('vignette'), crosshair: $('crosshair'),
  score: $('hud-score'), combo: $('hud-combo'), destr: $('hud-destr'),
  lives: $('hud-lives'), file: $('hud-file'),
  start: $('screen-start'), play: $('screen-play'), result: $('screen-result'),
  drop: $('drop'), fileInput: $('file'), loadState: $('load-state'),
  btnPick: $('btn-pick'), btnEnter: $('btn-enter'),
  btnResume: $('btn-resume'), btnEnd: $('btn-end'), btnReload: $('btn-reload'),
  btnRetry: $('btn-retry'), btnReload2: $('btn-reload2'), btnMute: $('btn-mute'),
  startHi: $('start-hi'), resScore: $('res-score'), resBadge: $('res-badge'),
  resSum: $('res-sum'), resHi: $('res-hi'), resNew: $('res-new'),
};

/* ---- 常量与运行状态 ---- */
const MAX_LIVES = 3;
const FIRE_CD = 0.13;
const VOXEL_DIV = 160;        // 格子尺寸 = 包围盒最长边 / 160
const MOUSE_SENS = 0.0022;
const PITCH_LIMIT = 1.5;
const Z_AXIS = new THREE.Vector3(0, 0, 1);

let state = 'start';          // start | play | result
let paused = false;
let cloud = null;             // { count, rgb: F32|null, meta }
let vox = null;               // { cell, min, nx, ny, nz, cells: Map, destroyed: Set, destroyedPoints }
let aliveAttr = null;
let score = 0, combo = 0, comboT = 0, lives = MAX_LIVES;
let shots = 0, hitShots = 0, playTime = 0, invuln = 0, fireCd = 0;
let baseSpeed = 8, diag = 10;
let hi = 0;
try { hi = +(localStorage.getItem('pointfps-hi') || 0); } catch (e) { /* 隐私模式等 */ }

/* ---- 音效：WebAudio 合成（移植 2D 版） ---- */
const Sfx = (() => {
  let ctx = null, master = null, noise = null;
  let muted = false;
  try { muted = localStorage.getItem('pointfps-muted') === '1'; } catch (e) { /* 同上 */ }
  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain(); master.gain.value = muted ? 0 : 0.5; master.connect(ctx.destination);
      noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.4), ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
  }
  function tone(type, f0, f1, dur, vol, t0 = 0) {
    if (!ctx) return;
    const t = ctx.currentTime + t0;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
  }
  function hiss(dur, vol, freq, type = 'bandpass', t0 = 0) {
    if (!ctx) return;
    const t = ctx.currentTime + t0;
    const s = ctx.createBufferSource(); s.buffer = noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur + 0.02);
  }
  return {
    ensure,
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      if (master) master.gain.value = muted ? 0 : 0.5;
      try { localStorage.setItem('pointfps-muted', muted ? '1' : '0'); } catch (e) { /* 同上 */ }
      return muted;
    },
    shoot() { tone('square', 760, 190, 0.08, 0.09); },
    hit() { hiss(0.16, 0.22, 1400); tone('triangle', 320, 70, 0.14, 0.16); },
    boom() { hiss(0.5, 0.35, 420, 'lowpass'); tone('sine', 130, 32, 0.5, 0.3); },
    milestone() { [523, 659, 784].forEach((f, i) => tone('triangle', f, f, 0.12, 0.14, i * 0.09)); },
  };
})();

/* ---- Three.js 基础：透视相机 + 点云着色器（强度色带 / 真彩，带 aAlive 与距离衰减） ---- */
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
} catch (e) {
  el.start.querySelector('.desc').textContent = '当前浏览器不支持 WebGL，无法起飞。';
  el.btnPick.disabled = true;
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x05090c, 1);
const scene = new THREE.Scene();
const FOV = 70;
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 1000);
camera.up.copy(Z_AXIS); // 点云 Z-up

const uPointSize = { value: 0.1 };   // 世界单位点尺寸
const uScale = { value: 400 };       // 投影换算：drawingBufferHeight/2 / tan(fov/2)
const uValueMin = { value: 0 };
const uValueMax = { value: 255 };

const VERT_HEAD = `
  attribute float aAlive;
  uniform float uPointSize;
  uniform float uScale;
`;
const VERT_BODY = `
  if (aAlive < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uPointSize * uScale / max(0.1, -mv.z), 1.0, 48.0);
`;
const matIntensity = new THREE.ShaderMaterial({
  uniforms: { uPointSize, uScale, uValueMin, uValueMax },
  vertexShader: `
    ${VERT_HEAD}
    attribute float value;
    uniform float uValueMin;
    uniform float uValueMax;
    varying float vT;
    void main() {
      vT = clamp((value - uValueMin) / max(uValueMax - uValueMin, 1e-6), 0.0, 1.0);
      ${VERT_BODY}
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
const matRgb = new THREE.ShaderMaterial({
  uniforms: { uPointSize, uScale },
  vertexShader: `
    ${VERT_HEAD}
    attribute vec3 pcdColor;
    varying vec3 vColor;
    void main() {
      vColor = pcdColor / 255.0;
      ${VERT_BODY}
    }
  `,
  fragmentShader: `
    varying vec3 vColor;
    void main() { gl_FragColor = vec4(vColor, 1.0); }
  `,
});
let cloudPoints = null;

/* 强度色带 JS 版（爆炸粒子取色用） */
function rampColor(t) {
  const lo = [0.05, 0.25, 1.0], mid = [0.0, 1.0, 0.45], hi = [1.0, 0.2, 0.05];
  const mix = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
  const c = t < 0.5 ? mix(lo, mid, t * 2) : mix(mid, hi, (t - 0.5) * 2);
  return new THREE.Color(c[0], c[1], c[2]);
}

/* ---- 爆炸粒子池（加色混合，颜色乘衰减系数淡出） ---- */
const glowTex = (() => {
  const s = 64, c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,.85)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const P_N = 300;
const pPos = new Float32Array(P_N * 3);
const pCol = new Float32Array(P_N * 3);
const pBase = new Float32Array(P_N * 3);
const pVel = new Float32Array(P_N * 3);
const pLife = new Float32Array(P_N);
const pMax = new Float32Array(P_N);
let pHead = 0;
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
sparkGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3).setUsage(THREE.DynamicDrawUsage));
const sparkMat = new THREE.PointsMaterial({
  size: 0.5, map: glowTex, transparent: true, depthWrite: false,
  blending: THREE.AdditiveBlending, vertexColors: true, sizeAttenuation: true,
});
const sparks = new THREE.Points(sparkGeo, sparkMat);
sparks.frustumCulled = false;
sparks.renderOrder = 4;
scene.add(sparks);

function burst(p, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const k = pHead; pHead = (pHead + 1) % P_N;
    const a = Math.random() * Math.PI * 2, b = Math.acos(Math.random() * 2 - 1);
    const v = speed * (0.25 + Math.random() * 0.75);
    pPos[k * 3] = p.x; pPos[k * 3 + 1] = p.y; pPos[k * 3 + 2] = p.z;
    pVel[k * 3] = Math.sin(b) * Math.cos(a) * v;
    pVel[k * 3 + 1] = Math.sin(b) * Math.sin(a) * v;
    pVel[k * 3 + 2] = Math.cos(b) * v;
    pBase[k * 3] = color.r; pBase[k * 3 + 1] = color.g; pBase[k * 3 + 2] = color.b;
    pLife[k] = pMax[k] = 0.45 + Math.random() * 0.45;
  }
}
function updateParticles(dt) {
  let dirty = false;
  for (let k = 0; k < P_N; k++) {
    if (pLife[k] <= 0) continue;
    pLife[k] -= dt;
    const f = Math.max(0, pLife[k] / pMax[k]);
    const damp = Math.max(0, 1 - 2.2 * dt);
    for (let j = 0; j < 3; j++) {
      pPos[k * 3 + j] += pVel[k * 3 + j] * dt;
      pVel[k * 3 + j] *= damp;
      pCol[k * 3 + j] = pBase[k * 3 + j] * f;
    }
    dirty = true;
  }
  if (dirty) {
    sparkGeo.attributes.position.needsUpdate = true;
    sparkGeo.attributes.color.needsUpdate = true;
  }
}

/* ---- 曳光线池 ---- */
const tracers = [];
for (let i = 0; i < 6; i++) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3).setUsage(THREE.DynamicDrawUsage));
  const m = new THREE.LineBasicMaterial({ color: 0xd8fff0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthTest: false });
  const line = new THREE.Line(g, m);
  line.frustumCulled = false;
  line.renderOrder = 5;
  line.visible = false;
  scene.add(line);
  tracers.push({ line, life: 0 });
}
let tracerHead = 0;
function fireTracer(from, to) {
  const t = tracers[tracerHead]; tracerHead = (tracerHead + 1) % tracers.length;
  const a = t.line.geometry.attributes.position;
  a.array.set([from.x, from.y, from.z, to.x, to.y, to.z]);
  a.needsUpdate = true;
  t.line.visible = true;
  t.life = 0.09;
}
function updateTracers(dt) {
  for (const t of tracers) {
    if (t.life <= 0) continue;
    t.life -= dt;
    t.line.material.opacity = Math.max(0, t.life / 0.09) * 0.85;
    if (t.life <= 0) t.line.visible = false;
  }
}

/* ---- PCD 加载：worker 协议 open → full/stream，均只取第 0 帧 ---- */
let loadSeq = 0;
function loadFile(file) {
  if (!/\.pcd$/i.test(file.name)) {
    setLoadState('只接受 .pcd 文件', 'err');
    return;
  }
  const seq = ++loadSeq;
  setLoadState(`解析中… ${file.name}`, '');
  el.btnEnter.disabled = true;
  const worker = new Worker('pcd-web-worker.js');
  const id = 1;
  worker.onmessage = (e) => {
    const msg = e.data;
    if (msg.id !== id) return;
    worker.terminate();
    if (seq !== loadSeq) return;
    if (!msg.ok) { setLoadState('解析失败：' + msg.error, 'err'); return; }
    try {
      buildCloud(msg, file.name);
    } catch (err) {
      setLoadState('构建场景失败：' + (err.message || err), 'err');
    }
  };
  worker.onerror = (e) => {
    worker.terminate();
    if (seq === loadSeq) setLoadState('worker 错误：' + (e.message || '未知'), 'err');
  };
  worker.postMessage({ type: 'open', id, file });
}
function setLoadState(text, cls) {
  el.loadState.textContent = text;
  el.loadState.className = 'load-state' + (cls ? ' ' + cls : '');
}

function buildCloud(opened, name) {
  let pos, values, rgbArr, count, meta, ranges;
  let fullColumns = null;
  if (opened.mode === 'full') {
    const r = opened.result;
    meta = r.meta;
    const ax = meta.axes;
    const cx = r.columns[ax.x], cy = r.columns[ax.y], cz = r.columns[ax.z];
    count = cx.length;
    pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = cx[i]; pos[i * 3 + 1] = cy[i]; pos[i * 3 + 2] = cz[i];
    }
    ranges = meta.fieldRanges || {};
    rgbArr = r.rgb || null;
    values = null; // 下面按 ranges 选字段
    fullColumns = r.columns;
  } else {
    meta = opened.meta;
    const f = opened.frame;
    count = f.count;
    const buf = new Float32Array(f.buf.buffer, f.buf.byteOffset, count * 4);
    pos = new Float32Array(count * 3);
    values = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = buf[i * 4]; pos[i * 3 + 1] = buf[i * 4 + 1]; pos[i * 3 + 2] = buf[i * 4 + 2];
      values[i] = buf[i * 4 + 3];
    }
    rgbArr = f.rgbBuf ? new Float32Array(f.rgbBuf.buffer, f.rgbBuf.byteOffset, count * 3) : null;
    ranges = f.ranges || {};
  }
  /* 标量色带字段：优先 intensity，否则第一个非轴字段 */
  let valueField = ranges.intensity ? 'intensity'
    : Object.keys(ranges).find((k) => !['x', 'y', 'z', 'rgb', 'rgba'].includes(k)) || null;
  const [vmin, vmax] = valueField && ranges[valueField] ? ranges[valueField] : [0, 255];
  if (!values) {
    values = fullColumns && valueField && fullColumns[valueField]
      ? fullColumns[valueField] : new Float32Array(count).fill((vmin + vmax) / 2);
  }
  uValueMin.value = vmin; uValueMax.value = vmax;

  /* 体素化 */
  const min = new THREE.Vector3(...meta.bounds.min);
  const max = new THREE.Vector3(...meta.bounds.max);
  const dims = max.clone().sub(min);
  diag = Math.max(dims.length(), 1e-3);
  const cell = Math.max(dims.x, dims.y, dims.z) / VOXEL_DIV || 1;
  const nx = Math.max(1, Math.ceil(dims.x / cell));
  const ny = Math.max(1, Math.ceil(dims.y / cell));
  const nz = Math.max(1, Math.ceil(dims.z / cell));
  const cells = new Map();
  for (let i = 0; i < count; i++) {
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((pos[i * 3] - min.x) / cell)));
    const iy = Math.min(ny - 1, Math.max(0, Math.floor((pos[i * 3 + 1] - min.y) / cell)));
    const iz = Math.min(nz - 1, Math.max(0, Math.floor((pos[i * 3 + 2] - min.z) / cell)));
    const key = ix + nx * (iy + ny * iz);
    let arr = cells.get(key);
    if (!arr) { arr = []; cells.set(key, arr); }
    arr.push(i);
  }
  vox = { cell, min, nx, ny, nz, cells, destroyed: new Set(), destroyedPoints: 0 };

  /* 几何与材质 */
  if (cloudPoints) {
    scene.remove(cloudPoints);
    cloudPoints.geometry.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  aliveAttr = new THREE.BufferAttribute(new Float32Array(count).fill(1), 1);
  aliveAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aAlive', aliveAttr);
  if (rgbArr) {
    geo.setAttribute('pcdColor', new THREE.BufferAttribute(rgbArr, 3));
  } else {
    geo.setAttribute('value', new THREE.BufferAttribute(values, 1));
  }
  cloudPoints = new THREE.Points(geo, rgbArr ? matRgb : matIntensity);
  cloudPoints.frustumCulled = false;
  scene.add(cloudPoints);

  uPointSize.value = cell * 0.55;
  sparkMat.size = cell * 0.5;
  baseSpeed = Math.min(60, Math.max(1, diag / 18));
  camera.near = diag / 2000;
  camera.far = diag * 8;
  camera.updateProjectionMatrix();

  /* 出生点：云外框住全景，望向中心 */
  const center = min.clone().add(max).multiplyScalar(0.5);
  const off = new THREE.Vector3(0.8, -1, 0.5).normalize();
  spawnPos.copy(center).addScaledVector(off, diag * 0.8);
  const d = center.clone().sub(spawnPos).normalize();
  spawnPitch = Math.asin(THREE.MathUtils.clamp(d.z, -1, 1));
  spawnYaw = Math.atan2(-d.x, d.y);

  cloud = { count, rgb: rgbArr, meta, pos, values, vmin, vmax };
  const frameNote = meta.frameCount > 1 ? ` · 多帧取第 0 帧` : '';
  setLoadState(`${name} · ${count.toLocaleString()} 点 · ${dims.x.toFixed(1)}×${dims.y.toFixed(1)}×${dims.z.toFixed(1)} m${frameNote}`, 'ok');
  el.btnEnter.disabled = false;
  el.file.textContent = `${name} · ${count.toLocaleString()} 点`;
}

/* ---- 玩家 / 视角（Z-up：yaw 绕 Z，pitch 为仰角） ---- */
const spawnPos = new THREE.Vector3();
let spawnYaw = 0, spawnPitch = 0;
const pos = new THREE.Vector3();
let yaw = 0, pitch = 0;
const lookDir = new THREE.Vector3();
function calcDir() {
  const cp = Math.cos(pitch);
  lookDir.set(-Math.sin(yaw) * cp, Math.cos(yaw) * cp, Math.sin(pitch));
  return lookDir;
}
function respawn() {
  pos.copy(spawnPos);
  yaw = spawnYaw; pitch = spawnPitch;
  firing = false;
}

/* ---- 体素射线步进（Amanatides & Woo DDA） ---- */
const hitPoint = new THREE.Vector3();
function raycastVoxel(origin, dir, maxDist) {
  const { cell, min, nx, ny, nz, cells, destroyed } = vox;
  let ix = Math.floor((origin.x - min.x) / cell);
  let iy = Math.floor((origin.y - min.y) / cell);
  let iz = Math.floor((origin.z - min.z) / cell);
  const stepX = dir.x > 0 ? 1 : -1, stepY = dir.y > 0 ? 1 : -1, stepZ = dir.z > 0 ? 1 : -1;
  const tdx = dir.x !== 0 ? Math.abs(cell / dir.x) : Infinity;
  const tdy = dir.y !== 0 ? Math.abs(cell / dir.y) : Infinity;
  const tdz = dir.z !== 0 ? Math.abs(cell / dir.z) : Infinity;
  let tmx = dir.x !== 0 ? ((min.x + (ix + (stepX > 0 ? 1 : 0)) * cell) - origin.x) / dir.x : Infinity;
  let tmy = dir.y !== 0 ? ((min.y + (iy + (stepY > 0 ? 1 : 0)) * cell) - origin.y) / dir.y : Infinity;
  let tmz = dir.z !== 0 ? ((min.z + (iz + (stepZ > 0 ? 1 : 0)) * cell) - origin.z) / dir.z : Infinity;
  let t = 0;
  for (let i = 0; i < 1024 && t <= maxDist; i++) {
    if (ix >= 0 && iy >= 0 && iz >= 0 && ix < nx && iy < ny && iz < nz) {
      const key = ix + nx * (iy + ny * iz);
      if (cells.has(key) && !destroyed.has(key)) {
        hitPoint.copy(origin).addScaledVector(dir, t);
        return key;
      }
    }
    if (tmx < tmy && tmx < tmz) { ix += stepX; t = tmx; tmx += tdx; }
    else if (tmy < tmz) { iy += stepY; t = tmy; tmy += tdy; }
    else { iz += stepZ; t = tmz; tmz += tdz; }
  }
  return -1;
}
/* 碰撞：相机周围 playerRadius 球覆盖的格子里有 occupied 即坠机 */
function collides() {
  const { cell, min, nx, ny, nz, cells, destroyed } = vox;
  const r = cell * 0.55;
  const x0 = Math.floor((pos.x - r - min.x) / cell), x1 = Math.floor((pos.x + r - min.x) / cell);
  const y0 = Math.floor((pos.y - r - min.y) / cell), y1 = Math.floor((pos.y + r - min.y) / cell);
  const z0 = Math.floor((pos.z - r - min.z) / cell), z1 = Math.floor((pos.z + r - min.z) / cell);
  for (let iz = z0; iz <= z1; iz++)
    for (let iy = y0; iy <= y1; iy++)
      for (let ix = x0; ix <= x1; ix++) {
        if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) continue;
        const key = ix + nx * (iy + ny * iz);
        if (cells.has(key) && !destroyed.has(key)) return true;
      }
  return false;
}

/* ---- 射击与破坏 ---- */
const milestones = new Set();
function shoot() {
  shots++; fireCd = FIRE_CD;
  Sfx.shoot();
  const dir = calcDir();
  const key = raycastVoxel(pos, dir, diag * 2);
  const from = pos.clone().addScaledVector(dir, vox.cell * 2);
  if (key >= 0) {
    fireTracer(from, hitPoint);
    destroyCell(key);
  } else {
    fireTracer(from, pos.clone().addScaledVector(dir, diag * 0.4));
    if (combo > 0) { combo = 0; syncHud(); }
  }
}
function destroyCell(key) {
  const idxs = vox.cells.get(key);
  vox.destroyed.add(key);
  const alive = aliveAttr.array;
  let vr = 0, vg = 0, vb = 0, vn = 0;
  for (const i of idxs) {
    alive[i] = 0;
    if (cloud.rgb) {
      vr += cloud.rgb[i * 3]; vg += cloud.rgb[i * 3 + 1]; vb += cloud.rgb[i * 3 + 2];
    } else {
      vn += cloud.values[i];
    }
  }
  aliveAttr.needsUpdate = true;
  vox.destroyedPoints += idxs.length;
  const color = cloud.rgb
    ? new THREE.Color(vr / idxs.length / 255, vg / idxs.length / 255, vb / idxs.length / 255)
    : rampColor(THREE.MathUtils.clamp((vn / idxs.length - cloud.vmin) / Math.max(cloud.vmax - cloud.vmin, 1e-6), 0, 1));
  burst(hitPoint, color, 24, vox.cell * 10);
  combo = comboT > 0 ? Math.min(combo + 1, 8) : 1;
  comboT = 2.0;
  score += 10 * combo;
  hitShots++;
  Sfx.hit();
  el.crosshair.classList.add('hit');
  clearTimeout(shootFlashTimer);
  shootFlashTimer = setTimeout(() => el.crosshair.classList.remove('hit'), 120);
  const pct = vox.destroyedPoints / cloud.count * 100;
  for (const m of [25, 50, 75]) {
    if (pct >= m && !milestones.has(m)) {
      milestones.add(m);
      Sfx.milestone();
      showBanner(`破坏率 ${m}%`);
    }
  }
  if (pct >= 100 && !milestones.has(100)) {
    milestones.add(100);
    score += 500;
    Sfx.milestone();
    showBanner('点云已清空 +500', 2500);
  }
  syncHud();
}
let shootFlashTimer = 0;

/* ---- 坠机 / 结算 ---- */
function die() {
  lives--; invuln = 2.5;
  burst(pos, new THREE.Color(0x2ee6a6), 40, vox.cell * 14);
  Sfx.boom();
  el.vignette.classList.add('flash');
  setTimeout(() => el.vignette.classList.remove('flash'), 120);
  if (lives <= 0) { endGame(); return; }
  respawn();
  showBanner(`坠机 · 剩余生命 ${lives}`);
  syncHud();
}
function fmtTime(s) {
  s = Math.max(0, Math.floor(s));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function endGame() {
  state = 'result';
  firing = false;
  if (document.pointerLockElement) document.exitPointerLock();
  const isRecord = score > hi;
  if (isRecord) {
    hi = score;
    try { localStorage.setItem('pointfps-hi', String(hi)); } catch (e) { /* 隐私模式等 */ }
  }
  const pct = cloud ? (vox.destroyedPoints / cloud.count * 100) : 0;
  const acc = shots ? Math.round(hitShots / shots * 100) : 0;
  el.resScore.textContent = score;
  el.resBadge.textContent = `破坏率 ${pct.toFixed(1)}% · 命中率 ${acc}% · 用时 ${fmtTime(playTime)}`;
  el.resSum.textContent = pct >= 75 ? '点云被你打成了筛子，工位传说。'
    : pct >= 25 ? '手感火热，老板已经注意到你的屏幕了。'
    : '点云还在，下次打得更准一点。';
  el.resHi.textContent = hi;
  el.resNew.classList.toggle('hidden', !isRecord);
  showScreen('result');
}

/* ---- HUD / 屏幕 / 暂停 ---- */
el.lives.innerHTML = '<i class="life"></i>'.repeat(MAX_LIVES);
function syncHud() {
  el.score.textContent = score;
  el.combo.textContent = '×' + Math.max(1, combo);
  const pct = cloud ? vox.destroyedPoints / cloud.count * 100 : 0;
  el.destr.textContent = pct.toFixed(1);
  [...el.lives.children].forEach((s, i) => s.classList.toggle('lost', i >= lives));
  el.topfill.style.width = pct + '%';
}
let bannerTimer = 0;
function showBanner(text, hold = 1600) {
  el.banner.textContent = text;
  el.banner.classList.add('show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => el.banner.classList.remove('show'), hold);
}
function showScreen(name) {
  el.start.classList.toggle('hidden', name !== 'start');
  el.play.classList.toggle('hidden', name !== 'play');
  el.result.classList.toggle('hidden', name !== 'result');
}
function setPaused(v) {
  if (state !== 'play') return;
  paused = v;
  keys.clear(); firing = false; rightDrag = false;
  el.veil.classList.toggle('hidden', !v);
}
function resetRun() {
  score = 0; combo = 0; comboT = 0; lives = MAX_LIVES;
  shots = 0; hitShots = 0; playTime = 0; invuln = 2.5; fireCd = 0;
  milestones.clear();
  if (aliveAttr) { aliveAttr.array.fill(1); aliveAttr.needsUpdate = true; }
  if (vox) { vox.destroyed.clear(); vox.destroyedPoints = 0; }
  pLife.fill(0); pCol.fill(0);
  sparkGeo.attributes.color.needsUpdate = true;
  respawn();
  syncHud();
}
function enterGame() {
  if (!cloud) return;
  Sfx.ensure();
  resetRun();
  state = 'play';
  paused = false;
  el.veil.classList.add('hidden');
  showScreen('play');
  lockPointer();
}

/* ---- Pointer Lock：Esc 原生释放；失败降级右键拖动 ---- */
let locked = false, fallbackLook = false, rightDrag = false;
function lockPointer(retry = true) {
  if (fallbackLook) { setPaused(false); return; }
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => {
      // Esc 解锁后 Chrome 有 ~1s 重锁冷却：稍候重试一次，仍失败才降级拖动转向
      if (retry && state === 'play') setTimeout(() => lockPointer(false), 1300);
      else enableFallback();
    });
  } catch (e) { enableFallback(); }
}
function enableFallback() {
  fallbackLook = true;
  el.tip.textContent = 'WASD 移动 · 按住右键转向 · 左键射击 · P 暂停';
  if (state === 'play') setPaused(false);
}
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (locked) {
    if (state === 'play') setPaused(false);
  } else if (state === 'play' && !paused) {
    setPaused(true); // Esc 释放鼠标 → 暂停菜单
  }
});
document.addEventListener('pointerlockerror', () => enableFallback());

/* ---- 输入 ---- */
const keys = new Set();
let firing = false;
addEventListener('keydown', (e) => {
  if (e.code === 'Space') e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyM') { Sfx.ensure(); Sfx.toggle(); syncMuteBtn(); }
  if (e.code === 'KeyP' && state === 'play') {
    if (locked) document.exitPointerLock();
    else setPaused(!paused);
  }
  if (e.code === 'Enter') {
    if (state === 'start' && cloud) enterGame();
    else if (state === 'result') enterGame();
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); firing = false; rightDrag = false; });

document.addEventListener('mousemove', (e) => {
  if (state !== 'play' || paused) return;
  if (!locked && !rightDrag) return;
  yaw -= e.movementX * MOUSE_SENS;
  pitch = THREE.MathUtils.clamp(pitch - e.movementY * MOUSE_SENS, -PITCH_LIMIT, PITCH_LIMIT);
});
canvas.addEventListener('mousedown', (e) => {
  if (state !== 'play' || paused) return;
  if (e.button === 0 && (locked || fallbackLook)) firing = true;
  if (e.button === 2 && fallbackLook) rightDrag = true;
});
addEventListener('mouseup', (e) => {
  if (e.button === 0) firing = false;
  if (e.button === 2) rightDrag = false;
});
stage.addEventListener('contextmenu', (e) => e.preventDefault());

el.btnResume.addEventListener('click', () => { Sfx.ensure(); lockPointer(); if (fallbackLook) setPaused(false); });
el.btnEnd.addEventListener('click', endGame);
el.btnRetry.addEventListener('click', enterGame);
function backToDrop() {
  state = 'start';
  firing = false;
  if (document.pointerLockElement) document.exitPointerLock();
  el.btnEnter.disabled = true;
  setLoadState('拖入新的 .pcd 文件', '');
  showScreen('start');
}
el.btnReload.addEventListener('click', backToDrop);
el.btnReload2.addEventListener('click', backToDrop);
function syncMuteBtn() {
  el.btnMute.classList.toggle('muted', Sfx.muted);
  el.btnMute.setAttribute('aria-pressed', String(Sfx.muted));
  el.btnMute.title = Sfx.muted ? '音效已静音 · 点击开启' : '音效播放中 · 点击静音';
}
el.btnMute.addEventListener('click', () => { Sfx.ensure(); Sfx.toggle(); syncMuteBtn(); });
syncMuteBtn();

/* ---- 文件拖放 / 选择 ---- */
el.btnPick.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', () => {
  if (el.fileInput.files[0]) loadFile(el.fileInput.files[0]);
  el.fileInput.value = '';
});
let dropDepth = 0;
el.drop.addEventListener('dragenter', (e) => { e.preventDefault(); dropDepth++; el.drop.classList.add('drop-hover'); });
el.drop.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
el.drop.addEventListener('dragleave', () => { if (--dropDepth <= 0) { dropDepth = 0; el.drop.classList.remove('drop-hover'); } });
el.drop.addEventListener('drop', (e) => {
  e.preventDefault(); dropDepth = 0;
  el.drop.classList.remove('drop-hover');
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) loadFile(f);
});
addEventListener('dragover', (e) => { if (state === 'start') e.preventDefault(); });
addEventListener('drop', (e) => { if (state === 'start') e.preventDefault(); });
el.btnEnter.addEventListener('click', enterGame);

/* ---- 每帧逻辑 ---- */
const moveVec = new THREE.Vector3();
const rightVec = new THREE.Vector3();
function update(dt) {
  playTime += dt;
  invuln -= dt;
  fireCd -= dt;
  comboT -= dt;
  if (comboT <= 0 && combo > 0) { combo = 0; syncHud(); }

  const dir = calcDir();
  rightVec.crossVectors(dir, Z_AXIS).normalize();
  moveVec.set(0, 0, 0);
  if (keys.has('KeyW')) moveVec.add(dir);
  if (keys.has('KeyS')) moveVec.sub(dir);
  if (keys.has('KeyD')) moveVec.add(rightVec);
  if (keys.has('KeyA')) moveVec.sub(rightVec);
  if (keys.has('Space')) moveVec.add(Z_AXIS);
  if (keys.has('KeyC')) moveVec.sub(Z_AXIS);
  if (moveVec.lengthSq() > 0) {
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3.5 : 1;
    pos.addScaledVector(moveVec.normalize(), baseSpeed * sprint * dt);
  }
  camera.position.copy(pos);
  camera.lookAt(pos.x + dir.x, pos.y + dir.y, pos.z + dir.z);

  if (firing && fireCd <= 0) shoot();

  if (invuln <= 0 && collides()) die();

  updateParticles(dt);
  updateTracers(dt);
}

/* ---- 尺寸自适应 ---- */
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  uScale.value = (h * renderer.getPixelRatio()) * 0.5 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
}
if (window.ResizeObserver) new ResizeObserver(resize).observe(stage);
addEventListener('resize', resize);

/* ---- 主循环 ---- */
let lastTs = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0);
  lastTs = ts;
  if (state === 'play' && !paused) update(dt);
  renderer.render(scene, camera);
}

/* ---- 启动 ---- */
resize();
el.startHi.textContent = hi;
syncHud();
requestAnimationFrame(frame);