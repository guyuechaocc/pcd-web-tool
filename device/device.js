// Lidar HTTP command link builder. NO requests are issued from this page:
// the firmware's HTTP service sends no CORS headers and GitHub Pages (HTTPS)
// cannot reach a plain-http LAN device anyway. Instead we build
//   http://<ip>:<port>/command/?<cmd>
// and open it as a TOP-LEVEL navigation in a new tab; the browser displays
// the reply verbatim (text replies are not subject to CORS / mixed-content
// restrictions).
//
// The shortcut-download panel uses the same links for commands whose reply
// is a FILE (get_anglehv_table, download_internal_file=...). NOTE: on the
// HTTPS site a plain click does NOT download - Chrome/Edge/Firefox block
// downloads initiated from a secure page over plain HTTP as mixed-content
// downloads (the new tab flashes and closes, nothing in chrome://downloads).
// The hint therefore tells the user to RIGHT-CLICK the button and choose
// "Save link as...", which works. Direct clicks still work when the page
// itself is served over HTTP (e.g. local testing).
// The save name cannot be controlled from here: the `download` attribute is
// ignored cross-origin, the firmware sends no Content-Disposition, and the
// /command/<name>?<cmd> path trick (which older PCS firmware ignores, letting
// the browser pick <name>) 404s on newer firmware. So the links stay on the
// canonical /command/?<cmd> URL that works everywhere; the hint tells the
// user to save under the name shown on the button.
//
// Input convention matches the desktop tool's config-panel HTTP debug tab
// (electron-lidar-tool panel-debug.js): the box holds the part AFTER
// `/command/?`, the prefix is ALWAYS prepended - there is exactly one way to
// write a request. The suggestion list and its keyboard behaviour are ported
// from that panel's attachSuggest.
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const t = (key, params) => window.i18n.t(key, params);
  const EMPTY = '—';

  // Command suggestions, copied from electron-lidar-tool
  // src/renderer/config-presets.js DEBUG_SUGGESTIONS.http (keep in sync).
  // Entries are the part AFTER `/command/?`; extend by hand as firmware adds
  // commands. Plain strings on purpose - no logic lives in this table.
  // The file-download commands (get_anglehv_table / download_internal_file)
  // are web-only additions, not in the desktop list; they are also exposed
  // as shortcut buttons below.
  const SUGGESTIONS = [
    'get_usage',
    'get_commands',
    'get_frame_sync_stats',
    'get_enabled',
    'set_stop',
    'get_sw_version',
    'get_fw_version',
    'get_sdk_api_version',
    'get_sdk_version',
    'get_sdk_build_tag',
    'get_sdk_build_time',
    'get_sn',
    'get_yaml',
    'get_model',
    'set_mode',
    'set_reboot',
    'get_temperature',
    'get_detector_temps',
    'get_motor_speeds',
    'get_mode_status',
    'get_roi',
    'set_roi',
    'get_frame_rate',
    'get_reflectance_mode',
    'set_reflectance_mode',
    'get_return_mode',
    'set_return_mode',
    'get_command_line',
    'get_debug',
    'get_status_interval_ms',
    'get_udp_ports_ip',
    'get_udp_raw_port',
    'get_udp_raw_data',
    'get_udp_ip',
    'get_time',
    'get_uptime',
    'get_pid',
    'get_system_stats',
    'get_output_stats',
    'get_cpu_read',
    'get_cpu_signal',
    'get_cpu_angle',
    'get_cpu_n0',
    'get_cpu_n1',
    'get_cpu_deliver',
    'get_stage_read',
    'get_stage_signal',
    'get_stage_angle',
    'get_stage_n0',
    'get_stage_n1',
    'get_stage_deliver',
    'get_support',
    'get_error_log',
    'get_error_log_size',
    'get_error_log_file',
    'get_starting_log',
    'get_time_sync_type',
    'get_ref_info',
    'get_polygon_current',
    'get_inner_faults',
    'get_inner_faults_all_info',
    'set_inner_fault',
    'set_clear_inner_fault',
    'set_clear_inner_faults',
    'set_long_duration_test',
    'set_clear_long_duration_test',
    'set_noise_log_enable',
    'set_faults_save_raw',
    // file downloads (also available as shortcut buttons below)
    'get_anglehv_table',
    'download_internal_file=lidar.yaml',
    'reg_rd=0x818',
    'reg_wr=0x818&value=1',
  ];

  // Shortcut file downloads (rendered as buttons under the command panel).
  // `file` is the name the user should save the file as - it labels the
  // button; the browser's actual save name depends on the firmware (see the
  // header comment). `labelKey` is the i18n prefix, the button text is
  // `${t(labelKey)} ${file}`.
  const SHORTCUTS = [
    { cmd: 'get_anglehv_table', file: 'HVtable.bin', labelKey: 'dev.dlHv' },
    { cmd: 'download_internal_file=lidar.yaml', file: 'lidar.yaml', labelKey: 'dev.dlYaml' },
  ];

  // -------------------------------------------------------------------------
  // command suggestions (prefix autocomplete under the input)
  //
  // Ported from electron-lidar-tool panel-debug.js attachSuggest: typing
  // filters the list (whole-string prefix match ranks above a match on the
  // start of any later token); choosing an entry only fills the box - the
  // user still presses Enter (or the Open button) to actually open the link.
  // The HTML owns the .cmd-wrap wrapper; the menu is appended next to the
  // input inside it.
  // -------------------------------------------------------------------------
  function matchScore(cmd, q) {
    const c = cmd.toLowerCase();
    if (c.startsWith(q)) return 2;
    if (c.split(/\s+/).some((tok) => tok.startsWith(q))) return 1;
    return -1;
  }

  // Returns `handleKey` for the input's keydown handler (true = consumed).
  function attachSuggest(input, items, onAccept) {
    const wrap = input.parentElement;   // .cmd-wrap (position:relative)
    const menu = document.createElement('div');
    menu.className = 'suggest hidden';
    wrap.appendChild(menu);

    let matches = [];
    let index = -1;        // -1 = nothing highlighted
    let navigated = false; // arrows used since the last refresh

    function hide() {
      menu.classList.add('hidden');
      index = -1;
      navigated = false;
    }

    function highlight() {
      const kids = menu.querySelectorAll('.suggest-item');
      kids.forEach((el, i) => el.classList.toggle('active', i === index));
      if (index >= 0 && kids[index]) kids[index].scrollIntoView({ block: 'nearest' });
    }

    function accept(i) {
      const v = matches[i];
      if (v == null) return;
      input.value = v;
      if (onAccept) onAccept(v);
      hide();
      input.focus();
      input.setSelectionRange(v.length, v.length);
    }

    // rebuild the visible list from the current input value
    function refresh() {
      index = -1;
      navigated = false;
      const q = input.value.trim().toLowerCase();
      const scored = [];
      for (const cmd of items) {
        const score = q ? matchScore(cmd, q) : 0;
        if (score >= 0) scored.push({ cmd, score });
      }
      // stable sort: equal scores keep the declaration order of the table
      scored.sort((a, b) => b.score - a.score);
      matches = scored.map((x) => x.cmd);

      menu.innerHTML = '';
      if (matches.length === 0 || input.disabled) {
        hide();
        return;
      }
      matches.forEach((cmd, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'suggest-item';
        b.textContent = cmd;
        // mousedown (not click) + preventDefault: blur would close the menu
        // before a click ever lands
        b.addEventListener('mousedown', (e) => {
          e.preventDefault();
          accept(i);
        });
        menu.appendChild(b);
      });
      const hint = document.createElement('div');
      hint.className = 'suggest-hint';
      hint.textContent = t('dev.suggestHint');
      menu.appendChild(hint);
      menu.classList.remove('hidden');
    }

    input.addEventListener('focus', () => {
      // an EMPTY box never opens the list: suggestions appear only once the
      // user actually starts typing
      if (input.disabled || !input.value.trim()) {
        hide();
        return;
      }
      refresh();
    });
    // filter while typing (not only on focus, or the list goes stale)
    input.addEventListener('input', () => {
      if (input.disabled || !input.value.trim()) {
        hide();
        return;
      }
      refresh();
    });
    // accepting is done on mousedown (which prevents this blur); every other
    // way of leaving the box simply closes the menu
    input.addEventListener('blur', hide);

    return {
      handleKey(e) {
        if (menu.classList.contains('hidden')) return false;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          index = (index + 1) % matches.length;
          navigated = true;
          highlight();
          return true;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          index = (index - 1 + matches.length) % matches.length;
          navigated = true;
          highlight();
          return true;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          accept(index >= 0 ? index : 0);
          return true;
        }
        if (e.key === 'Escape') {
          hide();
          return true;
        }
        if (e.key === 'Enter') {
          // only take over after the user explicitly navigated with the
          // arrows; otherwise Enter keeps opening the link
          if (navigated && index >= 0) {
            e.preventDefault();
            accept(index);
            return true;
          }
          hide();
        }
        return false;
      },
    };
  }

  // -------------------------------------------------------------------------
  // URL building + validation
  // -------------------------------------------------------------------------
  const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

  function validIp(s) {
    const m = IPV4_RE.exec(s);
    return !!m && m.slice(1).every((o) => +o <= 255);
  }

  function validPort(s) {
    return /^\d+$/.test(s) && +s >= 1 && +s <= 65535;
  }

  // Returns { url } when everything is valid, otherwise { errKey, errEl }.
  function buildUrl() {
    const ip = $('ip-input').value.trim();
    const port = $('port-input').value.trim();
    const cmd = $('cmd-input').value.trim();
    if (!validIp(ip)) return { errKey: 'dev.errIp', errEl: 'target-err' };
    if (!validPort(port)) return { errKey: 'dev.errPort', errEl: 'target-err' };
    if (!cmd) return { errKey: 'dev.errCmd', errEl: 'cmd-err' };
    // the prefix is ALWAYS prepended (single writing convention, as in the
    // desktop tool): pasting `/command/?get_sn` yields a double prefix
    return { url: 'http://' + ip + ':' + port + '/command/?' + cmd };
  }

  function render() {
    const ip = $('ip-input').value.trim();
    const port = $('port-input').value.trim();
    $('target-line').textContent = t('dev.targetPreview', {
      host: ip || EMPTY,
      port: port || EMPTY,
    });

    const r = buildUrl();
    const open = $('btn-open');
    const copy = $('btn-copy');
    const targetErr = $('target-err');
    const cmdErr = $('cmd-err');
    targetErr.classList.add('hidden');
    cmdErr.classList.add('hidden');
    if (r.url) {
      $('url-line').textContent = r.url;
      open.href = r.url;
      open.classList.remove('disabled');
      open.removeAttribute('aria-disabled');
      copy.disabled = false;
    } else {
      $('url-line').textContent = EMPTY;
      open.removeAttribute('href');
      open.classList.add('disabled');
      open.setAttribute('aria-disabled', 'true');
      copy.disabled = true;
      // an empty command box on first load is not an error yet: only nag
      // once the user has interacted with it
      if (r.errEl !== 'cmd-err' || cmdTouched) {
        const el = $(r.errEl);
        el.textContent = t(r.errKey);
        el.classList.remove('hidden');
      }
    }
    renderShortcuts();
  }

  // -------------------------------------------------------------------------
  // shortcut downloads (file-returning commands)
  //
  // Rows are built once from SHORTCUTS; render() keeps href / disabled state
  // in sync with the target inputs. Labels are set in renderShortcuts (not
  // via data-i18n) because they combine the translated prefix with the file
  // name, and render() re-runs on lang-changed.
  // -------------------------------------------------------------------------
  const dlLinks = SHORTCUTS.map((s) => {
    const row = document.createElement('div');
    row.className = 'dl-row';
    const a = document.createElement('a');
    a.className = 'btn-open disabled';
    a.target = '_blank';
    a.rel = 'noopener';
    a.setAttribute('aria-disabled', 'true');
    const cmd = document.createElement('span');
    cmd.className = 'dl-cmd';
    cmd.textContent = s.cmd;
    row.appendChild(a);
    row.appendChild(cmd);
    $('dl-list').appendChild(row);
    // a disabled "button" is still an <a>: swallow the click explicitly
    a.addEventListener('click', (e) => {
      if (a.classList.contains('disabled')) e.preventDefault();
    });
    return { a, s };
  });

  function renderShortcuts() {
    const ip = $('ip-input').value.trim();
    const port = $('port-input').value.trim();
    const ok = validIp(ip) && validPort(port);
    dlLinks.forEach(({ a, s }) => {
      a.textContent = t(s.labelKey) + ' ' + s.file;
      if (ok) {
        a.href = 'http://' + ip + ':' + port + '/command/?' + s.cmd;
        a.classList.remove('disabled');
        a.removeAttribute('aria-disabled');
      } else {
        a.removeAttribute('href');
        a.classList.add('disabled');
        a.setAttribute('aria-disabled', 'true');
      }
    });
  }

  let cmdTouched = false;

  function openLink() {
    const open = $('btn-open');
    if (open.classList.contains('disabled')) {
      cmdTouched = true;
      render();
      return;
    }
    open.click();   // top-level navigation in a new tab (target=_blank)
  }

  // -------------------------------------------------------------------------
  // copy (clipboard API + legacy fallback for non-secure contexts)
  // -------------------------------------------------------------------------
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through to the legacy path */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // persistence (ip / port / command survive a reload)
  // -------------------------------------------------------------------------
  const LS = { ip: 'lidar-http-ip', port: 'lidar-http-port', cmd: 'lidar-http-cmd' };

  function save() {
    try {
      localStorage.setItem(LS.ip, $('ip-input').value);
      localStorage.setItem(LS.port, $('port-input').value);
      localStorage.setItem(LS.cmd, $('cmd-input').value);
    } catch (e) { /* storage unavailable (private mode etc.) - non-fatal */ }
  }

  function restore() {
    try {
      const ip = localStorage.getItem(LS.ip);
      const port = localStorage.getItem(LS.port);
      const cmd = localStorage.getItem(LS.cmd);
      if (ip !== null) $('ip-input').value = ip;
      if (port !== null) $('port-input').value = port;
      if (cmd !== null) $('cmd-input').value = cmd;
    } catch (e) { /* non-fatal */ }
  }

  // -------------------------------------------------------------------------
  // events
  // -------------------------------------------------------------------------
  const cmdInput = $('cmd-input');
  const sugg = attachSuggest(cmdInput, SUGGESTIONS, () => { save(); render(); });

  ['ip-input', 'port-input', 'cmd-input'].forEach((id) => {
    $(id).addEventListener('input', () => {
      if (id === 'cmd-input') cmdTouched = true;
      save();
      render();
    });
  });

  cmdInput.addEventListener('keydown', (e) => {
    if (sugg.handleKey(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      openLink();
    }
  });

  // a disabled "button" is still an <a>: swallow the click explicitly
  $('btn-open').addEventListener('click', (e) => {
    if ($('btn-open').classList.contains('disabled')) {
      e.preventDefault();
      cmdTouched = true;
      render();
    }
  });

  $('btn-copy').addEventListener('click', async () => {
    const btn = $('btn-copy');
    const r = buildUrl();
    if (!r.url) return;
    const ok = await copyText(r.url);
    btn.textContent = t(ok ? 'dev.copied' : 'dev.copyFail');
    btn.classList.add(ok ? 'ok' : 'bad');
    clearTimeout(btn.__flashTimer);
    btn.__flashTimer = setTimeout(() => {
      btn.textContent = t('dev.copy');
      btn.classList.remove('ok', 'bad');
    }, 1200);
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
  document.addEventListener('lang-changed', () => {
    syncLangBtn();
    render();
  });

  // ---- init ----
  window.i18n.applyI18n();
  syncLangBtn();
  restore();
  render();
})();