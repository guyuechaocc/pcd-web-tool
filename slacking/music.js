/* 工位1分钟 · WebAudio 合成节拍 BGM（零资产、零版权）
   鼓点调度器跟随引擎谱面时钟（lookahead 0.2s），音乐与谱面零漂移；
   切后台随时钟一起 suspend/resume；默认响、可静音，偏好存 localStorage。 */
'use strict';
window.Music = (() => {
  const LOOKAHEAD = 0.2;
  let ctx = null, master = null;
  let style = 'dance', bpm = 120, beat = 0.5;
  let anchor = 0, nextBeat = 0, running = false;
  let muted = false;
  try { muted = localStorage.getItem('gw-muted') === '1'; } catch (e) { /* 隐私模式等 */ }

  const noiseCache = new Map();
  function noiseBuf(c) {
    if (!noiseCache.has(c)) {
      const b = c.createBuffer(1, Math.floor(c.sampleRate * 0.3), c.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      noiseCache.set(c, b);
    }
    return noiseCache.get(c);
  }

  /* ---- 声部（ctx/out 参数化，离线试听复用同一套） ---- */
  function kick(c, out, t) {
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(0.9, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.3);
  }
  function hat(c, out, t) {
    const s = c.createBufferSource(); s.buffer = noiseBuf(c);
    const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 6500;
    const g = c.createGain();
    g.gain.setValueAtTime(0.12, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    s.connect(f); f.connect(g); g.connect(out); s.start(t); s.stop(t + 0.08);
  }
  function clap(c, out, t) {
    const s = c.createBufferSource(); s.buffer = noiseBuf(c);
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 1.2;
    const g = c.createGain();
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    s.connect(f); f.connect(g); g.connect(out); s.start(t); s.stop(t + 0.15);
  }
  function bass(c, out, t, freq) {
    const o = c.createOscillator(); o.type = 'triangle'; o.frequency.value = freq;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 520;
    const g = c.createGain();
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(f); f.connect(g); g.connect(out); o.start(t); o.stop(t + 0.25);
  }
  function blip(c, out, t) {
    const o = c.createOscillator(); o.frequency.value = 880;
    const g = c.createGain();
    g.gain.setValueAtTime(0.05, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.1);
  }
  function pad(c, out, t, freqs, dur) {
    for (const fq of freqs) {
      const o = c.createOscillator(); o.type = 'triangle'; o.frequency.value = fq;
      const g = c.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.045, t + 0.5);
      g.gain.setValueAtTime(0.045, t + dur - 0.6);
      g.gain.linearRampToValueAtTime(0, t + dur);
      o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.05);
    }
  }

  /* ---- 每拍编排 ---- */
  const BASS_SEMIS = [0, 0, 3, 0, 5, 0, 7, 5]; // A 小调五声 riff，每小节 8 个八分
  const CHORDS = [[220, 261.63, 329.63], [196, 246.94, 293.66]]; // Am / G 慢垫
  function scheduleBeat(c, out, b, t, bt, st) {
    if (st === 'calm') {
      blip(c, out, t);
      if (b % 4 === 0) pad(c, out, t, CHORDS[(b / 4) % 2], bt * 4);
      return;
    }
    kick(c, out, t);                      // four-on-the-floor
    hat(c, out, t + bt / 2);              // 反拍 hi-hat
    if (b % 4 === 1 || b % 4 === 3) clap(c, out, t); // 2、4 拍
    for (let e = 0; e < 2; e++) {
      const semi = BASS_SEMIS[(b * 2 + e) % 8];
      bass(c, out, t + e * bt / 2, 55 * Math.pow(2, semi / 12));
    }
  }

  /* ---- 跟随谱面时钟的调度器 ---- */
  function tickClock(t) {
    if (!running || !ctx) return;
    while (nextBeat * beat <= t + LOOKAHEAD) {
      const at = anchor + nextBeat * beat;
      if (at >= ctx.currentTime - 0.05) scheduleBeat(ctx, master, nextBeat, at, beat, style);
      nextBeat++;
    }
  }

  function start(st, bpm_) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!ctx) {
      ctx = new AC();
      master = ctx.createGain();
      master.connect(ctx.destination);
    }
    ctx.resume();
    style = st || 'dance'; bpm = bpm_ || 120; beat = 60 / bpm;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setValueAtTime(muted ? 0 : 1, ctx.currentTime);
    anchor = ctx.currentTime; nextBeat = 0; running = true;
    syncBtn();
  }
  function stop() {
    if (!ctx) return;
    running = false;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(0, ctx.currentTime, 0.25); // ~0.8s 淡出
  }
  function setMuted(m) {
    muted = m;
    try { localStorage.setItem('gw-muted', m ? '1' : '0'); } catch (e) { }
    if (ctx && running) {
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, 0.02);
    }
    syncBtn();
  }

  /* ---- 静音按钮 ---- */
  const btn = document.getElementById('btn-mute');
  function syncBtn() {
    if (!btn) return;
    btn.classList.toggle('muted', muted);
    btn.setAttribute('aria-pressed', String(muted));
    btn.title = muted ? 'BGM 已静音 · 点击开启' : 'BGM 播放中 · 点击静音';
  }
  if (btn) btn.addEventListener('click', () => setMuted(!muted));
  syncBtn();

  /* 切后台：音乐随谱面时钟一起暂停/恢复，防漂移 */
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) ctx.suspend();
    else if (running) ctx.resume();
  });

  /* 离线试听：OfflineAudioContext 渲染同款编排，导出 WAV 用 */
  async function render(st, bpm_, seconds) {
    const c = new OfflineAudioContext(1, Math.floor(22050 * seconds), 22050);
    const bt = 60 / (bpm_ || 120);
    for (let b = 0; b * bt < seconds; b++) scheduleBeat(c, c.destination, b, 0.05 + b * bt, bt, st || 'dance');
    return c.startRendering();
  }

  return {
    start, stop, tick: tickClock, setMuted, render,
    isMuted: () => muted,
    state: () => (ctx ? ctx.state : 'none'),
  };
})();