/* 番外 · 悄悄点云空战：第一人称点云射击（Three.js r185 · vendor 本地拷贝）
   PCD 解析复用 viewer 同款 pcd.js + pcd-web-worker.js（原样拷贝，worker 收 File）。
   命中判定：点云体素化，真实飞行弹体每帧线段 3D-DDA 步进，接触点小 AoE 爆散；
   右键炸弹：投掷弹体，落点球形 AoE 批量爆散（不限数量，降级模式 F 键，保留震屏）；
   敌机：程序化飞机点云，自带局部体素格 + 刚体变换，追猎玩家并反击，破坏 40% 击坠 +500，20s 后重生；
   碰撞判定：移动线段扫掠球碰撞（半径随点间距自适应），occupied 即坠机（打碎的格子可穿越）。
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
  lives: $('hud-lives'), file: $('hud-file'), enemies: $('hud-enemies'), target: $('hud-target'),
  start: $('screen-start'), play: $('screen-play'), result: $('screen-result'),
  drop: $('drop'), fileInput: $('file'), loadState: $('load-state'),
  btnPick: $('btn-pick'), btnEnter: $('btn-enter'), btnRandom: $('btn-random'),
  cfgFrame: $('cfg-frame'), cfgSpeed: $('cfg-speed'), cfgSpeedVal: $('cfg-speed-val'),
  cfgEnemies: $('cfg-enemies'),
  cfgEnemySpeed: $('cfg-enemy-speed'),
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
const ENEMY_KILL_PCT = 40;    // 敌机破坏率阈值：移动靶打满 100% 太难
const ENEMY_RESPAWN = 20;     // 击坠后重生倒计时（秒，dt 倒数暂停自动冻结）
const ENEMY_TURN_R = 2;       // 最小转弯半径 = 机身长倍数（拉杆速率上限 = v/(R*L)）
const ENEMY_PITCH_SIN = Math.sin(35 * Math.PI / 180); // 目标俯仰限制 ±35°
const ENEMY_BANK_CAP = 125 * Math.PI / 180;           // 俯冲转弯坡度帽（升力轴可指向斜下方，不倒飞）
const ENEMY_ROLL_RATE = 2.5;  // 滚转速率上限 rad/s（压坡度 ~0.4s 建立）
const ENEMY_FIRE_COS = Math.cos(25 * Math.PI / 180);  // 开火锥角：机头大概正对玩家才发射
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0); // 敌机局部机头方向
const X_AXIS = new THREE.Vector3(1, 0, 0); // 敌机局部右翼方向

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
let enemies = [], enemyKills = 0, enemyCfg = 2, enemyBulletSpeed = 30, enemySpeedMul = 1;
try { enemyCfg = THREE.MathUtils.clamp(parseInt(localStorage.getItem('pointfps-enemies') ?? '2', 10) || 0, 0, 3); } catch (e) { /* 隐私模式等 */ }
try { const v = parseFloat(localStorage.getItem('pointfps-enemy-speed')); if ([0.75, 1, 1.5].includes(v)) enemySpeedMul = v; } catch (e) { /* 同上 */ }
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
const ENEMY_COLOR = new THREE.Color(1.0, 0.33, 0.2);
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
const enemyBulletPool = makeProjectilePool(12, 0.35, 12, ENEMY_COLOR, 0xff9a77);
const prevPos = new THREE.Vector3();
function launchFrom(pool, origin, dir, speed) {
  const b = pool.items[pool.head]; pool.head = (pool.head + 1) % pool.items.length;
  b.active = true; b.dist = 0; b.speed = speed;
  b.dir.copy(dir);
  b.p.copy(origin).addScaledVector(dir, vox.cell * 2);
  return b;
}
function launch(pool, speed) { return launchFrom(pool, pos, calcDir(), speed); }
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
/* 玩家弹线段 vs 静态云 + 各敌机局部格：取沿线最近命中距离（无命中 -1） */
const nhA = new THREE.Vector3(), nhDir = new THREE.Vector3(), nhHit = new THREE.Vector3();
function nearestHit(origin, dir, step) {
  let best = -1;
  if (raycastVoxel(vox, origin, dir, step) >= 0) best = hitPoint.distanceTo(origin);
  for (const e of enemies) {
    if (!e.alive) continue;
    nhA.copy(origin).applyMatrix4(e.inv);
    nhDir.copy(dir).applyQuaternion(e.qInv);
    if (raycastVoxel(e.vox, nhA, nhDir, step, nhHit) >= 0) {
      const t = nhHit.distanceTo(nhA);
      if (best < 0 || t < best) best = t;
    }
  }
  return best;
}
/* 线段-点距离（敌弹 vs 玩家球） */
const segV = new THREE.Vector3(), segW = new THREE.Vector3();
function segPointDist(a, b, p) {
  segV.copy(b).sub(a);
  const L2 = segV.lengthSq();
  const t = L2 > 0 ? THREE.MathUtils.clamp(segW.copy(p).sub(a).dot(segV) / L2, 0, 1) : 0;
  segW.copy(a).addScaledVector(segV, t);
  return segW.distanceTo(p);
}
const expHit = new THREE.Vector3();
function updateProjectiles(dt) {
  for (const b of bulletPool.items) {
    if (!b.active) continue;
    prevPos.copy(b.p);
    const step = b.speed * dt;
    b.p.addScaledVector(b.dir, step);
    b.dist += step;
    const t = nearestHit(prevPos, b.dir, step);
    if (t >= 0) { b.active = false; explode(expHit.copy(prevPos).addScaledVector(b.dir, t), true); }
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
    const t = nearestHit(prevPos, b.dir, step);
    if (t >= 0) { b.active = false; explode(expHit.copy(prevPos).addScaledVector(b.dir, t)); }
    else if (b.dist > diag * 1.5) { b.active = false; explode(b.p); }
  }
  for (const b of enemyBulletPool.items) {
    if (!b.active) continue;
    prevPos.copy(b.p);
    const step = b.speed * dt;
    b.p.addScaledVector(b.dir, step);
    b.dist += step;
    if (invuln <= 0 && segPointDist(prevPos, b.p, pos) < vox.r) {
      b.active = false;
      burst(pos, ENEMY_COLOR, 30, vox.cell * 10);
      die('被敌机击落');
      continue;
    }
    if (raycastVoxel(vox, prevPos, b.dir, step) >= 0) {
      b.active = false; burst(hitPoint, ENEMY_COLOR, 12, vox.cell * 6); // 云是掩体：敌弹不破坏玩家的云
    } else if (b.dist > diag * 2.5) b.active = false;
  }
  syncPool(bulletPool);
  syncPool(bombPool);
  syncPool(enemyBulletPool);
}
function clearProjectiles() {
  for (const pool of [bulletPool, bombPool, enemyBulletPool])
    for (const b of pool.items) b.active = false;
  syncPool(bulletPool);
  syncPool(bombPool);
  syncPool(enemyBulletPool);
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
/* 体素化：格子 = 最长边 / div；含自适应碰撞半径 r（稀疏点云防高速隧穿） */
function buildVox(pos, count, div) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++)
    for (let j = 0; j < 3; j++) {
      const v = pos[i * 3 + j];
      if (v < mn[j]) mn[j] = v;
      if (v > mx[j]) mx[j] = v;
    }
  const min = new THREE.Vector3(...mn), max = new THREE.Vector3(...mx);
  const dims = max.clone().sub(min);
  const cell = Math.max(dims.x, dims.y, dims.z) / div || 1;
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
  const spacing = Math.cbrt(dims.x * dims.y * dims.z / count);
  return { cell, min, max, nx, ny, nz, cells, destroyed: new Set(), destroyedPoints: 0,
    r: THREE.MathUtils.clamp(spacing, cell * 0.55, cell * 4) };
}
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
  const o = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    rot(src.pos[i * 3], src.pos[i * 3 + 1], src.pos[i * 3 + 2], o);
    pos[i * 3] = o[0]; pos[i * 3 + 1] = o[1]; pos[i * 3 + 2] = o[2];
  }
  uValueMin.value = src.vmin; uValueMax.value = src.vmax;

  /* 体素化（归一化世界系） */
  vox = buildVox(pos, count, VOXEL_DIV);
  const { min, max } = vox;
  const dims = max.clone().sub(min);
  diag = Math.max(dims.length(), 1e-3);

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

  uPointSize.value = vox.cell * 0.55;
  sparkMat.uniforms.uSize.value = vox.cell * 0.5;
  shotSpeed = THREE.MathUtils.clamp(diag * 4, 60, 600);
  bulletPool.mat.uniforms.uSize.value = vox.cell * 1.0;
  bombPool.mat.uniforms.uSize.value = vox.cell * 1.6;
  enemyBulletPool.mat.uniforms.uSize.value = vox.cell * 0.8;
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
function raycastVoxel(v, origin, dir, maxDist, out = hitPoint) {
  const { cell, min, nx, ny, nz, cells, destroyed } = v;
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
        out.copy(origin).addScaledVector(dir, t);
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
function collidesIn(v, p, r) {
  const { cell, min, nx, ny, nz, cells, destroyed } = v;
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
function collidesAt(p, r) { return collidesIn(vox, p, r); }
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
/* 整格移除：改 alive、累计破坏点数，返回点数与均色（供粒子取色）；静态云与敌机共用 */
function killCellIn(v, alive, src, key) {
  const idxs = v.cells.get(key);
  v.destroyed.add(key);
  const arr = alive.array;
  let vr = 0, vg = 0, vb = 0, vn = 0;
  for (const i of idxs) {
    arr[i] = 0;
    if (src.rgb) {
      vr += src.rgb[i * 3]; vg += src.rgb[i * 3 + 1]; vb += src.rgb[i * 3 + 2];
    } else {
      vn += src.values[i];
    }
  }
  v.destroyedPoints += idxs.length;
  const color = src.rgb
    ? new THREE.Color(vr / idxs.length / 255, vg / idxs.length / 255, vb / idxs.length / 255)
    : rampColor(THREE.MathUtils.clamp((vn / idxs.length - src.vmin) / Math.max(src.vmax - src.vmin, 1e-6), 0, 1));
  return { n: idxs.length, color };
}
/* 球形批量 kill：返回破坏格数与逐格中心样本（局部系坐标） */
function killSphere(v, alive, src, p, R) {
  const { cell, min, nx, ny, nz, cells, destroyed } = v;
  const x0 = Math.max(0, Math.floor((p.x - R - min.x) / cell)), x1 = Math.min(nx - 1, Math.floor((p.x + R - min.x) / cell));
  const y0 = Math.max(0, Math.floor((p.y - R - min.y) / cell)), y1 = Math.min(ny - 1, Math.floor((p.y + R - min.y) / cell));
  const z0 = Math.max(0, Math.floor((p.z - R - min.z) / cell)), z1 = Math.min(nz - 1, Math.floor((p.z + R - min.z) / cell));
  const samples = [];
  let nCells = 0;
  for (let iz = z0; iz <= z1; iz++)
    for (let iy = y0; iy <= y1; iy++)
      for (let ix = x0; ix <= x1; ix++) {
        const key = ix + nx * (iy + ny * iz);
        if (!cells.has(key) || destroyed.has(key)) continue;
        const dx = min.x + (ix + 0.5) * cell - p.x;
        const dy = min.y + (iy + 0.5) * cell - p.y;
        const dz = min.z + (iz + 0.5) * cell - p.z;
        if (dx * dx + dy * dy + dz * dz > R * R) continue;
        const { color } = killCellIn(v, alive, src, key);
        nCells++;
        samples.push({ x: min.x + (ix + 0.5) * cell, y: min.y + (iy + 0.5) * cell, z: min.z + (iz + 0.5) * cell, color });
      }
  return { nCells, samples };
}
/* 爆破落点：球形 AoE（左键小半径 3 格 / 右键炸弹 8 格），静态云 + 敌机局部格同半径批量爆散 */
function explode(p, small = false) {
  const R = vox.cell * (small ? 3 : 8);
  const st = killSphere(vox, aliveAttr, cloud, p, R);
  let nCells = st.nCells;
  const samples = st.samples;
  for (const e of enemies) {
    if (!e.alive) continue;
    enLocal.copy(p).applyMatrix4(e.inv);
    const re = killSphere(e.vox, e.aliveAttr, e.cloud, enLocal, R);
    nCells += re.nCells;
    for (const s of re.samples) {
      enTmp.set(s.x, s.y, s.z).applyMatrix4(e.obj.matrixWorld); // 样本转回世界系供粒子
      samples.push({ x: enTmp.x, y: enTmp.y, z: enTmp.z, color: s.color });
    }
    if (e.vox.destroyedPoints >= e.count * ENEMY_KILL_PCT / 100) killEnemy(e);
  }
  combo = comboT > 0 ? Math.min(combo + 1, 8) : 1;
  comboT = 2.0;
  score += 10 * combo * nCells;
  if (nCells > 0) hitShots++;
  else combo = 0; // 空炸断连击
  aliveAttr.needsUpdate = true;
  for (const e of enemies) e.aliveAttr.needsUpdate = true;
  burst(p, BOMB_COLOR, small ? 48 : 140, vox.cell * (small ? 10 : 18));
  for (let i = 0; i < Math.min(small ? 4 : 10, samples.length); i++) {
    const s = samples[Math.floor(Math.random() * samples.length)];
    burst(s, s.color, small ? 6 : 10, vox.cell * 10);
  }
  if (small) Sfx.hit(); else { Sfx.boom(); shake = 0.3; } // 震屏仅右键大炸弹
  flashCrosshair();
  checkMilestones();
  syncHud();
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
/* ---- 敌机：程序化飞机点云 + 局部体素格 + 刚体变换；追猎玩家并反击 ---- */
function genEnemyCloud(s) {
  const P = [], C = [];
  // 设计空间机身 6m，烘焙 ×s（s=diag/60）：炸弹 R 随静态云自适应，飞机同比例缩，相对覆盖率恒定
  const push = (x, y, z, r, g, b) => { P.push(x * s, y * s, z * s); C.push(r, g, b); };
  const L = 6, R = 0.55;
  const radAt = (t) => {
    let rad = R * (1 - 0.6 * t * t);
    if (t < 0.1) rad *= 0.75 + 2.5 * t; // 尾喷口收敛
    if (t > 0.8) rad *= (1 - t) / 0.2;  // 鼻锥更尖
    return rad;
  };
  /* 机身：锥柱，机头 +Y */
  for (let t = 0; t <= 1.0001; t += 1 / 64) {
    const rad = radAt(t), y = (t - 0.5) * L;
    for (let a = 0; a < Math.PI * 2 - 1e-6; a += Math.PI / 10)
      push(rad * Math.cos(a) + (Math.random() - 0.5) * 0.03, y, rad * Math.sin(a) + (Math.random() - 0.5) * 0.03, 255, 70 + Math.random() * 60, 40);
  }
  /* 座舱盖：背部小椭球点簇 */
  for (let u = 0; u <= 1.0001; u += 1 / 12) {
    const cy = 0.3 + u * 1.3, cr = 0.26 * Math.sin(Math.PI * u);
    const base = radAt((cy + L / 2) / L);
    for (let a = 0; a <= Math.PI + 1e-6; a += Math.PI / 6)
      push(cr * Math.cos(a) * 0.8, cy, base * 0.85 + cr * Math.sin(a), 255, 140 + Math.random() * 60, 90);
  }
  /* 主翼：后掠切尖三角翼，根弦 2.6 → 尖弦 0.5，微上反 */
  const S = 3.4;
  for (let x = -S; x <= S + 1e-6; x += 0.11) {
    const k = Math.abs(x) / S;
    const yLe = 0.9 - 2.1 * k, chord = 2.6 - 2.1 * k;
    for (let y = yLe - chord; y <= yLe + 1e-6; y += 0.11)
      push(x, y, 0.02 + Math.abs(x) * 0.05 + (Math.random() - 0.5) * 0.04, 230, 60 + Math.random() * 40, 35);
  }
  /* 翼尖导弹轨 */
  for (const sx of [-1, 1])
    for (let y = -1.8; y <= -1.1; y += 0.1)
      push(sx * (S + 0.06), y, 0.19, 255, 120, 60);
  /* 双外倾垂尾：x=±0.55、外倾 20°、后掠切尖 */
  for (const sx of [-1, 1])
    for (let h = 0; h <= 1.3 + 1e-6; h += 0.1) {
      const k = h / 1.3, chord = 1.2 - 0.7 * k, yLe = -1.5 - 0.8 * k;
      for (let y = yLe - chord; y <= yLe + 1e-6; y += 0.1)
        push(sx * (0.55 + h * 0.34) + (Math.random() - 0.5) * 0.04, y, 0.3 + h * 0.94, 255, 90, 50);
    }
  /* 后掠平尾：展 ±1.7，根弦 1.0 → 尖弦 0.4 */
  for (let x = -1.7; x <= 1.7 + 1e-6; x += 0.12) {
    const k = Math.abs(x) / 1.7;
    const yLe = -1.9 - 0.6 * k, chord = 1.0 - 0.6 * k;
    for (let y = yLe - chord; y <= yLe + 1e-6; y += 0.12)
      push(x, y, 0.06, 230, 70, 40);
  }
  return { pos: new Float32Array(P), rgb: new Float32Array(C), count: P.length / 3 };
}
function spawnEnemies() {
  for (const e of enemies) { scene.remove(e.obj); e.geo.dispose(); e.mat.dispose(); }
  enemies = []; enemyKills = 0;
  enemyBulletSpeed = THREE.MathUtils.clamp(diag * 0.6, diag * 0.2, 90);
  const center = vox.min.clone().add(vox.max).multiplyScalar(0.5);
  const es = diag / 60;
  for (let i = 0; i < enemyCfg; i++) {
    const { pos: lp, rgb, count } = genEnemyCloud(es);
    const v = buildVox(lp, count, 48);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    geo.setAttribute('pcdColor', new THREE.BufferAttribute(rgb, 3));
    const aliveAttr = new THREE.BufferAttribute(new Float32Array(count).fill(1), 1);
    aliveAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aAlive', aliveAttr);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uPointSize: { value: v.cell * 0.55 }, uScale },
      vertexShader: matRgb.vertexShader, fragmentShader: matRgb.fragmentShader,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    const obj = new THREE.Object3D();
    obj.add(points);
    scene.add(obj);
    const a = (i / Math.max(1, enemyCfg)) * Math.PI * 2 + 0.7;
    const sp = center.clone().addScaledVector(new THREE.Vector3(Math.cos(a), Math.sin(a), 0), diag * 0.7);
    sp.z = center.z + diag * 0.18;
    const dir = new THREE.Vector3(-Math.sin(a), Math.cos(a), 0);
    obj.position.copy(sp);
    obj.quaternion.setFromUnitVectors(Y_AXIS, dir); // 初始姿态水平无坡度，与 dir 一致
    enemies.push({
      obj, points, geo, mat, aliveAttr, vox: v, count,
      cloud: { count, rgb, values: null, vmin: 0, vmax: 255 },
      pos: sp.clone(), spawnPos: sp.clone(), dir: dir.clone(), spawnDir: dir.clone(),
      speed: diag / 20 * enemySpeedMul, fireT: 1.2 + i * 0.9 + Math.random(), alive: true, respawnT: 0, scale: es,
      desired: dir.clone(), bank: 0, turnRate: 0, pitchRate: 0, rollRate: 0,
      mode: 'attack', shots: 0, aimAngle: 180,
      inv: new THREE.Matrix4(), qInv: new THREE.Quaternion(),
    });
  }
  syncHud();
}
const enTmp = new THREE.Vector3(), enDesired = new THREE.Vector3();
const enCenter = new THREE.Vector3(), enLocal = new THREE.Vector3();
const enRight = new THREE.Vector3(), enUp = new THREE.Vector3();
const enQuat = new THREE.Quaternion();
function updateEnemies(dt) {
  if (!enemies.length) return;
  enCenter.copy(vox.min).add(vox.max).multiplyScalar(0.5);
  for (const e of enemies) {
    if (!e.alive) {
      e.respawnT -= dt;
      if (e.respawnT <= 0) reviveEnemy(e);
      continue;
    }
    enTmp.copy(pos).sub(e.pos);
    const dist = enTmp.length();
    /* 攻击航段循环：attack 接近开火、过近切 extend 脱离绕回，防锥角门下永久绕圈；
       脱离点 0.35diag：转弯弧最近接近 ≈14m，不会擦碰玩家 */
    if (e.mode === 'attack' && dist < diag * 0.35) e.mode = 'extend';
    else if (e.mode === 'extend' && dist > diag * 0.45) e.mode = 'attack';
    if (e.mode === 'extend') enDesired.copy(enTmp).normalize().multiplyScalar(-1);
    else enDesired.copy(enTmp).normalize();
    enTmp.copy(e.pos).sub(enCenter); enTmp.z = 0;
    if (enTmp.length() > diag * 1.1) enDesired.addScaledVector(enTmp.normalize(), -1.5); // 边界拉回
    const zMin = vox.min.z + diag * 0.06, zMax = vox.max.z + diag * 0.3;
    if (e.pos.z < zMin) enDesired.z += 1.2; else if (e.pos.z > zMax) enDesired.z -= 1.2; // 高度带
    enDesired.normalize();
    e.desired.lerp(enDesired, Math.min(1, dt * 3)).normalize(); // 低通：模式切换不跳变
    e.desired.z = THREE.MathUtils.clamp(e.desired.z, -ENEMY_PITCH_SIN, ENEMY_PITCH_SIN); // 目标俯仰限制
    e.desired.normalize();
    /* bank-to-turn 飞控：滚转压坡度（目标坡度 ∝ 水平误差，连续无抖振）→ 拉杆沿升力轴掰机头；
       坡度帽 125°：目标在下方时升力轴指向斜下方，拉杆即俯冲转弯，升降与转向同一量；
       横转率 = pitchRate·sin(bank) 涌现，dir ≡ q·Y 恒成立，局部 DDA 刚体语义不破 */
    const q = e.obj.quaternion;
    enRight.set(1, 0, 0).applyQuaternion(q);
    enUp.set(0, 0, 1).applyQuaternion(q);
    const bank = Math.atan2(enRight.z, enUp.z); // 从姿态实时解算坡度（右翼上为正）
    e.bank = bank;
    const psiErr = Math.atan2(e.dir.x * e.desired.y - e.dir.y * e.desired.x, e.dir.x * e.desired.x + e.dir.y * e.desired.y);
    let bankT = THREE.MathUtils.clamp(psiErr * 2, -ENEMY_BANK_CAP, ENEMY_BANK_CAP);
    if (Math.abs(psiErr) > 2.6) bankT = Math.sign(bank || 1) * ENEMY_BANK_CAP; // 180° 掉头保持当前坡度方向，防符号抖振
    const rollRate = THREE.MathUtils.clamp((bankT - bank) * 3, -ENEMY_ROLL_RATE, ENEMY_ROLL_RATE);
    const wMax = e.speed / (ENEMY_TURN_R * 6 * e.scale); // 拉杆速率上限 → 转弯半径 ≥ 2 倍机身
    const cosAng = THREE.MathUtils.clamp(e.dir.dot(e.desired), -1, 1);
    let pitchRate = THREE.MathUtils.clamp(e.desired.dot(enUp) * 2, -wMax, wMax);
    if (cosAng < -0.98) pitchRate = wMax * 0.5 * Math.sign(bank || 1); // 近 180° 反平行：沿当前坡度拉杆破对称
    if (e.dir.z > 0.85 && pitchRate > 0) pitchRate *= 0.2; // 极端俯仰软帽
    if (e.dir.z < -0.85 && pitchRate < 0) pitchRate *= 0.2;
    enQuat.setFromAxisAngle(Y_AXIS, -rollRate * dt); q.multiply(enQuat); // 绕机头轴滚转
    enQuat.setFromAxisAngle(X_AXIS, pitchRate * dt); q.multiply(enQuat); // 绕右翼轴拉杆
    e.dir.copy(Y_AXIS).applyQuaternion(q);
    e.turnRate = Math.abs(pitchRate); e.pitchRate = pitchRate; e.rollRate = rollRate;
    e.pos.addScaledVector(e.dir, e.speed * dt);
    e.obj.position.copy(e.pos);
    e.obj.updateMatrixWorld();
    e.inv.copy(e.obj.matrixWorld).invert();
    e.qInv.copy(q).invert();
    enTmp.copy(pos).sub(e.pos).normalize();
    e.aimAngle = THREE.MathUtils.radToDeg(e.dir.angleTo(enTmp));
    e.fireT -= dt;
    if (e.fireT <= 0) {
      if (dist < diag * 1.2 && e.dir.dot(enTmp) >= ENEMY_FIRE_COS) {
        e.fireT = 2.2 + Math.random() * 1.3;
        e.shots++;
        launchFrom(enemyBulletPool, e.pos, enTmp, enemyBulletSpeed);
        Sfx.shoot();
      } else e.fireT = 0.25; // 锥角外短重试，不浪费整周期
    }
    if (invuln <= 0) {
      enLocal.copy(pos).applyMatrix4(e.inv);
      if (collidesIn(e.vox, enLocal, Math.max(vox.r, e.vox.cell * 0.55))) die('被敌机击落');
    }
  }
}
function killEnemy(e) {
  e.alive = false;
  e.points.visible = false;
  e.respawnT = ENEMY_RESPAWN;
  enemyKills++;
  score += 500;
  burst(e.pos, ENEMY_COLOR, 120, vox.cell * 16);
  Sfx.boom();
  showBanner('敌机击坠 +500', 2200);
  syncHud();
}
/* 击坠 20s 后同槽位满状态复活：不重建 geometry，清破坏态回出生环 */
function reviveEnemy(e) {
  e.alive = true;
  e.points.visible = true;
  e.aliveAttr.array.fill(1);
  e.aliveAttr.needsUpdate = true;
  e.vox.destroyed.clear();
  e.vox.destroyedPoints = 0;
  e.pos.copy(e.spawnPos);
  if (e.pos.distanceTo(pos) < diag * 0.4) // 防贴脸重生：XY 镜像到环对侧，高度保留
    e.pos.set(enCenter.x * 2 - e.spawnPos.x, enCenter.y * 2 - e.spawnPos.y, e.spawnPos.z);
  e.dir.copy(e.spawnDir);
  e.mode = 'attack'; e.bank = 0; e.turnRate = 0; e.pitchRate = 0; e.rollRate = 0;
  e.desired.copy(e.spawnDir);
  e.fireT = 1.2 + Math.random();
  e.respawnT = 0;
  e.obj.position.copy(e.pos);
  e.obj.quaternion.setFromUnitVectors(Y_AXIS, e.dir);
  e.obj.updateMatrixWorld();
  e.inv.copy(e.obj.matrixWorld).invert();
  e.qInv.copy(e.obj.quaternion).invert();
  showBanner('敌机增援进场', 1500);
  syncHud();
}
let shootFlashTimer = 0;

/* ---- 坠机 / 结算 ---- */
function die(cause = '坠机') {
  lives--; invuln = 2.5;
  burst(pos, new THREE.Color(0x2ee6a6), 40, vox.cell * 14);
  Sfx.boom();
  el.vignette.classList.add('flash');
  setTimeout(() => el.vignette.classList.remove('flash'), 120);
  if (lives <= 0) { endGame(); return; }
  respawn();
  showBanner(`${cause} · 剩余生命 ${lives}`);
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
  el.resBadge.textContent = `破坏率 ${fmtPct(pct)}% · 命中率 ${acc}% · 炸弹 ${bombsThrown} · 击坠 ${enemyKills} · 用时 ${fmtTime(playTime)}`;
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
  el.enemies.textContent = String(enemyKills); // 重生机制下击坠为累计数
  syncTargetHud();
  [...el.lives.children].forEach((s, i) => s.classList.toggle('lost', i >= lives));
  el.topfill.style.width = pct + '%';
}
/* 目标位：准星夹角最小存活敌机的破坏率；全灭时显示最近一批增援倒数 */
const tgtV = new THREE.Vector3();
function syncTargetHud() {
  let best = null, bestAng = Infinity;
  const dir = calcDir();
  for (const e of enemies) {
    if (!e.alive) continue;
    const a = tgtV.copy(e.pos).sub(pos).normalize().angleTo(dir);
    if (a < bestAng) { bestAng = a; best = e; }
  }
  let text;
  if (best) text = fmtPct(best.vox.destroyedPoints / best.count * 100) + '%';
  else {
    let t = Infinity;
    for (const e of enemies) if (!e.alive && e.respawnT > 0) t = Math.min(t, e.respawnT);
    text = t < Infinity ? `增援 ${Math.ceil(t)}s` : '--';
  }
  if (el.target.textContent !== text) el.target.textContent = text;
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
  spawnEnemies();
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
el.cfgEnemies.value = String(enemyCfg);
el.cfgEnemies.addEventListener('change', () => {
  enemyCfg = THREE.MathUtils.clamp(+el.cfgEnemies.value || 0, 0, 3);
  try { localStorage.setItem('pointfps-enemies', String(enemyCfg)); } catch (e) { /* 隐私模式等 */ }
});
el.cfgEnemySpeed.value = String(enemySpeedMul);
el.cfgEnemySpeed.addEventListener('change', () => {
  const v = parseFloat(el.cfgEnemySpeed.value);
  enemySpeedMul = [0.75, 1, 1.5].includes(v) ? v : 1;
  try { localStorage.setItem('pointfps-enemy-speed', String(enemySpeedMul)); } catch (e) { /* 同上 */ }
});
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

  updateEnemies(dt);
  updateProjectiles(dt);

  if (invuln <= 0 && collides()) die();

  syncTargetHud(); // 目标切换随鼠标每帧发生，不能只靠 syncHud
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
  get enemies() { return enemies.map((e) => ({ pos: e.pos.toArray(), dir: e.dir.toArray(), speed: e.speed, destroyed: e.vox.destroyedPoints, count: e.count, alive: e.alive, respawnT: e.respawnT, bank: e.bank, turnRate: e.turnRate, pitchRate: e.pitchRate, rollRate: e.rollRate, mode: e.mode, aimAngle: e.aimAngle, shots: e.shots })); },
  get enemyKills() { return enemyKills; },
  get enemyScale() { return enemies.length ? enemies[0].scale : 0; },
  get enemySpeedMul() { return enemySpeedMul; },
  get diag() { return diag; },
  get enemyBullets() { return enemyBulletPool.items.filter((b) => b.active).length; },
  setAim(y, p) { yaw = y; pitch = p; }, // 仅冒烟测试跟踪瞄准用
  setInvuln(v) { invuln = v; }, // 仅冒烟测试隔离敌机火力用
  hitProbe(step) { return nearestHit(pos, calcDir(), step); }, // 仅诊断：当前视线最近命中距离
  get enemyLivePoint() { // 仅测试瞄准：首个存活敌机的首个存活格中心（世界系）——中心被炸空后原点不再可命中
    const e = enemies.find((x) => x.alive);
    if (!e) return null;
    const { cell, min, nx, ny, cells, destroyed } = e.vox;
    for (const key of cells.keys()) {
      if (destroyed.has(key)) continue;
      const ix = key % nx, iy = Math.floor(key / nx) % ny, iz = Math.floor(key / (nx * ny));
      enTmp.set(min.x + (ix + 0.5) * cell, min.y + (iy + 0.5) * cell, min.z + (iz + 0.5) * cell).applyMatrix4(e.obj.matrixWorld);
      return enTmp.toArray();
    }
    return null;
  },
  get keyF() { return keys.has('KeyF'); },
  get bombCd() { return bombCd; },
  get count() { return cloud ? cloud.count : 0; },
};
