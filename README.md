# PCD Web Tool

Pure static web app: **point cloud viewing** (PCD / inno_pc) + **extrinsic calibration** + **UTC timestamp conversion** + **PCAP parsing**. No backend, no bundler, no third-party libraries (except three.js, MIT).

## Try it online

- Landing page: https://guyuechaocc.github.io/pcd-web-tool/
- Point cloud viewer: https://guyuechaocc.github.io/pcd-web-tool/viewer/
- Extrinsic calibration: https://guyuechaocc.github.io/pcd-web-tool/calib/
- UTC timestamp converter: https://guyuechaocc.github.io/pcd-web-tool/timestamp/
- PCAP parser: https://guyuechaocc.github.io/pcd-web-tool/pcap/

## Run locally

Must be served over HTTP(S) (Web Worker + ES module restrictions); opening via `file://` won't work:

```bash
python3 -m http.server 8080
# Open http://127.0.0.1:8080/viewer/ in your browser
# or   http://127.0.0.1:8080/calib/
# or   http://127.0.0.1:8080/timestamp/
# or   http://127.0.0.1:8080/pcap/
```

`calib/` and `timestamp/` are **self-contained and can be deployed independently**; `viewer/` and `pcap/` depend on the sibling `seyond-parser/` (inno_pc / pcap parsing library), so keep the directory structure when deploying.

## Features

### viewer/ — Point cloud viewing (PCD / inno_pc)

Drag in `.pcd` (ascii / binary) or Seyond `.inno_pc` (7 LiDAR models, model shown in the HUD); static single frame + multi-frame playback at 10 Hz (pause / progress bar); color-field switching (incl. true-color rgb); field filtering; click to pick a point / Z box selection / distance measurement / point details (raw file coordinates); camera navigation (WASD / arrow keys / Q/E); Chinese/English UI toggle.

### calib/ — Extrinsic calibration

Overlay multiple PCDs in raw file coordinates (no centering; the first file's origin is the shared origin); collect point pairs by clicking / manual input; Horn quaternion solver for the rigid transform (≥3 pairs); matrix ⇄ xyz/rpy two-way sync (rpy = ZYX intrinsic rotations, degrees); per-cloud transform preview; residual table; export JSON / TXT (browser download). Limits: 8 clouds / 20M total points.

### timestamp/ — UTC timestamp conversion

Bidirectional timestamp ⇄ date conversion with s / ms / µs / ns units (auto unit detection by magnitude); all integer math uses BigInt so nanosecond timestamps beyond `Number.MAX_SAFE_INTEGER` keep full precision; live current-time panel (UTC / local / epoch seconds); ISO 8601 output with unit-matched fractional digits; relative time via `Intl.RelativeTimeFormat`; date input accepts `Z` / `±HH:MM` zone suffixes or a UTC/local interpretation toggle; one-click copy; Chinese/English UI toggle (shared language preference with the other pages). Zero dependencies, no Worker — works even from `file://`.

### pcap/ — PCAP parsing

Parse Seyond lidar pcap captures entirely in the browser (module worker): file / stream stats (packet kinds, IP fragment reassembly, frame completeness, packet-loss rate per the SDK's `sub_idx` method, transmission latency), multi-stream detection by payload magic (grouped by source IP, data / status / message ports merged); export the raw packet stream as `.inno_pc` (openable in the viewer or SDK); decode any single frame on demand and export binary PCD (returns / coordinate / NPS options). Compact-series lidars need an external angle-table file (soft prompt: `.inno_pc` export works without it, PCD export requires it); the table can be chosen or drag-dropped onto its panel. Remove the loaded file to return to the drop zone. Supports classic pcap (µs/ns, little/big endian), Ethernet + single VLAN, IPv4 / IPv6 with fragment reassembly; pcapng must be re-saved as pcap. Chinese/English UI toggle.

### seyond-parser/ — .inno_pc parsing library

Zero-dependency ES module parsing library, point-for-point identical to the lite SDK `pcd_saver` output (incl. NPS millimeter-level correction). See [seyond-parser/README.md](seyond-parser/README.md).

## Tech

Vanilla HTML/CSS/JS; three.js r185 (`vendor/`, MIT); PCD parsing is a zero-dependency in-house implementation running in a Web Worker (large files don't block the UI); inno_pc parsing is the standalone `seyond-parser/` library (zero-dependency ES module) running in a module worker.

## License

MIT (see [LICENSE](LICENSE)). three.js is MIT (see each `vendor/LICENSE`).