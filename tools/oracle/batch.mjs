// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { scene, camera, entity, transform } from './scene.mjs';
import { encodeLinear8 } from './formulas.mjs';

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

export const BATCH_SCENES = [batchGradient(false), batchGradient(true)];
