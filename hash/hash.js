// Hash calculator: MD5 + SHA-1 / SHA-256 / SHA-384 / SHA-512 (+ optional HMAC)
// over text or a local file. SHA / HMAC go through the native Web Crypto API;
// MD5 is a zero-dependency incremental implementation (RFC 1321) fed in chunks
// so large files never block the UI. Files are read whole into one Uint8Array
// (Web Crypto digest is not streaming), capped at the browser's ~2046 MiB
// single-ArrayBuffer limit, with a progress bar for read + compute.
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const t = (key, params) => window.i18n.t(key, params);
  const EMPTY = '—';
  const subtle = window.crypto && window.crypto.subtle;
  const HASH_ALGOS = ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'];
  // Chrome caps a single ArrayBuffer at ~2046 MiB (same limit as viewer/pcap).
  const MAX_FILE_BYTES = 2046 * 1024 ** 2;
  const OUT_IDS = {
    'MD5': 'out-md5',
    'SHA-1': 'out-sha1', 'SHA-256': 'out-sha256', 'SHA-384': 'out-sha384', 'SHA-512': 'out-sha512',
    'HMAC-SHA-1': 'out-hmac-sha1', 'HMAC-SHA-256': 'out-hmac-sha256',
    'HMAC-SHA-384': 'out-hmac-sha384', 'HMAC-SHA-512': 'out-hmac-sha512',
  };

  // ---- MD5 (RFC 1321), incremental: update() any number of times, then
  // digest() once. All arithmetic stays in int32 via |0; the bit length is
  // tracked as a byte count (Number is exact well past the 2 GiB file cap).
  function md5Create() {
    const S = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K = new Int32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    let a0 = 0x67452301 | 0, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476 | 0;
    const tail = new Uint8Array(64); // partial block carried between updates
    let tailLen = 0;
    let total = 0; // bytes fed so far
    const M = new Int32Array(16); // reused per block (no per-block allocation)

    function block(bytes, off) {
      for (let i = 0; i < 16; i++) {
        const j = off + i * 4;
        M[i] = bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24);
      }
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
        else { F = C ^ (B | ~D); g = (7 * i) & 15; }
        F = (F + A + K[i] + M[g]) | 0;
        A = D; D = C; C = B;
        const s = S[i];
        B = (B + ((F << s) | (F >>> (32 - s)))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }

    function update(bytes) {
      total += bytes.length;
      let off = 0;
      if (tailLen > 0) {
        const take = Math.min(64 - tailLen, bytes.length);
        tail.set(bytes.subarray(0, take), tailLen);
        tailLen += take;
        off = take;
        if (tailLen === 64) { block(tail, 0); tailLen = 0; }
      }
      for (; off + 64 <= bytes.length; off += 64) block(bytes, off);
      if (off < bytes.length) {
        tail.set(bytes.subarray(off), 0);
        tailLen = bytes.length - off;
      }
    }

    function digest() {
      // pad: 0x80, zeros to 56 mod 64, then the 64-bit LE bit length
      const bitLenLo = (total * 8) % 4294967296;
      const bitLenHi = Math.floor(total / 536870912); // total*8 / 2^32
      const padLen = tailLen < 56 ? 56 - tailLen : 120 - tailLen;
      const last = new Uint8Array(tailLen + padLen + 8);
      last.set(tail.subarray(0, tailLen), 0);
      last[tailLen] = 0x80;
      const dv = new DataView(last.buffer);
      dv.setUint32(tailLen + padLen, bitLenLo, true);
      dv.setUint32(tailLen + padLen + 4, bitLenHi, true);
      for (let off = 0; off < last.length; off += 64) block(last, off);
      const out = new Uint8Array(16);
      const odv = new DataView(out.buffer);
      odv.setUint32(0, a0, true);
      odv.setUint32(4, b0, true);
      odv.setUint32(8, c0, true);
      odv.setUint32(12, d0, true);
      return out;
    }

    return { update, digest };
  }

  // ---- byte helpers ----------------------------------------------------------

  function parseHex(str) {
    const s = str.replace(/[\s,]/g, '').replace(/0x/gi, '');
    if (s.length === 0) return new Uint8Array(0);
    if (s.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(s)) return null;
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  const HEX_LOWER = [];
  const HEX_UPPER = [];
  for (let i = 0; i < 256; i++) {
    HEX_LOWER.push(i.toString(16).padStart(2, '0'));
    HEX_UPPER.push(i.toString(16).padStart(2, '0').toUpperCase());
  }

  function toHex(bytes, upper) {
    const table = upper ? HEX_UPPER : HEX_LOWER;
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += table[bytes[i]];
    return s;
  }

  function toBase64(bytes) {
    let s = '';
    const CHUNK = 0x8000; // keep apply() argument counts safe
    for (let i = 0; i < bytes.length; i += CHUNK) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(s);
  }

  function formatBytes(bytes, fmt) {
    if (fmt === 'base64') return toBase64(bytes);
    return toHex(bytes, fmt === 'hex-upper');
  }

  function fmtSize(n) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n;
    let u = 0;
    while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
    return (u === 0 ? v : v.toFixed(1).replace(/\.0$/, '')) + ' ' + units[u];
  }

  const yieldToUI = () => new Promise((r) => setTimeout(r, 0));

  // ---- state -----------------------------------------------------------------

  let file = null;       // current File (null = text mode)
  let fileBytes = null;  // fully-read file content (null while reading)
  let digests = null;    // algo name -> Uint8Array
  let token = 0;         // stale-result guard: every new job bumps it
  let debounceTimer = null;
  let statusState = null; // {key, params} for re-render on language change
  let errState = null;
  let lastByteCount = null;

  function setStatus(key, params) {
    statusState = key ? { key, params } : null;
    $('status').textContent = key ? t(key, params) : '';
  }
  function showErr(key, params) {
    errState = { key, params };
    const el = $('err');
    el.textContent = t(key, params);
    el.classList.remove('hidden');
  }
  function hideErr() {
    errState = null;
    $('err').classList.add('hidden');
  }
  function setProgress(frac) {
    $('progress-wrap').classList.remove('hidden');
    $('progress-bar').style.width = (frac * 100).toFixed(1) + '%';
  }
  function hideProgress() {
    $('progress-wrap').classList.add('hidden');
    $('progress-bar').style.width = '0';
  }
  function setByteInfo(n) {
    lastByteCount = n;
    $('byte-info').textContent = n === null ? '' : t('hs.byteInfo', { n: n.toLocaleString() });
  }

  function renderResults() {
    const fmt = $('out-fmt').value;
    for (const [name, id] of Object.entries(OUT_IDS)) {
      const d = digests && digests[name];
      $(id).textContent = d ? formatBytes(d, fmt) : EMPTY;
    }
  }

  // ---- compute ---------------------------------------------------------------

  function getKeyBytes() {
    const raw = $('hmac-key').value;
    if (!raw.trim()) return { bytes: null };
    if ($('key-mode').value === 'hex') {
      const b = parseHex(raw);
      return b ? { bytes: b } : { err: 'hs.errHex' };
    }
    return { bytes: new TextEncoder().encode(raw) };
  }

  // Returns the digest map, or null when superseded by a newer job.
  // onProgress (file mode only) reports 0..1 across MD5 (0..0.9) + SHA/HMAC.
  async function computeAll(bytes, myToken, onProgress) {
    const out = {};
    const md5 = md5Create();
    const CHUNK = 1 << 20;
    const total = bytes.length;
    let sinceYield = 0;
    for (let off = 0; off < total; off += CHUNK) {
      md5.update(bytes.subarray(off, Math.min(off + CHUNK, total)));
      sinceYield += CHUNK;
      if (sinceYield >= (8 << 20)) {
        sinceYield = 0;
        if (myToken !== token) return null;
        if (onProgress) onProgress(Math.min(off / total, 1) * 0.9);
        await yieldToUI();
      }
    }
    if (myToken !== token) return null;
    out['MD5'] = md5.digest();
    if (onProgress) onProgress(0.9);
    if (subtle) {
      for (const algo of HASH_ALGOS) {
        out[algo] = new Uint8Array(await subtle.digest(algo, bytes));
        if (myToken !== token) return null;
      }
      const key = getKeyBytes();
      if (key.err) {
        showErr(key.err); // hashes stay valid; only HMAC is skipped
      } else if (key.bytes && key.bytes.length > 0) {
        for (const algo of HASH_ALGOS) {
          const ck = await subtle.importKey('raw', key.bytes, { name: 'HMAC', hash: algo }, false, ['sign']);
          out['HMAC-' + algo] = new Uint8Array(await subtle.sign('HMAC', ck, bytes));
          if (myToken !== token) return null;
        }
      }
    } else {
      showErr('hs.errNoSubtle');
    }
    if (onProgress) onProgress(1);
    return out;
  }

  // ---- text mode -------------------------------------------------------------

  async function runTextCompute() {
    if (file) return; // a file is loaded; a stale debounce must not clobber it
    const myToken = ++token;
    hideErr();
    const raw = $('text-input').value;
    let bytes;
    if ($('text-mode').value === 'hex') {
      bytes = parseHex(raw);
      if (!bytes) {
        digests = null; renderResults(); setByteInfo(null);
        showErr('hs.errHex');
        return;
      }
    } else {
      bytes = new TextEncoder().encode(raw);
    }
    if (bytes.length === 0) {
      digests = null; renderResults(); setByteInfo(null);
      return;
    }
    setByteInfo(bytes.length);
    const out = await computeAll(bytes, myToken, null);
    if (!out || myToken !== token) return;
    digests = out;
    renderResults();
  }

  function scheduleTextCompute() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runTextCompute, 200);
  }

  // ---- file mode -------------------------------------------------------------

  async function loadFile(f) {
    if (f.size > MAX_FILE_BYTES) {
      showErr('hs.errTooLarge', { size: fmtSize(f.size) });
      return;
    }
    const myToken = ++token;
    clearTimeout(debounceTimer); // cancel any pending text debounce
    hideErr();
    file = f;
    fileBytes = null;
    digests = null;
    renderResults();

    $('text-wrap').classList.add('hidden');
    $('file-info').classList.remove('hidden');
    $('file-name').textContent = f.name;
    $('file-size').textContent = f.size.toLocaleString() + ' B · ' + fmtSize(f.size);
    const drop = $('drop');
    drop.classList.add('loaded');
    drop.querySelector('.drop-main').dataset.i18n = 'hs.dropReplace';
    window.i18n.applyI18n();

    setStatus('hs.reading', { pct: 0 });
    setProgress(0);
    try {
      // Read in slices so the progress bar moves and the UI stays responsive;
      // SHA digest needs the whole buffer anyway (Web Crypto is not streaming).
      const CHUNK = 8 * 1024 * 1024;
      const buf = new Uint8Array(f.size);
      let off = 0;
      while (off < f.size) {
        const end = Math.min(off + CHUNK, f.size);
        const part = new Uint8Array(await f.slice(off, end).arrayBuffer());
        if (myToken !== token) return;
        buf.set(part, off);
        off = end;
        const frac = off / f.size;
        setStatus('hs.reading', { pct: Math.round(frac * 50) });
        setProgress(frac * 0.5);
        await yieldToUI();
      }
      if (myToken !== token) return;
      fileBytes = buf;
      const out = await computeAll(buf, myToken, (frac) => {
        setStatus('hs.computing', { pct: Math.round(50 + frac * 50) });
        setProgress(0.5 + frac * 0.5);
      });
      if (!out || myToken !== token) return;
      digests = out;
      renderResults();
      setStatus(null);
      hideProgress();
    } catch (e) {
      if (myToken !== token) return;
      setStatus(null);
      hideProgress();
      showErr('hs.errRead', { msg: e && e.message ? e.message : String(e) });
    }
  }

  function removeFile() {
    token++; // cancel any running read / compute
    file = null;
    fileBytes = null;
    digests = null;
    $('file-input').value = '';
    $('text-wrap').classList.remove('hidden');
    $('file-info').classList.add('hidden');
    const drop = $('drop');
    drop.classList.remove('loaded');
    drop.querySelector('.drop-main').dataset.i18n = 'hs.drop';
    window.i18n.applyI18n();
    hideErr();
    setStatus(null);
    hideProgress();
    renderResults();
    runTextCompute(); // restore text results, if any
  }

  // Key / encoding changes: recompute from the cached file bytes (no re-read),
  // or debounce-recompute the text. While a file is still reading, do nothing —
  // the running job picks up the latest key when it reaches computeAll.
  function recomputeCurrent() {
    if (file) {
      if (!fileBytes) return;
      const myToken = ++token;
      computeAll(fileBytes, myToken, null).then((out) => {
        if (!out || myToken !== token) return;
        digests = out;
        renderResults();
      });
    } else {
      scheduleTextCompute();
    }
  }

  // ---- copy (clipboard API + legacy fallback for non-secure contexts) ----
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through to the legacy path */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-copy]');
    if (!btn) return;
    const text = $(btn.dataset.copy).textContent;
    if (!text || text === EMPTY) return;
    const ok = await copyText(text);
    btn.textContent = t(ok ? 'hs.copied' : 'hs.copyFail');
    btn.classList.add(ok ? 'ok' : 'bad');
    clearTimeout(btn.__flashTimer);
    btn.__flashTimer = setTimeout(() => {
      btn.textContent = t('hs.copy');
      btn.classList.remove('ok', 'bad');
    }, 1200);
  });

  // ---- events ----------------------------------------------------------------

  $('text-input').addEventListener('input', scheduleTextCompute);
  $('text-mode').addEventListener('change', () => {
    const hex = $('text-mode').value === 'hex';
    const input = $('text-input');
    input.dataset.i18nPlaceholder = hex ? 'hs.textPhHex' : 'hs.textPh';
    input.placeholder = t(input.dataset.i18nPlaceholder);
    scheduleTextCompute();
  });
  $('out-fmt').addEventListener('change', renderResults);
  $('hmac-key').addEventListener('input', () => { hideErr(); recomputeCurrent(); });
  $('key-mode').addEventListener('change', () => { hideErr(); recomputeCurrent(); });
  $('btn-remove').addEventListener('click', removeFile);

  // ---- drop zone (same pattern as the hex / pcap pages) -----------------------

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
    if (statusState) $('status').textContent = t(statusState.key, statusState.params);
    if (errState) $('err').textContent = t(errState.key, errState.params);
    if (lastByteCount !== null) setByteInfo(lastByteCount);
  });

  // ---- init ------------------------------------------------------------------

  window.i18n.applyI18n();
  syncLangBtn();
  if (!subtle) showErr('hs.errNoSubtle');
  renderResults();
})();