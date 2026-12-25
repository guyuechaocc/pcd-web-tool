// Browser-side "main process" for the static PCD viewer.
//
// viewer.js is reused UNMODIFIED from src/renderer: every external dependency
// it has goes through window.api. This shim implements the PCD subset of that
// API (a port of the pcd:* IPC handlers + PCD session state machine in
// src/main.js) on top of a Web Worker running the unmodified pcd.js parser.
// Stream-related APIs are inert stubs: no session / frame / IMU event ever
// fires, so viewer.js stays in PCD mode once a file is loaded.
//
// Differences from the Electron main process (all deliberate):
//   - files arrive as File objects (drag & drop / file picker), not OS paths.
//     api.file.path(f) registers the File and returns its NAME, so all the
//     string-based logic in viewer.js / filedrop.js keeps working.
//   - workers are terminated directly: there is no process-wide fd to leak.
//   - no log panel / native stream filters / viewer window lifecycle.
'use strict';
(function () {
  // -------------------------------------------------------------------------
  // dropped-file registry: name -> File (latest wins on a name collision)
  // -------------------------------------------------------------------------
  const fileByName = new Map();

  function toast(msg) {
    if (typeof window.__webToast === 'function') window.__webToast(msg);
    else console.warn(msg);
  }

  // -------------------------------------------------------------------------
  // PCD session state (port of src/main.js "IPC: PCD file viewing")
  // -------------------------------------------------------------------------
  let metaCb = null;
  let cloudCb = null;
  let pcdState = null;
  let pcdLoadEpoch = 0;
  const pcdPending = new Map();
  let pcdSeq = 1;
  const PCD_FRAME_INTERVAL_MS = 100;   // replay speed: fixed 10 Hz

  function rejectPcdPending(worker, err) {
    for (const [id, p] of pcdPending) {
      if (p.worker !== worker) continue;
      pcdPending.delete(id);
      p.reject(err);
    }
  }

  function pcdPost(worker, msg) {
    return new Promise((resolve, reject) => {
      const id = pcdSeq++;
      pcdPending.set(id, { worker, resolve, reject });
      try {
        worker.postMessage({ ...msg, id });
      } catch (e) {
        pcdPending.delete(id);
        reject(e);
      }
    });
  }

  function spawnPcdWorker(kind) {
    // forward the index.html cache-bust query (?v=content hash) so the
    // worker and its importScripts('pcd.js') are re-fetched after an update
    // instead of running heuristic-cached stale code
    const tag = document.querySelector('script[src^="viewer.js"]');
    const qi = tag ? tag.src.indexOf('?') : -1;
    const vq = qi >= 0 ? tag.src.slice(qi) : '';
    // .inno_pc runs in a MODULE worker (seyond-parser is an ES module);
    // .pcd keeps the classic worker + importScripts + CJS shims
    const file = kind === 'inno' ? 'inno-web-worker.js' : 'pcd-web-worker.js';
    const url = new URL(file + vq, document.baseURI).href;
    const worker = kind === 'inno' ? new Worker(url, { type: 'module' }) : new Worker(url);
    worker.onmessage = (e) => {
      const msg = e.data;
      const p = msg && pcdPending.get(msg.id);
      if (!p || p.worker !== worker) return;
      pcdPending.delete(msg.id);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(msg.error || 'PCD worker failed'));
    };
    worker.onerror = (e) => {
      rejectPcdPending(worker, new Error(e.message || 'PCD worker error'));
    };
    worker.onmessageerror = () => {
      rejectPcdPending(worker, new Error('PCD worker message clone failed'));
    };
    return worker;
  }

  // No fd is shared with other threads in a browser: terminating the worker
  // releases everything (the Electron close-message dance is not needed).
  function closePcdWorker(worker) {
    if (!worker) return;
    try { worker.terminate(); } catch (e) { /* already gone */ }
  }

  function disposePcdSession() {
    pcdLoadEpoch++;   // invalidate any in-flight load (same guard as main.js)
    stopPcdPlayback();
    const s = pcdState;
    pcdState = null;
    if (s && s.worker) closePcdWorker(s.worker);
  }

  function pickDefaultPcdColor(meta) {
    const find = (n) => meta.fields.find((f) => f.name.toLowerCase() === n);
    const scalar = find('intensity') || meta.fields.find((f) => !/^[xyz]$/i.test(f.name));
    if (scalar) return scalar.name;
    // rgb-only cloud (e.g. the img2pcd export): rgb is NOT in meta.fields
    // (it travels via hasRgb), and coloring by an axis would be meaningless —
    // open in true color instead
    if (meta.hasRgb) return 'rgb';
    return meta.fields[0].name;
  }

  function formatPcdValue(v, field) {
    if (!Number.isFinite(v)) return String(v);
    return field && field.decimals > 0 ? v.toFixed(field.decimals) : String(Math.round(v));
  }

  // Interleaved [x,y,z,value] buffer (Uint8Array view; viewer.js reads it via
  // .buffer/.byteOffset exactly like the Node Buffer it gets over Electron IPC).
  function buildInterleavedPositions(meta, columns, valueField) {
    const n = meta.points;
    const ax = meta.axes;
    const cx = columns[ax.x];
    const cy = columns[ax.y];
    const cz = columns[ax.z];
    const val = valueField && valueField !== 'rgb' ? columns[valueField] : null;
    const buf = new ArrayBuffer(n * 16);
    const f32 = new Float32Array(buf);
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      f32[j] = cx[i];
      f32[j + 1] = cy[i];
      f32[j + 2] = cz[i];
      f32[j + 3] = val ? val[i] : 0;
    }
    return new Uint8Array(buf);
  }

  function buildPcdBuffers() {
    const { meta, columns, colorField, rgb } = pcdState;
    const buf = buildInterleavedPositions(meta, columns, colorField);
    const rgbBuf = colorField === 'rgb' && rgb
      ? new Uint8Array(rgb.buffer, rgb.byteOffset, meta.points * 3 * 4)
      : null;
    return { buf, rgbBuf };
  }

  function pcdFrameRange() {
    const { meta } = pcdState;
    const frames = meta.frames;
    if (frames && frames.length > 1) {
      const index = Math.max(0, Math.min(frames.length - 1, pcdState.frame | 0));
      const f = frames[index];
      return { index, total: frames.length, start: f.start, count: f.count };
    }
    return { index: 0, total: 1, start: 0, count: meta.points };
  }

  // Mirror of pcd.js computeFilterKeep (that module is CJS and runs in the
  // worker; the static path needs the same logic on this side). Keep in sync.
  function computeFilterKeep(columns, count, filters, offset = 0) {
    if (!filters || filters.length === 0) return null;
    const cols = filters.map((f) => ({ col: columns[f.field], lo: f.lo, hi: f.hi }));
    const keep = [];
    for (let i = 0; i < count; i++) {
      const gi = offset + i;
      let ok = true;
      for (const f of cols) {
        const v = f.col ? f.col[gi] : NaN;
        if (!(v >= f.lo && v <= f.hi)) { ok = false; break; }
      }
      if (ok) keep.push(i);
    }
    return Uint32Array.from(keep);
  }

  // Static PCD + display filters: compacted current-frame cache (see main.js).
  function pcdFilteredFrame(index, start, count) {
    const s = pcdState;
    const sig = `${s.colorField}|${JSON.stringify(s.filters)}`;
    if (s.filtCache && s.filtCache.frame === index && s.filtCache.sig === sig) return s.filtCache;
    const keep = computeFilterKeep(s.columns, count, s.filters, start) ||
      Uint32Array.from({ length: count }, (_, i) => i);
    const n = keep.length;
    const ax = s.meta.axes;
    const cx = s.columns[ax.x];
    const cy = s.columns[ax.y];
    const cz = s.columns[ax.z];
    const val = s.colorField !== 'rgb' ? s.columns[s.colorField] : null;
    const buf = new ArrayBuffer(n * 16);
    const f32 = new Float32Array(buf);
    for (let i = 0; i < n; i++) {
      const gi = start + keep[i];
      const j = i * 4;
      f32[j] = cx[gi];
      f32[j + 1] = cy[gi];
      f32[j + 2] = cz[gi];
      f32[j + 3] = val ? val[gi] : 0;
    }
    let rgbBuf = null;
    if (s.colorField === 'rgb' && s.rgb) {
      const rgbAb = new ArrayBuffer(n * 12);
      const dst = new Float32Array(rgbAb);
      for (let i = 0; i < n; i++) {
        const g = (start + keep[i]) * 3;
        const d = i * 3;
        dst[d] = s.rgb[g];
        dst[d + 1] = s.rgb[g + 1];
        dst[d + 2] = s.rgb[g + 2];
      }
      rgbBuf = new Uint8Array(rgbAb);
    }
    s.filtCache = { frame: index, sig, buf: new Uint8Array(buf), rgbBuf, keep };
    return s.filtCache;
  }

  function pushPcdCloud() {
    if (!pcdState || !pcdState.buf || !cloudCb) return;
    const { buf, rgbBuf, colorField } = pcdState;
    if (pcdState.stream) {
      const frames = pcdState.meta.frames || [];
      const index = Math.max(0, Math.min(frames.length - 1, pcdState.frame | 0));
      cloudCb(buf, rgbBuf, pcdState.count, colorField, index, frames.length, pcdState.fieldRanges);
      return;
    }
    const { index, total, start, count } = pcdFrameRange();
    if (pcdState.filters.length > 0) {
      const f = pcdFilteredFrame(index, start, count);
      cloudCb(f.buf, f.rgbBuf, f.keep.length, colorField, index, total, null);
      return;
    }
    // zero-copy view of the current frame (same trick as the Electron IPC path)
    const slice = new Uint8Array(buf.buffer, buf.byteOffset + start * 16, count * 16);
    const rgbSlice = rgbBuf
      ? new Uint8Array(rgbBuf.buffer, rgbBuf.byteOffset + start * 12, count * 12)
      : null;
    cloudCb(slice, rgbSlice, count, colorField, index, total, null);
  }

  function accumulatePcdRanges(target, ranges) {
    if (!ranges) return;
    for (const name of Object.keys(ranges)) {
      const next = ranges[name];
      if (!next) continue;
      const cur = target[name];
      if (!cur) { target[name] = [next[0], next[1]]; continue; }
      if (next[0] < cur[0]) cur[0] = next[0];
      if (next[1] > cur[1]) cur[1] = next[1];
    }
  }

  function applyPcdStreamFrame(s, frame, seq) {
    // stale-reply guard + session colorField authority (M2, see main.js)
    if (seq != null && seq <= (s.lastFrameSeq || 0)) return;
    if (frame.colorField !== s.colorField) return;
    if (seq != null) s.lastFrameSeq = seq;
    s.buf = frame.buf;
    s.rgbBuf = frame.rgbBuf;
    s.count = frame.count;
    s.frame = frame.index;
    accumulatePcdRanges(s.fieldRanges, frame.ranges);
    pushPcdCloud();
  }

  // Single-flight frame requests: a newer target only replaces wantFrame.
  async function requestPcdFrame(index) {
    const s = pcdState;
    if (!s || !s.stream) return;
    s.wantFrame = index;
    if (s.framePending) return;
    s.framePending = true;
    try {
      while (s.wantFrame != null) {
        const target = s.wantFrame;
        s.wantFrame = null;
        const msg = await pcdPost(s.worker, {
          type: 'frame', index: target, colorField: s.colorField, filters: s.filters,
        });
        if (pcdState !== s) return;
        applyPcdStreamFrame(s, msg.frame, msg.id);
      }
    } catch (e) {
      if (pcdState === s) console.warn('PCD frame request failed:', e && e.message);
    } finally {
      if (pcdState === s) {
        s.framePending = false;
        s.wantFrame = null;
      }
    }
  }

  function stopPcdPlayback() {
    if (pcdState && pcdState.timer) {
      clearInterval(pcdState.timer);
      pcdState.timer = null;
    }
  }

  function startPcdPlayback() {
    stopPcdPlayback();
    if (!pcdState) return;
    const frames = pcdState.meta.frames;
    if (!frames || frames.length < 2) return;
    pcdState.playing = true;
    pcdState.timer = setInterval(() => {
      if (!pcdState || !pcdState.playing) return;
      if (pcdState.stream) {
        if (pcdState.framePending) return;
        const n = pcdState.meta.frames.length;
        pcdState.frame = (pcdState.frame + 1) % n;
        requestPcdFrame(pcdState.frame);
        return;
      }
      pcdState.frame = (pcdState.frame + 1) % pcdState.meta.frames.length;
      pushPcdCloud();
    }, PCD_FRAME_INTERVAL_MS);
  }

  function setPcdPaused(paused) {
    if (!pcdState) return false;
    const frames = pcdState.meta.frames;
    if (!paused) {
      if (!frames || frames.length < 2) return false;
      startPcdPlayback();
      return true;
    }
    pcdState.playing = false;
    stopPcdPlayback();
    return true;
  }

  async function loadPcdFile(input) {
    let file = null;
    let name = '';
    if (typeof input === 'string') {
      name = input;
      file = fileByName.get(input) || null;
    } else if (input && typeof input === 'object' && input.name) {
      file = input;
      name = input.name;
    }
    if (!name || (!/\.pcd$/i.test(name) && !/\.inno_pc$/i.test(name))) {
      return { ok: false, error: 'not a .pcd / .inno_pc file' };
    }
    if (!file) {
      return { ok: false, error: 'file handle lost: ' + name };
    }
    console.info('[pcd] load start:', name);
    disposePcdSession();
    const epoch = pcdLoadEpoch;
    const superseded = () => epoch !== pcdLoadEpoch;

    const worker = spawnPcdWorker(/\.inno_pc$/i.test(name) ? 'inno' : 'pcd');
    let opened;
    try {
      opened = await pcdPost(worker, { type: 'open', file });
    } catch (e) {
      closePcdWorker(worker);
      if (superseded()) return { ok: false, error: 'superseded by a newer PCD load' };
      const error = e && e.message ? e.message : String(e);
      console.warn('[pcd] load fail:', name, error);
      return { ok: false, error };
    }
    if (superseded()) {
      closePcdWorker(worker);
      return { ok: false, error: 'superseded by a newer PCD load' };
    }

    if (opened.mode === 'full') {
      closePcdWorker(worker);
      const result = opened.result;
      pcdState = {
        name,
        meta: result.meta,
        columns: result.columns,
        rgb: result.rgb,
        colorField: pickDefaultPcdColor(result.meta),
        frame: 0,
        playing: false,
        timer: null,
        buf: null,
        rgbBuf: null,
        filters: [],
        filtCache: null,
      };
      const { buf, rgbBuf } = buildPcdBuffers();
      pcdState.buf = buf;
      pcdState.rgbBuf = rgbBuf;
      if (metaCb) metaCb(pcdState.meta);
      pushPcdCloud();
      if (pcdState.meta.frameCount > 1) startPcdPlayback();
    } else {
      const frame = opened.frame;
      pcdState = {
        name,
        stream: true,
        worker,
        meta: opened.meta,
        colorField: frame.colorField,
        frame: 0,
        playing: false,
        timer: null,
        buf: frame.buf,
        rgbBuf: frame.rgbBuf,
        count: frame.count,
        fieldRanges: {},
        framePending: false,
        wantFrame: null,
        lastFrameSeq: 0,
        filters: [],
      };
      accumulatePcdRanges(pcdState.fieldRanges, frame.ranges);
      if (metaCb) metaCb(pcdState.meta);
      pushPcdCloud();
      startPcdPlayback();
    }
    console.info('[pcd] load ok:', name,
      'points=' + pcdState.meta.points, 'frames=' + pcdState.meta.frameCount);
    return { ok: true, meta: pcdState.meta };
  }

  function seekPcd(index) {
    if (!pcdState) return false;
    const frames = pcdState.meta.frames;
    if (!frames || frames.length < 2) return false;
    const i = Number(index);
    if (!Number.isFinite(i)) return false;
    pcdState.frame = Math.max(0, Math.min(frames.length - 1, Math.floor(i)));
    pcdState.playing = true;
    if (pcdState.stream) requestPcdFrame(pcdState.frame);
    else pushPcdCloud();
    startPcdPlayback();
    return true;
  }

  function setPcdColorField(name) {
    if (!pcdState) return false;
    const field = String(name || '');
    const isRgb = field === 'rgb';
    if (isRgb ? !pcdState.meta.hasRgb : !pcdState.meta.fields.some((f) => f.name === field)) {
      return false;
    }
    pcdState.colorField = field;
    if (pcdState.stream) {
      const s = pcdState;
      pcdPost(s.worker, { type: 'interleave', colorField: field, filters: s.filters })
        .then((msg) => { if (pcdState === s) applyPcdStreamFrame(s, msg.frame, msg.id); })
        .catch((err) => console.warn('PCD color change failed:', err && err.message));
      return true;
    }
    const { buf, rgbBuf } = buildPcdBuffers();
    pcdState.buf = buf;
    pcdState.rgbBuf = rgbBuf;
    pushPcdCloud();
    return true;
  }

  function setPcdFilters(filters) {
    if (!pcdState) return false;
    const names = new Set(pcdState.meta.fields.map((f) => f.name));
    const list = [];
    if (Array.isArray(filters)) {
      for (const f of filters) {
        if (!f || typeof f !== 'object' || !names.has(f.field)) return false;
        const lo = Number(f.lo);
        const hi = Number(f.hi);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
        list.push({ field: f.field, lo: Math.min(lo, hi), hi: Math.max(lo, hi) });
      }
    }
    pcdState.filters = list;
    if (pcdState.stream) {
      const s = pcdState;
      pcdPost(s.worker, { type: 'interleave', colorField: s.colorField, filters: list })
        .then((msg) => { if (pcdState === s) applyPcdStreamFrame(s, msg.frame, msg.id); })
        .catch((err) => console.warn('PCD filter change failed:', err && err.message));
      return true;
    }
    pcdState.filtCache = null;
    pushPcdCloud();
    return true;
  }

  async function pcdPointDetail(index) {
    if (!pcdState) throw new Error('no PCD file loaded');
    if (pcdState.stream) {
      const s = pcdState;
      const msg = await pcdPost(s.worker, { type: 'detail', index });
      if (pcdState !== s) throw new Error('PCD file changed');
      const byName = new Map(s.meta.fields.map((f) => [f.name, f]));
      const rows = msg.detail.rows.map((r) => ({
        name: r.name,
        value: formatPcdValue(r.value, byName.get(r.name)),
      }));
      return { index: msg.detail.index, offset: msg.detail.index, rows, rgb: msg.detail.rgb };
    }
    const { meta, columns } = pcdState;
    const { index: frameIdx, start, count } = pcdFrameRange();
    const i = Math.floor(Number(index));
    if (!Number.isFinite(i) || i < 0 || i >= count) {
      throw new Error('point index out of range');
    }
    let gi = start + i;
    if (pcdState.filters.length > 0) {
      const f = pcdFilteredFrame(frameIdx, start, count);
      if (i >= f.keep.length) throw new Error('point index out of range');
      gi = start + f.keep[i];
    }
    // add the centering offset back: the detail panel shows FILE coordinates
    const ax = meta.axes;
    const axisOffset = { [ax.x]: 0, [ax.y]: 1, [ax.z]: 2 };
    const rows = meta.fields.map((f) => {
      let v = columns[f.name][gi];
      const oi = axisOffset[f.name];
      if (oi !== undefined) v += meta.center[oi];
      return { name: f.name, value: formatPcdValue(v, f) };
    });
    let rgb = null;
    if (meta.hasRgb && pcdState.rgb) {
      const r = pcdState.rgb[gi * 3] | 0;
      const g = pcdState.rgb[gi * 3 + 1] | 0;
      const b = pcdState.rgb[gi * 3 + 2] | 0;
      rgb = `rgb(${r}, ${g}, ${b})`;
    }
    return { index: i, offset: gi, rows, rgb };
  }

  // -------------------------------------------------------------------------
  // window.api: PCD subset + inert stream stubs
  // -------------------------------------------------------------------------
  let lastLang = window.i18n.getLang();

  window.api = {
    file: {
      // register the File and hand back its NAME: viewer.js / filedrop.js only
      // use the result as a string (extension checks, display), and pcd.load
      // resolves it back to the File through the registry.
      path: (f) => {
        if (f && f.name) {
          fileByName.set(f.name, f);
          return f.name;
        }
        return '';
      },
    },
    lang: {
      onChanged: (cb) => {
        // i18n.setLang dispatches 'lang-changed'; the callback itself calls
        // setLang again, so guard against the echo (only fire on real changes)
        document.addEventListener('lang-changed', () => {
          const lang = window.i18n.getLang();
          if (lang === lastLang) return;
          lastLang = lang;
          cb(lang);
        });
      },
      notify: () => {},
    },
    list: {
      get: async () => [],
      update: async () => true,
    },
    copyText: (text) => (navigator.clipboard
      ? navigator.clipboard.writeText(text)
      : Promise.reject(new Error('clipboard unavailable'))),
    viewer: {
      open: async () => true,
      onFrame: () => {},
      onImu: () => {},
      onSessions: () => {},
      onReplayCleared: () => {},
      togglePause: async () => false,
      toggleFullscreen: () => {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          document.documentElement.requestFullscreen().catch(() => {});
        }
        return Promise.resolve(true);
      },
      seek: async () => false,
      pointDetail: async () => { throw new Error('no stream in the web viewer'); },
      setColorField: async () => true,
      setFilters: async () => true,
      getFieldRanges: async () => null,
    },
    pcd: {
      load: (x) => loadPcdFile(x),
      seek: (i) => Promise.resolve(seekPcd(i)),
      pause: (p) => Promise.resolve(setPcdPaused(!!p)),
      setColorField: (n) => Promise.resolve(setPcdColorField(n)),
      setFilters: (f) => Promise.resolve(setPcdFilters(f)),
      pointDetail: (i) => pcdPointDetail(i),
      clear: () => { disposePcdSession(); return Promise.resolve(true); },
      onMeta: (cb) => { metaCb = cb; },
      onCloud: (cb) => { cloudCb = cb; },
      onLoadLog: () => {},
    },
    replay: {
      open: async () => { toast(window.i18n.getLang() === 'zh'
        ? '网页版仅支持 PCD 文件' : 'The web viewer only supports PCD files'); },
      onOpen: () => {},
    },
    calib: {
      open: async () => { toast(window.i18n.getLang() === 'zh'
        ? '多文件标定请使用标定页（calib/），把文件拖入那个页面'
        : 'For multi-file calibration open the calib page (calib/) and drop the files there'); },
    },
  };
})();