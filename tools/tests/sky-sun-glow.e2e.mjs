// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../../sdk/src/postprocess/sunGlow.ts', import.meta.url));
const bundle = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm' });
const { SUN_GLOW_GLSL } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  const tested = await page.evaluate(source => {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const gl = canvas.getContext('webgl2', { antialias: false });
    if (!gl) throw new Error('WebGL 2 is required');
    const program = gl.createProgram();
    function attach(type, src) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, '#version 300 es\n' + src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    attach(gl.VERTEX_SHADER, `void main() {
      gl_Position = vec4(vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0, 0.0, 1.0);
    }`);
    attach(gl.FRAGMENT_SHADER, `precision highp float;
      uniform float u_offset, u_radius;
      out vec4 color;
      ${source}
      void main() {
        vec2 offset = gl_FragCoord.xy - vec2(31.5 + u_offset);
        float radii = length(offset) / u_radius;
        float ground = (0.05 * exp(-radii / 3.0) + 0.006 * exp(-radii / 24.0)) * 4096.0;
        float filtered = sunGlowAureole(radii, offset, u_radius) * 4096.0;
        color = vec4(floor(ground), fract(ground) * 255.0, floor(filtered), fract(filtered) * 255.0) / 255.0;
      }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.disable(gl.DITHER);
    function sample(offset, radius) {
      gl.uniform1f(gl.getUniformLocation(program, 'u_offset'), offset);
      gl.uniform1f(gl.getUniformLocation(program, 'u_radius'), radius);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const bytes = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      let point = 0, filtered = 0, peakDelta = 0;
      for (let i = 0; i < bytes.length; i += 4) {
        const a = (bytes[i] + bytes[i + 1] / 255) / 4096;
        const b = (bytes[i + 2] + bytes[i + 3] / 255) / 4096;
        point += a;
        filtered += b;
        peakDelta = Math.max(peakDelta, Math.abs(a - b));
      }
      return { point, filtered, peakDelta };
    }
    const min = Math.PI / 180 * 0.265 * 0.2 * 64 / Math.tan(50 * Math.PI / 180);
    return {
      small: [0, 0.25, 0.5].map(offset => sample(offset, min)),
      resolved: sample(0.25, 0.7),
      expected: 2 * Math.PI * min ** 2 * (0.05 * 3 ** 2 + 0.006 * 24 ** 2),
    };
  }, SUN_GLOW_GLSL);
  const point = tested.small.map(s => s.point);
  const filtered = tested.small.map(s => s.filtered);
  const span = values => Math.max(...values) - Math.min(...values);
  assert.ok(span(point) > tested.expected * 0.5, 'the fixture must expose pixel-alignment drift');
  assert.ok(span(filtered) < tested.expected * 0.03, JSON.stringify(tested));
  assert.ok(filtered.every(v => Math.abs(v / tested.expected - 1) < 0.04), JSON.stringify(tested));
  assert.equal(tested.resolved.peakDelta, 0, 'resolved glow keeps its radial shape');
  console.log(JSON.stringify(tested));
} finally {
  await browser.close();
}

