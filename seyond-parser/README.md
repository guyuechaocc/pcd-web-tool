# seyond-parser

Seyond `.inno_pc` 点云文件的**纯 JS 解析库**。零依赖 ES module，浏览器 / Node / Web Worker 通用。

基于 [seyond-lite-sdk](https://github.com/Seyond-Inc/seyond-lite-sdk) 的 packet 格式与解码逻辑重写，支持全部 7 种雷达型号：

| 型号 | item type | 角度来源 | 已验证 |
| --- | --- | --- | --- |
| Falcon K（含 v1 / v2 packet） | 1 | packet 内角度 + ring id 表 | ✅ 逐点一致 |
| Robin W | 13 | HV 角度表 | ✅ 逐点一致 |
| Robin W1.4 | 26 | HV 角度表 | ⚠️ 无样本，按格式实现 |
| Robin E1X | 16 | HV 角度表 | ✅ 逐点一致 |
| Robin E2 | 25 | HV 角度表 | ✅ 逐点一致 |
| Robin E2X | 19 | HV 角度表 | ⚠️ 无样本，按格式实现 |
| Hummingbird D1 | 22 | HB 角度表 | ✅ 逐点一致 |

**验证方式**：与 lite SDK `pcd_saver` 输出的参考 PCD 逐点比对（每样本前 2 帧），点数、intensity、XYZ 全部精确一致（含 NPS 毫米级校正）。

**集成**：`viewer/` 已支持拖入 `.inno_pc`（module worker 调用本库，复用 PCD 的回放 / 过滤 / 着色 / 选点管线）。

## 快速开始

```js
import { parseInnoPc } from './seyond-parser/index.js';

const result = parseInnoPc(arrayBuffer, { returns: 'first' });
// result.lidarName          'Robin W'
// result.frameCount         帧数（按 packet idx 分组，约 0.1s/帧）
// result.frames[i].points   Float32Array [x, y, z, intensity] × count
// result.frames[i].timestamp  帧首 packet 时间戳（秒）
```

坐标系默认**右手系：X=前，Y=左，Z=上**（与 SDK `coordinate_system=1` 一致）。

### 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `returns` | `'first'` | 双回波文件取第几回波：`'first'` / `'second'` / `'all'` |
| `coordinate` | `'right-hand'` | `'right-hand'`（X前Y左Z上）或 `'lidar'`（雷达原始系 z前x上y右） |
| `maxPointsPerFrame` | `1000000` | 每帧点数上限，超出时均匀抽稀；`0` = 不限制 |
| `nps` | `true` | NPS 毫米级精修校正（与 SDK 默认输出一致），`false` 关闭 |

### 底层 API（流式 / 自定义处理）

```js
import {
  InnoPcReader,            // packet 迭代器: reader.packets() → {offset, size, kind, header, dv}
  ItemType, ReturnMode,    // 枚举
  MODELS, modelForItemType, createDecodeContext, decodePacketPoints,
  HvAngleTable, HbAngleTable, RingIdTable,
} from './seyond-parser/index.js';

const reader = new InnoPcReader(arrayBuffer);
const ctx = createDecodeContext();
for (const pkt of reader.packets()) {
  // pkt.header: idx / subIdx / type / itemNumber / itemSize / flags 等
  // decodePacketPoints(pkt, model, ctx, sink, opts)
  //   sink.push(x, y, z, intensity, ring) 逐点回调
}
```

## 文件格式概要

`.inno_pc` 是原始 packet 的顺序拼接，**无文件级头部**。全部字节 little-endian，结构体 1 字节对齐（C++ `#pragma pack(1)`）。

每个 packet：

```
[26B InnoCommonHeader]  magic 0x176A(数据)/0x186B(状态)、size@10、ts_start_us float64@16
[24B 数据头扩展]        idx u64@26、sub_idx@34、type=word&0xFF@38、
                        item_number=word>>>8、item_size@42、flags u16@48
[4B/20B 型号扩展]       FK 头 54B（v2 为 70B，按 itemNumber*itemSize+70===size 判别）；
                        compact 系列一律 70B
[itemNumber × block]    block = 块头 + channels × 点（双回波 mode 2/3 时点数翻倍）
```

- **角度单位** π/32768；距离 FK 1/200 m、compact 系列 1/400 m
- **角度表**随文件内嵌（item type 100–106），HV 表按 facet/h_idx 双线性插值，HB 表直接查表
- **FOV 裁剪**：compact 系列 ±60°（Hummingbird 除外）；`radius == 0` 的点跳过
- **NPS 校正**：`nps-tables.js` 由 SDK `correction/*.hpp` 脚本化提取并量化为 Int8（Falcon 2.5mm/格，Robin 1mm/格），插值逻辑与 SDK 一致

字节级格式的活文档见 lite SDK `scripts/SeyondParser.lua`（Wireshark 解析脚本）。

## 文件结构

| 文件 | 内容 |
| --- | --- |
| `index.js` | 高层 API `parseInnoPc`：帧分组、表加载、抽稀 |
| `reader.js` | packet 迭代、通用头 / 数据头解析、枚举 |
| `tables.js` | HV / HB 角度表、Falcon ring id 表、通道映射 |
| `decoders.js` | 型号注册表、位域解码、球坐标 → XYZ、NPS 校正 |
| `nps-tables.js` | NPS 校正表（自动生成，勿手工编辑） |

## 已知限制

- **不做 CRC32C 校验**（packet 头 checksum 字段被忽略）
- Robin W1.4 / Robin E2X 无实测样本，仅按格式与 SDK 代码实现
- 不解析 message / log / status packet（跳过并计数）
- 混合型号文件只解码首个出现的型号

## License

MIT（与仓库一致）。格式与解码逻辑参考 seyond-lite-sdk（Apache-2.0）。