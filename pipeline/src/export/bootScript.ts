// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  bootScript.ts — a project's own start screen: its script, run before the
 *        engine with one variable, `boot`.
 *
 *        boot.onProgress(fn)  0..1, never backwards
 *        boot.onDone(fn)      the game's first frame is up
 *        boot.present(image)  mini-game: draw a 2D canvas over the whole screen
 *        boot.width/height    mini-game: the screen's size in pixels
 *
 * The engine draws nothing of its own for a project that has one.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Script } from 'node:vm';
import { BOOT_SINK_GLOBAL, BOOT_STAGES, BOOT_TOTAL } from '../../../sdk/src/runtime/bootStages';
import { glContextAttributes } from '../../../sdk/src/runtime/packagedRuntime';
import { BOOT_PROGRESS_EVENT, FIRST_FRAME_EVENT } from './splash';

/** The project's script, or undefined when it has none. A script that does not
 *  parse fails the export: inlined, it would take the whole entry with it. */
export async function readBootScript(root: string, file: string | undefined): Promise<string | undefined> {
  if (!file) return undefined;
  let source: string;
  try {
    source = await readFile(path.join(root, file), 'utf8');
  } catch {
    throw new Error(`The start screen script ${file} cannot be read`);
  }
  try {
    new Script(source, { filename: file });
  } catch (error) {
    throw new Error(`The start screen script ${file} does not parse: ${(error as Error).message}`);
  }
  return source;
}

const run = (source: string, api: string): string => `(function (boot) {
${source}
})(${api});`;

/** For a page: the boot's DOM events, handed over as `boot`. */
export function webBootScript(source: string): string {
  return `(function () {
var api = {
  onProgress: function (f) { window.addEventListener('${BOOT_PROGRESS_EVENT}', function (e) { f(e.detail.progress); }); },
  onDone: function (f) { window.addEventListener('${FIRST_FRAME_EVENT}', function () { f(); }); }
};
${run(source, 'api')}
})();
`;
}

/** The share of the bar a separate engine download takes before the runtime starts counting. */
const FETCH_SHARE = BOOT_STAGES.find((s) => s.id === 'engine')!.weight / BOOT_TOTAL;

/**
 * The screen canvas and `present`. The entry takes the host's first canvas, which
 * is the display, so a canvas the script makes is an offscreen one and the display
 * is still free for the engine's WebGL2 context, asked for with the engine's own
 * attributes. Every GL object made here is gone by `done`.
 */
function presentSource(host: string): string {
  return `
var screen = ${host}.createCanvas();
var info = ${host}.getSystemInfoSync();
screen.width = info.windowWidth * (info.pixelRatio || 1);
screen.height = info.windowHeight * (info.pixelRatio || 1);
sink.canvas = screen;
api.width = screen.width;
api.height = screen.height;
var gl = null, program = null, buffer = null, texture = null;
var open = function () {
  gl = screen.getContext('webgl2', ${JSON.stringify(glContextAttributes())});
  if (!gl) return;
  program = gl.createProgram();
  [[gl.VERTEX_SHADER, 'attribute vec2 a;varying vec2 v;void main(){v=vec2(a.x+1.,1.-a.y)*.5;gl_Position=vec4(a,0,1);}'],
   [gl.FRAGMENT_SHADER, 'precision mediump float;varying vec2 v;uniform sampler2D s;void main(){gl_FragColor=texture2D(s,v);}']
  ].forEach(function (part) {
    var shader = gl.createShader(part[0]);
    gl.shaderSource(shader, part[1]);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  });
  gl.bindAttribLocation(program, 0, 'a');
  gl.linkProgram(program);
  buffer = gl.createBuffer();
  texture = gl.createTexture();
};
api.present = function (image) {
  if (over) return;
  if (!gl) open();
  if (!gl) return;
  gl.viewport(0, 0, screen.width, screen.height);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
};
release = function () {
  if (!gl) return;
  gl.disableVertexAttribArray(0);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.useProgram(null);
  gl.deleteTexture(texture);
  gl.deleteBuffer(buffer);
  gl.deleteProgram(program);
};`;
}

/**
 * For a mini-game entry: the sink the runtime reports to, and the script, run
 * from the entry's first line. Leaves `__boot` in scope. `host` is null where the
 * engine must make the display's context itself, and there is no `present`.
 */
export function miniGameBootScript(source: string, host: string | null): string {
  return `var __boot = (function (global) {
var watchers = [], finishers = [], base = 0, last = 0, over = false, release = function () {};
var call = function (f, a) {
  try { f(a); } catch (e) { console.error('[estella] the start screen script threw: ' + ((e && (e.stack || e.message)) || e)); }
};
var tell = function (p) {
  p = Math.min(1, p);
  if (over || !(p > last)) return;
  last = p;
  watchers.forEach(function (f) { call(f, p); });
};
var sink = {
  fetch: function (f) { tell(f * ${FETCH_SHARE}); base = last; },
  report: function (p) { tell(base + (1 - base) * p); },
  done: function () {
    if (over) return;
    tell(1);
    over = true;
    release();
    finishers.forEach(function (f) { call(f); });
  }
};
var api = {
  onProgress: function (f) { watchers.push(f); call(f, last); },
  onDone: function (f) { finishers.push(f); }
};${host ? presentSource(host) : ''}
global.${BOOT_SINK_GLOBAL} = sink;
call(function () {
${run(source, 'api')}
});
return sink;
})(typeof GameGlobal !== 'undefined' ? GameGlobal : globalThis);
`;
}
