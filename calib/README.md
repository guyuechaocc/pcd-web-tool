# calib — Web-based extrinsic calibration

Pure static: no backend, no bundler. This folder is self-contained and can be deployed independently to GitHub Pages / nginx / any static server.

## Run

Must be served over HTTP(S) (Web Worker + ES module restrictions); opening via `file://` won't work:

```bash
python3 -m http.server 8080 --directory .
# Open http://127.0.0.1:8080/ in your browser
```

## Features

- Drag in multiple `.pcd` files / "Add PCD" multi-select (ascii / binary; `binary_compressed` reports a clear error)
- Multiple clouds overlaid in their own file coordinates (raw, no centering; the first file's origin is the shared origin); per-cloud "Transform" preview checkbox
- Click the cloud to collect "source point → target point" pairs in sequence / manual point-pair input / pick buttons
- Horn quaternion solver for the rigid transform (≥3 pairs); matrix ⇄ xyz/rpy two-way sync across all three representations (rpy = ZYX intrinsic rotations, degrees)
- Residual table (RMS / max error / per-pair error); export JSON / TXT (**browser download**)
- Camera navigation (TrackballControls + WASD / arrow keys / Q/E); Chinese/English UI toggle (top-right button)

Limits: **8 clouds / 20M total points**. No live frame capture from a LiDAR (the web version has no LiDAR connection).

## Files

| File | Purpose |
|---|---|
| `index.html` | Page skeleton and styles |
| `calib.js` | Main calibration logic (cloud overlay / point picking / solving / preview / export) |
| `calib-math.js` | Pure math: Horn solver, rpy ⇄ matrix, residuals |
| `pcd.js` | PCD parser (zero-dependency, CommonJS, runs in a Worker) |
| `pcd-web-worker.js` | **Full-parse** Worker variant (calibration overlays all frames): single `parse` protocol message, one worker per file, terminated as soon as parsing finishes |
| `api-shim.js` | Browser-side "main process": serial loading queue / 8-cloud & 20M budgets / shared origin / `[x,y,z,0]` packing; export switched to Blob download, "Add PCD" switched to a hidden input |
| `web-boot.js` | Page bootstrap: language toggle, toasts |
| `i18n.js` / `camera-nav.js` | Shared small modules |
| `vendor/` | three.js r185 (MIT, see `vendor/LICENSE`) |
| `assets/` | Icons (self-drawn) |

## Implementation notes

- **File entry**: `api.file.path(f)` stores the File in a registry and returns `f.name`; `calib.addPaths(names)` looks up the registry to get the File back.
- **Export**: Blob + `a.download` browser download; returns the file name so the status bar can show "Saved".
- **Whole file read into memory**: `file.arrayBuffer()` reads it all at once; all frames are fully decoded, subject to the 20M total-point budget.
- **Cache busting**: script src / css href in `index.html` carry a `?v=` content-hash query string; api-shim forwards it to the worker URL, and the worker forwards it to `importScripts('pcd.js')`. **Always update the hash when updating scripts**.

## License

In-house code MIT (repo root `LICENSE`); three.js MIT (`vendor/LICENSE`).