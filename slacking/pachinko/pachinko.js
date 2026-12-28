/* 番外 · 悄悄弹珠机：博弈 Plinko（Canvas 2D 自写物理，零依赖零资产）
   点开始随机倍率（2/4/6/8/10），12 槽按倍率撒中奖槽（6/4/3/2/1 个）；
   每球结算后重抽倍率、重撒中奖槽（派彩按发球时倍率）；
   珠子即筹码：初始 50 颗，加注扣珠叠注（+1/+10/+100/+1000，可赊账扣成负数），
   发球前可预堆、落槽前可追注（单球在飞）；中奖返 注×倍率，落空输注；
   掉回发球槽一律退注重来（不扣筹码、不换面）；
   筹码 ≤0 不自动结束，暂停罩「收手结算」手动收尾，分数 = 净赚（可为负）。
   右下角弹簧拉杆下拉蓄力（拉到底满力、松手弹射，待发球随头下沉）+ 顶部固定双圆弧导流；
   5 排钉对齐 12 槽（奇排去边钉开侧通道），固定 1/240s 物理步长防高速穿透。
   封面 / 结算背后跑 attract 演示珠，页面始终是活的。 */
'use strict';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const canvas = $('game');
const ctx = canvas.getContext('2d');
const el = {
  topfill: $('topfill'), banner: $('banner'), veil: $('veil'),
  start: $('screen-start'), play: $('screen-play'), result: $('screen-result'),
  bank: $('hud-bank'), mult: $('hud-mult'), bet: $('hud-bet'),
  chargeHint: $('charge-hint'), chargeFill: $('charge-fill'), chargePct: $('charge-pct'),
  btnMute: $('btn-mute'),
  startHi: $('start-hi'), resScore: $('res-score'), resBadge: $('res-badge'),
  resSum: $('res-sum'), resHi: $('res-hi'), resNew: $('res-new'),
};

/* ---- 常量：虚拟台面 360×560，渲染时等比缩放 ---- */
const VW = 360, VH = 560;
const BALL_R = 7;
const GRAV = 900;               // 虚拟单位/s²
const DT = 1 / 240;             // 固定物理步长（最高速 1380 → 每步 5.75 < 碰撞半径和）
const START_BANK = 50;          // 初始筹码（珠）
const MULTS = [2, 4, 6, 8, 10];
const WIN_COUNT = { 2: 6, 4: 4, 6: 3, 8: 2, 10: 1 };  // 倍率 → 中奖槽数
const LANE_X = 330;             // 发射轨内墙
const SLOT_N = 12;
const SLOT_W = LANE_X / SLOT_N;                       // 27.5
const DIVS = Array.from({ length: SLOT_N + 1 }, (_, k) => k * SLOT_W);
const SLOT_TOP = 498;
/* 顶部圆顶：顶墙 + 左右固定 1/4 圆弧（右弧接发射轨出口导左，左弧兜落） */
const DOME_Y = 40, DOME_R = 70;
const WALL_TOP = DOME_Y + DOME_R;                   // 110 外墙/圆弧接点
const LANE_TOP = 130;                               // 内墙顶低于接点：弱球从墙顶上方越过，不撞端点帽
const ARC_L = { cx: DOME_R, cy: WALL_TOP, r: DOME_R, a0: Math.PI, a1: Math.PI * 1.5 };
const ARC_R = { cx: VW - DOME_R, cy: WALL_TOP, r: DOME_R, a0: -Math.PI / 2, a1: 0 };
const ARC_REST = 0.5;           // 右弧径向恢复系数（另加切向摩擦耗能）
const ARC_L_REST = 0.6;         // 左弧恢复系数：送回左中区但保留落点散布
/* 右下角弹簧拉杆：固定横梁锚点 + 拉伸弹簧 + 拉杆头（下拉=弹簧伸长，松手弹射） */
const KNOB_X = 345, GRAB_R = 26;
const LEVER_ANCHOR = 496;                            // 固定横梁 y
const HEAD_Y0 = 516, HEAD_TRAVEL = 36, HEAD_H = 10;  // 拉杆头 rest / 行程 / 高
const PULL_MIN = 0;             // 任何松手都发球；点按=最弱球=退注，误触无代价
const PULL_RATE = 1 / 0.9;      // Space 按住渐拉满速度（/s）
const V_MIN = 880, V_MAX = 1380;                     // 下限保证点按也够顶：全区间无死区，弱拉落右
const FIRE_CD = 0.22;
const GREEN = '#2ee6a6', GOLD = '#ffb02e', RED = '#ff5c7a';

const TIERS = [
  [2000, '工位赌神', '老板以为你在思考人生，其实你在数筹码。'],
  [800, '摸鱼赢家', '见好就收也是本事，赌神之路稳步前进。'],
  [300, '回本小赚', '运气站在你这边，下一局敢不敢追注？'],
  [0, '保本打工人', '不输不赢，工位摸鱼的最高境界。'],
  [-Infinity, '负债打工人', '赊账追注一时爽，收手结算火葬场。'],
];

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

/* ---- 运行状态 ---- */
let state = 'start';            // start | play | result
let paused = false;
let bankroll = START_BANK, bet = 0;
let mult = 4, winSlots = new Set();
let totalWon = 0, shots = 0, wins = 0, peak = START_BANK;
let clock = 0;
let pulling = false, pull = 0, pullKey = false, cooldown = 0;
let leverVis = 0, leverV = 0;   // 旋钮视觉位置（弹簧回弹）
let balls = [], particles = [], floats = [];
let shake = 0, attractT = 0.4;
let bannerText = '', bannerUntil = -1;
let hi = 0;
try { hi = +(localStorage.getItem('pachinko-hi') || 0); } catch (e) { /* 隐私模式等 */ }

/* ---- 音效：WebAudio 合成（同 bees 的 Sfx 结构） ---- */
const Sfx = (() => {
  let ctxA = null, master = null, noise = null;
  let muted = false;
  try { muted = localStorage.getItem('pachinko-muted') === '1'; } catch (e) { /* 同上 */ }
  function ensure() {
    if (!ctxA) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctxA = new AC();
      master = ctxA.createGain(); master.gain.value = muted ? 0 : 0.5; master.connect(ctxA.destination);
      noise = ctxA.createBuffer(1, Math.floor(ctxA.sampleRate * 0.4), ctxA.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctxA.state === 'suspended') ctxA.resume();
  }
  function tone(type, f0, f1, dur, vol, t0 = 0) {
    if (!ctxA) return;
    const t = ctxA.currentTime + t0;
    const o = ctxA.createOscillator(), g = ctxA.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
  }
  function hiss(dur, vol, freq, type = 'bandpass', t0 = 0) {
    if (!ctxA) return;
    const t = ctxA.currentTime + t0;
    const s = ctxA.createBufferSource(); s.buffer = noise;
    const f = ctxA.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = ctxA.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur + 0.02);
  }
  let lastPeg = 0, lastWall = 0;
  return {
    ensure,
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      if (master) master.gain.value = muted ? 0 : 0.5;
      try { localStorage.setItem('pachinko-muted', muted ? '1' : '0'); } catch (e) { /* 同上 */ }
      return muted;
    },
    launch() { tone('square', 180, 760, 0.18, 0.1); hiss(0.12, 0.08, 900, 'highpass'); },
    lever(p) { tone('triangle', 300 + p * 420, 320 + p * 420, 0.03, 0.05); },
    bet(n) {
      const f = 520 + (n >= 1000 ? 300 : n >= 100 ? 200 : n >= 10 ? 100 : 0);
      tone('triangle', f, f + 180, 0.06, 0.08);
    },
    peg(sp) {
      const now = performance.now();
      if (now - lastPeg < 30) return;   // 密集碰撞限流，避免爆音
      lastPeg = now;
      const f = 480 + Math.min(sp, 900) * 0.9;
      tone('triangle', f, f * 0.6, 0.05, 0.07);
    },
    wall(sp) {
      const now = performance.now();
      if (now - lastWall < 50) return;
      lastWall = now;
      tone('triangle', 240, 140, 0.05, clamp(sp / 2500, 0.02, 0.06));
    },
    win(pay) {
      [660, 880, 1175].forEach((f, i) => tone('triangle', f, f, 0.11, 0.12, i * 0.07));
      if (pay >= 40) [523, 659, 784, 1047].forEach((f, i) => tone('square', f, f, 0.13, 0.1, 0.24 + i * 0.08));
    },
    miss() { tone('sine', 160, 60, 0.25, 0.13); },
    refund() { tone('sine', 300, 420, 0.1, 0.06); },
  };
})();

/* ---- 台面几何：5 排钉对齐 12 槽（偶排隔板 / 奇排槽心去边钉开侧通道） ---- */
const pegs = [];
for (let row = 0; row < 5; row++) {
  const y = 190 + row * 60;
  if (row % 2 === 0) {
    for (let k = 1; k < SLOT_N; k++) pegs.push({ x: k * SLOT_W, y, r: 4.5, flash: 0 });
  } else {
    for (let k = 1; k < SLOT_N - 1; k++) pegs.push({ x: (k + 0.5) * SLOT_W, y, r: 4.5, flash: 0 });
  }
}

/* 随机倍率 + 撒中奖槽 */
function rollBoard() {
  mult = MULTS[Math.floor(Math.random() * MULTS.length)];
  winSlots = new Set();
  while (winSlots.size < WIN_COUNT[mult]) winSlots.add(Math.floor(Math.random() * SLOT_N));
}

/* ---- 碰撞：圆-线段（返回撞击法向速度，0 = 未撞） ---- */
function segHit(b, ax, ay, bx, by, pad, rest) {
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  let t = L2 ? ((b.x - ax) * dx + (b.y - ay) * dy) / L2 : 0;
  t = clamp(t, 0, 1);
  const px = ax + dx * t, py = ay + dy * t;
  let nx = b.x - px, ny = b.y - py;
  let d = Math.hypot(nx, ny);
  const R = BALL_R + pad;
  if (d >= R) return 0;
  if (d < 1e-6) { nx = -dy; ny = dx; d = Math.hypot(nx, ny) || 1; }
  nx /= d; ny /= d;
  b.x = px + nx * R; b.y = py + ny * R;
  const vn = b.vx * nx + b.vy * ny;
  if (vn < 0) {
    b.vx -= (1 + rest) * vn * nx;
    b.vy -= (1 + rest) * vn * ny;
    return -vn;
  }
  return 0;
}

/* ---- 碰撞：圆-弧（球约束在弧内，径向反射 + 切向摩擦耗能） ---- */
function arcHit(b, a, rest) {
  const dx = b.x - a.cx, dy = b.y - a.cy;
  const d = Math.hypot(dx, dy);
  if (d < 1e-6) return 0;
  let ang = Math.atan2(dy, dx);
  while (ang < a.a0) ang += Math.PI * 2;
  while (ang > a.a0 + Math.PI * 2) ang -= Math.PI * 2;
  if (ang > a.a1) return 0;
  const R = a.r - BALL_R;
  if (d <= R) return 0;
  b.x = a.cx + (dx / d) * R; b.y = a.cy + (dy / d) * R;
  const nx = -dx / d, ny = -dy / d;      // 指向圆心的内法向
  const vn = b.vx * nx + b.vy * ny;
  if (vn < 0) {
    b.vx -= (1 + rest) * vn * nx;
    b.vy -= (1 + rest) * vn * ny;
    const tx = -ny, ty = nx;             // 切向摩擦：沿弧滑动损耗
    const vt = b.vx * tx + b.vy * ty;
    b.vx -= vt * 0.2 * tx; b.vy -= vt * 0.2 * ty;
    return -vn;
  }
  return 0;
}

/* ---- 筹码 / 发射 / 结算 ---- */
function addBet(n = 1) {
  if (state !== 'play' || paused || balls.length > 1) return;
  bankroll -= n; bet += n;      // 可赊账：筹码允许扣成负数
  Sfx.bet(n);
  if (el.bet.animate) el.bet.animate([{ transform: 'scale(1.4)' }, { transform: 'scale(1)' }], { duration: 160 });
}

function launch(pow) {
  if (state !== 'play' || paused || balls.length > 0) return;
  if (bet <= 0) { bankroll--; bet = 1; }   // 空注发射自动押 1（可赊账）
  const v = V_MIN + (V_MAX - V_MIN) * pow * pow;   // 二次曲线：低力度段放大分辨率（弱拉落右）
  balls.push({ x: 345, y: HEAD_Y0 + pow * HEAD_TRAVEL - HEAD_H / 2 - BALL_R, vx: 0, vy: -v, slowT: 0, life: 0, trail: [] });
  shots++;
  Sfx.launch();
}

function attractLaunch() {
  if (balls.length >= 6) return;
  const v = V_MIN + (V_MAX - V_MIN) * Math.pow(0.05 + Math.random() * 0.95, 2);
  balls.push({ x: 345, y: HEAD_Y0 - HEAD_H / 2 - BALL_R, vx: 0, vy: -v, slowT: 0, life: 0, trail: [] });
}

function burst(x, y, color, n, spd) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = spd * (0.35 + Math.random() * 0.65);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 40, life: 0.6, max: 0.6, color, size: 1.5 + Math.random() * 2 });
  }
}
function floatText(x, y, text, color, size = 14) {
  floats.push({ x, y, text, color, size, life: 1.1 });
}
function banner(text, dur) { bannerText = text; bannerUntil = clock + dur; }

/* 落槽：中奖返 注×倍率（按发球时倍率），落空输注；结算后重抽倍率 */
function resolveSlot(b, i) {
  balls.splice(i, 1);
  const idx = clamp(Math.floor(b.x / SLOT_W), 0, SLOT_N - 1);
  const cx = (idx + 0.5) * SLOT_W;
  if (state !== 'play') { burst(cx, 530, GREEN, 6, 90); rollBoard(); return; }  // attract 静默换面
  const stake = bet; bet = 0;
  const m = mult;
  if (winSlots.has(idx)) {
    const pay = stake * m;
    bankroll += pay; totalWon += pay; wins++;
    peak = Math.max(peak, bankroll);
    burst(cx, 528, pay >= stake * 6 ? GOLD : GREEN, 22, 160);
    floatText(cx, 505, '+' + pay, GREEN, 16);
    Sfx.win(pay);
    shake = Math.max(shake, 0.3);
  } else {
    burst(cx, 528, RED, 8, 90);
    floatText(cx, 505, '-' + stake, RED, 13);
    Sfx.miss();
  }
  rollBoard();
  banner(`新倍率 ×${mult} · ${winSlots.size} 个中奖槽`, 2.5);
}

/* 掉回发球槽：一律退注不扣、不重抽，拉杆重来 */
function drain(b, i) {
  balls.splice(i, 1);
  if (state !== 'play') return;
  bankroll += bet; bet = 0; shots--;
  Sfx.refund();
  floatText(345, 520, '退注 · 重来', '#78828a', 11);
}

/* ---- 物理步进 ---- */
function stepPhysics(dt) {
  for (let i = balls.length - 1; i >= 0; i--) {
    const b = balls[i];
    b.life += dt;
    b.vy += GRAV * dt;
    b.x += b.vx * dt; b.y += b.vy * dt;

    /* 外墙 / 顶墙 / 发射轨内墙 / 底 */
    let imp = 0;
    imp = Math.max(imp, segHit(b, 0, WALL_TOP, 0, VH, 0, 0.5));
    imp = Math.max(imp, segHit(b, VW, WALL_TOP, VW, VH, 0, 0.5));
    imp = Math.max(imp, segHit(b, DOME_R, DOME_Y, VW - DOME_R, DOME_Y, 0, 0.5));
    imp = Math.max(imp, segHit(b, LANE_X, LANE_TOP, LANE_X, VH, 0, 0.5));
    imp = Math.max(imp, segHit(b, 0, VH, LANE_X, VH, 0, 0.4));
    imp = Math.max(imp, segHit(b, LANE_X, VH, VW, VH, 0, 0.4));
    /* 顶部固定双圆弧导流 */
    imp = Math.max(imp, arcHit(b, ARC_L, ARC_L_REST));
    imp = Math.max(imp, arcHit(b, ARC_R, ARC_REST));
    /* 槽隔板 */
    for (let k = 1; k < SLOT_N; k++) {
      imp = Math.max(imp, segHit(b, DIVS[k], SLOT_TOP, DIVS[k], VH, 2.5, 0.35));
    }
    /* 钉子：圆-圆 + 切向微扰，破对称堆叠 */
    for (const p of pegs) {
      const dx = b.x - p.x, dy = b.y - p.y;
      const R = BALL_R + p.r, d2 = dx * dx + dy * dy;
      if (d2 >= R * R || d2 < 1e-9) continue;
      const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
      b.x = p.x + nx * R; b.y = p.y + ny * R;
      const vn = b.vx * nx + b.vy * ny;
      if (vn < 0) {
        b.vx -= 1.35 * vn * nx; b.vy -= 1.35 * vn * ny;
        const j = (Math.random() - 0.5) * 14;
        b.vx += -ny * j; b.vy += nx * j;
        p.flash = 0.25;
        if (state === 'play') Sfx.peg(-vn);
      }
    }
    if (imp > 60 && state === 'play') Sfx.wall(imp);

    /* 卡珠自救：低速超时随机弹一下 */
    const sp = Math.hypot(b.vx, b.vy);
    b.slowT = sp < 15 ? b.slowT + dt : 0;
    if (b.slowT > 1.2) {
      b.vx += (Math.random() - 0.5) * 160; b.vy -= 140; b.slowT = 0;
    }

    /* 落槽 / 掉回发射轨 / 寿命兜底 */
    if (b.y > 545 && b.x > LANE_X) { drain(b, i); continue; }
    if (b.y > 512 && b.x < LANE_X) { resolveSlot(b, i); continue; }
    if (b.life > 25) { drain(b, i); continue; }
  }
}

/* ---- 画布尺寸与台面变换 ---- */
let dpr = 1, W = 0, H = 0, scale = 1, ox = 0, oy = 0;
function measure() {
  W = stage.clientWidth; H = stage.clientHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const bx = W * 0.04, bw = W * 0.92, by = H * 0.105, bh = H * 0.755;
  scale = Math.min(bw / VW, bh / VH);
  ox = bx + (bw - VW * scale) / 2;
  oy = by + (bh - VH * scale) / 2;
}
new ResizeObserver(measure).observe(stage);
addEventListener('resize', measure);

/* ---- 渲染 ---- */
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawBall(x, y) {
  const g = ctx.createRadialGradient(x - 2.5, y - 2.5, 1, x, y, BALL_R);
  g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#9fb8ad');
  ctx.fillStyle = g;
  ctx.shadowColor = GREEN; ctx.shadowBlur = 10;
  ctx.beginPath(); ctx.arc(x, y, BALL_R, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
}

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const sx = shake > 0 ? (Math.random() - 0.5) * shake * 10 : 0;
  const sy = shake > 0 ? (Math.random() - 0.5) * shake * 10 : 0;
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (ox + sx), dpr * (oy + sy));
  const font = '"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';

  /* 台面板 */
  rr(-6, -6, VW + 12, VH + 12, 14);
  ctx.fillStyle = '#0b0f12'; ctx.fill();
  ctx.strokeStyle = '#ffffff1c'; ctx.lineWidth = 1.5; ctx.stroke();
  /* 发射轨底色 */
  ctx.fillStyle = '#080c0f';
  ctx.fillRect(LANE_X, WALL_TOP, VW - LANE_X, VH - WALL_TOP);
  /* 轨道上行箭头 */
  ctx.strokeStyle = '#2ee6a62e'; ctx.lineWidth = 2; ctx.lineCap = 'round';
  for (const y of [460, 380, 300, 220]) {
    ctx.beginPath();
    ctx.moveTo(339, y + 6); ctx.lineTo(345, y); ctx.lineTo(351, y + 6);
    ctx.stroke();
  }

  /* 12 槽：中奖槽绿色脉冲高亮 ×M，落空槽暗色 */
  const pulse = 0.5 + 0.5 * Math.sin(clock * 4);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let k = 0; k < SLOT_N; k++) {
    const x0 = DIVS[k] + 2.5, x1 = DIVS[k + 1] - 2.5;
    const win = winSlots.has(k);
    ctx.fillStyle = win ? `rgba(46,230,166,${0.13 + 0.09 * pulse})` : '#ffffff06';
    ctx.fillRect(x0, SLOT_TOP + 3, x1 - x0, VH - SLOT_TOP - 5);
    if (win) {
      ctx.fillStyle = GREEN;
      ctx.font = `700 11px ${font}`;
      ctx.fillText('×' + mult, (x0 + x1) / 2, 532);
    }
  }

  /* 墙体 / 隔板 */
  ctx.strokeStyle = '#ffffff2a'; ctx.lineWidth = 2; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, WALL_TOP); ctx.lineTo(0, VH);
  ctx.moveTo(VW, WALL_TOP); ctx.lineTo(VW, VH);
  ctx.moveTo(DOME_R, DOME_Y); ctx.lineTo(VW - DOME_R, DOME_Y);
  ctx.moveTo(LANE_X, LANE_TOP); ctx.lineTo(LANE_X, VH);
  ctx.stroke();
  /* 顶部固定双圆弧 */
  ctx.beginPath(); ctx.arc(ARC_L.cx, ARC_L.cy, DOME_R, Math.PI, Math.PI * 1.5); ctx.stroke();
  ctx.beginPath(); ctx.arc(ARC_R.cx, ARC_R.cy, DOME_R, -Math.PI / 2, 0); ctx.stroke();
  for (let k = 1; k < SLOT_N; k++) {
    ctx.strokeStyle = '#2a343a'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(DIVS[k], SLOT_TOP); ctx.lineTo(DIVS[k], VH); ctx.stroke();
    ctx.fillStyle = '#4a555c';
    ctx.beginPath(); ctx.arc(DIVS[k], SLOT_TOP, 2, 0, Math.PI * 2); ctx.fill();
  }

  /* 钉子（命中闪绿） */
  for (const p of pegs) {
    if (p.flash > 0) {
      ctx.fillStyle = GREEN;
      ctx.shadowColor = GREEN; ctx.shadowBlur = 8;
    } else {
      ctx.fillStyle = '#3a444b';
      ctx.shadowBlur = 0;
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.shadowBlur = 0;

  /* 右下角弹簧拉杆：固定横梁 + 拉伸弹簧 + 拉杆头（下拉=伸长，松手弹射） */
  {
    const hy = HEAD_Y0 + leverVis * HEAD_TRAVEL;
    /* 固定横梁（锚点，不动） */
    ctx.fillStyle = '#39434a';
    rr(332, LEVER_ANCHOR - 4, 26, 6, 2); ctx.fill();
    ctx.fillStyle = '#4a555c';
    ctx.beginPath(); ctx.arc(335, LEVER_ANCHOR - 1, 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(355, LEVER_ANCHOR - 1, 1.5, 0, Math.PI * 2); ctx.fill();
    /* 弹簧：横梁底 → 拉杆头顶，下拉时线圈伸开 */
    const y0 = LEVER_ANCHOR + 2, y1 = hy - HEAD_H / 2;
    const coils = 7, amp = 6;
    ctx.strokeStyle = pulling ? GREEN : '#4a555c'; ctx.lineWidth = 2;
    ctx.shadowColor = GREEN; ctx.shadowBlur = pulling ? 6 : 0;
    ctx.beginPath(); ctx.moveTo(KNOB_X, y0);
    for (let i = 1; i < coils * 2; i++) {
      ctx.lineTo(KNOB_X + (i % 2 ? amp : -amp), y0 + (y1 - y0) * (i / (coils * 2)));
    }
    ctx.lineTo(KNOB_X, y1); ctx.stroke();
    ctx.shadowBlur = 0;
    /* 拉杆头 */
    ctx.fillStyle = pulling ? GREEN : '#4a555c';
    ctx.shadowColor = GREEN; ctx.shadowBlur = pulling ? 10 : 0;
    rr(KNOB_X - 9, hy - HEAD_H / 2, 18, HEAD_H, 4); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#0b0f12'; ctx.lineWidth = 1.5;   // 防滑纹
    for (const dx of [-4, 0, 4]) {
      ctx.beginPath(); ctx.moveTo(KNOB_X + dx, hy - 3); ctx.lineTo(KNOB_X + dx, hy + 3); ctx.stroke();
    }
    /* 待发球坐在拉杆头上，随拉下沉 */
    if (state === 'play' && balls.length === 0 && !paused) drawBall(KNOB_X, y1 - BALL_R);
  }

  /* 珠子：拖尾 + 本体 */
  for (const b of balls) {
    for (let k = 0; k < b.trail.length; k++) {
      const t = b.trail[k], a = (k + 1) / b.trail.length;
      ctx.fillStyle = `rgba(46,230,166,${a * 0.16})`;
      ctx.beginPath(); ctx.arc(t.x, t.y, BALL_R * a * 0.8, 0, Math.PI * 2); ctx.fill();
    }
    drawBall(b.x, b.y);
  }

  /* 粒子 */
  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;

  /* 飘字 */
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const f of floats) {
    ctx.globalAlpha = clamp(f.life, 0, 1);
    ctx.fillStyle = f.color;
    ctx.font = `700 ${f.size}px ${font}`;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;
}

/* ---- HUD 同步（有变化才写 DOM） ---- */
const cache = {};
function setText(node, key, text) {
  if (cache[key] !== text) { cache[key] = text; node.textContent = text; }
}
function syncHud() {
  setText(el.bank, 'bank', String(bankroll));
  setText(el.mult, 'mult', '×' + mult);
  setText(el.bet, 'bet', String(bet));
  el.bank.style.color = bankroll < 0 ? RED : '';
  el.bet.style.color = bet > 0 ? GREEN : '';
  const health = state === 'play' ? clamp(bankroll / peak * 100, 0, 100) : 0;
  el.topfill.style.width = health + '%';
  el.chargeFill.style.width = (pulling ? pull * 100 : 0) + '%';
  setText(el.chargePct, 'pct', Math.round(pulling ? pull * 100 : 0) + '%');
  const hint = balls.length > 0
    ? '球在飞 · 落槽前可追注 · Esc 收手结算'
    : '下拉拉杆蓄力 · 轻拉落右 重拉扫左 · 松手发射';
  setText(el.chargeHint, 'hint', hint);
  if (clock < bannerUntil) {
    setText(el.banner, 'banner', bannerText);
    el.banner.classList.add('show');
  } else {
    el.banner.classList.remove('show');
  }
}

/* ---- 流程 ---- */
function startGame() {
  balls = []; particles = []; floats = [];
  rollBoard();
  bankroll = START_BANK; bet = 0;
  totalWon = 0; shots = 0; wins = 0; peak = START_BANK;
  clock = 0; cooldown = 0;
  pulling = false; pull = 0; pullKey = false; ptrId = null;
  banner(`本局 ×${mult} · ${winSlots.size} 个中奖槽`, 3);
  state = 'play'; paused = false;
  el.start.classList.add('hidden');
  el.result.classList.add('hidden');
  el.play.classList.remove('hidden');
  el.veil.classList.add('hidden');
  Sfx.ensure();
}

function finish() {
  state = 'result'; paused = false; pulling = false; pull = 0; pullKey = false;
  bankroll += bet; bet = 0; balls = [];   // 收手：未结算的注退回筹码
  const net = bankroll - START_BANK;
  attractT = 0.6;
  el.play.classList.add('hidden');
  el.veil.classList.add('hidden');
  el.resScore.textContent = net;
  el.resScore.style.color = net < 0 ? RED : '';
  el.resBadge.textContent = `发射 ${shots} · 命中 ${wins} · 总赢取 ${totalWon} · 最高筹码 ${peak}`;
  const tier = TIERS.find((t) => net >= t[0]) || TIERS[TIERS.length - 1];
  el.resSum.innerHTML = `段位 <b>${tier[1]}</b> · ${tier[2]}`;
  const isNew = net > hi;
  if (isNew) {
    hi = net;
    try { localStorage.setItem('pachinko-hi', String(hi)); } catch (e) { /* 隐私模式等 */ }
  }
  el.resHi.textContent = hi;
  el.startHi.textContent = hi;
  el.resNew.classList.toggle('hidden', !isNew);
  el.result.classList.remove('hidden');
}

function goHome() {
  state = 'start'; paused = false; pulling = false; pull = 0; pullKey = false;
  balls = []; bet = 0;
  attractT = 0.4;
  el.play.classList.add('hidden');
  el.result.classList.add('hidden');
  el.veil.classList.add('hidden');
  el.start.classList.remove('hidden');
  el.startHi.textContent = hi;
}

function setPaused(v) {
  if (state !== 'play') return;
  paused = v;
  pulling = false; pull = 0; pullKey = false; ptrId = null;
  el.veil.classList.toggle('hidden', !v);
}

/* ---- 拉杆蓄力 / 发射输入 ---- */
function beginPull() {
  if (state !== 'play' || paused || balls.length > 0) return;
  pulling = true; pull = 0;
}
function release() {
  if (!pulling) return;
  pulling = false; pullKey = false;
  if (pull >= PULL_MIN && state === 'play' && !paused && cooldown <= 0) {
    launch(pull);
    cooldown = FIRE_CD;
  }
  pull = 0;
}

addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    if (e.repeat) return;
    if (state === 'play' && !paused) { beginPull(); pullKey = true; }  // 按住渐拉满
    else if (state === 'start' || state === 'result') startGame();
    return;
  }
  if (e.code === 'ArrowUp' || e.code === 'KeyW') {
    e.preventDefault();
    addBet();                     // 允许长按连加
    return;
  }
  if (e.code === 'KeyM') { toggleMute(); return; }
  if (e.code === 'Enter') {
    if (state === 'start' || state === 'result') startGame();
    return;
  }
  if (e.code === 'Escape') {
    if (state === 'play') { if (paused) finish(); else setPaused(true); }  // 再按一次 = 收手结算
  }
});
addEventListener('keyup', (e) => {
  if (e.code === 'Space') release();
});

/* 触屏 / 鼠标：抓住右下角旋钮上下拖动 = 拉杆，松手发射 */
let ptrId = null, ptrStartY = 0, ptrPull0 = 0;
function toVirtual(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left - ox) / scale, y: (e.clientY - r.top - oy) / scale };
}
function knobHit(v) {
  const ky = HEAD_Y0 + leverVis * HEAD_TRAVEL;
  return Math.hypot(v.x - KNOB_X, v.y - ky) <= GRAB_R;
}
stage.addEventListener('pointerdown', (e) => {
  if (state !== 'play' || paused) return;
  if (e.target.closest('button')) return;
  if (!knobHit(toVirtual(e))) return;
  ptrId = e.pointerId; ptrStartY = e.clientY; ptrPull0 = 0;
  beginPull();
  pullKey = false;
  canvas.style.cursor = 'grabbing';
  try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 旧浏览器 */ }
  e.preventDefault();
});
stage.addEventListener('pointermove', (e) => {
  if (e.pointerId === ptrId && pulling) {
    const p = clamp(ptrPull0 + (e.clientY - ptrStartY) / scale / HEAD_TRAVEL, 0, 1);
    if (Math.floor(p * 10) !== Math.floor(pull * 10)) Sfx.lever(p);
    pull = p;
    return;
  }
  if (ptrId === null && state === 'play' && !paused) {
    canvas.style.cursor = knobHit(toVirtual(e)) ? 'grab' : '';
  }
});
stage.addEventListener('pointerup', (e) => {
  if (e.pointerId !== ptrId) return;
  ptrId = null;
  canvas.style.cursor = '';
  release();
});
stage.addEventListener('pointercancel', (e) => {
  if (e.pointerId !== ptrId) return;
  ptrId = null; pulling = false; pull = 0; pullKey = false;
  canvas.style.cursor = '';
});

/* ---- 按钮 ---- */
$('btn-start').addEventListener('click', startGame);
$('btn-retry').addEventListener('click', startGame);
$('btn-home').addEventListener('click', goHome);
$('btn-resume').addEventListener('click', () => setPaused(false));
$('btn-end').addEventListener('click', finish);
for (const b of document.querySelectorAll('.btn-bet')) {
  b.addEventListener('pointerdown', (e) => e.stopPropagation());
  b.addEventListener('click', () => addBet(+b.dataset.amt));
}
function toggleMute() {
  Sfx.ensure();
  const m = Sfx.toggle();
  el.btnMute.classList.toggle('muted', m);
  el.btnMute.setAttribute('aria-pressed', String(m));
  el.btnMute.title = m ? '音效已静音 · 点击开启' : '音效播放中 · 点击静音';
}
el.btnMute.addEventListener('click', toggleMute);
el.btnMute.classList.toggle('muted', Sfx.muted);
el.btnMute.setAttribute('aria-pressed', String(Sfx.muted));
el.btnMute.title = Sfx.muted ? '音效已静音 · 点击开启' : '音效播放中 · 点击静音';

/* 切后台自动暂停；失焦清空按键，避免方向键卡在按住态 */
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'play' && !paused) setPaused(true);
});
addEventListener('blur', () => { pulling = false; pull = 0; pullKey = false; ptrId = null; });

/* ---- 主循环：固定步长物理 + 每帧渲染 ---- */
let lastTs = performance.now(), acc = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  const dt = Math.min((ts - lastTs) / 1000, 0.05);
  lastTs = ts;
  if (paused) { draw(); return; }

  if (state === 'play') {
    clock += dt;
    cooldown -= dt;
    if (pulling && pullKey) {
      const p = Math.min(1, pull + PULL_RATE * dt);   // Space 按住渐拉满
      if (Math.floor(p * 10) !== Math.floor(pull * 10)) Sfx.lever(p);
      pull = p;
    }
    /* 可赊账：筹码 ≤0 不自动结束，只有暂停罩「收手结算」才收尾 */
  } else {
    /* attract：封面 / 结算背后自动演示 */
    attractT -= dt;
    if (attractT <= 0 && balls.length < 6) {
      attractT = 1.15;
      attractLaunch();
    }
  }

  acc += dt;
  let n = 0;
  while (acc >= DT && n < 16) { stepPhysics(DT); acc -= DT; n++; }
  if (n >= 16) acc = 0;

  /* 拉杆旋钮弹簧：跟随 pull，松手回弹带过冲 */
  const leverTarget = pulling ? pull : 0;
  leverV += (leverTarget - leverVis) * 260 * dt;
  leverV *= Math.exp(-12 * dt);
  leverVis = clamp(leverVis + leverV * dt, -0.08, 1.05);

  /* 拖尾 / 粒子 / 飘字 / 闪光衰减 */
  for (const b of balls) {
    b.trail.push({ x: b.x, y: b.y });
    if (b.trail.length > 9) b.trail.shift();
  }
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 300 * dt;
  }
  for (let i = floats.length - 1; i >= 0; i--) {
    const f = floats[i];
    f.life -= dt; f.y -= 30 * dt;
    if (f.life <= 0) floats.splice(i, 1);
  }
  for (const p of pegs) if (p.flash > 0) p.flash -= dt;
  if (shake > 0) shake = Math.max(0, shake - dt * 1.6);

  syncHud();
  draw();
}

rollBoard();
measure();
el.startHi.textContent = hi;
requestAnimationFrame(frame);