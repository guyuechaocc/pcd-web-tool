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
 * 底层 API（流式 / 自定义处理）:
 *   import { InnoPcReader, MODELS, createDecodeContext, decodePacketPoints } from '...';
 *
 * 坐标系默认右手系: X=前, Y=左, Z=上（与 SDK coordinate_system=1 一致）。
 * NPS 毫米级精修校正默认开启（与 SDK 输出逐点一致）；不做 CRC32C 校验。
 */

import { InnoPcReader } from './reader.js';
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