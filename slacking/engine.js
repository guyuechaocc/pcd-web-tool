/* 工位1分钟 · 共享演示引擎：单一时钟驱动时间轴 / 谱面 / 主题
   每集页面先定义 window.EPISODE（数据表），再引入本文件。
   可选 EP.lanes（左右双车道）/ EP.focusPoints（多部位高亮），不配置时走单焦点旧逻辑。 */
'use strict';

const EP = window.EPISODE;
const $ = (id) => document.getElementById(id);
const stage = $('stage');
stage.style.setProperty('--beat', (60 / EP.bpm) + 's');
$('bpm-text').textContent = EP.bpm + ' BPM';

const DURATION = EP.duration;
const LEVELS = EP.levels;
const TIERS = EP.tiers;
const PCT_PTS = EP.pct;
const TITLES = EP.titles;
const chart = EP.chart.slice().sort((a, b) => a.hit - b.hit);
const LANES = EP.lanes || null;
const FP = EP.focusPoints || null;
if (LANES) stage.setAttribute('data-lanes', '');

/* ---- DOM ---- */
const el = {
  topfill: $('topfill'), ep: $('hud-ep'), pct: $('hud-pct'), left: $('hud-left'),
  banner: $('banner'), focus: $('focus'), arrow: $('focus-arrow'),
  title: $('phase-title'), sub: $('phase-sub'),
  held: $('held'), ladderPct: $('ladder-pct'), fill: $('fill'), track: $('track'),
  panel: $('panel'), line: $('line'), holdring: $('holdring'), notes: $('notes'),
  action: $('action'), actionLabel: $('action-label'),
  demo: $('screen-demo'), start: $('screen-start'), result: $('screen-result'), hits: $('hits'),
};

/* 双车道：左右 note 容器 + L/R 徽章 + 每车道 holdring */
let laneEls = null, chipsEl = null, rings = null;
if (LANES) {
  laneEls = {}; rings = {};
  for (const s of ['L', 'R']) {
    const d = document.createElement('div');
    d.className = 'lane';
    d.style.left = s === 'L' ? '0' : '50%';
    el.notes.appendChild(d);
    laneEls[s] = d;
    const r = document.createElement('div');
    r.className = 'holdring';
    r.style.left = s === 'L' ? '25%' : '75%';
    el.panel.appendChild(r);
    rings[s] = r;
  }
  chipsEl = document.createElement('div');
  chipsEl.className = 'lane-chips';
  for (const s of ['L', 'R']) {
    const c = document.createElement('span');
    c.className = 'lane-chip';
    c.style.setProperty('--c', LANES[s].color);
    c.textContent = LANES[s].label;
    chipsEl.appendChild(c);
  }
  el.panel.appendChild(chipsEl);
}
const focusEls = FP ? {
  L: { g: $('focus-L'), a: $('focus-arrow-L') },
  R: { g: $('focus-R'), a: $('focus-arrow-R') },
} : null;

const ticks = TIERS.map((tier) => {
  const d = document.createElement('div');
  d.className = 'tick';
  d.style.bottom = (tier.t / DURATION * 100) + '%';
  d.textContent = `${Math.floor(tier.t / 60)}:${String(tier.t % 60).padStart(2, '0')} · ${tier.p}% ${tier.name}`;
  el.track.appendChild(d);
  return { ...tier, el: d };
});

/* ---- 几何 ---- */
let panelH = 0, lineY = 0, speed = 0, capH = 0;
function measure() {
  panelH = el.panel.clientHeight;
  lineY = panelH * 0.78;
  speed = panelH * 0.54;
  capH = panelH * 0.09;
  el.line.style.top = lineY + 'px';
  el.holdring.style.top = lineY + 'px';
  if (rings) for (const r of Object.values(rings)) r.style.top = lineY + 'px';
  if (chipsEl) chipsEl.style.top = '0';
}
addEventListener('resize', measure);

function fmt(s) {
  s = Math.max(0, Math.floor(s));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function pctAt(t) {
  for (let i = 1; i < PCT_PTS.length; i++) {
    if (t <= PCT_PTS[i][0]) {
      const [t0, p0] = PCT_PTS[i - 1], [t1, p1] = PCT_PTS[i];
      return Math.round(p0 + (p1 - p0) * (t - t0) / (t1 - t0));
    }
  }
  return PCT_PTS[PCT_PTS.length - 1][1];
}
function levelAt(t) {
  let lv = LEVELS[0];
  for (const l of LEVELS) if (t >= l.t) lv = l;
  return lv;
}
const sidesOf = (note) => note.side ? (note.side === 'B' ? ['L', 'R'] : [note.side]) : [null];

/* ---- 运行状态 ---- */
let clock = 0, lastTs = 0, raf = 0, running = false;
let curLevel = null, bannerUntil = -1, lastTitle = null;
const live = new Map(); // note -> { roots: {side: root}, burstDone: {side: bool} }

function spawn(note, side) {
  const root = document.createElement('div');
  root.className = 'note';
  if (side) root.style.setProperty('--c', LANES[side].color);
  if (note.dur > 0) {
    const tail = document.createElement('div');
    tail.className = 'tail';
    root.appendChild(tail);
  }
  const cap = document.createElement('div');
  cap.className = 'cap';
  cap.textContent = note.label;
  root.appendChild(cap);
  (side ? laneEls[side] : el.notes).appendChild(root);
  return root;
}

function burst(side) {
  const b = document.createElement('div');
  b.className = 'burst';
  b.style.top = lineY + 'px';
  b.style.left = side === 'L' ? '25%' : side === 'R' ? '75%' : '50%';
  if (side) b.style.setProperty('--c', LANES[side].color);
  el.notes.appendChild(b);
  setTimeout(() => b.remove(), 550);
}

function frame(ts) {
  if (!running) return;
  const dt = Math.min((ts - lastTs) / 1000, 0.05);
  lastTs = ts;
  clock += dt;
  const t = Math.min(clock, DURATION);
  Music.tick(t);

  /* 主题 / 头部 */
  const lv = levelAt(t);
  if (lv !== curLevel) {
    curLevel = lv;
    stage.style.setProperty('--c', lv.color);
    el.ep.textContent = `工位1分钟 · ${EP.id} · LV.${lv.lv} ${lv.name}`;
    if (lv.lv > 1) {
      el.banner.textContent = `晋级 · LV.${lv.lv} ${lv.name} · 已超越 ${pctAt(lv.t)}%`;
      bannerUntil = t + 4;
    }
  }
  el.banner.classList.toggle('show', t < bannerUntil);

  const pct = pctAt(t);
  el.topfill.style.width = (t / DURATION * 100) + '%';
  el.pct.textContent = pct;
  el.left.textContent = fmt(DURATION - t);
  el.held.textContent = fmt(t);
  el.ladderPct.textContent = pct + '%';
  el.fill.style.height = (t / DURATION * 100) + '%';
  for (const tick of ticks) tick.el.classList.toggle('on', t >= tick.t);

  /* 音符 */
  const lead = (lineY + panelH * 0.25) / speed;
  let holdActive = false, tapFlash = false, activeDir = null, activePose = null;
  const holdSides = new Set(), activeSides = new Set();
  for (const note of chart) {
    const end = note.hit + note.dur;
    const sides = sidesOf(note);
    if (t < note.hit - lead || t > end + 0.4) {
      const st = live.get(note);
      if (st && t > end + 0.4) { for (const r of Object.values(st.roots)) r.remove(); live.delete(note); }
      continue;
    }
    let st = live.get(note);
    if (!st) { st = { roots: {}, burstDone: {} }; live.set(note, st); }
    const capTop = lineY - capH - Math.max(0, note.hit - t) * speed;
    for (const side of sides) {
      if (!st.roots[side]) st.roots[side] = spawn(note, side);
      const root = st.roots[side];
      if (note.dur > 0) {
        const tailTop = lineY - capH - (end - t) * speed;
        root.style.top = tailTop + 'px';
        root.style.height = Math.max(capH, capTop + capH - tailTop) + 'px';
        if (t > end) root.classList.add('gone');
      } else {
        root.style.top = capTop + 'px';
        root.style.height = capH + 'px';
        if (t >= note.hit) {
          if (!st.burstDone[side]) { st.burstDone[side] = true; burst(side); }
          root.classList.add('gone');
        }
      }
    }
    if (note.dur > 0 && t >= note.hit && t <= end) {
      holdActive = true; activeDir = note.dir ?? null; activePose = note.pose ?? activePose;
      for (const s of sides) if (s) { holdSides.add(s); activeSides.add(s); }
    }
    if (note.dur === 0 && Math.abs(t - note.hit) < 0.12) {
      tapFlash = true; activeDir = note.dir ?? null; activePose = note.pose ?? activePose;
      for (const s of sides) if (s) activeSides.add(s);
    }
  }
  if (activePose) stage.setAttribute('data-pose', activePose);
  else stage.removeAttribute('data-pose');

  /* 判定反馈：发力中 → 点亮 + 发力文案；间歇 → 灰 + 休息文案 */
  const active = holdActive || tapFlash;
  el.action.classList.toggle('on', active);
  el.actionLabel.textContent = active ? EP.actionOn : EP.actionOff;
  if (rings) {
    rings.L.classList.toggle('on', holdSides.has('L'));
    rings.R.classList.toggle('on', holdSides.has('R'));
  } else {
    el.holdring.classList.toggle('on', holdActive);
  }
  if (focusEls) {
    for (const s of ['L', 'R']) {
      focusEls[s].g.classList.toggle('lift', activeSides.has(s));
      const [fx, fy] = FP[s];
      focusEls[s].a.setAttribute('transform', `rotate(${activeDir ?? 0} ${fx} ${fy})`);
    }
  } else if (el.focus) {
    el.focus.classList.toggle('lift', active);
    const [fx, fy] = EP.focusCenter;
    el.arrow.setAttribute('transform', `rotate(${activeDir ?? 0} ${fx} ${fy})`);
  }

  /* 阶段标题 */
  let cur = TITLES[0];
  for (const x of TITLES) if (t >= x.t) cur = x;
  if (cur !== lastTitle) {
    lastTitle = cur;
    if (chipsEl && cur.laneLabels) {
      chipsEl.children[0].textContent = cur.laneLabels.L;
      chipsEl.children[1].textContent = cur.laneLabels.R;
    }
  }
  el.title.textContent = cur.title;
  el.title.classList.toggle('rest', !!cur.rest);
  el.sub.textContent = cur.sub;

  if (clock >= DURATION) { finish(); return; }
  raf = requestAnimationFrame(frame);
}

function finish() {
  running = false;
  Music.stop();
  el.demo.classList.add('fade');
  setTimeout(() => {
    el.demo.classList.add('hidden');
    el.demo.classList.remove('fade');
    stage.style.setProperty('--c', '#2ee6a6');
    el.hits.textContent = chart.reduce((n, x) => n + (x.free ? 0 : x.side === 'B' ? (EP.countBoth === 1 ? 1 : 2) : 1), 0);
    el.result.classList.remove('hidden');
    el.result.classList.add('play');
  }, 900);
}

function start() {
  cancelAnimationFrame(raf);
  for (const st of live.values()) for (const r of Object.values(st.roots)) r.remove();
  live.clear();
  for (const d of el.notes.querySelectorAll('.note, .burst')) d.remove();
  clock = 0; curLevel = null; bannerUntil = -1; lastTitle = null;
  el.banner.classList.remove('show');
  el.result.classList.add('hidden');
  el.result.classList.remove('play');
  el.start.classList.add('hidden');
  el.demo.classList.remove('hidden', 'fade');
  measure();
  Music.start(EP.music, EP.bpm);
  running = true;
  lastTs = performance.now();
  raf = requestAnimationFrame(frame);
}

$('btn-start').addEventListener('click', start);
$('btn-retry').addEventListener('click', start);
measure();