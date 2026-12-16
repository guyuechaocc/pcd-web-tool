// Module worker for the pcap page: scans captures, extracts streams and
// decodes/exports on demand. The pcap buffer, the extracted stream and the
// decoded frames all stay in the worker; only stats and export buffers cross
// to the main thread (transferred, not copied).
//
// NOTE: static import on purpose — dynamic import() inside module workers
// hangs in some Chrome builds (verified on 148 headless, same as the viewer's
// inno-web-worker.js). The worker URL carries the cache-bust query (?v=...);
// the library files revalidate through normal HTTP caching.
'use strict';

import { scanPcap, extractStream, checkAngleTableFile, decodeFrameFromStream } from '../seyond-parser/pcap.js';

const MAX_FILE_BYTES = 2 * 1024 ** 3; // same cap as the viewer

let pcapBuf = null;        // Uint8Array of the loaded capture
let scan = null;           // scanPcap result (streams carry frame byte ranges)
let tablePacket = null;    // validated external angle-table packet
let extractedCache = null; // { key, withTable, u8 } — invalidated on table change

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
      if (e.data.buffer.byteLength > MAX_FILE_BYTES) throw new Error('pcap: file too large (> 2 GiB)');
      pcapBuf = new Uint8Array(e.data.buffer);
      tablePacket = null;
      extractedCache = null;
      scan = scanPcap(pcapBuf);
      post({ type: 'scan', reqId, scan });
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
      post({ type: 'table', reqId, ok: true, tableType: r.header.type, size: bytes.length });
    } else if (cmd === 'clear-table') {
      tablePacket = null;
      extractedCache = null;
      post({ type: 'table-cleared', reqId });
    } else if (cmd === 'export-inno') {
      const u8 = ensureExtracted(e.data.streamKey);
      const copy = u8.slice(); // keep the cache; transfer the copy
      post({ type: 'inno', reqId, buffer: copy.buffer, byteLength: copy.length }, [copy.buffer]);
    } else if (cmd === 'export-pcd') {
      const s = streamByKey(e.data.streamKey);
      const u8 = ensureExtracted(e.data.streamKey);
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
      pcapBuf = null; scan = null; tablePacket = null; extractedCache = null;
      post({ type: 'closed', reqId });
    } else {
      throw new Error(`pcap-worker: unknown cmd ${cmd}`);
    }
  } catch (err) {
    post({ type: 'error', reqId, message: String((err && err.message) || err) });
  }
};