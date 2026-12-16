// UTC timestamp converter: bidirectional timestamp <-> date conversion.
// All integer math uses BigInt so µs/ns timestamps (beyond
// Number.MAX_SAFE_INTEGER) never lose precision; only the final Date
// formatting step goes through Number, keeping the sub-ms remainder apart.
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const t = (key, params) => window.i18n.t(key, params);
  const EMPTY = '—';

  // ---- unit tables (everything is expressed in nanoseconds) ----
  const NS_PER = { s: 1000000000n, ms: 1000000n, us: 1000n, ns: 1n };
  const FRAC_DIGITS = { s: 0, ms: 3, us: 6, ns: 9 };
  const UNIT_LABEL = { s: 's', ms: 'ms', us: 'µs', ns: 'ns' };
  const MAX_MS = 8640000000000000n; // JS Date limit: ±8.64e15 ms (~±275,000 years)

  // BigInt division truncates toward zero; timestamps need floor so that
  // pre-1970 (negative) values keep a non-negative sub-unit remainder.
  function floorDiv(a, b) {
    let q = a / b;
    if (a % b !== 0n && a < 0n) q -= 1n;
    return q;
  }

  function nsToDate(ns) {
    const ms = floorDiv(ns, 1000000n);
    if (ms > MAX_MS || ms < -MAX_MS) return null;
    return { date: new Date(Number(ms)), remNs: ns - ms * 1000000n };
  }

  // ---- formatting ----
  const p2 = (n) => String(n).padStart(2, '0');

  function fracString(date, remNs, digits) {
    if (digits === 0) return '';
    // timezone offsets are whole minutes, so the ms part is offset-independent
    const fracNs = BigInt(date.getUTCMilliseconds()) * 1000000n + remNs;
    return '.' + fracNs.toString().padStart(9, '0').slice(0, digits);
  }

  function fmtUTC(date, remNs, digits) {
    const base = date.getUTCFullYear() + '-' + p2(date.getUTCMonth() + 1) + '-' + p2(date.getUTCDate())
      + 'T' + p2(date.getUTCHours()) + ':' + p2(date.getUTCMinutes()) + ':' + p2(date.getUTCSeconds());
    return base + fracString(date, remNs, digits) + 'Z';
  }

  function localBase(date) {
    return date.getFullYear() + '-' + p2(date.getMonth() + 1) + '-' + p2(date.getDate())
      + ' ' + p2(date.getHours()) + ':' + p2(date.getMinutes()) + ':' + p2(date.getSeconds());
  }

  function tzSuffix(date) {
    const off = -date.getTimezoneOffset(); // minutes east of UTC
    const sign = off >= 0 ? '+' : '-';
    const a = Math.abs(off);
    return 'UTC' + sign + p2(Math.floor(a / 60)) + ':' + p2(a % 60);
  }

  function fmtLocal(date, remNs, digits) {
    return localBase(date) + fracString(date, remNs, digits) + ' (' + tzSuffix(date) + ')';
  }

  function fmtRelative(date) {
    const rtf = new Intl.RelativeTimeFormat(window.i18n.getLang() === 'zh' ? 'zh' : 'en', { numeric: 'auto' });
    const diffSec = (date.getTime() - Date.now()) / 1000;
    const abs = Math.abs(diffSec);
    if (abs < 60) return rtf.format(Math.round(diffSec), 'second');
    if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour');
    if (abs < 86400 * 30) return rtf.format(Math.round(diffSec / 86400), 'day');
    if (abs < 86400 * 365) return rtf.format(Math.round(diffSec / (86400 * 30)), 'month');
    return rtf.format(Math.round(diffSec / (86400 * 365)), 'year');
  }

  // magnitude heuristic for the current era: ~1.8e9 s / 1.8e12 ms / 1.8e15 µs / 1.8e18 ns
  function detectUnit(absV) {
    if (absV < 100000000000n) return 's';
    if (absV < 100000000000000n) return 'ms';
    if (absV < 100000000000000000n) return 'us';
    return 'ns';
  }

  // ---- timestamp -> date ----
  const TS_OUTS = ['out-utc', 'out-local', 'out-rel'];

  function renderTs2Date() {
    const errEl = $('ts-err');
    const detEl = $('ts-detected');
    const clear = () => TS_OUTS.forEach((id) => { $(id).textContent = EMPTY; });
    const fail = (key) => {
      errEl.textContent = t(key);
      errEl.classList.remove('hidden');
      clear();
    };
    errEl.classList.add('hidden');
    detEl.textContent = '';
    const raw = $('ts-input').value.replace(/[\s,_]/g, '');
    if (!raw) { clear(); return; }
    if (!/^[+-]?\d+$/.test(raw)) { fail('ts.errTs'); return; }
    const v = BigInt(raw);
    const detected = detectUnit(v < 0n ? -v : v);
    detEl.textContent = t('ts.detected', { unit: UNIT_LABEL[detected] });
    let unit = $('ts-unit').value;
    if (unit === 'auto') unit = detected;
    const r = nsToDate(v * NS_PER[unit]);
    if (!r) { fail('ts.errRange'); return; }
    const digits = FRAC_DIGITS[unit];
    $('out-utc').textContent = fmtUTC(r.date, r.remNs, digits);
    $('out-local').textContent = fmtLocal(r.date, r.remNs, digits);
    $('out-rel').textContent = fmtRelative(r.date);
  }

  // ---- date -> timestamp ----
  // ISO 8601 with T or space separator; time / seconds / fraction optional;
  // optional Z or ±HH:MM / ±HHMM zone suffix. Parsed by hand (not new Date())
  // to keep sub-millisecond digits and avoid engine-specific string parsing.
  const DATE_RE = /^(\d{4,6})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,9}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
  const DATE_OUTS = ['out-s', 'out-ms', 'out-us', 'out-ns'];

  function makeDate(y, mo, d, h, mi, s, utc) {
    const dt = new Date(0);
    if (utc) { dt.setUTCFullYear(y, mo - 1, d); dt.setUTCHours(h, mi, s, 0); }
    else { dt.setFullYear(y, mo - 1, d); dt.setHours(h, mi, s, 0); }
    return dt;
  }

  function renderDate2Ts() {
    const errEl = $('date-err');
    const clear = () => DATE_OUTS.forEach((id) => { $(id).textContent = EMPTY; });
    const fail = (key) => {
      errEl.textContent = t(key);
      errEl.classList.remove('hidden');
      clear();
    };
    errEl.classList.add('hidden');
    const raw = $('date-input').value.trim();
    if (!raw) { clear(); return; }
    const m = DATE_RE.exec(raw);
    if (!m) { fail('ts.errDate'); return; }
    const y = +m[1], mo = +m[2], d = +m[3];
    const h = m[4] === undefined ? 0 : +m[4];
    const mi = m[5] === undefined ? 0 : +m[5];
    const s = m[6] === undefined ? 0 : +m[6];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
      fail('ts.errDateInvalid'); return;
    }
    const fracNs = BigInt((m[7] || '0').padEnd(9, '0')); // 0..999999999
    const tz = m[8] ? m[8].toUpperCase() : null;
    const asUtc = tz !== null || $('date-mode').value === 'utc';
    // build in UTC first so the read-back check below is offset-independent
    let dt = makeDate(y, mo, d, h, mi, s, true);
    if (Number.isNaN(dt.getTime())) { fail('ts.errRange'); return; }
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d
      || dt.getUTCHours() !== h || dt.getUTCMinutes() !== mi || dt.getUTCSeconds() !== s) {
      fail('ts.errDateInvalid'); return; // e.g. 2026-02-30 rolled over
    }
    if (tz && tz !== 'Z') {
      const sign = tz[0] === '-' ? -1 : 1;
      const offMin = sign * (+tz.slice(1, 3) * 60 + +tz.slice(-2));
      dt = new Date(dt.getTime() - offMin * 60000);
    } else if (!asUtc) {
      // reinterpret the same wall-clock fields in the local zone
      dt = makeDate(y, mo, d, h, mi, s, false);
      // DST gaps shift the wall clock; reject instead of silently moving it
      if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d
        || dt.getHours() !== h || dt.getMinutes() !== mi || dt.getSeconds() !== s) {
        fail('ts.errDateInvalid'); return;
      }
    }
    if (Number.isNaN(dt.getTime()) || BigInt(Math.abs(dt.getTime())) > MAX_MS) {
      fail('ts.errRange'); return;
    }
    // dt holds whole seconds (ms = 0); the fraction is a positive ns offset,
    // which stays correct for pre-1970 negative epochs too
    const nsTotal = BigInt(dt.getTime()) * 1000000n + fracNs;
    $('out-s').textContent = floorDiv(nsTotal, NS_PER.s).toString();
    $('out-ms').textContent = floorDiv(nsTotal, NS_PER.ms).toString();
    $('out-us').textContent = floorDiv(nsTotal, NS_PER.us).toString();
    $('out-ns').textContent = nsTotal.toString();
  }

  // ---- live "now" panel ----
  function tick() {
    const now = new Date();
    $('now-utc').textContent = fmtUTC(now, 0n, 0).replace('T', ' ').slice(0, -1);
    $('now-local').textContent = fmtLocal(now, 0n, 0);
    $('now-ts').textContent = String(Math.floor(now.getTime() / 1000));
    renderTs2Date(); // keep the relative-time output fresh
  }

  // ---- copy (clipboard API + legacy fallback for non-secure contexts) ----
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

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-copy]');
    if (!btn) return;
    const text = $(btn.dataset.copy).textContent;
    if (!text || text === EMPTY) return;
    const ok = await copyText(text);
    btn.textContent = t(ok ? 'ts.copied' : 'ts.copyFail');
    btn.classList.add(ok ? 'ok' : 'bad');
    clearTimeout(btn.__flashTimer);
    btn.__flashTimer = setTimeout(() => {
      btn.textContent = t('ts.copy');
      btn.classList.remove('ok', 'bad');
    }, 1200);
  });

  // ---- events ----
  $('ts-input').addEventListener('input', renderTs2Date);
  $('ts-unit').addEventListener('change', renderTs2Date);
  $('date-input').addEventListener('input', renderDate2Ts);
  $('date-mode').addEventListener('change', renderDate2Ts);

  $('btn-now').addEventListener('click', () => {
    const now = new Date();
    $('date-input').value = $('date-mode').value === 'utc'
      ? fmtUTC(now, 0n, 3).slice(0, -1).replace('T', ' ') // no Z: the mode selects interpretation
      : localBase(now) + fracString(now, 0n, 3);
    renderDate2Ts();
  });

  // ---- language toggle (same single-button pattern as the calib page) ----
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
    tick();
    renderDate2Ts();
  });

  // ---- init ----
  window.i18n.applyI18n();
  syncLangBtn();
  tick();
  renderDate2Ts();
  setInterval(tick, 1000);
})();