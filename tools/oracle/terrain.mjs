// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { ambient, camera, entity, scene, SIZE, transform } from './scene.mjs';

const arrowLayer = 'oracle-terrain-tiling-arrow.esterrainlayer';
const layer = (tile) => ({ tile, tint: [1, 1, 1], normalStrength: 0 });

// The splat map paints a different layer on each half. Changing the first
// layer's tile size must give the same color probes on the second layer.
export const TERRAIN_SCENES = [['fine', 0.4], ['coarse', 16]].map(([variant, tile]) => {
  const id = `oracle-terrain-tiling-${variant}`;
  const firstLayer = `${id}.esterrainlayer`;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 40, nearPlane: 0.1, farPlane: 200, clearFlags: 3 });
    view.components[0] = transform([0, 40, 0], { x: -0.7071068, y: 0, z: 0, w: 0.7071068 });
    return [
      view,
      ambient(1),
      entity('Ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 32, sizeZ: 32, height: 4, cellSize: 1, detail: 1,
        heightmap: '/scenes/terrain-paint/height.png',
        splatmap: '/scenes/terrain-paint/splat.png',
        layers: [`/scenes/${firstLayer}`, `/scenes/${arrowLayer}`],
      } }]),
    ];
  });
  return {
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 8,
    files: {
      [firstLayer]: layer(tile),
      [arrowLayer]: { ...layer(2), albedo: '/scenes/sprite-rendering/textures/arrow.png' },
    },
    expect: [[180, [60, 117, 149]], [210, [90, 175, 223]], [240, [24, 24, 24]]]
      .map(([x, rgb]) => ({ x: x / (SIZE - 1), y: 127 / (SIZE - 1), rgb, tol: 8 })),
  };
});
