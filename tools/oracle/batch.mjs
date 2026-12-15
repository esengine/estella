// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { scene, camera, entity, transform } from './scene.mjs';
import { encodeLinear8, srgbDecode } from './formulas.mjs';

function batchGradient(gamma) {
  const id = gamma ? 'oracle-batch-gradient-gamma' : 'oracle-batch-gradient';
  const doc = scene(id, () => {
    const eye = camera({ cullingMask: 1 });
    eye.components[0] = transform([0, 0, 900]);
    const strip = (name, y, a, b) => entity(name, [transform([0, y, 0]), {
      type: 'MeshRenderer', data: {
        color: { r: 1, g: 1, b: 1, a: 1 }, layer: 0, enabled: true, lit: false,
        geometry: {
          positions: [-90, -35, 90, -35, 90, 35, -90, 35],
          colors: [...a, 1, ...b, 1, ...b, 1, ...a, 1], indices: [0, 1, 2, 0, 2, 3],
        },
      },
    }]);
    return [eye, strip('Red to green', 45, [1, 0, 0], [0, 1, 0]), strip('Black to white', -45, [0, 0, 0], [1, 1, 1])];
  });
  // Endpoints 0 and 1 are identical in both spaces. Only the working space
  // of the interpolation changes the interior of these strips.
  const expect = [64, 140, 256, 371, 447].flatMap(px => {
    const x = px / 511;
    const t = ((px + 0.5) / 512 - 0.05) / 0.9;
    const display = rgb => gamma ? rgb.map(c => Math.round(c * 255)) : encodeLinear8(rgb);
    return [
      { x, y: 0.25, rgb: display([1 - t, t, 0]), tol: 2 },
      { x, y: 0.75, rgb: display([t, t, t]), tol: 2 },
    ];
  });
  return { id, doc, size: 512, play: true, steps: 12, colorSpace: gamma ? 'gamma' : 'linear', msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, expect,
    about: 'Batch vertex gradients interpolate in ' + (gamma ? 'gamma' : 'linear') + ' space' };
}

function batchTint(gamma) {
  const id = gamma ? 'oracle-batch-tint-gamma' : 'oracle-batch-tint';
  const tint = { r: 0.4, g: 0.4, b: 0.4, a: 1 };
  const swatches = [[0.2, 0.2, 0.2], [0.4, 0.2, 0], [0, 0.4, 0.2], [0.2, 0, 0.4], [1, 0.4, 0.2]];
  const expected = swatches.map(rgb => gamma ? rgb.map(c => Math.floor(c * 102))
    : encodeLinear8(rgb.map(c => srgbDecode(c) * srgbDecode(0.4))));
  const row = colors => ({
    positions: colors.flatMap((_, i) => {
      const x = -90 + i * 36;
      return [x, -20, x + 36, -20, x + 36, 20, x, 20];
    }),
    colors: colors.flatMap(rgb => Array(4).fill([...rgb, 1]).flat()),
    indices: colors.flatMap((_, i) => [0, 1, 2, 0, 2, 3].map(k => k + i * 4)),
  });
  const geometry = row(swatches);
  const doc = scene(id, () => {
    const eye = camera({ cullingMask: 1 });
    eye.components[0] = transform([0, 0, 900]);
    const strip = (name, y, geometry, color) => entity(name, [transform([0, y, 0]), {
      type: 'MeshRenderer', data: { color, geometry, layer: 0, enabled: true, lit: false },
    }]);
    return [eye, strip('Inline tint', 60, geometry, tint),
      strip('Reference', -60, row(expected.map(rgb => rgb.map(c => c / 255))), { r: 1, g: 1, b: 1, a: 1 })];
  });
  // The host inserts Draw.triangles and Draw.createTriangles between the two scene rows.
  const expect = expected.flatMap((rgb, i) => [0.2, 0.4, 0.6, 0.8].map(y =>
    ({ x: 0.14 + i * 0.18, y, rgb, tol: 1 })));
  return { id, doc, size: 512, play: true, steps: 8, colorSpace: gamma ? 'gamma' : 'linear', msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, triangleRows: { geometry, tint }, expect,
    about: 'Inline, immediate and buffered triangles multiply tints in ' + (gamma ? 'gamma' : 'linear') + ' space' };
}

export const BATCH_SCENES = [batchGradient(false), batchGradient(true), batchTint(false), batchTint(true)];
