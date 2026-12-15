/**
 * seyond-parser — 角度表（HV table）与通道映射
 *
 * compact 系列雷达（Robin W / W1.4 / E1X / E2 / E2X / Hummingbird）的
 * 每通道水平/垂直角来自文件内的 AngleHV 表 packet（出厂标定，每台雷达不同）。
 *
 * 表条目 InnoBlockAngles: { int16 v_angle; int16 h_angle; }（注意 v 在前 h 在后）
 * 角度单位: π/32768 rad（InnoAngleUnit）
 *
 * 参考: seyond-lite-sdk/seyond/common/common_header.hpp
 *       seyond-lite-sdk/seyond/parser/parser_RWG.hpp (calculateAngles / initTableItem)
 *       seyond-lite-sdk/seyond/parser/parser_HB.hpp
 */

export const ANGLE_UNIT_PER_PI = 32768;
export const RAD_PER_ANGLE_UNIT = Math.PI / ANGLE_UNIT_PER_PI;
export const ANGLE_UNIT_PER_DEGREE = ANGLE_UNIT_PER_PI / 180;

export const POLYGON_MAX_FACETS = 4;
export const POLYGON_TABLE_SIZE = 65;
export const POLYGON_MIN_ANGLE = -8192;
export const ENCODER_TABLE_SHIFT = 8;
export const ENCODER_TABLE_MASK = 255;
export const ENCODER_TABLE_STEP = 256;

/** AngleHV 表 packet payload 头部（InnoAngleHVTableHeader, 10B）之后的表数据 */
export const HV_TABLE_HEADER_SIZE = 10;

/**
 * 棱镜扫描系列 HV 表: [facet][h_idx][set][channel]，
 * 按 p_angle 在相邻 h_idx 之间线性插值。
 * 适用: Robin W / W1.4 / E1X / E2 / E2X
 */
export class HvAngleTable {
  /**
   * @param {number} sets 每 facet 的 set 数（RWG/RW14:6, RELT:12, RE2X:24, RE2:48）
   * @param {number} channels 每 set 通道数（8）
   */
  constructor(sets, channels = 8) {
    this.sets = sets;
    this.channels = channels;
    this.facets = POLYGON_MAX_FACETS;
    this.hSize = POLYGON_TABLE_SIZE;
    // 每对 (v,h) 两个 int16，布局与文件一致
    this.data = new Int16Array(this.facets * this.hSize * sets * channels * 2);
    this.loaded = false;
  }

  /** 表数据字节数 */
  get byteLength() {
    return this.data.length * 2;
  }

  /**
   * 从 packet 中加载表数据。
   * @param {DataView} dv
   * @param {number} off 表数据起始偏移（packet 头 + InnoAngleHVTableHeader 之后）
   */
  load(dv, off) {
    const n = this.data.length;
    if (off + n * 2 > dv.byteLength) {
      throw new Error('inno_pc: hv table packet too short');
    }
    for (let i = 0; i < n; i++) {
      this.data[i] = dv.getInt16(off + i * 2, true);
    }
    this.loaded = true;
  }

  /**
   * 计算一个 block 的 8 通道角度（InnoAngleUnit）。
   * 对应 parser_RWG.hpp::calculateAngles（整数插值，算术右移）。
   * @param {number} pAngle polygon 角度
   * @param {number} facet 棱镜面号 0-3
   * @param {number} setNum set 号（scan_id 或 scan_id % sets）
   * @param {Int16Array} outH 输出水平角（长度 >= channels）
   * @param {Int16Array} outV 输出垂直角
   */
  interpolate(pAngle, facet, setNum, outH, outV) {
    let hTotal = pAngle - POLYGON_MIN_ANGLE;
    if (hTotal < 0) hTotal = 0;
    let hIdx = hTotal >> ENCODER_TABLE_SHIFT;
    const hOffset = hTotal & ENCODER_TABLE_MASK;
    const hOffset2 = ENCODER_TABLE_STEP - hOffset;
    if (hIdx > this.hSize - 2) hIdx = this.hSize - 2;

    const ch = this.channels;
    const hStride = this.sets * ch; // 相邻 h_idx 同 set 同通道
    let base = ((facet * this.hSize + hIdx) * this.sets + setNum) * ch * 2;
    for (let r = 0; r < ch; r++) {
      const i1 = base + r * 2;
      const i2 = i1 + hStride * 2;
      const d = this.data;
      outV[r] = (d[i1] * hOffset2 + d[i2] * hOffset) >> ENCODER_TABLE_SHIFT;
      outH[r] = (d[i1 + 1] * hOffset2 + d[i2 + 1] * hOffset) >> ENCODER_TABLE_SHIFT;
    }
  }
}

/**
 * Hummingbird D1 HV 表: [scan_id(192)][scan_idx(256)]，直接查表无插值。
 * 对应 parser_HB.hpp::calculateAngles
 */
export class HbAngleTable {
  constructor() {
    this.rows = 192;
    this.cols = 256;
    this.data = new Int16Array(this.rows * this.cols * 2);
    this.loaded = false;
  }

  get byteLength() {
    return this.data.length * 2;
  }

  load(dv, off) {
    const n = this.data.length;
    if (off + n * 2 > dv.byteLength) {
      throw new Error('inno_pc: hb hv table packet too short');
    }
    for (let i = 0; i < n; i++) {
      this.data[i] = dv.getInt16(off + i * 2, true);
    }
    this.loaded = true;
  }

  /**
   * @param {number} scanId
   * @param {number} scanIdx block 内起始点序号
   * @param {number} channels 通道数（8）
   */
  lookup(scanId, scanIdx, channels, outH, outV) {
    const rowBase = scanId * this.cols * 2;
    for (let r = 0; r < channels; r++) {
      const i = rowBase + (scanIdx + r) * 2;
      outV[r] = this.data[i];
      outH[r] = this.data[i + 1];
    }
  }
}

/**
 * Falcon K ring id 表（type=102，256B，按 scanner_direction 区分）。
 * 对应 parser_FK.hpp::initTableItem
 */
export class RingIdTable {
  constructor() {
    this.data = new Uint8Array(2 * 256);
    this.loaded = false;
  }

  load(dv, off, direction) {
    const base = (direction & 1) * 256;
    for (let i = 0; i < 256; i++) {
      this.data[base + i] = dv.getUint8(off + i);
    }
    this.loaded = true;
  }

  /** ring = table[direction][scanId*4+ch] */
  get(direction, scanId, ch) {
    return this.data[(direction & 1) * 256 + scanId * 4 + ch];
  }
}

/** Robin W 通道映射（parser_RWG.hpp robinw_channel_mapping） */
export const ROBINW_CHANNEL_MAPPING = Uint8Array.from([
  0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44,
  1, 5, 9, 13, 17, 21, 25, 29, 33, 37, 41, 45,
  2, 6, 10, 14, 18, 22, 26, 30, 34, 38, 42, 46,
  3, 7, 11, 15, 19, 23, 27, 31, 35, 39, 43, 47,
]);

/** Robin E1X (Elite) 通道映射（parser_RELT.hpp robinelite_channel_mapping） */
export const ROBINELITE_CHANNEL_MAPPING = Uint8Array.from([
  1, 17, 33, 48, 64, 80,
  3, 19, 35, 50, 66, 82,
  5, 21, 37, 52, 68, 84,
  7, 23, 39, 54, 70, 86,
  9, 25, 41, 56, 72, 88,
  11, 27, 43, 58, 74, 90,
  13, 29, 45, 60, 76, 92,
  15, 31, 47, 62, 78, 94,
  0, 2, 4, 49, 51, 53,
  6, 8, 10, 55, 57, 59,
  12, 14, 16, 61, 63, 65,
  18, 20, 22, 67, 69, 71,
  24, 26, 28, 73, 75, 77,
  30, 32, 34, 79, 81, 83,
  36, 38, 40, 85, 87, 89,
  42, 44, 46, 91, 93, 95,
]);