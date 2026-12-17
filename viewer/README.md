# viewer — Web-based point cloud viewer (PCD / inno_pc)

Pure static: no backend, no bundler. Supports both `.pcd` and Seyond `.inno_pc` formats.
Keep the sibling directory structure when deploying: `viewer/` depends on `../seyond-parser/` (inno_pc parsing library) and `../calib/` (multi-file drag-in hint).

## Run

Must be served over HTTP(S) (Web Worker + ES module restrictions); opening via `file://` won't work:

```bash
python3 -m http.server 8080   # run from the repo root
# Open http://127.0.0.1:8080/viewer/ in your browser
```

## Features

- Drag in / "Open file" button to load `.pcd` (ascii / binary; `binary_compressed` reports a clear error with a conversion command hint)
- Drag in Seyond `.inno_pc` raw point clouds (Falcon K / Robin W / W1.4 / E1X / E2 / E2X / Hummingbird D1); the HUD shows the LiDAR model; multi-frame files auto-play at 10 Hz, sharing all PCD features: playback / seek / filtering / coloring / point picking / point details. Decoding is **streaming** (one frame at a time), and per-point columns include the full SDK debug field set: ring / timestamp / scan_id / scan_idx / facet / channel / in_roi / elongation / is_2nd_return / multi_return / firing / confidence_level / radius / h_angle / v_angle
- Static single frame + multi-frame playback at 10 Hz (pause / resume / progress-bar seek)
- Color-field switching (incl. true-color rgb); field filtering (multi-row AND, range inputs snap back)
- Click to pick a point / Z + drag box selection / distance measurement / point details (shows raw file coordinates)
- Camera navigation (TrackballControls + WASD / arrow keys / Q/E); Chinese/English UI toggle (top-right button, remembered via localStorage)

Not supported: live streaming / IMU / extrinsics panel / pcap playback (the web version has no LiDAR connection).
Dragging in multiple PCDs shows a hint to go to the calibration page (`../calib/` when deployed as siblings).

## Files

| File | Purpose |
|---|---|
| `index.html` | Page skeleton and styles |
| `viewer.js` | Main rendering / interaction logic (three.js) |
| `pcd.js` | PCD parser (zero-dependency, CommonJS, runs in a Worker) |
| `pcd-web-worker.js` | Web Worker entry: Buffer/fs/path shims + `importScripts('pcd.js')`, streaming frame-by-frame decoding |
| `inno-web-worker.js` | Module Worker entry: streaming per-frame decode (`scanInnoPc` header index + `decodeFrameFromStream`), mirrors the pcd-web-worker protocol; outputs the full SDK debug field set |
| `api-shim.js` | Browser-side "main process": implements the PCD subset of `window.api` (session management / 10 Hz playback / filter cache / point-details mapping) |
| `web-boot.js` | Page bootstrap: open-file button, language toggle, waiting text, toasts |
| `i18n.js` / `dropdown.js` / `filedrop.js` / `camera-nav.js` / `calib-math.js` | Shared small modules |
| `vendor/` | three.js r185 (MIT, see `vendor/LICENSE`) |
| `assets/` | Icons (self-drawn) |

## Implementation notes

- **File entry**: the browser can't get OS paths. `api.file.path(f)` stores the File in a registry and returns `f.name`; the rest of the string-based logic (`.pcd` / `.inno_pc` extension checks, etc.) works unchanged.
- **inno_pc pipeline (streaming)**: routed by extension to a module worker (seyond-parser is an ES module, no shim needed). `open` runs a header-only index pass (`scanInnoPc`, ~100 ms per GB) and decodes ONLY frame 0; every later frame is decoded on demand from its byte range (`decodeFrameFromStream`, a few ms). The protocol mirrors pcd-web-worker (open / frame / interleave / detail / close, `mode: 'stream'`), so api-shim's stream path — playback / seek / filters / color fields / point details — works unchanged. Memory holds the raw file bytes plus ONE decoded frame: the old whole-file interleave buffer (and its ~134M-point wall) is gone. Coordinates are right-handed X-forward Y-left Z-up, matching the viewer's Z-up convention; NPS correction is on by default (`radius` / `h_angle` / `v_angle` columns are the pre-NPS raw values, per SDK semantics). Like PCD streaming, color-normalization ranges and bounds accumulate across visited frames instead of being known up front.
- **Dynamic import disabled in workers**: in Chrome 148 (verified headless), `import()` inside a module worker hangs forever, so `inno-web-worker.js` must use static imports.
- **Whole file read into memory**: `file.arrayBuffer()` reads it all at once; the fs shim does `readSync` over the byte array; the streaming frame-by-frame decoding logic is unchanged (memory holds raw file bytes, not decoded columns). Files > **2046 MiB** are rejected with a clear message before reading: Chrome caps a single ArrayBuffer at 2046 MiB (2 GiB − 2 MiB, bisected on Chrome 148), and the read needs exactly one buffer of the file size. With streaming this is the ONLY size wall left (≈ 4.7 min Falcon K / ≈ 6.3 min Robin W at typical point rates); total point count no longer matters.
- **Worker recycling**: simply `terminate()`.
- **Cache busting**: script src / css href in `index.html` carry a `?v=` content-hash query string; api-shim forwards it to the worker URL, and the classic worker forwards it to `importScripts('pcd.js')`. **Always update the hash when updating scripts**, otherwise the browser may keep running old code. seyond-parser library imports ALSO carry `?v=` (including the library's internal imports): SimpleHTTP sends no `Cache-Control` and a hard reload does NOT bypass the cache for worker module imports, so the whole module graph needs fresh URLs. When seyond-parser changes, bump every `?v=` in the chain (library internals + worker imports + the viewer.js hash in index.html). Same convention on the pcap page (`pcap.js` → `pcap-worker.js` → library).

## License

In-house code MIT (repo root `LICENSE`); three.js MIT (`vendor/LICENSE`).