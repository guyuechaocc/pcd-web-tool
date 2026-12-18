// Module worker for the lidar-data page: scans pcap captures AND .inno_pc
// recordings (format auto-detected by magic), extracts streams and
// decodes/exports on demand. The file buffer, the extracted stream and the
// decoded frames all stay in the worker; only stats and export buffers cross
// to the main thread (transferred, not copied).
//
// NOTE: static import on purpose — dynamic import() inside module workers
// hangs in some Chrome builds (verified on 148 headless, same as the viewer's
// inno-web-worker.js). The worker URL carries the cache-bust query (?v=...),
// and so do the library imports below: SimpleHTTP sends no Cache-Control, so
// browsers heuristically cache the library files for hours WITHOUT
// revalidating, and a hard reload does NOT bypass the cache for worker module
// imports (verified on Chrome 148 headless). A stale index.js missing a new
// export kills the worker with an empty-message error event and nothing in
// the console. Convention: whenever a seyond-parser file changes, bump the
// ?v= on these imports AND the worker URL in pcap.js (and pcap.js?v= in
// index.html), so every URL in the chain is new.
'use strict';

import {
  scanPcap, extractStream, checkAngleTableFile, decodeFrameFromStream,
  PCAP_MAGIC_US, PCAP_MAGIC_NS,
} from '../seyond-parser/pcap.js?v=3';
import { scanInnoPc, MAGIC_DATA_PACKET, MAGIC_STATUS_PACKET } from '../seyond-parser/index.js?v=3';

// Chrome single-ArrayBuffer cap is 2046 MiB (2 GiB - 2 MiB, bisected on
// Chrome 148); File.arrayBuffer() needs exactly one buffer of the file size.
const MAX_FILE_BYTES = 2046 * 1024 ** 2;

let mode = null;           // 'pcap' | 'inno'
let pcapBuf = null;        // Uint8Array of the loaded file (pcap OR inno_pc)
let scan = null;           // scanPcap result (streams carry frame byte ranges)
let innoScan = null;       // scanInnoPc result ({ inno, stream })
let tablePacket = null;    // validated external angle-table packet
let extractedCache = null; // { key, withTable, u8 } — invalidated on table change
let innoCache = null;      // { withTable, u8 } — inno file + prepended table

function post(msg, transfers) {
  if (transfers && transfers.length > 0) self.postMessage(msg, transfers);
  else self.postMessage(msg);
}

function streamByKey(key) {
  const s = scan && scan.streams.find((x) => x.key === key);
  if (!s) throw new Error(`pcap: unknown stream ${key}`);
  return s;
}

// Extract (or reuse) the selected stream; the angle table, if any, is
// prepended exactly once so frame byte ranges stay valid via tablePacket opt.
function ensureExtracted(key) {
  const withTable = !!tablePacket;
  if (extractedCache && extractedCache.key === key && extractedCache.withTable === withTable) {
    return extractedCache.u8;
  }
  const u8 = extractStream(pcapBuf, key, withTable ? { tablePacket } : {});
  extractedCache = { key, withTable, u8 };
  return u8;
}

// inno mode: the file IS the extracted stream. With an external table it must
// be prepended once (same contract as extractStream), because
// decodeFrameFromStream offsets frame ranges by opts.tablePacket.length.
function ensureInnoExtracted() {
  const withTable = !!tablePacket;
  if (innoCache && innoCache.withTable === withTable) return innoCache.u8;
  let u8 = pcapBuf;
  if (withTable) {
    u8 = new Uint8Array(tablePacket.length + pcapBuf.length);
    u8.set(tablePacket, 0);
    u8.set(pcapBuf, tablePacket.length);
  }
  innoCache = { withTable, u8 };
  return u8;
}

// binary PCD v0.7: FIELDS x y z intensity, float32 LE, stride 16.
function buildPcd(frame) {
  const n = frame.count;
  const header =
    '# .PCD v0.7 - Point Cloud Data file format\n' +
    'VERSION 0.7\n' +
    'FIELDS x y z intensity\n' +
    'SIZE 4 4 4 4\n' +
    'TYPE F F F F\n' +
    'COUNT 1 1 1 1\n' +
    `WIDTH ${n}\n` +
    'HEIGHT 1\n' +
    'VIEWPOINT 0 0 0 1 0 0 0\n' +
    `POINTS ${n}\n` +
    'DATA binary\n';
  const headBytes = new TextEncoder().encode(header);
  const out = new Uint8Array(headBytes.length + n * 16);
  out.set(headBytes, 0);
  const dv = new DataView(out.buffer, headBytes.length);
  const p = frame.points;
  for (let i = 0; i < n; i++) {
    const j = i * 4, o = i * 16;
    dv.setFloat32(o, p[j], true);
    dv.setFloat32(o + 4, p[j + 1], true);
    dv.setFloat32(o + 8, p[j + 2], true);
    dv.setFloat32(o + 12, p[j + 3], true);
  }
  return out;
}

self.onmessage = (e) => {
  const { cmd, reqId } = e.data;
  try {
    if (cmd === 'scan') {
      if (e.data.buffer.byteLength > MAX_FILE_BYTES) throw new Error('file too large (> 2046 MiB browser limit)');
      pcapBuf = new Uint8Array(e.data.buffer);
      tablePacket = null;
      extractedCache = null;
      innoCache = null;
      scan = null;
      innoScan = null;
      // format detection by magic, not by extension: classic pcap (µs/ns,
      // little/big endian) vs a raw InnoDataPacket stream (.inno_pc)
      if (pcapBuf.length < 4) throw new Error('file too small to recognize');
      const dv = new DataView(pcapBuf.buffer, pcapBuf.byteOffset, pcapBuf.byteLength);
      const m32 = dv.getUint32(0, true);
      const m16 = dv.getUint16(0, true);
      if (m32 === PCAP_MAGIC_US || m32 === PCAP_MAGIC_NS
        || m32 === 0xd4c3b2a1 || m32 === 0x4d3cb2a1) {
        mode = 'pcap';
        scan = scanPcap(pcapBuf);
        post({ type: 'scan', reqId, mode, scan });
      } else if (m16 === MAGIC_DATA_PACKET || m16 === MAGIC_STATUS_PACKET) {
        mode = 'inno';
        innoScan = scanInnoPc(pcapBuf);
        // normalize to the scanPcap shape so the UI renders streams uniformly
        scan = { pcap: null, inno: innoScan.inno, streams: [innoScan.stream] };
        post({ type: 'scan', reqId, mode, scan });
      } else {
        throw new Error('unrecognized file: neither a classic pcap nor an .inno_pc packet stream');
      }
    } else if (cmd === 'set-table') {
      const bytes = new Uint8Array(e.data.buffer);
      const expectedType = e.data.expectedType != null ? e.data.expectedType : null;
      const r = checkAngleTableFile(bytes, null);
      if (!r.ok) {
        post({ type: 'table', reqId, ok: false, reason: 'invalid', error: r.error });
        return;
      }
      if (expectedType != null && r.header.type !== expectedType) {
        post({ type: 'table', reqId, ok: false, reason: 'mismatch', gotType: r.header.type, wantType: expectedType });
        return;
      }
      tablePacket = bytes;
      extractedCache = null;
      innoCache = null;
      post({ type: 'table', reqId, ok: true, tableType: r.header.type, size: bytes.length });
    } else if (cmd === 'clear-table') {
      tablePacket = null;
      extractedCache = null;
      innoCache = null;
      post({ type: 'table-cleared', reqId });
    } else if (cmd === 'export-inno') {
      // pcap: extract the selected stream. inno: merge the uploaded angle
      // table into the file head (only offered when the file lacks a table).
      let u8;
      if (mode === 'inno') {
        if (!tablePacket) throw new Error('inno_pc: upload an angle table before exporting');
        u8 = ensureInnoExtracted();
      } else {
        u8 = ensureExtracted(e.data.streamKey);
      }
      const copy = u8.slice(); // keep the cache; transfer the copy
      post({ type: 'inno', reqId, buffer: copy.buffer, byteLength: copy.length }, [copy.buffer]);
    } else if (cmd === 'export-pcd') {
      // inno mode: the file IS the extracted stream; frame byte ranges and the
      // embedded table range come from scanInnoPc, so the same single-frame
      // decoder works for both inputs
      const s = mode === 'inno' ? innoScan.stream : streamByKey(e.data.streamKey);
      const u8 = mode === 'inno' ? ensureInnoExtracted() : ensureExtracted(e.data.streamKey);
      const opts = {
        returns: e.data.returns || 'first',
        coordinate: e.data.coordinate || 'right-hand',
        nps: e.data.nps !== false,
        maxPointsPerFrame: 0, // export every point, no decimation
      };
      if (tablePacket) opts.tablePacket = tablePacket;
      const parsed = decodeFrameFromStream(u8, s, e.data.frameIndex, opts);
      const frame = parsed.frames[0];
      if (!frame || frame.count === 0) throw new Error('pcap: frame decoded to 0 points');
      const pcd = buildPcd(frame);
      post({
        type: 'pcd', reqId, buffer: pcd.buffer, count: frame.count,
        timestamp: s.frames[e.data.frameIndex].timestamp,
      }, [pcd.buffer]);
    } else if (cmd === 'close') {
      mode = null; pcapBuf = null; scan = null; innoScan = null;
      tablePacket = null; extractedCache = null; innoCache = null;
      post({ type: 'closed', reqId });
    } else {
      throw new Error(`pcap-worker: unknown cmd ${cmd}`);
    }
  } catch (err) {
    post({ type: 'error', reqId, message: String((err && err.message) || err) });
  }
};