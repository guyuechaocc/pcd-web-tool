// Shared drag & drop helper: turns an element into a local-file drop zone.
// The renderer only receives a File object; the real OS path comes from preload
// (webUtils.getPathForFile), so callers never touch File.path themselves.
(function () {
  // dragenter/dragleave are counted so moving across children cannot flicker.
  // `dragover` must preventDefault or the browser never fires `drop`.
  // The window-level guard in app.js swallows drops outside the zones (which
  // would otherwise navigate to file://...).
  function bind(el, onPath, onNoPath) {
    if (!el) return;
    let depth = 0;
    const hover = (on) => el.classList.toggle('drop-hover', on);
    el.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      depth++;
      hover(true);
    });
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    el.addEventListener('dragleave', (e) => {
      e.stopPropagation();
      if (--depth <= 0) { depth = 0; hover(false); }
    });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      depth = 0;
      hover(false);
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      const path = window.api.file.path(file);
      if (!path) {
        // a .pcd still goes through the PCD entry point so the failure is logged
        if (window.PcdDrop && window.PcdDrop.matches(file.name)) {
          window.PcdDrop.noPath(file.name);
          return;
        }
        if (window.ReplayDrop && window.ReplayDrop.matches(file.name)) {
          if (window.ReplayDrop.noPath) window.ReplayDrop.noPath(file.name);
          return;
        }
        if (onNoPath) onNoPath(file);
        return;
      }
      // a .pcd is always a point cloud, never a firmware/replay file, even when
      // it is dropped on one of those zones
      if (window.PcdDrop && window.PcdDrop.matches(path)) {
        window.PcdDrop.load(path, file.name);
        return;
      }
      // a data file (.pcap) is routed to window.ReplayDrop when present,
      // instead of the generic path handler
      if (window.ReplayDrop && window.ReplayDrop.matches(path)) {
        window.ReplayDrop.load(path);
        return;
      }
      onPath(path);
    });
  }

  window.FileDrop = { bind };
})();
