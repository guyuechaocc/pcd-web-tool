# seyond-parser

**Pure JS parsing library** for Seyond `.inno_pc` point cloud files. Zero-dependency ES module, works in browser / Node / Web Worker.

Rewritten from the packet format and decoding logic of [seyond-lite-sdk](https://github.com/Seyond-Inc/seyond-lite-sdk); supports all 7 LiDAR models:

| Model | item type | Angle source | Verified |
| --- | --- | --- | --- |
| Falcon K (incl. v1 / v2 packets) | 1 | in-packet angles + ring id table | ✅ point-for-point identical |
| Robin W | 13 | HV angle table | ✅ point-for-point identical |
| Robin W1.4 | 26 | HV angle table | ⚠️ no sample; implemented per format spec |
| Robin E1X | 16 | HV angle table | ✅ point-for-point identical |
| Robin E2 | 25 | HV angle table | ✅ point-for-point identical |
| Robin E2X | 19 | HV angle table | ⚠️ no sample; implemented per format spec |
| Hummingbird D1 | 22 | HB angle table | ✅ point-for-point identical |

**Verification method**: point-by-point comparison against reference PCDs output by the lite SDK `pcd_saver` (first 2 frames of each sample); point count, intensity, and XYZ all match exactly (incl. NPS millimeter-level correction).

**Integration**: `viewer/` already supports dragging in `.inno_pc` (a module worker calls this library, reusing the PCD playback / filtering / coloring / point-picking pipeline).

## Quick start

```js
import { parseInnoPc } from './seyond-parser/index.js';

const result = parseInnoPc(arrayBuffer, { returns: 'first' });
// result.lidarName          'Robin W'
// result.frameCount         number of frames (grouped by packet idx, ~0.1s/frame)
// result.frames[i].points   Float32Array [x, y, z, intensity] × count
// result.frames[i].timestamp  timestamp of the frame's first packet (seconds)
```

Coordinate system defaults to **right-handed: X=forward, Y=left, Z=up** (same as SDK `coordinate_system=1`).

### Options

| Option | Default | Description |
| --- | --- | --- |
| `returns` | `'first'` | Which return to take for dual-return files: `'first'` / `'second'` / `'all'` |
| `coordinate` | `'right-hand'` | `'right-hand'` (X forward, Y left, Z up) or `'lidar'` (raw LiDAR frame: z forward, x up, y right) |
| `maxPointsPerFrame` | `1000000` | Per-frame point cap; uniformly downsampled when exceeded; `0` = unlimited |
| `nps` | `true` | NPS millimeter-level refinement correction (matches the SDK's default output); `false` disables it |

### Low-level API (streaming / custom processing)

```js
import {
  InnoPcReader,            // packet iterator: reader.packets() → {offset, size, kind, header, dv}
  ItemType, ReturnMode,    // enums
  MODELS, modelForItemType, createDecodeContext, decodePacketPoints,
  HvAngleTable, HbAngleTable, RingIdTable,
} from './seyond-parser/index.js';

const reader = new InnoPcReader(arrayBuffer);
const ctx = createDecodeContext();
for (const pkt of reader.packets()) {
  // pkt.header: idx / subIdx / type / itemNumber / itemSize / flags, etc.
  // decodePacketPoints(pkt, model, ctx, sink, opts)
  //   sink.push(x, y, z, intensity, ring)  per-point callback
}
```

## File format overview

`.inno_pc` is a sequential concatenation of raw packets, with **no file-level header**. All bytes are little-endian; structs are 1-byte aligned (C++ `#pragma pack(1)`).

Each packet:

```
[26B InnoCommonHeader]  magic 0x176A (data) / 0x186B (status), size@10, ts_start_us float64@16
[24B data-header ext]   idx u64@26, sub_idx@34, type=word&0xFF@38,
                        item_number=word>>>8, item_size@42, flags u16@48
[4B/20B model ext]      FK header 54B (70B for v2, detected via itemNumber*itemSize+70===size);
                        compact series always 70B
[itemNumber × block]    block = block header + channels × points (doubled in dual-return mode 2/3)
```

- **Angle unit** π/32768; distance: FK 1/200 m, compact series 1/400 m
- **Angle tables** embedded in the file (item types 100–106); HV tables use bilinear interpolation over facet/h_idx, HB tables are direct lookups
- **FOV clipping**: compact series ±60° (except Hummingbird); points with `radius == 0` are skipped
- **NPS correction**: `nps-tables.js` is script-extracted from the SDK's `correction/*.hpp` and quantized to Int8 (Falcon 2.5mm/step, Robin 1mm/step); interpolation logic matches the SDK

The living documentation for the byte-level format is the lite SDK's `scripts/SeyondParser.lua` (Wireshark dissector script).

## File structure

| File | Contents |
| --- | --- |
| `index.js` | High-level API `parseInnoPc`: frame grouping, table loading, downsampling |
| `reader.js` | Packet iteration, common/data header parsing, enums |
| `tables.js` | HV / HB angle tables, Falcon ring id table, channel mapping |
| `decoders.js` | Model registry, bit-field decoding, spherical → XYZ, NPS correction |
| `nps-tables.js` | NPS correction tables (auto-generated, do not edit by hand) |

## Known limitations

- **No CRC32C verification** (the packet header checksum field is ignored)
- Robin W1.4 / Robin E2X have no real-world samples; implemented from the format and SDK code only
- message / log / status packets are not parsed (skipped and counted)
- Mixed-model files: only the first model encountered is decoded

## License

MIT (same as the repo). Format and decoding logic reference seyond-lite-sdk (Apache-2.0).