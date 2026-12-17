// Module worker entry for .inno_pc files: STREAMING per-frame decode, mirroring
// the pcd-web-worker.js protocol (open/frame/interleave/detail/close) so the
// api-shim stream path — playback, seek, filters, color fields, point detail —
// works unchanged.
//
// open does a single header-only index pass (scanInnoPc, ~100 ms per GB) and
// decodes ONLY frame 0; every later frame is decoded on demand from its byte
// range (decodeFrameFromStream, a few ms per frame). Memory holds the raw file
// bytes plus ONE decoded frame — not the whole recording's columns — so the
// old whole-file interleave buffer (and its ~134M-point / 2 GiB ArrayBuffer
// wall) is gone. The remaining limit is the file read itself: one ArrayBuffer
// of at most ~2046 MiB (Chrome V8 sandbox cap, measured on Chrome 148).
//
// Per-point fields: x/y/z/intensity plus the full SDK debug set (ring,
// timestamp, scan_id, scan_idx, facet, channel, in_roi, elongation,
// is_2nd_return, multi_return, firing, confidence_level, radius, h_angle,
// v_angle). Cheap here because only one frame is ever resident.
//
// NOTE: static import on purpose — dynamic import() inside module workers
// hangs in some Chrome builds (verified on 148 headless). The worker URL
// carries the index.html cache-bust query (?v=...), and so do the library
// imports below (same convention as pcap/pcap-worker.js: SimpleHTTP sends no
// Cache-Control and a hard reload does NOT bypass the cache for worker module
// imports). Bump every ?v= in the chain when seyond-parser changes.
'use strict';

import { scanInnoPc } from '../seyond-parser/index.js?v=3';
import { decodeFrameFromStream } from '../seyond-parser/pcap.js?v=3';

// Chrome allocates a single ArrayBuffer of at most 2046 MiB (2 GiB - 2 MiB,
// bisected on Chrome 148); File.arrayBuffer() needs exactly one such buffer.
const MAX_FILE_BYTES = 2046 * 1024 ** 2;
const MAX_FRAMES = 10000; // same cap as pcd.js

// meta.fields: drives the viewer's color / filter / point-detail UI generically.
const FIELDS = [
  { name: 'x', size: 4, type: 'F', decimals: 3 },
  { name: 'y', size: 4, type: 'F', decimals: 3 },
  { name: 'z', size: 4, type: 'F', decimals: 3 },
  { name: 'intensity', size: 4, type: 'F', decimals: 0 },
  { name: 'ring', size: 2, type: 'U', decimals: 0 },
  { name: 'timestamp', size: 8, type: 'F', decimals: 6 },
  { name: 'scan_id', size: 2, type: 'U', decimals: 0 },
  { name: 'scan_idx', size: 2, type: 'U', decimals: 0 },
  { name: 'facet', size: 1, type: 'U', decimals: 0 },
  { name: 'channel', size: 1, type: 'U', decimals: 0 },
  { name: 'in_roi', size: 1, type: 'U', decimals: 0 },
  { name: 'elongation', size: 1, type: 'U', decimals: 0 },
  { name: 'is_2nd_return', size: 1, type: 'U', decimals: 0 },
  { name: 'multi_return', size: 1, type: 'U', decimals: 0 },
  { name: 'firing', size: 1, type: 'U', decimals: 0 },
  { name: 'confidence_level', size: 1, type: 'U', decimals: 0 },
  { name: 'radius', size: 4, type: 'F', decimals: 3 },
  { name: 'h_angle', size: 4, type: 'F', decimals: 2 },
  { name: 'v_angle', size: 4, type: 'F', decimals: 2 },
];
const AXES = { x: 'x', y: 'y', z: 'z' };

function post(msg, transfers) {
  if (transfers && transfers.length > 0) self.postMessage(msg, transfers);
  else self.postMessage(msg);
}

let session = null; // { bytes, stream, current }

// One decoded frame -> named columns (x/y/z/intensity copied out of the
// stride-4 buffer; the attr arrays from PointSink.finish are exact-length).
function frameColumns(parsed) {
  const f = parsed.frames[0];
  if (!f || f.count === 0) throw new Error('inno_pc: frame decoded to zero points');
  const n = f.count;
  const p = f.points;
  const cx = new Float32Array(n);
  const cy = new Float32Array(n);
  const cz = new Float32Array(n);
  const ci = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    cx[i] = p[j];
    cy[i] = p[j + 1];
    cz[i] = p[j + 2];
    ci[i] = p[j + 3];
  }
  return { x: cx, y: cy, z: cz, intensity: ci, ...f.attrs };
}

// Per-field [min,max] of the decoded frame (seeds the viewer's running color
// range / filter defaults, accumulated across visited frames like PCD stream).
function computeRanges(cols, count) {
  const ranges = {};
  for (const name of Object.keys(cols)) {
    const col = cols[name];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < count; i++) {
      const v = col[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo)) { lo = 0; hi = 0; }
    ranges[name] = [lo, hi];
  }
  return ranges;
}

// Display filters: frame-local indices passing EVERY [lo,hi] (same semantics
// as pcd.js computeFilterKeep). null = no filtering.
function computeFilterKeep(cols, count, filters) {
  if (!filters || filters.length === 0) return null;
  const fs = filters.map((f) => ({ col: cols[f.field], lo: f.lo, hi: f.hi }));
  const keep = [];
  for (let i = 0; i < count; i++) {
    let ok = true;
    for (const f of fs) {
      const v = f.col ? f.col[i] : NaN;
      if (!(v >= f.lo && v <= f.hi)) { ok = false; break; }
    }
    if (ok) keep.push(i);
  }
  return Uint32Array.from(keep);
}

// Interleave [x,y,z,colorValue] for the viewer (one frame only — small).
function packageFrame(index, cols, count, ranges, colorField, filters) {
  const keep = computeFilterKeep(cols, count, filters);
  const outN = keep ? keep.length : count;
  const arr = new Float32Array(outN * 4);
  const cx = cols[AXES.x];
  const cy = cols[AXES.y];
  const cz = cols[AXES.z];
  const val = colorField && colorField !== 'rgb' ? cols[colorField] : null;
  for (let i = 0; i < outN; i++) {
    const si = keep ? keep[i] : i;
    const j = i * 4;
    arr[j] = cx[si];
    arr[j + 1] = cy[si];
    arr[j + 2] = cz[si];
    arr[j + 3] = val ? val[si] : 0;
  }
  return {
    frame: {
      index,
      count: outN,
      colorField,
      buf: new Uint8Array(arr.buffer),
      rgbBuf: null,
      keep,
      ranges,
    },
    transfers: [arr.buffer],
  };
}

function decodeFrame(index, colorField, filters) {
  if (!session) throw new Error('no inno_pc stream open');
  // maxPointsPerFrame: 0 — no decimation in streaming mode: a single frame is
  // small enough to show in full, and per-frame counts stay exact.
  const parsed = decodeFrameFromStream(session.bytes, session.stream, index, {
    returns: 'first',
    maxPointsPerFrame: 0,
  });
  const cols = frameColumns(parsed);
  const count = parsed.frames[0].count;
  const ranges = computeRanges(cols, count);
  const { frame, transfers } = packageFrame(index, cols, count, ranges, colorField, filters);
  session.current = { index, columns: cols, count, keep: frame.keep, ranges };
  return { frame, transfers };
}

// Re-interleave the cached frame after a color field / filter change.
function interleave(colorField, filters) {
  if (!session || !session.current) throw new Error('no frame decoded yet');
  const cur = session.current;
  const { frame, transfers } = packageFrame(cur.index, cur.columns, cur.count, cur.ranges, colorField, filters);
  cur.keep = frame.keep;
  return { frame, transfers };
}

// Point detail of the shown frame: the viewer indexes the COMPACTED frame,
// map back through keep first (same contract as PcdStream.detail).
function detail(index) {
  if (!session || !session.current) throw new Error('no frame decoded yet');
  const cur = session.current;
  const i = Math.floor(Number(index));
  const shown = cur.keep ? cur.keep.length : cur.count;
  if (!Number.isFinite(i) || i < 0 || i >= shown) {
    throw new Error('point index out of range');
  }
  const gi = cur.keep ? cur.keep[i] : i;
  const rows = FIELDS.map((f) => ({ name: f.name, value: cur.columns[f.name][gi] }));
  return { index: gi, rows, rgb: null };
}

function buildMeta(fileName, stream, firstCols, firstCount) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const cx = firstCols.x, cy = firstCols.y, cz = firstCols.z;
  for (let i = 0; i < firstCount; i++) {
    if (cx[i] < minX) minX = cx[i];
    if (cx[i] > maxX) maxX = cx[i];
    if (cy[i] < minY) minY = cy[i];
    if (cy[i] > maxY) maxY = cy[i];
    if (cz[i] < minZ) minZ = cz[i];
    if (cz[i] > maxZ) maxZ = cz[i];
  }
  return {
    fileName,
    lidarName: stream.lidarName, // shown next to the file name in the HUD
    // Whole-file point totals are unknown without decoding every frame; the
    // viewer only reads them for the decimation HUD (step > 1), which never
    // triggers in streaming mode (no decimation). Per-frame counts fill in as
    // frames are decoded.
    points: 0,
    sourcePoints: 0,
    step: 1,
    hasRgb: false,
    axes: AXES,
    fields: FIELDS,
    center: [0, 0, 0], // raw sensor-origin coordinates, same as pcd.js
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }, // frame 0 only
    frameCount: stream.frames.length,
    frames: stream.frames.map((f) => ({
      id: f.index, start: f.start, count: 0, step: 1, sourceCount: 0,
      timestamp: f.timestamp,
    })),
    frameTooMany: false,
    fieldRanges: null, // accumulated per visited frame by api-shim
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
        if (file.size > MAX_FILE_BYTES) {
          throw new Error(
            `inno_pc file is too large (${(file.size / 1024 ** 3).toFixed(2)} GiB). ` +
            'The browser reads a file into a single ArrayBuffer (limit ~2046 MiB). ' +
            'Trim the recording, or use the Lidar Data Parser page for per-frame export.');
        }
        let ab;
        try {
          ab = await file.arrayBuffer();
        } catch (err) {
          throw new Error(
            'failed to read the file into memory (browser ArrayBuffer limit ~2046 MiB): ' +
            (err && err.message ? err.message : String(err)));
        }
        const bytes = new Uint8Array(ab);
        const { stream } = scanInnoPc(bytes);
        if (stream.needsAngleTable && !stream.hasAngleTable) {
          throw new Error(
            `inno_pc: missing angle hv table for ${stream.lidarName} (type ${stream.model.tableType}); ` +
            'this recording has no built-in table — decode it on the Lidar Data Parser page with an external table file');
        }
        if (stream.frames.length === 0) throw new Error('inno_pc: no frames found');
        if (stream.framesTruncated || stream.frames.length > MAX_FRAMES) {
          throw new Error(`inno_pc: too many frames (> ${MAX_FRAMES})`);
        }
        session = { bytes, stream, current: null };
        const { frame, transfers } = decodeFrame(0, 'intensity', null);
        const meta = buildMeta(file.name, stream, session.current.columns, session.current.count);
        post({ id, ok: true, mode: 'stream', meta, frame }, transfers);
        break;
      }
      case 'frame': {
        const { frame, transfers } = decodeFrame(msg.index, msg.colorField, msg.filters);
        post({ id, ok: true, mode: 'frame', frame }, transfers);
        break;
      }
      case 'interleave': {
        const { frame, transfers } = interleave(msg.colorField, msg.filters);
        post({ id, ok: true, mode: 'interleave', frame }, transfers);
        break;
      }
      case 'detail': {
        post({ id, ok: true, mode: 'detail', detail: detail(msg.index) });
        break;
      }
      case 'close': {
        session = null;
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