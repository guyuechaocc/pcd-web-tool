/* EP.01 悄悄缩肛 2分钟 · 数据表（谱面按参考视频逐帧还原） */
'use strict';
window.EPISODE = (() => {
  const levels = [
    { t: 0,  lv: 1, name: '摸鱼青铜', color: '#2ee6a6' },
    { t: 24, lv: 2, name: '工位白银', color: '#3db9ff' },
    { t: 48, lv: 3, name: '隐形黄金', color: '#a78bfa' },
    { t: 72, lv: 4, name: '核心钻石', color: '#ff5c7a' },
    { t: 96, lv: 5, name: '盆底王者', color: '#ffbe2e' },
  ];
  const tiers = [
    { t: 24,  p: 45, name: '摸鱼青铜' },
    { t: 48,  p: 72, name: '工位白银' },
    { t: 72,  p: 86, name: '隐形黄金' },
    { t: 96,  p: 95, name: '核心钻石' },
    { t: 112, p: 99, name: '盆底王者' },
  ];
  const pct = [[0, 12], [24, 45], [48, 72], [72, 86], [96, 95], [112, 99], [120, 99]];
  const titles = [
    { t: 0,   title: '放松',     rest: true, sub: '热身阶段 · 呼吸均匀，先找到向上提拉的感觉' },
    { t: 24,  title: '快收',     sub: '进入白银段位 · 跟着劲舞鼓点连续快收！' },
    { t: 40,  title: '稳住',     sub: '进入白银段位 · 跟着劲舞鼓点连续快收！' },
    { t: 48,  title: '收50%',    sub: '新花样：先收一半再拉满 · 50% 的人倒在这一段' },
    { t: 72,  title: '核心提拉', sub: '表面波澜不惊 · 桌下稳住别抖，马上冲击王者' },
    { t: 96,  title: '王者保持', sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
    { t: 103.5, title: '快收!',   sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
    { t: 107, title: '终极6拍!', sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
    { t: 111, title: '最后封神!', sub: '最后 24 秒 · 撑完直接封神，超越 99% 打工人！' },
  ];
  const chart = [];
  for (const t of [2, 8, 14, 20]) chart.push({ hit: t, dur: 3, label: '收紧' });
  for (let t = 25; t < 48; t += 0.5) chart.push({ hit: t, dur: 0, label: '快收' });
  for (let b = 49; b < 72; b += 4) {
    chart.push({ hit: b, dur: 1.2, label: '收50%' });
    chart.push({ hit: b + 1.7, dur: 1.2, label: '顶峰停' });
  }
  for (const t of [73, 81, 89]) chart.push({ hit: t, dur: 6, label: '核心提拉' });
  chart.push({ hit: 97, dur: 6, label: '王者保持' });
  for (let i = 0; i < 6; i++) chart.push({ hit: 104 + i * 0.5, dur: 0, label: '快收!' });
  chart.push({ hit: 107.5, dur: 3, label: '终极6拍!' });
  chart.push({ hit: 112, dur: 4, label: '最后封神!' });
  return {
    id: 'EP.01', duration: 120, bpm: 120, music: 'dance',
    levels, tiers, pct, titles, chart,
    actionOn: '收紧提拉', actionOff: '放松',
    focusCenter: [198, 150],
  };
})();