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
| `pcap.js` | pcap extraction layer: `scanPcap` / `extractStream` / `decodeFrameFromStream` / `checkAngleTableFile` / `parsePcap` |

## pcap support (`pcap.js`)

Strips the pcap container + Ethernet / VLAN / IPv4 / IPv6 / UDP encapsulation (with IP fragment reassembly) and feeds the raw packet stream into the same `parseInnoPc` pipeline. Logic mirrors the SDK's `pcap_source.hpp`, with three differences: streams are auto-detected by payload magic (no `source_ip` config) and grouped by source IP (data / status / message ports of one lidar merge into one stream); reassembly buffers grow dynamically (64 KiB cap); IPv6 is supported (the SDK is IPv4-only), including extension headers, fragment reassembly and `::ffff:a.b.c.d` mapped addresses.

```js
import { scanPcap, extractStream, decodeFrameFromStream, checkAngleTableFile, parsePcap } from './seyond-parser/pcap.js';

const scan = scanPcap(arrayBuffer);        // stats only: pcap info + per-stream counters + frame byte ranges
const stream = scan.streams[0];
const raw = extractStream(arrayBuffer, stream.key);            // → Uint8Array, a valid .inno_pc
const one = decodeFrameFromStream(raw, stream, 0);             // decode a single frame on demand
const all = parsePcap(arrayBuffer);                            // extract + parseInnoPc in one call
```

- **Supported containers**: classic pcap only (µs/ns magic, little/big endian), Ethernet link type, optional single VLAN tag. pcapng is rejected with a re-save hint.
- **Angle tables**: Compact-series lidars receive angles over HTTP, so captures contain no table packet. `checkAngleTableFile(bytes, expectedType)` validates an external table file (a full table packet with an InnoDataPacket header, SDK `hv_table_file` format); pass it as `{ tablePacket }` to `extractStream` / `parsePcap` / `decodeFrameFromStream` — it is prepended verbatim to the stream head. Extraction / `.inno_pc` export works without a table; decoding does not.
- **Latency stats** (`stream.latencyUs`) are only computed when the packet `ts_start_us` is epoch microseconds; some firmware (e.g. Robin W) reports time since boot, which is not comparable to capture timestamps.
- **Packet-loss stats** follow the SDK's `parser.hpp::checkAndPublishFrame`: per frame `expected = sub_idx + 1`, `lost = expected − received`; aggregated per stream as `expectedPackets` / `lostPackets` / `lossRate`, and per frame in `frames[i].expectedPackets` / `lostPackets`.
- **Verification**: Falcon K (12 000 fragmented packets) and Robin W (external table injected) captures — extracted streams decode point-for-point identically to `parseInnoPc` on the SDK-recorded `.inno_pc`; against `pcd_saver` reference PCDs, point counts and intensity match exactly and XYZ agrees within 2 µm + 2 float32 ULP (the inherent `Math.sin/cos` vs glibc rounding difference, identical to the baseline library). IPv6, big-endian, pcapng rejection and truncation covered by edge tests.

## Known limitations

- **No CRC32C verification** (the packet header checksum field is ignored)
- Robin W1.4 / Robin E2X have no real-world samples; implemented from the format and SDK code only
- message / log / status packets are not parsed (skipped and counted)
- Mixed-model files: only the first model encountered is decoded

## License

MIT (same as the repo). Format and decoding logic reference seyond-lite-sdk (Apache-2.0).