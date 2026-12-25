/* 番外 · 悄悄弹珠机：博弈 Plinko（Canvas 2D 自写物理，零依赖零资产）
   点开始随机倍率（2/4/6/8/10），12 槽按倍率撒中奖槽（5/3/2/1/1 个）；
   每球结算后重抽倍率、重撒中奖槽（派彩按发球时倍率）；
   珠子即筹码：初始 50 颗，加注扣珠叠注（+1/+10/+100/+1000，可赊账扣成负数），
   发球前可预堆、落槽前可追注（单球在飞）；中奖返 注×倍率，落空输注；
   筹码 ≤0 不自动结束，暂停罩「收手结算」手动收尾，分数 = 净赚（可为负）。
   右轨蓄力发射 + 可调挡板瞄准中奖槽，固定 1/240s 物理步长防高速穿透。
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
  flapDeg: $('flap-deg'), btnMute: $('btn-mute'),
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
const WIN_COUNT = { 2: 5, 4: 3, 6: 2, 8: 1, 10: 1 };  // 倍率 → 中奖槽数
const LANE_X = 330;             // 发射轨内墙
const LANE_TOP = 120;           // 内墙顶端（其上珠子可折入场区）
const SLOT_N = 12;
const SLOT_W = LANE_X / SLOT_N;                       // 27.5
const DIVS = Array.from({ length: SLOT_N + 1 }, (_, k) => k * SLOT_W);
const SLOT_TOP = 498;
const FLAP_PX = 360, FLAP_PY = 100, FLAP_LEN = 105;
const FLAP_MIN = 25, FLAP_MAX = 60, FLAP_DEF = 45;   // 挡板角度（度）
const V_MIN = 950, V_MAX = 1380;                     // 发射初速范围
const CHARGE_T = 0.85;          // 蓄力单程时间（到顶折返，考时机）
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
let charging = false, chargeT = 0, power = 0, cooldown = 0;
let flapDeg = FLAP_DEF;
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

/* ---- 台面几何 ---- */
const pegs = [];
for (let row = 0; row < 10; row++) {
  const y = 150 + row * 32;
  const off = (row % 2) ? 18 : 0;
  for (let x = 20 + off; x <= 312; x += 36) pegs.push({ x, y, r: 4, flash: 0 });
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
  const v = V_MIN + (V_MAX - V_MIN) * pow;
  balls.push({ x: 345, y: 543, vx: 0, vy: -v, entered: false, slowT: 0, life: 0, trail: [] });
  shots++;
  Sfx.launch();
}

function attractLaunch() {
  if (balls.length >= 6) return;
  const v = V_MIN + (V_MAX - V_MIN) * (0.25 + Math.random() * 0.7);
  balls.push({ x: 345, y: 543, vx: 0, vy: -v, entered: false, slowT: 0, life: 0, trail: [] });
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

/* 掉回发射轨：进场过 = 输注（结算重抽）；没进场 = 退注不扣（不换面） */
function drain(b, i) {
  balls.splice(i, 1);
  if (state !== 'play') return;
  const stake = bet; bet = 0;
  if (b.entered) {
    floatText(b.x > LANE_X ? 345 : b.x, 520, '-' + stake, RED, 13);
    Sfx.miss();
    rollBoard();
    banner(`新倍率 ×${mult} · ${winSlots.size} 个中奖槽`, 2.5);
  } else {
    bankroll += stake; shots--;
    Sfx.refund();
    floatText(345, 520, '退注', '#78828a', 11);
  }
}

/* ---- 物理步进 ---- */
function stepPhysics(dt) {
  const fa = flapDeg * Math.PI / 180;
  const fx2 = FLAP_PX - Math.cos(fa) * FLAP_LEN, fy2 = FLAP_PY - Math.sin(fa) * FLAP_LEN;

  for (let i = balls.length - 1; i >= 0; i--) {
    const b = balls[i];
    b.life += dt;
    b.vy += GRAV * dt;
    b.x += b.vx * dt; b.y += b.vy * dt;

    /* 外墙 / 发射轨内墙 / 底 */
    let imp = 0;
    imp = Math.max(imp, segHit(b, 0, 0, 0, VH, 0, 0.5));
    imp = Math.max(imp, segHit(b, 0, 0, VW, 0, 0, 0.5));
    imp = Math.max(imp, segHit(b, VW, 0, VW, VH, 0, 0.5));
    imp = Math.max(imp, segHit(b, LANE_X, LANE_TOP, LANE_X, VH, 0, 0.5));
    imp = Math.max(imp, segHit(b, 0, VH, LANE_X, VH, 0, 0.4));
    imp = Math.max(imp, segHit(b, LANE_X, VH, VW, VH, 0, 0.4));
    /* 顶部挡板（可调角度） */
    imp = Math.max(imp, segHit(b, FLAP_PX, FLAP_PY, fx2, fy2, 3, 0.9));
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
        b.vx -= 1.55 * vn * nx; b.vy -= 1.55 * vn * ny;
        const j = (Math.random() - 0.5) * 24;
        b.vx += -ny * j; b.vy += nx * j;
        p.flash = 0.25;
        if (state === 'play') Sfx.peg(-vn);
      }
    }
    if (imp > 60 && state === 'play') Sfx.wall(imp);

    /* 入场标记（越过内墙顶端进入场区才算用掉这颗注） */
    if (!b.entered && b.x < LANE_X - 2 && b.y < LANE_TOP) b.entered = true;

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
  ctx.fillRect(LANE_X, LANE_TOP, VW - LANE_X, VH - LANE_TOP);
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
  ctx.moveTo(0, 0); ctx.lineTo(0, VH);
  ctx.moveTo(0, 0); ctx.lineTo(VW, 0);
  ctx.moveTo(VW, 0); ctx.lineTo(VW, VH);
  ctx.moveTo(LANE_X, LANE_TOP); ctx.lineTo(LANE_X, VH);
  ctx.stroke();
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

  /* 顶部可调挡板 */
  {
    const fa = flapDeg * Math.PI / 180;
    const fx = FLAP_PX - Math.cos(fa) * FLAP_LEN, fy = FLAP_PY - Math.sin(fa) * FLAP_LEN;
    ctx.strokeStyle = GOLD; ctx.lineWidth = 6; ctx.lineCap = 'round';
    ctx.shadowColor = GOLD; ctx.shadowBlur = 8;
    ctx.beginPath(); ctx.moveTo(FLAP_PX, FLAP_PY); ctx.lineTo(fx, fy); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = GOLD;
    ctx.beginPath(); ctx.arc(FLAP_PX - 2, FLAP_PY, 3.5, 0, Math.PI * 2); ctx.fill();
  }

  /* 发射柱塞（蓄力时压缩） */
  {
    const top = 546 + (charging ? power * 7 : 0);
    ctx.fillStyle = charging ? GREEN : '#39434a';
    rr(337, top, 16, 558 - top, 3); ctx.fill();
  }

  /* 珠子：拖尾 + 本体 */
  for (const b of balls) {
    for (let k = 0; k < b.trail.length; k++) {
      const t = b.trail[k], a = (k + 1) / b.trail.length;
      ctx.fillStyle = `rgba(46,230,166,${a * 0.16})`;
      ctx.beginPath(); ctx.arc(t.x, t.y, BALL_R * a * 0.8, 0, Math.PI * 2); ctx.fill();
    }
    const g = ctx.createRadialGradient(b.x - 2.5, b.y - 2.5, 1, b.x, b.y, BALL_R);
    g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#9fb8ad');
    ctx.fillStyle = g;
    ctx.shadowColor = GREEN; ctx.shadowBlur = 10;
    ctx.beginPath(); ctx.arc(b.x, b.y, BALL_R, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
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
  el.chargeFill.style.width = (charging ? power * 100 : 0) + '%';
  setText(el.chargePct, 'pct', Math.round(charging ? power * 100 : 0) + '%');
  setText(el.flapDeg, 'flap', '挡板 ' + Math.round(flapDeg) + '°');
  const hint = balls.length > 0
    ? '球在飞 · 落槽前可追注 · Esc 收手结算'
    : '按住 Space / 触屏蓄力 · 加注可赊账 · 松开发射';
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
  charging = false; chargeT = 0; power = 0;
  flapDeg = FLAP_DEF;
  banner(`本局 ×${mult} · ${winSlots.size} 个中奖槽`, 3);
  state = 'play'; paused = false;
  el.start.classList.add('hidden');
  el.result.classList.add('hidden');
  el.play.classList.remove('hidden');
  el.veil.classList.add('hidden');
  Sfx.ensure();
}

function finish() {
  state = 'result'; paused = false; charging = false;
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
  state = 'start'; paused = false; charging = false;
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
  charging = false; chargeT = 0;
  el.veil.classList.toggle('hidden', !v);
}

/* ---- 蓄力 / 发射输入 ---- */
function beginCharge() {
  if (state !== 'play' || paused || balls.length > 0) return;
  charging = true; chargeT = 0; power = 0;
}
function release() {
  if (!charging) return;
  charging = false;
  if (state === 'play' && !paused && cooldown <= 0) launch(Math.max(0.06, power));
  cooldown = FIRE_CD;
  chargeT = 0; power = 0;
}

const keys = new Set();
addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    if (e.repeat) return;
    if (state === 'play' && !paused) beginCharge();
    else if (state === 'start' || state === 'result') startGame();
    return;
  }
  if (e.code === 'ArrowUp' || e.code === 'KeyW') {
    e.preventDefault();
    addBet();                     // 允许长按连加
    return;
  }
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'KeyA' || e.code === 'KeyD') {
    e.preventDefault();
    keys.add(e.code);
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
  if (e.code === 'Space') { release(); return; }
  keys.delete(e.code);
});

/* 触屏 / 鼠标：按住蓄力，横向拖动调挡板，松开发射 */
let ptrId = null, ptrStartX = 0, ptrStartDeg = FLAP_DEF;
stage.addEventListener('pointerdown', (e) => {
  if (state !== 'play' || paused) return;
  if (e.target.closest('button')) return;
  ptrId = e.pointerId; ptrStartX = e.clientX; ptrStartDeg = flapDeg;
  beginCharge();
  try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 旧浏览器 */ }
  e.preventDefault();
});
stage.addEventListener('pointermove', (e) => {
  if (e.pointerId !== ptrId || !charging) return;
  const w = stage.clientWidth || 1;
  flapDeg = clamp(ptrStartDeg + (e.clientX - ptrStartX) / w * 90, FLAP_MIN, FLAP_MAX);
});
stage.addEventListener('pointerup', (e) => {
  if (e.pointerId !== ptrId) return;
  ptrId = null;
  release();
});
stage.addEventListener('pointercancel', (e) => {
  if (e.pointerId !== ptrId) return;
  ptrId = null; charging = false; chargeT = 0; power = 0;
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
addEventListener('blur', () => { keys.clear(); charging = false; chargeT = 0; power = 0; });

/* ---- 主循环：固定步长物理 + 每帧渲染 ---- */
let lastTs = performance.now(), acc = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  const dt = Math.min((ts - lastTs) / 1000, 0.05);
  lastTs = ts;
  if (paused) { draw(); return; }

  /* 挡板键盘微调 */
  if (keys.has('ArrowLeft') || keys.has('KeyA')) flapDeg = clamp(flapDeg - 45 * dt, FLAP_MIN, FLAP_MAX);
  if (keys.has('ArrowRight') || keys.has('KeyD')) flapDeg = clamp(flapDeg + 45 * dt, FLAP_MIN, FLAP_MAX);

  if (state === 'play') {
    clock += dt;
    cooldown -= dt;
    if (charging) {
      chargeT += dt;
      const p = (chargeT / CHARGE_T) % 2;
      power = p < 1 ? p : 2 - p;   // 三角波：到顶折返，考时机
    }
    /* 可赊账：筹码 ≤0 不自动结束，只有暂停罩「收手结算」才收尾 */
  } else {
    /* attract：封面 / 结算背后自动演示 */
    attractT -= dt;
    if (attractT <= 0 && balls.length < 6) {
      attractT = 1.15;
      flapDeg = FLAP_MIN + Math.random() * (FLAP_MAX - FLAP_MIN);
      attractLaunch();
    }
  }

  acc += dt;
  let n = 0;
  while (acc >= DT && n < 16) { stepPhysics(DT); acc -= DT; n++; }
  if (n >= 16) acc = 0;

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