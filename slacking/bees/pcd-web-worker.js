// Web Worker entry for the static PCD viewer: runs the UNMODIFIED src/pcd.js
// (copied here as-is) inside a classic worker.
//
// pcd.js is CommonJS and uses node:fs / node:path / Buffer. None of that exists
// in a browser, so this entry provides just enough shim to run it:
//   - Buffer: a Uint8Array subclass with the ~12 methods pcd.js actually uses
//   - fs: the dropped File is read ONCE into an ArrayBuffer (file.arrayBuffer);
//     statSync/openSync/readSync/closeSync work on those bytes. The streaming
//     per-frame decode logic of pcd.js is unchanged - memory holds the raw file
//     bytes, not the decoded columns.
//   - path: basename only
//   - module/require: a tiny CJS wrapper around importScripts('pcd.js')
//
// Message protocol mirrors src/pcd-worker.js (open/frame/interleave/detail/
// close), except `open` carries a File object instead of a path.
'use strict';

// ---------------------------------------------------------------------------
// Buffer shim (only what pcd.js uses)
// ---------------------------------------------------------------------------
class WebBuffer extends Uint8Array {
  static allocUnsafe(len) { return new WebBuffer(len); }

  // Buffer.from(arrayBuffer[, byteOffset[, length]]) = zero-copy view;
  // Buffer.from(typedArrayOrArray) = copy (same as Node).
  static from(a, byteOffset, length) {
    if (a instanceof ArrayBuffer) {
      const off = byteOffset || 0;
      const len = length === undefined ? a.byteLength - off : length;
      return new WebBuffer(a, off, len);
    }
    return new WebBuffer(a);
  }

  _view() {
    if (!this._dv) this._dv = new DataView(this.buffer, this.byteOffset, this.byteLength);
    return this._dv;
  }

  // keep the shim type through subarray (readers are called on the result)
  subarray(start, end) {
    const s = super.subarray(start, end);
    return new WebBuffer(s.buffer, s.byteOffset, s.length);
  }

  toString(encoding) {
    if (encoding === 'latin1' || encoding === 'binary') {
      // chunked: String.fromCharCode.apply blows the stack on multi-MB chunks
      let out = '';
      const CH = 0x8000;
      for (let i = 0; i < this.length; i += CH) {
        out += String.fromCharCode.apply(null, this.subarray(i, Math.min(i + CH, this.length)));
      }
      return out;
    }
    return new TextDecoder(encoding || 'utf-8').decode(this);
  }

  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    const src = this.subarray(sourceStart, sourceEnd);
    target.set(src, targetStart);
    return src.length;
  }

  readUInt8(o) { return this._view().getUint8(o); }
  readInt8(o) { return this._view().getInt8(o); }
  readUInt16LE(o) { return this._view().getUint16(o, true); }
  readInt16LE(o) { return this._view().getInt16(o, true); }
  readUInt32LE(o) { return this._view().getUint32(o, true); }
  readInt32LE(o) { return this._view().getInt32(o, true); }
  readFloatLE(o) { return this._view().getFloat32(o, true); }
  readDoubleLE(o) { return this._view().getFloat64(o, true); }
  readBigUInt64LE(o) { return this._view().getBigUint64(o, true); }
  readBigInt64LE(o) { return this._view().getBigInt64(o, true); }
}

// ---------------------------------------------------------------------------
// fs shim: one in-memory file per worker (a worker is spawned per load)
// ---------------------------------------------------------------------------
let current = null;   // { bytes: Uint8Array, size: number }

const fsShim = {
  statSync() {
    if (!current) throw new Error('no file loaded in this worker');
    return { size: current.size };
  },
  openSync() {
    if (!current) throw new Error('no file loaded in this worker');
    return { bytes: current.bytes };   // fd token
  },
  readSync(fd, buffer, offset, length, position) {
    const src = fd.bytes;
    const n = Math.max(0, Math.min(length, src.length - position));
    if (n > 0) buffer.set(src.subarray(position, position + n), offset);
    return n;
  },
  closeSync() { /* bytes are released when the worker terminates */ },
};

const pathShim = {
  basename(p) { return String(p).split(/[\\/]/).pop() || ''; },
};

// ---------------------------------------------------------------------------
// CJS wrapper: load pcd.js with the shims in place of node:fs / node:path
// ---------------------------------------------------------------------------
const module = { exports: {} };
function require(name) {
  if (name === 'node:fs' || name === 'fs') return fsShim;
  if (name === 'node:path' || name === 'path') return pathShim;
  throw new Error('pcd-web-worker: unsupported require("' + name + '")');
}
self.Buffer = WebBuffer;
// same cache-bust query as the worker URL itself (see api-shim.spawnPcdWorker)
importScripts('pcd.js' + self.location.search);
// NOTE: pcd.js declares its top-level functions as global consts (importScripts
// runs in the global scope), so do NOT destructure them here under the same
// names - that would be a duplicate lexical declaration.
const PCD = module.exports;

// ---------------------------------------------------------------------------
// message protocol (same shapes as src/pcd-worker.js)
// ---------------------------------------------------------------------------
function post(msg, transfers) {
  if (transfers && transfers.length > 0) self.postMessage(msg, transfers);
  else self.postMessage(msg);
}

let stream = null;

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
        // pre-check before reading: File.arrayBuffer() needs ONE buffer of the
        // file size, and Chrome caps a single ArrayBuffer at ~2046 MiB
        // (MAX_FILE_BYTES comes from pcd.js, loaded into the global scope).
        if (file.size > MAX_FILE_BYTES) {
          throw new Error(
            `PCD file is too large (${(file.size / 1024 ** 3).toFixed(2)} GiB); ` +
            'browser limit is ~2046 MiB per file');
        }
        const ab = await file.arrayBuffer();
        current = { bytes: new Uint8Array(ab), size: ab.byteLength };
        const s = PCD.openPcdStream(file.name);
        if (!s) {
          // not a multi-frame file: full parse in this same worker
          const result = PCD.readPcdFile(file.name);
          post({ id, ok: true, mode: 'full', result }, result.transfers);
          break;
        }
        stream = s;
        const colorField = PCD.defaultColorField(stream.meta);
        const frame = stream.decodeFrame(0, colorField);
        post({ id, ok: true, mode: 'stream', meta: stream.meta, frame }, frame.transfers);
        break;
      }
      case 'frame': {
        if (!stream) throw new Error('no PCD stream open');
        const frame = stream.decodeFrame(msg.index, msg.colorField, msg.filters);
        post({ id, ok: true, mode: 'frame', frame }, frame.transfers);
        break;
      }
      case 'interleave': {
        if (!stream) throw new Error('no PCD stream open');
        const frame = stream.interleave(msg.colorField, msg.filters);
        post({ id, ok: true, mode: 'interleave', frame }, frame.transfers);
        break;
      }
      case 'detail': {
        if (!stream) throw new Error('no PCD stream open');
        post({ id, ok: true, mode: 'detail', detail: stream.detail(msg.index) });
        break;
      }
      case 'close': {
        if (stream) { stream.close(); stream = null; }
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