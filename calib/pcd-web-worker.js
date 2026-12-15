// Web Worker entry for the static calibration page: runs the UNMODIFIED
// src/pcd.js (copied here as-is) inside a classic worker.
//
// FULL-PARSE variant of viewer/pcd-web-worker.js: calibration overlays ALL
// frames of every file at once (the desktop main process uses readPcdFile for
// the calib window too), so there is no streaming branch here - one `parse`
// message per worker, one whole-file result, then the shim terminates it.
//
// pcd.js is CommonJS and uses node:fs / node:path / Buffer. None of that exists
// in a browser, so this entry provides just enough shim to run it:
//   - Buffer: a Uint8Array subclass with the ~12 methods pcd.js actually uses
//   - fs: the dropped File is read ONCE into an ArrayBuffer (file.arrayBuffer);
//     statSync/openSync/readSync/closeSync work on those bytes.
//   - path: basename only
//   - module/require: a tiny CJS wrapper around importScripts('pcd.js')
'use strict';

// ---------------------------------------------------------------------------
// Buffer shim (only what pcd.js uses) - same as the viewer worker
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
// fs shim: one in-memory file per worker (a worker is spawned per file)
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
// same cache-bust query as the worker URL itself (see api-shim.spawnParseWorker)
importScripts('pcd.js' + self.location.search);
// NOTE: pcd.js declares its top-level functions as global consts (importScripts
// runs in the global scope), so do NOT destructure them here under the same
// names - that would be a duplicate lexical declaration.
const PCD = module.exports;

// ---------------------------------------------------------------------------
// message protocol: one-shot full parse (mirrors the workerData.path mode of
// src/pcd-worker.js, except the File object replaces the OS path)
// ---------------------------------------------------------------------------
self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || typeof msg !== 'object') return;
  const id = msg.id;
  try {
    if (msg.type !== 'parse') throw new Error('unsupported message: ' + msg.type);
    const file = msg.file;
    if (!file || typeof file.arrayBuffer !== 'function') {
      throw new Error('parse: expected a File object');
    }
    const ab = await file.arrayBuffer();
    current = { bytes: new Uint8Array(ab), size: ab.byteLength };
    const result = PCD.readPcdFile(file.name);
    const transfers = result.transfers || [];
    self.postMessage({ id, ok: true, result }, transfers);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};