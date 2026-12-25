/* 番外 · 悄悄打点云：第一人称点云射击（Three.js r185 · vendor 本地拷贝）
   PCD 解析复用 viewer 同款 pcd.js + pcd-web-worker.js（原样拷贝，worker 收 File）。
   命中判定：点云体素化，真实飞行弹体每帧线段 3D-DDA 步进，接触格整格爆散；
   右键炸弹：投掷弹体，落点球形 AoE 批量爆散（不限数量，降级模式 F 键）；
   碰撞判定：相机所在体素格 occupied 即坠机（打碎的格子可穿越）。
   视角：Pointer Lock（Esc 原生释放 → 暂停菜单），失败降级右键拖动。
   世界内部系固定（右+X / 前+Y / 上+Z）：PCD 按坐标系预设（默认雷达，语义同 viewer）
   旋转归一化后装载，出生点随之自动成立；多帧回放文件取第 0 帧当静态竞技场。
   无文件时可直接开始：现场生成随机结构化竞技场。 */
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
  btnPick: $('btn-pick'), btnEnter: $('btn-enter'), btnRandom: $('btn-random'),
  cfgFrame: $('cfg-frame'), cfgSpeed: $('cfg-speed'), cfgSpeedVal: $('cfg-speed-val'),
  cfgSpeed2: $('cfg-speed2'), cfgSpeed2Val: $('cfg-speed2-val'),
  btnResume: $('btn-resume'), btnEnd: $('btn-end'), btnReload: $('btn-reload'),
  btnRetry: $('btn-retry'), btnReload2: $('btn-reload2'), btnMute: $('btn-mute'),
  startHi: $('start-hi'), resScore: $('res-score'), resBadge: $('res-badge'),
  resSum: $('res-sum'), resHi: $('res-hi'), resNew: $('res-new'),
};

/* ---- 常量与运行状态 ---- */
const MAX_LIVES = 3;
const FIRE_CD = 0.18;         // 左键小爆破连发 ≈5.5 发/秒
const BOMB_CD = 0.45;
const VOXEL_DIV = 160;        // 格子尺寸 = 包围盒最长边 / 160
const MOUSE_SENS = 0.0022;
const PITCH_LIMIT = 1.5;
const ROLL_SPEED = 1.75;      // Q/E 按住连续滚转 ≈100°/s
const Z_AXIS = new THREE.Vector3(0, 0, 1);

let state = 'start';          // start | play | result
let paused = false;
let cloud = null;             // { count, rgb: F32|null, meta }
let vox = null;               // { cell, min, nx, ny, nz, cells: Map, destroyed: Set, destroyedPoints }
let aliveAttr = null;
let score = 0, combo = 0, comboT = 0, lives = MAX_LIVES;
let shots = 0, hitShots = 0, playTime = 0, invuln = 0, fireCd = 0;
let bombsThrown = 0, bombCd = 0, shake = 0, shotSpeed = 60;
let baseSpeed = 8, diag = 10;
let baseSpeedAuto = 8, speedMul = 1;
let roll = 0;                 // 绕视线轴滚转角（Q 逆时针 / E 顺时针）
let clearTimer = 0;           // 100% 清空后的自动结算延时
let frameMode = 'radar';      // radar(Z前Y右X上) | right(X前Y左Z上)，语义同 viewer
let sourceCloud = null;       // 解析后的源数据 { name, fromFile, count, pos, values, rgb, vmin, vmax, meta }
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
    lob() { tone('square', 300, 110, 0.14, 0.11); },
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
/* 钳制点材质：距离衰减 + 屏幕像素上限（近相机不再糊出大光斑遮挡视野） */
function clampedPointsMaterial(size, maxPx) {
  return new THREE.ShaderMaterial({
    uniforms: { uSize: { value: size }, uMaxPx: { value: maxPx }, uScale, uMap: { value: glowTex } },
    vertexShader: `
      attribute vec3 aColor;
      uniform float uSize;
      uniform float uMaxPx;
      uniform float uScale;
      varying vec3 vColor;
      void main() {
        vColor = aColor;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uSize * uScale / max(0.1, -mv.z), 1.0, uMaxPx);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec3 vColor;
      void main() {
        float a = texture2D(uMap, gl_PointCoord).a;
        gl_FragColor = vec4(vColor, a);
      }
    `,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}
const P_N = 1200;
const pPos = new Float32Array(P_N * 3);
const pCol = new Float32Array(P_N * 3);
const pBase = new Float32Array(P_N * 3);
const pVel = new Float32Array(P_N * 3);
const pLife = new Float32Array(P_N);
const pMax = new Float32Array(P_N);
let pHead = 0;
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
sparkGeo.setAttribute('aColor', new THREE.BufferAttribute(pCol, 3).setUsage(THREE.DynamicDrawUsage));
const sparkMat = clampedPointsMaterial(0.5, 26);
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
    sparkGeo.attributes.aColor.needsUpdate = true;
  }
}

/* ---- 弹体池：真实飞行子弹 + 投掷炸弹（每帧 prev→new 线段体素步进，防穿透） ---- */
const BULLET_COLOR = new THREE.Color(0.55, 1.0, 0.8);
const BOMB_COLOR = new THREE.Color(1.0, 0.72, 0.28);
function makeProjectilePool(n, size, maxPx, color, trailColor) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
  const mat = clampedPointsMaterial(size, maxPx);
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  scene.add(points);
  const items = [];
  for (let i = 0; i < n; i++) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.LineBasicMaterial({ color: trailColor, transparent: true, opacity: 0.65, blending: THREE.AdditiveBlending, depthTest: false });
    const line = new THREE.Line(g, m);
    line.frustumCulled = false;
    line.renderOrder = 5;
    line.visible = false;
    scene.add(line);
    items.push({ active: false, p: new THREE.Vector3(), dir: new THREE.Vector3(0, 1, 0), dist: 0, speed: 0, line });
  }
  return { geo, mat, items, color, head: 0 };
}
const bulletPool = makeProjectilePool(24, 0.3, 12, BULLET_COLOR, 0x9fffd8);
const bombPool = makeProjectilePool(8, 0.8, 18, BOMB_COLOR, 0xffc46b);
const prevPos = new THREE.Vector3();
function launch(pool, speed) {
  const b = pool.items[pool.head]; pool.head = (pool.head + 1) % pool.items.length;
  b.active = true; b.dist = 0; b.speed = speed;
  b.dir.copy(calcDir());
  b.p.copy(pos).addScaledVector(b.dir, vox.cell * 2);
  return b;
}
function syncPool(pool) {
  const pArr = pool.geo.attributes.position.array;
  const cArr = pool.geo.attributes.aColor.array;
  const c = pool.color;
  pool.items.forEach((b, i) => {
    if (b.active) {
      pArr[i * 3] = b.p.x; pArr[i * 3 + 1] = b.p.y; pArr[i * 3 + 2] = b.p.z;
      cArr[i * 3] = c.r; cArr[i * 3 + 1] = c.g; cArr[i * 3 + 2] = c.b;
      const a = b.line.geometry.attributes.position;
      const tail = b.speed * 0.035;
      a.array[0] = b.p.x - b.dir.x * tail; a.array[1] = b.p.y - b.dir.y * tail; a.array[2] = b.p.z - b.dir.z * tail;
      a.array[3] = b.p.x; a.array[4] = b.p.y; a.array[5] = b.p.z;
      a.needsUpdate = true;
      b.line.visible = true;
    } else {
      cArr[i * 3] = cArr[i * 3 + 1] = cArr[i * 3 + 2] = 0; // 加色混合下黑色即不可见
      b.line.visible = false;
    }
  });
  pool.geo.attributes.position.needsUpdate = true;
  pool.geo.attributes.aColor.needsUpdate = true;
}
function updateProjectiles(dt) {
  for (const b of bulletPool.items) {
    if (!b.active) continue;
    prevPos.copy(b.p);
    const step = b.speed * dt;
    b.p.addScaledVector(b.dir, step);
    b.dist += step;
    const key = raycastVoxel(prevPos, b.dir, step);
    if (key >= 0) { b.active = false; explode(hitPoint, true); } // 左键：接触点小 AoE
    else if (b.dist > diag * 2.5) {
      b.active = false; // 飞出射程未命中 → 断连击（不空炸）
      if (combo > 0) { combo = 0; syncHud(); }
    }
  }
  for (const b of bombPool.items) {
    if (!b.active) continue;
    prevPos.copy(b.p);
    const step = b.speed * dt;
    b.p.addScaledVector(b.dir, step);
    b.dist += step;
    const key = raycastVoxel(prevPos, b.dir, step);
    if (key >= 0) { b.active = false; explode(hitPoint); }
    else if (b.dist > diag * 1.5) { b.active = false; explode(b.p); }
  }
  syncPool(bulletPool);
  syncPool(bombPool);
}
function clearProjectiles() {
  for (const pool of [bulletPool, bombPool])
    for (const b of pool.items) b.active = false;
  syncPool(bulletPool);
  syncPool(bombPool);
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
    if (!msg.ok) { setLoadState('解析失败：' + msg.error, 'err'); syncEnterBtn(); return; }
    try {
      buildCloud(msg, file.name);
    } catch (err) {
      setLoadState('构建场景失败：' + (err.message || err), 'err');
      syncEnterBtn();
    }
  };
  worker.onerror = (e) => {
    worker.terminate();
    if (seq === loadSeq) { setLoadState('worker 错误：' + (e.message || '未知'), 'err'); syncEnterBtn(); }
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
  sourceCloud = { name, fromFile: true, count, pos, values, rgb: rgbArr, vmin, vmax, meta };
  installCloud();
  syncEnterBtn();
  syncFrameSel();
}

/* 坐标系预设（语义同 viewer）：源坐标旋转归一化到内部世界系（右+X / 前+Y / 上+Z）。
   雷达：Z前·Y右·X上 → world=(srcY, srcZ, srcX)；右手：X前·Y左·Z上 → world=(-srcY, srcX, srcZ)。
   归一化后出生点「云外、望中心、头顶是天」对两种预设都自动成立（等价 viewer 各预设 home 机位）。 */
const FRAME_ROT = {
  radar: (x, y, z, o) => { o[0] = y; o[1] = z; o[2] = x; },
  right: (x, y, z, o) => { o[0] = -y; o[1] = x; o[2] = z; },
};
const WORLD_ROT = (x, y, z, o) => { o[0] = x; o[1] = y; o[2] = z; }; // 随机场景已在世界系，不旋转
function installCloud() {
  const src = sourceCloud;
  const count = src.count;
  const rot = src.fromFile ? (FRAME_ROT[frameMode] || FRAME_ROT.radar) : WORLD_ROT;
  const pos = new Float32Array(count * 3);
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  const o = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    rot(src.pos[i * 3], src.pos[i * 3 + 1], src.pos[i * 3 + 2], o);
    pos[i * 3] = o[0]; pos[i * 3 + 1] = o[1]; pos[i * 3 + 2] = o[2];
    for (let j = 0; j < 3; j++) {
      if (o[j] < mn[j]) mn[j] = o[j];
      if (o[j] > mx[j]) mx[j] = o[j];
    }
  }
  uValueMin.value = src.vmin; uValueMax.value = src.vmax;

  /* 体素化（归一化世界系） */
  const min = new THREE.Vector3(...mn);
  const max = new THREE.Vector3(...mx);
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
  const spacing = Math.cbrt((max.x - min.x) * (max.y - min.y) * (max.z - min.z) / count);
  vox = { cell, min, max, nx, ny, nz, cells, destroyed: new Set(), destroyedPoints: 0,
    r: THREE.MathUtils.clamp(spacing, cell * 0.55, cell * 4) }; // 碰撞半径随点间距自适应：稀疏点云不再被高速穿过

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
  if (src.rgb) {
    geo.setAttribute('pcdColor', new THREE.BufferAttribute(src.rgb, 3));
  } else {
    geo.setAttribute('value', new THREE.BufferAttribute(src.values, 1));
  }
  cloudPoints = new THREE.Points(geo, src.rgb ? matRgb : matIntensity);
  cloudPoints.frustumCulled = false;
  scene.add(cloudPoints);

  uPointSize.value = cell * 0.55;
  sparkMat.uniforms.uSize.value = cell * 0.5;
  shotSpeed = THREE.MathUtils.clamp(diag * 4, 60, 600);
  bulletPool.mat.uniforms.uSize.value = cell * 1.0;
  bombPool.mat.uniforms.uSize.value = cell * 1.6;
  baseSpeedAuto = Math.min(180, Math.max(3, diag / 6)); // 基础速度 ×3：旧 ×3 手感即新 ×1
  baseSpeed = baseSpeedAuto * speedMul;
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

  cloud = { count, rgb: src.rgb, meta: src.meta, pos, values: src.values, vmin: src.vmin, vmax: src.vmax };
  const frameNote = src.meta.frameCount > 1 ? ` · 多帧取第 0 帧` : (!src.fromFile ? ' · 随机场景' : '');
  setLoadState(`${src.name} · ${count.toLocaleString()} 点 · ${dims.x.toFixed(1)}×${dims.y.toFixed(1)}×${dims.z.toFixed(1)} m${frameNote}`, 'ok');
  el.file.textContent = `${src.name} · ${count.toLocaleString()} 点`;
}

/* ---- 随机竞技场：地面 + 墙/箱体/球/立柱随机组合，无文件也能打能撞 ---- */
function genArena() {
  const R = (a, b) => a + Math.random() * (b - a);
  const RI = (a, b) => Math.floor(R(a, b + 1));
  const half = R(15, 30);
  const P = [], V = [];
  const push = (x, y, z, v) => { P.push(x, y, z); V.push(v); };
  /* 地面网格 */
  const gstep = R(0.35, 0.5), gv = RI(30, 80);
  for (let x = -half; x <= half; x += gstep)
    for (let y = -half; y <= half; y += gstep) push(x, y, 0, gv + RI(-8, 8));
  /* 墙 2–5 面 */
  const nW = RI(2, 5);
  for (let w = 0; w < nW; w++) {
    const alongX = Math.random() < 0.5;
    const c = R(-half * 0.7, half * 0.7);
    const len = R(6, 16), h = R(3, 7), v = RI(120, 220);
    for (let t = -len / 2; t <= len / 2; t += 0.25)
      for (let z = 0; z <= h; z += 0.25)
        if (alongX) push(t, c, z, v); else push(c, t, z, v);
  }
  /* 箱体 1–3 个（四壁 + 顶） */
  const nB = RI(1, 3);
  for (let b = 0; b < nB; b++) {
    const cx = R(-half * 0.6, half * 0.6), cy = R(-half * 0.6, half * 0.6);
    const s = R(2, 5), h = R(2, 6), v = RI(90, 200);
    for (let t = -s / 2; t <= s / 2; t += 0.3)
      for (let z = 0; z <= h; z += 0.3) {
        push(cx + t, cy - s / 2, z, v); push(cx + t, cy + s / 2, z, v);
        push(cx - s / 2, cy + t, z, v); push(cx + s / 2, cy + t, z, v);
      }
    for (let x = -s / 2; x <= s / 2; x += 0.3)
      for (let y = -s / 2; y <= s / 2; y += 0.3) push(cx + x, cy + y, h, v);
  }
  /* 球 1–3 个 */
  const nS = RI(1, 3);
  for (let s = 0; s < nS; s++) {
    const cx = R(-half * 0.5, half * 0.5), cy = R(-half * 0.5, half * 0.5), cz = R(2, 6);
    const r = R(1.5, 3.5), n = RI(1500, 3000), v = RI(200, 255);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, bb = Math.acos(Math.random() * 2 - 1);
      push(cx + r * Math.sin(bb) * Math.cos(a), cy + r * Math.sin(bb) * Math.sin(a), cz + r * Math.cos(bb), v);
    }
  }
  /* 立柱 0–4 根 */
  const nP = RI(0, 4);
  for (let p = 0; p < nP; p++) {
    const cx = R(-half * 0.7, half * 0.7), cy = R(-half * 0.7, half * 0.7);
    const r = R(0.4, 1), h = R(4, 9), v = RI(60, 160);
    for (let z = 0; z <= h; z += 0.25)
      for (let a = 0; a < Math.PI * 2; a += 0.35) push(cx + r * Math.cos(a), cy + r * Math.sin(a), z, v);
  }
  let count = V.length;
  let pos = new Float32Array(P), values = new Float32Array(V);
  if (count > 60000) { // 安全上限：等间隔抽稀
    const stride = Math.ceil(count / 60000);
    const n = Math.floor(count / stride);
    const p2 = new Float32Array(n * 3), v2 = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      p2[i * 3] = pos[i * stride * 3]; p2[i * 3 + 1] = pos[i * stride * 3 + 1]; p2[i * 3 + 2] = pos[i * stride * 3 + 2];
      v2[i] = values[i * stride];
    }
    pos = p2; values = v2; count = n;
  }
  let vmin = Infinity, vmax = -Infinity;
  for (const v of values) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
  sourceCloud = {
    name: '随机竞技场', fromFile: false, count, pos, values, rgb: null, vmin, vmax,
    meta: { fileName: '随机竞技场', frameCount: 1 },
  };
  installCloud();
  syncEnterBtn();
  syncFrameSel();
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
  yaw = spawnYaw; pitch = spawnPitch; roll = 0;
  firing = false; bombing = false;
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
/* 碰撞：p 周围半径 r 球覆盖的格子里有 occupied 即坠机 */
function collidesAt(p, r) {
  const { cell, min, nx, ny, nz, cells, destroyed } = vox;
  const x0 = Math.floor((p.x - r - min.x) / cell), x1 = Math.floor((p.x + r - min.x) / cell);
  const y0 = Math.floor((p.y - r - min.y) / cell), y1 = Math.floor((p.y + r - min.y) / cell);
  const z0 = Math.floor((p.z - r - min.z) / cell), z1 = Math.floor((p.z + r - min.z) / cell);
  for (let iz = z0; iz <= z1; iz++)
    for (let iy = y0; iy <= y1; iy++)
      for (let ix = x0; ix <= x1; ix++) {
        if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) continue;
        const key = ix + nx * (iy + ny * iz);
        if (cells.has(key) && !destroyed.has(key)) return true;
      }
  return false;
}
function collides() { return collidesAt(pos, vox.r); }

/* ---- 射击与破坏 ---- */
const milestones = new Set();
function shoot() {
  shots++; fireCd = FIRE_CD;
  Sfx.shoot();
  launch(bulletPool, shotSpeed);
  // 枪口反馈走屏幕空间 crosshair 脉冲，不再在相机前糊粒子光斑
  el.crosshair.classList.add('fire');
  clearTimeout(fireFlashTimer);
  fireFlashTimer = setTimeout(() => el.crosshair.classList.remove('fire'), 70);
}
let fireFlashTimer = 0;
function throwBomb() {
  bombsThrown++; bombCd = BOMB_CD;
  Sfx.lob();
  launch(bombPool, shotSpeed * 0.8);
}
/* 整格移除：改 alive、累计破坏点数，返回点数与均色（供粒子取色） */
function killCell(key) {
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
  vox.destroyedPoints += idxs.length;
  const color = cloud.rgb
    ? new THREE.Color(vr / idxs.length / 255, vg / idxs.length / 255, vb / idxs.length / 255)
    : rampColor(THREE.MathUtils.clamp((vn / idxs.length - cloud.vmin) / Math.max(cloud.vmax - cloud.vmin, 1e-6), 0, 1));
  return { n: idxs.length, color };
}
function flashCrosshair() {
  el.crosshair.classList.add('hit');
  clearTimeout(shootFlashTimer);
  shootFlashTimer = setTimeout(() => el.crosshair.classList.remove('hit'), 120);
}
function checkMilestones() {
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
    // 留 2s 看完最后一爆与横幅，再自动收局结算
    clearTimeout(clearTimer);
    clearTimer = setTimeout(() => { if (state === 'play') endGame(); }, 2000);
  }
}
/* 爆破落点：球形 AoE（左键小半径 3 格 / 右键炸弹 8 格），批量爆散，alive 一次上传 */
function explode(p, small = false) {
  const { cell, min, nx, ny, nz, cells, destroyed } = vox;
  const R = cell * (small ? 3 : 8);
  const x0 = Math.max(0, Math.floor((p.x - R - min.x) / cell)), x1 = Math.min(nx - 1, Math.floor((p.x + R - min.x) / cell));
  const y0 = Math.max(0, Math.floor((p.y - R - min.y) / cell)), y1 = Math.min(ny - 1, Math.floor((p.y + R - min.y) / cell));
  const z0 = Math.max(0, Math.floor((p.z - R - min.z) / cell)), z1 = Math.min(nz - 1, Math.floor((p.z + R - min.z) / cell));
  const keys = [];
  for (let iz = z0; iz <= z1; iz++)
    for (let iy = y0; iy <= y1; iy++)
      for (let ix = x0; ix <= x1; ix++) {
        const key = ix + nx * (iy + ny * iz);
        if (!cells.has(key) || destroyed.has(key)) continue;
        const dx = min.x + (ix + 0.5) * cell - p.x;
        const dy = min.y + (iy + 0.5) * cell - p.y;
        const dz = min.z + (iz + 0.5) * cell - p.z;
        if (dx * dx + dy * dy + dz * dz <= R * R) keys.push(key);
      }
  combo = comboT > 0 ? Math.min(combo + 1, 8) : 1;
  comboT = 2.0;
  const samples = [];
  for (const key of keys) {
    const { color } = killCell(key);
    score += 10 * combo;
    const ix = key % nx, iy = Math.floor(key / nx) % ny, iz = Math.floor(key / (nx * ny));
    samples.push({ x: min.x + (ix + 0.5) * cell, y: min.y + (iy + 0.5) * cell, z: min.z + (iz + 0.5) * cell, color });
  }
  if (keys.length > 0) hitShots++;
  else combo = 0; // 空炸断连击
  aliveAttr.needsUpdate = true;
  burst(p, BOMB_COLOR, small ? 48 : 140, cell * (small ? 10 : 18));
  for (let i = 0; i < Math.min(small ? 4 : 10, samples.length); i++) {
    const s = samples[Math.floor(Math.random() * samples.length)];
    burst(s, s.color, small ? 6 : 10, cell * 10);
  }
  if (small) Sfx.hit(); else { Sfx.boom(); shake = 0.3; } // 震屏仅右键大炸弹
  flashCrosshair();
  checkMilestones();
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
/* 破坏率显示：向下截断到 1 位小数——没打完绝不显示 100.0（toFixed 会四舍五入进位） */
function fmtPct(p) { return (Math.floor(p * 10) / 10).toFixed(1); }
function endGame() {
  clearTimeout(clearTimer);
  setPaused(false); // 趁 state 还是 play 先收起暂停罩，否则罩子会盖住结算页
  state = 'result';
  firing = false; bombing = false;
  if (document.pointerLockElement) document.exitPointerLock();
  const isRecord = score > hi;
  if (isRecord) {
    hi = score;
    try { localStorage.setItem('pointfps-hi', String(hi)); } catch (e) { /* 隐私模式等 */ }
  }
  const pct = cloud ? (vox.destroyedPoints / cloud.count * 100) : 0;
  const acc = shots ? Math.round(hitShots / shots * 100) : 0;
  el.resScore.textContent = score;
  el.resBadge.textContent = `破坏率 ${fmtPct(pct)}% · 命中率 ${acc}% · 炸弹 ${bombsThrown} · 用时 ${fmtTime(playTime)}`;
  el.resSum.textContent = pct >= 100 ? '整片点云片甲不留，工位传说。'
    : pct >= 75 ? '点云被你打成了筛子，工位传说。'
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
  el.destr.textContent = fmtPct(pct);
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
  if (v) keys.clear(); // 恢复时不清 keys：降级/锁定回调会调 setPaused(false)，清掉会丢按住中的键
  firing = false; bombing = false; rightDrag = false;
  el.veil.classList.toggle('hidden', !v);
}
function resetRun() {
  clearTimeout(clearTimer);
  score = 0; combo = 0; comboT = 0; lives = MAX_LIVES;
  shots = 0; hitShots = 0; playTime = 0; invuln = 2.5; fireCd = 0;
  bombsThrown = 0; bombCd = 0; shake = 0; bombing = false;
  clearProjectiles();
  milestones.clear();
  if (aliveAttr) { aliveAttr.array.fill(1); aliveAttr.needsUpdate = true; }
  if (vox) { vox.destroyed.clear(); vox.destroyedPoints = 0; }
  pLife.fill(0); pCol.fill(0);
  sparkGeo.attributes.aColor.needsUpdate = true;
  respawn();
  syncHud();
}
function enterGame() {
  if (!cloud) genArena(); // 无文件：现场生成随机竞技场直接开玩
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
  el.tip.textContent = 'WASD 移动 · 按住右键转向 · 左键射击 · F 炸弹 · Q/E 翻滚 · P 暂停';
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
let firing = false, bombing = false;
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
    if (state === 'start') enterGame();
    else if (state === 'result') enterGame();
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); firing = false; bombing = false; rightDrag = false; });

document.addEventListener('mousemove', (e) => {
  if (state !== 'play' || paused) return;
  if (!locked && !rightDrag) return;
  yaw -= e.movementX * MOUSE_SENS;
  pitch = THREE.MathUtils.clamp(pitch - e.movementY * MOUSE_SENS, -PITCH_LIMIT, PITCH_LIMIT);
});
canvas.addEventListener('mousedown', (e) => {
  if (state !== 'play' || paused) return;
  if (e.button === 0 && (locked || fallbackLook)) firing = true;
  if (e.button === 2) {
    if (locked) bombing = true;          // 锁定模式：右键投炸弹（按住连投）
    else if (fallbackLook) rightDrag = true; // 降级模式：右键保留转向，炸弹用 F
  }
});
addEventListener('mouseup', (e) => {
  if (e.button === 0) firing = false;
  if (e.button === 2) { bombing = false; rightDrag = false; }
});
stage.addEventListener('contextmenu', (e) => e.preventDefault());

el.btnResume.addEventListener('click', () => { Sfx.ensure(); lockPointer(); if (fallbackLook) setPaused(false); });
el.btnEnd.addEventListener('click', endGame);
el.btnRetry.addEventListener('click', enterGame);
function backToDrop() {
  setPaused(false); // 同 endGame：先收暂停罩再切屏
  state = 'start';
  firing = false; bombing = false;
  if (document.pointerLockElement) document.exitPointerLock();
  syncEnterBtn();
  setLoadState('拖入新的 .pcd 文件，或直接开始随机场景', '');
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

/* ---- 选项：坐标系（开始页）/ 移动速度（开始页 + 暂停菜单） ---- */
function syncFrameSel() {
  const enabled = !!(sourceCloud && sourceCloud.fromFile);
  el.cfgFrame.disabled = !enabled;
  el.cfgFrame.title = enabled ? '' : '坐标系只作用于 PCD 文件；随机场景使用内部坐标系';
}
function syncEnterBtn() {
  el.btnEnter.disabled = false;
  el.btnEnter.textContent = cloud ? '进入战场' : '直接开始 · 随机点云';
}
function setSpeed(v) {
  speedMul = v;
  baseSpeed = baseSpeedAuto * speedMul;
  el.cfgSpeed.value = v; el.cfgSpeed2.value = v;
  el.cfgSpeedVal.textContent = '×' + v;
  el.cfgSpeed2Val.textContent = '×' + v;
  try { localStorage.setItem('pointfps-speed', String(v)); } catch (e) { /* 隐私模式等 */ }
}
el.cfgFrame.addEventListener('change', () => {
  frameMode = el.cfgFrame.value === 'right' ? 'right' : 'radar';
  try { localStorage.setItem('pointfps-frame', frameMode); } catch (e) { /* 同上 */ }
  if (sourceCloud && sourceCloud.fromFile) installCloud(); // 缓存源数据重旋转，无需重新解析
});
el.cfgSpeed.addEventListener('input', () => setSpeed(+el.cfgSpeed.value));
el.cfgSpeed2.addEventListener('input', () => setSpeed(+el.cfgSpeed2.value));
el.btnRandom.addEventListener('click', genArena);

/* ---- 每帧逻辑 ---- */
const moveVec = new THREE.Vector3();
const sweepP = new THREE.Vector3();
const rightVec = new THREE.Vector3();
const right0 = new THREE.Vector3();
const up0 = new THREE.Vector3();
function update(dt) {
  playTime += dt;
  invuln -= dt;
  fireCd -= dt;
  bombCd -= dt;
  comboT -= dt;
  if (comboT <= 0 && combo > 0) { combo = 0; syncHud(); }

  const dir = calcDir();
  if (keys.has('KeyQ')) roll += ROLL_SPEED * dt; // 逆时针
  if (keys.has('KeyE')) roll -= ROLL_SPEED * dt; // 顺时针
  right0.crossVectors(dir, Z_AXIS).normalize();
  up0.crossVectors(right0, dir);
  // A/D 跟随滚转后的屏幕右方向；W/S 视线、Space/C 世界升降不变
  rightVec.copy(right0).multiplyScalar(Math.cos(roll)).addScaledVector(up0, -Math.sin(roll));
  moveVec.set(0, 0, 0);
  if (keys.has('KeyW')) moveVec.add(dir);
  if (keys.has('KeyS')) moveVec.sub(dir);
  if (keys.has('KeyD')) moveVec.add(rightVec);
  if (keys.has('KeyA')) moveVec.sub(rightVec);
  if (keys.has('Space')) moveVec.add(Z_AXIS);
  if (keys.has('KeyC')) moveVec.sub(Z_AXIS);
  if (moveVec.lengthSq() > 0) {
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3.5 : 1;
    const step = baseSpeed * sprint * dt;
    moveVec.normalize();
    // 高速扫掠：移动线段按半半径间隔采样做球碰撞，防帧间隧穿点云
    if (invuln <= 0) {
      const n = Math.max(1, Math.ceil(step / (vox.r * 0.5)));
      let hit = false;
      for (let i = 1; i <= n && !hit; i++) {
        sweepP.copy(pos).addScaledVector(moveVec, (step * i) / n);
        hit = collidesAt(sweepP, vox.r);
      }
      if (hit) die(); else pos.addScaledVector(moveVec, step);
    } else pos.addScaledVector(moveVec, step);
  }
  camera.position.copy(pos);
  camera.up.copy(Z_AXIS).applyAxisAngle(dir, roll);
  camera.lookAt(pos.x + dir.x, pos.y + dir.y, pos.z + dir.z);
  if (shake > 0) { // 右键大炸弹震屏：只抖位置不抖朝向
    shake = Math.max(0, shake - dt);
    const a = vox.cell * 0.9 * (shake / 0.3);
    camera.position.x += (Math.random() - 0.5) * a;
    camera.position.y += (Math.random() - 0.5) * a;
    camera.position.z += (Math.random() - 0.5) * a;
  }

  if (firing && fireCd <= 0) shoot();
  if ((bombing || keys.has('KeyF')) && bombCd <= 0) throwBomb();

  updateProjectiles(dt);

  if (invuln <= 0 && collides()) die();

  updateParticles(dt);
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
try {
  const f = localStorage.getItem('pointfps-frame');
  if (f === 'right' || f === 'radar') frameMode = f;
  const s = +localStorage.getItem('pointfps-speed');
  if (s >= 0.25 && s <= 4) speedMul = s;
} catch (e) { /* 隐私模式等 */ }
el.cfgFrame.value = frameMode;
setSpeed(speedMul);
syncFrameSel();
syncEnterBtn();
resize();
el.startHi.textContent = hi;
syncHud();
requestAnimationFrame(frame);

/* 只读调试接口（冒烟测试断言用） */
window.__fpsDebug = {
  get state() { return state; },
  get paused() { return paused; },
  get locked() { return locked; },
  get fallback() { return fallbackLook; },
  get frame() { return frameMode; },
  get speedMul() { return speedMul; },
  get baseSpeed() { return baseSpeed; },
  get pos() { return pos.toArray(); },
  get camPos() { return camera.position.toArray(); }, // 左键爆破后应恒等于 pos（震屏仅右键）
  get shake() { return shake; },
  get destroyedCells() { return vox ? vox.destroyed.size : 0; },
  get roll() { return roll; },
  get yaw() { return yaw; },
  get pitch() { return pitch; },
  get invuln() { return invuln; },
  get lives() { return lives; },
  get bounds() { return vox ? { min: vox.min.toArray(), max: vox.max.toArray() } : null; },
  get destroyed() { return vox ? vox.destroyedPoints : 0; },
  get playTime() { return playTime; },
  get bombs() { return bombsThrown; },
  get keyF() { return keys.has('KeyF'); },
  get bombCd() { return bombCd; },
  get count() { return cloud ? cloud.count : 0; },
};