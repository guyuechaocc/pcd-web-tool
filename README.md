# PCD Web Tool

Pure static web app: **point cloud viewing** (PCD / inno_pc) + **extrinsic calibration** + **UTC timestamp conversion** + **lidar data parsing** (pcap / inno_pc) + **lidar HTTP commands** + **hex viewing** + **hash calculation** + **image → PCD conversion**. No backend, no bundler, no third-party libraries (except three.js, MIT).

## Try it online

- Landing page: https://guyuechaocc.github.io/pcd-web-tool/
- Point cloud viewer: https://guyuechaocc.github.io/pcd-web-tool/viewer/
- Extrinsic calibration: https://guyuechaocc.github.io/pcd-web-tool/calib/
- UTC timestamp converter: https://guyuechaocc.github.io/pcd-web-tool/timestamp/
- Lidar data parser: https://guyuechaocc.github.io/pcd-web-tool/pcap/
- Lidar HTTP commands: https://guyuechaocc.github.io/pcd-web-tool/device/
- Hex viewer: https://guyuechaocc.github.io/pcd-web-tool/hex/
- Hash calculator: https://guyuechaocc.github.io/pcd-web-tool/hash/
- Image → PCD converter: https://guyuechaocc.github.io/pcd-web-tool/img2pcd/

## Run locally

Must be served over HTTP(S) (Web Worker + ES module restrictions); opening via `file://` won't work:

```bash
python3 -m http.server 8080
# Open http://127.0.0.1:8080/viewer/ in your browser
# or   http://127.0.0.1:8080/calib/
# or   http://127.0.0.1:8080/timestamp/
# or   http://127.0.0.1:8080/pcap/
# or   http://127.0.0.1:8080/device/
# or   http://127.0.0.1:8080/hex/
# or   http://127.0.0.1:8080/hash/
# or   http://127.0.0.1:8080/img2pcd/
```

`calib/`, `timestamp/`, `device/`, `hex/`, `hash/` and `img2pcd/` are **self-contained and can be deployed independently**; `viewer/` and `pcap/` depend on the sibling `seyond-parser/` (inno_pc / pcap parsing library), so keep the directory structure when deploying.

## Features

### viewer/ — Point cloud viewing (PCD / inno_pc)

Drag in `.pcd` (ascii / binary) or Seyond `.inno_pc` (7 LiDAR models, model shown in the HUD); static single frame + multi-frame playback at 10 Hz (pause / progress bar); color-field switching (incl. true-color rgb); field filtering; click to pick a point / Z box selection / distance measurement / point details (raw file coordinates); camera navigation (WASD / arrow keys / Q/E); Chinese/English UI toggle.

`.inno_pc` playback is **streaming**: only one frame is decoded at a time, so long recordings play without a whole-file point-count limit. Per-point columns include the full SDK debug field set (ring / timestamp / scan_id / scan_idx / facet / channel / in_roi / elongation / is_2nd_return / multi_return / firing / confidence_level / radius / h_angle / v_angle), usable for coloring / filtering / point details. File size limit ≈ **2046 MiB** (the browser's single-ArrayBuffer cap; ≈ 4.7 min Falcon K / ≈ 6.3 min Robin W at typical point rates). Color-normalization ranges and bounds accumulate across visited frames, like PCD streaming playback.

### calib/ — Extrinsic calibration

Overlay multiple PCDs in raw file coordinates (no centering; the first file's origin is the shared origin); collect point pairs by clicking / manual input; Horn quaternion solver for the rigid transform (≥3 pairs); matrix ⇄ xyz/rpy two-way sync (rpy = ZYX intrinsic rotations, degrees); per-cloud transform preview; residual table; export JSON / TXT (browser download). Limits: 8 clouds / 20M total points.

### timestamp/ — UTC timestamp conversion

Bidirectional timestamp ⇄ date conversion with s / ms / µs / ns units (auto unit detection by magnitude); all integer math uses BigInt so nanosecond timestamps beyond `Number.MAX_SAFE_INTEGER` keep full precision; live current-time panel (UTC / local / epoch seconds); ISO 8601 output with unit-matched fractional digits; relative time via `Intl.RelativeTimeFormat`; date input accepts `Z` / `±HH:MM` zone suffixes or a UTC/local interpretation toggle; one-click copy; Chinese/English UI toggle (shared language preference with the other pages). Zero dependencies, no Worker — works even from `file://`.

### pcap/ — Lidar data parsing (pcap / inno_pc)

Parse Seyond lidar **pcap captures** and **.inno_pc recordings** entirely in the browser (module worker; format auto-detected by magic, not extension): file / stream stats (packet kinds, IP fragment reassembly, frame completeness, packet-loss rate per the SDK's `sub_idx` method, transmission latency for pcap), multi-stream detection by payload magic (grouped by source IP, data / status / message ports merged); an `.inno_pc` input shows as a single "file stream". Angle table: built-in table packets are detected and shown as such; Compact-series files without one accept an external table (choose or drag-drop onto the panel). Export: decode any single frame on demand to binary PCD (returns / coordinate / NPS options) for both inputs; pcap input can additionally export the raw packet stream as `.inno_pc` (openable in the viewer or SDK), and a table-less `.inno_pc` input can export a merged `.inno_pc` with the uploaded angle table prepended to the file head. Compact-series lidars need an external angle-table file for PCD export (soft prompt: pcap `.inno_pc` export works without it); the table can be chosen or drag-dropped onto its panel. Remove the loaded file to return to the drop zone. Supports classic pcap (µs/ns, little/big endian), Ethernet + single VLAN, IPv4 / IPv6 with fragment reassembly; pcapng must be re-saved as pcap. Chinese/English UI toggle.

### device/ — Lidar HTTP commands

Build `http://<ip>:<port>/command/?<cmd>` links for the lidar's PCS HTTP service (default port 8010) and open them in a new tab, where the browser shows the reply verbatim. The page itself issues **no requests** — the firmware sends no CORS headers and an HTTPS page (GitHub Pages) cannot fetch a plain-http LAN device, but top-level navigation is not subject to those restrictions, so this works fully static, even on GitHub Pages. Command input with prefix-autocomplete suggestions (list ported from the desktop tool's config-panel HTTP debug tab; ↑/↓ navigate, Tab completes, Enter opens); IP / port / command persist across reloads; one-click URL copy. `set_` / `reg_wr` commands change device state and execute as soon as the link is opened. The browser must be on the same network as the lidar. Chinese/English UI toggle; zero dependencies, no Worker — works even from `file://`.

### hex/ — Hex viewing

Hex dump for **any local file** (choose or drag-drop; nothing is uploaded): classic offset | 16 hex bytes | ASCII view with virtual scrolling — bytes are read lazily via `File.slice()` in 64 KiB chunks with a small LRU cache, so multi-GB files open instantly without being read into memory. Go-to-offset (`0x1A2B` / `1A2Bh` / decimal); click any byte for the inspector (char / binary / uint8–64 / int8–64 / float32 / float64, little/big endian toggle, two's-complement hex); search hex patterns (`DE AD BE EF`, spaces / `0x` prefixes allowed) or UTF-8 text with prev/next hit navigation (chunked scan that keeps the UI responsive, cancelable, first 10,000 hits). Chinese/English UI toggle; zero dependencies, no Worker — works even from `file://`.

### hash/ — Hash calculation

MD5 + SHA-1 / SHA-256 / SHA-384 / SHA-512 digests over **text or any local file** (choose or drag-drop; nothing is uploaded), all algorithms computed in one pass with per-row one-click copy. SHA / HMAC use the native Web Crypto API; MD5 is a zero-dependency incremental in-house implementation (RFC 1321) fed in chunks so large files never block the UI. Optional **HMAC-SHA1 / SHA-256 / SHA-384 / SHA-512** with a key input (UTF-8 / hex). Text input accepts UTF-8 or hex bytes (`DE AD BE EF`, spaces / `0x` prefixes allowed); output switches between hex lowercase / uppercase / Base64 without recomputing. Files are read whole into memory with a read + compute progress bar (Web Crypto digest is not streaming), capped at ≈ **2046 MiB** (the browser's single-ArrayBuffer cap, same as the viewer). MD5 / SHA-1 are flagged as broken for security use. Chinese/English UI toggle; zero dependencies, no Worker — works even from `file://`.

### img2pcd/ — Image → PCD conversion

Convert any local image (choose or drag-drop; nothing is uploaded) into a point cloud with fields **x y z rgb**, one point per pixel: the image lies flat in the XY plane (`x = col × spacing`, `y = (H−1−row) × spacing` — flipped so it stands upright in the viewer's Z-up world, `z = 0`), and rgb keeps the **original pixel color** (packed `0xRRGGBB` in a float32 slot, the PCL convention). Options: pixel spacing (meters/pixel, default 0.01), skip fully transparent pixels (alpha = 0), decimation factor (keep 1 of every N pixels, rows and columns). Export is **binary PCD v0.7** (`FIELDS x y z rgb`, float32 little-endian — the same record layout as the pcap page's PCD export, with rgb in place of intensity), downloaded as `<image name>.pcd` and directly openable in `viewer/`, which renders it in **true color** by default. Caps: 64M source pixels / 20M points (the viewer's total-point budget), with clear errors suggesting a smaller image or a larger decimation factor. Chinese/English UI toggle; zero dependencies, no Worker — works even from `file://`.

### seyond-parser/ — .inno_pc parsing library

Zero-dependency ES module parsing library, point-for-point identical to the lite SDK `pcd_saver` output (incl. NPS millimeter-level correction). See [seyond-parser/README.md](seyond-parser/README.md).

## Tech

Vanilla HTML/CSS/JS; three.js r185 (`vendor/`, MIT); PCD parsing is a zero-dependency in-house implementation running in a Web Worker (large files don't block the UI); inno_pc parsing is the standalone `seyond-parser/` library (zero-dependency ES module) running in a module worker.

## License

MIT (see [LICENSE](LICENSE)). three.js is MIT (see each `vendor/LICENSE`).