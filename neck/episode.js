/* EP.02 悄悄颈椎操 1分钟 · 数据表
   规范做法：米字八方向缓慢活动，到位停 3 秒回正；禁止快速绕环甩头。 */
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
  const SUB8 = '米字操 · 缓慢到位停 3 秒，再回中立位';
  const titles = [
    { t: 0,  title: '中立位', rest: true, sub: '热身 · 收下巴，头顶向上拉长，呼吸均匀' },
    { t: 4,  title: '低头',   sub: SUB8 },
    { t: 8,  title: '仰头',   sub: SUB8 + ' · 幅度以无疼痛为限' },
    { t: 12, title: '左偏',   sub: SUB8 + ' · 左耳找左肩，别耸肩' },
    { t: 16, title: '右偏',   sub: SUB8 + ' · 右耳找右肩，别耸肩' },
    { t: 20, title: '左上',   sub: SUB8 + ' · 向左上 45° 拉伸' },
    { t: 24, title: '右上',   sub: SUB8 + ' · 向右上 45° 拉伸' },
    { t: 28, title: '左下',   sub: SUB8 + ' · 向左下 45° 缓慢低头' },
    { t: 32, title: '右下',   sub: SUB8 + ' · 向右下 45° 缓慢低头' },
    { t: 36, title: '低头',   sub: '第二轮 · 四主方向再来一遍，更慢更稳' },
    { t: 40, title: '仰头',   sub: '第二轮 · 四主方向再来一遍，更慢更稳' },
    { t: 44, title: '左偏',   sub: '第二轮 · 四主方向再来一遍，更慢更稳' },
    { t: 48, title: '右偏',   sub: '第二轮 · 四主方向再来一遍，更慢更稳' },
    { t: 52, title: '归位保持', sub: '回到中立位 · 收下巴保持，撑完通关' },
  ];
  const DIRS = [
    ['低头', 180], ['仰头', 0], ['左偏', 270], ['右偏', 90],
    ['左上', 315], ['右上', 45], ['左下', 225], ['右下', 135],
  ];
  const chart = [{ hit: 0.5, dur: 3, label: '收下巴', dir: 0 }];
  DIRS.forEach(([name, dir], i) => {
    chart.push({ hit: 4 + i * 4 + 0.3, dur: 3, label: name, dir });
  });
  DIRS.slice(0, 4).forEach(([name, dir], i) => {
    chart.push({ hit: 36 + i * 4 + 0.3, dur: 3, label: name, dir });
  });
  chart.push({ hit: 52.5, dur: 7, label: '归位保持', dir: 0 });
  return {
    id: 'EP.02', duration: 60, bpm: 60,
    levels, tiers, pct, titles, chart,
    actionOn: '缓慢保持', actionOff: '回正',
    focusCenter: [201, 58],
  };
})();