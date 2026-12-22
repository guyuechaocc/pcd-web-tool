/* 工位1分钟 · 共享演示引擎：单一时钟驱动时间轴 / 谱面 / 主题
   每集页面先定义 window.EPISODE（数据表），再引入本文件。 */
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
  return PCT_PTS[PCT_PTS.length - 1][1];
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
  let holdActive = false, tapFlash = false, activeDir = null;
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
      if (t >= note.hit && t <= end) { holdActive = true; activeDir = note.dir ?? null; }
      if (t > end) st.root.classList.add('gone');
    } else {
      st.root.style.top = capTop + 'px';
      st.root.style.height = capH + 'px';
      if (Math.abs(t - note.hit) < 0.12) { tapFlash = true; activeDir = note.dir ?? null; }
      if (t >= note.hit) {
        if (!st.burstDone) { st.burstDone = true; burst(); }
        st.root.classList.add('gone');
      }
    }
  }

  /* 判定反馈：发力中 → 点亮 + 发力文案；间歇 → 灰 + 休息文案 */
  const active = holdActive || tapFlash;
  el.action.classList.toggle('on', active);
  el.actionLabel.textContent = active ? EP.actionOn : EP.actionOff;
  el.holdring.classList.toggle('on', holdActive);
  el.focus.classList.toggle('lift', active);
  const [fx, fy] = EP.focusCenter;
  el.arrow.setAttribute('transform', `rotate(${activeDir ?? 0} ${fx} ${fy})`);

  /* 阶段标题 */
  let cur = TITLES[0];
  for (const x of TITLES) if (t >= x.t) cur = x;
  el.title.textContent = cur.title;
  el.title.classList.toggle('rest', !!cur.rest);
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