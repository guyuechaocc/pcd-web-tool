// Image → PCD converter: every pixel becomes one point with fields
// x y z rgb. The image lies flat in the XY plane (z = 0):
//   x = col * scale, y = (H - 1 - row) * scale   (flipped so it stands upright
//                                                in the viewer's Z-up world)
//   rgb = the ORIGINAL pixel color, packed 0x00RRGGBB into a float32 slot
//         (the PCL convention; the viewer's pcd.js reads the raw bits)
// Output is binary PCD v0.7 (FIELDS x y z rgb, SIZE 4 4 4 4, TYPE F F F F,
// stride 16 — same record layout as the pcap page's buildPcd(), with rgb in
// place of intensity), so the viewer opens it directly in true color.
//
// Zero dependencies, no Worker: decode via createImageBitmap + canvas, then
// two chunked passes over the RGBA pixels (count, then write) with yields so
// large images never block the UI. Decoded pixels are cached — option changes
// re-convert without re-decoding the image.
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const t = (key, params) => window.i18n.t(key, params);
  const EMPTY = '—';

  // Point cap matches the viewer's MAX_TOTAL_POINTS (pcd.js); the source-pixel
  // cap bounds the canvas + ImageData memory (~256 MB RGBA at 64M pixels).
  const MAX_POINTS = 20000000;
  const MAX_SOURCE_PIXELS = 64000000;
  const MAX_DIM = 16384;   // per-side canvas cap (browsers fail silently above it)
  const ROW_CHUNK = 256;   // sampled rows per slice before yielding to the UI
  const PREVIEW_MAX_W = 320;
  const PREVIEW_MAX_H = 240;

  // ---- state -----------------------------------------------------------------

  let file = null;       // current image File
  let pixels = null;     // { data: Uint8ClampedArray, width, height } decoded RGBA
  let result = null;     // { bytes, count, fileName, maxX, maxY }
  let token = 0;         // stale-result guard: every new job bumps it
  let debounceTimer = null;
  let statusState = null; // {key, params} for re-render on language change
  let errState = null;
  let lastDims = null;   // {w, h} for re-render on language change

  const yieldToUI = () => new Promise((r) => setTimeout(r, 0));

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

  function fmtSize(n) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n;
    let u = 0;
    while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
    return (u === 0 ? v : v.toFixed(1).replace(/\.0$/, '')) + ' ' + units[u];
  }

  function fmtNum(v) {
    return v.toFixed(3).replace(/\.?0+$/, '');
  }

  function setDims(w, h) {
    lastDims = w == null ? null : { w, h };
    $('file-dims').textContent = lastDims ? t('ip.dims', lastDims) : '';
  }

  function renderOutput() {
    if (!result) {
      $('out-points').textContent = EMPTY;
      $('out-size').textContent = EMPTY;
      $('out-bounds').textContent = EMPTY;
      $('btn-download').disabled = true;
      return;
    }
    $('out-points').textContent = result.count.toLocaleString();
    $('out-size').textContent = fmtSize(result.bytes.length);
    $('out-bounds').textContent =
      'X [0, ' + fmtNum(result.maxX) + '] · Y [0, ' + fmtNum(result.maxY) + '] · Z 0';
    $('btn-download').disabled = false;
  }

  // ---- decode ------------------------------------------------------------------

  // createImageBitmap honors EXIF orientation via 'from-image'; older engines
  // may reject the option (retry plain) or the API itself (fall back to <img>).
  async function decodeSource(f) {
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(f, { imageOrientation: 'from-image' });
      } catch (e) {
        try { return await createImageBitmap(f); } catch (e2) { /* fall through */ }
      }
    }
    const url = URL.createObjectURL(f);
    try {
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('not a decodable image'));
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function drawPreview(source, w, h) {
    const cv = $('preview');
    const k = Math.min(1, PREVIEW_MAX_W / w, PREVIEW_MAX_H / h);
    cv.width = Math.max(1, Math.round(w * k));
    cv.height = Math.max(1, Math.round(h * k));
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(source, 0, 0, cv.width, cv.height);
    cv.classList.remove('hidden');
  }

  // Returns { data, width, height } (RGBA) or throws; also draws the thumbnail.
  async function decodeImage(f) {
    const source = await decodeSource(f);
    const w = source.width || source.naturalWidth;
    const h = source.height || source.naturalHeight;
    if (!w || !h) throw new Error('empty image');
    if (w * h > MAX_SOURCE_PIXELS || w > MAX_DIM || h > MAX_DIM) {
      const err = new Error('too many pixels');
      err.errKey = 'ip.errTooManyPixels';
      err.errParams = { w, h, max: MAX_SOURCE_PIXELS.toLocaleString() };
      throw err;
    }
    drawPreview(source, w, h);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    if (typeof source.close === 'function') source.close();   // ImageBitmap
    const data = ctx.getImageData(0, 0, w, h).data;
    canvas.width = 0;   // release the backing store; the RGBA copy is kept
    canvas.height = 0;
    return { data, width: w, height: h };
  }

  // ---- conversion ----------------------------------------------------------------

  function readOptions() {
    const scale = Number($('opt-scale').value.trim());
    if (!Number.isFinite(scale) || scale <= 0) return { err: 'ip.errScale' };
    const step = Number($('opt-step').value.trim());
    if (!Number.isInteger(step) || step < 1) return { err: 'ip.errStep' };
    return { scale, step, skipAlpha: $('opt-alpha').checked };
  }

  // binary PCD v0.7 header — same record layout as pcap/pcap-worker.js
  // buildPcd(), with the packed-color rgb field in place of intensity.
  function pcdHeader(n) {
    return '# .PCD v0.7 - Point Cloud Data file format\n' +
      'VERSION 0.7\n' +
      'FIELDS x y z rgb\n' +
      'SIZE 4 4 4 4\n' +
      'TYPE F F F F\n' +
      'COUNT 1 1 1 1\n' +
      `WIDTH ${n}\n` +
      'HEIGHT 1\n' +
      'VIEWPOINT 0 0 0 1 0 0 0\n' +
      `POINTS ${n}\n` +
      'DATA binary\n';
  }

  // Two passes over the sampled pixels: count retained points (only needed
  // when transparent pixels are skipped), then write the binary PCD. Returns
  // null when superseded by a newer job. onProgress reports 0..1.
  async function convert(myToken, onProgress) {
    const opts = readOptions();
    if (opts.err) {
      result = null;
      renderOutput();
      showErr(opts.err);
      return null;
    }
    const { scale, step, skipAlpha } = opts;
    const { data, width: w, height: h } = pixels;
    const rows = Math.ceil(h / step);
    const cols = Math.ceil(w / step);
    if (rows * cols > MAX_POINTS) {
      result = null;
      renderOutput();
      showErr('ip.errTooManyPoints', {
        n: (rows * cols).toLocaleString(), max: MAX_POINTS.toLocaleString(),
      });
      return null;
    }
    hideErr();

    // pass 1: exact retained count (alpha = 0 pixels drop out)
    let count = rows * cols;
    if (skipAlpha) {
      count = 0;
      let sinceYield = 0;
      let done = 0;
      for (let row = 0; row < h; row += step) {
        const base = row * w * 4;
        for (let col = 0; col < w; col += step) {
          if (data[base + col * 4 + 3] !== 0) count++;
        }
        done++;
        if (++sinceYield >= ROW_CHUNK) {
          sinceYield = 0;
          if (myToken !== token) return null;
          onProgress((done / rows) * 0.3);
          await yieldToUI();
        }
      }
    }
    if (myToken !== token) return null;
    if (count === 0) {
      result = null;
      renderOutput();
      showErr('ip.errNoPoints');
      return null;
    }

    // pass 2: header + float32 LE records (stride 16); the rgb slot holds the
    // packed 0x00RRGGBB bit pattern (PCL convention), written as raw uint32
    const headBytes = new TextEncoder().encode(pcdHeader(count));
    const out = new Uint8Array(headBytes.length + count * 16);
    out.set(headBytes, 0);
    const dv = new DataView(out.buffer, headBytes.length);
    const writeBase = skipAlpha ? 0.3 : 0;
    const writeSpan = skipAlpha ? 0.7 : 1;
    let m = 0;
    let sinceYield = 0;
    let done = 0;
    for (let row = 0; row < h; row += step) {
      const y = (h - 1 - row) * scale;
      const base = row * w * 4;
      for (let col = 0; col < w; col += step) {
        const p = base + col * 4;
        if (skipAlpha && data[p + 3] === 0) continue;
        const o = m * 16;
        dv.setFloat32(o, col * scale, true);
        dv.setFloat32(o + 4, y, true);
        dv.setFloat32(o + 8, 0, true);
        dv.setUint32(o + 12, (data[p] << 16) | (data[p + 1] << 8) | data[p + 2], true);
        m++;
      }
      done++;
      if (++sinceYield >= ROW_CHUNK) {
        sinceYield = 0;
        if (myToken !== token) return null;
        onProgress(writeBase + (done / rows) * writeSpan);
        await yieldToUI();
      }
    }
    if (myToken !== token) return null;
    if (m !== count) throw new Error('internal point-count mismatch');   // defensive

    return {
      bytes: out,
      count: m,
      maxX: (w - 1) * scale,
      maxY: (h - 1) * scale,
      fileName: (file.name.replace(/\.[^.]+$/, '') || 'image') + '.pcd',
    };
  }

  async function runConvert(myToken) {
    setStatus('ip.converting', { pct: 0 });
    setProgress(0);
    try {
      const out = await convert(myToken, (frac) => {
        setStatus('ip.converting', { pct: Math.round(frac * 100) });
        setProgress(frac);
      });
      if (!out || myToken !== token) return;
      result = out;
      renderOutput();
      setStatus(null);
      hideProgress();
    } catch (e) {
      if (myToken !== token) return;
      result = null;
      renderOutput();
      setStatus(null);
      hideProgress();
      if (e && e.errKey) showErr(e.errKey, e.errParams);
      else showErr('ip.errDecode', { msg: e && e.message ? e.message : String(e) });
    }
  }

  // ---- file lifecycle -------------------------------------------------------------

  async function loadFile(f) {
    const myToken = ++token;
    clearTimeout(debounceTimer);
    hideErr();
    file = f;
    pixels = null;
    result = null;
    renderOutput();
    setDims(null);
    $('preview').classList.add('hidden');
    $('file-info').classList.remove('hidden');
    $('file-name').textContent = f.name;
    const drop = $('drop');
    drop.classList.add('loaded');
    drop.querySelector('.drop-main').dataset.i18n = 'ip.dropReplace';
    window.i18n.applyI18n();

    setStatus('ip.decoding');
    setProgress(0);
    try {
      const decoded = await decodeImage(f);
      if (myToken !== token) return;
      pixels = decoded;
      setDims(decoded.width, decoded.height);
      await runConvert(myToken);
    } catch (e) {
      if (myToken !== token) return;
      setStatus(null);
      hideProgress();
      if (e && e.errKey) showErr(e.errKey, e.errParams);
      else showErr('ip.errDecode', { msg: e && e.message ? e.message : String(e) });
    }
  }

  function removeFile() {
    token++;   // cancel any running decode / conversion
    clearTimeout(debounceTimer);
    file = null;
    pixels = null;
    result = null;
    $('file-input').value = '';
    $('file-info').classList.add('hidden');
    $('preview').classList.add('hidden');
    const drop = $('drop');
    drop.classList.remove('loaded');
    drop.querySelector('.drop-main').dataset.i18n = 'ip.drop';
    window.i18n.applyI18n();
    hideErr();
    setStatus(null);
    hideProgress();
    setDims(null);
    renderOutput();
  }

  // Option changes re-convert from the cached pixels (no re-decode). While the
  // image is still decoding, do nothing — the running job reads the latest
  // options when it reaches convert().
  function scheduleReconvert() {
    if (!file || !pixels) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const myToken = ++token;
      runConvert(myToken);
    }, 200);
  }

  // ---- download (same Blob pattern as the pcap page) ------------------------------

  function download(buffer, name) {
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---- events ---------------------------------------------------------------------

  $('opt-scale').addEventListener('input', scheduleReconvert);
  $('opt-step').addEventListener('input', scheduleReconvert);
  $('opt-alpha').addEventListener('change', scheduleReconvert);
  $('btn-remove').addEventListener('click', removeFile);
  $('btn-download').addEventListener('click', () => {
    if (result) download(result.bytes, result.fileName);
  });

  // ---- drop zone (same pattern as the hash / hex / pcap pages) --------------------

  const drop = $('drop');
  drop.addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', () => {
    const f = $('file-input').files && $('file-input').files[0];
    $('file-input').value = '';   // allow re-selecting the same file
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

  // ---- language toggle (same single-button pattern as the hash page) --------------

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
    if (lastDims) setDims(lastDims.w, lastDims.h);
  });

  // ---- init -------------------------------------------------------------------------

  window.i18n.applyI18n();
  syncLangBtn();
  renderOutput();
})();