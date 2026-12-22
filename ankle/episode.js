/* EP.03 悄悄抬脚尖 1分钟 · 数据表
   规范做法：踝泵 = 勾脚尖(背屈)/绷脚尖(跖屈)各保持 2 秒交替 + 踝绕环 + 快速泵血。 */
'use strict';
window.EPISODE = (() => {
  const levels = [
    { t: 0,  lv: 1, name: '桌下青铜', color: '#2ee6a6' },
    { t: 12, lv: 2, name: '微动白银', color: '#3db9ff' },
    { t: 24, lv: 3, name: '循环黄金', color: '#a78bfa' },
    { t: 36, lv: 4, name: '泵血钻石', color: '#ff5c7a' },
    { t: 48, lv: 5, name: '踝泵王者', color: '#ffbe2e' },
  ];
  const tiers = [
    { t: 12, p: 45, name: '桌下青铜' },
    { t: 24, p: 72, name: '微动白银' },
    { t: 36, p: 86, name: '循环黄金' },
    { t: 48, p: 95, name: '泵血钻石' },
    { t: 56, p: 99, name: '踝泵王者' },
  ];
  const pct = [[0, 12], [12, 45], [24, 72], [36, 86], [48, 95], [56, 99], [60, 99]];
  const titles = [
    { t: 0,  title: '放松',     rest: true, sub: '热身 · 脚踝放松，先找到勾绷的感觉' },
    { t: 4,  title: '勾绷交替', sub: '抬脚尖 2 秒 → 绷脚尖 2 秒 · 缓慢交替，配合呼吸' },
    { t: 20, title: '踝绕环',   sub: '踝关节慢速绕环 · 左右各两圈，幅度舒适' },
    { t: 32, title: '泵!',      sub: '进入泵血段 · 跟着 120 BPM 快速勾绷交替！' },
    { t: 48, title: '顶峰保持', sub: '抬脚尖保持到顶 · 撑完直接封神，超越 99% 打工人！' },
    { t: 56, title: '放松',     rest: true, sub: '收尾 · 脚踝放松，血液回流中' },
  ];
  const chart = [{ hit: 0.5, dur: 3, label: '踝放松', dir: 0 }];
  for (const b of [4, 8, 12, 16]) {
    chart.push({ hit: b, dur: 2, label: '抬脚尖', dir: 0 });
    chart.push({ hit: b + 2.5, dur: 2, label: '绷脚尖', dir: 180 });
  }
  chart.push({ hit: 20.5, dur: 4, label: '绕环·左', dir: 0 });
  chart.push({ hit: 25.5, dur: 4, label: '绕环·右', dir: 0 });
  for (let i = 0, t = 32; t < 48; i++, t += 0.5) {
    chart.push({ hit: t, dur: 0, label: '泵!', dir: i % 2 ? 180 : 0 });
  }
  chart.push({ hit: 48.5, dur: 7, label: '顶峰保持', dir: 0 });
  return {
    id: 'EP.03', duration: 60, bpm: 120,
    levels, tiers, pct, titles, chart,
    actionOn: '勾绷发力', actionOff: '放松',
    focusCenter: [120, 190],
  };
})();