// Hex viewer main logic: open any local file (button / drag-drop), render a
// classic offset | 16 hex bytes | ASCII dump with virtual scrolling. Bytes are
// read lazily via File.slice() in aligned 64 KiB chunks (small LRU cache), so
// even multi-GB files open instantly and scroll smoothly. Click a byte for the
// inspector (ints / floats, LE/BE); search hex patterns or UTF-8 text with a
// chunked main-thread scan that yields between chunks to keep the UI alive.
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const t = (key, params) => window.i18n.t(key, params);
  const EMPTY = '—';

  const ROW_BYTES = 16;
  const ROW_H = 22;              // px, must match .hrow height in the CSS
  const OVERSCAN = 4;            // extra rows rendered above / below viewport
  const CHUNK = 64 * 1024;       // lazy-read granularity
  const CACHE_MAX = 96;          // ~6 MiB of cached chunks
  const SCAN_STEP = 1024 * 1024; // search reads 1 MiB at a time
  const HIT_CAP = 10000;         // stop collecting hits beyond this
  const PAT_MAX = 4096;          // max search pattern length in bytes

  let file = null;
  let size = 0;
  let totalRows = 0;
  let selected = -1;             // selected byte offset (inspector anchor)
  let hits = [];                 // sorted hit offsets of the last search
  let hitIndex = -1;
  let hitLen = 0;                // pattern length of the last search
  let hitsTruncated = false;
  let scanning = false;
  let scanToken = 0;             // bump to cancel a running scan
  let renderToken = 0;           // guards async renders against races
  let inspToken = 0;
  let littleEndian = true;

  // chunkIndex -> Uint8Array; Map iteration order doubles as LRU order
  const chunkCache = new Map();

  const view = $('hex-scroll');
  const rowsEl = $('hex-rows');
  const spacer = $('hex-spacer');
  const headEl = $('hex-head');

  // ---- lazy byte reads ----------------------------------------------------

  async function loadChunk(ci) {
    const f = file;
    const sz = size;
    const start = ci * CHUNK;
    const buf = await f.slice(start, Math.min(sz, start + CHUNK)).arrayBuffer();
    const u8 = new Uint8Array(buf);
    // the file may have been replaced / removed while reading: never let a
    // stale chunk land in the new file's cache
    if (file === f) {
      chunkCache.set(ci, u8);
      if (chunkCache.size > CACHE_MAX) chunkCache.delete(chunkCache.keys().next().value);
    }
    return u8;
  }

  // Bytes in [start, end), assembled from cached / freshly read chunks.
  // Returns an empty array if the file was replaced while reading.
  async function getBytes(start, end) {
    const f = file;
    start = Math.max(0, start);
    end = Math.min(size, end);
    if (!f || end <= start) return new Uint8Array(0);
    const c0 = Math.floor(start / CHUNK);
    const c1 = Math.floor((end - 1) / CHUNK);
    const parts = [];
    for (let ci = c0; ci <= c1; ci++) {
      let u8 = chunkCache.get(ci);
      if (u8) { chunkCache.delete(ci); chunkCache.set(ci, u8); } // LRU touch
      else u8 = await loadChunk(ci);
      parts.push(u8);
    }
    if (file !== f) return new Uint8Array(0);
    const out = new Uint8Array(end - start);
    let o = 0;
    for (let ci = c0; ci <= c1; ci++) {
      const u8 = parts[ci - c0];
      const base = ci * CHUNK;
      const s = Math.max(start, base);
      const e = Math.min(end, base + u8.length);
      out.set(u8.subarray(s - base, e - base), o);
      o += e - s;
    }
    return out;
  }

  // ---- virtual-scroll rendering -------------------------------------------

  const hex2 = (v) => v.toString(16).padStart(2, '0').toUpperCase();
  const esc = (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c);

  function inHit(off) {
    return hitLen > 0 && hitIndex >= 0 && off >= hits[hitIndex] && off < hits[hitIndex] + hitLen;
  }

  async function render() {
    const token = ++renderToken;
    if (!file || totalRows === 0) { rowsEl.innerHTML = ''; return; }
    const first = Math.max(0, Math.floor(view.scrollTop / ROW_H) - OVERSCAN);
    const last = Math.min(totalRows - 1, Math.ceil((view.scrollTop + view.clientHeight) / ROW_H) + OVERSCAN);
    const bytes = await getBytes(first * ROW_BYTES, Math.min(size, (last + 1) * ROW_BYTES));
    // a newer render superseded this one, or the file went away mid-read
    if (token !== renderToken || !file || bytes.length === 0) return;

    const html = [];
    for (let r = first; r <= last; r++) {
      const base = r * ROW_BYTES;
      const n = Math.min(ROW_BYTES, size - base);
      const row = ['<div class="hrow"><span class="off">', base.toString(16).padStart(8, '0').toUpperCase(), '</span>'];
      for (let i = 0; i < n; i++) {
        const off = base + i;
        const v = bytes[base - first * ROW_BYTES + i];
        let cls = 'b';
        if (i === 7) cls += ' gap';
        if (v === 0) cls += ' zero';
        if (inHit(off)) cls += ' hit';
        if (off === selected) cls += ' sel';
        row.push('<span class="', cls, '" data-off="', off, '">', hex2(v), '</span>');
      }
      row.push('<span class="ascii">');
      for (let i = 0; i < n; i++) {
        const off = base + i;
        const v = bytes[base - first * ROW_BYTES + i];
        const printable = v >= 0x20 && v <= 0x7e;
        let cls = printable ? 'a' : 'a dim';
        if (inHit(off)) cls += ' hit';
        if (off === selected) cls += ' sel';
        row.push('<span class="', cls, '" data-off="', off, '">', printable ? esc(String.fromCharCode(v)) : '.', '</span>');
      }
      row.push('</span></div>');
      html.push(row.join(''));
    }
    rowsEl.style.top = (first * ROW_H) + 'px';
    rowsEl.innerHTML = html.join('');
  }

  let rafId = 0;
  function requestRender() {
    if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; render(); });
  }

  view.addEventListener('scroll', () => {
    // keep the column header aligned when scrolling horizontally
    headEl.style.transform = 'translateX(' + (-view.scrollLeft) + 'px)';
    requestRender();
  });
  window.addEventListener('resize', requestRender);

  // ---- selection + inspector ----------------------------------------------

  const INSP_ROWS = [
    ['char', 0], ['binary', 0],
    ['uint8', 1], ['int8', 1], ['uint16', 2], ['int16', 2],
    ['uint32', 4], ['int32', 4], ['uint64', 8], ['int64', 8],
    ['float32', 4], ['float64', 8],
  ];

  function buildInspector() {
    const html = [];
    for (const [name] of INSP_ROWS) {
      const label = name === 'char' ? '<span class="out-label" data-i18n="hx.char">字符</span>'
        : name === 'binary' ? '<span class="out-label" data-i18n="hx.binary">二进制</span>'
        : '<span class="out-label">' + name + '</span>';
      html.push(label, '<span class="out-val" id="insp-', name, '">', EMPTY, '</span>');
    }
    $('insp-grid').innerHTML = html.join('');
  }

  function fmtFloat(v) {
    if (Number.isNaN(v)) return 'NaN';
    if (!Number.isFinite(v)) return v > 0 ? '+Inf' : '-Inf';
    return String(v);
  }

  async function updateInspector() {
    const token = ++inspToken;
    const off = selected;
    if (off < 0 || !file) {
      $('insp-off').textContent = EMPTY;
      for (const [name] of INSP_ROWS) $('insp-' + name).textContent = EMPTY;
      return;
    }
    $('insp-off').textContent = '0x' + off.toString(16).toUpperCase() + '  (' + off + ')';
    const bytes = await getBytes(off, Math.min(size, off + 8));
    if (token !== inspToken || bytes.length === 0) return;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = littleEndian;
    const set = (name, text) => { $('insp-' + name).textContent = text; };
    // negative values print as two's-complement hex, not "-1"
    const intText = (v, width) => {
      const u = BigInt(v) & ((1n << BigInt(width * 8)) - 1n);
      return v + '  ·  0x' + u.toString(16).toUpperCase().padStart(width * 2, '0');
    };

    const v0 = dv.getUint8(0);
    const printable = v0 >= 0x20 && v0 <= 0x7e;
    set('char', printable ? "'" + String.fromCharCode(v0) + "'" : '·');
    set('binary', v0.toString(2).padStart(8, '0'));
    set('uint8', intText(v0, 1));
    set('int8', intText(dv.getInt8(0), 1));
    const avail = bytes.length;
    set('uint16', avail >= 2 ? intText(dv.getUint16(0, le), 2) : EMPTY);
    set('int16', avail >= 2 ? intText(dv.getInt16(0, le), 2) : EMPTY);
    set('uint32', avail >= 4 ? intText(dv.getUint32(0, le), 4) : EMPTY);
    set('int32', avail >= 4 ? intText(dv.getInt32(0, le), 4) : EMPTY);
    set('uint64', avail >= 8 ? intText(dv.getBigUint64(0, le), 8) : EMPTY);
    set('int64', avail >= 8 ? intText(dv.getBigInt64(0, le), 8) : EMPTY);
    set('float32', avail >= 4 ? fmtFloat(dv.getFloat32(0, le)) : EMPTY);
    set('float64', avail >= 8 ? fmtFloat(dv.getFloat64(0, le)) : EMPTY);
  }

  function select(off) {
    selected = off;
    requestRender();
    updateInspector();
  }

  rowsEl.addEventListener('click', (e) => {
    const el = e.target.closest('[data-off]');
    if (el) select(Number(el.dataset.off));
  });

  $('endian').addEventListener('change', () => {
    littleEndian = $('endian').value === 'le';
    updateInspector();
  });

  function scrollToOff(off) {
    const row = Math.floor(off / ROW_BYTES);
    const target = row * ROW_H - (view.clientHeight - ROW_H) / 2;
    view.scrollTop = Math.max(0, Math.min(target, totalRows * ROW_H - view.clientHeight));
    requestRender();
  }

  // ---- offset jump ----------------------------------------------------------

  // accepts 0x1A2B / 1A2Bh (hex), pure digits (decimal), bare 1a2b (hex)
  function parseOffset(s) {
    s = s.trim().toLowerCase();
    let m;
    if ((m = s.match(/^0x([0-9a-f]+)$/))) return parseInt(m[1], 16);
    if ((m = s.match(/^([0-9a-f]+)h$/))) return parseInt(m[1], 16);
    if (/^[0-9]+$/.test(s)) return parseInt(s, 10);
    if (/^[0-9a-f]+$/.test(s)) return parseInt(s, 16);
    return null;
  }

  function gotoOffset() {
    hideErr();
    const off = parseOffset($('goto-input').value);
    if (off == null || !Number.isFinite(off)) { showErr(t('hx.errOffset')); return; }
    if (!file || size === 0) return;
    const clamped = Math.max(0, Math.min(off, size - 1));
    selected = clamped;
    scrollToOff(clamped);
    updateInspector();
  }

  $('btn-goto').addEventListener('click', gotoOffset);
  $('goto-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') gotoOffset(); });

  // ---- search ---------------------------------------------------------------

  function parseHexPattern(s) {
    const clean = s.replace(/0x/gi, '').replace(/[\s,]+/g, '');
    if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
    return out;
  }

  // naive search with a first-byte fast skip; patterns are short so this is
  // plenty fast and avoids the setup cost of fancier algorithms
  function findSub(hay, pat, from) {
    const n = hay.length - pat.length;
    const m = pat.length;
    const p0 = pat[0];
    outer: for (let i = from; i <= n; i++) {
      if (hay[i] !== p0) continue;
      for (let j = 1; j < m; j++) if (hay[i + j] !== pat[j]) continue outer;
      return i;
    }
    return -1;
  }

  function setScanUI(on) {
    scanning = on;
    const btn = $('btn-search');
    btn.textContent = on ? t('hx.cancel') : t('hx.search');
    btn.dataset.i18n = on ? 'hx.cancel' : 'hx.search';
    $('btn-prev').disabled = on || hits.length === 0;
    $('btn-next').disabled = on || hits.length === 0;
  }

  function updateHitInfo() {
    if (hits.length === 0 || hitIndex < 0) { $('hit-info').textContent = ''; return; }
    let text = t('hx.hits', { i: hitIndex + 1, n: hits.length });
    if (hitsTruncated) text += ' · ' + t('hx.hitsTrunc', { n: HIT_CAP });
    $('hit-info').textContent = text;
  }

  function gotoHit() {
    selected = hits[hitIndex];
    scrollToOff(selected);
    updateHitInfo();
    updateInspector();
  }

  async function startSearch() {
    // cancel the running scan; restore the UI here so the stale loop never
    // touches it after a newer scan / file load has taken ownership
    if (scanning) {
      scanToken++;
      setScanUI(false);
      setStatus(t('hx.canceled'));
      return;
    }
    hideErr();
    if (!file || size === 0) return;
    const mode = $('search-mode').value;
    let pat;
    if (mode === 'hex') {
      pat = parseHexPattern($('search-input').value);
      if (!pat) { showErr(t('hx.errHex')); return; }
    } else {
      const text = $('search-input').value;
      if (!text) { showErr(t('hx.errEmpty')); return; }
      pat = new TextEncoder().encode(text);
    }
    if (pat.length > PAT_MAX) { showErr(t('hx.errTooLong', { n: PAT_MAX })); return; }

    const token = ++scanToken;
    const f = file;
    hits = [];
    hitIndex = -1;
    hitLen = pat.length;
    hitsTruncated = false;
    setScanUI(true);
    $('hit-info').textContent = '';

    let pos = 0;
    while (pos < size) {
      if (token !== scanToken || file !== f) return; // superseded; UI owned elsewhere
      // overlap by pat.length-1 so matches crossing chunk borders are found;
      // read directly (not via the chunk cache) to avoid evicting visible rows
      const end = Math.min(size, pos + SCAN_STEP + pat.length - 1);
      const buf = new Uint8Array(await f.slice(pos, end).arrayBuffer());
      if (token !== scanToken || file !== f) return;
      let i = 0;
      for (;;) {
        const j = findSub(buf, pat, i);
        if (j < 0) break;
        hits.push(pos + j);
        if (hits.length >= HIT_CAP) { hitsTruncated = true; break; }
        i = j + 1; // allow overlapping matches
      }
      if (hitsTruncated) break;
      pos += SCAN_STEP;
      setStatus(t('hx.scanning', { pct: Math.min(100, Math.round((pos / size) * 100)) }));
    }

    if (token !== scanToken || file !== f) return;
    setScanUI(false);
    if (hits.length === 0) {
      hitLen = 0;
      setStatus(t('hx.noHits'));
      requestRender();
      return;
    }
    setStatus('');
    // land on the first hit at or after the current selection
    hitIndex = hits.findIndex((h) => h >= Math.max(0, selected));
    if (hitIndex < 0) hitIndex = 0;
    gotoHit();
  }

  function stepHit(delta) {
    if (hits.length === 0) return;
    hitIndex = (hitIndex + delta + hits.length) % hits.length;
    gotoHit();
  }

  $('btn-search').addEventListener('click', startSearch);
  $('btn-prev').addEventListener('click', () => stepHit(-1));
  $('btn-next').addEventListener('click', () => stepHit(1));
  $('search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') startSearch(); });
  $('search-mode').addEventListener('change', () => {
    const hex = $('search-mode').value === 'hex';
    const input = $('search-input');
    input.dataset.i18nPlaceholder = hex ? 'hx.searchPhHex' : 'hx.searchPhText';
    input.placeholder = t(input.dataset.i18nPlaceholder);
  });

  // ---- file loading ---------------------------------------------------------

  function fmtSize(n) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n;
    let u = 0;
    while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
    return (u === 0 ? v : v.toFixed(1).replace(/\.0$/, '')) + ' ' + units[u];
  }

  function setStatus(text) { $('status').textContent = text; }
  function showErr(text) { const el = $('err'); el.textContent = text; el.classList.remove('hidden'); }
  function hideErr() { $('err').classList.add('hidden'); }

  function loadFile(f) {
    scanToken++; // cancel any running scan
    file = f;
    size = f.size;
    totalRows = Math.ceil(size / ROW_BYTES);
    chunkCache.clear();
    hits = [];
    hitIndex = -1;
    hitLen = 0;
    hitsTruncated = false;
    selected = size > 0 ? 0 : -1;
    setScanUI(false);
    hideErr();
    setStatus(size === 0 ? t('hx.empty') : '');
    $('hit-info').textContent = '';

    $('file-name').textContent = f.name;
    $('file-size').textContent = size.toLocaleString() + ' B · ' + fmtSize(size);
    $('tool-panel').classList.remove('hidden');
    $('hex-panel').classList.remove('hidden');
    $('inspector').classList.remove('hidden');

    const drop = $('drop');
    drop.classList.add('loaded');
    drop.querySelector('.drop-main').dataset.i18n = 'hx.dropReplace';
    window.i18n.applyI18n();

    spacer.style.height = (totalRows * ROW_H) + 'px';
    view.scrollTop = 0;
    headEl.style.transform = '';
    requestRender();
    updateInspector();
  }

  function removeFile() {
    scanToken++;
    file = null;
    size = 0;
    totalRows = 0;
    selected = -1;
    hits = [];
    hitIndex = -1;
    hitLen = 0;
    chunkCache.clear();
    setScanUI(false);
    rowsEl.innerHTML = '';
    spacer.style.height = '0px';
    $('tool-panel').classList.add('hidden');
    $('hex-panel').classList.add('hidden');
    $('inspector').classList.add('hidden');
    setStatus('');
    hideErr();
    $('file-input').value = '';
    const drop = $('drop');
    drop.classList.remove('loaded');
    drop.querySelector('.drop-main').dataset.i18n = 'hx.drop';
    window.i18n.applyI18n();
  }

  $('btn-remove').addEventListener('click', removeFile);

  // ---- drop zone (same pattern as the pcap page) -----------------------------

  const drop = $('drop');
  drop.addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', () => {
    const f = $('file-input').files && $('file-input').files[0];
    if (f) loadFile(f);
  });
  for (const ev of ['dragenter', 'dragover']) {
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
  }
  for (const ev of ['dragleave', 'drop']) {
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); });
  }
  drop.addEventListener('drop', (e) => {
    e.stopPropagation(); // handled here; the document handler covers drops elsewhere
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
  // Swallow drops outside the zone (would otherwise navigate to file://...),
  // and allow dropping a replacement file anywhere once one is loaded.
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f && file) loadFile(f);
  });

  // ---- language toggle (same single-button pattern as the timestamp page) ----

  const langBtn = $('btn-lang');
  function syncLangBtn() {
    const zh = window.i18n.getLang() === 'zh';
    langBtn.textContent = zh ? 'EN' : '中';
    langBtn.title = zh ? 'Switch to English' : '切换到中文';
  }
  langBtn.addEventListener('click', () => {
    window.i18n.setLang(window.i18n.getLang() === 'zh' ? 'en' : 'zh');
  });
  document.addEventListener('lang-changed', () => {
    syncLangBtn();
    updateHitInfo();
    if (size === 0 && file) setStatus(t('hx.empty'));
  });

  // ---- init -------------------------------------------------------------------

  function buildHead() {
    const html = ['<span class="off">Offset</span>'];
    for (let i = 0; i < ROW_BYTES; i++) {
      html.push('<span class="b', i === 7 ? ' gap' : '', '">', hex2(i), '</span>');
    }
    html.push('<span class="ascii">ASCII</span>');
    headEl.innerHTML = html.join('');
  }

  buildHead();
  buildInspector();
  window.i18n.applyI18n();
  syncLangBtn();
})();