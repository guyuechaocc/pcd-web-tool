// lidar-data page main logic: file drop (pcap OR .inno_pc, auto-detected in
// the worker) → stats / stream selection → angle-table soft prompt → PCD
// export (pcap input can also export .inno_pc; a table-less .inno_pc input
// can export a merged .inno_pc with the uploaded table prepended). All
// parsing, extraction and decoding happen in pcap-worker.js; this file only
// renders and downloads.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const t = (k, vars) => window.i18n.t(k, vars);

  // ---- worker plumbing (request/response by reqId) ----
  const worker = new Worker('pcap-worker.js?v=5', { type: 'module' });
  let nextReqId = 1;
  const pending = new Map();
  worker.onmessage = (e) => {
    const m = e.data;
    const p = pending.get(m.reqId);
    if (!p) return;
    pending.delete(m.reqId);
    if (m.type === 'error') p.reject(new Error(m.message));
    else p.resolve(m);
  };
  worker.onerror = (e) => {
    const err = new Error(e.message || 'worker failed to load');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    showError(t('pc.workerErr', { msg: err.message }));
  };
  function request(cmd, data, transfers) {
    const reqId = nextReqId++;
    return new Promise((resolve, reject) => {
      pending.set(reqId, { resolve, reject });
      worker.postMessage({ cmd, reqId, ...data }, transfers || []);
    });
  }

  // ---- state ----
  let fileName = '';
  let mode = 'pcap';        // 'pcap' | 'inno' (detected by the worker)
  let scan = null;          // normalized scan result from the worker
  let selectedKey = null;   // chosen stream key (srcIp, or 'file' for inno_pc)
  let tableInfo = null;     // { name, tableType, size } once validated
  let busy = false;

  const selectedStream = () => scan && scan.streams.find((s) => s.key === selectedKey);
  // PCD needs angles: either embedded in the capture or uploaded externally.
  const canDecode = () => {
    const s = selectedStream();
    return !!s && (!s.needsAngleTable || s.hasAngleTable || !!tableInfo);
  };

  // ---- formatting helpers ----
  function fmtBytes(n) {
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GiB';
    if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(2) + ' MiB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KiB';
    return n + ' B';
  }
  function fmtTime(sec) {
    if (sec == null) return '—';
    const d = new Date(sec * 1000);
    return d.toISOString().replace('T', ' ').replace('Z', ' UTC');
  }
  function fmtLat(l) {
    if (!l) return '—';
    const ms = (v) => (v / 1000).toFixed(2);
    return `${ms(l.min)} / ${ms(l.mean)} / ${ms(l.max)} ms (min/mean/max, n=${l.count})`;
  }
  function grid(rows) {
    const frag = document.createDocumentFragment();
    for (const [label, val, cls] of rows) {
      const l = document.createElement('span');
      l.className = 'out-label';
      l.textContent = label;
      const v = document.createElement('span');
      v.className = 'out-val' + (cls ? ' ' + cls : '');
      v.textContent = val;
      frag.append(l, v);
    }
    return frag;
  }

  // ---- status / error ----
  function setStatus(msg, ok) {
    const el = $('status');
    el.textContent = msg || '';
    el.classList.toggle('ok', !!ok);
  }
  function showError(msg) {
    const el = $('err');
    el.textContent = msg;
    el.classList.remove('hidden');
  }
  function clearError() { $('err').classList.add('hidden'); }

  // ---- rendering ----
  function renderFile() {
    $('file-name').textContent = fileName;
    const g = $('file-grid');
    if (mode === 'inno') {
      const p = scan.inno;
      // some firmwares (e.g. Robin W) report boot-relative time in ts_start_us
      // (< 1e14 ≈ before 1973): show raw seconds instead of a 1970 date
      const epoch = p.firstTsStartUs != null && p.firstTsStartUs >= 1e14;
      const range = p.firstTs == null ? '—' : epoch
        ? `${fmtTime(p.firstTs)} → ${fmtTime(p.lastTs)}`
        : `${p.firstTs.toFixed(6)} → ${p.lastTs.toFixed(6)} s`;
      g.replaceChildren(grid([
        [t('pc.k.fileSize'), fmtBytes(p.byteLength)],
        [t('pc.k.packets'), String(p.packetCount)],
        [t('pc.k.packetKinds'), `${p.dataPacketCount} / ${p.statusPacketCount} / ${p.tablePacketCount} / ${p.messagePacketCount}`],
        [t('pc.k.frames'), String(p.frameCount), 'accent'],
        [t('pc.k.timeRange'), range],
        [t('pc.k.duration'), p.durationSec != null ? p.durationSec.toFixed(3) + ' s' : '—'],
      ]));
    } else {
      const p = scan.pcap;
      g.replaceChildren(grid([
        [t('pc.k.fileSize'), fmtBytes(p.byteLength)],
        [t('pc.k.tsRes'), p.tsResolution === 'ns' ? 'ns' : 'µs'],
        [t('pc.k.snaplen'), String(p.snaplen)],
        [t('pc.k.records'), String(p.recordCount)],
        [t('pc.k.udp'), String(p.udpCount)],
        [t('pc.k.frag'), String(p.fragmentedCount)],
        [t('pc.k.skipped'), String(p.skippedRecords)],
        [t('pc.k.truncated'), String(p.truncatedRecords), p.truncatedRecords ? 'warn' : ''],
        [t('pc.k.badMagic'), String(p.badMagicPayloads)],
        [t('pc.k.timeRange'), `${fmtTime(p.firstTs)} → ${fmtTime(p.lastTs)}`],
        [t('pc.k.duration'), p.durationSec != null ? p.durationSec.toFixed(3) + ' s' : '—'],
      ]));
    }
    $('file-panel').classList.remove('hidden');
  }

  function renderStreams() {
    const list = $('stream-list');
    list.replaceChildren();
    if (scan.streams.length === 0) {
      const d = document.createElement('div');
      d.className = 'notice';
      d.textContent = t('pc.noStreams') + ' — ' + t('pc.noStreamsSub');
      list.append(d);
      $('streams-panel').classList.remove('hidden');
      return;
    }
    for (const s of scan.streams) {
      const card = document.createElement('div');
      card.className = 'stream-card' + (s.key === selectedKey ? ' selected' : '');
      const title = document.createElement('div');
      title.className = 'stream-title';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'stream';
      radio.checked = s.key === selectedKey;
      const name = document.createElement('span');
      name.textContent = mode === 'inno' ? t('pc.streamFile') : t('pc.stream', { ip: s.srcIp });
      const model = document.createElement('span');
      model.className = 'model-tag';
      model.textContent = s.lidarName || t('pc.k.unknownModel');
      title.append(radio, name, model);
      const g = document.createElement('div');
      g.className = 'out-grid';
      // inno_pc has no network layer: address / ports / fragments / latency
      // do not exist, and the stream size IS the file size (shown above)
      const rows = [];
      if (mode !== 'inno') {
        const ports = [s.dataPort, s.statusPort, s.messagePort].map((x) => (x == null ? '—' : x)).join(' / ');
        rows.push(
          [t('pc.k.addr'), `${s.srcIp} → ${s.dstIp}:${s.dstPort}`],
          [t('pc.k.ports'), ports],
        );
      }
      rows.push(
        [t('pc.k.packets'), String(s.packetCount)],
        [t('pc.k.packetKinds'), `${s.dataPacketCount} / ${s.statusPacketCount} / ${s.tablePacketCount} / ${s.messagePacketCount}`],
      );
      if (mode !== 'inno') {
        rows.push(
          [t('pc.k.fragPackets'), String(s.fragmentedPackets)],
          [t('pc.k.streamBytes'), fmtBytes(s.byteLength)],
        );
      }
      rows.push(
        [t('pc.k.frames'), String(s.frameCount), 'accent'],
        [t('pc.k.incomplete'), String(s.incompleteFrameCount), s.incompleteFrameCount ? 'warn' : ''],
        [t('pc.k.loss'), s.lossRate == null ? '—' :
          `${s.lostPackets} / ${s.expectedPackets} (${(s.lossRate * 100).toFixed(2)}%)`, s.lostPackets ? 'warn' : ''],
      );
      if (mode !== 'inno') rows.push([t('pc.k.latency'), fmtLat(s.latencyUs)]);
      g.append(grid(rows));
      card.append(title, g);
      card.addEventListener('click', () => selectStream(s.key));
      list.append(card);
    }
    $('streams-panel').classList.remove('hidden');
    const s = selectedStream();
    const trunc = $('frames-truncated');
    if (s && s.framesTruncated) {
      trunc.textContent = t('pc.framesTruncated', { n: s.frames.length });
      trunc.classList.remove('hidden');
    } else {
      trunc.classList.add('hidden');
    }
  }

  function renderTable() {
    const s = selectedStream();
    const body = $('table-body');
    body.replaceChildren();
    $('table-panel').classList.toggle('hidden', !s);
    if (!s) return;
    const addText = (cls, text) => {
      const d = document.createElement('div');
      d.className = cls;
      d.textContent = text;
      body.append(d);
      return d;
    };
    if (tableInfo) {
      addText('ok-line', t('pc.tableLoaded', {
        name: tableInfo.name, type: tableInfo.tableType, size: fmtBytes(tableInfo.size),
      }));
      const btn = document.createElement('button');
      btn.textContent = t('pc.tableRemoveBtn');
      btn.title = t('pc.tableRemove');
      btn.addEventListener('click', async () => {
        await request('clear-table', {});
        tableInfo = null;
        renderTable(); renderExport();
      });
      body.append(btn);
      return;
    }
    if (!s.needsAngleTable) {
      addText('hint', t('pc.tableNotNeeded'));
      return;
    }
    if (s.hasAngleTable) {
      addText('ok-line', t('pc.tableEmbedded'));
      return;
    }
    // Compact series without a table: soft prompt — conversion still allowed.
    addText('notice', t('pc.tableRequired', { model: s.lidarName || s.srcIp }));
    addText('hint', t('pc.tableHint'));
    const btn = document.createElement('button');
    btn.textContent = t('pc.tableUpload');
    btn.addEventListener('click', () => $('table-input').click());
    body.append(btn);
    addText('hint', t('pc.tableDrop'));
  }

  function renderExport() {
    const s = selectedStream();
    $('export-panel').classList.toggle('hidden', !s);
    if (!s) return;
    // .inno_pc export: pcap input always; inno input only when the file has
    // no angle table — the export merges the uploaded table into the head
    const innoMerge = mode === 'inno' && s.needsAngleTable && !s.hasAngleTable;
    $('inno-export').classList.toggle('hidden', mode === 'inno' && !innoMerge);
    if (mode !== 'inno') {
      const withTable = !!tableInfo || s.hasAngleTable;
      $('inno-hint').textContent = t('pc.exportInnoHint', {
        tableNote: withTable ? t('pc.tableNoteWith') : t('pc.tableNoteWithout'),
      });
    } else if (innoMerge) {
      $('inno-hint').textContent = tableInfo
        ? t('pc.exportInnoMergeHint') : t('pc.exportInnoMergeNeedTable');
      $('btn-inno').disabled = !tableInfo || busy;
    }
    const ok = canDecode();
    $('btn-pcd').disabled = !ok || busy || s.frames.length === 0;
    $('pcd-need-table').classList.toggle('hidden', ok);
    const fi = $('frame-index');
    fi.max = String(Math.max(1, s.frames.length));
    fi.disabled = s.frames.length === 0;
    $('btn-prev').disabled = $('btn-next').disabled = s.frames.length === 0;
    clampFrame();
    renderFrameInfo();
  }

  function clampFrame() {
    const s = selectedStream();
    const fi = $('frame-index');
    if (!s || s.frames.length === 0) { fi.value = '1'; return; }
    let v = parseInt(fi.value, 10);
    if (!Number.isFinite(v)) v = 1;
    fi.value = String(Math.min(Math.max(v, 1), s.frames.length));
  }

  function renderFrameInfo() {
    const s = selectedStream();
    const el = $('frame-info');
    if (!s || s.frames.length === 0) { el.textContent = '—'; return; }
    const f = s.frames[parseInt($('frame-index').value, 10) - 1];
    el.textContent = `${f.timestamp.toFixed(6)} s · ${f.packetCount} pkt` +
      (f.isComplete ? '' : ' · ' + t('pc.pcdIncomplete')) +
      (f.lostPackets > 0 ? ' · ' + t('pc.pcdLoss', { n: f.lostPackets }) : '');
    el.classList.toggle('warn', !f.isComplete);
  }

  function renderAll() {
    if (!scan) return;
    renderFile(); renderStreams(); renderTable(); renderExport();
    $('another-row').classList.remove('hidden');
  }

  function selectStream(key) {
    if (selectedKey === key) return;
    selectedKey = key;
    // A validated table belongs to one model; drop it when switching streams
    // unless it still matches the new stream's table type.
    const s = selectedStream();
    if (tableInfo && (!s.model || tableInfo.tableType !== s.model.tableType)) {
      tableInfo = null;
      request('clear-table', {});
    }
    $('frame-index').value = '1';
    renderStreams(); renderTable(); renderExport();
  }

  // ---- file loading ----
  async function loadFile(file) {
    if (busy) return;
    busy = true;
    clearError();
    setStatus(t('pc.scanning'));
    try {
      // Chrome reads a file into ONE ArrayBuffer (limit ~2046 MiB): reject
      // before reading so the user gets a clear message, not a raw V8 error.
      if (file.size > 2046 * 1024 ** 2) {
        throw new Error(`file too large (${(file.size / 1024 ** 3).toFixed(2)} GiB); browser limit is ~2046 MiB per file`);
      }
      const buf = await file.arrayBuffer();
      const r = await request('scan', { buffer: buf }, [buf]);
      fileName = file.name;
      mode = r.mode || 'pcap';
      scan = r.scan;
      tableInfo = null;
      const first = scan.streams.find((s) => s.dataPacketCount > 0) || scan.streams[0];
      selectedKey = first ? first.key : null;
      $('frame-index').value = '1';
      renderDrop();
      renderAll();
      setStatus('');
    } catch (err) {
      showError(t('pc.err', { msg: err.message }));
      setStatus('');
      renderDrop();
    } finally {
      busy = false;
      renderExport();
    }
  }

  function download(buffer, name) {
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---- drop zone ----
  const drop = $('drop');
  // The zone is never hidden: once a file is loaded it shrinks to a compact
  // "drop to replace" bar. Text swaps via data-i18n so language toggles work.
  function renderDrop() {
    const loaded = !!scan;
    drop.classList.toggle('loaded', loaded);
    const main = drop.querySelector('.drop-main');
    main.dataset.i18n = loaded ? 'pc.dropReplace' : 'pc.drop';
    main.textContent = t(main.dataset.i18n);
  }
  drop.addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => {
    if (e.target.files[0]) loadFile(e.target.files[0]);
    e.target.value = '';
  });
  for (const ev of ['dragenter', 'dragover']) {
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
    document.addEventListener(ev, (e) => e.preventDefault());
  }
  for (const ev of ['dragleave', 'drop']) {
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); });
  }
  drop.addEventListener('drop', (e) => {
    e.stopPropagation(); // handled here; the document handler covers drops elsewhere
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
  // Allow dropping a replacement file anywhere once one is loaded.
  document.addEventListener('drop', (e) => {
    if (!scan || busy) return;
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  // ---- table upload (click or drag-drop onto the table panel) ----
  async function handleTableFile(file) {
    const s = selectedStream();
    clearError();
    try {
      const buf = await file.arrayBuffer();
      const r = await request('set-table', {
        buffer: buf, expectedType: s && s.model ? s.model.tableType : null,
      }, [buf]);
      if (!r.ok) {
        if (r.reason === 'mismatch') {
          showError(t('pc.tableWrongType', {
            got: r.gotType, want: r.wantType, model: s.lidarName || '',
          }));
        } else {
          showError(t('pc.tableInvalid') + ` (${r.error})`);
        }
        return;
      }
      tableInfo = { name: file.name, tableType: r.tableType, size: r.size };
      renderTable(); renderExport();
    } catch (err) {
      showError(t('pc.err', { msg: err.message }));
    }
  }
  $('table-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) handleTableFile(file);
  });
  // Drop target: only while the selected stream accepts an external table.
  const tablePanel = $('table-panel');
  const tableDropActive = () => {
    const s = selectedStream();
    return !!s && s.needsAngleTable && !s.hasAngleTable && !busy;
  };
  tablePanel.addEventListener('dragover', (e) => {
    if (!tableDropActive()) return;
    e.preventDefault();
    e.stopPropagation();
    tablePanel.classList.add('over');
  });
  tablePanel.addEventListener('dragleave', (e) => {
    e.preventDefault();
    tablePanel.classList.remove('over');
  });
  tablePanel.addEventListener('drop', (e) => {
    if (!tableDropActive()) return;
    e.preventDefault();
    e.stopPropagation(); // don't let the document handler treat it as a pcap
    tablePanel.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) handleTableFile(f);
  });

  // ---- exports ----
  $('btn-inno').addEventListener('click', async () => {
    const s = selectedStream();
    if (!s || busy) return;
    if (mode === 'inno' && !tableInfo) return; // merge export needs a table
    busy = true;
    clearError();
    setStatus(t('pc.exporting'));
    $('btn-inno').disabled = true;
    try {
      const r = await request('export-inno', { streamKey: s.key });
      let name;
      if (mode === 'inno') {
        const base = fileName.replace(/\.inno_pc$/i, '') || 'recording';
        name = `${base}_with_table.inno_pc`;
      } else {
        const base = fileName.replace(/\.(pcap|cap)$/i, '') || 'capture';
        name = `${base}_${s.srcIp}.inno_pc`;
      }
      download(r.buffer, name);
      setStatus(t('pc.saved', { name }), true);
    } catch (err) {
      showError(t('pc.err', { msg: err.message }));
      setStatus('');
    } finally {
      busy = false;
      $('btn-inno').disabled = false;
      renderExport();
    }
  });

  $('btn-pcd').addEventListener('click', async () => {
    const s = selectedStream();
    if (!s || busy || !canDecode()) return;
    busy = true;
    clearError();
    setStatus(t('pc.decoding'));
    renderExport();
    try {
      clampFrame();
      const frameIndex = parseInt($('frame-index').value, 10) - 1;
      const r = await request('export-pcd', {
        streamKey: s.key,
        frameIndex,
        returns: $('opt-returns').value,
        coordinate: $('opt-coordinate').value,
        nps: $('opt-nps').value === 'on',
      });
      const name = `${r.timestamp.toFixed(6)}.pcd`;
      download(r.buffer, name);
      setStatus(t('pc.saved', { name }) + ` (${r.count} pts)`, true);
    } catch (err) {
      showError(t('pc.err', { msg: err.message }));
      setStatus('');
    } finally {
      busy = false;
      renderExport();
    }
  });

  // ---- frame selector ----
  $('frame-index').addEventListener('change', () => { clampFrame(); renderFrameInfo(); });
  $('btn-prev').addEventListener('click', () => {
    const fi = $('frame-index');
    fi.value = String(Math.max(1, parseInt(fi.value, 10) - 1));
    renderFrameInfo();
  });
  $('btn-next').addEventListener('click', () => {
    const s = selectedStream();
    const fi = $('frame-index');
    fi.value = String(Math.min(s ? s.frames.length : 1, parseInt(fi.value, 10) + 1));
    renderFrameInfo();
  });

  // ---- remove ----
  $('btn-remove').addEventListener('click', async () => {
    if (busy) return;
    await request('close', {});
    scan = null; fileName = ''; selectedKey = null; tableInfo = null; mode = 'pcap';
    clearError(); setStatus('');
    $('frame-index').value = '1';
    for (const id of ['file-panel', 'streams-panel', 'table-panel', 'export-panel', 'another-row']) {
      $(id).classList.add('hidden');
    }
    renderDrop();
  });

  // ---- language toggle (same single-button pattern as the timestamp page) ----
  const langBtn = $('btn-lang');
  function syncLangBtn() {
    const zh = window.i18n.getLang() === 'zh';
    langBtn.textContent = zh ? 'EN' : '中';
    langBtn.title = zh ? 'Switch to English' : '切换到中文';
  }
  langBtn.addEventListener('click', () => {
    window.i18n.setLang(window.i18n.getLang() === 'zh' ? 'en' : 'zh');
  });
  window.addEventListener('lang-changed', () => {
    syncLangBtn();
    renderAll();
  });

  // ---- init ----
  window.i18n.apply();
  syncLangBtn();
})();