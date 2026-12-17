/**
 * seyond-parser — 各型号 block 解码与球坐标 → XYZ 转换
 *
 * 位域提取严格对照 seyond-lite-sdk/scripts/SeyondParser.lua（逐位写法，
 * 避免 C 位域实现差异），解码逻辑对照 seyond/parser/parser_*.hpp。
 *
 * 雷达原始坐标系: z=前, x=上, y=右
 *   x = d·sin(v), y = d·cos(v)·sin(h), z = d·cos(v)·cos(h)
 * 右手系（默认输出）: X=前, Y=左, Z=上（swap(x,z); y=-y）
 *
 * 注意: 初期版本不做 CRC32C 校验。NPS 毫米级精修校正已实现（nps-tables.js，
 * 与 SDK correction/*.hpp 一致），可用 opts.nps=false 关闭。
 */

import { ItemType, ReturnMode } from './reader.js?v=3';
import {
  RAD_PER_ANGLE_UNIT,
  ANGLE_UNIT_PER_DEGREE,
  ROBINW_CHANNEL_MAPPING,
  ROBINELITE_CHANNEL_MAPPING,
} from './tables.js?v=3';
import { FALCON_NPS, ROBINW_NPS, ROBINELITE_NPS, ROBINE2X_NPS } from './nps-tables.js?v=3';

/** 型号注册表: 数据 item type → 解码参数 */
export const MODELS = {
  [ItemType.SPHERE_POINTCLOUD]: {
    key: 'falcon-k',
    name: 'Falcon K',
    channels: 4,
    headerSize: 54, // FKDataPacket (v1)
    v2HeaderSize: 70, // FKDataPacketV2（按 packet 尺寸自动判别）
    blockHeaderSize: 17,
    pointSize: 4,
    distScale: 1 / 200, // SDK 始终用 1/200m（long_distance_mode 未改变解码）
    angleSource: 'packet',
    fovDeg: null,
    intensityMax: 255, // 255 = reflector（反光板）
    tableType: ItemType.FALCON_RING_ID_TABLE,
    ring: 'falcon',
  },
  [ItemType.RW_COMPACT_POINTCLOUD]: {
    key: 'robin-w',
    name: 'Robin W',
    channels: 8,
    headerSize: 70,
    blockHeaderSize: 10,
    pointSize: 4,
    distScale: 1 / 400,
    angleSource: 'hv',
    sets: 6,
    fovDeg: 60,
    intensityMax: 4095,
    tableType: ItemType.RW_ANGLEHV_TABLE,
    ring: 'robin-w',
  },
  [ItemType.RW14_COMPACT_POINTCLOUD]: {
    key: 'robin-w14',
    name: 'Robin W1.4',
    channels: 8,
    headerSize: 70,
    blockHeaderSize: 10,
    pointSize: 8, // RW14ChannelPoint: reflectance/intensity 各 u16 + u32 位域
    distScale: 1 / 400,
    angleSource: 'hv',
    sets: 6,
    fovDeg: 60,
    intensityMax: 4095,
    tableType: ItemType.RW14_ANGLEHV_TABLE,
    ring: 'robin-w14',
  },
  [ItemType.RELT_COMPACT_POINTCLOUD]: {
    key: 'robin-e1x',
    name: 'Robin E1X',
    channels: 8,
    headerSize: 70,
    blockHeaderSize: 10,
    pointSize: 4,
    distScale: 1 / 400,
    angleSource: 'hv',
    sets: 12,
    fovDeg: 60,
    intensityMax: 4095,
    tableType: ItemType.RELT_ANGLEHV_TABLE,
    ring: 'robin-e1x',
  },
  [ItemType.RE2X_COMPACT_POINTCLOUD]: {
    key: 'robin-e2x',
    name: 'Robin E2X',
    channels: 8,
    headerSize: 70,
    blockHeaderSize: 10,
    pointSize: 4,
    distScale: 1 / 400,
    angleSource: 'hv',
    sets: 24,
    fovDeg: 60,
    intensityMax: 4095,
    tableType: ItemType.RE2X_ANGLEHV_TABLE,
    ring: 'linear',
  },
  [ItemType.RE2_COMPACT_POINTCLOUD]: {
    key: 'robin-e2',
    name: 'Robin E2',
    channels: 8,
    headerSize: 70,
    blockHeaderSize: 10,
    pointSize: 4,
    distScale: 1 / 400,
    angleSource: 'hv',
    sets: 48,
    fovDeg: 60,
    intensityMax: 4095,
    tableType: ItemType.RE2_ANGLEHV_TABLE,
    ring: 'linear',
  },
  [ItemType.HB_COMPACT_POINTCLOUD]: {
    key: 'hummingbird-d1',
    name: 'Hummingbird D1',
    channels: 8,
    headerSize: 70,
    blockHeaderSize: 10,
    pointSize: 4,
    distScale: 1 / 400,
    angleSource: 'hb',
    fovDeg: null, // SDK 中 FOV 裁剪已注释掉
    intensityMax: 4095,
    tableType: ItemType.HB_ANGLEHV_TABLE,
    ring: 'hb',
  },
};

/** 按数据 item type 查型号，未知返回 null */
export function modelForItemType(type) {
  return MODELS[type] || null;
}

/** 有符号位域扩展 */
function signExtend(value, bits) {
  const shift = 32 - bits;
  return (value << shift) >> shift;
}

/**
 * 解码上下文（跨 packet 复用，避免每 block 分配）。
 * hvTable / hbTable / ringIdTable 由上层在收到表 packet 时填充。
 */
export function createDecodeContext() {
  return {
    hvTable: null, // HvAngleTable
    hbTable: null, // HbAngleTable
    ringIdTable: null, // RingIdTable
    outH: new Int16Array(8),
    outV: new Int16Array(8),
  };
}

/**
 * 解码一个数据 packet 的所有点，推入 sink。
 *
 * @param {object} pkt InnoPcReader.packets() 产出的 packet（kind==='data'）
 * @param {object} model MODELS 中的型号描述
 * @param {object} ctx createDecodeContext() 创建（表已加载）
 * @param {{push:Function}} sink push(x, y, z, intensity, ring, attrs)
 *   ring 与 SDK setRing 一致（Falcon: ring id 表加载后为 rid，否则 scan_id；
 *   其它型号: scan_id）；attrs 为逐点调试字段（见 PointSink），可省略。
 * @param {object} opts { returns:'first'|'second'|'all', coordinate:'right-hand'|'lidar', nps:boolean }
 * @returns {number} 推入的点数
 */
export function decodePacketPoints(pkt, model, ctx, sink, opts) {
  const { header, dv, offset, size } = pkt;
  const returns = opts.returns || 'first';
  const rightHand = (opts.coordinate || 'right-hand') === 'right-hand';
  const npsEnabled = opts.nps !== false;
  const pktTsBase = header.tsStartUs / 1e6; // epoch 秒
  const confidence = header.confidenceLevel; // packet 级，2 bit

  // 逐点字段 scratch（跨点复用，避免每点分配对象）
  const attrs = {
    timestamp: 0, scanId: 0, scanIdx: 0, facet: 0, channel: 0, inRoi: 0,
    elongation: 0, is2ndReturn: 0, multiReturn: 0, firing: 0, confidence,
    radius: 0, hAngle: 0, vAngle: 0,
  };

  const returnNumber =
    header.multiReturnMode === ReturnMode.TWO_STRONGEST ||
    header.multiReturnMode === ReturnMode.TWO_STRONGEST_FURTHEST
      ? 2
      : 1;

  // 回波选择
  let mStart = 0;
  let mEnd = returnNumber;
  if (returns === 'first') {
    mEnd = 1;
  } else if (returns === 'second') {
    mStart = returnNumber === 2 ? 1 : 0;
    mEnd = mStart + 1;
  }

  const channels = model.channels;
  const pointSize = model.pointSize;
  const unitSize = model.blockHeaderSize + channels * pointSize * returnNumber;

  // payload 起始偏移（Falcon K v1/v2 判别，对应 parser_FK.hpp:244-247）
  let payloadOff = offset + model.headerSize;
  if (model.v2HeaderSize && header.itemNumber * header.itemSize + model.v2HeaderSize === size) {
    payloadOff = offset + model.v2HeaderSize;
  }

  // FOV 裁剪阈值（InnoAngleUnit，对应 SDK static_cast<int32_t>(±60.0 * unit/deg)）
  const fovLimit = model.fovDeg != null ? Math.trunc(model.fovDeg * ANGLE_UNIT_PER_DEGREE) : null;

  const outH = ctx.outH;
  const outV = ctx.outV;
  const distScale = model.distScale;
  const isFalcon = model.angleSource === 'packet';
  const isHb = model.angleSource === 'hb';
  const isRw14 = pointSize === 8;
  const useReflectance = header.useReflectance === 1;

  if (!isFalcon && !isHb && !ctx.hvTable?.loaded) {
    throw new Error(`inno_pc: missing angle hv table for ${model.name} (type ${model.tableType})`);
  }
  if (isHb && !ctx.hbTable?.loaded) {
    throw new Error(`inno_pc: missing angle hv table for ${model.name} (type ${model.tableType})`);
  }

  let pushed = 0;
  let o = payloadOff;
  for (let i = 0; i < header.itemNumber; i++, o += unitSize) {
    // ---- block 头 ----
    // ts_10us / scan_idx 在 FK 17B 头与 compact 10B 头中偏移相同（4 / 6）
    const blockTs = pktTsBase + dv.getUint16(o + 4, true) / 1e5;
    const scanIdx = dv.getUint16(o + 6, true);
    let scanId;
    let facet;
    let inRoi;
    if (isFalcon) {
      // 17B 头: h_angle/v_angle/ts_10us/scan_idx + 9 字节连续位域
      const hAngle = dv.getInt16(o, true);
      const vAngle = dv.getInt16(o + 2, true);
      const low = dv.getUint32(o + 8, true);
      const high = dv.getUint32(o + 12, true);
      const byte8 = dv.getUint8(o + 16);
      scanId = low & 0x1ff;
      facet = (byte8 >>> 3) & 7;
      inRoi = 0; // FK block 头无 in_roi 位域
      const hDiff1 = signExtend((low >>> 9) & 0x1ff, 9);
      const hDiff2 = signExtend((low >>> 18) & 0x3ff, 10);
      const hDiff3 = signExtend((low >>> 28) | ((high & 0x7f) << 4), 11);
      const vDiff1 = signExtend((high >>> 7) & 0xff, 8);
      const vDiff2 = signExtend((high >>> 15) & 0x1ff, 9);
      const vDiff3 = signExtend((high >>> 24) | ((byte8 & 1) << 8), 9);
      // 通道角度（v 偏移 base = ch * 196），Int16Array 赋值与 C++ int16 一致
      outH[0] = hAngle;
      outV[0] = vAngle;
      outH[1] = hAngle + hDiff1;
      outV[1] = vAngle + vDiff1 + 196;
      outH[2] = hAngle + hDiff2;
      outV[2] = vAngle + vDiff2 + 392;
      outH[3] = hAngle + hDiff3;
      outV[3] = vAngle + vDiff3 + 588;
    } else {
      // 10B compact 头: p_angle/g_angle/ts_10us/scan_idx + u16 位域
      const pAngle = dv.getInt16(o, true);
      const w = dv.getUint16(o + 8, true);
      scanId = w & 0x1ff;
      inRoi = (w >>> 9) & 3;
      facet = (w >>> 11) & 7;
      if (isHb) {
        ctx.hbTable.lookup(scanId, scanIdx, channels, outH, outV);
      } else {
        const setNum = model.sets === 12 ? scanId % 12 : scanId;
        ctx.hvTable.interpolate(pAngle, facet, setNum, outH, outV);
        // RELT: scan_id >= 12 时垂直角 +18（parser_RELT.hpp:356-358）
        if (model.sets === 12 && scanId >= 12) {
          for (let r = 0; r < channels; r++) outV[r] += 18;
        }
      }
    }

    // ---- 点 ----
    attrs.timestamp = blockTs;
    attrs.scanIdx = scanIdx;
    attrs.facet = facet;
    attrs.inRoi = inRoi;
    const pointsOff = o + model.blockHeaderSize;
    for (let ch = 0; ch < channels; ch++) {
      const h = outH[ch];
      if (fovLimit != null && (h < -fovLimit || h > fovLimit)) continue;
      const v = outV[ch];

      // 映射后的线束号，供 NPS 查表使用（与 SDK 的 ring 语义不同）
      let mappedRing;
      switch (model.ring) {
        case 'falcon':
          mappedRing = ctx.ringIdTable?.loaded
            ? ctx.ringIdTable.get(header.scannerDirection, scanId, ch)
            : scanId;
          break;
        case 'robin-w':
          mappedRing = ROBINW_CHANNEL_MAPPING[scanId * 8 + ch] + facet * 48;
          break;
        case 'robin-w14':
          mappedRing = scanId * 8 + ch + facet * 48;
          break;
        case 'robin-e1x':
          mappedRing = ROBINELITE_CHANNEL_MAPPING[(scanId % 12) * 8 + ch] + Math.floor(scanId / 12) * 96;
          break;
        case 'hb':
          mappedRing = scanId;
          break;
        default: // linear (RE2 / RE2X)
          mappedRing = scanId * 8 + ch;
      }
      // SDK setRing/setScanId 语义: Falcon 有 ring id 表时两者均为 rid，
      // 其它型号均为原始 scan_id（parser_RWG.hpp:300-301 等）
      const sdkRing = isFalcon ? mappedRing : scanId;
      attrs.scanId = sdkRing;
      attrs.channel = ch;
      attrs.hAngle = h / ANGLE_UNIT_PER_DEGREE;
      attrs.vAngle = v / ANGLE_UNIT_PER_DEGREE;

      // NPS 校正预计算（每通道一次，对应各 parser 的 nps adjustment 段）
      let npsBase = -1;
      let npsTable = null;
      let npsStride = 0;
      let npsHOff = 0;
      let npsHOff2 = 0;
      if (npsEnabled) {
        if (isFalcon) {
          // v=(v_angle/512+6)&15, h=(h_angle/512+22)&63（C++ 整除向零取整）
          const vIdx = (Math.trunc(v / 512) + 6) & 15;
          const hIdx = (Math.trunc(h / 512) + 22) & 63;
          npsBase = ((vIdx * 64 + hIdx) * 4 + ch) * 2;
        } else if (model.ring !== 'hb' && model.key !== 'robin-e2') {
          // RWG / RW14 / RELT / RE2X: 按 h 角在相邻表项间插值
          const hInno = h + (27 << 9); // kHRobinTableEffeHalfSize << kTableShift
          let hIdx = (hInno >> 9) & 63;
          if (hIdx > 62) hIdx = 62;
          npsHOff = hInno & 511;
          npsHOff2 = 512 - npsHOff;
          if (model.key === 'robin-e2x') {
            npsTable = ROBINE2X_NPS;
            npsBase = hIdx * 3;
            npsStride = 3;
          } else {
            npsTable = model.ring === 'robin-e1x' ? ROBINELITE_NPS : ROBINW_NPS;
            // RELT 的 NPS 用基础映射值（不含 scan_id/12*96 的组偏移）
            const npsScan =
              model.ring === 'robin-e1x'
                ? ROBINELITE_CHANNEL_MAPPING[(scanId % 12) * 8 + ch]
                : mappedRing;
            npsBase = (npsScan * 64 + hIdx) * 3;
            npsStride = 3; // 表布局 [scan][h][xyz]，相邻 h 表项步长 3
          }
        }
      }

      // 球坐标 → 雷达坐标系（sin/cos 奇偶性与 SDK 分支写法等价）
      const vr = v * RAD_PER_ANGLE_UNIT;
      const hr = h * RAD_PER_ANGLE_UNIT;
      const cosV = Math.cos(vr);
      const sinH = Math.sin(hr);
      const cosH = Math.cos(hr);
      const sinV = Math.sin(vr);

      for (let m = mStart; m < mEnd; m++) {
        const po = pointsOff + (ch + m * channels) * pointSize;
        let radius;
        let intensity;
        let elongation = 0;
        let is2ndReturn = 0;
        let firing = 0;
        if (isFalcon) {
          const w = dv.getUint32(po, true);
          radius = w & 0x1ffff; // 17 bits
          intensity = (w >>> 17) & 0xff;
          is2ndReturn = (w >>> 25) & 1;
          elongation = (w >>> 28) & 0xf; // 4 bits
        } else if (isRw14) {
          const w = dv.getUint32(po + 4, true);
          radius = (w >>> 8) & 0x7ffff; // 19 bits
          intensity = useReflectance ? dv.getUint16(po, true) : dv.getUint16(po + 2, true);
          elongation = w & 0x7f; // 7 bits, 单位 ns
          is2ndReturn = (w >>> 7) & 1;
          firing = (w >>> 31) & 1;
        } else {
          const w = dv.getUint32(po, true);
          radius = (w >>> 12) & 0x3ffff; // 18 bits
          intensity = w & 0xfff; // 12 bits
          is2ndReturn = (w >>> 30) & 1;
          firing = (w >>> 31) & 1; // RWG: 0=weak 1=strong
        }
        if (radius === 0) continue; // 无回波

        const d = radius * distScale;
        attrs.radius = d;
        attrs.elongation = elongation;
        attrs.is2ndReturn = is2ndReturn;
        attrs.multiReturn = m;
        attrs.firing = firing;
        let x = d * sinV;
        let y = d * cosV * sinH;
        let z = d * cosV * cosH;

        // NPS 精修（雷达坐标系下，transform 之前）
        if (npsEnabled) {
          if (isFalcon) {
            x += FALCON_NPS[npsBase] * 0.0025;
            z += FALCON_NPS[npsBase + 1] * 0.0025;
          } else if (npsTable) {
            for (let k = 0; k < 3; k++) {
              const u = npsTable[npsBase + k];
              const w2 = npsTable[npsBase + npsStride + k];
              const adj = ((u * npsHOff2 + w2 * npsHOff + 256) >> 9) * 0.001;
              if (k === 0) x += adj;
              else if (k === 1) y += adj;
              else z += adj;
            }
          }
        }

        if (rightHand) {
          // X=前 Y=左 Z=上
          const t = x;
          x = z;
          z = t;
          y = -y;
        }

        sink.push(x, y, z, intensity, sdkRing, attrs);
        pushed++;
      }
    }
  }
  return pushed;
}