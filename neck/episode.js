/* EP.02 悄悄颈椎操 1分钟 · 数据表（谱面按参考视频 3333.mp4 三关编排）
   ① 慢侧倾 ② 慢转头看肩 ③ 沉肩拔高，各 8 次 = 24 次；60 BPM，2s/次（第1拍保持·第2拍回正）。
   左右分道：L 青 / R 柠檬绿；③ 双脚同时（B 计 1 次）。 */
'use strict';
window.EPISODE = (() => {
  const levels = [
    { t: 0,  lv: 1, name: '僵硬青铜', color: '#2ee6a6' },
    { t: 12, lv: 2, name: '松解白银', color: '#3db9ff' },
    { t: 24, lv: 3, name: '灵活黄金', color: '#a78bfa' },
    { t: 36, lv: 4, name: '端正钻石', color: '#ff5c7a' },
    { t: 48, lv: 5, name: '颈椎王者', color: '#ffbe2e' },
  ];
  const tiers = [
    { t: 12, p: 45, name: '僵硬青铜' },
    { t: 24, p: 72, name: '松解白银' },
    { t: 36, p: 86, name: '灵活黄金' },
    { t: 48, p: 95, name: '端正钻石' },
    { t: 56, p: 99, name: '颈椎王者' },
  ];
  const pct = [[0, 12], [12, 45], [24, 72], [36, 86], [48, 95], [56, 99], [60, 99]];
  const LL1 = { L: 'L | 向左慢倾', R: 'R | 向右慢倾' };
  const LL2 = { L: 'L | 左转看肩', R: 'R | 右转看肩' };
  const LL3 = { L: 'L | 沉肩放松', R: 'R | 拉长颈椎' };
  const S1 = '节奏：第1拍慢倾保持 · 第2拍柔和回正';
  const S2 = '节奏：第1拍慢转看肩保持 · 第2拍慢慢转回';
  const S3 = '节奏：第1拍吸气向上拔高 · 第2拍呼气沉肩';
  const titles = [
    { t: 0, title: '中立位', rest: true, sub: '热身 · 收下巴，头顶向上拉长，呼吸均匀', laneLabels: LL1 },
  ];
  const chart = [{ hit: 0.5, dur: 3, label: '中立', side: 'B', free: true }];
  for (let i = 0; i < 8; i++) {
    const R = i % 2 === 1;
    chart.push({ hit: 4 + i * 2, dur: 1.0, label: '慢倾 · 保持', side: R ? 'R' : 'L', pose: R ? 'tiltR' : 'tiltL' });
    titles.push({ t: 4 + i * 2, title: R ? '缓慢向右侧倾 · 松左颈' : '缓慢向左侧倾 · 松右颈', sub: S1, laneLabels: LL1 });
  }
  for (let i = 0; i < 8; i++) {
    const R = i % 2 === 1;
    chart.push({ hit: 20 + i * 2, dur: 1.0, label: '慢转 · 看肩', side: R ? 'R' : 'L', pose: R ? 'turnR' : 'turnL' });
    titles.push({ t: 20 + i * 2, title: R ? '缓慢向右转头看肩' : '缓慢向左转头看肩', sub: S2, laneLabels: LL2 });
  }
  for (let i = 0; i < 8; i++) {
    chart.push({ hit: 36 + i * 2, dur: 1.0, label: '拔高 · 沉肩', side: 'B', pose: 'stretch' });
    titles.push({ t: 36 + i * 2, title: '头顶向上拔高 · 双肩下沉', sub: S3, laneLabels: LL3 });
  }
  chart.push({ hit: 52, dur: 6, label: '归位保持', side: 'B', free: true });
  titles.push({ t: 52, title: '归位保持', sub: '回到中立位 · 收下巴保持，撑完通关', laneLabels: LL3 });
  titles.sort((a, b) => a.t - b.t);
  return {
    id: 'EP.02', duration: 60, bpm: 60, music: 'calm', countBoth: 1,
    levels, tiers, pct, titles, chart,
    actionOn: '缓慢保持', actionOff: '回正',
    lanes: {
      L: { label: 'L | 向左慢倾', color: '#22d3ee' },
      R: { label: 'R | 向右慢倾', color: '#a3e635' },
    },
  };
})();