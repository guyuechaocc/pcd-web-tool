/**
 * seyond-parser — Seyond .inno_pc 点云文件纯 JS 解析库
 *
 * 零依赖 ES module，浏览器 / Node / Web Worker 通用。
 * 基于 seyond-lite-sdk (https://github.com/Seyond-Inc/seyond-lite-sdk) 的
 * packet 格式与解码逻辑重写，支持 7 种雷达:
 *   Falcon K / Robin W / Robin W1.4 / Robin E1X / Robin E2 / Robin E2X / Hummingbird D1
 *
 * 高层 API:
 *   import { parseInnoPc } from './seyond-parser/index.js';
 *   const result = parseInnoPc(arrayBuffer, { returns: 'first' });
 *   // result.frames[i].points: Float32Array [x,y,z,intensity] × count
 *
 *   import { scanInnoPc } from './seyond-parser/index.js';
 *   const { inno, stream } = scanInnoPc(arrayBuffer); // 只扫包头，不解码点云
 *   // stream 与 scanPcap 的流同构，可交给 decodeFrameFromStream 按需单帧解码
 *
 * 底层 API（流式 / 自定义处理）:
 *   import { InnoPcReader, MODELS, createDecodeContext, decodePacketPoints } from '...';
 *
 * 坐标系默认右手系: X=前, Y=左, Z=上（与 SDK coordinate_system=1 一致）。
 * NPS 毫米级精修校正默认开启（与 SDK 输出逐点一致）；不做 CRC32C 校验。
 */

import { InnoPcReader, ItemType } from './reader.js';
import { HvAngleTable, HbAngleTable, RingIdTable, HV_TABLE_HEADER_SIZE } from './tables.js';
import { MODELS, modelForItemType, createDecodeContext, decodePacketPoints } from './decoders.js';

export {
  InnoPcReader,
  ItemType,
  ReturnMode,
  MAGIC_DATA_PACKET,
  MAGIC_STATUS_PACKET,
  parseCommonHeader,
  parseDataHeader,
} from './reader.js';
export {
  HvAngleTable,
  HbAngleTable,
  RingIdTable,
  RAD_PER_ANGLE_UNIT,
  ANGLE_UNIT_PER_DEGREE,
} from './tables.js';
export { MODELS, modelForItemType, createDecodeContext, decodePacketPoints } from './decoders.js';

/** 表 item type → 型号（表 packet 可能先于数据 packet 出现） */
const TABLE_TO_MODEL = new Map();
for (const model of Object.values(MODELS)) {
  TABLE_TO_MODEL.set(model.tableType, model);
}

/** 可增长的点缓冲，stride 4: [x, y, z, intensity] */
class PointSink {
  constructor(initialCapacity = 1 << 16) {
    this.data = new Float32Array(initialCapacity * 4);
    this.count = 0;
  }

  push(x, y, z, intensity) {
    if (this.count === this.data.length / 4) {
      const bigger = new Float32Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    const o = this.count * 4;
    this.data[o] = x;
    this.data[o + 1] = y;
    this.data[o + 2] = z;
    this.data[o + 3] = intensity;
    this.count++;
  }

  /** 输出有效区间的拷贝（或按需均匀抽稀） */
  finish(maxPoints) {
    const n = this.count;
    if (maxPoints > 0 && n > maxPoints) {
      const out = new Float32Array(maxPoints * 4);
      const step = n / maxPoints;
      for (let i = 0; i < maxPoints; i++) {
        const src = Math.floor(i * step) * 4;
        const dst = i * 4;
        out[dst] = this.data[src];
        out[dst + 1] = this.data[src + 1];
        out[dst + 2] = this.data[src + 2];
        out[dst + 3] = this.data[src + 3];
      }
      return out;
    }
    return this.data.slice(0, n * 4);
  }
}

/**
 * 解析整个 .inno_pc 文件。
 *
 * @param {ArrayBuffer|Uint8Array} input 文件内容
 * @param {object} [opts]
 * @param {'first'|'second'|'all'} [opts.returns='first'] 双回波文件取第几回波
 * @param {'right-hand'|'lidar'} [opts.coordinate='right-hand'] 输出坐标系
 * @param {number} [opts.maxPointsPerFrame=1000000] 每帧点数上限（均匀抽稀，0=不限制）
 * @param {boolean} [opts.nps=true] NPS 毫米级精修校正（与 SDK 默认输出一致）
 * @returns {{
 *   lidarType: string, lidarName: string, intensityMax: number,
 *   packetCount: number, dataPacketCount: number, skippedPackets: number,
 *   frameCount: number, hasAngleTable: boolean,
 *   frames: Array<{index:number, timestamp:number, count:number, sourceCount:number,
 *                  points:Float32Array, packetCount:number, isComplete:boolean, sampled:boolean}>
 * }}
 */
export function parseInnoPc(input, opts = {}) {
  const options = {
    returns: opts.returns || 'first',
    coordinate: opts.coordinate || 'right-hand',
    maxPointsPerFrame: opts.maxPointsPerFrame ?? 1_000_000,
    nps: opts.nps !== false,
  };

  const reader = new InnoPcReader(input);
  const ctx = createDecodeContext();

  let model = null;
  let packetCount = 0;
  let dataPacketCount = 0;
  let skippedPackets = 0;

  const frames = [];
  let sink = null;
  let frameMeta = null;

  const finalizeFrame = () => {
    if (!sink || !frameMeta) return;
    const points = sink.finish(options.maxPointsPerFrame);
    frames.push({
      index: frameMeta.index,
      timestamp: frameMeta.timestamp,
      count: points.length / 4,
      sourceCount: sink.count,
      points,
      packetCount: frameMeta.packetCount,
      isComplete: frameMeta.lastFlag === 1 && frameMeta.packetCount === frameMeta.maxSubIdx + 1,
      sampled: sink.count > options.maxPointsPerFrame && options.maxPointsPerFrame > 0,
    });
    sink = null;
    frameMeta = null;
  };

  const loadTable = (pkt) => {
    const tableModel = TABLE_TO_MODEL.get(pkt.header.type);
    if (!tableModel) return false;
    if (!model) model = tableModel;
    if (tableModel !== model) return false; // 混合型号文件: 忽略其它型号的表
    const { dv, offset, header } = pkt;
    if (tableModel.angleSource === 'hv') {
      if (!ctx.hvTable) ctx.hvTable = new HvAngleTable(tableModel.sets, tableModel.channels);
      ctx.hvTable.load(dv, offset + tableModel.headerSize + HV_TABLE_HEADER_SIZE);
    } else if (tableModel.angleSource === 'hb') {
      if (!ctx.hbTable) ctx.hbTable = new HbAngleTable();
      ctx.hbTable.load(dv, offset + tableModel.headerSize + HV_TABLE_HEADER_SIZE);
    } else if (tableModel.angleSource === 'packet') {
      // Falcon ring id 表: 54B FKDataPacket 头 + 256B 表
      if (!ctx.ringIdTable) ctx.ringIdTable = new RingIdTable();
      ctx.ringIdTable.load(dv, offset + tableModel.headerSize, header.scannerDirection);
    }
    return true;
  };

  for (const pkt of reader.packets()) {
    packetCount++;
    if (pkt.kind !== 'data') {
      skippedPackets++; // status packet
      continue;
    }
    const { header } = pkt;

    if (loadTable(pkt)) continue;

    const pktModel = modelForItemType(header.type);
    if (!pktModel || (model && pktModel !== model)) {
      skippedPackets++; // message / log / 其它型号
      continue;
    }
    if (!model) model = pktModel;
    dataPacketCount++;

    // 帧边界: idx 变化即发布上一帧（对应 parser.hpp::checkAndPublishFrame）
    if (frameMeta && header.idx !== frameMeta.index) {
      finalizeFrame();
    }
    if (!frameMeta) {
      frameMeta = {
        index: header.idx,
        timestamp: header.tsStartUs / 1e6,
        packetCount: 0,
        maxSubIdx: 0,
        lastFlag: 0,
      };
      sink = new PointSink();
    }
    frameMeta.packetCount++;
    if (header.subIdx > frameMeta.maxSubIdx) frameMeta.maxSubIdx = header.subIdx;
    if (header.isLastSubFrame) frameMeta.lastFlag = 1;

    decodePacketPoints(pkt, model, ctx, sink, options);
  }
  finalizeFrame();

  if (!model || dataPacketCount === 0) {
    throw new Error('inno_pc: no supported point cloud data packet found');
  }

  return {
    lidarType: model.key,
    lidarName: model.name,
    intensityMax: model.intensityMax,
    packetCount,
    dataPacketCount,
    skippedPackets,
    frameCount: frames.length,
    hasAngleTable: Boolean(ctx.hvTable?.loaded || ctx.hbTable?.loaded),
    frames,
  };
}

/**
 * 扫描 .inno_pc 文件，输出文件概览与单流统计（只读 packet 头，不解码点云，
 * 无需角度表）。.inno_pc 文件本身就是 extractStream 的输出格式（原始 packet
 * 顺序拼接），因此返回的 stream 与 scanPcap 的流对象同构：
 *   - key 固定 'file'，网络相关字段（srcIp / 端口 / 延迟）为 null
 *   - frames[].start/end 为文件内字节范围，可直接交给
 *     decodeFrameFromStream(fileBytes, stream, frameIndex, opts) 按需单帧解码
 *   - 丢包统计对照 SDK parser.hpp::checkAndPublishFrame（expected = maxSubIdx+1）
 *
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {{
 *   inno: {byteLength:number, packetCount:number, dataPacketCount:number,
 *          statusPacketCount:number, tablePacketCount:number, messagePacketCount:number,
 *          otherPacketCount:number, frameCount:number, incompleteFrameCount:number,
 *          firstTs:number|null, lastTs:number|null, durationSec:number,
 *          firstTsStartUs:number|null, lastTsStartUs:number|null},
 *   stream: object,
 * }}
 */
export function scanInnoPc(input) {
  const reader = new InnoPcReader(input);
  const s = {
    key: 'file',
    srcIp: null, dstIp: null, dstPort: null,
    dataPort: null, statusPort: null, messagePort: null,
    model: null, lidarType: null, lidarName: null,
    needsAngleTable: false, hasAngleTable: false, tableRange: null,
    packetCount: 0, dataPacketCount: 0, statusPacketCount: 0,
    tablePacketCount: 0, messagePacketCount: 0, otherPacketCount: 0,
    fragmentedPackets: 0, byteLength: 0,
    frameCount: 0, incompleteFrameCount: 0, frames: [], framesTruncated: false,
    expectedPackets: 0, lostPackets: 0, lossRate: null,
    firstTs: null, lastTs: null,
    firstTsStartUs: null, lastTsStartUs: null,
    latencyUs: null,
  };
  let frame = null;
  const tables = [];

  const setModel = (model) => {
    s.model = {
      key: model.key, name: model.name,
      tableType: model.tableType, angleSource: model.angleSource,
    };
    s.lidarType = model.key;
    s.lidarName = model.name;
    s.needsAngleTable = model.angleSource !== 'packet';
  };

  // 帧收尾（完整性判定与 parseInnoPc / scanPcap 一致: lastFlag + subIdx 连续）
  const finalizeFrame = (end) => {
    if (!frame) return;
    s.frameCount++;
    const isComplete = frame.lastFlag === 1 && frame.packetCount === frame.maxSubIdx + 1;
    if (!isComplete) s.incompleteFrameCount++;
    const expected = frame.maxSubIdx + 1;
    const lost = Math.max(0, expected - frame.packetCount);
    s.expectedPackets += expected;
    s.lostPackets += lost;
    if (s.frames.length < 100000) {
      s.frames.push({
        index: frame.idx, start: frame.start, end,
        timestamp: frame.timestamp, packetCount: frame.packetCount, isComplete,
        expectedPackets: expected, lostPackets: lost,
      });
    } else {
      s.framesTruncated = true;
    }
    frame = null;
  };

  for (const pkt of reader.packets()) {
    const packetStart = pkt.offset; // 文件内偏移 == 提取流内偏移
    s.packetCount++;
    s.byteLength += pkt.size;
    if (pkt.kind !== 'data') {
      s.statusPacketCount++;
      continue;
    }
    const header = pkt.header;
    if (s.firstTsStartUs === null) s.firstTsStartUs = header.tsStartUs;
    s.lastTsStartUs = header.tsStartUs;

    if (header.type === ItemType.MESSAGE || header.type === ItemType.MESSAGE_LOG) {
      s.messagePacketCount++;
      continue;
    }
    const tableModel = TABLE_TO_MODEL.get(header.type);
    if (tableModel) {
      s.tablePacketCount++;
      if (tables.length < 16) tables.push({ type: header.type, start: packetStart, end: packetStart + pkt.size });
      if (!s.model) setModel(tableModel);
      if (s.model && header.type === s.model.tableType) s.hasAngleTable = true;
      continue;
    }
    const pktModel = modelForItemType(header.type);
    if (!pktModel || (s.model && pktModel.key !== s.model.key)) {
      s.otherPacketCount++; // 未知类型 / 混合型号
      continue;
    }
    if (!s.model) setModel(pktModel);
    s.dataPacketCount++;

    // 帧边界: idx 变化即收尾上一帧（end 取新 packet 之前的字节位置）
    if (frame && header.idx !== frame.idx) finalizeFrame(packetStart);
    if (!frame) {
      frame = {
        idx: header.idx, start: packetStart, timestamp: header.tsStartUs / 1e6,
        packetCount: 0, maxSubIdx: 0, lastFlag: 0,
      };
    }
    frame.packetCount++;
    if (header.subIdx > frame.maxSubIdx) frame.maxSubIdx = header.subIdx;
    if (header.isLastSubFrame) frame.lastFlag = 1;
  }
  finalizeFrame(s.byteLength);

  if (!s.model || s.dataPacketCount === 0) {
    throw new Error('inno_pc: no supported point cloud data packet found');
  }
  if (s.expectedPackets > 0) s.lossRate = s.lostPackets / s.expectedPackets;
  const t = tables.find((x) => x.type === s.model.tableType);
  if (t) s.tableRange = { start: t.start, end: t.end };
  s.firstTs = s.firstTsStartUs !== null ? s.firstTsStartUs / 1e6 : null;
  s.lastTs = s.lastTsStartUs !== null ? s.lastTsStartUs / 1e6 : null;

  return {
    inno: {
      byteLength: reader.byteLength,
      packetCount: s.packetCount,
      dataPacketCount: s.dataPacketCount,
      statusPacketCount: s.statusPacketCount,
      tablePacketCount: s.tablePacketCount,
      messagePacketCount: s.messagePacketCount,
      otherPacketCount: s.otherPacketCount,
      frameCount: s.frameCount,
      incompleteFrameCount: s.incompleteFrameCount,
      firstTs: s.firstTs,
      lastTs: s.lastTs,
      durationSec: s.firstTs !== null ? s.lastTs - s.firstTs : 0,
      firstTsStartUs: s.firstTsStartUs,
      lastTsStartUs: s.lastTsStartUs,
    },
    stream: s,
  };
}