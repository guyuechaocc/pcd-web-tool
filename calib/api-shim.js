// Browser-side "main process" for the static calibration page.
//
// calib.js is reused UNMODIFIED from src/renderer: every external dependency
// it has goes through window.api. This shim implements the calibration subset
// of that API (a port of the calib:* IPC handlers + loadCalibPaths in
// src/main.js) on top of a Web Worker running the unmodified pcd.js parser.
//
// Differences from the Electron main process (all deliberate):
//   - files arrive as File objects (drag & drop / file picker), not OS paths.
//     api.file.path(f) registers the File and returns its NAME, so the
//     string-based logic in calib.js keeps working.
//   - parsing is FULL (readPcdFile), like the desktop calib window: all frames
//     of a file are overlaid, no streaming session.
//   - saveResult downloads through a Blob instead of a native save dialog.
//   - capture() is an inert stub ({none:true}): there is no lidar on the web;
//     the button itself is hidden by web.css.
//   - no log panel / window lifecycle: the page IS the session.
'use strict';
(function () {
  // -------------------------------------------------------------------------
  // dropped-file registry: name -> File (latest wins on a name collision)
  // -------------------------------------------------------------------------
  const fileByName = new Map();

  // -------------------------------------------------------------------------
  // calibration state (port of src/main.js "IPC: calibration")
  // -------------------------------------------------------------------------
  const CALIB_COLORS = ['#4ea3ff', '#ffb020', '#2dd4a8', '#e5534b',
                        '#a78bfa', '#f472b6', '#22d3ee', '#a3e635'];
  const CALIB_MAX_CLOUDS = 8;
  const CALIB_MAX_TOTAL_POINTS = 20000000;

  let calibClouds = [];      // { id, path, fileName, meta, color }
  let calibOrigin = null;    // first cloud's center ([0,0,0]) = shared display origin
  let calibSeq = 1;
  let calibQueue = Promise.resolve();   // serial: never two parsers at once

  let cloudCb = null;
  let removedCb = null;
  let statusCb = null;

  function sendStatus(m) { if (statusCb) statusCb(m); }
  function sendCloud(payload, buf) { if (cloudCb) cloudCb(payload, buf); }

  // -------------------------------------------------------------------------
  // worker: one full parse per file, terminated right after the result
  // -------------------------------------------------------------------------
  function parseInWorker(file) {
    return new Promise((resolve, reject) => {
      // forward the index.html cache-bust query (?v=content hash) so the
      // worker and its importScripts('pcd.js') are re-fetched after an update
      // instead of running heuristic-cached stale code
      const tag = document.querySelector('script[src^="calib.js"]');
      const qi = tag ? tag.src.indexOf('?') : -1;
      const vq = qi >= 0 ? tag.src.slice(qi) : '';
      let worker;
      try {
        worker = new Worker(new URL('pcd-web-worker.js' + vq, document.baseURI).href);
      } catch (e) { reject(e); return; }
      const done = (fn, arg) => { worker.terminate(); fn(arg); };
      worker.onmessage = (e) => {
        const msg = e.data;
        if (!msg || msg.id !== 1) return;
        if (msg.ok) done(resolve, msg.result);
        else done(reject, new Error(msg.error || 'PCD worker failed'));
      };
      worker.onerror = (e) => done(reject, new Error(e.message || 'PCD worker error'));
      worker.onmessageerror = () => done(reject, new Error('PCD worker message clone failed'));
      try {
        worker.postMessage({ type: 'parse', id: 1, file });
      } catch (e) {
        done(reject, e);
      }
    });
  }

  // [x,y,z,0] interleaved Float32 (port of buildInterleavedPositions with no
  // value field - calib.js builds a Float32Array view over buf.buffer)
  function buildInterleavedPositions(meta, columns) {
    const n = meta.points;
    const ax = meta.axes;
    const cx = columns[ax.x];
    const cy = columns[ax.y];
    const cz = columns[ax.z];
    const f32 = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      f32[j] = cx[i];
      f32[j + 1] = cy[i];
      f32[j + 2] = cz[i];
      f32[j + 3] = 0;
    }
    return f32;
  }

  // -------------------------------------------------------------------------
  // loadPaths: port of loadCalibPaths (serial queue wrapper below)
  // -------------------------------------------------------------------------
  async function loadPaths(paths) {
    const added = [];
    let failed = 0;
    for (const raw of paths || []) {
      const p = String(raw || '');
      const file = p.split(/[\\/]/).pop() || '?';
      if (!p || !p.toLowerCase().endsWith('.pcd')) {
        failed++;
        sendStatus({ phase: 'fail', file, error: 'not a .pcd file' });
        continue;
      }
      if (calibClouds.length >= CALIB_MAX_CLOUDS) {
        failed++;
        sendStatus({ phase: 'fail', file, error: 'too many clouds' });
        break;
      }
      try {
        sendStatus({ phase: 'start', file });
        const f = fileByName.get(p);
        if (!f) throw new Error('file not registered: ' + p);
        const { meta, columns } = await parseInWorker(f);
        let total = meta.points;
        for (const c of calibClouds) total += c.meta.points;
        if (total > CALIB_MAX_TOTAL_POINTS) {
          throw new Error('total point budget exceeded');
        }

        if (!calibOrigin) calibOrigin = meta.center.slice();
        const color = CALIB_COLORS[calibClouds.length % CALIB_COLORS.length];
        const buf = buildInterleavedPositions(meta, columns);
        const cloud = { id: `c${calibSeq++}`, path: p, fileName: file, meta, color };
        calibClouds.push(cloud);

        // payload fields identical to the desktop `calib-cloud` IPC message
        sendCloud({
          id: cloud.id,
          fileName: file,
          color,
          points: meta.points,
          sourcePoints: meta.sourcePoints,
          step: meta.step,
          center: meta.center,
          offset: [meta.center[0] - calibOrigin[0],
                   meta.center[1] - calibOrigin[1],
                   meta.center[2] - calibOrigin[2]],
          origin: calibOrigin.slice(),
          bounds: meta.bounds,
          frameCount: meta.frameCount,
        }, buf);
        added.push(cloud.id);
      } catch (e) {
        failed++;
        const error = e && e.message ? e.message : String(e);
        sendStatus({ phase: 'fail', file, error });
      }
    }
    sendStatus({ phase: 'done', added, failed });
    return added;
  }

  function queueLoad(paths) {
    const run = calibQueue.then(() => loadPaths(paths));
    calibQueue = run.catch(() => {});
    return run;
  }

  // -------------------------------------------------------------------------
  // window.api: calibration subset + the few shared entries calib.js uses
  // -------------------------------------------------------------------------
  let lastLang = window.i18n.getLang();

  window.api = {
    file: {
      // register the File and hand back its NAME (same contract as the viewer
      // shim): calib.js only uses the result as a string, addPaths resolves it
      // back to the File through the registry.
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
    copyText: (text) => (navigator.clipboard
      ? navigator.clipboard.writeText(text)
      : Promise.reject(new Error('clipboard unavailable'))),
    viewer: {
      toggleFullscreen: () => {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          document.documentElement.requestFullscreen().catch(() => {});
        }
        return Promise.resolve(true);
      },
    },
    calib: {
      addPaths: (paths) => {
        if (!Array.isArray(paths) || paths.length === 0) return Promise.resolve([]);
        return queueLoad(paths);
      },
      // the desktop opens a native multi-select dialog; the web builds a
      // hidden <input type=file multiple> and feeds the picked Files through
      // the same registry + queue as a drop
      addFiles: () => new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.pcd';
        input.multiple = true;
        input.style.display = 'none';
        document.body.appendChild(input);
        let settled = false;
        const finish = (ids) => {
          if (settled) return;
          settled = true;
          input.remove();
          resolve(ids);
        };
        input.addEventListener('change', () => {
          const names = [];
          for (const f of input.files || []) {
            if (!/\.pcd$/i.test(f.name)) continue;
            fileByName.set(f.name, f);
            names.push(f.name);
          }
          if (names.length === 0) { finish([]); return; }
          queueLoad(names).then(finish, () => finish([]));
        });
        // cancel: no change event fires in some browsers; focus return is the
        // best-effort signal (a late change still loads, guarded by `settled`)
        window.addEventListener('focus', () => {
          setTimeout(() => { if (!input.files || input.files.length === 0) finish([]); }, 500);
        }, { once: true });
        input.click();
      }),
      remove: async (id) => {
        calibClouds = calibClouds.filter((c) => c.id !== id);
        return calibClouds.length;
      },
      // no lidar on the web: report "none reachable" (button hidden by CSS)
      capture: async () => ({ none: true }),
      // desktop: native save dialog + fs.writeFileSync. Web: Blob download;
      // return the file name so calib.js can show "saved to <name>"
      saveResult: async (defaultName, filters, text) => {
        const name = defaultName || 'calibration.txt';
        const blob = new Blob([String(text)], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        return name;
      },
      onCloud: (cb) => { cloudCb = cb; },
      onCloudRemoved: (cb) => { removedCb = cb; },
      onStatus: (cb) => { statusCb = cb; },
    },
  };
})();