// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Sample grid nodes and midpoints using the production water-layer shader in headless WebGL 2.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../../sdk/src/render/waterCaustics.ts', import.meta.url));
const bundle = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm' });
const { WATER_ZONE_LAYER_GLSL, WATER_ZONE_SHORE_GLSL } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  const samples = await page.evaluate((source) => {
    const width = 4, height = 3;
    const canvas = document.createElement('canvas');
    canvas.width = 7;
    canvas.height = 5;
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false });
    if (!gl) throw new Error('WebGL 2 is required');
    function compile(type, body) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, '#version 300 es\n' + body);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    }
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, `
      void main() {
        gl_Position = vec4(vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0, 0.0, 1.0);
      }`));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `
      precision highp float;
      uniform sampler2D u_zoneSurfaceData;
      ${source}
      out vec4 color;
      void main() {
        vec2 uv = (gl_FragCoord.xy - 0.5) / vec2(6.0, 4.0);
        vec4 sample0 = waterZoneLayer(uv, 0.0);
        float shore = waterZoneShore(uv, sample0.r, vec2(3.0, 2.0), 16.0);
        color = vec4(sample0.g, waterZoneLayer(uv, 1.0).r, waterZoneLayer(uv, 2.0).r, shore * 0.125 + 0.5);
      }`));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.disable(gl.DITHER);

    const data = new Uint8Array(width * height * 3 * 4);
    for (let layer = 0; layer < 3; layer++) {
      for (let j = 0; j < height; j++) {
        for (let i = 0; i < width; i++) {
          const at = ((layer * height + j) * width + i) * 4;
          const sample = 64 * layer + 12 * i + 8 * j;
          const shore = 2.25 - i;
          data[at] = layer === 0 ? Math.round(255 * (0.5 + 0.5 * Math.sign(shore) * Math.sqrt(Math.abs(shore) / 16))) : sample;
          data[at + 1] = sample;
        }
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height * 3, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const bytes = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    return Array.from(bytes);
  }, WATER_ZONE_LAYER_GLSL + "\n" + WATER_ZONE_SHORE_GLSL);
  for (let j = 0; j < 5; j++) {
    for (let i = 0; i < 7; i++) {
      for (let layer = 0; layer < 3; layer++) {
        const actual = samples[(j * 7 + i) * 4 + layer];
        assert.ok(Math.abs(actual - (64 * layer + 6 * i + 4 * j)) <= 1, `layer ${layer} at (${i}, ${j}) returned ${actual}`);
      }
    }
  }
  // The last cell straddles the shore asymmetrically (+0.25, -0.75). Its midpoint is dry.
  const shore = (samples[(2 * 7 + 5) * 4 + 3] / 255 - 0.5) * 8;
  assert.ok(Math.abs(shore - (-0.25)) < 0.06, `expected -0.25 at the shore cell midpoint, received ${shore}`);
  console.log('Water layers and signed shoreline interpolation match the bake grid.');

} finally {
  await browser.close();
}
