/* 悄悄缩一下 2分钟 · 演示引擎：单一时钟驱动时间轴 / 谱面 / 主题 */
'use strict';

const $ = (id) => document.getElementById(id);
const stage = $('stage');

const DURATION = 120;
const LEVELS = [
  { t: 0,  lv: 1, name: '摸鱼青铜', color: '#2ee6a6' },
  { t: 24, lv: 2, name: '工位白银', color: '#3db9ff' },
  { t: 48, lv: 3, name: '隐形黄金', color: '#a78bfa' },
  { t: 72, lv: 4, name: '核心钻石', color: '#ff5c7a' },
  { t: 96, lv: 5, name: '盆底王者', color: '#ffbe2e' },
];
const TIERS = [
  { t: 24,  p: 45, name: '摸鱼青铜' },
  { t: 48,  p: 72, name: '工位白银' },
  { t: 72,  p: 86, name: '隐形黄金' },
  { t: 96,  p: 95, name: '核心钻石' },
  { t: 112, p: 99, name: '盆底王者' },
];
const PCT_PTS = [[0, 12], [24, 45], [48, 72], [72, 86], [96, 95], [112, 99], [120, 99]];
const TITLES = [
  { t: 0,   title: '放松',     sub: '热身阶段 · 呼吸均匀，先找到向上提拉的感觉' },
  { t: 24,  title: '快收',     sub: '进入白银段位 · 跟着劲舞鼓点连续快收！' },
  { t: 40,  title: '稳住',     sub: '进入白银段位 · 跟着劲舞鼓点连续快收！' },
  { t: 48,  title: '收50%',    sub: '新花样：先收一半再拉满 · 50% 的人倒在这一段' },
  { t: 72,  title: '核心提拉', sub: '表面波澜不惊 · 桌下稳住别抖，马上冲击王者' },
  { t: 96,  title: '王者保持', sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
  { t: 103.5, title: '快收!',   sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
  { t: 107, title: '终极6拍!', sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
  { t: 111, title: '最后封神!', sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
];

/* ---- 谱面：tap = 下落单击，hold = 长按条 ---- */
const chart = [];
for (const t of [2, 8, 14, 20]) chart.push({ hit: t, dur: 3, label: '收紧' });
for (let t = 25; t < 48; t += 0.5) chart.push({ hit: t, dur: 0, label: '快收' });
for (let b = 49; b < 72; b += 4) {
  chart.push({ hit: b, dur: 1.2, label: '收50%' });
  chart.push({ hit: b + 1.7, dur: 1.2, label: '顶峰停' });
}
for (const t of [73, 81, 89]) chart.push({ hit: t, dur: 6, label: '核心提拉' });
chart.push({ hit: 97, dur: 6, label: '王者保持' });
for (let i = 0; i < 6; i++) chart.push({ hit: 104 + i * 0.5, dur: 0, label: '快收!' });
chart.push({ hit: 107.5, dur: 3, label: '终极6拍!' });
chart.push({ hit: 112, dur: 4, label: '最后封神!' });
chart.sort((a, b) => a.hit - b.hit);

/* ---- DOM ---- */
const el = {
  topfill: $('topfill'), ep: $('hud-ep'), pct: $('hud-pct'), left: $('hud-left'),
  banner: $('banner'), hip: $('hip'), title: $('phase-title'), sub: $('phase-sub'),
  held: $('held'), ladderPct: $('ladder-pct'), fill: $('fill'), track: $('track'),
  panel: $('panel'), line: $('line'), holdring: $('holdring'), notes: $('notes'),
  action: $('action'), actionLabel: $('action-label'),
  demo: $('screen-demo'), start: $('screen-start'), result: $('screen-result'), hits: $('hits'),
};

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
  return 99;
}
function levelAt(t) {
  let lv = LEVELS[0];
  for (const l of LEVELS) if (t >= l.t) lv = l;
  return lv;
}

/* ---- 运行状态 ---- */
let clock = 0, lastTs = 0, raf = 0, running = false;
let curLevel = null, bannerUntil = -1;
const live = new Map(); // note -> {root, burstDone}

function spawn(note) {
  const root = document.createElement('div');
  root.className = 'note';
  if (note.dur > 0) {
    const tail = document.createElement('div');
    tail.className = 'tail';
    root.appendChild(tail);
  }
  const cap = document.createElement('div');
  cap.className = 'cap';
  cap.textContent = note.label;
  root.appendChild(cap);
  el.notes.appendChild(root);
  live.set(note, { root, burstDone: false });
}

function burst() {
  const b = document.createElement('div');
  b.className = 'burst';
  b.style.top = lineY + 'px';
  el.notes.appendChild(b);
  setTimeout(() => b.remove(), 550);
}

function frame(ts) {
  if (!running) return;
  const dt = Math.min((ts - lastTs) / 1000, 0.05);
  lastTs = ts;
  clock += dt;
  const t = Math.min(clock, DURATION);

  /* 主题 / 头部 */
  const lv = levelAt(t);
  if (lv !== curLevel) {
    curLevel = lv;
    stage.style.setProperty('--c', lv.color);
    el.ep.textContent = `工位1分钟 · EP.01 · LV.${lv.lv} ${lv.name}`;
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
  let holdActive = false, tapFlash = false;
  for (const note of chart) {
    const end = note.hit + note.dur;
    if (t < note.hit - lead || t > end + 0.4) {
      const st = live.get(note);
      if (st && t > end + 0.4) { st.root.remove(); live.delete(note); }
      continue;
    }
    if (!live.has(note)) spawn(note);
    const st = live.get(note);
    const capTop = lineY - capH - Math.max(0, note.hit - t) * speed;
    if (note.dur > 0) {
      const tailTop = lineY - capH - (end - t) * speed;
      st.root.style.top = tailTop + 'px';
      st.root.style.height = Math.max(capH, capTop + capH - tailTop) + 'px';
      if (t >= note.hit && t <= end) holdActive = true;
      if (t > end) st.root.classList.add('gone');
    } else {
      st.root.style.top = capTop + 'px';
      st.root.style.height = capH + 'px';
      if (Math.abs(t - note.hit) < 0.12) tapFlash = true;
      if (t >= note.hit) {
        if (!st.burstDone) { st.burstDone = true; burst(); }
        st.root.classList.add('gone');
      }
    }
  }

  /* 判定反馈：发力中 → 「收紧提拉」点亮；间歇 → 「放松」灰 */
  const active = holdActive || tapFlash;
  el.action.classList.toggle('on', active);
  el.actionLabel.textContent = active ? '收紧提拉' : '放松';
  el.holdring.classList.toggle('on', holdActive);
  el.hip.classList.toggle('lift', active);

  /* 阶段标题 */
  let cur = TITLES[0];
  for (const x of TITLES) if (t >= x.t) cur = x;
  el.title.textContent = cur.title;
  el.title.classList.toggle('rest', cur.title === '放松');
  el.sub.textContent = cur.sub;

  if (clock >= DURATION) { finish(); return; }
  raf = requestAnimationFrame(frame);
}

function finish() {
  running = false;
  el.demo.classList.add('fade');
  setTimeout(() => {
    el.demo.classList.add('hidden');
    el.demo.classList.remove('fade');
    stage.style.setProperty('--c', '#2ee6a6');
    el.hits.textContent = chart.length;
    el.result.classList.remove('hidden');
    el.result.classList.add('play');
  }, 900);
}

function start() {
  cancelAnimationFrame(raf);
  for (const st of live.values()) st.root.remove();
  live.clear();
  el.notes.innerHTML = '';
  clock = 0; curLevel = null; bannerUntil = -1;
  el.banner.classList.remove('show');
  el.result.classList.add('hidden');
  el.result.classList.remove('play');
  el.start.classList.add('hidden');
  el.demo.classList.remove('hidden', 'fade');
  measure();
  running = true;
  lastTs = performance.now();
  raf = requestAnimationFrame(frame);
}

$('btn-start').addEventListener('click', start);
$('btn-retry').addEventListener('click', start);
measure();
