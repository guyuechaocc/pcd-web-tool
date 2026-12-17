/**
 * seyond-parser — pcap 抓包文件提取层
 *
 * 剥离 pcap 容器 + Ethernet / VLAN / IPv4 / IPv6 / UDP 封装（含 IP 分片重组），
 * 提取 Seyond 原始 packet 流，复用 .inno_pc 解码管线（parseInnoPc）。
 * 逻辑对照 seyond-lite-sdk/seyond/source/pcap_source.hpp，差异:
 *   - 无需配置 source_ip: 按 payload magic 自动识别雷达流，按 srcIp 分组
 *     （同一雷达的数据 / 状态 / 消息 packet 走不同源端口，归入同一流）
 *   - 分片重组缓冲动态增长（SDK 为固定 64KB 槽位），上限 64KB（IP tot_len 为 u16）
 *   - 额外支持 IPv6（SDK 仅 IPv4）: 直连 UDP / 常见扩展头 / 分片重组，
 *     ::ffff:a.b.c.d 映射地址按 IPv4 归并
 *
 * 角度表经 HTTP 下发，不会出现在 UDP 流中: Compact 系列解码需要外部表 packet
 * （opts.tablePacket，带 InnoDataPacket 头的完整表 packet），拼接到提取流头部。
 *
 * 高层 API:
 *   import { scanPcap, extractStream, parsePcap } from './seyond-parser/pcap.js';
 *   const scan = scanPcap(arrayBuffer);            // 只读统计，不解码点云
 *   const u8 = extractStream(ab, streamKey, { tablePacket }); // → .inno_pc 内容
 *   const result = parsePcap(ab, { tablePacket }); // 提取 + 解码（同 parseInnoPc）
 *
 * 仅支持 classic pcap（µs / ns，大小端）+ Ethernet 链路层；pcapng 报错提示。
 */

import {
  COMMON_HEADER_SIZE,
  DATA_HEADER_SIZE,
  MAGIC_DATA_PACKET,
  MAGIC_STATUS_PACKET,
  parseCommonHeader,
  parseDataHeader,
} from './reader.js?v=3';
import { MODELS, modelForItemType } from './decoders.js?v=3';
import { parseInnoPc } from './index.js?v=3';

export const PCAP_MAGIC_US = 0xa1b2c3d4; // classic pcap, 微秒
export const PCAP_MAGIC_NS = 0xa1b23c4d; // classic pcap, 纳秒

const LINKTYPE_ETHERNET = 1;
const MAX_IP_DATAGRAM = 65536; // IP tot_len 是 u16，重组结果不可能超过 64KB
const FRAG_CACHE_MAX = 256; // 未完成分片缓存上限（SDK 为 64 槽）

/** 表 item type → 型号（表 packet 也可能先于数据 packet 出现） */
const TABLE_TO_MODEL = new Map();
for (const model of Object.values(MODELS)) {
  TABLE_TO_MODEL.set(model.tableType, model);
}

/** item type 是否为角度表 / ring id 表 */
function isTableItem(type) {
  return TABLE_TO_MODEL.has(type);
}

/** item type 是否为 message / log */
function isMessageItem(type) {
  return type === 2 || type === 3;
}

function formatIp(dv, off) {
  return `${dv.getUint8(off)}.${dv.getUint8(off + 1)}.${dv.getUint8(off + 2)}.${dv.getUint8(off + 3)}`;
}

/** IPv6 地址格式化（::ffff:a.b.c.d 映射地址输出 IPv4，便于与 IPv4 流归并） */
function formatIpv6(dv, off) {
  let mapped = true;
  for (let i = 0; i < 10; i++) {
    if (dv.getUint8(off + i) !== 0) { mapped = false; break; }
  }
  if (mapped && dv.getUint16(off + 10, false) === 0xffff) return formatIp(dv, off + 12);
  const groups = [];
  for (let i = 0; i < 8; i++) groups.push(dv.getUint16(off + i * 2, false));
  let bestStart = -1, bestLen = 0, curStart = -1, curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart < 0) curStart = i;
      curLen++;
      if (curLen > bestLen) { bestStart = curStart; bestLen = curLen; }
    } else { curStart = -1; curLen = 0; }
  }
  const hex = (g) => g.toString(16);
  if (bestLen < 2) return groups.map(hex).join(':');
  return groups.slice(0, bestStart).map(hex).join(':') + '::' + groups.slice(bestStart + bestLen).map(hex).join(':');
}

/**
 * IPv4 头解析 → 统一数据报描述符（对照 SDK iphdr 处理）。
 * 返回 null 表示跳过；truncated 标记抓包截断。
 */
function parseIpv4(dv, ipOff, end) {
  if (ipOff + 20 > end) return null;
  const verIhl = dv.getUint8(ipOff);
  if (verIhl >> 4 !== 4) return null;
  const ihl = (verIhl & 15) * 4;
  if (ihl < 20 || ipOff + ihl > end) return null;
  if (dv.getUint8(ipOff + 9) !== 17) return null; // UDP only
  const totLen = dv.getUint16(ipOff + 2, false);
  if (totLen < ihl) return null;
  if (ipOff + totLen > end) return { truncated: true };
  const fragOff = dv.getUint16(ipOff + 6, false);
  return {
    srcIp: formatIp(dv, ipOff + 12),
    dstIp: formatIp(dv, ipOff + 16),
    id: dv.getUint16(ipOff + 4, false),
    fragOffset: (fragOff & 0x1fff) << 3,
    moreFrags: (fragOff & 0x2000) !== 0,
    l3Len: ihl,
    totLen,
    ipOff,
    udpOff: ipOff + ihl,
  };
}

/**
 * IPv6 头解析 → 统一数据报描述符。
 * 支持直连 UDP 与常见扩展头链（hop-by-hop / routing / destination options），
 * 以及分片头（44）重组；AH / ESP 等无法解析的跳过。
 */
function parseIpv6(dv, ipOff, end) {
  if (ipOff + 40 > end) return null;
  if (dv.getUint8(ipOff) >> 4 !== 6) return null;
  const payloadLen = dv.getUint16(ipOff + 4, false);
  if (payloadLen === 0) return null; // jumbogram 不支持
  const totLen = 40 + payloadLen;
  if (ipOff + totLen > end) return { truncated: true };
  const limit = ipOff + totLen;
  let next = dv.getUint8(ipOff + 6);
  let off = ipOff + 40;
  let l3Len = 40;
  let fragOffset = 0, moreFrags = false, id = 0;
  while (next !== 17) {
    if (next === 44) { // fragment header（固定 8B）
      if (off + 8 > limit) return null;
      const fo = dv.getUint16(off + 2, false);
      fragOffset = fo & 0xfff8; // 字段本身已 <<3
      moreFrags = (fo & 1) !== 0;
      id = dv.getUint32(off + 4, false);
      l3Len += 8;
      off += 8;
      break; // 分片部分从 off 开始，首片含 UDP 头
    }
    if (next === 0 || next === 43 || next === 60) {
      if (off + 2 > limit) return null;
      const extLen = 8 + dv.getUint8(off + 1) * 8;
      if (off + extLen > limit) return null;
      next = dv.getUint8(off);
      l3Len += extLen;
      off += extLen;
      continue;
    }
    return null; // 其它扩展头（AH / ESP / mobility…）跳过
  }
  return {
    srcIp: formatIpv6(dv, ipOff + 8),
    dstIp: formatIpv6(dv, ipOff + 24),
    id, fragOffset, moreFrags, l3Len, totLen, ipOff,
    udpOff: off, // fragOffset===0 时即 UDP 头位置
  };
}

/**
 * classic pcap 容器读取器。
 * 全局头 24B（magic 决定字节序与时间戳精度），每记录 16B 头 + 数据。
 */
export class PcapReader {
  /** @param {ArrayBuffer|Uint8Array} input */
  constructor(input) {
    if (input instanceof ArrayBuffer) {
      this.u8 = new Uint8Array(input);
    } else if (ArrayBuffer.isView(input)) {
      this.u8 = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else {
      throw new TypeError('PcapReader: expected ArrayBuffer or typed array');
    }
    this.dv = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength);
    this.byteLength = this.u8.byteLength;
    if (this.byteLength < 24) {
      throw new Error('pcap: file too short (global header is 24 bytes)');
    }
    // pcapng: 块类型 0x0A0D0D0A（字节序无关的字节序列）
    if (this.u8[0] === 0x0a && this.u8[1] === 0x0d && this.u8[2] === 0x0d && this.u8[3] === 0x0a) {
      throw new Error('pcap: pcapng is not supported; re-save as classic pcap (Wireshark: Save As → pcap)');
    }
    const magic = this.dv.getUint32(0, true);
    if (magic === PCAP_MAGIC_US) {
      this.le = true; this.tsDiv = 1e6;
    } else if (magic === 0xd4c3b2a1) {
      this.le = false; this.tsDiv = 1e6;
    } else if (magic === PCAP_MAGIC_NS) {
      this.le = true; this.tsDiv = 1e9;
    } else if (magic === 0x4d3cb2a1) {
      this.le = false; this.tsDiv = 1e9;
    } else {
      throw new Error(`pcap: bad magic 0x${magic.toString(16)} (not a classic pcap file)`);
    }
    this.tsResolution = this.tsDiv === 1e6 ? 'us' : 'ns';
    this.snaplen = this.dv.getUint32(16, this.le);
    this.linkType = this.dv.getUint32(20, this.le) & 0xffff;
    if (this.linkType !== LINKTYPE_ETHERNET) {
      throw new Error(`pcap: unsupported link type ${this.linkType} (only Ethernet is supported)`);
    }
  }

  /**
   * 顺序迭代所有抓包记录。
   * @yields {{ts:number, tsSec:number, tsFrac:number, inclLen:number, origLen:number, offset:number, dv:DataView}}
   */
  *records() {
    const len = this.byteLength;
    const dv = this.dv;
    const le = this.le;
    let pos = 24;
    while (pos + 16 <= len) {
      const tsSec = dv.getUint32(pos, le);
      const tsFrac = dv.getUint32(pos + 4, le);
      const inclLen = dv.getUint32(pos + 8, le);
      const origLen = dv.getUint32(pos + 12, le);
      if (pos + 16 + inclLen > len) {
        throw new Error(`pcap: truncated record at offset ${pos} (incl_len ${inclLen}, ${len - pos - 16} bytes left)`);
      }
      yield {
        ts: tsSec + tsFrac / this.tsDiv,
        tsSec, tsFrac, inclLen, origLen,
        offset: pos + 16,
        dv,
      };
      pos += 16 + inclLen;
    }
    // 尾部不足 16B 的填充忽略（部分抓包工具会写 padding）
  }
}

/**
 * UDP payload 迭代器（协议剥离 + IP 分片重组，对照 PcapSource::splitRawFile）。
 * stats 为可选累计对象: recordCount / udpCount / fragmentedCount /
 * skippedRecords / truncatedRecords / firstTs / lastTs。
 * @yields {{ts:number, srcIp:string, dstIp:string, srcPort:number, dstPort:number,
 *           u8:Uint8Array, offset:number, size:number, fragmented:boolean}}
 */
function* udpPayloads(reader, stats) {
  const u8 = reader.u8;
  const dv = reader.dv;
  const frags = new Map(); // key: srcIp + ':' + ipId
  if (stats) {
    stats.recordCount = 0; stats.udpCount = 0; stats.fragmentedCount = 0;
    stats.skippedRecords = 0; stats.truncatedRecords = 0;
    stats.firstTs = null; stats.lastTs = null;
  }

  for (const rec of reader.records()) {
    if (stats) {
      stats.recordCount++;
      if (stats.firstTs === null) stats.firstTs = rec.ts;
      stats.lastTs = rec.ts;
    }
    const base = rec.offset;
    const end = base + rec.inclLen;
    const skip = () => { if (stats) stats.skippedRecords++; };
    if (rec.inclLen < 14) { skip(); continue; }

    // Ethernet（可选单层 VLAN，与 SDK 一致；QinQ 不支持）
    let etherType = dv.getUint16(base + 12, false);
    let ipOff = base + 14;
    if (etherType === 0x8100) {
      if (end < base + 18) { skip(); continue; }
      // base+14 是 TCI，base+16 是内层 ether_type
      etherType = dv.getUint16(base + 16, false);
      ipOff = base + 18;
    }
    let d;
    if (etherType === 0x0800) d = parseIpv4(dv, ipOff, end);
    else if (etherType === 0x86dd) d = parseIpv6(dv, ipOff, end);
    else { skip(); continue; }
    if (!d) { skip(); continue; }
    if (d.truncated) {
      if (stats) stats.truncatedRecords++; // 抓包截断（incl_len < orig_len）
      continue;
    }

    if (!d.moreFrags && d.fragOffset === 0) {
      // 完整 UDP 数据报
      if (d.totLen < d.l3Len + 8 || d.udpOff + 8 > d.ipOff + d.totLen) { skip(); continue; }
      const srcPort = dv.getUint16(d.udpOff, false);
      const dstPort = dv.getUint16(d.udpOff + 2, false);
      const udpLen = dv.getUint16(d.udpOff + 4, false);
      const payloadLen = Math.min(udpLen - 8, d.totLen - d.l3Len - 8);
      if (payloadLen <= 0) { skip(); continue; }
      if (stats) stats.udpCount++;
      yield {
        ts: rec.ts, srcIp: d.srcIp, dstIp: d.dstIp, srcPort, dstPort,
        u8, offset: d.udpOff + 8, size: payloadLen, fragmented: false,
      };
      continue;
    }

    // IP 分片重组（按 srcIp + id 缓存，顺序拼接，乱序丢弃；IPv4 / IPv6 共用）
    const key = `${d.srcIp}:${d.id}`;
    let buf = frags.get(key);
    if (!buf) {
      buf = { expected: 0, len: 0, chunks: [], srcPort: 0, dstPort: 0 };
      frags.set(key, buf);
      if (frags.size > FRAG_CACHE_MAX) frags.delete(frags.keys().next().value);
    }
    if (d.fragOffset !== buf.expected) {
      if (d.fragOffset !== 0) { frags.delete(key); skip(); continue; }
      buf.expected = 0; buf.len = 0; buf.chunks.length = 0; // 乱序后从头开始
    }
    let payloadOff = d.ipOff + d.l3Len;
    if (d.fragOffset === 0) {
      if (d.totLen < d.l3Len + 8) { skip(); continue; }
      payloadOff = d.udpOff + 8; // 首片含 UDP 头
      buf.srcPort = dv.getUint16(d.udpOff, false);
      buf.dstPort = dv.getUint16(d.udpOff + 2, false);
    }
    const payloadLen = d.ipOff + d.totLen - payloadOff;
    if (payloadLen <= 0 || buf.len + payloadLen > MAX_IP_DATAGRAM) {
      frags.delete(key);
      skip();
      continue;
    }
    buf.chunks.push(u8.subarray(payloadOff, d.ipOff + d.totLen));
    buf.len += payloadLen;
    buf.expected += d.totLen - d.l3Len;
    if (d.moreFrags) continue;

    const out = new Uint8Array(buf.len);
    let o = 0;
    for (const c of buf.chunks) { out.set(c, o); o += c.length; }
    frags.delete(key);
    if (stats) { stats.udpCount++; stats.fragmentedCount++; }
    yield {
      ts: rec.ts, srcIp: d.srcIp, dstIp: d.dstIp, srcPort: buf.srcPort, dstPort: buf.dstPort,
      u8: out, offset: 0, size: out.length, fragmented: true,
    };
  }
}

/**
 * Seyond packet 迭代器: UDP payload 内按 magic + size 顺序切分
 * （一个数据报通常一个 packet，兼容多个 / 尾部填充）。
 * @yields {{ts:number, srcIp:string, dstIp:string, srcPort:number, dstPort:number,
 *           u8:Uint8Array, offset:number, size:number, fragmented:boolean,
 *           kind:'data'|'status', header:object, dv:DataView}}
 */
function* innoPackets(reader, stats) {
  if (stats) { stats.badMagicPayloads = 0; stats.truncatedPackets = 0; }
  for (const udp of udpPayloads(reader, stats)) {
    // DataView 定位到 payload 起点（非分片时 u8 是整个文件缓冲，offset 为绝对偏移）
    const dv = new DataView(udp.u8.buffer, udp.u8.byteOffset + udp.offset, udp.size);
    let pos = 0;
    while (pos + COMMON_HEADER_SIZE <= udp.size) {
      const magic = dv.getUint16(pos, true);
      if (magic !== MAGIC_DATA_PACKET && magic !== MAGIC_STATUS_PACKET) {
        if (stats) stats.badMagicPayloads++;
        break; // 非雷达 payload / 尾部填充
      }
      const size = dv.getUint32(pos + 10, true);
      if (size < COMMON_HEADER_SIZE || pos + size > udp.size) {
        if (stats) stats.truncatedPackets++;
        break;
      }
      const kind = magic === MAGIC_DATA_PACKET ? 'data' : 'status';
      if (kind === 'data' && size < DATA_HEADER_SIZE) {
        if (stats) stats.truncatedPackets++;
        break;
      }
      const header = kind === 'data' ? parseDataHeader(dv, pos) : parseCommonHeader(dv, pos);
      yield { ...udp, offset: udp.offset + pos, size, kind, header, dv };
      pos += size;
    }
  }
}

/** 新建流统计对象（按 srcIp 分组: 同一雷达的数据 / 状态 / 消息走不同源端口） */
function newStream(pkt) {
  return {
    key: pkt.srcIp,
    srcIp: pkt.srcIp,
    dstIp: pkt.dstIp, dstPort: pkt.dstPort,
    dataPort: null, statusPort: null, messagePort: null,
    model: null, lidarType: null, lidarName: null,
    needsAngleTable: false, hasAngleTable: false, tableRange: null,
    packetCount: 0, dataPacketCount: 0, statusPacketCount: 0,
    tablePacketCount: 0, messagePacketCount: 0, otherPacketCount: 0,
    fragmentedPackets: 0, byteLength: 0,
    frameCount: 0, incompleteFrameCount: 0, frames: [], framesTruncated: false,
    expectedPackets: 0, lostPackets: 0, lossRate: null,
    firstTs: pkt.ts, lastTs: pkt.ts,
    firstTsStartUs: null, lastTsStartUs: null,
    latencyUs: null,
    _frame: null, _tables: [],
    _latSum: 0, _latCount: 0, _latMin: Infinity, _latMax: -Infinity,
  };
}

/**
 * 帧收尾（完整性判定与 parseInnoPc 一致: lastFlag + subIdx 连续）。
 * start/end 为该帧在本流提取流（extractStream 输出，不含外部表）中的字节范围，
 * 供按帧切片解码 / 导出 PCD。
 * 丢包统计对照 SDK parser.hpp::checkAndPublishFrame:
 *   expected = sub_idx + 1, lost = expected − 实收 packet 数（按帧累计）。
 */
function finalizeStreamFrame(s, end) {
  const f = s._frame;
  if (!f) return;
  s.frameCount++;
  const isComplete = f.lastFlag === 1 && f.packetCount === f.maxSubIdx + 1;
  if (!isComplete) s.incompleteFrameCount++;
  const expected = f.maxSubIdx + 1;
  const lost = Math.max(0, expected - f.packetCount);
  s.expectedPackets += expected;
  s.lostPackets += lost;
  if (s.frames.length < 100000) {
    s.frames.push({
      index: f.idx, start: f.start, end,
      timestamp: f.timestamp, packetCount: f.packetCount, isComplete,
      expectedPackets: expected, lostPackets: lost,
    });
  } else {
    s.framesTruncated = true;
  }
  s._frame = null;
}

/** 累计一个 packet 到流统计 */
function updateStream(s, pkt) {
  const packetStart = s.byteLength;
  s.packetCount++;
  s.byteLength += pkt.size;
  s.lastTs = pkt.ts;
  if (pkt.fragmented) s.fragmentedPackets++;
  if (pkt.kind !== 'data') {
    s.statusPacketCount++;
    if (s.statusPort === null) s.statusPort = pkt.srcPort;
    return;
  }
  const header = pkt.header;
  if (s.firstTsStartUs === null) s.firstTsStartUs = header.tsStartUs;
  s.lastTsStartUs = header.tsStartUs;

  if (isMessageItem(header.type)) {
    s.messagePacketCount++;
    if (s.messagePort === null) s.messagePort = pkt.srcPort;
    return;
  }
  if (isTableItem(header.type)) {
    s.tablePacketCount++;
    if (s._tables.length < 16) s._tables.push({ type: header.type, start: packetStart, end: s.byteLength });
    const tableModel = TABLE_TO_MODEL.get(header.type);
    if (!s.model) setStreamModel(s, tableModel);
    if (s.model && header.type === s.model.tableType) s.hasAngleTable = true;
    return;
  }
  const pktModel = modelForItemType(header.type);
  if (!pktModel || (s.model && pktModel.key !== s.model.key)) {
    s.otherPacketCount++; // 未知类型 / 混合型号
    return;
  }
  if (!s.model) setStreamModel(s, pktModel);
  s.dataPacketCount++;
  if (s.dataPort === null) {
    s.dataPort = pkt.srcPort;
    s.dstIp = pkt.dstIp; // 以数据 packet 的目的地址为准
    s.dstPort = pkt.dstPort;
  }

  // 延迟: pcap 时间戳 − 包内 ts_start_us（对应 SDK 写 topic 字段的逻辑）。
  // 仅当 ts_start_us 为 epoch 微秒（>= 1e14 ≈ 1973 年之后）时统计；
  // 部分固件（如 Robin W）上报开机相对时间，与 pcap 时间戳不可比。
  if (header.tsStartUs >= 1e14) {
    const diffUs = pkt.ts * 1e6 - header.tsStartUs;
    s._latCount++;
    s._latSum += diffUs;
    if (diffUs < s._latMin) s._latMin = diffUs;
    if (diffUs > s._latMax) s._latMax = diffUs;
  }

  // 帧边界: idx 变化即收尾上一帧（end 取新 packet 之前的字节位置）
  if (s._frame && header.idx !== s._frame.idx) finalizeStreamFrame(s, packetStart);
  if (!s._frame) {
    s._frame = {
      idx: header.idx, start: packetStart, timestamp: header.tsStartUs / 1e6,
      packetCount: 0, maxSubIdx: 0, lastFlag: 0,
    };
  }
  s._frame.packetCount++;
  if (header.subIdx > s._frame.maxSubIdx) s._frame.maxSubIdx = header.subIdx;
  if (header.isLastSubFrame) s._frame.lastFlag = 1;
}

function setStreamModel(s, model) {
  s.model = {
    key: model.key, name: model.name,
    tableType: model.tableType, angleSource: model.angleSource,
  };
  s.lidarType = model.key;
  s.lidarName = model.name;
  s.needsAngleTable = model.angleSource !== 'packet';
}

function finalizeStream(s) {
  finalizeStreamFrame(s, s.byteLength);
  if (s.expectedPackets > 0) s.lossRate = s.lostPackets / s.expectedPackets;
  if (s._latCount > 0) {
    s.latencyUs = {
      count: s._latCount,
      min: s._latMin,
      max: s._latMax,
      mean: s._latSum / s._latCount,
    };
  }
  if (s.model) {
    const t = s._tables.find((x) => x.type === s.model.tableType);
    if (t) s.tableRange = { start: t.start, end: t.end };
  }
  delete s._frame; delete s._tables;
  delete s._latSum; delete s._latCount; delete s._latMin; delete s._latMax;
}

/**
 * 扫描 pcap，输出文件概览与各雷达流统计（不解码点云，无需角度表）。
 *
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {{
 *   pcap: {byteLength:number, linkType:number, tsResolution:'us'|'ns', snaplen:number,
 *          recordCount:number, udpCount:number, fragmentedCount:number,
 *          skippedRecords:number, truncatedRecords:number,
 *          badMagicPayloads:number, truncatedPackets:number,
 *          firstTs:number|null, lastTs:number|null, durationSec:number},
 *   streams: Array<object>,  // 每流含 frames: [{index,start,end,timestamp,packetCount,isComplete,expectedPackets,lostPackets}]
 * }}                          // start/end 为 extractStream 输出（不含外部表）中的字节范围；
 *                             // 流级丢包统计 expectedPackets / lostPackets / lossRate（对照 SDK checkAndPublishFrame）
 */
export function scanPcap(input) {
  const reader = new PcapReader(input);
  const stats = {};
  const streams = new Map();
  for (const pkt of innoPackets(reader, stats)) {
    let s = streams.get(pkt.srcIp);
    if (!s) { s = newStream(pkt); streams.set(pkt.srcIp, s); }
    updateStream(s, pkt);
  }
  const list = [...streams.values()];
  for (const s of list) finalizeStream(s);
  return {
    pcap: {
      byteLength: reader.byteLength,
      linkType: reader.linkType,
      tsResolution: reader.tsResolution,
      snaplen: reader.snaplen,
      recordCount: stats.recordCount,
      udpCount: stats.udpCount,
      fragmentedCount: stats.fragmentedCount,
      skippedRecords: stats.skippedRecords,
      truncatedRecords: stats.truncatedRecords,
      badMagicPayloads: stats.badMagicPayloads,
      truncatedPackets: stats.truncatedPackets,
      firstTs: stats.firstTs,
      lastTs: stats.lastTs,
      durationSec: stats.firstTs !== null ? stats.lastTs - stats.firstTs : 0,
    },
    streams: list,
  };
}

/**
 * 提取一条雷达流的原始 packet 流（即 .inno_pc 文件内容）。
 * 可选 tablePacket（完整表 packet）拼接到头部，供下游直接解码。
 *
 * @param {ArrayBuffer|Uint8Array} input
 * @param {string} streamKey scanPcap 返回的 stream.key（srcIp）
 * @param {{tablePacket?: Uint8Array}} [opts]
 * @returns {Uint8Array}
 */
export function extractStream(input, streamKey, opts = {}) {
  const reader = new PcapReader(input);
  const table = opts.tablePacket || null;
  let out = new Uint8Array(1 << 20);
  let len = 0;
  if (table) {
    if (out.length < table.length) out = new Uint8Array(table.length * 2);
    out.set(table, 0);
    len = table.length;
  }
  let packetCount = 0;
  for (const pkt of innoPackets(reader, null)) {
    if (pkt.srcIp !== streamKey) continue;
    if (len + pkt.size > out.length) {
      let cap = out.length * 2;
      while (cap < len + pkt.size) cap *= 2;
      const bigger = new Uint8Array(cap);
      bigger.set(out.subarray(0, len));
      out = bigger;
    }
    out.set(pkt.u8.subarray(pkt.offset, pkt.offset + pkt.size), len);
    len += pkt.size;
    packetCount++;
  }
  if (packetCount === 0) {
    throw new Error(`pcap: no Seyond packet found for stream ${streamKey}`);
  }
  return out.slice(0, len);
}

/**
 * 从已提取的流中按帧切片解码（按需单帧，内存与整文件解码无关）。
 * extracted 为 extractStream 的输出；帧字节范围来自 scanPcap 的 stream.frames。
 * 表头优先用 opts.tablePacket（extractStream 已拼在头部），否则用流内表 packet。
 *
 * @param {Uint8Array} extracted
 * @param {object} stream scanPcap 返回的流对象
 * @param {number} frameIndex frames 数组下标
 * @param {object} [opts] 同 parseInnoPc（returns / coordinate / nps / maxPointsPerFrame）+ tablePacket
 * @returns {object} parseInnoPc 结果（frames 只含该帧）
 */
export function decodeFrameFromStream(extracted, stream, frameIndex, opts = {}) {
  const f = stream.frames[frameIndex];
  if (!f) throw new Error(`pcap: frame index ${frameIndex} out of range`);
  const base = opts.tablePacket ? opts.tablePacket.length : 0;
  const slice = extracted.subarray(base + f.start, base + f.end);
  let table = opts.tablePacket || null;
  if (!table && stream.tableRange) {
    table = extracted.subarray(stream.tableRange.start, stream.tableRange.end);
  }
  let buf = slice;
  if (table) {
    buf = new Uint8Array(table.length + slice.length);
    buf.set(table, 0);
    buf.set(slice, table.length);
  }
  return parseInnoPc(buf, opts);
}

/**
 * 校验角度表文件: 必须是带 InnoDataPacket 头的完整表 packet
 * （SDK hv_table_file / get_anglehv_table 导出格式），可原样拼接到流头部。
 *
 * @param {ArrayBuffer|Uint8Array} bytes
 * @param {number|null} expectedType 期望的表 item type（型号 tableType），null 跳过型号检查
 * @returns {{ok:true, header:object}|{ok:false, error:string}}
 */
export function checkAngleTableFile(bytes, expectedType) {
  let u8;
  if (bytes instanceof ArrayBuffer) u8 = new Uint8Array(bytes);
  else if (ArrayBuffer.isView(bytes)) u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  else return { ok: false, error: 'expected ArrayBuffer or typed array' };
  if (u8.length < DATA_HEADER_SIZE) {
    return { ok: false, error: `file too short (${u8.length} bytes, need >= ${DATA_HEADER_SIZE})` };
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = dv.getUint16(0, true);
  if (magic !== MAGIC_DATA_PACKET) {
    return { ok: false, error: `bad magic 0x${magic.toString(16)} (expected 0x176a data packet)` };
  }
  const size = dv.getUint32(10, true);
  if (size !== u8.length) {
    return { ok: false, error: `size mismatch (header says ${size}, file is ${u8.length} bytes)` };
  }
  const header = parseDataHeader(dv, 0);
  if (!isTableItem(header.type)) {
    return { ok: false, error: `not a table packet (item type ${header.type})` };
  }
  if (expectedType != null && header.type !== expectedType) {
    const got = TABLE_TO_MODEL.get(header.type);
    const want = TABLE_TO_MODEL.get(expectedType);
    return {
      ok: false,
      error: `table type mismatch: file is ${got ? got.name : header.type} (type ${header.type}), ` +
        `data needs ${want ? want.name : expectedType} (type ${expectedType})`,
    };
  }
  return { ok: true, header };
}

/**
 * 解析 pcap 中的雷达点云（提取 + 解码，输出同 parseInnoPc，附 pcap 统计）。
 *
 * @param {ArrayBuffer|Uint8Array} input
 * @param {object} [opts]
 * @param {string} [opts.stream] 流 key（默认第一条流）
 * @param {Uint8Array} [opts.tablePacket] 外部角度表 packet（Compact 系列必需）
 * @param {'first'|'second'|'all'} [opts.returns='first']
 * @param {'right-hand'|'lidar'} [opts.coordinate='right-hand']
 * @param {number} [opts.maxPointsPerFrame=1000000]
 * @param {boolean} [opts.nps=true]
 */
export function parsePcap(input, opts = {}) {
  const scan = scanPcap(input);
  if (scan.streams.length === 0) {
    throw new Error('pcap: no Seyond LiDAR stream found (no UDP payload with magic 0x176a/0x186b)');
  }
  const stream = opts.stream
    ? scan.streams.find((s) => s.key === opts.stream)
    : scan.streams[0];
  if (!stream) {
    throw new Error(`pcap: stream ${opts.stream} not found`);
  }
  if (stream.needsAngleTable && !stream.hasAngleTable && !opts.tablePacket) {
    throw new Error(
      `pcap: missing angle hv table for ${stream.lidarName} (type ${stream.model.tableType}); ` +
      'provide opts.tablePacket (a full table packet file)',
    );
  }
  if (opts.tablePacket) {
    const check = checkAngleTableFile(opts.tablePacket, stream.model ? stream.model.tableType : null);
    if (!check.ok) throw new Error(`pcap: invalid table packet: ${check.error}`);
  }
  const u8 = extractStream(input, stream.key, { tablePacket: opts.tablePacket });
  const result = parseInnoPc(u8, opts);
  return { ...result, pcap: scan.pcap, stream, streams: scan.streams };
}