/**
 * seyond-parser — .inno_pc 原始 packet 流读取
 *
 * .inno_pc 文件是原始 packet 的顺序拼接，无文件级头部。
 * 全部字节 little-endian，结构体 1 字节对齐（对应 C++ #pragma pack(1)）。
 *
 * 参考: seyond-lite-sdk/seyond/common/common_header.hpp
 *       seyond-lite-sdk/seyond/source/raw_source.hpp
 */

export const MAGIC_DATA_PACKET = 0x176a;
export const MAGIC_STATUS_PACKET = 0x186b;

/** InnoItemType（数据 packet 的 payload 类型） */
export const ItemType = {
  SPHERE_POINTCLOUD: 1, // Falcon K 点云
  MESSAGE: 2,
  MESSAGE_LOG: 3,
  RW_COMPACT_POINTCLOUD: 13, // Robin W
  RELT_COMPACT_POINTCLOUD: 16, // Robin E1X (Elite Lite)
  RE2X_COMPACT_POINTCLOUD: 19, // Robin E2X
  HB_COMPACT_POINTCLOUD: 22, // Hummingbird D1
  RE2_COMPACT_POINTCLOUD: 25, // Robin E2
  RW14_COMPACT_POINTCLOUD: 26, // Robin W1.4
  RW_ANGLEHV_TABLE: 100,
  RELT_ANGLEHV_TABLE: 101,
  FALCON_RING_ID_TABLE: 102,
  HB_ANGLEHV_TABLE: 103,
  RE2X_ANGLEHV_TABLE: 104,
  RE2_ANGLEHV_TABLE: 105,
  RW14_ANGLEHV_TABLE: 106,
};

/** InnoMultipleReturnMode */
export const ReturnMode = {
  NONE: 0,
  SINGLE: 1,
  TWO_STRONGEST: 2,
  TWO_STRONGEST_FURTHEST: 3,
};

export const COMMON_HEADER_SIZE = 26;
export const DATA_HEADER_SIZE = 50; // CommonPacketHeader

/**
 * 解析 26 字节 InnoCommonHeader。
 * @param {DataView} dv
 * @param {number} off packet 起始偏移
 */
export function parseCommonHeader(dv, off) {
  const idByte = dv.getUint8(off + 14);
  return {
    magic: dv.getUint16(off, true),
    majorVersion: dv.getUint8(off + 2),
    minorVersion: dv.getUint8(off + 3),
    fwSequence: dv.getUint16(off + 4, true),
    checksum: dv.getUint32(off + 6, true),
    size: dv.getUint32(off + 10, true),
    sourceId: idByte & 0x0f,
    timestampSyncType: idByte >> 4,
    lidarType: dv.getUint8(off + 15),
    tsStartUs: dv.getFloat64(off + 16, true), // epoch 微秒
    lidarMode: dv.getUint8(off + 24),
    lidarStatus: dv.getUint8(off + 25),
  };
}

/**
 * 解析数据 packet 头（CommonPacketHeader 50B 及其扩展字段）。
 * 要求 packet 至少 50 字节。
 * @param {DataView} dv
 * @param {number} off packet 起始偏移
 */
export function parseDataHeader(dv, off) {
  const common = parseCommonHeader(dv, off);
  const typeWord = dv.getUint32(off + 38, true);
  const flags = dv.getUint16(off + 48, true);
  const header = {
    ...common,
    idx: Number(dv.getBigUint64(off + 26, true)), // 帧号
    subIdx: dv.getUint16(off + 34, true), // 帧内 packet 序号
    subSeq: dv.getUint16(off + 36, true), // 全局 packet 序号
    type: typeWord & 0xff,
    itemNumber: typeWord >>> 8, // block 数量
    itemSize: dv.getUint16(off + 42, true), // 每 block 字节数
    topic: dv.getUint32(off + 44, true),
    scannerDirection: flags & 1,
    useReflectance: (flags >> 1) & 1,
    multiReturnMode: (flags >> 2) & 7,
    confidenceLevel: (flags >> 5) & 3,
    isLastSubFrame: (flags >> 7) & 1,
    isFirstSubFrame: (flags >> 11) & 1,
    longDistanceMode: (flags >> 13) & 1,
    flags,
  };
  // FK / compact 系列扩展: roi 角度（54B 头）
  if (common.size >= 54) {
    header.roiHAngle = dv.getInt16(off + 50, true);
    header.roiVAngle = dv.getInt16(off + 52, true);
  }
  return header;
}

/**
 * .inno_pc packet 迭代器。
 *
 * 用法:
 *   const reader = new InnoPcReader(arrayBuffer);
 *   for (const pkt of reader.packets()) {
 *     // pkt: { offset, size, header, dv }
 *     // header 为数据包头（status packet 只有 common 部分 + kind 标记）
 *   }
 */
export class InnoPcReader {
  /** @param {ArrayBuffer|Uint8Array} input */
  constructor(input) {
    if (input instanceof ArrayBuffer) {
      this.u8 = new Uint8Array(input);
    } else if (ArrayBuffer.isView(input)) {
      this.u8 = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else {
      throw new TypeError('InnoPcReader: expected ArrayBuffer or typed array');
    }
    this.dv = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength);
    this.byteLength = this.u8.byteLength;
  }

  /**
   * 顺序迭代所有 packet。
   * magic 非法或长度越界时抛错（附偏移信息）。
   * @yields {{offset:number, size:number, kind:'data'|'status', header:object, dv:DataView}}
   */
  *packets() {
    let pos = 0;
    const len = this.byteLength;
    while (pos < len) {
      if (pos + COMMON_HEADER_SIZE > len) {
        throw new Error(`inno_pc: truncated common header at offset ${pos} (${len - pos} bytes left)`);
      }
      const magic = this.dv.getUint16(pos, true);
      const size = this.dv.getUint32(pos + 10, true);
      if (magic !== MAGIC_DATA_PACKET && magic !== MAGIC_STATUS_PACKET) {
        throw new Error(`inno_pc: bad magic 0x${magic.toString(16)} at offset ${pos}`);
      }
      if (size < COMMON_HEADER_SIZE || pos + size > len) {
        throw new Error(`inno_pc: invalid packet size ${size} at offset ${pos} (file ${len} bytes)`);
      }
      if (magic === MAGIC_DATA_PACKET) {
        if (size < DATA_HEADER_SIZE) {
          throw new Error(`inno_pc: data packet too small (${size}) at offset ${pos}`);
        }
        yield {
          offset: pos,
          size,
          kind: 'data',
          header: parseDataHeader(this.dv, pos),
          dv: this.dv,
        };
      } else {
        yield {
          offset: pos,
          size,
          kind: 'status',
          header: parseCommonHeader(this.dv, pos),
          dv: this.dv,
        };
      }
      pos += size;
    }
  }
}