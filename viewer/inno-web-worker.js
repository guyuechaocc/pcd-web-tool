// Module worker entry for .inno_pc files: parses with seyond-parser (ES module,
// ../seyond-parser/) and emits the SAME 'full' result shape as pcd.js
// (meta + centered columns + transfers), so api-shim's static-PCD path —
// playback, seek, filters, color fields, point detail — works unchanged.
//
// Unlike pcd-web-worker.js (classic worker + importScripts + CJS shims), this
// one is a module worker: seyond-parser is a zero-dependency ES module and
// needs no shims at all.
//
// Message protocol: subset of pcd-web-worker.js (open / close). 'full' mode
// keeps every frame in the main thread's columns, exactly like a multi-frame
// PCD that fits in memory.
'use strict';

// NOTE: static import on purpose — dynamic import() inside module workers
// hangs in some Chrome builds (verified on 148 headless). The worker URL
// itself carries the index.html cache-bust query (?v=...); the library files
// revalidate through normal HTTP caching.
import { parseInnoPc } from '../seyond-parser/index.js';

const MAX_FILE_BYTES = 2 * 1024 ** 3; // same cap as pcd.js
const MAX_FRAMES = 10000;             // same cap as pcd.js

function post(msg, transfers) {
  if (transfers && transfers.length > 0) self.postMessage(msg, transfers);
  else self.postMessage(msg);
}

// Build pcd.js-shaped { meta, columns, rgb, transfers } from parseInnoPc output.
// x/y/z are centered on the whole-file bounding-box center BEFORE storing as
// float32 (same rationale as pcd.js: keep sub-cm precision for far-away clouds);
// meta.center is the applied offset, added back only in the point-detail panel.
function buildResult(file, parsed) {
  const frames = parsed.frames;
  let total = 0;
  let sourceTotal = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const f of frames) {
    total += f.count;
    sourceTotal += f.sourceCount;
    const p = f.points;
    for (let i = 0; i < f.count; i++) {
      const j = i * 4;
      const x = p[j], y = p[j + 1], z = p[j + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (total === 0) throw new Error('inno_pc: no points decoded');
  const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];

  const cx = new Float32Array(total);
  const cy = new Float32Array(total);
  const cz = new Float32Array(total);
  const ci = new Float32Array(total);
  const frameMeta = [];
  let off = 0;
  let maxStep = 1;
  for (const f of frames) {
    const p = f.points;
    for (let i = 0; i < f.count; i++) {
      const j = i * 4;
      const g = off + i;
      cx[g] = p[j] - center[0];
      cy[g] = p[j + 1] - center[1];
      cz[g] = p[j + 2] - center[2];
      ci[g] = p[j + 3];
    }
    const step = f.sampled ? Math.max(1, Math.ceil(f.sourceCount / f.count)) : 1;
    if (step > maxStep) maxStep = step;
    frameMeta.push({ id: f.index, start: off, count: f.count, step, sourceCount: f.sourceCount });
    off += f.count;
  }
  const columns = { x: cx, y: cy, z: cz, intensity: ci };

  // whole-file per-field [min,max] over the CENTERED columns (color ramp
  // normalization + filter panel defaults, same as pcd.js)
  const fieldRanges = {};
  for (const name of Object.keys(columns)) {
    const src = columns[name];
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < total; i++) {
      const v = src[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    fieldRanges[name] = [lo, hi];
  }

  // >MAX_FRAMES: collapse to a single cloud (pcd.js scanner.tooMany behavior)
  const tooMany = frameMeta.length > MAX_FRAMES;
  const multi = frameMeta.length >= 2 && !tooMany;

  return {
    meta: {
      fileName: file.name,
      lidarName: parsed.lidarName, // extra: shown next to the file name in the HUD
      points: total,
      sourcePoints: sourceTotal,
      step: maxStep,
      hasRgb: false,
      axes: { x: 'x', y: 'y', z: 'z' },
      fields: [
        { name: 'x', size: 4, type: 'F', decimals: 3 },
        { name: 'y', size: 4, type: 'F', decimals: 3 },
        { name: 'z', size: 4, type: 'F', decimals: 3 },
        { name: 'intensity', size: 4, type: 'F', decimals: 0 },
      ],
      center,
      bounds: {
        min: [minX - center[0], minY - center[1], minZ - center[2]],
        max: [maxX - center[0], maxY - center[1], maxZ - center[2]],
      },
      frameCount: multi ? frameMeta.length : 1,
      frames: multi ? frameMeta : null,
      frameTooMany: tooMany,
      fieldRanges,
    },
    columns,
    rgb: null,
    transfers: [cx.buffer, cy.buffer, cz.buffer, ci.buffer],
  };
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || typeof msg !== 'object') return;
  const id = msg.id;
  try {
    switch (msg.type) {
      case 'open': {
        const file = msg.file;
        if (!file || typeof file.arrayBuffer !== 'function') {
          throw new Error('open: expected a File object');
        }
        const ab = await file.arrayBuffer();
        if (ab.byteLength > MAX_FILE_BYTES) {
          throw new Error(`inno_pc file is too large (${(ab.byteLength / 1024 ** 3).toFixed(2)} GB)`);
        }
        // right-hand X-forward Y-left Z-up matches the viewer's Z-up convention;
        // NPS correction on by default (SDK-identical output)
        const parsed = parseInnoPc(ab, { returns: 'first' });
        const result = buildResult(file, parsed);
        post({ id, ok: true, mode: 'full', result }, result.transfers);
        break;
      }
      case 'close': {
        self.close();
        break;
      }
      default:
        break;
    }
  } catch (err) {
    post({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};