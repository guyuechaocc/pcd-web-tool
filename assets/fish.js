/* 隐藏入口：连点两下才进入。第一下反馈（变绿摆尾），2s 内第二下放行跳转；超时复位。 */
'use strict';
const fish = document.getElementById('fish');
const WINDOW_MS = 2000;
const idleTitle = fish.title;
let armed = false, timer = 0;

fish.addEventListener('click', (e) => {
  if (armed) { clearTimeout(timer); return; } // 第二下：不拦截，锚点自然跳转
  e.preventDefault();
  armed = true;
  fish.classList.add('armed');
  fish.title = '再点一下，进入摸鱼时间';
  timer = setTimeout(() => {
    armed = false;
    fish.classList.remove('armed');
    fish.title = idleTitle;
  }, WINDOW_MS);
});