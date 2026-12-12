// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Wrap an unchanged playable export. No game script, GPU context or timer
// runs on opening the file. Only the three captured views are decoded.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, inflateRawSync } from 'node:zlib';

const [game, shots, dest] = process.argv.slice(2);
assert.ok(game && shots && dest, 'node preview.mjs <playable directory> <capture directory> <output.html>');
const page = readFileSync(join(game, 'index.html'), 'utf8');
const runtime = JSON.parse(page.split('window.__GAME_RUNTIME__=')[1].split(';window.__GAME_BUNDLE__=')[0]);
const { quality } = runtime, high = quality.profiles.high;
assert.ok(quality.mode === 'high' && !quality.prewarmShaders && quality.waitForGpu && !page.includes('es-splash-gl'));
assert.ok(high.waterWaves === 8 && high.waterReflectionSteps === 20 && high.renderScale === 1 && high.waterNearDistance === 0);
assert.ok(high.waterDisplacement && high.waterCaustics && high.waterWavelets && high.waterMirror);
const bundle = JSON.parse(page.split('window.__GAME_BUNDLE__=')[1].split(';')[0]);
const code = bundle.z ? inflateRawSync(Buffer.from(bundle.z, 'base64')) : bundle;
assert.ok(code.includes('estella-coast-preview'), 'The export needs the offline frame clock');
const report = JSON.parse(readFileSync(join(shots, 'report.json'), 'utf8'));
const views = ['air', 'cliff', 'beach'].map((k, i) => {
  const state = report.frames[k];
  assert.ok(state.view === i && state.mode === 'high' && state.wavelets && state.waves === 8);
  const bytes = readFileSync(join(shots, k + '.png')).toString('base64');
  const alt = ['从海岬上空俯瞰沙滩与海面', '沿崖观察浪花', '从沙滩看退浪'][i];
  return '<img draggable="false" alt="' + alt + '" ' + (i ? 'hidden ' : '') + 'src="data:image/png;base64,' + bytes + '">';
}).join('\n');
const packed = gzipSync(page, { level: 6 }).toString('base64');
const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>热带海岸 · Estella</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0a1b22;color:#f4f5e8;font:15px/1.5 system-ui,'Microsoft YaHei',sans-serif}main{margin:auto;width:min(100%,1476px);padding:0 18px}
header,footer,nav{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
header{padding:16px 0}header span{color:#9cdccf;font-size:12px;letter-spacing:.16em}h1{font-size:20px;letter-spacing:.04em;margin:0;font-weight:600}
nav{justify-content:flex-start;gap:4px}button{border:1px solid #41606a;border-radius:6px;background:none;padding:.52em 1em;color:#eef8f9;cursor:pointer;font:inherit}button[aria-pressed=true]{background:#ade4cd;color:#0c2622;border-color:#ade4cd}button:focus-visible{outline:3px solid #f5c37b;outline-offset:2px}
#stage{margin:auto;position:relative;overflow:hidden;aspect-ratio:8/5;max-width:100%;width:min(100%,calc(160vh - 248px));min-width:min(320px,100%);background:#07141a}img{width:100%;height:100%;display:block}iframe{border:0;display:block;position:absolute;left:0;top:0;transform-origin:top left} [hidden]{display:none!important}footer{color:#b6cdd2;font-size:14px;padding:14px 0 18px}#hint{margin:0;max-width:70ch}#exit{background:#ffe5c4;color:#321d0d}dialog{background:#102e37;color:#edf6ee;border:1px solid #557174;border-radius:10px;width:min(414px,92vw);padding:24px}dialog::backdrop{background:#031016b5}dialog button{margin:.5em .5em 0 0}dialog h2{font-size:19px;margin:0} @media(max-width:650px){main{padding:0 10px}header{padding:10px 0}button{padding:.45em .9em}}
#confirm{background:#ade4cd;color:#0c2622}

#stage { background:#0c2830 } #exit { min-width:7rem }
dialog p { line-height:1.65 } #launch { background:#ade4cd;color:#0c2622 }
</style></head><body><main>
<header><h1>热带海岸　<span>ESTELLA</span></h1>
<nav aria-label="选择视角"><button aria-pressed="true">航拍</button><button aria-pressed="false">沿崖</button><button aria-pressed="false">近滩</button></nav></header>
<div id="stage">${views}</div>
<footer>
<p id="hint" role="status">实机截图 · C 或方向键切换视角 · 3D 未启动</p>
<button id="launch">启动 3D</button><button hidden id="exit">停止 3D</button>
</footer></main>
<dialog aria-labelledby="title"><h2 id="title">启动实时海岸</h2>
<p>使用完整水体、间接光和植被，按窗口像素绘制，最高 1440 × 900，每秒最多 30 帧。</p>
<p>首次编译可能超过一分钟。显卡繁忙时请保留截图。按 Esc 或切换到后台会结束预览。</p>
<button id="cancel" autofocus>保留截图</button><button id="confirm">启动高画质 3D</button>
</dialog>
<script type="application/octet-stream" id="payload">${packed}</script>
<script>
const $ = q => document.querySelector(q);
const pics = Array.from(document.images), buttons = Array.from(document.querySelectorAll('nav button'));
const dialog = $('dialog'), stage = $('#stage'), hint = $('#hint'), initial = hint.textContent;
let frame = null, current = 0, timeout, active = false;
function show(i) {
  if (frame) return;
  current = (i + 3) % 3;
  buttons.forEach((button, index) => {
    button.setAttribute('aria-pressed', String(index === current));
    pics[index].hidden = index !== current;
  });
}
function fit() {
  if (!frame) return;
  const density = Math.max(1, devicePixelRatio);
  const w = Math.max(1, Math.min(stage.clientWidth, Math.floor(1440 / density)));
  const h = Math.max(1, Math.min(stage.clientHeight, Math.floor(900 / density)));
  frame.width = w;
  frame.height = h;
  frame.style.transform = 'scale(' + stage.clientWidth / w + ',' + stage.clientHeight / h + ')';
  if (active) hint.textContent = '实时 3D · 高画质 · C 切换视角，空格横移，Esc 退出';
}
function stop(message) {
  if (dialog.open) dialog.close();
  if (!frame) return;
  clearTimeout(timeout);
  frame.remove();
  frame = null;
  active = false;
  $('nav').hidden = false;
  $('#exit').hidden = true;
  $('#launch').hidden = false;
  hint.textContent = message || initial;
  show(current);
  $('#launch').focus({ preventScroll:true });
}
async function start() {
  if (!dialog.open || frame || document.hidden) return;
  dialog.close();
  $('nav').hidden = true;
  $('#exit').hidden = false;
  $('#launch').hidden = true;
  $('#exit').focus({ preventScroll:true });
  hint.textContent = '正在解包，当前显示实机截图。可随时停止。';
  const child = document.createElement('iframe');
  frame = child;
  child.name = 'estella-coast-preview';
  child.title = '热带海岸实时画面';
  child.setAttribute('sandbox', 'allow-scripts');
  child.style.opacity = '0';
  fit();
  timeout = setTimeout(() => stop('启动超时，已停止并返回截图。'), 120000);
  try {
    // Bound each decode and yield regularly while unpacking the game.
    // A cancelled session never attaches a late iframe.
    const encoded = $('#payload').textContent;
    const chunks = [];
    for (let i = 0; i < encoded.length; i += 262144) {
      const part = encoded.slice(i, i + 262144);
      chunks.push(Uint8Array.fromBase64 ? Uint8Array.fromBase64(part) : Uint8Array.from(atob(part), ch => ch.charCodeAt(0)));
      if (i % 2097152 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      if (child !== frame) return;
    }
    const data = new Blob(chunks).stream().pipeThrough(new DecompressionStream('gzip'));
    const content = await new Response(data).text();
    if (child !== frame || document.hidden) return;
    child.srcdoc = content;
    stage.append(child);
    hint.textContent = '正在加载引擎，当前显示实机截图。';
  } catch {
    if (child === frame) stop('无法启动，请使用支持 WebGL2 和流式解压的桌面浏览器。');
  }
}
buttons.forEach((button, i) => button.onclick = () => show(i));
$('#launch').onclick = () => dialog.showModal();
$('#cancel').onclick = () => dialog.close();
$('#exit').onclick = () => stop();
$('#confirm').onclick = start;
window.addEventListener('message', event => {
  if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return;
  if (event.data === 'coast:stop') stop();
  else if (event.data === 'coast:error') stop('3D 启动失败，已返回截图。');
  else if (event.data === 'coast:ready') {
    clearTimeout(timeout);
    active = true;
    frame.style.opacity = '1';
    frame.focus();
    fit();
  } else if (!active && event.data?.type === 'coast:phase') {
    hint.textContent = event.data.message + ' · 当前显示实机截图';
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && frame) stop();
  if (frame || dialog.open || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.code === 'KeyC' || event.key === 'ArrowRight') show(current + 1);
  if (event.key === 'ArrowLeft') show(current - 1);
});
window.addEventListener('resize', fit);
window.addEventListener('pagehide', () => stop());
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
</script></body></html>`;
writeFileSync(dest, html);
