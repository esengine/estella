// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { ambient, camera, entity, probe, scene, SIZE, transform } from './scene.mjs';
import { encodeLinear8 } from './formulas.mjs';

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

// Adjacent plots use the same terrain material. One is below the waterline,
// one is well above it. A vertical rebase must not move the wetness band.
for (const layered of [false, true]) {
  const id = `oracle-terrain-wetness-origin${layered ? '-layers' : ''}`;
  const material = `${id}.esmaterial`;
  const tint = { r: 1, g: 1, b: 1, a: 1 };
  const terrain = (name, x, y) => entity(name, [transform([x, y, 0]), { type: 'Terrain', data: {
    sizeX: 72, sizeZ: 100, height: 1, cellSize: 3, detail: 1, collision: false,
    heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`,
    ...(layered ? {
      splatmap: '/scenes/terrain-paint/splat.png',
      layers: ['/scenes/terrain-layer-occlusion/open.esterrainlayer', '/scenes/terrain-layer-occlusion/open.esterrainlayer'],
    } : {}),
  } }]);
  const doc = scene(id, () => {
    const view = camera({ farPlane: 450, clearFlags: 3 });
    view.components[0].data.position.y = 1400;
    return [view, ambient(1), terrain('Wet ground', -48, 1080), terrain('Dry ground', 48, 1140)];
  });
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', originStep: 1000, runtimeTextures: true, warm: true, steps: 12,
    files: { [material]: {
      version: '1.0', type: 'material', shader: layered ? 'builtin:terrain-layers' : 'builtin:terrain',
      blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { ...(layered ? {} : { u_tint0: tint, u_tint1: tint, u_tint2: tint, u_tint3: tint, u_relief: 0 }), u_macroVariation: 0,
        u_wetLevel: 1100, u_wetBand: 15 },
    } },
    expect: [[-48, 0.55], [48, 1]].map(([x, light]) => ({
      ...probe(x, 0), rgb: encodeLinear8([light, light, light]), tol: 4,
    })),
    about: 'The same world-space waterline shades terrain before and after a vertical render-origin shift',
  });
}
