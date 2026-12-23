/* EP.03 悄悄抬脚尖 1分36秒 · 数据表（谱面按参考视频 2222.mp4 四段编排）
   ① 双脚勾起 ② 交替起（左先） ③ 双脚抓地 ④ 双脚勾起→双脚踮起收尾
   左右分道：L 青 / R 橙；side 'B' = 双脚同时。 */
'use strict';
window.EPISODE = (() => {
  const levels = [
    { t: 0,  lv: 1, name: '桌下青铜', color: '#2ee6a6' },
    { t: 24, lv: 2, name: '微动白银', color: '#3db9ff' },
    { t: 48, lv: 3, name: '循环黄金', color: '#a78bfa' },
    { t: 72, lv: 4, name: '泵血钻石', color: '#ff5c7a' },
    { t: 88, lv: 5, name: '踝泵王者', color: '#ffbe2e' },
  ];
  const tiers = [
    { t: 24, p: 45, name: '桌下青铜' },
    { t: 48, p: 72, name: '微动白银' },
    { t: 72, p: 86, name: '循环黄金' },
    { t: 88, p: 95, name: '泵血钻石' },
    { t: 96, p: 99, name: '踝泵王者' },
  ];
  const pct = [[0, 12], [24, 45], [48, 72], [72, 86], [88, 95], [96, 99]];
  const titles = [
    { t: 0,  title: '放松',     rest: true, sub: '热身 · 脚踝放松，先找到勾绷的感觉' },
    { t: 2,  title: '双脚勾起', sub: '脚跟贴地，勾起脚尖 · 左右同时' },
    { t: 32, title: '交替踮起', sub: '前脚掌贴地，只抬脚跟 · 左先右后' },
    { t: 58, title: '双脚抓地', sub: '脚趾轻抓，再松开 · 左右同时' },
    { t: 80, title: '双脚勾起', sub: '最后冲刺 · 脚跟贴地，勾起脚尖' },
    { t: 89, title: '双脚踮起', sub: '保持到顶 · 撑完直接封神，超越 99% 打工人！' },
  ];
  const chart = [{ hit: 0.5, dur: 1.5, label: '放松', side: 'B', dir: 0 }];
  for (let b = 2; b < 32; b += 2) {
    chart.push({ hit: b, dur: 1.2, label: '勾起', side: 'B', dir: 0 });
    chart.push({ hit: b + 1.5, dur: 0, label: '放下', side: 'B', dir: 180 });
  }
  for (let i = 0; i < 26; i++) {
    chart.push({ hit: 32 + i, dur: 0.8, label: '踮起', side: i % 2 ? 'R' : 'L', dir: 0 });
  }
  for (let i = 0; i < 22; i++) {
    chart.push({ hit: 58 + i, dur: 0, label: '抓地', side: 'B', dir: 180 });
  }
  for (const b of [80, 82, 84, 86]) chart.push({ hit: b, dur: 1.2, label: '勾起', side: 'B', dir: 0 });
  chart.push({ hit: 89, dur: 6, label: '踮起', side: 'B', dir: 0 });
  return {
    id: 'EP.03', duration: 96, bpm: 120, music: 'dance',
    levels, tiers, pct, titles, chart,
    actionOn: '勾绷发力', actionOff: '放松',
    lanes: {
      L: { label: 'L | 左脚', color: '#22d3ee' },
      R: { label: 'R | 右脚', color: '#fb923c' },
    },
    focusPoints: { L: [154, 205], R: [219, 205] },
  };
})();