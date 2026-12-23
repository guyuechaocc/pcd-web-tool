/* 番外 · 悄悄练打字：随机单词段落 + 全键盘热力图
   统计口径：WPM = 正确字符/5/分钟；错误率 = 错按/printable 击键（Backspace 不入分母）；
   每键速度 = 相邻正确击键间隔均值（首键不计，>2s 视为停顿剔除）。 */
'use strict';

const WORDS = ('time year people way day man thing woman life child world school state family student group country problem hand part place case week company system program question work government number night point home water room mother area money story fact month lot right study book eye job word business issue side kind head house service friend father power hour game line end member law car city community name president team minute idea kid body information back parent face others level office door health person art war history party result change morning reason research girl guy moment air teacher force education foot boy age policy process music market sense nation plan college interest death experience effect use class control care field development role effort rate heart drug show leader light voice wife whole police mind pull report count chair drive table court record month oil space picture chance news summer winter spring autumn morning evening coffee breakfast dinner lunch window garden street bridge river mountain ocean forest island valley cloud rain snow wind storm sunshine moon star sky tree flower grass leaf bird fish horse dog cat cow sheep chicken egg milk bread cheese butter sugar salt pepper apple banana orange grape lemon potato tomato carrot onion garlic rice noodle soup salad meat beef pork chicken tofu bean nut seed honey jam cake cookie candy chocolate pizza burger sandwich taco sushi curry pasta sauce soup stew roast grill fry bake boil steam chop slice mix stir pour serve taste smell touch hear listen watch look see feel think know learn teach read write speak talk say tell ask answer call shout whisper smile laugh cry sleep wake dream rest relax breathe stretch walk run jump climb swim dance sing play work build make create destroy fix repair clean wash cook eat drink buy sell pay save spend borrow lend give take get put set hold carry lift drop push pull open close lock unlock start stop begin finish wait hurry slow quick fast early late new old young big small long short high low wide narrow thick thin heavy light hard soft easy difficult simple complex clear dark bright loud quiet hot cold warm cool wet dry happy sad angry calm brave shy proud humble honest kind cruel fair just true false real fake safe risky strong weak rich poor free busy lazy tired fresh stale sweet sour bitter spicy salty crisp smooth rough sharp dull blunt clean dirty neat messy tidy loose tight firm stable steady sudden gradual constant rare common usual strange normal ordinary special unique generic specific basic advanced primary secondary major minor senior junior').split(/\s+/);
const WORD_COUNT = 50;
const PAUSE_MS = 2000;

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const el = {
  topfill: $('topfill'), wpm: $('hud-wpm'), err: $('hud-err'), time: $('hud-time'),
  para: $('para'), prog: $('prog'), src: $('src'), kb: $('kb'), tip: $('tip'),
  start: $('screen-start'), demo: $('screen-demo'), result: $('screen-result'),
  resWpm: $('res-wpm'), resBadge: $('res-badge'), resSlow: $('res-slow'), heat: $('kb-heat'),
};

const ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
];
function buildKeyboard(container, heat) {
  container.innerHTML = '';
  container.classList.toggle('heat', !!heat);
  const mk = (k, label) => {
    const b = document.createElement('button');
    b.className = 'key' + (k === ' ' ? ' space' : '');
    b.dataset.k = k;
    b.textContent = label ?? k;
    const ms = document.createElement('i');
    ms.className = 'ms';
    b.appendChild(ms);
    if (!heat) b.addEventListener('click', () => { const ok = press(k); if (ok !== undefined) flash(k, ok ? 'hit' : 'bad'); });
    return b;
  };
  ROWS.forEach((row, i) => {
    const r = document.createElement('div');
    r.className = 'row r' + (i + 1);
    for (const k of row) r.appendChild(mk(k));
    container.appendChild(r);
  });
  const r4 = document.createElement('div');
  r4.className = 'row r4';
  r4.appendChild(mk(' ', 'space'));
  container.appendChild(r4);
}
buildKeyboard(el.kb, false);
buildKeyboard(el.heat, true);
const keyEl = (k) => el.kb.querySelector(`.key[data-k="${k === ' ' ? ' ' : k}"]`);

/* ---- 运行状态 ---- */
let text = '', spans = [], pos = 0, presses = 0, errors = 0, correct = 0;
let started = false, done = false, t0 = 0, lastCorrectT = 0, raf = 0, finalMs = 0, cursorEl = null;
let errFlags = []; // 每位置错误历史（resize 重建 span 不丢）
let netMode = true, sourceLabel = '来源: 内置词池', loading = false;
const perKey = {}; // k -> {sum, n}

function genText() {
  const ws = [];
  for (let i = 0; i < WORD_COUNT; i++) ws.push(WORDS[Math.floor(Math.random() * WORDS.length)]);
  return ws.join(' ');
}
/* ---- 段落来源：网络提供商链（HTTPS+CORS）→ 内置词池兜底 ---- */
const NET_TIMEOUT = 4000;
const SOURCES = [
  {
    async fetch() {
      const r = await fetch('https://en.wikipedia.org/w/api.php?action=query&generator=random&grnnamespace=0&prop=extracts&exintro=1&explaintext=1&format=json&origin=*', { signal: AbortSignal.timeout(NET_TIMEOUT) });
      const p = Object.values((await r.json()).query?.pages || {})[0];
      return { raw: p?.extract || '', label: `Wikipedia · ${p?.title || ''}` };
    },
  },
  {
    async fetch() {
      const r = await fetch('https://dummyjson.com/posts/' + (1 + Math.floor(Math.random() * 150)), { signal: AbortSignal.timeout(NET_TIMEOUT) });
      const j = await r.json();
      return { raw: `${j.title || ''} ${j.body || ''}`, label: `DummyJSON · ${j.title || 'post'}` };
    },
  },
  {
    async fetch() {
      const r = await fetch('https://dummyjson.com/quotes?limit=3&skip=' + Math.floor(Math.random() * 97), { signal: AbortSignal.timeout(NET_TIMEOUT) });
      const j = await r.json();
      return { raw: (j.quotes || []).map((q) => q.quote).join(' '), label: 'DummyJSON · quotes' };
    },
  },
];
/* 归一化：小写 → 非 a-z 替空格 → 滤 2–12 字母词；不足 50 词视为该源失败 */
function normalize(raw) {
  return raw.toLowerCase().replace(/[^a-z]+/g, ' ').split(' ').filter((w) => w.length >= 2 && w.length <= 12);
}
async function fetchParagraph() {
  for (const s of SOURCES) {
    try {
      const { raw, label } = await s.fetch();
      const ws = normalize(raw);
      if (ws.length >= WORD_COUNT) return { text: ws.slice(0, WORD_COUNT).join(' '), label: ('来源: ' + label).slice(0, 60) };
    } catch (e) { /* 超时/网络/解析失败 → 顺移下一源 */ }
  }
  return null;
}
/* 预取：页面加载/切换网络模式/每段开始后预热下一段，避开首击冷启动 */
let prefetchP = null;
function warmPrefetch() {
  if (!netMode || prefetchP) return;
  prefetchP = fetchParagraph();
  prefetchP.then((p) => { if (!p) prefetchP = null; });
}
warmPrefetch();
function fmt(ms) {
  const s = Math.floor(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function wpmAt(now) {
  const min = (now - t0) / 60000;
  return min > 0 ? Math.round(correct / 5 / min) : 0;
}
function errPct() { return presses ? Math.round(errors / presses * 100) : 0; }

function paint() {
  spans.forEach((s, i) => {
    s.className = 'ch' + (s.dataset.sp ? ' sp' : '') + (i < pos ? (errFlags[i] ? ' bad' : ' ok') : i === pos ? ' cur' : '');
  });
  el.prog.textContent = `${pos} / ${text.length}`;
  el.topfill.style.width = (pos / text.length * 100) + '%';
  el.kb.querySelectorAll('.key.next').forEach((k) => k.classList.remove('next'));
  if (!done && pos < text.length) keyEl(text[pos])?.classList.add('next');
  placeCursor();
}
function placeCursor() {
  if (!cursorEl) return;
  if (done || pos >= spans.length) { cursorEl.style.display = 'none'; return; }
  const s = spans[pos];
  cursorEl.style.display = '';
  cursorEl.style.left = s.offsetLeft + 'px';
  cursorEl.style.top = (s.offsetTop + s.offsetHeight - 2) + 'px';
  cursorEl.style.width = s.offsetWidth + 'px';
}
function flash(k, cls) {
  const b = keyEl(k);
  if (!b) return;
  b.classList.add(cls);
  setTimeout(() => b.classList.remove(cls), 130);
}
const MAX_WORDS_LINE = 10;
function mkSpan(ch) {
  const s = document.createElement('span');
  s.className = 'ch';
  s.textContent = ch === ' ' ? '·' : ch;
  if (ch === ' ') s.dataset.sp = '1';
  spans.push(s);
  return s;
}
/* 贪心排线：每行 ≤10 词且不超栏宽（px 计量，含 · 及其左右间距）；
   词整箱 inline-block（词+尾空格同箱），换行只发生在词边界 */
function buildLines() {
  el.para.innerHTML = '';
  spans = [];
  const probe = document.createElement('span');
  probe.textContent = '0';
  el.para.appendChild(probe);
  const chW = probe.offsetWidth || 10;
  probe.remove();
  const fs = parseFloat(getComputedStyle(el.para).fontSize);
  const spW = chW + fs * 0.8;
  const budget = el.para.clientWidth;
  const words = text.split(' ');
  let line, n, used;
  const newLine = () => {
    line = document.createElement('div');
    line.className = 'tline';
    el.para.appendChild(line);
    n = 0; used = 0;
  };
  newLine();
  words.forEach((w, wi) => {
    const cost = w.length * chW + (wi < words.length - 1 ? spW : 0);
    if (n && (n >= MAX_WORDS_LINE || used + cost > budget)) newLine();
    used += cost; n++;
    const box = document.createElement('span');
    box.className = 'word';
    for (const ch of w) box.appendChild(mkSpan(ch));
    if (wi < words.length - 1) box.appendChild(mkSpan(' '));
    line.appendChild(box);
  });
  cursorEl = document.createElement('i');
  cursorEl.className = 'cursor-bar';
  el.para.appendChild(cursorEl);
}
function hud(now) {
  el.wpm.textContent = started ? wpmAt(now) : 0;
  el.err.textContent = errPct();
  el.time.textContent = started ? fmt(now - t0) : '00:00';
}
function loop() {
  if (done) return;
  hud(performance.now());
  raf = requestAnimationFrame(loop);
}

function press(k) {
  if (done || pos >= text.length) return undefined;
  const now = performance.now();
  if (!started) {
    started = true; t0 = now; lastCorrectT = now;
    el.tip.textContent = '高亮键为下一个目标 · Backspace 改错（错误仍计入）';
    raf = requestAnimationFrame(loop);
  }
  presses++;
  if (k === text[pos]) {
    correct++;
    const dt = now - lastCorrectT;
    if (lastCorrectT && dt <= PAUSE_MS) {
      const p = perKey[k] || (perKey[k] = { sum: 0, n: 0 });
      p.sum += dt; p.n++;
    }
    lastCorrectT = now;
    pos++;
    paint();
    if (pos === text.length) finish(now);
    hud(now);
    return true;
  } else {
    errors++;
    errFlags[pos] = 1;
    paint();
    hud(now);
    return false;
  }
}

function backspace() {
  if (done || pos === 0) return;
  pos--;
  paint();
}

function finish(now) {
  done = true;
  cancelAnimationFrame(raf);
  const elapsed = now - t0;
  finalMs = elapsed;
  const wpm = wpmAt(now);
  el.resWpm.textContent = wpm;
  el.resBadge.textContent = `错误率 ${errPct()}% · 用时 ${fmt(elapsed)} · ${correct} 字符 · ${presses} 击键`;
  /* 热力图：按每键均值着色（快绿慢红），未练到的键置灰 */
  const avgs = Object.entries(perKey).filter(([, p]) => p.n > 0).map(([k, p]) => [k, p.sum / p.n]);
  const vals = avgs.map(([, v]) => v);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  for (const b of el.heat.querySelectorAll('.key')) {
    const hit = avgs.find(([k]) => k === b.dataset.k);
    if (!hit) { b.classList.add('none'); b.querySelector('.ms').textContent = ''; continue; }
    const x = hi > lo ? (hit[1] - lo) / (hi - lo) : 0;
    b.style.setProperty('--heat', `hsl(${Math.round(140 * (1 - x))} 80% 55%)`);
    b.querySelector('.ms').textContent = Math.round(hit[1]);
  }
  const slow = avgs.slice().sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([k, v]) => `${k === ' ' ? 'space' : k} ${Math.round(v)}ms`).join(' · ');
  el.resSlow.innerHTML = `最慢键：<b>${slow || '-'}</b>`;
  el.demo.classList.add('hidden');
  el.result.classList.remove('hidden');
  placeCursor();
}

async function start() {
  if (loading) return;
  loading = true;
  const btns = [$('btn-start'), $('btn-retry')];
  const olds = btns.map((b) => b.textContent);
  if (netMode) btns.forEach((b) => { b.disabled = true; b.textContent = '加载段落中…'; });
  let para = null;
  if (netMode) {
    const p = prefetchP; prefetchP = null;
    para = await (p || fetchParagraph());
  }
  if (para) { text = para.text; sourceLabel = para.label; }
  else { text = genText(); sourceLabel = netMode ? '来源: 内置词池（网络不可用）' : '来源: 内置词池'; }
  btns.forEach((b, i) => { b.disabled = false; b.textContent = olds[i]; });
  loading = false;
  warmPrefetch();
  cancelAnimationFrame(raf);
  errFlags = new Array(text.length).fill(0);
  pos = 0; presses = 0; errors = 0; correct = 0;
  started = false; done = false; lastCorrectT = 0;
  for (const k of Object.keys(perKey)) delete perKey[k];
  for (const b of el.heat.querySelectorAll('.key')) {
    b.classList.remove('none');
    b.style.removeProperty('--heat');
    b.querySelector('.ms').textContent = '';
  }
  el.tip.textContent = '按任意键开始计时 · 高亮键为下一个目标';
  el.result.classList.add('hidden');
  el.start.classList.add('hidden');
  el.demo.classList.remove('hidden');
  buildLines();
  hud(performance.now());
  paint();
  el.src.textContent = sourceLabel;
}

addEventListener('keydown', (e) => {
  if (el.demo.classList.contains('hidden') || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Backspace') { e.preventDefault(); backspace(); return; }
  if (e.key.length === 1) {
    e.preventDefault();
    const ok = press(e.key);
    const b = keyEl(e.key);
    if (b && ok !== undefined) { b.classList.add('held'); b.classList.toggle('bad', !ok); }
  }
});
addEventListener('keyup', (e) => {
  const b = keyEl(e.key);
  if (b) b.classList.remove('held', 'bad');
});
addEventListener('blur', () => {
  el.kb.querySelectorAll('.key.held').forEach((b) => b.classList.remove('held', 'bad'));
});
let resizeT = 0;
addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    if (text && !done && !el.demo.classList.contains('hidden')) { buildLines(); paint(); }
    else placeCursor();
  }, 150);
});
$('btn-start').addEventListener('click', start);
$('btn-retry').addEventListener('click', start);
document.querySelectorAll('.mode-btn').forEach((c) => c.addEventListener('click', () => {
  netMode = c.dataset.mode === 'net';
  document.querySelectorAll('.mode-btn').forEach((x) => x.classList.toggle('on', x.dataset.mode === c.dataset.mode));
  if (netMode) warmPrefetch(); else prefetchP = null;
}));

/* 验证钩子：CDP 断言统计数学用 */
window.__typing = {
  get text() { return text; },
  get stats() {
    return { pos, presses, errors, correct, started, done, elapsed: done ? finalMs : (started ? performance.now() - t0 : 0) };
  },
  perKey,
};