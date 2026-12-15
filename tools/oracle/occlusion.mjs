// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  occlusion.mjs — oracle scenes for SSAO and GTAO.
 *
 * Both estimate how closed-in a point is from the depth buffer, with a few rotated samples per pixel, so a pixel's exact value is the
 * estimator's noise and not a formula. What they promise is not noise, and that is what is checked:
 *
 *   - An open flat surface is not occluded by itself: the floor stays exactly its own colour, at a steep angle and at a grazing one.
 *   - The radius is a WORLD length and a hard edge to what counts as an occluder: a floor farther from a tall box than the radius is
 *     exactly its own colour, and a floor well inside the radius is darker. Counted over the whole frame by the pixels' distance to the
 *     box, which is geometry.
 *
 * The box is brighter than the floor (code 255 against 231), so the pixels that are neither are the floor's darkened ones.
 */
import { scene, camera, mesh, volume, ambient, sun, entity, transform, SIZE, HALF } from './scene.mjs';
import { encodeLinear8, axisAngle, norm, rotate, dot, sunAim } from './formulas.mjs';

const FLOOR = 0.8;
const fx = (type, uniforms) => ({ type, enabled: true, uniforms });
const PX_PER_UNIT = SIZE / (2 * HALF);

/**
 * Radius test. A 40 x 40 box, a third of the radius tall, in the middle of a floor seen from straight above. Its height is what
 * matters: a sample counts as an occluder only inside the radius in THREE dimensions, so a box taller than the radius occludes nothing
 * from above, and one a third of it casts its shade out to about the radius.
 */
function radiusTest({ id, effect, radius }) {
  const BOX_HALF = 20, BOX_HEIGHT = radius * 0.3;
  const doc = scene(id, () => [
    camera(), mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [FLOOR, FLOOR, FLOOR], { lit: false }),
    mesh('Box', 'cube', [0, 5 + BOX_HEIGHT / 2, 0], [0.4, BOX_HEIGHT / 100, 0.4], [1, 1, 1], { lit: false }),
    volume([fx(effect, effect === 'ssao' ? { u_radius: radius, u_intensity: 1, u_bias: 0.12, u_power: 1.6 } : { u_radius: radius, u_intensity: 1, u_power: 1.4, u_thickness: 0.5 })]),
  ]);
  // The distance, in world units, from each pixel's centre to the box's square on the floor.
  let far = 0, near = 0, inside = 0, mid = 0;
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const x = ((i + 0.5) / SIZE - 0.5) * 2 * HALF, z = ((j + 0.5) / SIZE - 0.5) * 2 * HALF;
      const dx = Math.max(Math.abs(x) - BOX_HALF, 0), dz = Math.max(Math.abs(z) - BOX_HALF, 0), d = Math.hypot(dx, dz);
      if (d === 0) continue; // the box's own top
      const texel = 1 / PX_PER_UNIT;
      if (d > radius * 1.15 + 3 * texel) far++;     // beyond the radius, with a few texels for the blur and the upsample
      if (d > radius * 0.35) mid++;                 // anything nearer than this must have been darkened
      if (d < radius * 0.12) near++;                // at the foot of the box
      if (d < radius * 1.15 + 3 * texel) inside++;  // nothing outside the radius is darkened
    }
  }
  const floor = encodeLinear8([FLOOR, FLOOR, FLOOR])[0];
  const count = [
    // The floor's own colour: all of what lies beyond the radius, and none of what lies well inside it.
    { rgb: [floor, floor, floor], tol: 0, atLeast: far, atMost: mid },
    // Darker than the floor by more than the tolerance (the box top, 255, is above the window): at least the foot of the box, and no more
    // than what is within reach. A box a third of the radius high shades its foot by 3 to 9 percent, so the window is a couple of codes wide.
    { rgb: [115, 115, 115], tol: 114, atLeast: near, atMost: inside },
  ];
  return { id, doc, colorSpace: 'linear', count, about: `${effect.toUpperCase()} radius ${radius}: untouched beyond it (${far} px at least), darkened well inside it (${near} px at least)` };
}

// Cover the entire viewport. Interior probes miss horizons raised by clamped taps at the frame edge.
function grazingFloor(id, perspective) {
  const colour = [FLOOR, FLOOR, FLOOR];
  const doc = scene(id, () => {
    const cam = camera({ projectionType: perspective ? 0 : 1, orthoSize: 128, fov: 50, nearPlane: 1, farPlane: 3000, clearFlags: 3 });
    cam.components[0] = transform(perspective ? [0, 30, 60] : [0, 250, 0], axisAngle([1, 0, 0], perspective ? -27 : -10));
    return [
      cam, mesh('Floor', 'cube', [0, -5, 0], [50, 0.1, 50], colour, { lit: false, castShadows: false }),
      volume([fx('gtao', { u_radius: perspective ? 15 : 40, u_intensity: 1, u_power: 1.4, u_gtaoSlices: perspective ? 3 : 2 })]),
    ];
  });
  return {
    id, doc, colorSpace: 'linear', msaa: 1, steps: 6, uniform: true, quality: { mode: 'off', asyncShaderCompile: false },
    count: [{ rgb: encodeLinear8(colour), tol: 2, atLeast: SIZE * SIZE }],
    about: 'GTAO leaves an unobstructed grazing floor at its own colour all the way to the frame edges',
  };
}

/** Flatness test: a camera 32 degrees down over a big floor; no pixel of it may be darkened. */
function flatFloor({ id, effect, nearPlane = 1 }) {
  const FOV = 50, PITCH = -32, EYE = [0, 250, 300], FLOOR_TOP = 5;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV, nearPlane, farPlane: 4000 }), mesh('Floor', 'cube', [0, 0, 0], [8, 0.1, 8], [FLOOR, FLOOR, FLOOR], { lit: false }),
    volume([fx(effect, effect === 'ssao' ? { u_radius: 40, u_intensity: 1, u_bias: 0.12, u_power: 1.6 } : { u_radius: 40, u_intensity: 1, u_power: 1.4, u_thickness: 0.5 })]),
  ]);
  const cam = doc.entities.find((e) => e.name === 'Camera');
  cam.components[0].data.position = { x: EYE[0], y: EYE[1], z: EYE[2] };
  const q = axisAngle([1, 0, 0], PITCH);
  cam.components[0].data.rotation = q;
  const t = Math.tan((FOV * Math.PI) / 360);
  const rgb = encodeLinear8([FLOOR, FLOOR, FLOOR]);
  const expect = [];
  for (let j = 140; j <= 250; j += 14) {
    for (let i = 20; i <= 236; i += 36) {
      const nx = (2 * (i + 0.5)) / SIZE - 1, ny = 1 - (2 * (j + 0.5)) / SIZE;
      const dir = norm(rotate(q, norm([nx * t, ny * t, -1])));
      if (dir[1] >= -0.05) continue;
      const s = (FLOOR_TOP - EYE[1]) / dir[1], hx = EYE[0] + dir[0] * s, hz = EYE[2] + dir[2] * s;
      if (Math.abs(hx) < 380 && Math.abs(hz) < 380) expect.push({ x: i / (SIZE - 1), y: j / (SIZE - 1), rgb, tol: 2 });
    }
  }
  return { id, doc, colorSpace: 'linear', expect, about: `${effect.toUpperCase()}: an open floor seen 32 degrees down is not darkened` };
}

function thinForeground(effect, floorShade) {
  const id = `oracle-${effect}-thin-foreground`;
  // The strand fits wholly inside even pixel 158. A half-size AO pass samples
  // odd depth texels, so the strand must get its own full-size evaluation.
  const x = ((158.5 / SIZE) - 0.5) * 2 * HALF;
  const doc = scene(id, () => [
    camera(),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [FLOOR, FLOOR, FLOOR], { lit: false }),
    mesh('Occluder', 'cube', [0, 25, 0], [0.4, 0.4, 1.5], [1, 1, 1], { lit: false }),
    mesh('Foreground strand', 'cube', [x, 140, 0], [0.0072, 0.01, 1.4], [1, 1, 1], { lit: false }),
    volume([fx(effect, { u_intensity: 2, u_radius: 75, u_power: 2.5,
      ...(effect === 'ssao' ? { u_bias: 0.03 } : { u_thickness: 0 }) })]),
  ]);
  const expect = [100, 128, 142].flatMap(y => [
    { x: 158 / (SIZE - 1), y: y / (SIZE - 1), rgb: [255, 255, 255], tol: 3 },
    { x: 157 / (SIZE - 1), y: y / (SIZE - 1), rgb: [floorShade, floorShade, floorShade], tol: 25 },
  ]);
  return { id, doc, colorSpace: 'linear', expect, about: `${effect.toUpperCase()} preserves an open strand in front of an occluded floor` };
}

// A tree whose foot fades (Tree Ground) is the same fade on the Tree's wind: held still here, it must land as Ground Blend does.
function depthCopyAtFrameEdge(particle, tree = false) {
  const id = particle ? 'oracle-particle-depth-edge' : tree ? 'oracle-tree-ground-depth-edge' : 'oracle-ground-blend-depth-edge';
  const width = 1024;
  const material = `${id}_m0.esmaterial`;
  const color = particle ? [0, 0, 1] : [0, 1, 0];
  const receiver = (name, x, scale) => mesh(name, 'cube', [x, -1, 0], [scale, 0.02, 2], color, { lit: false });
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => [
    camera(),
    receiver('One-pixel receiver', -399.61, 0.0075),
    receiver('Interior receiver', -350, 0.12),
    ...(particle ? [
      volume([fx('pixelate', { u_pixelSize: 1 })]),
      entity('Soft particle', [transform([-375, 4, 0]), { type: 'ParticleEmitter', data: {
        rate: 0, burstCount: 1, burstInterval: 1000, maxParticles: 1, lifetimeMin: 10, lifetimeMax: 10,
        shape: 0, speedMin: 0, speedMax: 0, startSizeMin: 120, startSizeMax: 120, endSizeMin: 120, endSizeMax: 120,
        gravity: { x: 0, y: 0, z: 0 }, damping: 0, simulationSpace: 0, looping: false, playOnStart: true,
        startColor: red, endColor: red, material: `/scenes/${material}`,
      } }]),
    ] : [
      ambient(1),
      mesh('Ground blend', 'cube', [-375, 0.5, 0], [1.2, 0.01, 1.2], [1, 0, 0], { material: `/scenes/${material}` }),
    ]),
  ]);
  const properties = particle ? { u_softness: 8 } : { u_blendDistance: 20, u_blendNoise: 0, ...(tree ? { u_treeHeight: 0 } : {}) };
  return {
    id, doc, width, colorSpace: 'linear', warm: true, ...(particle ? { play: true, steps: 20 } : {}),
    files: { [material]: {
      version: '1.0', type: 'material', shader: particle ? 'builtin:particle' : tree ? 'builtin:tree-ground' : 'builtin:ground-blend',
      blendMode: 0, depthTest: true, depthWrite: !particle, cull: 0, properties,
    } },
    twins: { pairs: [[0, 0.5, 64 / (width - 1), 0.5]], tol: 2 },
    expect: [
      { x: 1 / (width - 1), y: 0.5, rgb: particle ? [255, 0, 0] : [255, 30, 30], tol: 5 },
      { x: 64 / (width - 1), y: 0.5, rgb: particle ? [188, 0, 188] : [20, 254, 0], tol: 5 },
    ],
    about: `The ${particle ? 'soft particle' : tree ? 'tree ground' : 'ground blend'} fades against a receiver at the screen edge as it does in the interior`,
  };
}

function groundBlendWorldProjection(originStep) {
  const id = `oracle-ground-blend-origin-${originStep}`;
  const seamMaterial = `${id}-seam.esmaterial`;
  const tileMaterial = `${id}-tile.esmaterial`;
  const texture = '/scenes/oracle-planet-perspective-layer-distance.png';
  const x = 2 ** 26;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 9, nearPlane: 0.125, farPlane: 64, clearFlags: 3 });
    view.components[0].data.position = { x, y: 16, z: 0 };
    const ramp = mesh('Noise along the seam', 'cube', [x, 0.9, -4], [0.15, 0.0004, 0.06], [0.61, 0.26, 0.12], {
      material: `/scenes/${seamMaterial}`, castShadows: false,
    });
    ramp.components[0].data.rotation = axisAngle([1, 0, 0], 12);
    return [view, ambient(1),
      mesh('Ground', 'cube', [x, -1, 0], [0.18, 0.02, 0.16], [0.16, 0.44, 0.21], { lit: false, castShadows: false }),
      ramp,
      mesh('World-tiled surface layer', 'cube', [x, 0.12, 4], [0.15, 0.0004, 0.05], [1, 1, 1], {
        material: `/scenes/${tileMaterial}`, castShadows: false,
      }),
    ];
  });
  doc.textureImporterSettings = { [texture]: { filterMode: 'linear', wrapMode: 'repeat', mipmaps: false } };
  const material = properties => ({
    version: '1.0', type: 'material', shader: 'builtin:ground-blend', blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties,
  });
  return {
    id, doc, colorSpace: 'linear', originStep, msaa: 1, warm: true,
    expect: [
      [45, 59, [205, 142, 102, 255]], [77, 68, [171, 159, 114, 255]],
      [109, 87, [117, 176, 125, 255]], [172, 87, [160, 163, 117, 255]],
      [43, 170, [58, 109, 173, 255]], [57, 175, [235, 160, 72, 255]],
      [87, 179, [235, 160, 72, 255]], [128, 182, [58, 109, 173, 255]],
    ].map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 5 })),
    files: {
      [seamMaterial]: material({ u_blendDistance: 1.7, u_blendNoise: 0.8, u_blendNoiseScale: 1 }),
      [tileMaterial]: material({ u_blendDistance: 0, u_blendNoise: 0, u_layerReach: 2, u_layer2Tile: 2, u_layer2: texture }),
    },
    about: 'The procedural edge and world-tiled layer of Ground Blend stay fixed as the render origin moves',
  };
}

/**
 * Occlusion darkens the light from everywhere, not the sun's. A low box on a lit floor under a sun 45 degrees up and an ambient light:
 * at the box's foot on the sunlit side the floor keeps its direct light and loses only a share of the ambient, and on the side the box
 * shades, where there is only ambient, it is darkened as before. With a depth prepass the effect is worked out ahead of the scene's
 * colour and read by the lit shaders (RenderFrame's screen layers); multiplying the finished picture took the sun's share too (224
 * where this asks 230, which the ambient term alone cannot reach).
 */
function sunlitFoot(effect) {
  const id = `oracle-${effect}-sunlit-foot`;
  const SUN = 1, AMBIENT = 0.3, BOX_HEIGHT = 9;
  const doc = scene(id, () => [
    camera(),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [FLOOR, FLOOR, FLOOR]),
    mesh('Box', 'cube', [0, 5 + BOX_HEIGHT / 2, 0], [0.4, BOX_HEIGHT / 100, 0.4], [FLOOR, FLOOR, FLOOR]),
    sun(sunAim(45, 0), SUN, [1, 1, 1], { meshShadows: true }),
    ambient(AMBIENT),
    volume([fx(effect, effect === 'ssao' ? { u_radius: 30, u_intensity: 2, u_bias: 0.12, u_power: 1.6 }
      : { u_radius: 30, u_intensity: 2, u_power: 1.4, u_thickness: 0.5 })]),
  ]);
  const at = (x, z) => ({ x: (x + HALF) / (2 * HALF), y: (z + HALF) / (2 * HALF) });
  // The open floor, lit by both; the sunlit foot, which can lose at most the ambient's share; the shaded foot, ambient alone and occluded.
  const open = encodeLinear8([FLOOR * (Math.SQRT1_2 * SUN + AMBIENT)].flatMap((v) => [v, v, v]));
  const sunlit = encodeLinear8([FLOOR * (Math.SQRT1_2 * SUN + AMBIENT * 0.9)].flatMap((v) => [v, v, v]));
  const shaded = encodeLinear8([FLOOR * AMBIENT * 0.92].flatMap((v) => [v, v, v]));
  return {
    id, doc, colorSpace: 'linear',
    quality: { mode: 'high', profiles: { high: { depthPrepass: true } } },
    expect: [
      { ...at(90, 90), rgb: open, tol: 1 },
      { ...at(22, 0), rgb: sunlit, tol: 3 },
      { ...at(0, -22), rgb: shaded, tol: 3 },
    ],
    about: `${effect.toUpperCase()} darkens the ambient light at a box's foot and leaves the sun's`,
  };
}

function materialFragmentDepth() {
  const id = 'oracle-material-fragment-depth';
  const logMaterial = `${id}-log.esmaterial`, forcedMaterial = `${id}-forced.esmaterial`;
  const material = (u_depth) => ({
    version: '1.0', type: 'material', shader: 'fragment-depth.esshader',
    blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_depth },
  });
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 60, nearPlane: 0.01, farPlane: 1e9 }),
    mesh('Distant red surface', 'cube', [0, 0, -1001000], [9000, 5500, 1], [1, 0, 0],
      { lit: false, material: `/scenes/${logMaterial}` }),
    mesh('Nearer green surface', 'cube', [0, 0, -1000000], [3000, 4200, 1], [0, 1, 0],
      { lit: false, material: `/scenes/${logMaterial}` }),
    mesh('Blue surface placed behind magenta by its shader', 'cube', [0.9, -0.85, -2], [0.0022, 0.0022, 0.0001], [0, 0, 1],
      { lit: false, material: `/scenes/${forcedMaterial}` }),
    mesh('Magenta surface behind the blue geometry', 'cube', [1.8, -1.70, -4], [0.0044, 0.0044, 0.0001], [1, 0, 1], { lit: false }),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  return { id, doc, colorSpace: 'linear', prepass: true, warm: true, steps: 8,
    files: { [logMaterial]: material(-1), [forcedMaterial]: material(0.9999) },
    expect: [
      { x: 0.24, y: 0.5, rgb: [255, 0, 0], tol: 2 },
      { x: 0.5, y: 0.5, rgb: [0, 255, 0], tol: 2 },
      { x: 0.89, y: 0.87, rgb: [255, 0, 255], tol: 2 },
    ], about: 'Both backends retain authored fragment depth with the geometry prepass enabled' };
}

function depthEffectFirstMesh() {
  const id = 'oracle-depth-effect-first-mesh';
  const filename = `${id}.esmaterial`;
  const doc = scene(id, () => [
    camera({ orthoSize: 100, farPlane: 2000 }),
    mesh('Initially disabled red slab', 'cube', [0, 0, 0], [1, 0.02, 1], [1, 0, 0],
      { lit: false, enabled: false, material: `/scenes/${filename}` }),
    volume([{ type: 'heightFog', enabled: true,
      uniforms: { u_density: Math.LN2 / 1000, u_heightFalloff: 0, u_skyFog: 0, u_volumetric: 0, u_inscatter: 0 },
      colors: { u_fogColor: { r: 0, g: 0, b: 1, a: 1 } } }]),
  ]);
  // Depth 0.75 is 1000 units behind the camera's plane. Measure the exact
  // frame the mesh appears, after several frames with no geometry at all.
  return { id, doc, colorSpace: 'linear', warm: true, steps: 6, msaa: 1,
    setField: { entity: doc.entities[1].id, component: 'MeshRenderer', key: 'enabled', value: true, steps: 1 },
    files: { [filename]: {
      version: '1.0', type: 'material', shader: 'fragment-depth.esshader',
      blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_depth: 0.75 },
    } },
    expect: [
      { x: 0.5, y: 0.5, rgb: encodeLinear8([0.5, 0, 0.5]), tol: 3 },
      { x: 0.12, y: 0.12, rgb: [0, 0, 0], tol: 2 },
    ], about: 'A depth-reading effect can fog the first mesh on the frame it becomes visible' };
}

function screenColorWithSceneDepth(layered = false) {
  const id = layered ? 'oracle-screen-color-depth-with-glass' : 'oracle-screen-color-depth';
  const material = `${id}.esmaterial`;
  const stone = [0.8, 0.4, 0.1];
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }),
    mesh('Near amber panel', 'cube', [-46, 0, 0], [0.72, 0.02, 0.95], stone, { lit: false }),
    mesh('Distant amber panel', 'cube', [46, -200, 0], [0.72, 0.02, 0.95], stone, { lit: false }),
    mesh('Depth-aware screen-colour filter', 'cube', [0, 45, 0], [1.9, 0.01, 1.3], [1, 1, 1], {
      material: `/scenes/${material}`, lit: false, opaque: false,
    }),
    ...(layered ? [
      mesh('Refraction pane across the top', 'cube', [-42, 60, -70], [0.65, 0.02, 0.26], [1, 1, 1], {
        material: '/scenes/sky-restore-glass_m0.esmaterial', lit: true, opaque: false,
      }),
      mesh('Translucent panel across the top', 'cube', [42, 20, -70], [0.65, 0.02, 0.26], [0, 1, 0], {
        material: '/scenes/refraction-coverage-pane.esmaterial', lit: false, opaque: false,
        color: { r: 0, g: 1, b: 0, a: 0.5 },
      }),
    ] : []),
  ]);
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 8,
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'screen-color-depth-filter.esshader',
      blendMode: 0, depthTest: true, depthWrite: false, cull: 1, properties: {},
    } },
    expect: [
      { x: 0.25, y: 0.5, rgb: encodeLinear8([...stone].reverse()), tol: 3 },
      { x: 0.75, y: 0.5, rgb: encodeLinear8(stone), tol: 3 },
      { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 2 },
    ],
    about: layered ? 'Screen-colour draws can read the opaque depth after a layered refraction pass'
      : 'A screen-colour draw applies its tint only to the near opaque receiver',
  };
}

function screenAndRefractionColor(layered = false) {
  const id = layered ? 'oracle-screen-refraction-colors-layered' : 'oracle-screen-refraction-colors';
  const amber = [0.8, 0.4, 0.1];
  const filter = `${id}.esmaterial`;
  const lens = `${id}-lens.esmaterial`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }),
    mesh('Amber panel under lens', 'cube', [-46, 0, 0], [0.72, 0.02, 0.95], amber, { lit: false }),
    mesh('Uncovered amber panel', 'cube', [46, 0, 0], [0.72, 0.02, 0.95], amber, { lit: false }),
    mesh('Lens swaps red and blue', 'cube', [-46, 10, 0], [0.72, 0.02, 0.95], [1, 1, 1], {
      material: `/scenes/${lens}`, lit: false, opaque: false,
    }),
    mesh('Mix red before the lens with green and blue after it', 'cube', [0, 45, 0], [1.9, 0.01, 1.3], [1, 1, 1], {
      material: `/scenes/${filter}`, lit: false, opaque: false,
    }),
    ...(layered ? [mesh('Separate translucent pane', 'cube', [42, 20, -70], [0.65, 0.02, 0.26], [0, 1, 0], {
      material: '/scenes/refraction-coverage-pane.esmaterial', lit: false, opaque: false,
      color: { r: 0, g: 1, b: 0, a: 0.5 },
    })] : []),
  ]);
  const material = shader => ({
    version: '1.0', type: 'material', shader, blendMode: 0, depthTest: true, depthWrite: false, cull: 1, properties: {},
  });
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 8,
    files: { [filter]: material('screen-refraction-color-filter.esshader'), [lens]: material('screen-refraction-color-lens.esshader') },
    expect: [
      { x: 0.25, y: 0.5, rgb: encodeLinear8([amber[0], amber[1], amber[0]]), tol: 3 },
      { x: 0.75, y: 0.5, rgb: encodeLinear8(amber), tol: 3 },
      { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 2 },
    ], about: 'A screen-colour material gets the distinct images from before and after refraction' };
}

function guardedFragmentDepth() {
  const id = 'oracle-guarded-fragment-depth';
  const filename = `${id}.esmaterial`;
  const doc = scene(id, () => [
    camera({ orthoSize: 100, farPlane: 2000 }),
    mesh('Initially disabled red slab', 'cube', [0, 0, 0], [1, 0.02, 1], [1, 0, 0],
      { lit: false, enabled: false, material: `/scenes/${filename}` }),
  ]);
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 8,
    setField: { entity: doc.entities[1].id, component: 'MeshRenderer', key: 'enabled', value: true, steps: 1 },
    files: { [filename]: {
      version: '1.0', type: 'material', shader: 'guarded-fragment-depth.esshader',
      blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: {},
    } },
    expect: [{ x: 0.5, y: 0.5, rgb: [255, 0, 0], tol: 2 }, { x: 0.12, y: 0.12, rgb: [0, 0, 0], tol: 2 }],
    about: 'A shader variant without fragment depth draws on the first frame into a colour-only scene target' };
}

function distantFarPlaneCull() {
  const id = 'oracle-perspective-far-plane-cull';
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 60, nearPlane: 0.1, farPlane: 1e9 }),
    mesh('Visible cube', 'cube', [0, 100, 0], [0.8, 0.8, 0.8], [1, 0, 0], { lit: false }),
    mesh('Cube past the far plane', 'cube', [4e8, -1.25e9, 0], [500000, 500000, 500000], [0, 1, 0], { lit: false }),
  ]);
  // The visible cube supplies a pixel reference. A rounded far plane can send
  // the distant cube to rasterization even when its fragments fail the depth test.
  return { id, doc, colorSpace: 'linear', warm: true,
    expect: [{ x: 0.5, y: 0.5, rgb: [255, 0, 0], tol: 2 }],
    counters: { 'render.meshes': 1 },
    about: 'Perspective mesh collection culls against the authored far plane' };
}

// At this altitude the tilted camera's depth translation is over 40 million.
// Baking the near-plane offset into that translation can put both faces beyond the far plane.
function tiltedDistantEye() {
  const id = 'oracle-perspective-tilted-distant-eye';
  const y = 2 ** 29;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 38, nearPlane: 1, farPlane: 1600, clearFlags: 3 });
    view.components[0] = transform([0, y, 0], { x: Math.sin(0.039), y: 0, z: 0, w: Math.cos(0.039) });
    return [
      view,
      // The near face is thinner than one float step in Y. Project its local
      // extent before the instance translation can round it to zero.
      mesh('Near', 'cube', [0, y, -150], [0.32, 0.16, 0.02], [1, 0, 0], { lit: false }),
      mesh('Behind', 'cube', [0, y, -350], [1.8, 2.56, 0.02], [0, 0, 1], { lit: false }),
    ];
  });
  return { id, doc, colorSpace: 'linear', warm: true, counters: { 'render.meshes': 2 },
    expect: [
      { x: 0.04, y: 0.5, rgb: [0, 0, 0], tol: 2 },
      { x: 0.25, y: 0.5, rgb: [0, 0, 255], tol: 2 },
      { x: 0.5, y: 0.45, rgb: [0, 0, 255], tol: 2 },
      { x: 0.5, y: 0.61, rgb: [255, 0, 0], tol: 2 },
      { x: 0.5, y: 0.76, rgb: [0, 0, 255], tol: 2 },
      { x: 0.75, y: 0.5, rgb: [0, 0, 255], tol: 2 },
    ],
    about: 'A tilted perspective camera far from zero retains the near face and the visible parts of the surface behind it' };
}

export const OCCLUSION_SCENES = [
  distantFarPlaneCull(),
  tiltedDistantEye(),
  depthOcclusionSlit(),
  sunlitFoot('gtao'),
  flatFloor({ id: 'oracle-ssao-flat', effect: 'ssao' }),
  grazingFloor('oracle-gtao-grazing-ortho', false),
  grazingFloor('oracle-gtao-grazing-perspective', true),
  flatFloor({ id: 'oracle-gtao-flat', effect: 'gtao' }),
  flatFloor({ id: 'oracle-gtao-flat-wide-depth-range', effect: 'gtao', nearPlane: 0.00001 }),
  radiusTest({ id: 'oracle-ssao-radius', effect: 'ssao', radius: 30 }),
  radiusTest({ id: 'oracle-ssao-radius-small', effect: 'ssao', radius: 12 }),
  radiusTest({ id: 'oracle-gtao-radius', effect: 'gtao', radius: 30 }),
  radiusTest({ id: 'oracle-gtao-radius-small', effect: 'gtao', radius: 12 }),
  thinForeground('ssao', 130),
  thinForeground('gtao', 73),
  depthCopyAtFrameEdge(false),
  depthCopyAtFrameEdge(false, true),
  groundBlendWorldProjection(37),
  groundBlendWorldProjection(251),
  depthCopyAtFrameEdge(true),
  materialFragmentDepth(),
  depthEffectFirstMesh(),
  screenColorWithSceneDepth(),
  screenColorWithSceneDepth(true),
  screenAndRefractionColor(),
  screenAndRefractionColor(true),
  guardedFragmentDepth(),
  ssgiWallBounce(false),
  ssgiWallBounce(true),
  voxelGiWideDepthRange(),
  dynamicGiWideDepthRange(),
  giAfterUpscaling({ id: 'oracle-voxel-gi-after-upscaling', effect: 'voxelGI',
    uniforms: { u_intensity: 1, u_rays: 1, u_sunAlbedo: 0, u_bounceFeedback: 0 } }),
  giAfterUpscaling({ id: 'oracle-dynamic-gi-after-upscaling', effect: 'dynamicGI',
    uniforms: { u_halfRes: 0, u_probeSpacing: 32, u_probeStride: 8 } }),
  giAfterUpscaling({ id: 'oracle-dynamic-gi-half-after-upscaling', effect: 'dynamicGI',
    uniforms: { u_halfRes: 1, u_probeSpacing: 32, u_probeStride: 8 } }),
];

function depthOcclusionSlit() {
  const id = 'oracle-depth-occlusion-slit';
  const width = 257, height = 256, column = 196;
  const worldX = (x, distance) => (x - width / 2) * 2 * distance * Math.tan(Math.PI / 6) / height;
  const slab = (name, left, right, distance, halfHeight, color) => {
    const x0 = worldX(left, distance), x1 = worldX(right, distance);
    return mesh(name, 'cube', [(x0 + x1) * 0.5, 0, -distance - 0.0005],
      [(x1 - x0) / 100, halfHeight / 50, 0.00001], color, { lit: false });
  };
  const wall = [0.12, 0.25, 0.3];
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 60, nearPlane: 1, farPlane: 1000 }),
    slab('Wall left of slit', -20, column + 0.10, 20, 20, wall),
    slab('Wall right of slit', column + 0.85, width + 20, 20, 20, wall),
    // The right edge of cell 48 is at x=196.765625. It contains the red marker
    // and the centre of pixel 196, but floor(196.765625) excludes that pixel.
    slab('Visible through slit', column + 0.29, column + 0.68, 50, 0.6, [1, 0, 0]),
    slab('Fully hidden behind wall', 80, 110, 60, 8, [1, 1, 0]),
    volume([fx('depthOfField', { u_focusDistance: 35, u_focusRange: 50, u_aperture: 16 })]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  return { id, doc, width, height, msaa: 1, colorSpace: 'linear', steps: 48, stepWaitMs: 30,
    quality: { mode: 'off', asyncShaderCompile: false },
    webgpuCounters: { 'render.meshes': 3, 'render.cull.occluded': 1 },
    expect: [
      { x: column / (width - 1), y: 0.5, rgb: [255, 0, 0], tol: 3 },
      { x: (column - 1) / (width - 1), y: 0.5, rgb: encodeLinear8(wall), tol: 3 },
      { x: 95 / (width - 1), y: 0.5, rgb: encodeLinear8(wall), tol: 3 },
    ], about: 'A marker visible through a slit stays drawn when a depth grid cell ends inside its pixel' };
}

function ssgiWallBounce(orthographic) {
  const id = orthographic ? 'oracle-ssgi-orthographic' : 'oracle-ssgi-wide-depth-range';
  const doc = scene(id, () => {
    const eye = camera({ projectionType: orthographic ? 1 : 0, orthoSize: 110,
      nearPlane: orthographic ? 1 : 0.00001, farPlane: 5000, fov: 50, clearFlags: 3 });
    Object.assign(eye.components[0].data, { position: { x: 0, y: 200, z: 260 }, rotation: axisAngle([1, 0, 0], -38) });
    return [
      eye, ambient(0.15),
      mesh('Floor', 'cube', [0, -5, 0], [4, 0.1, 4], [0.7, 0.7, 0.7], { castShadows: false }),
      mesh('Red wall', 'cube', [-50, 42, 0], [0.08, 0.84, 2.4], [0.92, 0.045, 0.025], { lit: false, castShadows: false }),
      volume([fx('ssgi', { u_intensity: 1.2, u_radius: 110, u_thickness: 55, u_maxBounce: 2 })]),
    ];
  });
  const [x, y, rgb] = orthographic ? [90, 183, [119, 93, 93]] : [100, 98, [150, 95, 94]];
  // The floor beside the wall picks up red. The floor outside the bounce
  // radius stays the grey given by ambient light alone.
  return {
    id, doc, colorSpace: 'linear', steps: 16, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false },
    ...(orthographic ? {} : { counters: { 'render.depth.logarithmic': 1 } }),
    expect: [
      { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 13 },
      { x: 200 / (SIZE - 1), y: 170 / (SIZE - 1), rgb: [91, 91, 91], tol: 4 },
    ],
    about: 'A red wall lights the nearby floor in screen-space GI while the floor outside its reach stays neutral',
  };
}

function voxelGiWideDepthRange() {
  const id = 'oracle-voxel-gi-wide-depth-range';
  const doc = scene(id, () => {
    const eye = camera({ projectionType: 0, nearPlane: 0.00001, farPlane: 5000, fov: 50, clearFlags: 3 });
    Object.assign(eye.components[0].data, { position: { x: 0, y: 120, z: 160 }, rotation: axisAngle([1, 0, 0], -37) });
    return [
      eye, ambient(0.32),
      mesh('Floor', 'cube', [0, -5, 0], [3, 0.1, 3], [0.7, 0.7, 0.7], { castShadows: false }),
      mesh('Red wall', 'cube', [-34, 25, 0], [0.12, 0.5, 1.3], [1, 0.025, 0.025], { castShadows: false }),
      volume([fx('voxelGI', { u_intensity: 4, u_voxelSize: 8, u_range: 16, u_rays: 24, u_bias: 0.8,
        u_sunAlbedo: 0, u_bounceFeedback: 0, u_blend: 0.14 })]),
    ];
  });
  return {
    id, doc, colorSpace: 'linear', size: 160, steps: 32, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, counters: { 'render.depth.logarithmic': 1 },
    expect: [
      { x: 39 / 159, y: 90 / 159, rgb: [173, 33, 33], tol: 12 },
      { x: 60 / 159, y: 90 / 159, rgb: [182, 137, 137], tol: 23 },
      { x: 148 / 159, y: 47 / 159, rgb: [131, 131, 131], tol: 4 },
    ],
    about: 'Voxel GI keeps distant geometry and red bounce light visible throughout a wide camera depth range',
  };
}

function dynamicGiWideDepthRange() {
  const id = 'oracle-dynamic-gi-wide-depth-range';
  const material = `${id}.esmaterial`;
  const scale = 460;
  const doc = scene(id, () => {
    const eye = camera({ projectionType: 0, nearPlane: 0.001, farPlane: 1e8, fov: 50, clearFlags: 3 });
    Object.assign(eye.components[0].data, { position: { x: 0, y: 120 * scale, z: 160 * scale }, rotation: axisAngle([1, 0, 0], -37) });
    return [
      eye, ambient(0.32),
      mesh('Receiver floor', 'cube', [0, -5 * scale, 0], [3 * scale, 0.1 * scale, 3 * scale], [0.7, 0.7, 0.7], { castShadows: false }),
      mesh('Emissive red wall', 'cube', [-34 * scale, 25 * scale, 0], [0.12 * scale, 0.5 * scale, 1.3 * scale], [0.7, 0.02, 0.02],
        { castShadows: false, material: `/scenes/${material}` }),
      volume([fx('dynamicGI', { u_intensity: 2, u_cellSize: 700, u_halfRes: 1, u_probeSpacing: 12, u_probeStride: 2, u_cardSlices: 1 })]),
    ];
  });
  return {
    id, doc, colorSpace: 'linear', size: 161, play: true, steps: 90, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, counters: { 'render.depth.logarithmic': 1 },
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: { u_roughness: 1, u_emissive: { r: 0.8, g: 0, b: 0, a: 1 } } } },
    // Dynamic GI is computed in compute passes, which WebGL2 does not have: there the effect draws nothing, and what the scene
    // still proves is that the distant wall and floor are drawn at all.
    webglExpect: [
      { x: 40 / 160, y: 90 / 160, rgb: [255, 28, 28], tol: 10 },
      { x: 148 / 160, y: 47 / 160, rgb: [131, 131, 131], tol: 4 },
    ],
    webgpuExpect: [
      { x: 60 / 160, y: 90 / 160, rgb: [194, 131, 131], tol: 14 },
      // Full-resolution references on either side of the wall's depth boundary.
      { x: 33 / 160, y: 124 / 160, rgb: [143, 131, 131], tol: 7 },
      { x: 55 / 160, y: 88 / 160, rgb: [197, 131, 131], tol: 7 },
      { x: 148 / 160, y: 47 / 160, rgb: [137, 131, 131], tol: 8 },
      { x: 1, y: 125 / 160, rgb: [143, 131, 131], tol: 10 },
    ],
    about: 'Half-resolution Dynamic GI keeps the distant wall and floor visible without overflowing probe depths',
  };
}

function giAfterUpscaling({ id, effect, uniforms }) {
  const near = [0.65, 0.25, 0], far = [0, 0.75, 0.25];
  const doc = scene(id, () => [
    camera({ orthoSize: 64 }),
    mesh('Near face', 'cube', [-32, 0, -101], [0.64, 1, 0.02], near, { lit: false, castShadows: false }),
    mesh('Distant face', 'cube', [32, 0, -201], [0.64, 1, 0.02], far, { lit: false, castShadows: false }),
    volume([
      fx('tsr', { u_blend: 1, u_objectMotion: 0 }),
      fx(effect, uniforms),
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  // The two visible faces point in the same direction, so neither reflects light onto the other.
  const expect = [0.35, 0.65].flatMap(y => [
    { x: 0.25, y, rgb: encodeLinear8(near), tol: 4 },
    { x: 0.75, y, rgb: encodeLinear8(far), tol: 4 },
  ]);
  expect.push({ x: 0.75, y: 0.05, rgb: [0, 0, 0], tol: 2 });
  // Dynamic GI composes and submits the scene's distance field over several play frames.
  const warmup = effect === 'dynamicGI' ? { play: true, steps: 60 } : {};
  return { id, doc, colorSpace: 'linear', renderResolution: 1, expect, ...warmup,
    about: `${effect} keeps the entire colour input after temporal upscaling while using lower-resolution depth` };
}
