// PCD reader: header + DATA ascii|binary. No PCL, no third-party library.
//
// The PCD header is self-describing (FIELDS/SIZE/TYPE/COUNT give every field's
// byte offset), so ANY point layout - x y z intensity ring time rgb ... - can
// be decoded into per-field Float32 columns without knowing the structure in
// advance. This module runs inside the pcd worker thread (see pcd-worker.js):
// readPcdFile() is synchronous on purpose, the worker keeps the main process
// responsive during a multi-second parse.
//
// Not supported: DATA binary_compressed (PCL's LZF container). It is detected
// and reported with a conversion hint instead of being decoded silently wrong.
//
// Output (all columns share the same point order after NaN filtering):
//   { meta: { fileName, points, sourcePoints, step, hasRgb,
//             fields: [{ name, size, type, decimals }], center, bounds,
//             frameCount, frames: [{ id, start, count, step, sourceCount }]|null,
//             fieldRanges: { <field>: [min,max] } },
//     columns: { <field>: Float32Array },   // incl. x/y/z, already centered
//     rgb: Float32Array|null,               // 3 floats per point, 0..255
//     transfers: ArrayBuffer[] }            // postMessage transfer list
//
// x/y/z are centered on the bounding-box center before being stored as
// Float32: geo-referenced clouds (UTM easting ~1e5 m) would otherwise lose
// everything below ~1 cm in float32. `meta.center` is the applied offset.
// Rendering, framing and picking work in those centered coordinates; only the
// point detail readout (main.js `pcd:pointDetail`) adds the offset back, so the
// user always sees the coordinates as written in the file.
//
// A `frame_id` field whose value CHANGES along the point order means the file
// holds several frames (one point cloud per value). The points are split into
// CONSECUTIVE runs - a repeated id after another one starts a new frame, so the
// file order is preserved and no point is ever moved. A single distinct value
// (or no frame_id at all) means a static, single-frame cloud.
//
// Decimation is PER FRAME (see MAX_FRAME_POINTS): a long multi-frame recording
// keeps every frame's density instead of being thinned by file length. That
// needs the frame runs before the points are decoded, so a multi-frame file
// whose total exceeds the per-frame budget gets a cheap frame_id-only pass
// first; each frame is then sampled from its own start index (frame-aligned, so
// short frames are not wiped out by a global step). MAX_TOTAL_POINTS is the
// memory backstop of this WHOLE-FILE path: once the per-frame plans still add
// up above it, every frame gets the same extra factor. The viewer's streaming
// replay (openPcdStream, one frame in memory at a time) does not need it.

const fs = require('node:fs');
const path = require('node:path');

// Per-frame point budget: a frame above this is uniformly decimated (1/N). A
// static cloud (no frame_id) is treated as one frame, so it uses the same cap.
const MAX_FRAME_POINTS = 800000;
// Hard cap on the total retained points across all frames: one Float32 column
// per field, so 20M points / 10 fields is ~800 MB at peak. When the per-frame
// plans exceed this, every frame is decimated by the same extra factor.
const MAX_TOTAL_POINTS = 20000000;
// Frame-id jitter (e.g. one unique id per point) must not explode the frame
// list: above this many runs the file is shown as a single static cloud.
const MAX_FRAMES = 10000;
// Node Buffers cap out around 2 GiB; refuse earlier with a readable message.
const MAX_FILE_BYTES = 2 * 1024 ** 3;
// A real PCD header is a few hundred bytes; 16 MB is a hard safety stop.
const HEAD_LIMIT = 16 * 1024 * 1024;
const HEAD_CHUNK = 64 * 1024;
const ASCII_CHUNK = 8 * 1024 * 1024;

function splitList(s) {
  return String(s == null ? '' : s).trim().split(/\s+/).filter(Boolean);
}

// Read header lines until DATA is found, and return the byte offset where the
// data section starts. Only complete lines are parsed, so a chunk boundary in
// the middle of a line is handled by keeping the tail for the next read.
function readHeader(fd, fileSize) {
  const header = {};
  let text = '';
  let base = 0;   // file offset of text[0]
  let scan = 0;   // index in text of the next unparsed line
  let pos = 0;    // bytes read so far (also the offset of the next read)

  while (pos < fileSize && pos < HEAD_LIMIT) {
    const len = Math.min(HEAD_CHUNK, fileSize - pos);
    const chunk = Buffer.allocUnsafe(len);
    fs.readSync(fd, chunk, 0, len, pos);
    pos += len;
    text += chunk.toString('latin1');

    let nl;
    while ((nl = text.indexOf('\n', scan)) >= 0) {
      const line = text.slice(scan, nl).replace(/\r$/, '');
      scan = nl + 1;
      const m = /^\s*([A-Za-z_]+)\s*(.*)$/.exec(line);
      if (!m) continue;   // blank line or '#' comment
      const key = m[1].toUpperCase();
      const value = m[2].trim();
      if (key === 'DATA') {
        return { header, dataKind: value.toLowerCase(), dataOffset: base + scan };
      }
      header[key] = value;
    }

    // drop the consumed prefix, keep the possibly incomplete tail
    text = text.slice(scan);
    base += scan;
    scan = 0;
  }
  throw new Error('PCD header not found (no DATA line)');
}

function buildLayout(header) {
  const names = splitList(header.FIELDS);
  if (names.length === 0) throw new Error('PCD header has no FIELDS');
  const sizes = splitList(header.SIZE).map(Number);
  const types = splitList(header.TYPE).map((t) => t.toUpperCase());
  const counts = header.COUNT ? splitList(header.COUNT).map(Number) : names.map(() => 1);
  if (sizes.length !== names.length || types.length !== names.length ||
      counts.length !== names.length) {
    throw new Error('PCD header: FIELDS/SIZE/TYPE/COUNT length mismatch');
  }

  let stride = 0;
  const fields = names.map((name, i) => {
    const f = { name, size: sizes[i], type: types[i], count: counts[i], offset: stride };
    if (![1, 2, 4, 8].includes(f.size)) {
      throw new Error(`PCD field '${name}': unsupported SIZE ${f.size}`);
    }
    if (!['F', 'I', 'U'].includes(f.type)) {
      throw new Error(`PCD field '${name}': unsupported TYPE ${f.type}`);
    }
    if (!Number.isFinite(f.count) || f.count < 1) {
      throw new Error(`PCD field '${name}': invalid COUNT ${f.count}`);
    }
    stride += f.size * f.count;
    return f;
  });

  const width = Number(header.WIDTH) || 0;
  const height = Number(header.HEIGHT) || 0;
  let points = header.POINTS !== undefined ? Number(header.POINTS) : 0;
  if (!Number.isFinite(points) || points < 0) points = 0;
  if (points === 0) points = width * height;
  if (!points) throw new Error('PCD header has no POINTS/WIDTH/HEIGHT');

  const byName = new Map(fields.map((f) => [f.name.toLowerCase(), f]));
  for (const axis of ['x', 'y', 'z']) {
    const f = byName.get(axis);
    if (!f) throw new Error(`PCD has no '${axis}' field; cannot render it as a point cloud`);
    if (f.count !== 1) throw new Error(`PCD field '${axis}' has COUNT ${f.count}; expected 1`);
    if (f.type !== 'F') throw new Error(`PCD field '${axis}' is not FLOAT; cannot render it`);
  }

  // Flatten COUNT>1 fields into one column per element, so coloring/picking can
  // address every scalar. '_'-prefixed fields are PCL padding: parsed (to keep
  // the stride right) but never exposed.
  const elements = [];
  for (const f of fields) {
    const skip = f.name.startsWith('_');
    const isRgb = f.count === 1 && f.size === 4 && /^rgba?$/i.test(f.name);
    const isAxis = /^[xyz]$/i.test(f.name);
    // frame_id drives multi-frame replay; matched loosely so frameId/frame_ID
    // work too. It stays a regular column for coloring/picking.
    const isFrame = f.count === 1 && !skip && !isRgb && /^frame_?id$/i.test(f.name);
    if (f.count === 1) {
      elements.push({ col: f.name, offset: f.offset, type: f.type, size: f.size, isRgb, skip, isAxis, isFrame });
    } else {
      for (let c = 0; c < f.count; c++) {
        elements.push({
          col: `${f.name}[${c}]`, offset: f.offset + c * f.size,
          type: f.type, size: f.size, isRgb: false, skip, isAxis: false, isFrame: false,
        });
      }
    }
  }

  const frameElement = elements.find((e) => e.isFrame) || null;
  return { fields, elements, stride, points, width, height, frameElement };
}

function makeReader(e) {
  const off = e.offset;
  if (e.type === 'F') {
    return e.size === 8
      ? (buf, base) => buf.readDoubleLE(base + off)
      : (buf, base) => buf.readFloatLE(base + off);
  }
  if (e.type === 'U') {
    if (e.size === 1) return (buf, base) => buf.readUInt8(base + off);
    if (e.size === 2) return (buf, base) => buf.readUInt16LE(base + off);
    if (e.size === 4) return (buf, base) => buf.readUInt32LE(base + off);
    return (buf, base) => Number(buf.readBigUInt64LE(base + off));
  }
  if (e.size === 1) return (buf, base) => buf.readInt8(base + off);
  if (e.size === 2) return (buf, base) => buf.readInt16LE(base + off);
  if (e.size === 4) return (buf, base) => buf.readInt32LE(base + off);
  return (buf, base) => Number(buf.readBigInt64LE(base + off));
}

// Shared scratch used to reinterpret an ASCII rgb number as packed 0xRRGGBB.
const scratchF32 = new Float32Array(1);
const scratchU32 = new Uint32Array(scratchF32.buffer);

function rgbBitsFromAscii(value, type) {
  if (type === 'F') {
    scratchF32[0] = value;
    return scratchU32[0];
  }
  return Number(value) >>> 0;
}

function colsFor(layout, capacity, withFrameVals = true) {
  const cols = {};
  for (const e of layout.elements) {
    if (e.skip || e.isRgb) continue;   // rgb has its own packed 3-channel buffer
    // axes are decoded as float64 so a geo-referenced cloud (UTM easting ~1e5 m)
    // is centered BEFORE it is squeezed into float32 (see finalize)
    cols[e.col] = e.isAxis ? new Float64Array(capacity) : new Float32Array(capacity);
  }
  const rgbElement = layout.elements.find((e) => e.isRgb && !e.skip) || null;
  const rgb = rgbElement ? new Float32Array(capacity * 3) : null;
  // frame ids are grouped in float64: uint32 ids above 2^24 would collide if
  // they went through the float32 display column
  const frameVals = withFrameVals && layout.frameElement ? new Float64Array(capacity) : null;
  return { cols, rgb, rgbElement, frameVals };
}

function axisColumnNames(layout) {
  const names = {};
  for (const e of layout.elements) {
    if (e.isAxis && !e.skip) names[e.col.toLowerCase()] = e.col;
  }
  return names;
}

// Accumulates frame_id runs during the cheap pre-pass. It mirrors buildFrames()
// on purpose: NaN never equals itself, so it becomes its own key and a value
// that repeats after a different one starts a new run.
function makeRunScanner() {
  const runs = [];
  let index = 0;
  let start = 0;
  let lastKey = null;
  let tooMany = false;
  return {
    push(value) {
      const key = Number.isNaN(value) ? 'nan' : value;
      if (index === 0) {
        lastKey = key;
      } else if (key !== lastKey) {
        runs.push({ start, count: index - start });
        start = index;
        lastKey = key;
        if (runs.length > MAX_FRAMES) tooMany = true;
      }
      index++;
    },
    get tooMany() { return tooMany; },
    finish() {
      if (tooMany || index === 0) return null;
      runs.push({ start, count: index - start });
      if (runs.length < 2 || runs.length > MAX_FRAMES) return null;
      return runs;
    },
  };
}

// Frame_id-only pass over a binary data buffer (the caller already has it in
// memory). Returns null when the file cannot be treated as a useful frame list.
function scanBinaryRuns(buf, dataOffset, layout) {
  const element = layout.frameElement;
  if (!element) return null;
  const { points, stride } = layout;
  if (dataOffset + points * stride > buf.length) return null;   // decodeBinary reports it
  const read = makeReader(element);
  const scanner = makeRunScanner();
  for (let i = 0; i < points; i++) {
    scanner.push(read(buf, dataOffset + i * stride));
    if (scanner.tooMany) return null;
  }
  return scanner.finish();
}

// Frame_id-only pass over an ASCII PCD. Line accounting must match decodeAscii:
// blank lines are not points, short rows still consume a point index and their
// frame id reads as NaN.
function scanAsciiRuns(fd, fileSize, dataOffset, layout) {
  const element = layout.frameElement;
  if (!element) return null;
  const tokenIndex = layout.elements.indexOf(element);
  if (tokenIndex < 0) return null;
  const expected = layout.elements.length;
  const scanner = makeRunScanner();
  let text = '';
  let scan = 0;
  let pos = dataOffset;

  const consumeLine = (line) => {
    const trimmed = line.trim();
    if (trimmed === '') return;
    const toks = trimmed.split(/\s+/);
    scanner.push(toks.length < expected ? NaN : Number(toks[tokenIndex]));
  };

  while (pos < fileSize) {
    const len = Math.min(ASCII_CHUNK, fileSize - pos);
    const chunk = Buffer.allocUnsafe(len);
    fs.readSync(fd, chunk, 0, len, pos);
    pos += len;
    text += chunk.toString('latin1');
    let nl;
    while ((nl = text.indexOf('\n', scan)) >= 0) {
      consumeLine(text.slice(scan, nl));
      scan = nl + 1;
      if (scanner.tooMany) return null;
    }
    text = text.slice(scan);
    scan = 0;
  }
  if (text.length > 0) consumeLine(text);
  return scanner.finish();
}

// Build the decimation plan: a step per frame when the runs are known, otherwise
// one global step (static cloud, or too many runs to be a useful replay).
// `capacity` is the exact number of retained points, so the decode buffers do
// not get sized by the old file-wide formula.
function planSampling(layout, runs) {
  if (!runs) {
    const step = Math.max(1, Math.ceil(layout.points / MAX_FRAME_POINTS));
    return {
      runs: null,
      step,
      capacity: Math.ceil(layout.points / step) + 1,
    };
  }

  const planned = runs.map((r) => ({
    start: r.start,
    count: r.count,
    step: Math.max(1, Math.ceil(r.count / MAX_FRAME_POINTS)),
  }));
  const retained = () => planned.reduce(
    (n, r) => n + Math.max(1, Math.ceil(r.count / r.step)), 0);

  let total = retained();
  let totalStep = 1;
  if (total > MAX_TOTAL_POINTS) {
    totalStep = Math.ceil(total / MAX_TOTAL_POINTS);
    for (const r of planned) r.step *= totalStep;
    total = retained();
  }

  let step = 1;
  for (const r of planned) if (r.step > step) step = r.step;
  return { runs: planned, step, capacity: total + planned.length + 1 };
}

function decodeBinary(buf, dataOffset, layout, sampling) {
  const { cols, rgb, frameVals } =
    colsFor(layout, sampling.capacity, !sampling.noFrameVals);
  const axisNames = axisColumnNames(layout);
  const xCol = cols[axisNames.x];
  const yCol = cols[axisNames.y];
  const zCol = cols[axisNames.z];
  const others = [];
  const axisReaders = {};
  let rgbRead = null;
  const frameRead = layout.frameElement ? makeReader(layout.frameElement) : null;
  for (const e of layout.elements) {
    if (e.skip) continue;
    if (e.isRgb) { rgbRead = makeReader({ ...e, type: 'U', size: 4 }); continue; }
    if (e.isAxis) { axisReaders[e.col.toLowerCase()] = makeReader(e); continue; }
    others.push({ col: e.col, read: makeReader(e) });
  }

  const { points, stride } = layout;
  const need = dataOffset + points * stride;
  if (need > buf.length) {
    throw new Error(
      `PCD binary data truncated: header declares ${points} points ` +
      `(${points * stride} bytes), file holds ${Math.max(0, buf.length - dataOffset)}`);
  }

  const rx = axisReaders.x;
  const ry = axisReaders.y;
  const rz = axisReaders.z;
  const frameSteps = [];   // one entry per frame that produced at least one point
  let m = 0;

  const readAt = (i) => {
    const base = dataOffset + i * stride;
    const x = rx(buf, base);
    const y = ry(buf, base);
    const z = rz(buf, base);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;  // organized-cloud hole
    if (m >= sampling.capacity) return;   // defensive
    xCol[m] = x;
    yCol[m] = y;
    zCol[m] = z;
    for (const o of others) cols[o.col][m] = o.read(buf, base);
    if (frameVals) frameVals[m] = frameRead(buf, base);
    if (rgb) {
      const bits = rgbRead(buf, base);
      rgb[m * 3] = (bits >> 16) & 0xff;
      rgb[m * 3 + 1] = (bits >> 8) & 0xff;
      rgb[m * 3 + 2] = bits & 0xff;
    }
    m++;
  };

  if (sampling.runs) {
    // frame-aligned sampling: every frame starts over at its own index
    for (const run of sampling.runs) {
      const mStart = m;
      const end = run.start + run.count;
      for (let i = run.start; i < end; i += run.step) readAt(i);
      if (m > mStart) frameSteps.push({ mStart, step: run.step, sourceCount: run.count });
    }
  } else {
    for (let i = 0; i < points; i += sampling.step) readAt(i);
  }
  return { cols, rgb, frameVals, count: m, frameSteps };
}

// ASCII is streamed in chunks: a 1 GB text PCD never becomes a single JS string.
// Every non-empty line is one point (PCL convention). Rows shorter than the
// header's element count are treated as truncated and skipped.
function decodeAscii(fd, fileSize, dataOffset, layout, sampling) {
  const { cols, rgb, rgbElement, frameVals } =
    colsFor(layout, sampling.capacity, !sampling.noFrameVals);
  const axisNames = axisColumnNames(layout);
  const xCol = cols[axisNames.x];
  const yCol = cols[axisNames.y];
  const zCol = cols[axisNames.z];
  const elements = layout.elements;
  const tokenOf = new Map();   // element -> token index
  elements.forEach((e, i) => tokenOf.set(e, i));

  const axes = {};
  const others = [];
  for (const e of elements) {
    if (e.skip || e.isRgb || e.isAxis) continue;
    others.push({ col: e.col, token: tokenOf.get(e), read: makeReader(e) });
  }
  for (const e of elements) {
    if (e.isAxis && !e.skip) axes[e.col.toLowerCase()] = { token: tokenOf.get(e), type: e.type };
  }
  const rgbTok = rgbElement ? { token: tokenOf.get(rgbElement), type: rgbElement.type } : null;
  const frameTok = layout.frameElement ? tokenOf.get(layout.frameElement) : -1;

  let text = '';
  let scan = 0;
  let pos = dataOffset;
  let pointIndex = 0;
  let m = 0;
  let shortRows = 0;

  // frame-aligned sampling: each frame keeps its own start (see planSampling)
  const runs = sampling.runs;
  const frameSteps = [];   // one entry per frame that produced at least one point
  let runIdx = 0;
  let runMStart = 0;
  let nextKeep = runs ? runs[0].start : 0;
  const closeRun = () => {
    if (!runs || runIdx >= runs.length) return;
    if (m > runMStart) {
      frameSteps.push({ mStart: runMStart, step: runs[runIdx].step, sourceCount: runs[runIdx].count });
    }
  };

  const consumeLine = (line) => {
    const trimmed = line.trim();
    if (trimmed === '') return;   // blank line is not a point
    const toks = trimmed.split(/\s+/);

    let keep;
    if (runs) {
      while (runIdx < runs.length && pointIndex >= runs[runIdx].start + runs[runIdx].count) {
        closeRun();
        runIdx++;
        runMStart = m;
        if (runIdx < runs.length) nextKeep = runs[runIdx].start;
      }
      keep = runIdx < runs.length && pointIndex === nextKeep;
      if (keep) nextKeep += runs[runIdx].step;
    } else {
      keep = pointIndex % sampling.step === 0;
    }
    pointIndex++;
    if (toks.length < elements.length) { shortRows++; return; }
    if (!keep) return;

    const x = Number(toks[axes.x.token]);
    const y = Number(toks[axes.y.token]);
    const z = Number(toks[axes.z.token]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (m >= sampling.capacity) return;    // defensive: header POINTS under-declared
    xCol[m] = x;
    yCol[m] = y;
    zCol[m] = z;
    for (const o of others) cols[o.col][m] = Number(toks[o.token]);
    if (frameVals) frameVals[m] = Number(toks[frameTok]);
    if (rgb) {
      const bits = rgbBitsFromAscii(Number(toks[rgbTok.token]), rgbTok.type);
      rgb[m * 3] = (bits >> 16) & 0xff;
      rgb[m * 3 + 1] = (bits >> 8) & 0xff;
      rgb[m * 3 + 2] = bits & 0xff;
    }
    m++;
  };

  while (pos < fileSize) {
    const len = Math.min(ASCII_CHUNK, fileSize - pos);
    const chunk = Buffer.allocUnsafe(len);
    fs.readSync(fd, chunk, 0, len, pos);
    pos += len;
    text += chunk.toString('latin1');   // PCD numeric text is ASCII

    let nl;
    while ((nl = text.indexOf('\n', scan)) >= 0) {
      consumeLine(text.slice(scan, nl));
      scan = nl + 1;
    }
    text = text.slice(scan);   // keep the incomplete tail
    scan = 0;
  }
  if (text.length > 0) consumeLine(text);
  closeRun();

  if (shortRows > 0 && m === 0) {
    throw new Error('PCD ascii rows do not match the header field count');
  }
  return { cols, rgb, frameVals, count: m, frameSteps };
}

// Split the retained points into consecutive frame_id runs (see the file
// header comment). Returns { frames: null } for a static cloud: one distinct
// value, no frame_id, or too many runs to be a useful replay.
function buildFrames(frameVals, count) {
  if (!frameVals || count === 0) return { frames: null, tooMany: false };
  const frames = [];
  let start = 0;
  let last = frameVals[0];
  // NaN never equals itself, so normalize it: a NaN run stays one frame
  let lastKey = Number.isNaN(last) ? 'nan' : last;
  for (let i = 1; i < count; i++) {
    const v = frameVals[i];
    const key = Number.isNaN(v) ? 'nan' : v;
    if (key !== lastKey) {
      frames.push({ id: Number.isNaN(last) ? null : last, start, count: i - start });
      if (frames.length > MAX_FRAMES) return { frames: null, tooMany: true };
      start = i;
      last = v;
      lastKey = key;
    }
  }
  frames.push({ id: Number.isNaN(last) ? null : last, start, count: count - start });
  if (frames.length < 2) return { frames: null, tooMany: false };
  if (frames.length > MAX_FRAMES) return { frames: null, tooMany: true };
  return { frames, tooMany: false };
}

function finalize(layout, cols, rgb, count, fileName, frameVals, sampling, frameSteps) {
  if (count === 0) throw new Error('PCD contains no valid (finite) x/y/z points');

  // center on the bounding-box center (see the file header comment)
  const axisNames = axisColumnNames(layout);
  const x = cols[axisNames.x];
  const y = cols[axisNames.y];
  const z = cols[axisNames.z];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const vx = x[i], vy = y[i], vz = z[i];
    if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
    if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
    if (vz < minZ) minZ = vz; if (vz > maxZ) maxZ = vz;
  }
  const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const axisOffset = {
    [axisNames.x]: center[0],
    [axisNames.y]: center[1],
    [axisNames.z]: center[2],
  };

  const columns = {};
  const transfers = [];
  for (const name of Object.keys(cols)) {
    let view;
    if (Object.prototype.hasOwnProperty.call(axisOffset, name)) {
      // float64 -> centered float32, in ONE step (centering after the float32
      // conversion would quantize a geo-referenced cloud to ~3 cm)
      const src = cols[name];
      const off = axisOffset[name];
      view = new Float32Array(count);
      for (let i = 0; i < count; i++) view[i] = src[i] - off;
    } else {
      view = cols[name].subarray(0, count);
    }
    columns[name] = view;
    transfers.push(view.buffer);
  }
  const rgbOut = rgb ? rgb.subarray(0, count * 3) : null;
  if (rgbOut) transfers.push(rgbOut.buffer);

  const fields = layout.elements
    .filter((e) => !e.skip && !e.isRgb)
    .map((e) => ({
      name: e.col,
      size: e.size,
      type: e.type,
      decimals: e.type === 'F' ? (e.size === 8 ? 6 : 3) : 0,
    }));

  const { frames, tooMany } = buildFrames(frameVals, count);

  // Attach the per-frame sampling facts. The decoded points of one frame are
  // contiguous, so a frame's decimation info is matched by its retained start
  // index (mStart). A frame with no finite point produces no entry; it also has
  // no run in `frames`, so the walk stays aligned.
  if (frames) {
    const steps = frameSteps || [];
    if (steps.length === 0) {
      // Global-step fallback: the run pre-scan returned null (a static cloud,
      // or >MAX_FRAMES full-file runs), so planSampling used ONE global step and
      // decode produced no per-frame frameSteps. The retained points can still
      // split into <=MAX_FRAMES runs here, so `frames` is non-null even though
      // meta.frameTooMany is false. Every retained point was sampled with the
      // same global step; original per-frame counts are not tracked on this
      // path, so report the decimation factor and an estimated source count
      // (retained * step). Without this the HUD "1/N" wrongly showed step 1 for
      // a decimated cloud (L3).
      for (const f of frames) {
        f.step = sampling.step;
        f.sourceCount = f.count * sampling.step;
      }
    } else {
      let si = 0;
      for (const f of frames) {
        f.step = 1;
        f.sourceCount = f.count;
        while (si < steps.length && steps[si].mStart < f.start) si++;
        if (si < steps.length && steps[si].mStart === f.start) {
          f.step = steps[si].step;
          f.sourceCount = steps[si].sourceCount;
          si++;
        }
      }
    }
  }

  // Whole-file per-field [min,max]. Multi-frame playback normalizes colors
  // against it (a per-frame min/max would make the same object change color
  // from frame to frame), and the viewer's display-filter panel uses it as the
  // default range / hint for EVERY full-parse file - including static ones
  // (frames === null), so it must not be gated on `frames`.
  const fieldRanges = {};
  for (const name of Object.keys(columns)) {
    const src = columns[name];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < count; i++) {
      const v = src[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    fieldRanges[name] = [lo, hi];
  }

  return {
    meta: {
      fileName,
      points: count,
      sourcePoints: layout.points,
      // largest per-frame step (a static cloud has exactly one step); the HUD
      // and the calibration window use it as the "1/N" summary
      step: sampling.step,
      hasRgb: !!rgbOut,
      axes: axisNames,
      fields,
      center,
      bounds: {
        min: [minX - center[0], minY - center[1], minZ - center[2]],
        max: [maxX - center[0], maxY - center[1], maxZ - center[2]],
      },
      frameCount: frames ? frames.length : 1,
      frames,
      frameTooMany: tooMany,
      fieldRanges,
    },
    columns,
    rgb: rgbOut,
    transfers: [...new Set(transfers)],
  };
}

function readPcdFile(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`PCD file is too large (${(stat.size / 1024 ** 3).toFixed(2)} GB)`);
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const { header, dataKind, dataOffset } = readHeader(fd, stat.size);
    const layout = buildLayout(header);
    const fileName = path.basename(filePath);

    if (dataKind !== 'ascii' && dataKind !== 'binary') {
      if (dataKind === 'binary_compressed') {
        throw new Error(
          'PCD DATA binary_compressed is not supported; convert it to ascii or binary first ' +
          '(e.g. `pcl_convert_pcd_ascii_binary in.pcd out.pcd 1`)');
      }
      throw new Error(`PCD DATA type '${dataKind || '(missing)'}' is not supported`);
    }

    let dataBuf = null;
    if (dataKind === 'binary') {
      const size = stat.size - dataOffset;
      dataBuf = Buffer.allocUnsafe(size);
      fs.readSync(fd, dataBuf, 0, size, dataOffset);
    }

    // Only a multi-frame file that exceeds the per-frame budget needs the extra
    // frame_id-only pass: a static cloud (one step over the whole file) and any
    // file already under MAX_FRAME_POINTS decode in one go, as before.
    let runs = null;
    if (layout.frameElement && layout.points > MAX_FRAME_POINTS) {
      runs = dataKind === 'binary'
        ? scanBinaryRuns(dataBuf, 0, layout)
        : scanAsciiRuns(fd, stat.size, dataOffset, layout);
    }
    const sampling = planSampling(layout, runs);

    const decoded = dataKind === 'binary'
      ? decodeBinary(dataBuf, 0, layout, sampling)
      : decodeAscii(fd, stat.size, dataOffset, layout, sampling);

    const result = finalize(layout, decoded.cols, decoded.rgb, decoded.count,
                            fileName, decoded.frameVals, sampling, decoded.frameSteps);
    return result;
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// Streaming multi-frame mode (viewer playback of long recordings)
//
// readPcdFile() decodes the WHOLE file: for a 750 MB / 15M-point recording that
// costs seconds of CPU and ~2 GB of column memory. Playback only ever shows one
// frame, so `openPcdStream()` does a single sequential index pass (frame_id +
// bbox) and then decodes a single frame on demand from its byte offset.
// pcd-worker.js keeps the session (and the fd) alive between frames; main.js
// decides which frame to show. Tiny multi-frame files use the same path: one
// uniform behavior instead of a size threshold.
//
// A file that is not a usable multi-frame recording (no frame_id, one run, or
// more than MAX_FRAMES runs) returns null and the caller falls back to
// readPcdFile() - the static/too-many-frames behavior is unchanged.
// ---------------------------------------------------------------------------

const BIN_CHUNK = 8 * 1024 * 1024;

function readBufferAt(fd, offset, length) {
  const buf = Buffer.allocUnsafe(length);
  fs.readSync(fd, buf, 0, length, offset);
  return buf;
}

// Finish a run list: byte ranges, per-frame decimation step and the retained
// count. `runs` entries carry { id, start, count, byteOffset } at this point.
function finishRuns(runs, fileSize) {
  for (let i = 0; i < runs.length; i++) {
    const f = runs[i];
    f.sourceCount = f.count;
    f.step = Math.max(1, Math.ceil(f.sourceCount / MAX_FRAME_POINTS));
    f.retained = Math.max(1, Math.ceil(f.sourceCount / f.step));
    // ascii decoding reads [byteOffset, byteEnd); binary uses only the start
    f.byteEnd = i + 1 < runs.length ? runs[i + 1].byteOffset : fileSize;
  }
  return runs;
}

// Index pass over the binary data region: read frame_id for the runs and x/y/z
// for the whole-file bounding box. Only these four fields are touched, and the
// file is streamed in stride-aligned chunks - no per-point column allocation.
function scanBinaryIndex(fd, fileSize, dataOffset, layout) {
  const { points, stride } = layout;
  const need = dataOffset + points * stride;
  if (need > fileSize) {
    throw new Error(
      `PCD binary data truncated: header declares ${points} points ` +
      `(${points * stride} bytes), file holds ${Math.max(0, fileSize - dataOffset)}`);
  }
  const axes = axisColumnNames(layout);
  const element = (name, axis) => layout.elements.find(
    (e) => (!axis || (e.isAxis && !e.skip)) && e.col === name);
  const frameRead = makeReader(layout.frameElement);
  const xRead = makeReader(element(axes.x, true));
  const yRead = makeReader(element(axes.y, true));
  const zRead = makeReader(element(axes.z, true));

  const chunkPoints = Math.max(1, Math.floor(BIN_CHUNK / stride));
  const chunkBytes = chunkPoints * stride;
  const runs = [];
  let index = 0;
  let start = 0;
  let lastKey = null;
  let id = null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let base = dataOffset; base < need; base += chunkBytes) {
    const len = Math.min(chunkBytes, need - base);
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, base);
    const n = Math.floor(len / stride);
    for (let k = 0; k < n; k++, index++) {
      const off = k * stride;
      const fv = frameRead(buf, off);
      const key = Number.isNaN(fv) ? 'nan' : fv;
      if (index === 0) {
        lastKey = key;
        id = fv;
      } else if (key !== lastKey) {
        runs.push({ id, start, count: index - start, byteOffset: dataOffset + start * stride });
        if (runs.length > MAX_FRAMES) return null;
        start = index;
        lastKey = key;
        id = fv;
      }
      const x = xRead(buf, off);
      const y = yRead(buf, off);
      const z = zRead(buf, off);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
  }
  if (index === 0 || !Number.isFinite(minX)) return null;
  runs.push({ id, start, count: index - start, byteOffset: dataOffset + start * stride });
  if (runs.length < 2 || runs.length > MAX_FRAMES) return null;
  return {
    frames: finishRuns(runs, fileSize),
    bbox: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
  };
}

// Index pass over an ASCII PCD. The run's byte offset is the start of its first
// line, so a frame can later be decoded by reading [byteOffset, nextOffset).
// Line accounting matches decodeAscii: blank lines are not points, short rows
// still consume a point index and their frame id reads as NaN.
function scanAsciiIndex(fd, fileSize, dataOffset, layout) {
  const elements = layout.elements;
  const frameTok = elements.indexOf(layout.frameElement);
  const axes = axisColumnNames(layout);
  const axisTok = {};
  for (const name of ['x', 'y', 'z']) {
    axisTok[name] = elements.indexOf(elements.find(
      (e) => e.isAxis && !e.skip && e.col === axes[name]));
  }
  const runs = [];
  let index = 0;
  let start = 0;
  let startOffset = dataOffset;
  let lastKey = null;
  let id = null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let aborted = false;

  const consumeLine = (line, lineOffset) => {
    const trimmed = line.trim();
    if (trimmed === '') return;
    const toks = trimmed.split(/\s+/);
    const short = toks.length < elements.length;
    const fv = short ? NaN : Number(toks[frameTok]);
    const key = Number.isNaN(fv) ? 'nan' : fv;
    if (index === 0) {
      lastKey = key;
      id = fv;
      startOffset = lineOffset;
    } else if (key !== lastKey) {
      runs.push({ id, start, count: index - start, byteOffset: startOffset });
      if (runs.length > MAX_FRAMES) { aborted = true; return; }
      start = index;
      startOffset = lineOffset;
      lastKey = key;
      id = fv;
    }
    if (!short) {
      const x = Number(toks[axisTok.x]);
      const y = Number(toks[axisTok.y]);
      const z = Number(toks[axisTok.z]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
    index++;
  };

  let text = '';
  let scan = 0;
  let pos = dataOffset;
  let base = dataOffset;
  while (pos < fileSize) {
    const len = Math.min(ASCII_CHUNK, fileSize - pos);
    const chunk = Buffer.allocUnsafe(len);
    fs.readSync(fd, chunk, 0, len, pos);
    pos += len;
    text += chunk.toString('latin1');
    let nl;
    while ((nl = text.indexOf('\n', scan)) >= 0) {
      consumeLine(text.slice(scan, nl), base + scan);
      if (aborted) return null;
      scan = nl + 1;
    }
    text = text.slice(scan);
    base += scan;
    scan = 0;
  }
  if (text.length > 0) consumeLine(text, base);

  if (index === 0 || !Number.isFinite(minX)) return null;
  runs.push({ id, start, count: index - start, byteOffset: startOffset });
  if (runs.length < 2 || runs.length > MAX_FRAMES) return null;
  return {
    frames: finishRuns(runs, fileSize),
    bbox: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
  };
}

// Center the axis columns on the whole-file bbox and compute this frame's
// min/max per field (seeds the running color range in main.js).
function centerAndRange(decoded, layout, center) {
  const names = axisColumnNames(layout);
  const axes = [names.x, names.y, names.z];
  for (let k = 0; k < 3; k++) {
    const col = decoded.cols[axes[k]];
    const off = center[k];
    for (let i = 0; i < decoded.count; i++) col[i] -= off;
  }
  const ranges = {};
  for (const name of Object.keys(decoded.cols)) {
    const col = decoded.cols[name];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < decoded.count; i++) {
      const v = col[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo)) { lo = 0; hi = 0; }
    ranges[name] = [lo, hi];
  }
  return ranges;
}

function interleavePositions(axes, columns, count, valueField, keep) {
  const arr = new Float32Array(count * 4);
  const cx = columns[axes.x];
  const cy = columns[axes.y];
  const cz = columns[axes.z];
  const val = valueField && valueField !== 'rgb' ? columns[valueField] : null;
  for (let i = 0; i < count; i++) {
    const si = keep ? keep[i] : i;
    const j = i * 4;
    arr[j] = cx[si];
    arr[j + 1] = cy[si];
    arr[j + 2] = cz[si];
    arr[j + 3] = val ? val[si] : 0;
  }
  return arr;
}

// Viewer display filters: indices (RELATIVE to `offset`) of the points that
// pass EVERY enabled [lo,hi] range (inclusive; NaN fails). null = no filtering.
// Shared by the streaming worker (_package) and the static path in main.js.
// `filters` rows are {field, lo, hi} with field = an exact column name.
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

// Same default as main.js pickDefaultPcdColor: intensity, then the first
// non-axis field, then whatever comes first.
function defaultColorField(meta) {
  const find = (n) => meta.fields.find((f) => f.name.toLowerCase() === n);
  const f = find('intensity') || meta.fields.find((f) => !/^[xyz]$/i.test(f.name)) ||
            meta.fields[0];
  return f ? f.name : null;
}

class PcdStream {
  constructor(o) {
    this.fd = o.fd;
    this.layout = o.layout;
    this.dataKind = o.dataKind;
    this.fileName = o.fileName;
    this.frames = o.frames;          // internal: byte ranges + source counts
    this.center = o.center;
    this.bounds = o.bounds;
    this.closed = false;
    this.current = null;             // last decoded frame (columns kept for detail)
    const rgbElement = this.layout.elements.find((e) => e.isRgb && !e.skip) || null;
    this.meta = this._buildMeta(rgbElement);
  }

  _buildMeta(rgbElement) {
    const layout = this.layout;
    const fields = layout.elements
      .filter((e) => !e.skip && !e.isRgb)
      .map((e) => ({
        name: e.col,
        size: e.size,
        type: e.type,
        decimals: e.type === 'F' ? (e.size === 8 ? 6 : 3) : 0,
      }));
    let points = 0;
    let step = 1;
    const frames = this.frames.map((f) => {
      points += f.retained;
      if (f.step > step) step = f.step;
      return {
        id: Number.isNaN(f.id) ? null : f.id,
        start: f.start,
        count: f.retained,
        step: f.step,
        sourceCount: f.sourceCount,
      };
    });
    return {
      fileName: this.fileName,
      points,
      sourcePoints: layout.points,
      step,
      hasRgb: !!rgbElement,
      axes: axisColumnNames(layout),
      fields,
      center: this.center,
      bounds: this.bounds,
      frameCount: frames.length,
      frames,
      frameTooMany: false,
      fieldRanges: null,
    };
  }

  // Decode exactly one frame (byte range), sampled per frame. Reuses the
  // whole-file decoders: the frame is a small PCD of its own starting at 0.
  _decode(index) {
    if (this.closed) throw new Error('PCD stream is closed');
    const f = this.frames[index];
    if (!f) throw new Error('frame index out of range');
    const sub = { ...this.layout, points: f.sourceCount };
    const sampling = {
      runs: null,
      step: f.step,
      capacity: f.retained + 1,
      noFrameVals: true,
    };
    const decoded = this.dataKind === 'binary'
      ? decodeBinary(readBufferAt(this.fd, f.byteOffset, f.sourceCount * this.layout.stride),
                     0, sub, sampling)
      : decodeAscii(this.fd, f.byteEnd, f.byteOffset, sub, sampling);
    decoded.ranges = centerAndRange(decoded, this.layout, this.center);
    return decoded;
  }

  _package(index, decoded, colorField, filters) {
    const count = decoded.count;
    // display filters compact the frame; `keep` maps the viewer's compacted
    // index back to the frame-local original index (point detail needs it).
    // NOT transferred: this.current.keep must stay usable in the worker.
    const keep = computeFilterKeep(decoded.cols, count, filters);
    const outN = keep ? keep.length : count;
    const arr = interleavePositions(this.meta.axes, decoded.cols, outN, colorField, keep);
    // rgb only travels when the viewer actually colors by true color: the
    // presence of the buffer switches the viewer's material
    let rgbBuf = null;
    if (colorField === 'rgb' && decoded.rgb) {
      // COPY, never transfer: this.current.rgb must stay usable for point
      // detail and for a later switch back to true color (interleave()).
      const rgba = decoded.rgb.subarray(0, count * 3);
      rgbBuf = Buffer.allocUnsafe(outN * 12);
      if (keep) {
        const dst = new Float32Array(rgbBuf.buffer, rgbBuf.byteOffset, outN * 3);
        for (let i = 0; i < outN; i++) {
          const s = keep[i] * 3;
          const d = i * 3;
          dst[d] = rgba[s];
          dst[d + 1] = rgba[s + 1];
          dst[d + 2] = rgba[s + 2];
        }
      } else {
        Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).copy(rgbBuf);
      }
    }
    const transfers = [arr.buffer];
    return {
      index,
      count: outN,
      colorField,
      buf: Buffer.from(arr.buffer),
      rgbBuf,
      keep,
      ranges: decoded.ranges,
      transfers,
    };
  }

  decodeFrame(index, colorField, filters) {
    const decoded = this._decode(index);
    const frame = this._package(index, decoded, colorField, filters);
    this.current = {
      index,
      columns: decoded.cols,
      rgb: decoded.rgb,
      count: decoded.count,
      keep: frame.keep,
      ranges: decoded.ranges,
    };
    return frame;
  }

  // Re-interleave the cached frame after a color field / filter change (no
  // re-read of the file).
  interleave(colorField, filters) {
    if (!this.current) throw new Error('no frame decoded yet');
    const decoded = {
      cols: this.current.columns,
      rgb: this.current.rgb,
      count: this.current.count,
      ranges: this.current.ranges,
    };
    const frame = this._package(this.current.index, decoded, colorField, filters);
    this.current.keep = frame.keep;
    return frame;
  }

  // Point detail of the shown frame: raw field values, main.js formats them.
  // The viewer indexes the COMPACTED frame; map back through keep first.
  detail(index) {
    if (!this.current) throw new Error('no frame decoded yet');
    const i = Math.floor(Number(index));
    const keep = this.current.keep;
    const shown = keep ? keep.length : this.current.count;
    if (!Number.isFinite(i) || i < 0 || i >= shown) {
      throw new Error('point index out of range');
    }
    const gi = keep ? keep[i] : i;   // frame-local original index
    const meta = this.meta;
    const ax = meta.axes;
    const axisOffset = { [ax.x]: 0, [ax.y]: 1, [ax.z]: 2 };
    const rows = meta.fields.map((f) => {
      let v = this.current.columns[f.name][gi];
      const oi = axisOffset[f.name];
      if (oi !== undefined) v += meta.center[oi];
      return { name: f.name, value: v };
    });
    let rgb = null;
    if (this.current.rgb) {
      const r = this.current.rgb[gi * 3] | 0;
      const g = this.current.rgb[gi * 3 + 1] | 0;
      const b = this.current.rgb[gi * 3 + 2] | 0;
      rgb = `rgb(${r}, ${g}, ${b})`;
    }
    return { index: gi, rows, rgb };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.current = null;
    try { fs.closeSync(this.fd); } catch (e) { /* already closed */ }
  }
}

// Returns a PcdStream (caller owns the fd via stream.close()) or null when the
// file must go through readPcdFile() instead.
function openPcdStream(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`PCD file is too large (${(stat.size / 1024 ** 3).toFixed(2)} GB)`);
  }
  const fd = fs.openSync(filePath, 'r');
  let keep = false;
  try {
    const { header, dataKind, dataOffset } = readHeader(fd, stat.size);
    if (dataKind !== 'ascii' && dataKind !== 'binary') {
      if (dataKind === 'binary_compressed') {
        throw new Error(
          'PCD DATA binary_compressed is not supported; convert it to ascii or binary first ' +
          '(e.g. `pcl_convert_pcd_ascii_binary in.pcd out.pcd 1`)');
      }
      throw new Error(`PCD DATA type '${dataKind || '(missing)'}' is not supported`);
    }
    const layout = buildLayout(header);
    if (!layout.frameElement) return null;
    const scan = dataKind === 'binary'
      ? scanBinaryIndex(fd, stat.size, dataOffset, layout)
      : scanAsciiIndex(fd, stat.size, dataOffset, layout);
    if (!scan) return null;
    const center = [
      (scan.bbox.min[0] + scan.bbox.max[0]) / 2,
      (scan.bbox.min[1] + scan.bbox.max[1]) / 2,
      (scan.bbox.min[2] + scan.bbox.max[2]) / 2,
    ];
    const bounds = {
      min: scan.bbox.min.map((v, i) => v - center[i]),
      max: scan.bbox.max.map((v, i) => v - center[i]),
    };
    keep = true;
    return new PcdStream({
      fd,
      layout,
      dataKind,
      fileName: path.basename(filePath),
      frames: scan.frames,
      center,
      bounds,
    });
  } finally {
    if (!keep) fs.closeSync(fd);
  }
}

module.exports = {
  readPcdFile,
  openPcdStream,
  defaultColorField,
  computeFilterKeep,
  MAX_FRAME_POINTS,
};
