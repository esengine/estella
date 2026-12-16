// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  lens.mjs — oracle scenes for rain, depth of field, light shafts and lens flare.
 * Depth-dependent effects cover orthographic and perspective views. The flare probes cover the screen edges and aspect ratio.
 */
import { scene, camera, mesh, ambient, sun, entity, transform, volume, probe, probeFrom, turnPlanetScene, SIZE } from './scene.mjs';
import { axisAngle, mulQ, encodeLinear8, pbrNeutral, clamp01, srgbDecode, sunAim, dot, norm, smoothstep, highlightCompression } from './formulas.mjs';

const FLOOR_TOP = 5;
const FLOOR = 0.8;
const fx = (type, uniforms, colors) => ({ type, enabled: true, uniforms, ...(colors ? { colors } : {}) });
const eye = (ortho, drop, extra = {}) => camera({ ...(ortho ? {} : { projectionType: 0, fov: 40, nearPlane: 1 }), farPlane: 8000, ...extra });

function motionBlurOcclusion() {
  const id = 'oracle-motion-blur-occlusion';
  const doc = scene(id, () => [
    eye(false, 400, { nearPlane: 0.01, farPlane: 1e6 }),
    mesh('Moving panel', 'cube', [-10, 0, 0], [0.8, 0.01, 1], [1, 1, 1], { lit: false }),
    mesh('Occluder', 'cube', [-100, 100, 0], [2, 0.01, 2], [0, 0, 0], { lit: false }),
    mesh('Background', 'cube', [0, -100, 0], [10, 0.01, 10], [0, 0, 0], { lit: false }),
    volume([fx('motionBlur', { u_intensity: 2, u_maxBlur: 0.25 })]),
  ]);
  return { id, doc, colorSpace: 'linear', play: true, steps: 3,
    counters: { 'render.depth.logarithmic': 1 },
    quality: { mode: 'off', asyncShaderCompile: false },
    setField: [{ entity: 1, component: 'Transform', key: 'position.x', value: 30, steps: 1 }],
    expect: [
      { x: 125 / 255, y: 128 / 255, rgb: [0, 0, 0], tol: 2 },
      { x: 185 / 255, y: 128 / 255, rgb: [201, 201, 201], tol: 10 },
    ],
    about: 'A foreground edge stays sharp over a moving panel while the exposed edge of that panel still blurs' };
}
/** The camera that stands `drop` units over the floor top. */
function placeCamera(doc, drop) {
  const cam = doc.entities.find((e) => e.name === 'Camera');
  cam.components[0].data.position = { x: 0, y: FLOOR_TOP + drop, z: 0 };
}

function subsurfaceDepthBoundary() {
  const id = 'oracle-subsurface-boundary-wide-depth-range';
  const material = `${id}.esmaterial`;
  const red = [1, 0, 0], blue = [0, 0, 1];
  const panel = (name, depth, side, row, color) => {
    const span = depth * Math.tan(25 * Math.PI / 180);
    return mesh(name, 'cube', [side * span / 2, row * span / 2, -depth - 0.5],
      [span / 100, span / 100, 0.01], color, { material: `/scenes/${material}`, castShadows: false });
  };
  const doc = scene(id, () => [
    eye(false, 400, { fov: 50, nearPlane: 0.0002, farPlane: 5000, clearFlags: 3 }),
    ambient(1),
    panel('Flush red', 100, -1, 1, red), panel('Flush blue', 100, 1, 1, blue),
    panel('Near red', 100, -1, -1, red), panel('Far blue', 150, 1, -1, blue),
    volume([fx('subsurface', { u_width: 0.9 }, { u_color: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const at = (x, y, rgb, tol = 5) => ({ x: x / 255, y: y / 255, rgb, tol });
  return {
    id, doc, colorSpace: 'linear', counters: { 'render.depth.logarithmic': 1 },
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_subsurface: 1, u_roughness: 1, u_metallic: 0, u_specular: 0 },
    } },
    expect: [
      at(124, 64, [255, 0, 0]), at(127, 64, [215, 0, 149], 13), at(128, 64, [149, 0, 215], 13),
      at(127, 192, [255, 0, 0]), at(128, 192, [0, 0, 255]),
    ],
    about: 'Scattering softens a same-depth colour transition without carrying colour across a depth step',
  };
}

function outlineDepthStep(effect) {
  const id = effect === 'depthOutline' ? 'oracle-depth-outline-wide-depth-range' : 'oracle-edge-outline-wide-depth-range';
  const tone = [0.7, 0.58, 0.35];
  // The panel fills the middle half of the image at 300 units. Its left edge
  // overlaps a same-colour floor at 400 units and its right edge borders sky.
  const panelWidth = 300 * Math.tan(25 * Math.PI / 180);
  const doc = scene(id, () => [
    eye(false, 400, { fov: 50, nearPlane: 0.001, farPlane: 15000, clearFlags: 3 }),
    mesh('Far floor', 'cube', [-125, -0.5, 0], [2.5, 0.01, 2], tone, { lit: false }),
    mesh('Near panel', 'cube', [0, 99.5, 0], [panelWidth / 100, 0.01, 1], tone, { lit: false }),
    volume([fx(effect, { u_thickness: 2 })]),
  ]);
  const base = encodeLinear8(tone);
  return {
    id, doc, colorSpace: 'linear', counters: { 'render.depth.logarithmic': 1 },
    expect: [
      { x: 62 / 255, y: 128 / 255, rgb: base, tol: 5 },
      { x: 64 / 255, y: 128 / 255, rgb: [0, 0, 0], tol: 3 },
      { x: 68 / 255, y: 128 / 255, rgb: base, tol: 5 },
      { x: 190 / 255, y: 128 / 255, rgb: [0, 0, 0], tol: 3 },
    ],
    about: 'A same-colour depth step and the sky border both draw on the near panel without a line on the far floor',
  };
}

function snowCoverWideDepthRange() {
  const id = 'oracle-snow-cover-wide-depth-range';
  const doc = scene(id, () => [
    eye(false, 400, { nearPlane: 0.0003, farPlane: 9000, fov: 50 }),
    mesh('Above the snow line', 'cube', [-110, 25, 0], [2, 0.05, 2], [0, 0, 0], { lit: false }),
    mesh('Below the snow line', 'cube', [110, -25, 0], [2, 0.05, 2], [0, 0, 0], { lit: false }),
    volume([fx('snowCover', { u_amount: 1, u_slopeLimit: 0.3, u_snowLine: 0, u_snowLineBand: 0 },
      { u_snowColor: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  placeCamera(doc, 400);
  return {
    id, doc, colorSpace: 'linear', counters: { 'render.depth.logarithmic': 1 },
    expect: [
      { x: 0.25, y: 0.5, rgb: encodeLinear8([0.32, 0.32, 0.32]), tol: 5 },
      { x: 0.75, y: 0.5, rgb: [0, 0, 0], tol: 3 },
    ],
    about: 'At wide clip ranges, snow covers the level slab above the snow line and leaves the lower one bare',
  };
}

function snowCoverWorldAltitude(rebased) {
  const id = `oracle-snow-cover-world-altitude-${rebased ? 'rebased' : 'near'}`;
  const base = rebased ? 2 ** 26 : 0;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 9, nearPlane: 0.1, farPlane: 64, clearFlags: 3 });
    view.components[0].data.position = { x: 0, y: base + 16, z: 0 };
    const color = [0.12, 0.32, 0.20];
    return [view,
      mesh('Below the snow line', 'cube', [-4.2, base, 0], [0.067, 0.0024, 0.12], color, { lit: false, castShadows: false }),
      mesh('Above the snow line', 'cube', [4.2, base, 0], [0.067, 0.016, 0.12], color, { lit: false, castShadows: false }),
      volume([fx('snowCover', { u_amount: 1, u_slopeLimit: 0.3, u_snowLine: base + 0.35, u_snowLineBand: 0 },
        { u_snowColor: { r: 1, g: 1, b: 1, a: 1 } })]),
    ];
  });
  return { id, doc, colorSpace: 'linear', originStep: 37, msaa: 1, warm: true,
    expect: [96, 128, 160].flatMap(y => [
      [60, [97, 153, 124, 255]], [195, [226, 226, 226, 255]],
    ].map(([x, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 4 }))),
    about: 'The authored world snow line separates two nearby heights after vertical rebasing' };
}

function snowCoverGrainOrigin(originStep) {
  const id = `oracle-snow-cover-grain-origin-${originStep}`;
  const x = 2 ** 26;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 6, nearPlane: 0.1, farPlane: 48, clearFlags: 3 });
    view.components[0].data.position = { x, y: 12, z: 0 };
    return [view,
      mesh('Partly snow-covered ground', 'cube', [x, 0, 0], [0.1, 0.005, 0.08],
        [0.20, 0.34, 0.22], { lit: false, castShadows: false }),
      volume([fx('snowCover', { u_amount: 0.52, u_slopeLimit: 0.3, u_snowLine: -4, u_snowLineBand: 0, u_grainScale: 1.25 },
        { u_snowColor: { r: 0.95, g: 0.98, b: 1, a: 1 } })]),
    ];
  });
  return { id, doc, colorSpace: 'linear', originStep, msaa: 1, warm: true,
    expect: [
      [57, 84, [214, 222, 225, 255]], [106, 95, [217, 225, 228, 255]],
      [136, 154, [132, 163, 139, 255]], [175, 92, [218, 226, 229, 255]],
      [207, 145, [213, 222, 224, 255]], [218, 180, [210, 219, 221, 255]],
    ].map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 5 })),
    about: 'Partly covered ground retains the same snow drifts across different render origins' };
}

const weatherCards = [[48, 1], [128, 0.5], [208, 0.25]];
const weatherProbes = [...weatherCards, [8, 0], [89, 0], [244, 0]];

function spriteWeatherScene(id, weather, afterSky) {
  return scene(id, () => {
    const view = camera({ orthoSize: 128, clearFlags: 3, farPlane: 512 });
    view.components[0] = transform([0, 0, 100]);
    const sprites = weatherCards.map(([x, a]) => entity('Red sprite ' + a, [transform([x - 128, 0, 0]), { type: 'Sprite', data: {
      size: { x: 56, y: 160 }, pivot: { x: 0.5, y: 0.5 }, color: { r: 1, g: 0, b: 0, a },
    } }]));
    const sky = fx('skyAtmosphere', { u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_stars: 0, u_sunElevation: 60, u_followSun: 0 });
    return [view, ...sprites, volume(afterSky ? [sky, weather] : [weather, sky])];
  });
}

function depthlessSpriteFog(effect) {
  const id = 'oracle-sprite-sky-' + effect;
  const cards = [0.25, 0.5, 0.9, 0.98, 0.99, 0.994, 0.996, 1];
  const blue = effect === 'height';
  const shade = blue ? fx('heightFog', {
    u_density: 0.02, u_heightFalloff: 0, u_skyFog: 1, u_skyFogDistance: 400, u_inscatter: 0,
  }, { u_fogColor: { r: 0, g: 0, b: 1, a: 1 } }) : effect === 'water'
    ? fx('underwater', { u_density: 0.02, u_range: 400, u_shaftStrength: 0, u_causticStrength: 0 }, {
      u_absorption: { r: 0.6, g: 0.4, b: 0.3, a: 1 }, u_scatterColor: { r: 0, g: 0, b: 0, a: 1 },
    })
    : fx('froxelFog', { u_density: 0.02, u_far: 400, u_blend: 1 });
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 128, clearFlags: 3, farPlane: 1000 });
    view.components[0] = transform([0, -300, 0]);
    const sprites = cards.map((a, i) => entity('Red sprite ' + a, [transform([i * 32 - 112, -300, -100]), {
      type: 'Sprite', data: { size: { x: 26, y: 120 }, pivot: { x: 0.5, y: 0.5 }, color: { r: 1, g: 0, b: 0, a } },
    }]));
    return [view, ...sprites, volume([fx('skyAtmosphere', {
      u_sunBrightness: 0, u_intensity: 0, u_clouds: 0, u_stars: 0, u_moon: 0,
    }), shade])];
  });
  // A sprite leaves depth clear even at full coverage. Only the uncovered sky travels the full fog range.
  // Sprite colours reach the GPU as 8-bit vertex colours; near full coverage 1/255 of alpha is several sRGB steps of fog.
  const expect = cards.map((a, i) => ({ x: (16 + 32 * i) / 255, y: 0.5, rgb: (q => encodeLinear8([q, 0, blue ? (1 - q) * (1 - Math.exp(-8)) : 0]))(Math.round(a * 255) / 255), tol: 4 }));
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 12, expect,
    about: 'Depthless sprite coverage stays continuous up to fully opaque against a fogged sky' };
}

function spriteBesideFoggedWall(textured = false) {
  const id = 'oracle-sprite-fog-msaa-wall' + (textured ? '-texture' : '');
  const texture = '/scenes/oracle-toon-ramp.png';
  // Resolve the two halves of the ramp into adjacent red and green pixels.
  const width = textured ? 2 : 96;
  const wallColour = textured ? [0, 1, 0] : [1, 0, 0];
  const cards = [0.25, 0.5, 0.75, 0.9];
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 128, clearFlags: 3, farPlane: 1000 });
    view.components[0] = transform([0, 0, 0]);
    const wall = mesh('Wall', 'cube', [64, 0, -401], [1.28, 2, 0.02], wallColour, { lit: false });
    const sprites = cards.map((a, i) => entity('Sprite ' + a, [transform([-width / 2, 72 - i * 48, -100]), {
      type: 'Sprite', data: { ...(textured ? { texture } : {}), size: { x: width, y: 40 }, pivot: { x: 0.5, y: 0.5 },
        color: { r: 1, g: textured ? 1 : 0, b: 0, a } },
    }]));
    // A real half-covered wall edge at the same column as the blended sprites.
    const lip = mesh('Wall lip', 'cube', [31.5, 112, -401], [0.64, 0.16, 0.02], wallColour, { lit: false });
    return [view, wall, lip, ...sprites, volume([
      fx('skyAtmosphere', { u_sunBrightness: 0, u_intensity: 0, u_clouds: 0, u_stars: 0, u_moon: 0 }),
      fx('heightFog', { u_density: 0.02, u_heightFalloff: 0, u_skyFog: 1, u_skyFogDistance: 400, u_inscatter: 0 },
        { u_fogColor: { r: 0, g: 0, b: 1, a: 1 } }),
    ])];
  });
  if (textured) doc.textureImporterSettings = { [texture]: { filterMode: 'nearest', wrapMode: 'clamp', sRGB: true, mipmaps: false } };
  // Only the wall writes depth, even where its colour matches the last sprite texel.
  const fog = 1 - Math.exp(-8);
  const wallPixel = coverage => encodeLinear8([wallColour[0] * coverage * (1 - fog), wallColour[1] * coverage * (1 - fog), fog]);
  const expect = cards.flatMap((a, i) => {
    const blue = (1 - a) * fog;
    const red = encodeLinear8([a, 0, blue]);
    const edge = textured ? encodeLinear8([0, a, blue]) : red;
    return [red, edge, wallPixel(1), wallPixel(1)].map((rgb, j) => ({
      x: (126 + j) / 255, y: (56 + i * 48) / 255, rgb, tol: 4,
    }));
  });
  expect.push({ x: 127 / 255, y: 16 / 255, rgb: wallPixel(0.5), tol: 4 });
  return { id, doc, colorSpace: 'linear', runtimeTextures: textured, msaa: 4, warm: true, steps: 12, expect,
    about: 'A translucent sprite does not borrow depth from an adjacent wall of the same colour' };
}

function rain2dCoverage() {
  const id = 'oracle-rain-2d-puddle-coverage';
  // Stop falling rain to isolate standing water on the sprites from airborne streaks.
  const rain = fx('rain2d', { u_intensity: 0, u_wetness: 1, u_puddles: 1, u_puddleScale: 220 },
    { u_streakColor: { r: 0, g: 1, b: 1, a: 1 } });
  const doc = spriteWeatherScene(id, rain, false);
  const expect = weatherProbes.map(([x, alpha]) => ({
    x: x / 255, y: 96 / 255,
    // Full puddles darken the red ground twice. The cyan reflection adds 4% on covered samples.
    rgb: encodeLinear8([0.7 * 0.7 * alpha, 0.04 * alpha, 0.04 * alpha]), tol: 3,
  }));
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, expect,
    about: 'Puddle reflections follow the coverage of the ground, leaving gaps open to the sky' };
}

function fogOfWarCoverage(afterSky) {
  const id = 'oracle-fog-of-war-' + (afterSky ? 'after-sky' : 'before-sky');
  const fog = fx('fog2d', {}, { u_unexploredColor: { r: 0, g: 1, b: 1, a: 1 } });
  const doc = spriteWeatherScene(id, fog, afterSky);
  doc.entities.push(entity('Fog map', [transform([0, 0, 0]), { type: 'FogOfWar', data: {
    width: 256, height: 256, texels: 128, viewRadius: 22, rays: 64, enabled: true,
  } }]));
  doc.entities.push(entity('Viewer', [transform([0, 0, 0]), { type: 'SightViewer', data: { radius: 22, enabled: true } }]));
  const expect = weatherProbes.map(([x, alpha]) => {
    const coverage = afterSky ? 1 : alpha;
    return { x: x / 255, y: 80 / 255, rgb: encodeLinear8([0, coverage, coverage]), tol: 3 };
  });
  // The centre of the half-transparent sprite is in sight and retains its original colour.
  expect.push({ x: 0.5, y: 0.5, rgb: encodeLinear8([0.5, 0, 0]), tol: 3 });
  return { id, doc, colorSpace: 'linear', msaa: 1, play: true, warm: true, steps: 8, expect,
    about: 'Unexplored colour follows sprite coverage before the sky and fills the composed frame after it' };
}

function mist2dCoverage(afterSky) {
  const id = 'oracle-mist-2d-' + (afterSky ? 'after-sky' : 'before-sky');
  const density = 0.6;
  const mist = fx('mist2d', { u_scale: 120, u_speed: 0, u_coverage: 1, u_density: density, u_glow: 0 },
    { u_fogColor: { r: 0, g: 1, b: 1, a: 1 } });
  const doc = spriteWeatherScene(id, mist, afterSky);
  // All probes lie inside the bank's constant-density region. Red isolates the original sprite,
  // cyan isolates the added mist. Only the latter depends on whether the sky has filled the gaps.
  const expect = weatherProbes.map(([x, alpha]) => {
    const fog = density * (afterSky ? 1 : alpha);
    return { x: x / 255, y: 96 / 255, rgb: encodeLinear8([alpha * (1 - density), fog, fog]), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, expect,
    about: 'Mist before the sky respects sprite coverage while mist after the sky covers the whole image' };
}

function mist2dOrigin(originStep) {
  const id = `oracle-mist-2d-origin-${originStep}`;
  const x = 2 ** 34, y = -(2 ** 34);
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 192, farPlane: 512, clearFlags: 3 });
    view.components[0] = transform([x, y, 10], { x: 0, y: 0, z: 0, w: 1 });
    const anchor = entity('World anchor', [transform([x, y, 0])]);
    const backdrop = (name, dx, dy, z, width, height, color) => {
      const piece = mesh(name, 'cube', [dx, dy, z], [width / 100, height / 100, 0.01], color, { lit: false });
      piece.parent = anchor.id;
      anchor.children.push(piece.id);
      return piece;
    };
    return [view, anchor,
      backdrop('Sky', 0, 0, 0, 400, 400, [0.035, 0.075, 0.12]),
      backdrop('River bank', 0, -140, 1, 400, 100, [0.018, 0.05, 0.044]),
      backdrop('Dock', -60, -115, 2, 104, 16, [0.13, 0.075, 0.045]),
      backdrop('Pier', -86, -150, 2, 12, 64, [0.13, 0.075, 0.045]),
      backdrop('Pier', -34, -150, 2, 12, 64, [0.13, 0.075, 0.045]),
      volume([fx('mist2d', { u_scale: 56, u_speed: 0, u_density: 0.8, u_coverage: 0.88, u_glow: 0 })]),
    ];
  });
  return { id, doc, originStep, colorSpace: 'linear', msaa: 1, warm: true,
    expect: [
      [54, 38, [144, 169, 180]], [56, 119, [130, 153, 165]], [100, 161, [53, 78, 98]],
      [169, 176, [136, 160, 171]], [73, 204, [148, 168, 176]], [154, 216, [137, 160, 169]],
    ].map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 4 })),
    about: '2D mist keeps its visible banks far from the world origin as the render origin changes' };
}

// ---- rain ------------------------------------------------------------------------------------------------------------------------

// What the rain effect does to what it wets (atmosphere.ts createRain), at its defaults: a porous surface darkens by u_wetDarken of its
// wetness, a surface the effect knows nothing of (an unlit one writes no surface record) counting as 0.6 porous; and the film of water
// over it takes a water's Fresnel reflectance (2% face-on) from the light under it.
const WET_DARKEN = 0.45;
const UNKNOWN_POROUS = 0.6;
const WATER_F0 = 0.02;
const waterFresnel = (cos) => WATER_F0 + (1 - WATER_F0) * Math.pow(1 - Math.max(cos, 0), 5);
/** The unit vector from the floor point (x, z) to a camera `drop` over it, straight above the origin. */
const toEye = (x, z, drop) => norm([-x, drop, -z]);

function snowWallJunction() {
  const id = 'oracle-snow-wall-junction';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: SIZE / 2, nearPlane: 1, farPlane: 2000, clearFlags: 3 });
    const pitch = Math.PI / 8;
    view.components[0] = transform([0, 200, 200 / Math.tan(pitch)], axisAngle([1, 0, 0], -22.5));
    const flat = { lit: false, castShadows: false };
    return [view,
      mesh('Floor', 'cube', [0, -5, 0], [4, 0.1, 10], [FLOOR, FLOOR, FLOOR], flat),
      mesh('Wall', 'cube', [0, 150, -49], [4, 3, 1], [1, 0, 0], flat),
      volume([fx('snowCover', { u_amount: 1, u_slopeLimit: 0.6, u_snowLine: -100, u_snowLineBand: 0, u_shelterRange: 100 },
        { u_snowColor: { r: 0, g: 1, b: 1, a: 1 } })])];
  });
  // One unit per pixel. The wall meets the floor sin(pi/8) pixels below centre,
  // so the first pixel centre below the seam is on the floor. Its closer depth
  // neighbour is on the wall, but only the floor continues its depth slope.
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true,
    expect: [
      { x: 0.5, y: (SIZE / 2 - 1) / (SIZE - 1), rgb: [255, 0, 0], tol: 3 },
      { x: 0.5, y: (SIZE / 2) / (SIZE - 1), rgb: [0, 255, 255], tol: 3 },
    ],
    count: [[255, 0, 0], [0, 255, 255]].map(rgb => ({ rgb, tol: 3, atLeast: SIZE * SIZE / 2 })),
    about: 'Snow reaches the foot of a vertical wall without covering the wall itself' };
}

function weatherFrameEdges(snow) {
  const id = snow ? 'oracle-snow-frame-edges' : 'oracle-rain-frame-edges';
  // An inclined orthographic view makes the depth change along Y while X has equal depth.
  // The same floor fills every pixel, so neither the gradient nor a tie may change the edges.
  const tilt = 0.24, wetness = 0.6;
  const doc = scene(id, () => {
    const view = eye(true);
    view.components[0] = transform([0, 400, 0], axisAngle([1, 0, 0], tilt * 180 / Math.PI - 90));
    const weather = snow
      ? fx('snowCover', { u_amount: 1, u_slopeLimit: 0.5, u_snowLine: -100, u_snowLineBand: 0 },
        { u_snowColor: { r: 0, g: 1, b: 1, a: 1 } })
      : fx('rain', { u_intensity: 0, u_wetness: wetness, u_puddles: 0 });
    return [view, mesh('Floor', 'cube', [0, 0, 0], [8, 0.1, 8], [FLOOR, FLOOR, FLOOR], { lit: false }), volume([weather])];
  });
  const level = FLOOR * (1 - WET_DARKEN * UNKNOWN_POROUS * wetness) * (1 - waterFresnel(Math.cos(tilt)) * wetness);
  const rgb = snow ? [0, 255, 255] : encodeLinear8([level, level, level]);
  return { id, doc, colorSpace: 'linear', msaa: 1, uniform: true, warm: true,
    count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    about: 'A continuous floor keeps the same surface normal all the way to the four edges and corners' };
}

/**
 * Wet ground. With no drops falling (intensity 0), no puddles and no light, rain darkens what faces up by u_wetDarken of its wetness
 * times its porosity, and the film over it takes the water's Fresnel reflectance from what lies under it:
 * colour x (1 - 0.45 x 0.6 x wetness) x (1 - F(N.V) x wetness). The floor looks straight up at the sky, so that is all that happens to it.
 */
function rainWet({ id, ortho }) {
  const drop = 400, wetness = 0.6;
  const doc = scene(id, () => [
    eye(ortho), mesh('Floor', 'cube', [0, 0, 0], [1.8, 0.1, 1.8], [FLOOR, FLOOR, FLOOR], { lit: false }),
    volume([fx('rain', { u_intensity: 0, u_wetness: wetness, u_puddles: 0 })]),
  ]);
  placeCamera(doc, drop);
  const expect = [];
  for (const x of [-60, -20, 20, 60]) {
    for (const z of [-60, -20, 20, 60]) {
      const p = ortho ? probe(x, z) : probeFrom(x, z, drop, 40);
      const facing = ortho ? 1 : toEye(x, z, drop)[1];
      const level = FLOOR * (1 - WET_DARKEN * UNKNOWN_POROUS * wetness) * (1 - waterFresnel(facing) * wetness);
      expect.push({ x: p.x, y: p.y, rgb: encodeLinear8([level, level, level]), tol: 3 });
    }
  }
  return { id, doc, colorSpace: 'linear', expect,
    about: `Rain wets what faces up: colour x (1 - 0.45 x 0.6 x wetness) x (1 - F x wetness), ${ortho ? 'orthographic' : 'perspective'}` };
}

/**
 * The sun glinting off the film of water on wet ground. A black floor, so the frame is the glint alone: the sun's radiance off the
 * film's GGX lobe, I x N.L x D x Vis x F x pi (the surface shading's own spelling of a light's lobe), with the film as rough as
 * u_wetGloss and a water's 2% face-on. Seen through a perspective camera, so each probe looks at the floor from its own angle.
 */
function rainGlint({ id, shadowStrength, clouds = false }) {
  const drop = 400, rough = 0.5, intensity = 1.5;
  const aim = sunAim(50, 90);
  const L = aim.toLight;
  const roofY = FLOOR_TOP + drop + 60;
  const roofOffset = (roofY - FLOOR_TOP) / L[1];
  const doc = scene(id, () => [
    eye(false), mesh('Floor', 'cube', [0, 0, 0], [16, 0.1, 16], [0, 0, 0], { lit: false }),
    sun(aim, intensity, undefined, shadowStrength === undefined ? {} : { meshShadows: true, shadowExtent: 1200, shadowStrength }),
    ...(shadowStrength === undefined ? [] : [
      mesh('Overhead caster', 'cube', [L[0] * roofOffset, roofY, L[2] * roofOffset], [1.6, 0.1, 1.6], [0, 0, 0]),
    ]),
    volume([
      ...(clouds ? [fx('skyAtmosphere', {
        u_clouds: 1, u_overcast: 1, u_cloudShadow: 1, u_unitsPerKm: 1000, u_altitude: 2.2, u_windSpeed: 0,
      })] : []),
      fx('rain', { u_intensity: 0, u_wetness: 1, u_puddles: 0, u_wetGloss: rough }),
    ]),
  ]);
  placeCamera(doc, drop);
  const N = [0, 1, 0], a = rough * rough, a2 = a * a;
  const expect = [];
  for (const x of [-120, -60, 0, 60, 120]) {
    for (const z of [-60, 0, 60]) {
      const V = toEye(x, z, drop), H = norm([L[0] + V[0], L[1] + V[1], L[2] + V[2]]);
      const nol = dot(N, L), nov = dot(N, V), noh = dot(N, H);
      const dd = noh * noh * (a2 - 1) + 1, D = a2 / (Math.PI * dd * dd);
      const vis = 0.5 / (nov * Math.sqrt(nol * nol * (1 - a2) + a2) + nol * Math.sqrt(nov * nov * (1 - a2) + a2));
      // Only sample well inside or well outside the caster's footprint.
      if (shadowStrength !== undefined && Math.abs(x) === 60) continue;
      // Dense cloud cover approaches the cloud map's 80% maximum attenuation.
      const visibility = clouds ? 0.2 : shadowStrength !== undefined && x === 0 ? 1 - shadowStrength : 1;
      const glint = intensity * visibility * nol * D * vis * waterFresnel(dot(V, H)) * Math.PI;
      const p = probeFrom(x, z, drop, 40);
      expect.push({ x: p.x, y: p.y, rgb: encodeLinear8([glint, glint, glint]), tol: clouds ? 5 : 3 });
    }
  }
  const about = clouds ? 'Cloud cover attenuates direct sunlight reflected by the wet floor' : shadowStrength === undefined
    ? 'The sun glints off the film of water on wet ground: GGX at the roughness of the film, the Fresnel of water'
    : 'Wet ground in shadow reflects the fraction of the sun admitted by Shadow Strength';
  return { id, doc, colorSpace: 'linear', expect, about };
}

function rainSubpixelGlint(betweenPixels) {
  const id = betweenPixels ? 'oracle-rain-glint-between-pixels' : 'oracle-rain-glint-on-pixel';
  const fov = 120, rough = 0.02, intensity = 0.004;
  const step = 2 * Math.tan(fov * Math.PI / 360) / SIZE;
  const offset = step * 0.5;
  const pitch = betweenPixels ? 90 : Math.atan2(1, Math.SQRT2 * offset) * 180 / Math.PI;
  const aim = sunAim(pitch, 45);
  const doc = scene(id, () => [
    eye(false, 400, { fov }),
    mesh('Wet ground', 'cube', [0, 0, 0], [16, 0.1, 16], [0, 0, 0], { lit: false }),
    sun(aim, intensity),
    volume([fx('rain', { u_intensity: 0, u_wetness: 1, u_puddles: 0, u_wetGloss: rough, u_wetGlint: 1 })]),
  ]);
  placeCamera(doc, 400);
  // Near the centre, one pixel subtends one step in each direction. Its view
  // variance in the half-vector lobe is reduced by the length of V + L squared.
  const V = norm([-offset, 1, -offset]);
  const L = aim.toLight;
  const half = L.map((v, i) => v + V[i]);
  const H = norm(half);
  const a2 = Math.max(rough * rough, 0.002) ** 2 + step ** 2 / dot(half, half);
  const dd = H[1] ** 2 * (a2 - 1) + 1;
  const visibility = 0.5 / (V[1] * Math.sqrt(L[1] ** 2 * (1 - a2) + a2)
    + L[1] * Math.sqrt(V[1] ** 2 * (1 - a2) + a2));
  const light = intensity * L[1] * a2 / dd ** 2 * visibility * waterFresnel(dot(V, H));
  const rgb = encodeLinear8([light, light, light]);
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 4 }],
    about: 'A narrow wet highlight accounts for the perspective view direction across the pixel' };
}

function rainWideDepth() {
  const id = 'oracle-rain-wide-depth';
  const doc = scene(id, () => {
    const view = eye(false, 900, { nearPlane: 0.00001, farPlane: 5000, clearFlags: 3 });
    view.components[0] = transform([0, 0, 0], axisAngle([0, 1, 0], 0));
    const panel = (angle, color) => {
      const wall = mesh('Panel ' + angle, 'cube', [0, 0, -900], [9, 9, 0.01], color, { lit: false, castShadows: false });
      wall.components[0].data.rotation = axisAngle([0, 1, 0], angle);
      return wall;
    };
    return [view, panel(5, [0.3, 0, 0]), panel(-5, [0, 0, 0.3]),
      volume([fx('rain', { u_intensity: 2, u_wetness: 0, u_streakBrightness: 1 })])];
  });
  // The two panels cross at the centre. At this clip ratio ordinary depth
  // rounds both faces to the same value. Bright drops must still show over them.
  const half = SIZE * SIZE / 2;
  return { id, doc, colorSpace: 'linear', msaa: 1, steps: 12,
    quality: { mode: 'off', asyncShaderCompile: false }, counters: { 'render.depth.logarithmic': 1 },
    count: [[0.3, 0, 0], [0, 0, 0.3]].map(color => ({
      rgb: encodeLinear8(color), tol: 2, atLeast: Math.floor(half * 0.65), atMost: Math.floor(half * 0.99),
    })), about: 'Rain preserves logarithmic depth where two panels cross and falls visibly in front of both' };
}

/**
 * Falling rain is drops in the world (sdk/src/postprocess/rainDrops.ts), drawn in the scene with its depth.
 *   - hidden: a slab 20 units under a perspective eye fills the view. Behind it every drop is hidden by the depth test, and in front of it
 *     there is none (a drop nearer the eye than 30 units is thinned to nothing), so with the heaviest rain the frame is the slab's
 *     colour at every pixel.
 *   - falls: over a floor 2000 units down (perspective, looking down) or a wall 1000 units off (orthographic, looking level), drops
 *     fall in front of it and add light: some pixels are brighter than the surface.
 */
function rainHidden({ id }) {
  const doc = scene(id, () => [
    eye(false), mesh('Slab', 'cube', [0, 0, 0], [6, 0.1, 6], [FLOOR, FLOOR, FLOOR], { lit: false }),
    volume([fx('rain', { u_intensity: 2, u_wetness: 0 })]),
  ]);
  placeCamera(doc, 20);
  return { id, doc, colorSpace: 'linear', count: [{ rgb: encodeLinear8([FLOOR, FLOOR, FLOOR]), tol: 2, atLeast: SIZE * SIZE }], uniform: true,
    about: 'Rain behind a slab 20 units under a perspective eye is hidden by it, and none falls in front of it' };
}

// The glass roof blocks rain even with shadow casting disabled. Place it beyond the orthographic camera's signed depth range,
// so only the overhead capture sees it. Every pixel of the floor must then keep its dry colour.
function rainSheltered(id) {
  const drop = 100;
  const doc = scene(id, () => [
    eye(true, drop, { farPlane: drop + 50 }),
    mesh('Floor', 'cube', [0, 0, 0], [3.2, 0.1, 3.2], [FLOOR, FLOOR, FLOOR], { lit: false }),
    mesh('Roof', 'cube', [0, FLOOR_TOP + drop + 300, 0], [40, 0.1, 40], [1, 1, 1], { opaque: false, castShadows: false }),
    volume([fx('rain', { u_intensity: 2, u_wetness: 0, u_wind: 0.65 })]),
  ]);
  placeCamera(doc, drop);
  return { id, doc, colorSpace: 'linear', warm: true, uniform: true,
    count: [{ rgb: encodeLinear8([FLOOR, FLOOR, FLOOR]), tol: 2, atLeast: SIZE * SIZE }],
    about: 'No drops reach the floor under a glass roof outside the camera view' };
}

function rainFalls({ id, ortho }) {
  const doc = scene(id, () => ortho
    ? [eye(true), mesh('Wall', 'cube', [0, 0, -1000], [8, 8, 0.1], [FLOOR, FLOOR, FLOOR], { lit: false }), volume([fx('rain', { u_intensity: 2, u_wetness: 0 })])]
    : [eye(false), mesh('Floor', 'cube', [0, 0, 0], [16, 0.1, 16], [FLOOR, FLOOR, FLOOR], { lit: false }), volume([fx('rain', { u_intensity: 2, u_wetness: 0 })])]);
  const cam = doc.entities.find((e) => e.name === 'Camera');
  if (ortho) {
    // Level, looking along -z at the wall, standing in the rain.
    cam.components[0].data.position = { x: 0, y: 200, z: 0 };
    cam.components[0].data.rotation = { x: 0, y: 0, z: 0, w: 1 };
  } else {
    placeCamera(doc, 2000);
  }
  return { id, doc, colorSpace: 'linear', count: [{ rgb: encodeLinear8([FLOOR, FLOOR, FLOOR]), tol: 2, atMost: Math.floor(SIZE * SIZE * 0.98) }], uniform: false,
    about: `Rain falls in front of ${ortho ? 'a wall, seen level through an orthographic camera' : 'a floor 2000 units down, seen through a perspective camera'}` };
}

function wallRivuletWorldProjection(originStep, angle = 0) {
  const id = `oracle-rain-rivulet-origin-${angle}-${originStep}`;
  const x = 2 ** 26, y = 2 ** 25, z = -(2 ** 25);
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 165, nearPlane: 1, farPlane: 1000, clearFlags: 3 });
    view.components[0].data.position = { x, y, z };
    view.components[0].data.rotation = { x: 0, y: 0, z: 0, w: 1 };
    const wall = mesh('Exposed wall', 'cube', [x, y, z - 350], [7, 5, 0.12], [0.58, 0.49, 0.38], { lit: false });
    wall.components[0].data.rotation = axisAngle([0, 1, 0], angle);
    return [view, wall, volume([fx('rain', {
      u_intensity: 2, u_wetness: 1, u_wetDarken: 1, u_wetGlint: 0, u_puddles: 0,
      u_rivulets: 2, u_rivuletWidth: 0.035, u_rivuletSpacing: 0.18, u_rivuletSpeed: 0,
      u_streakBrightness: 0, u_splashSize: 0, u_shelterRange: 900,
    })])];
  });
  // The streams stand still (speed 0), so the check reads where they run and not the moment the frame caught their gaps in.
  // Each point is wet or dry over its 3x3 neighbours on WebGL2, software WebGL2 and WebGPU alike.
  const wet = [134, 122, 106], dry = [165, 152, 133];
  const points = angle === 0
    ? [[75, 67, dry], [174, 74, wet], [124, 170, wet], [207, 183, dry]]
    : [[75, 67, dry], [62, 57, wet], [162, 190, wet], [151, 187, dry]];
  return { id, doc, colorSpace: 'linear', originStep, msaa: 1, steps: 40,
    expect: points.map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 9 })),
    count: [{ rgb: dry, tol: 10, atMost: Math.floor(SIZE * SIZE * 0.93) }],
    about: 'Rain runs down the same parts of an exposed wall across different render origins' };
}

function puddleRingRange({ id, metre = 100, drop, near = 1, rings = false }) {
  const black = [0, 0, 0];
  const doc = scene(id, () => [
    eye(false, drop, { nearPlane: near }),
    mesh('Black wet ground', 'cube', [0, 0, 0], [drop / 100, 0.1, drop / 100], black, { lit: false }),
    volume([fx('rain', {
      u_intensity: 2, u_wetness: 1, u_puddles: 1, u_metre: metre, u_puddleScale: 3.5 * metre,
      u_ringStrength: 4, u_ringWidth: 0.05, u_streakBrightness: 0, u_splashSize: 0,
    })]),
  ]);
  placeCamera(doc, drop);
  // The black floor and disabled streaks and splashes isolate the additive puddle rings.
  const limit = rings ? { atMost: Math.floor(SIZE * SIZE * 0.98) } : { atLeast: SIZE * SIZE };
  return { id, doc, colorSpace: 'linear', count: [{ rgb: black, tol: 2, ...limit }], uniform: !rings,
    about: rings ? 'Rain rings are visible on a nearby wet surface' : 'Distant puddles stay beyond the rain ring fade measured in metres from the camera' };
}

function wetBasinWorldProjection(originStep) {
  const id = `oracle-rain-wet-basin-origin-${originStep}`;
  const x = 2 ** 29;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 450, nearPlane: 1, farPlane: 2000, clearFlags: 3 });
    view.components[0].data.position = { x, y: 500, z: 0 };
    const paving = [0.34, 0.45, 0.5];
    const block = (name, dx, y, z, sx, sy, sz) => mesh(name, 'cube', [x + dx, y, z], [sx, sy, sz], paving, { lit: false });
    return [view,
      block('Basin floor', 0, 0, 0, 10, 0.1, 10),
      block('West bank', -320, 30, 0, 2.4, 0.6, 8.8),
      block('East bank', 320, 30, 0, 2.4, 0.6, 8.8),
      block('North bank', 0, 30, -320, 4, 0.6, 2.4),
      block('South bank', 0, 30, 320, 4, 0.6, 2.4),
      volume([fx('rain', {
        u_intensity: 0, u_wetness: 1, u_wetDarken: 0, u_wetGlint: 0, u_puddles: 0.36,
        u_puddleScale: 310, u_shelterRange: 1000, u_runoff: 1.5,
      })]),
    ];
  });
  return { id, doc, colorSpace: 'linear', originStep, msaa: 1, steps: 40,
    // Water gathers below the north bank, while the raised north and east banks drain.
    expect: [
      [125, 74, [126, 148, 156]], [136, 70, [154, 179, 190]], [186, 177, [154, 179, 190]],
    ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 8 })),
    about: 'The wet-ground map gathers water in the basin and drains higher paving far from the world origin' };
}

function splashWorldProjection(originStep) {
  const id = `oracle-rain-splash-origin-${originStep}`;
  const x = 2 ** 30;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 400, nearPlane: 1, farPlane: 2000, clearFlags: 3 });
    view.components[0].data.position = { x, y: 200, z: 0 };
    return [view,
      mesh('Dark ground', 'cube', [x, 0, 0], [10, 0.1, 10], [0.06, 0.09, 0.12], { lit: false }),
      volume([fx('rain', {
        u_intensity: 2, u_wetness: 0, u_streakBrightness: 0, u_splashSize: 0.07, u_splashBrightness: 1.5,
        u_splashDroplets: 3, u_shelterRange: 1000,
      })]),
    ];
  });
  return { id, doc, colorSpace: 'linear', originStep, msaa: 1, steps: 40,
    // Streak brightness is zero, so pixels brighter than the solid ground must come from the splashes.
    count: [{ rgb: encodeLinear8([0.06, 0.09, 0.12]), tol: 5, atMost: SIZE * SIZE - 1800 }],
    about: 'Visible rain splashes keep their shape on wet ground far from the world origin' };
}

function rainRoll(id, position, rotation, makeSurface, rain, count, about) {
  const size = 192, width = 2 * size;
  const doc = scene(id, () => {
    const views = [0, 90].map((roll, i) => {
      const view = camera({ orthoSize: 3, nearPlane: 0.1, farPlane: 80, clearFlags: 3, priority: i,
        viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.components[0] = transform(position, mulQ(rotation, axisAngle([0, 0, 1], roll)));
      return view;
    });
    return [...views, makeSurface(), volume([fx('rain', {
      u_metre: 1, u_intensity: 2, u_wetness: 1, ...rain, u_streakBrightness: 0, u_splashSize: 0, u_wetGlint: 0,
    })])];
  });
  // The same surface point moves from (x,y) to (size-1-y,x) in the second view.
  const pairs = [];
  for (let y = 7; y < size; y += 16) for (let x = 7; x < size; x += 16) {
    pairs.push([x / (width - 1), y / (size - 1), (width - 1 - y) / (width - 1), x / (size - 1)]);
  }
  return { id, doc, width, height: size, colorSpace: 'linear', msaa: 1, steps: 40,
    quality: { mode: 'off', asyncShaderCompile: false },
    count: [{ ...count, atMost: Math.floor(width * size * 0.95) }],
    twins: { pairs, tol: 4 }, about };
}

function puddleRingRoll() {
  return rainRoll('oracle-rain-ring-roll', [0, 5, 12], axisAngle([1, 0, 0], -22.5),
    () => mesh('Black wet ground', 'cube', [0, -0.3, 0], [0.6, 0.006, 0.6], [0, 0, 0], { lit: false, castShadows: false }),
    { u_puddles: 1, u_puddleScale: 3.5, u_ringStrength: 4, u_ringWidth: 0.025 },
    { rgb: [0, 0, 0], tol: 2 }, 'Rain rings on a foreshortened floor retain their profile when the camera rolls');
}

function wallRivuletRoll() {
  return rainRoll('oracle-rain-rivulet-roll', [0, 0, 12], axisAngle([0, 1, 0], 0), () => {
    const wall = mesh('Exposed wall', 'cube', [0, 0, 0], [0.4, 0.2, 0.006], [0.58, 0.49, 0.38], { lit: false, castShadows: false });
    wall.components[0].data.rotation = axisAngle([0, 1, 0], 60);
    return wall;
  }, { u_puddles: 0, u_wetDarken: 1, u_rivulets: 2, u_rivuletWidth: 0.055, u_rivuletSpacing: 0.18, u_rivuletSpeed: 0 },
  { rgb: [165, 152, 133], tol: 10 }, 'Rain flowing down an oblique wall retains its width when the camera rolls');
}

function puddleRingWorldProjection(originStep) {
  const id = `oracle-rain-ring-origin-${originStep}`;
  const x = 2 ** 26;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 6, nearPlane: 0.1, farPlane: 80, clearFlags: 3 });
    view.components[0].data.position = { x, y: 8, z: 0 };
    return [view,
      mesh('Black wet ground', 'cube', [x, 0, 0], [0.14, 0.006, 0.14], [0, 0, 0], { lit: false, castShadows: false }),
      volume([fx('rain', {
        u_metre: 1, u_intensity: 2, u_wetness: 1, u_puddles: 1, u_puddleScale: 3.5,
        u_ringStrength: 4, u_ringWidth: 0.05, u_streakBrightness: 0, u_splashSize: 0, u_wetGlint: 0,
      })]),
    ];
  });
  return { id, doc, colorSpace: 'linear', originStep, msaa: 1, steps: 40,
    count: [{ rgb: [0, 0, 0], tol: 2, atMost: Math.floor(SIZE * SIZE * 0.98) }],
    // Both origins must show the same bright and dark parts of the active rings at this fixed frame.
    expect: [
      [54, 41, [97, 102, 113]], [173, 79, [61, 65, 72]],
      [73, 221, [93, 99, 109]], [200, 216, [65, 69, 76]],
    ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 22 })),
    about: 'Rain rings keep the same position on wet ground when the render origin changes' };
}

function puddleWorldProjection(originStep) {
  const id = `oracle-rain-puddle-origin-${originStep}`;
  const x = 2 ** 26;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 8, nearPlane: 0.1, farPlane: 80, clearFlags: 3 });
    view.components[0].data.position = { x, y: 14, z: 0 };
    return [view,
      mesh('Wet paving', 'cube', [x, 0, 0], [0.14, 0.006, 0.12], [0.38, 0.57, 0.63], { lit: false, castShadows: false }),
      volume([fx('rain', {
        u_intensity: 0, u_wetness: 1, u_wetDarken: 0.05, u_wetGlint: 0, u_puddles: 0.76, u_puddleScale: 2, u_shelterRange: 300,
      })]),
    ];
  });
  return { id, doc, colorSpace: 'linear', originStep, msaa: 1, warm: true,
    expect: [
      [49, 64, [158, 197, 207, 255]], [69, 102, [130, 162, 171, 255]],
      [97, 77, [158, 197, 207, 255]], [126, 128, [158, 197, 207, 255]],
      [171, 174, [136, 170, 179, 255]], [205, 162, [130, 162, 171, 255]],
    ].map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 5 })),
    about: 'Standing water stays on the same patches of wet ground across different render origins' };
}

// ---- depth of field --------------------------------------------------------------------------------------------------------------

/**
 * Two planes seen at once, the near one 400 units below the eye and the far one 1000, each cut in two by a black / white edge. The
 * lens focuses on 400 with a slab of 50 around it, so the near edge is sharp and the far one is blurred by
 * min(aperture x (|distance - focus| - range) / distance, maxBlur) pixels. A step edge seen through a disc of that radius r gives, at a
 * pixel s pixels onto the white side, the white share  0.5 + (asin(s / r) + (s / r) x sqrt(1 - (s / r)^2)) / pi.
 */
function depthOfField({ id, ortho, fov = 40, range = 50, autofocus = false, nearPlane, sceneScale = 1 }) {
  const DROP_NEAR = 400, DROP_FAR = 1000, FOCUS = 400, APERTURE = 24, MAX_BLUR = 8;
  const half = (drop) => (ortho ? 100 : drop * Math.tan((fov * Math.PI) / 360));
  // The world x of the frame's pixel boundary `px` on a plane `drop` below the camera.
  const worldX = (px, drop) => (px / SIZE - 0.5) * 2 * half(drop);
  const NEAR_EDGE = worldX(64, DROP_NEAR), FAR_EDGE = worldX(192, DROP_FAR);
  const cubeSpan = (name, top, bottom, x0, x1, c) =>
    mesh(name, 'cube', [(x0 + x1) / 2, (top + bottom) / 2, 0], [(x1 - x0) / 100, (top - bottom) / 100, 14], [c, c, c], { lit: false });
  const nearTop = FLOOR_TOP, farTop = FLOOR_TOP + DROP_NEAR - DROP_FAR; // the camera stands DROP_NEAR over the near plane
  const wide = fov > 40;
  const doc = scene(id, () => [
    eye(ortho, DROP_NEAR, ortho ? {} : { fov, farPlane: 8000 * sceneScale, ...(nearPlane === undefined ? {} : { nearPlane }) }),
    // In the wide view, the white patch sits over continuous dark ground.
    // Both tops are inside the focus slab, with no exposed seam at their join.
    cubeSpan('NearBlack', nearTop - (wide ? 0.5 : 0), nearTop - 5, -2000, wide ? 0 : NEAR_EDGE, 0.0),
    cubeSpan('NearWhite', nearTop, nearTop - 5, NEAR_EDGE, 0, FLOOR),
    cubeSpan('FarBlack', farTop, farTop - 5, 0, FAR_EDGE, 0.0), cubeSpan('FarWhite', farTop, farTop - 5, FAR_EDGE, 2000, FLOOR),
    volume([fx('depthOfField', { u_focusDistance: autofocus ? 600 : FOCUS, u_autoFocus: Number(autofocus),
      ...(autofocus ? { u_focusX: 0.07 } : {}), u_focusRange: range, u_aperture: APERTURE, u_maxBlur: MAX_BLUR, u_highlight: 0 })]),
  ]);
  placeCamera(doc, DROP_NEAR);
  if (sceneScale !== 1) {
    for (const e of doc.entities) {
      const transform = e.components.find(c => c.type === 'Transform')?.data;
      for (const value of [transform?.position, transform?.scale]) {
        if (value) for (const axis of ['x', 'y', 'z']) value[axis] *= sceneScale;
      }
    }
  }
  const row = Math.floor(SIZE / 2);
  const coc = (drop) => Math.min(APERTURE * Math.max(Math.abs(drop - FOCUS) - range / sceneScale, 0) / drop, MAX_BLUR);
  const share = (s, r) => (r < 0.01 ? (s > 0 ? 1 : 0) : s <= -r ? 0 : s >= r ? 1 : 0.5 + (Math.asin(s / r) + (s / r) * Math.sqrt(1 - (s / r) ** 2)) / Math.PI);
  const expect = [];
  const probeEdge = (edgePx, drop, offsets) => {
    for (const i of offsets) {
      const s = i + 0.5 - edgePx, w = share(s, coc(drop));
      expect.push({ x: i / (SIZE - 1), y: row / (SIZE - 1), rgb: encodeLinear8([FLOOR * w, FLOOR * w, FLOOR * w]), tol: drop === DROP_NEAR ? 6 : 24 });
    }
  };
  probeEdge(64, DROP_NEAR, [60, 63, 64, 67]);            // sharp: black, black, white, white
  probeEdge(192, DROP_FAR, [184, 188, 191, 192, 196, 200]); // blurred over 8 pixels
  return { id, doc, colorSpace: 'linear', expect, ...(autofocus ? { steps: 100 } : {}),
    ...(nearPlane === undefined ? {} : { counters: { 'render.depth.logarithmic': 1 } }),
    about: `Depth of field, ${ortho ? 'orthographic' : 'perspective'}: the in-focus edge is sharp, the far one is blurred by the circle of confusion` };
}


function depthOfFieldSkyCoverage() {
  const id = 'oracle-dof-sky-coverage';
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 50, clearFlags: 3 });
    view.components[0] = transform([0, 30, 0], { x: 0, y: 0, z: 0, w: 1 });
    const ridge = (name, x, y, z, size, color) => {
      const surface = mesh(name, 'cube', [x, y, z], size, color, { lit: false });
      surface.components[0].data.rotation = axisAngle([0, 0, 1], 45);
      return surface;
    };
    return [
      view,
      ridge('Distant ridge', 63, -98, -410, [1.7, 1.7, 0.02], [0.10, 0.18, 0.24]),
      ridge('Middle ridge', -62, -96, -300, [1.7, 1.7, 0.02], [0.06, 0.12, 0.12]),
      mesh('Focused foreground', 'cube', [0, -56, -161], [1.8, 0.65, 0.02], [0.025, 0.05, 0.04], { lit: false }),
      volume([
        fx('depthOfField', { u_focusDistance: 160, u_focusRange: 4, u_aperture: 26, u_maxBlur: 16 }),
        fx('skyAtmosphere', { u_followSun: 0, u_sunElevation: 35, u_sunBrightness: 0, u_clouds: 0, u_stars: 0 }),
      ]),
    ];
  });
  return { id, doc, colorSpace: 'linear', expect: [
    // Uncovered blue sky keeps its colour. At the ridge the sky shows through the blurred edge,
    // while the interior and the focused foreground keep their authored colours.
    { x: 32 / 255, y: 64 / 255, rgb: [138, 177, 217], tol: 9 },
    { x: 72 / 255, y: 143 / 255, rgb: [113, 132, 134], tol: 20 },
    { x: 72 / 255, y: 155 / 255, rgb: encodeLinear8([0.06, 0.12, 0.12]), tol: 6 },
    { x: 128 / 255, y: 235 / 255, rgb: encodeLinear8([0.025, 0.05, 0.04]), tol: 4 },
  ],
    about: 'Depth of field retains the sky and softens ridge silhouettes without blurring the focused foreground' };
}

// ---- light shafts ----------------------------------------------------------------------------------------------------------------

/**
 * Light shafts: from each pixel, 40 samples march toward the sun on screen and add up how much of the way is open sky, each sample worth
 * `decay` times the one before. The whole frame is sky above the horizon and a wall below it, so a pixel high in the sky has every sample
 * open along the visible segment: it gains tint x S x falloff x intensity, with S = (1 - decay^40) / (1 - decay) / 40.
 * A wall pixel far enough below the horizon that the march never reaches the sky gains nothing.
 *
 * `falloff` is 1 - smoothstep(0, 1.2, d), d the screen distance from the pixel to the sun. A perspective camera has the sun at a place on
 * screen. An orthographic camera has no such place (the sun is at infinity, every ray is parallel), so it is taken as a perspective one
 * of 60 degrees would have it: d = tan(angle off the view axis) / tan(30 degrees), the same for every pixel, and the march runs along the
 * sun's direction with a length of half the frame height times d and reach, capped at half the frame height times reach.
 * A sun behind the view throws no shafts.
 */
function shaftWeight(start, end, decay) {
  const samples = 40;
  return decay >= 0.9999 ? end - start : (decay ** (start * samples) - decay ** (end * samples)) / ((1 - decay) * samples);
}

function lightShafts({ id, ortho, sunElevation, tint = [1, 0.85, 0.6], intensity = 1, wall = true, scale = 1, nearPlane = 1,
  width = SIZE, sceneSun, decay = 0.96, quality, visibility = 1 }) {
  const REACH = 0.6, FOV = 70;
  const doc = scene(id, () => [
    camera(ortho ? {} : { projectionType: 0, fov: FOV, nearPlane, farPlane: 2000 * scale }),
    ...(wall ? [mesh('Wall', 'cube', [0, -100 * scale, -300 * scale], [8 * scale, 2 * scale, 0.1 * scale], [0.5, 0.5, 0.5], { lit: false })] : []),
    ...(sceneSun === undefined ? [] : [sun(sunAim(sunElevation, 180), sceneSun, tint)]),
    volume([fx('lightShafts', { u_sunAzimuth: 180, u_sunElevation: sunElevation, u_followSun: sceneSun === undefined ? 0 : 1,
      u_intensity: intensity, u_decay: decay, u_reach: REACH }, { u_sunColor: { r: tint[0], g: tint[1], b: tint[2], a: 1 } })]),
  ]);
  doc.entities.find((e) => e.name === 'Camera').components[0].data.position = { x: 0, y: 0, z: 0 };
  doc.entities.find((e) => e.name === 'Camera').components[0].data.rotation = { x: 0, y: 0, z: 0, w: 1 };
  const el = (sunElevation * Math.PI) / 180;
  const tintLinear = tint.map(srgbDecode);
  // Where the sun is on screen (up from the middle, as a share of the frame height) and how far a pixel is from it.
  const tanA = Math.tan(el);
  const sunUp = ortho ? null : 0.5 + (tanA / Math.tan((FOV * Math.PI) / 360)) * 0.5;
  const fall = (d) => { const t = clamp01(d / 1.2); return 1 - t * t * (3 - 2 * t); };
  const expect = [];
  // High in the sky (rows 0.55 to 0.9 up from the bottom), every sample open.
  for (const up of [0.58, 0.66, 0.74, 0.82, 0.9]) {
    for (const across of [0.2, 0.5, 0.8]) {
      const d = ortho ? Math.abs(tanA) / Math.tan(Math.PI / 6) : Math.hypot((across - 0.5) * (width / SIZE), up - sunUp);
      const orthographicWalk = 0.5 * REACH * Math.min(1, d);
      const available = sunElevation > 0 ? 1 - up : up;
      const reach = ortho && orthographicWalk > 0 ? Math.min(1, available / orthographicWalk) : 1;
      const add = tintLinear.map((c) => c * shaftWeight(0, reach, decay) * fall(d) * intensity * (sceneSun ?? 1) * visibility);
      expect.push({ x: across, y: 1 - up, rgb: encodeLinear8(add), tol: 3 });
    }
  }
  // Deep in the wall (the whole march stays inside it): the wall's own colour, untouched.
  if (wall) {
    for (const up of ortho ? [0.06, 0.15] : [0.04, 0.08]) expect.push({ x: 0.5, y: 1 - up, rgb: encodeLinear8([0.5, 0.5, 0.5]), tol: 2 });
  }
  return { id, doc, width, height: SIZE, colorSpace: 'linear', expect, ...(quality ? { quality } : {}),
    about: `Light shafts, ${ortho ? 'orthographic' : 'perspective'}: open sky adds the sun's tint x S x falloff` };
}

function nearlyAlignedOrthographicShafts(sunElevation) {
  const id = `oracle-shafts-ortho-alignment-${sunElevation === 0 ? 'centre' : sunElevation > 0 ? 'above' : 'below'}`;
  const wall = 0.5;
  const test = lightShafts({ id, ortho: true, sunElevation, tint: [1, 0.7, 0.3], intensity: 0.8, decay: 1 });
  // At this angle the march is shorter than one texel. A nearby pixel must keep the wall's own colour on either side of alignment.
  for (const y of [0.52, 0.57, 0.65]) test.expect.push({ x: 0.5, y, rgb: encodeLinear8([wall, wall, wall]), tol: 2 });
  return { ...test, about: 'Orthographic light shafts keep a stable silhouette as the sun crosses the view axis' };
}

function lightShaftsFollowIntensity(strength) {
  const id = strength === 0 ? 'oracle-shafts-follow-sun-off' : 'oracle-shafts-follow-sun-dimmed';
  const test = lightShafts({ id, ortho: false, sunElevation: 20, tint: [1, 1, 1], intensity: 0.8, sceneSun: strength });
  return { ...test, about: strength === 0
    ? 'Turning off the scene sun removes its screen-space shafts'
    : 'A dimmed scene sun contributes proportionally dimmer screen-space shafts' };
}

function lightShaftsOvercast(overcast, panorama = 0, independent = false) {
  const id = 'oracle-shafts-overcast' + (independent ? '-independent' : panorama ? '-blend' : '');
  // Only the procedural part of the background hides its sun. Keep both skies black to measure the shafts alone.
  const visibility = independent ? 1 : panorama + (1 - panorama) * (1 - overcast);
  // The blended case has two matching authored directions. The other two compare against the rendered scene light.
  const test = lightShafts({ id, ortho: false, sunElevation: 20, sceneSun: panorama ? undefined : 1, visibility });
  test.doc.entities.at(-1).components[1].data.effects.unshift(fx('skyAtmosphere', {
    u_followSun: 0, u_sunAzimuth: independent ? 130 : 180, u_sunElevation: 20,
    u_overcast: overcast, u_panorama: panorama, u_intensity: 0, u_sunBrightness: 0,
    u_cloudBrightness: 0, u_cloudShadow: 0, u_moon: 0, u_stars: 0,
  }));
  return { ...test, about: independent ? 'A separately aimed shaft source stays visible under an overcast sky'
    : panorama ? 'Overcast fades only the procedural share of the authored sun shafts'
      : 'A scene light aligned with the hidden sky sun casts no shafts in full overcast' };
}

function lightShaftsThroughClouds(above = false, manual = false) {
  const id = `oracle-shafts-cloud-shadow${above ? '-above' : manual ? '-manual-sun' : ''}`;
  const test = lightShafts({ id, ortho: false, sunElevation: 20, sceneSun: 1, intensity: 1.1 });
  const effects = test.doc.entities.at(-1).components[1].data.effects;
  if (manual) effects[0].uniforms.u_followSun = 0;
  // Keep a black background to measure the shafts alone. The cloud atlas still shades the scene sun.
  effects.unshift(fx('skyAtmosphere', {
    u_panorama: 1, u_sunBrightness: 0, u_altitude: above ? 10 : 0, u_clouds: 1, u_overcast: 1,
    u_cloudShadow: 1, u_cloudBase: 1, u_cloudThickness: 6, u_unitsPerKm: 1000, u_windSpeed: 0,
  }));
  if (!above && !manual) {
    // This dense slab is opaque along the sun ray. The cloud-shadow pass limits the attenuation to 80%.
    test.expect = test.expect.map(p => p.y < 0.5
      ? { ...p, rgb: encodeLinear8(p.rgb.map(c => srgbDecode(c / 255) * 0.2)), tol: 5 } : p);
  }
  return { ...test, steps: 24, about: above ? 'A camera above the cloud slab still sees the scene sun shafts'
    : manual ? 'Manually aimed screen-space shafts remain independent of the scene sun cloud map'
      : 'The shadow cast by a dense cloud slab dims the screen-space shafts of the scene sun' };
}

function lightShaftsAtSkyHorizon(altitude, planet = false, panorama = 0, authoredSun = false, fallbackSky = false) {
  const elevation = -3, view = planet ? 'planet' : panorama ? 'panorama-blend' : altitude === 0 ? 'ground' : 'altitude';
  const mode = fallbackSky ? '-authored-fallback-sky' : authoredSun ? '-authored' : '';
  const id = `oracle-shafts-sky-horizon-${view}${mode}`;
  const test = lightShafts({ id, ortho: false, sunElevation: elevation, sceneSun: authoredSun ? undefined : 2,
    intensity: 0.65, tint: [1, 0.85, 0.65], wall: false });
  const effects = test.doc.entities.at(-1).components[1].data.effects;
  effects.unshift(fx('skyAtmosphere', { u_altitude: altitude, u_intensity: 0, u_sunBrightness: 0,
    u_clouds: 0, u_moon: 0, u_stars: 0,
    ...(authoredSun ? { u_sunAzimuth: 180, u_sunElevation: elevation, u_followSun: Number(fallbackSky) } : { u_followSun: 1 }),
    ...(panorama ? { u_panorama: panorama } : {}) }));
  test.doc.entities.splice(-1, 0,
    mesh('Shadowed slope', 'cube', [-100, -105, -300], [2, 0.5, 0.01], [0.04, 0.04, 0.04], { lit: false }),
    mesh('Exposed slope', 'cube', [100, -105, -300], [2, 0.5, 0.01], [0.18, 0.18, 0.18], { lit: false }));
  // At the side of the planet the sun is above world +Y but below the local tangent.
  if (planet) turnPlanetScene(test.doc, axisAngle([1, 0, 0], 45));
  const night = 1 - smoothstep(-0.1, 0.12, Math.sin(elevation * Math.PI / 180));
  const tint = [0.016, 0.024, 0.06].map(c => srgbDecode(c) * night);
  if (panorama) {
    // Just above the screen centre the ray stays in open sky all the way to the sun.
    const y = 0.42, sunY = 0.5 - Math.tan(elevation * Math.PI / 180) / Math.tan(35 * Math.PI / 180) * 0.5;
    const full = (1 - 0.96 ** 40) / (1 - 0.96) / 40;
    const glow = 0.65 * 2 * full * (1 - smoothstep(0, 1.2, sunY - y));
    const light = [1, 0.85, 0.65].map((c, i) => glow * srgbDecode(c) * panorama + tint[i] * (1 - panorama));
    return { ...test, expect: [{ x: 0.5, y, rgb: encodeLinear8(light), tol: 4 }],
      about: 'Keeping part of the background restores a proportional share of the shafts below the procedural horizon' };
  }
  // At 20 km the tangent is about -4.5°, so the same light can reach the eye there.
  test.expect = altitude > 0 ? test.expect.map(probe => ({ ...probe, tol: 5 })) : [
    { x: 0.5, y: 0.42, rgb: encodeLinear8(tint), tol: 3 },
    { x: 0.25, y: 0.73, rgb: encodeLinear8([0.04, 0.04, 0.04]), tol: 3 },
    { x: 0.75, y: 0.73, rgb: encodeLinear8([0.18, 0.18, 0.18]), tol: 3 },
  ];
  return { ...test, about: fallbackSky ? 'Authored shafts respect the sky horizon when the sky falls back to their authored sun direction'
    : altitude > 0 ? 'The depressed sky horizon at altitude leaves the scene sun visible to light shafts'
    : 'A scene sun hidden by the sky horizon casts no screen-space glow over distant slopes' };
}

function lightShaftsAtAuthoredHorizon() {
  const test = lightShaftsAtSkyHorizon(0);
  const id = 'oracle-shafts-sky-horizon-ground-authored-sky';
  test.doc.name = id;
  const sky = test.doc.entities.at(-1).components[1].data.effects[0];
  Object.assign(sky.uniforms, { u_followSun: 0, u_sunAzimuth: 180, u_sunElevation: -3 });
  return { ...test, id, about: 'Scene light shafts share the authored sky horizon when both suns line up' };
}

function brightLightShafts() {
  const id = 'oracle-shafts-hdr-range';
  const tint = [1, 0.45, 0.25], intensity = 40000, threshold = 0, compression = 4;
  const test = lightShafts({ id, ortho: false, sunElevation: 20, tint, intensity: 3, sceneSun: intensity, decay: 1 });
  test.doc.entities.at(-1).components[1].data.effects.push(
    fx('highlightCompression', { u_threshold: threshold, u_intensity: compression }),
  );
  // These rays stay in open sky. The added light exceeds the half-float target, so the
  // write scales all three channels together before the shoulder compresses the highlight.
  const rgb = encodeLinear8(highlightCompression(tint.map(c => srgbDecode(c) * 65504), compression, threshold));
  return { ...test, expect: [0.25, 0.32, 0.39].map(y => ({ x: 0.5, y, rgb, tol: 3 })),
    about: 'Bright screen-space shafts retain their colour through the HDR shoulder' };
}

function clockSunset(mode) {
  const preview = mode === 'fog-preview';
  const fog = mode === 'fog' || preview;
  const altitude = mode === 'high' ? 20 : 0;
  const id = `oracle-${fog ? 'height-fog' : 'shafts'}-clock-sunset${altitude ? '-altitude' : preview ? '-preview' : ''}`;
  const elevation = -1.05;
  // The clock strongly dims the sun here. Amplify the fixture's light so any leak is visible.
  const authoredIntensity = 2000, shaftIntensity = 0.65;
  // The preview must use the clock's sun rather than an authored light already aligned with it.
  const test = lightShafts({ id, ortho: false, sunElevation: preview ? 30 : elevation, sceneSun: authoredIntensity,
    intensity: shaftIntensity, tint: [1, 1, 1], wall: false });
  test.doc.entities.find(e => e.name === 'Sun').components[1].data.meshShadows = false;
  const effects = test.doc.entities.at(-1).components[1].data.effects;
  if (fog) effects[0] = fx('heightFog', { u_density: 0.001, u_heightFalloff: 0, u_skyFog: 0.75,
    u_inscatter: preview ? 2 : 1, u_volumetric: 0.5 }, { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } });
  effects.unshift(fx('skyAtmosphere', { u_altitude: altitude, u_intensity: 0, u_sunBrightness: 0,
    u_clouds: 0, u_moon: 0, u_stars: 0, u_followSun: 1 }));
  test.doc.entities.push(
    mesh('Distant slope in shade', 'cube', [-100, -105, -300], [2, 0.5, 0.01], [0.04, 0.04, 0.04], { lit: false }),
    mesh('Distant exposed slope', 'cube', [100, -115, -300], [2, 0.5, 0.01], [0.18, 0.18, 0.18], { lit: false }),
    entity('Clock', [
      transform([0, 0, 0]),
      { type: 'TimeOfDay', data: { hour: 18.07, latitude: 0, declination: 0, north: 270, daySeconds: 0,
        drive: preview ? 6 : 3 } },
    ]),
  );
  const height = Math.sin(elevation * Math.PI / 180);
  const night = 1 - smoothstep(-0.1, 0.12, height);
  const sky = [0.016, 0.024, 0.06].map(c => srgbDecode(c) * night * (fog ? 0.25 : 1));
  if (preview) {
    // The clock tints the ambient fog at dusk. The sun's directed glow is hidden.
    const daylight = smoothstep(-0.12, 0.28, height);
    const dusk = Math.exp(-height * height * 60) * 0.5;
    const fogBrightness = 0.035 + 0.965 * daylight;
    [0.95, 0.55, 0.35].forEach((c, i) => {
      const nightTint = 1 - [0.3, 0.15, 0][i] * (1 - daylight);
      sky[i] += 0.75 * srgbDecode(c * dusk * nightTint * fogBrightness);
    });
  }
  if (altitude) {
    // At 20 km the same clock light is visible over the lower horizon.
    const strength = smoothstep(-0.03, 0.3, height) ** 1.1 * authoredIntensity;
    const full = (1 - 0.96 ** 40) / (1 - 0.96) / 40;
    const glow = strength * full * shaftIntensity;
    [1, 0.55, 0.3].forEach((c, i) => { sky[i] += srgbDecode(c) * glow; });
  }
  return { ...test, play: !preview, steps: 14, expect: [{ x: 0.5, y: 0.48, rgb: encodeLinear8(sky), tol: 4 }],
    about: `Clock-driven ${fog ? 'height fog' : 'light shafts'} respect the ${altitude ? 'depressed' : 'ground'} sky horizon` };
}

function offscreenLightShafts(decay = 1) {
  const id = decay === 1 ? 'oracle-shafts-offscreen-edge' : 'oracle-shafts-offscreen-decay';
  const fov = 70, distance = 300, edge = 0.94, intensity = 0.65, wallLight = 0.04;
  const tanHalfFov = Math.tan(fov * Math.PI / 360);
  const boundary = (edge - 0.5) * 2 * distance * tanHalfFov;
  const grey = (value) => [value, value, value];
  const strip = (name, left, right, y) => mesh(name, 'cube', [(left + right) / 2, y, -distance - 0.5],
    [(right - left) / 100, 2.4, 0.01], grey(wallLight), { lit: false });
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov }),
    strip('Wall reaching beyond the upper right edge', boundary, 250, 122),
    strip('Wall ending inside the lower right edge', -250, boundary, -122),
    volume([fx('lightShafts', { u_sunAzimuth: 135, u_sunElevation: 0, u_followSun: 0,
      u_intensity: intensity, u_decay: decay, u_reach: 0.6 }, { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
  const sunX = 0.5 + 0.5 / tanHalfFov;
  const expect = [0.85, 0.925, 0.98].flatMap(x => {
    const travel = (sunX - x) * 0.6;
    const end = (1 - x) / travel;
    const wallStart = Math.max(0, (edge - x) / travel);
    // Both marches exit at x = 1. Each covers the opposite side of the wall edge.
    return [[0.25, 0, wallStart, x >= edge ? wallLight : 0], [0.75, wallStart, end, x < edge ? wallLight : 0]]
      .map(([y, start, stop, base]) => {
        const falloff = 1 - smoothstep(0, 1.2, Math.hypot(sunX - x, y - 0.5));
        const light = shaftWeight(start, stop, decay) * falloff * intensity;
        return { x, y, rgb: encodeLinear8(grey(base + light)), tol: 5 };
      });
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: 'Light shafts preserve the length and decay of the visible segment toward an off-screen sun' };
}

function lightShaftSourceOcclusion(occlusion) {
  const id = `oracle-shafts-source-${occlusion}`;
  const intensity = 0.65, panel = [0.03, 0.055, 0.08];
  const test = lightShafts({ id, ortho: false, sunElevation: 0, tint: [1, 1, 1], intensity, wall: false, decay: 1 });
  const translucent = occlusion === 'translucent';
  const open = occlusion === 'open';
  const material = { lit: false, ...(translucent ? { opaque: false, color: { r: 0, g: 0, b: 0, a: 0.5 } } : {}) };
  test.doc.entities.splice(1, 0, mesh('Ridge', 'cube', [0, open ? -70 : 0, -300], [2.5, 0.6, 0.02], panel, material));
  if (translucent) {
    test.doc.entities.at(-1).components[1].data.effects.unshift(fx('skyAtmosphere', {
      u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_moon: 0, u_stars: 0, u_followSun: 0,
    }));
  }
  const transmission = open ? 1 : translucent ? 0.5 : 0;
  // The sky rays stop several pixels before the ridge even though they point at the sun behind it.
  test.expect = [0.2, 0.32].flatMap(y => [0.25, 0.5, 0.75].map(x => {
    const light = transmission * intensity * (1 - smoothstep(0, 1.2, Math.hypot(x - 0.5, y - 0.5)));
    return { x, y, rgb: encodeLinear8([light, light, light]), tol: 3 };
  }));
  if (!open && !translucent) test.expect.push({ x: 0.5, y: 0.5, rgb: encodeLinear8(panel), tol: 2 });
  return { ...test, about: `Perspective light shafts respect the solar disc with ${occlusion} coverage` };
}

function lightShaftSubpixelSource(occlusion) {
  const id = `oracle-shafts-subpixel-source-${occlusion}`;
  const depth = 300, fov = 100, intensity = 0.8;
  const tangent = Math.tan(fov * Math.PI / 360);
  const pixel = 2 * tangent / SIZE;
  const corner = occlusion === 'corner';
  const pixelX = corner ? 0 : 0.5;
  const azimuth = Math.PI - Math.atan(pixel * pixelX);
  const sunHeight = corner ? 0.91 : occlusion === 'partial' ? 0.99 : 0.5;
  const elevation = Math.atan(pixel * sunHeight * -Math.cos(azimuth));
  const top = (occlusion === 'open' ? 0 : 1) * pixel * (depth - 1);
  const sun = { u_sunAzimuth: azimuth * 180 / Math.PI, u_sunElevation: elevation * 180 / Math.PI, u_followSun: 0 };
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, nearPlane: 1, farPlane: 1000 });
    view.components[0] = transform([0, 0, 0]);
    return [view,
      mesh('Ridge at the solar disc', 'cube', [0, top - 60, -depth], [9, 1.2, 0.02], [0.04, 0.05, 0.06], { lit: false }),
      volume([
        fx('skyAtmosphere', { ...sun, u_altitude: 0.1, u_sunSize: 0.2, u_intensity: 0,
          u_sunBrightness: 0, u_sunGlow: 0, u_clouds: 0, u_stars: 0, u_moon: 0 }),
        fx('lightShafts', { ...sun, u_intensity: intensity, u_decay: 1, u_reach: 0.6 },
          { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } }),
      ]),
    ];
  });
  const solarRadius = 0.265 * 0.2 * Math.PI / 180;
  const tangentY = Math.tan(elevation) / -Math.cos(azimuth);
  const clipW = Math.cos(elevation) * -Math.cos(azimuth);
  const verticalRadius = Math.hypot(1, tangentY) * Math.tan(solarRadius) / (clipW * pixel);
  const edge = clamp01((1 - sunHeight) / verticalRadius);
  const transmission = occlusion === 'blocked' ? 0 : occlusion === 'open' ? 1
    : 0.5 - (Math.asin(edge) + edge * Math.sqrt(1 - edge * edge)) / Math.PI;
  const expect = [0.25, 0.5, 0.75].map(x => {
    const y = 0.3;
    const distance = Math.hypot(x - (0.5 + pixelX / SIZE), y - (0.5 - sunHeight / SIZE));
    const light = transmission * intensity * (1 - smoothstep(0, 1.2, distance));
    return { x, y, rgb: encodeLinear8([light, light, light]), tol: 8 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: `Light shafts respect a subpixel sun near a ridge edge with ${occlusion} coverage` };
}

function lightShaftSourceAtFrameEdge(sunX = 0.998, suffix = '') {
  const id = `oracle-shafts-source-frame-edge${suffix}`;
  const fov = 70, depth = 300, elevation = 3, intensity = 0.7;
  const tanHalfFov = Math.tan(fov * Math.PI / 360);
  const yaw = Math.atan((sunX - 0.5) * 2 * tanHalfFov);
  const sunY = 0.5 - 0.5 * Math.tan(elevation * Math.PI / 180) / (Math.cos(yaw) * tanHalfFov);
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, nearPlane: 1, farPlane: 1000 }),
    mesh('Distant ridge', 'cube', [0, -120, -depth], [5.6, 1.5, 0.04], [0.025, 0.055, 0.08], { lit: false }),
    mesh('Ridge in front of the visible sun', 'cube', [230, -20, -depth + 6], [1.3, 1.3, 0.03], [0.035, 0.08, 0.11], { lit: false }),
    volume([fx('lightShafts', { u_sunAzimuth: 180 - yaw * 180 / Math.PI, u_sunElevation: elevation, u_followSun: 0,
      u_intensity: intensity, u_decay: 1, u_reach: 0.6 }, { u_sunColor: { r: 1, g: 0.84, b: 0.65, a: 1 } })]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
  // The edge is all ridge. Its coverage continues until the last part of
  // the projected disc exits, then fades toward an open-sky estimate.
  const el = elevation * Math.PI / 180;
  const direction = [Math.cos(el) * Math.sin(yaw), Math.sin(el), -Math.cos(el) * Math.cos(yaw)];
  const row = [1 / tanHalfFov, 0, Math.min(2 * sunX - 1, 1)];
  const component = row.reduce((sum, value, i) => sum + value * direction[i], 0);
  const extent = Math.hypot(...row.map((value, i) => value - component * direction[i]));
  const radius = 0.5 * Math.tan(0.265 * Math.PI / 180) * extent / -direction[2];
  const transmission = smoothstep(0, 1, (sunX - 1 - radius) / Math.max(radius * 0.7, 1 / SIZE));
  const expect = [[0.5, 0.18], [0.65, 0.27], [0.72, 0.25]].map(([x, y]) => {
    const falloff = 1 - smoothstep(0, 1.2, Math.hypot(sunX - x, sunY - y));
    return { x, y, rgb: encodeLinear8([1, 0.84, 0.65].map(c => srgbDecode(c) * intensity * falloff * transmission)), tol: 5 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: 'A ridge at the viewport edge still attenuates the shafts from the visible part of the sun' };
}

function lightShaftDiscAtRidge(above) {
  const id = `oracle-shafts-disc-ridge-${above ? 'above' : 'below'}`;
  const depth = 300, fov = 45, intensity = 0.8, sunSize = 5;
  const pixel = 2 * Math.tan(fov * Math.PI / 360) / SIZE;
  const ridgeY = 22 * pixel;
  const delta = above ? 0.22 : -0.22;
  const elevation = Math.atan(ridgeY + delta * pixel);
  const top = ridgeY * (depth - 1);
  const aim = { u_sunAzimuth: 180, u_sunElevation: elevation * 180 / Math.PI, u_followSun: 0 };
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, nearPlane: 1, farPlane: 1000 });
    view.components[0] = transform([0, 0, 0]);
    return [view,
      mesh('Ridge at the solar disc', 'cube', [0, top - 60, -depth], [9, 1.2, 0.02], [0.04, 0.05, 0.06], { lit: false }),
      volume([
        fx('skyAtmosphere', { ...aim, u_altitude: 0, u_sunSize: sunSize, u_intensity: 0, u_sunBrightness: 4,
          u_clouds: 0, u_stars: 0, u_moon: 0 }),
        fx('lightShafts', { ...aim, u_intensity: intensity, u_decay: 1, u_reach: 0.6 },
          { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } }),
      ]),
    ];
  });
  const radius = Math.tan(0.265 * sunSize * Math.PI / 180) / (pixel * Math.cos(elevation) ** 2);
  const edge = delta / radius;
  const transmission = 0.5 + (Math.asin(edge) + edge * Math.sqrt(1 - edge * edge)) / Math.PI;
  const sunY = 0.5 - (22 + delta) / SIZE;
  const expect = [0.25, 0.5, 0.75].map(x => {
    const y = 0.26;
    const distance = Math.hypot(x - 0.5, y - sunY);
    const light = transmission * intensity * (1 - smoothstep(0, 1.2, distance));
    return { x, y, rgb: encodeLinear8([light, light, light]), tol: 7 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: 'A disc spanning several pixels stays near half visible on both sides of a ridge edge' };
}

function lightShaftTangentDisc(partial = false, sunSize = 3.6) {
  const large = sunSize > 4;
  const pose = partial ? 'partial' : large ? 'large-blocked' : 'blocked';
  const id = `oracle-shafts-tangent-disc-${pose}`;
  const depth = 300, fov = 50, intensity = 2.4;
  const pixel = 2 * Math.tan(fov * Math.PI / 360) / SIZE;
  const ridge = 64 * pixel;
  const solarAngle = 0.265 * sunSize * Math.PI / 180;
  const elevation = Math.atan(ridge) - solarAngle + (partial ? 0.23 * solarAngle : -0.02 * pixel);
  const aim = { u_sunAzimuth: 180, u_sunElevation: elevation * 180 / Math.PI, u_followSun: 0 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, projectionType: 0, fov, nearPlane: 1, farPlane: 1000 });
    view.components[0] = transform([0, 0, 0]);
    return [view,
      mesh('Ridge covering the solar disc', 'cube', [0, ridge * (depth - 1) - 75, -depth], [9, 1.5, 0.02],
        [0.022, 0.04, 0.065], { lit: false }),
      volume([
        fx('skyAtmosphere', { ...aim, u_altitude: 0.1, u_sunSize: sunSize, u_intensity: 0,
          u_sunBrightness: 0, u_sunGlow: 0, u_clouds: 0, u_stars: 0, u_moon: 0 }),
        fx('lightShafts', { ...aim, u_intensity: intensity, u_decay: 1, u_reach: 0.6 },
          { u_sunColor: { r: 1, g: 0.76, b: 0.48, a: 1 } }),
      ]),
    ];
  });
  const radius = Math.tan(solarAngle) / Math.cos(elevation) ** 2;
  const cut = Math.min(1, (ridge - Math.tan(elevation)) / radius);
  const visible = 0.5 - (Math.asin(cut) + cut * Math.sqrt(1 - cut * cut)) / Math.PI;
  const sunY = 0.5 - Math.tan(elevation) / (pixel * SIZE);
  const expect = [48, 128, 207].map(x => {
    const y = 25;
    const distance = Math.hypot((x + 0.5) / SIZE - 0.5, (y + 0.5) / SIZE - sunY);
    const light = visible * intensity * (1 - smoothstep(0, 1.2, distance));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8([1, 0.76, 0.48].map(c => srgbDecode(c) * light)), tol: large ? 1 : 3 };
  });
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, expect,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { renderScale: large ? 1 : 0.75, skipEffects: [] } } },
    about: partial ? 'A visible solar cap emits shafts in proportion to its area' : 'Open sky beside a fully covered solar disc cannot seed shafts' };
}

function lightShaftSilhouette(mode = 'surface') {
  const translucent = mode === 'translucent';
  const design = mode === 'design';
  const id = translucent ? 'oracle-shafts-translucent-silhouette'
    : design ? 'oracle-shafts-multisample-silhouette-upscaled' : 'oracle-shafts-multisample-silhouette';
  const intensity = 0.4;
  const doc = scene(id, () => [
    camera(design ? { orthoSize: 80 } : {}),
    // The black panel begins and ends exactly through the middle of two render pixel columns.
    mesh('Ridge silhouette', 'cube', [design ? -10 : -12.109375, 0, 0], [design ? 0.59 : 0.75, 0.1, 2], [0, 0, 0], translucent
      ? { lit: false, opaque: false, color: { r: 0, g: 0, b: 0, a: 0.5 } }
      : { lit: false }),
    volume([
      fx('skyAtmosphere', { u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_moon: 0, u_stars: 0,
        u_followSun: 0, u_sunElevation: 65 }),
      fx('lightShafts', { u_sunElevation: -90, u_followSun: 0, u_intensity: intensity, u_decay: 1 },
        { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } }),
    ]),
  ]);
  // Along this orthographic sun direction, every tap is at the same pixel.
  if (design) {
    // The 160-wide scene resolves half coverage at columns 40 and 99. The panel is constant along Y,
    // so the presentation filter reduces to a one-dimensional, clamped Catmull–Rom interpolation.
    const openness = column => column < 40 || column > 99 ? 1 : column === 40 || column === 99 ? 0.5 : 0;
    const expect = [62, 63, 64, 65, 66, 67, 156, 157, 158, 159, 160, 161].map(x => {
      const texel = (x + 0.5) * 160 / SIZE - 0.5;
      const left = Math.floor(texel), t = texel - left;
      const before = openness(left - 1), a = openness(left), b = openness(left + 1), after = openness(left + 2);
      const cubic = a + 0.5 * t * ((b - before) + t * (2 * before - 5 * a + 4 * b - after
        + t * (3 * a - 3 * b + after - before)));
      const light = intensity * Math.max(Math.min(a, b), Math.min(Math.max(a, b), cubic));
      return { x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8([light, light, light]), tol: 3 };
    });
    return { id, doc, colorSpace: 'linear', msaa: 4, renderResolution: 1, expect,
      about: 'Design-resolution presentation filters resolved light shafts during non-integer scaling' };
  }
  const taps = translucent ? [[60, 1], [70, 0.5], [120, 0.5], [150, 0.5], [170, 1]]
    : [[63, 1], [64, 0.5], [65, 0], [159, 0], [160, 0.5], [161, 1]];
  const expect = taps.map(([x, open]) => ({
    x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8([intensity * open, intensity * open, intensity * open]), tol: 3,
  }));
  return { id, doc, colorSpace: 'linear', msaa: translucent ? 1 : 4, expect,
    about: translucent ? 'A translucent panel attenuates light shafts on a single-sample target'
      : 'A half-covered ridge edge blocks half the light of a screen-space shaft' };
}

function lightShaftTransparentCamera(transparent) {
  const id = `oracle-shafts-mixed-coverage-${transparent ? 'transparent' : 'opaque'}`;
  const intensity = 0.4;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    view.components[0] = transform([0, 0, 400]);
    return [
      view,
      entity('Scene background', [transform([0, 0, 0]), { type: 'Canvas', data: {
        designResolution: { x: SIZE, y: SIZE }, backgroundColor: { r: 0, g: 0, b: 0, a: transparent ? 0 : 1 },
      } }]),
      mesh('Opaque 3D ridge', 'cube', [-55, 0, 0], [0.34, 1.6, 0.1], [0, 0, 0], { lit: false }),
      entity('Translucent 2D foreground', [
        transform([34, 0, 8]),
        { type: 'Sprite', data: {
          size: { x: 58, y: 160 }, pivot: { x: 0.5, y: 0.5 }, color: { r: 0, g: 0, b: 0, a: 0.5 },
        } },
      ]),
      volume([fx('lightShafts', { u_sunAzimuth: 180, u_sunElevation: 0, u_followSun: 0, u_intensity: intensity, u_decay: 1 },
        { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } })]),
    ];
  });
  const expect = [[0.225, 0], [0.44, 1], [0.67, transparent ? 0.5 : 1], [0.92, 1]]
    .map(([x, openness]) => {
      const value = intensity * openness;
      return { x, y: 0.5, rgb: encodeLinear8([value, value, value]), tol: 4 };
    });
  return { id, doc, colorSpace: 'linear', msaa: 1, expect,
    about: transparent ? 'Coverage from both the sprite and the mesh attenuates light shafts without a sky effect'
      : 'An opaque clear preserves depth-only shaft occlusion without a sky effect' };
}

function lightShaftDepthOnlyOverlay() {
  const id = 'oracle-shafts-depth-only-camera-overlay';
  const intensity = 0.4;
  const doc = scene(id, () => {
    const sceneView = camera({ clearFlags: 3, cullingMask: 1 });
    sceneView.components[0] = transform([0, 0, 900]);
    const overlay = camera({ clearFlags: 2, cullingMask: 2, priority: 1 });
    overlay.name = 'Depth-only foreground camera';
    overlay.components[0] = transform([0, 0, 400]);
    return [
      sceneView, overlay,
      mesh('Blue reference behind the overlay', 'cube', [0, -88, 0], [2, 0.14, 0.1], [0, 0, 1], { lit: false }),
      mesh('Opaque foreground', 'cube', [-55, 0, 0], [0.34, 1.6, 0.1], [0, 0, 0], { layer: 1, lit: false }),
      entity('Translucent foreground sprite', [transform([34, 0, 8]), { type: 'Sprite', data: {
        layer: 1, size: { x: 58, y: 160 }, pivot: { x: 0.5, y: 0.5 }, color: { r: 0, g: 0, b: 0, a: 0.5 },
      } }]),
    ];
  });
  const expect = [[0.225, 0], [0.44, 1], [0.67, 0.5], [0.92, 1]].map(([x, openness]) => {
    const value = intensity * openness;
    return { x, y: 0.5, rgb: encodeLinear8([value, value, value]), tol: 4 };
  });
  expect.push({ x: 0.5, y: 0.94, rgb: [170, 170, 255], tol: 4 });
  const cameraPass = {
    camera: doc.entities[1].id, effect: 'lightShafts',
    uniforms: { u_sunAzimuth: 180, u_sunElevation: 0, u_followSun: 0, u_intensity: intensity, u_decay: 1 },
    colors: { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } },
  };
  return { id, doc, cameraPass, colorSpace: 'linear', msaa: 1, expect,
    about: 'A depth-only foreground camera keeps the earlier camera’s colour and attenuates its own shafts through a translucent sprite' };
}

function splitCameraLinearOverlay(neutral = false) {
  const id = neutral ? 'oracle-split-camera-linear-overlay-neutral' : 'oracle-split-camera-linear-overlay';
  const doc = scene(id, () => {
    const base = camera({ clearFlags: 3, cullingMask: 1 });
    base.components[0] = transform([0, 0, 900]);
    const overlay = camera({ clearFlags: 2, cullingMask: 2, priority: 1,
      viewport: { x: 0.5, y: 0, z: 0.5, w: 1 } });
    overlay.name = 'Right half depth-only camera';
    overlay.components[0] = transform([0, 0, 400]);
    return [
      base, overlay,
      mesh('Blue backdrop', 'cube', [0, 0, -120], [5.2, 2.6, 0.1], [0, 0, 1], { lit: false }),
      mesh('Distant slope', 'cube', [94, -52, 0], [3.4, 0.8, 0.1], [0, 0.4, 0.1], { lit: false }),
      mesh('Foreground ridge', 'cone', [162, -30, 20], [1.3, 1.6, 0.7], [0, 0.2, 0.3], { lit: false }),
      entity('Translucent red foreground', [transform([0, 0, 10]), { type: 'Sprite', data: {
        layer: 1, size: { x: 116, y: 176 }, pivot: { x: 0.5, y: 0.5 }, color: { r: 1, g: 0, b: 0, a: 0.5 },
      } }]),
    ];
  });
  const output = rgb => encodeLinear8(neutral ? pbrNeutral(rgb) : rgb);
  return { id, doc, width: SIZE * 2, height: SIZE, colorSpace: 'linear',
    ...(neutral ? { outputTransform: 'neutral', msaa: 4 } : {}), expect: [
    { x: 0.25, y: 0.25, rgb: output([0, 0, 1]), tol: 2 },
    { x: 0.55, y: 0.25, rgb: output([0, 0, 1]), tol: 2 },
    { x: 0.75, y: 0.25, rgb: output([0.5, 0, 0.5]), tol: 3 },
    { x: 0.68, y: 0.75, rgb: output([0.5, 0.2, 0.05]), tol: 3 },
    { x: 0.95, y: 0.25, rgb: output([0, 0, 1]), tol: 2 },
  ], about: 'A depth-only split camera blends its translucent foreground in linear light within its own view' };
}

function impostorView(neutral = false) {
  const id = neutral ? 'oracle-impostor-view-neutral' : 'oracle-impostor-view';
  const doc = scene(id, () => {
    const eye = camera({ cullingMask: 1 });
    eye.components[0] = transform([0, 0, 900]);
    const box = x => mesh(x < 0 ? 'Mesh' : 'Card', 'cube', [x, 0, 0], [0.8, 0.8, 0.8], [1, 0.5, 0.2]);
    const card = box(55);
    card.components.push({ type: 'Impostor', data: { frames: 3, resolution: 768, screenSize: 1, enabled: true } });
    return [eye, box(-55), card, sun(sunAim(0, 0), 2), ambient(0.05)];
  });
  // The +Z frame is in the bottom row. Its lit face should match the real
  // mesh on the left. Require 12 cube triangles and 2 card triangles to rule out a mesh fallback.
  // The red and green channels exceed 1 before display. Neutral maps them
  // to distinct values, exposing any clamp when the picture was baked.
  const rgb = neutral ? [251, 194, 147] : [255, 255, 175];
  const expect = [0.225, 0.775].flatMap(x => [0.35, 0.5, 0.65].map(y =>
    ({ x, y, rgb, tol: 4 })));
  const output = neutral ? { outputTransform: 'neutral' } : {};
  expect.push({ x: 0.55, y: 0.5, rgb: [0, 0, 0], tol: 1 });
  return { id, doc, ...output, size: 512, play: true, steps: 12, colorSpace: 'linear', msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, counters: { 'render.triangles': 14 }, expect,
    about: 'A baked impostor samples the front view and matches the original mesh in linear light' };
}

function impostorScale() {
  const id = 'oracle-impostor-scale';
  const doc = scene(id, () => {
    const eye = camera({ cullingMask: 1 });
    eye.components[0] = transform([0, 0, 900]);
    const box = (x, y) => {
      const item = mesh(x < 0 ? 'Mesh' : 'Card', 'cube', [x, y, 0], [0.28, 0.8, 0.4], [0.3, 0.85, 0.65], { lit: false });
      if (y < 0) item.components[0].data.rotation = axisAngle([0, 0, 1], 90);
      if (x > 0) item.components.push({ type: 'Impostor', data: { frames: 3, resolution: 768, screenSize: 1, enabled: true } });
      return item;
    };
    return [eye, box(-50, 50), box(50, 50), box(-50, -50), box(50, -50)];
  });
  // The boxes cover 28 by 80 world units in a 200-unit view. Probe the
  // long ends and empty side margins of each, then swap axes for the turn.
  const colour = encodeLinear8([0.3, 0.85, 0.65]);
  const expect = [0.25, 0.75].flatMap(x => [0.25, 0.75].flatMap(y =>
    [[0, 0], [0.06, 0], [-0.06, 0], [0, 0.18], [0, -0.18], [0.08, 0], [-0.08, 0], [0, 0.21], [0, -0.21]]
      .map(([u, v]) => ({ x: x + (y < 0.5 ? u : v), y: y + (y < 0.5 ? v : u),
        rgb: Math.abs(u) < 0.07 && Math.abs(v) < 0.2 ? colour : [0, 0, 0], tol: 2 }))));
  return { id, doc, size: 512, play: true, steps: 12, colorSpace: 'linear', msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, counters: { 'render.triangles': 28 }, expect,
    about: 'Nonuniformly scaled impostors keep their original proportions before and after a quarter turn' };
}

function impostorAlpha() {
  const id = 'oracle-impostor-alpha';
  const doc = scene(id, () => {
    const eye = camera({ cullingMask: 1 });
    eye.components[0] = transform([0, 0, 900]);
    const box = x => mesh(x < 0 ? 'Mesh' : 'Card', 'cube', [x, 0, 0], [0.8, 0.8, 0.8], [1, 0, 0], {
      lit: false, opaque: false, color: { r: 1, g: 0, b: 0, a: 0.4 },
    });
    const card = box(55);
    card.components.push({ type: 'Impostor', data: { frames: 3, resolution: 768, screenSize: 1, enabled: true } });
    return [eye, box(-55), card, mesh('Blue upper half', 'cube', [0, 50, -200], [2.5, 1, 0.1], [0, 0, 1], { lit: false })];
  });
  // One front face over blue and over black. The atlas contains 0.4 red,
  // so the card must preserve that value while attenuating the background.
  const expect = [0.225, 0.775].flatMap(x => [
    { x, y: 0.4, rgb: encodeLinear8([0.4, 0, 0.6]), tol: 2 },
    { x, y: 0.6, rgb: encodeLinear8([0.4, 0, 0]), tol: 2 },
  ]);
  expect.push({ x: 0.55, y: 0.4, rgb: [0, 0, 255], tol: 1 });
  return { id, doc, size: 512, play: true, steps: 12, colorSpace: 'linear', msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, counters: { 'render.triangles': 26 }, expect,
    about: 'A translucent impostor contributes its baked colour once over both blue and black' };
}

function impostorFog() {
  const id = 'oracle-impostor-fog';
  const doc = scene(id, () => {
    const eye = camera({ cullingMask: 1 });
    eye.components[0] = transform([0, 0, 900]);
    const box = x => mesh(x < 0 ? 'Mesh' : 'Card', 'cube', [x, 0, 0], [0.8, 0.8, 0.8], [1, 0, 0], { lit: false });
    const card = box(55);
    card.components.push({ type: 'Impostor', data: { frames: 3, resolution: 768, screenSize: 1, enabled: true } });
    return [eye, box(-55), card, volume([fx('heightFog', {
      u_density: 0.001, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0,
    }, { u_fogColor: { r: 0, g: 0, b: 1, a: 1 } })])];
  });
  // The near face of the cube is 40 units ahead of the card through its
  // centre. Both surfaces attenuate red in blue fog at their own distance.
  const fogged = distance => {
    const transmission = Math.exp(-0.001 * distance);
    return encodeLinear8([transmission, 0, 1 - transmission]);
  };
  // Pixel 294 samples the filtered left edge of the card. The empty parts
  // inside the card's bounding square should leave the background untouched.
  const expect = [0.35, 0.5, 0.65].flatMap(y => [
    { x: 0.225, y, rgb: fogged(860), tol: 2 },
    { x: 0.775, y, rgb: fogged(900), tol: 2 },
    { x: 294 / 511, y, rgb: fogged(900), tol: 2 },
    { x: 0.55, y, rgb: [0, 0, 0], tol: 1 },
  ]);
  return { id, doc, size: 512, play: true, steps: 12, colorSpace: 'linear', msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, counters: { 'render.triangles': 14 }, expect,
    about: 'Opaque impostors write fog depth only inside their silhouette and retain colour at filtered edges' };
}

function fractionalCameraGrid() {
  const id = 'oracle-fractional-camera-grid';
  const doc = scene(id, () => {
    const base = camera({ clearFlags: 3, cullingMask: 1 });
    base.components[0] = transform([0, 0, 900]);
    const views = [];
    for (const y of [0.4, 0.7]) for (const x of [0.4, 0.7]) {
      const view = camera({ clearFlags: 2, cullingMask: 2, priority: views.length + 1,
        viewport: { x, y, z: 0.3, w: 0.3 } });
      view.name = 'Inset ' + views.length;
      view.components[0] = transform([0, 0, 400]);
      views.push(view);
    }
    return [base, ...views,
      mesh('Blue backdrop', 'cube', [0, 0, -120], [3, 3, 0.1], [0, 0, 1], { lit: false }),
      entity('Translucent panel', [transform([0, 0, 10]), { type: 'Sprite', data: {
        layer: 1, size: { x: 240, y: 240 }, pivot: { x: 0.5, y: 0.5 }, color: { r: 1, g: 0, b: 0, a: 0.5 },
      } }]),
    ];
  });
  // 70% of 255 is exactly 178.5. Rounding the stored origin and size to
  // float32 can put one side of a shared edge just below the tie.
  const expect = [101, 102, 177, 178, 179, 180, 254].flatMap(x =>
    [0, 75, 76, 77, 78, 152, 153].map(y => ({ x: x / 254, y: y / 254, tol: 3,
      rgb: encodeLinear8(x >= 102 && y < 153 ? [0.5, 0, 0.5] : [0, 0, 1]) })));
  return { id, doc, width: 255, height: 255, colorSpace: 'linear', msaa: 1, expect,
    about: 'Four adjacent fractional cameras blend the foreground exactly once at both half-pixel boundaries' };
}

function adjacentScissorMasks() {
  const id = 'oracle-scaled-adjacent-scissors';
  const { doc, width, height } = splitCameraScissorMask();
  doc.name = id;
  const [, , , mask, panel] = doc.entities;
  // In the half-size inset the edges are at 16.4, 31.8, 40.4 and 48 pixels.
  // Rounding widths separately leaves a gap at the first join and double coverage at the second.
  const edges = [-31.2, -0.4, 16.8, 32];
  for (let i = 0; i < edges.length - 1; ++i) {
    const window = i ? structuredClone(mask) : mask;
    if (i) {
      const child = structuredClone(panel);
      window.id = doc.entities.length;
      child.id = window.id + 1;
      window.children = [child.id];
      child.parent = window.id;
      doc.entities.push(window, child);
    }
    window.name = 'Window ' + i;
    window.components[0] = transform([(edges[i] + edges[i + 1]) / 2, 0, 16]);
    window.components[1].data.size.x = edges[i + 1] - edges[i];
    window.components[2].data.softness = { x: 0, y: 12 };
  }
  const expect = [159, 160, 189, 190, 191, 192, 207, 208, 209, 210, 223, 224].flatMap(x =>
    [71, 72, 76, 96, 118, 120].map(y => {
      // Each pair of rows samples the same internal pixel centre. Fade only the vertical edges.
      const centre = 2 * Math.floor(y / 2) + 1;
      const alpha = x >= 160 && x < 224 ? 0.5 * clamp01(Math.min(centre - 72, 120 - centre) / 12) : 0;
      return { x: x / (width - 1), y: y / (height - 1), rgb: encodeLinear8([alpha, 0, 1 - alpha]), tol: 3 };
    }));
  return { id, doc, width, height, colorSpace: 'linear', msaa: 1, expect,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { renderScale: 0.5, msaaSamples: 1 } } },
    about: 'Adjacent fractional scissor masks cover each pixel once across translucent panels and soft edges' };
}

function splitCameraScissorMask() {
  const id = 'oracle-split-camera-scissor-mask';
  const doc = scene(id, () => {
    const base = camera({ clearFlags: 3, cullingMask: 1 });
    base.components[0] = transform([0, 0, 400]);
    const overlay = camera({ clearFlags: 2, cullingMask: 2, priority: 1, orthoSize: 48,
      viewport: { x: 0.5, y: 0.25, z: 0.5, w: 0.5 } });
    overlay.name = 'Inset depth-only camera';
    overlay.components[0] = transform([0, 0, 400]);
    const mask = entity('Centred scissor window', [transform([0, 0, 16]),
      { type: 'ContentRect', data: { size: { x: 64, y: 48 }, pivot: { x: 0.5, y: 0.5 } } },
      { type: 'UIMask', data: { enabled: true, mode: 0 } },
    ]);
    const clipped = entity('Translucent red panel', [transform([0, 0, 0]), { type: 'Sprite', data: {
      size: { x: 120, y: 88 }, pivot: { x: 0.5, y: 0.5 }, layer: 1, enabled: true, color: { r: 1, g: 0, b: 0, a: 0.5 },
    } }]);
    // A visible overlay reference that stays outside the mask.
    const reference = entity('White inset marker', [transform([-51, 32, 16]), { type: 'Sprite', data: {
      size: { x: 8, y: 8 }, pivot: { x: 0.5, y: 0.5 }, layer: 1, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 },
    } }]);
    mask.children.push(clipped.id);
    clipped.parent = mask.id;
    return [base, overlay, mesh('Blue backdrop', 'cube', [0, 0, -120], [4, 3, 0.1], [0, 0, 1], { lit: false }),
      mask, clipped, reference];
  });
  const width = 256, height = 192;
  const probes = [[141, 64, [1, 1, 1]], [159, 96, [0, 0, 1]], [192, 96, [0.5, 0, 0.5]],
    [222, 96, [0.5, 0, 0.5]], [225, 96, [0, 0, 1]], [192, 70, [0, 0, 1]], [192, 124, [0, 0, 1]]];
  const expect = probes.map(([x, y, rgb]) => ({ x: x / (width - 1), y: y / (height - 1), rgb: encodeLinear8(rgb), tol: 3 }));
  return { id, doc, width, height, colorSpace: 'linear', msaa: 1, expect,
    about: 'A scissor mask clips a depth-only inset camera in its scene capture before linear compositing' };
}

function flareEdge() {
  const id = 'oracle-lens-flare-edge';
  const doc = scene(id, () => [
    camera(), mesh('Left highlight', 'cube', [-95, 0, 0], [0.22, 0.1, 2], [1, 1, 1], { lit: false }),
    ...[-52, 52].map(z => mesh(`Right highlight ${z}`, 'cube', [95, 0, z], [0.22, 0.1, 0.16], [1, 1, 1], { lit: false })),
    volume([fx('lensFlare', { u_threshold: 0.5, u_intensity: 1, u_ghosts: 5, u_dispersal: 0.9, u_haloWidth: 0, u_chromatic: 0 },
      { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  // At x = 0.23 the fourth ghost samples the highlight at 0.041. At x = 0.7 the
  // fifth ghost samples x = 1.02, beyond the frame. Wrapping would sample the same highlight.
  const valid = 0.5 * (1 - 0.459 / Math.SQRT1_2) ** 3;
  return { id, doc, colorSpace: 'linear', expect: [
    { x: 0.23, y: 0.5, rgb: encodeLinear8([valid, valid, valid]), tol: 6 },
    { x: 0.7, y: 0.5, rgb: [0, 0, 0], tol: 2 },
    // At this row clamping the out-of-frame sample would also pick up a highlight.
    { x: 0.7, y: 0.4, rgb: [0, 0, 0], tol: 2 },
  ], about: 'Lens ghosts leave the frame without wrapping to highlights across the opposite edge' };
}

function flareBorderFilter() {
  const id = 'oracle-lens-flare-border-filter';
  const doc = scene(id, () => [
    camera(),
    mesh('Clipped HDR window', 'cube', [-100, 10, 0], [0.1, 0.01, 0.88], [18, 10, 3], { lit: false }),
    ...Array.from({ length: 8 }, (_, i) =>
      mesh(`Ridge ${i}`, 'cube', [0, -10, -90 + 24 * i], [2.2, 0.01, 0.24], [0.025, 0.045, 0.07], { lit: false })),
    volume([fx('lensFlare', { u_threshold: 1, u_intensity: 1.5, u_ghosts: 5, u_dispersal: 0.9, u_haloWidth: 0, u_chromatic: 0 },
      { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  return { id, doc, width: 257, height: 257, colorSpace: 'linear', expect: [
    // Just outside the ghost, the source contributes nothing. Across its left
    // edge, the bilinear footprint covers progressively more of the bright source.
    { x: 76 / 256, y: 0.5, rgb: [44, 60, 75], tol: 3 },
    { x: 78 / 256, y: 0.5, rgb: [148, 122, 95], tol: 5 },
    { x: 79 / 256, y: 0.5, rgb: [184, 148, 107], tol: 5 },
    // Inside the ghost, at least what its edge reached (taken again after the output transform kept its silhouettes; it had dipped below).
    { x: 81 / 256, y: 0.5, rgb: [191, 154, 109], tol: 5 },
  ], about: 'A bright source cut by the camera edge falls smoothly to black in reflected ghosts' };
}

function flareHalo(width, height, weight = 1) {
  const id = weight < 1 ? 'oracle-lens-flare-volume-fade' : `oracle-lens-flare-halo-${width > height ? 'wide' : 'tall'}`;
  const radius = 0.32, shortSide = Math.min(width, height);
  const tint = weight < 1 ? { r: 0.25, g: 0.5, b: 1, a: 1 } : { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [
    camera(), mesh('Central highlight', 'cube', [0, 0, 0], [0.12, 0.1, 0.12], [1, 1, 1], { lit: false }),
    volume([fx('lensFlare', { u_threshold: 0.5, u_intensity: 0.5, u_ghosts: 1, u_haloWidth: radius, u_chromatic: 0 },
      { u_tint: tint })]),
  ]);
  if (weight < 1) {
    // The camera is 50 units beyond the top of the box, in the middle of its fade.
    Object.assign(doc.entities.at(-1).components[1].data, {
      isGlobal: false, shape: 'box', size: { x: 1, y: 350, z: 1 }, blendDistance: 100,
    });
  }
  // Only the shifted halo samples the central highlight. Its strength there is
  // (1 - threshold) × halo gain 2 × intensity. Both axes use the same pixel radius.
  const lit = encodeLinear8([tint.r, tint.g, tint.b].map(channel => 0.5 * weight * channel));
  return { id, doc, width, height, colorSpace: 'linear', expect: [
    { x: 0.5 + radius * shortSide / width, y: 0.5, rgb: lit, tol: 7 },
    { x: 0.5, y: 0.5 + radius * shortSide / height, rgb: lit, tol: 7 },
    { x: width > height ? 0.5 + radius : 0.5, y: height > width ? 0.5 + radius : 0.5, rgb: [0, 0, 0], tol: 2 },
  ], about: weight < 1 ? 'A partially weighted lens flare preserves the authored radius and tint'
    : 'The lens halo has equal horizontal and vertical radii in pixels on a rectangular viewport' };
}

function flareGhostOverlap() {
  const id = 'oracle-lens-flare-ghost-overlap';
  const doc = scene(id, () => [
    camera(), mesh('Left highlight', 'cube', [-95, 0, 0], [0.22, 0.1, 2], [1, 1, 1], { lit: false }),
    volume([fx('lensFlare', { u_threshold: 0.5, u_intensity: 1, u_ghosts: 3, u_dispersal: 0.9, u_haloWidth: 0, u_chromatic: 0 },
      { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
    volume([fx('lensFlare', { u_ghosts: 4 })]),
  ]);
  Object.assign(doc.entities.at(-1).components[1].data, { priority: 1, weight: 0.5 });
  // Only the fourth ghost reaches this pixel. At half weight it contributes half its full intensity.
  const ghost = 0.25 * (1 - 0.459 / Math.SQRT1_2) ** 3;
  return { id, doc, colorSpace: 'linear', expect: [
    { x: 0.23, y: 0.5, rgb: encodeLinear8([ghost, ghost, ghost]), tol: 5 },
  ], about: 'Overlapping flare volumes fade the additional ghost instead of switching it on in one frame' };
}

function flareExpandedGhost(dispersal) {
  const id = dispersal === 0.5 ? 'oracle-lens-flare-collapsed-ghost' : 'oracle-lens-flare-expanded-ghost';
  const doc = scene(id, () => [
    camera(),
    mesh('Dark ground', 'cube', [0, -4, 0], [2, 0.02, 2], [0.04, 0.04, 0.04], { lit: false }),
    mesh('Distant ridge', 'cube', [80, -2, 0], [0.16, 0.02, 0.7], [0.06, 0.06, 0.06], { lit: false }),
    mesh('Central highlight', 'cube', [0, 0, 0], [0.20, 0.02, 0.20], [4, 4, 4], { lit: false }),
    volume([fx('lensFlare', {
      u_threshold: 0.5, u_intensity: 1, u_ghosts: 3, u_dispersal: dispersal, u_haloWidth: 0, u_chromatic: 0,
    }, { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  // The third ghost alone samples the highlight here. As its source footprint
  // shrinks, the same light is spread over a larger area of the output.
  const scale = 1 - 2 * dispersal;
  const expect = [[0.8, 0.04], [0.9, 0.06]].map(([x, surface]) => {
    const attenuation = (1 - (x - 0.5) * scale / Math.SQRT1_2) ** 3;
    const light = surface + (4 - 0.5) * attenuation * scale ** 2;
    return { x, y: 0.5, rgb: encodeLinear8([light, light, light]), tol: 2 };
  });
  return { id, doc, colorSpace: 'linear', expect, about: 'A central HDR highlight keeps its lens ghost from bleaching a distant ridge' };
}

function flareHDRRange(intensity) {
  const id = intensity > 2 ? 'oracle-lens-flare-hdr-gather' : 'oracle-lens-flare-hdr-composite';
  const peak = 65504, threshold = 0.8, compression = 4;
  const ratios = [1, 0.125, 0.0625];
  const doc = scene(id, () => [
    camera(),
    mesh('HDR sky', 'cube', [0, 0, 0], [2, 0.1, 2], ratios.map(c => c * peak * 0.5), { lit: false }),
    volume([
      fx('lensFlare', { u_threshold: 0, u_intensity: intensity, u_ghosts: 1, u_haloWidth: 0, u_chromatic: 0 },
        { u_tint: { r: 1, g: 1, b: 1, a: 1 } }),
      fx('highlightCompression', { u_threshold: threshold, u_intensity: compression }),
    ]),
  ]);
  const rgb = encodeLinear8(highlightCompression(ratios.map(c => c * peak), compression, threshold));
  // The sky fills the view, so one colour (within the flare's slight falloff) is the answer.
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 2 }], uniform: true, count: [{ rgb, tol: 4, atLeast: SIZE * SIZE }],
    about: intensity > 2 ? 'The intermediate flare texture keeps the hue of intense light'
      : 'A representable flare and scene colour keep their hue when their sum exceeds the HDR range' };
}

function flareTintedHighlight() {
  const id = 'oracle-lens-flare-tinted-highlight';
  const peak = 2.4, threshold = 1.2, intensity = 0.55;
  const warm = [1, 0.5, 0.25];
  const doc = scene(id, () => [
    camera(),
    mesh('Twilight backdrop', 'cube', [0, -8, 0], [2, 0.01, 2], [0.045, 0.069, 0.10], { lit: false }),
    mesh('Distant ridge in shadow', 'cube', [-9, -5, 64], [0.94, 0.01, 0.96], [0.035, 0.035, 0.035], { lit: false }),
    mesh('Distant ridge in light', 'cube', [72, -5, 64], [0.68, 0.01, 0.96], [0.075, 0.075, 0.075], { lit: false }),
    mesh('Warm HDR source', 'sphere', [-38, 0, -41], [0.34, 0.012, 0.34], warm.map(v => v * peak), { lit: false }),
    mesh('White HDR source', 'sphere', [42, 0, -46], [0.22, 0.012, 0.22], [peak, peak, peak], { lit: false }),
    volume([fx('lensFlare', { u_threshold: threshold, u_intensity: intensity, u_ghosts: 1, u_haloWidth: 0, u_chromatic: 0 },
      { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  const expect = [[32, 41, 0.035, warm], [44, 41, 0.075, warm], [-42, 46, 0.035, [1, 1, 1]]].map(([x, z, surface, tint]) => {
    const sample = probe(x, z);
    const edge = 1 - Math.hypot(...sample.at) / (200 * Math.SQRT1_2);
    const luma = [0.2126, 0.7152, 0.0722];
    const gain = dot(tint.map(channel => Math.max(channel * peak - threshold, 0)), luma) / dot(tint, luma);
    const rgb = encodeLinear8(tint.map(channel => surface + channel * gain * intensity * edge ** 3));
    return { ...sample, rgb, tol: 4 };
  });
  return { id, doc, colorSpace: 'linear', expect, about: 'The flare threshold preserves the source hue over dark and light slopes' };
}

function flareThinHighlights(size = SIZE) {
  const id = `oracle-lens-flare-thin-highlights${size === SIZE ? '' : '-odd'}`;
  const grey = value => [value, value, value];
  const strip = (name, x, z, light) => mesh(name, 'cube', [x + 0.5 - size / 2, 0, z],
    [0.01, 0.01, 0.22], grey(light), { lit: false });
  const doc = scene(id, () => [
    camera({ orthoSize: size / 2 }),
    mesh('Dark ground', 'cube', [0, -4, 0], [3, 0.01, 3], grey(0.01), { lit: false }),
    strip('Above-threshold light', 80, -42, 1.6),
    strip('Below-threshold light', 156, -42, 0.8),
    volume([fx('lensFlare', { u_threshold: 1.2, u_intensity: 3, u_ghosts: 1, u_haloWidth: 0, u_chromatic: 0 },
      { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  const half = Math.floor(size / 2), span = size / half;
  const source = cell => 0.4 * Math.max(0, Math.min((cell + 1) * span, 81) - Math.max(cell * span, 80)) / span;
  const filter = x => {
    const cell = Math.floor(x), fraction = x - cell;
    return source(cell) * (1 - fraction) + source(cell + 1) * fraction;
  };
  const ghost = (x, y) => {
    const mirror = half - 1 - x;
    // At the middle of the strip, all of the vertical taps see the same value.
    const filtered = 0.7 * source(mirror) + 0.15 * (filter(mirror - 2 / span) + filter(mirror + 2 / span));
    const edge = 1 - Math.hypot(x + 0.5 - half / 2, y + 0.5 - half / 2) / (half * Math.SQRT1_2);
    return filtered * edge ** 3 * 3;
  };
  const x = size - 81, y = Math.round((0.5 + 42 / size) * (size - 1));
  const halfX = (x + 0.5) / span - 0.5, halfY = (y + 0.5) / span - 0.5;
  let light = 0.01;
  for (const i of [Math.floor(halfX), Math.floor(halfX) + 1])
    for (const j of [Math.floor(halfY), Math.floor(halfY) + 1])
      light += ghost(i, j) * (1 - Math.abs(halfX - i)) * (1 - Math.abs(halfY - j));
  const expect = [{ x: x / (size - 1), y: y / (size - 1), rgb: encodeLinear8(grey(light)), tol: 5 },
    { x: (size - 157) / (size - 1), y: y / (size - 1), rgb: encodeLinear8(grey(0.01)), tol: 2 }];
  return { id, doc, width: size, height: size, colorSpace: 'linear', expect,
    about: 'A one-pixel highlight seeds a flare before the camera samples are reduced' };
}

function flareHaloFringe(radius) {
  const id = `oracle-lens-flare-halo-fringe-${radius === 0.25 ? 'inner' : 'outer'}`;
  const width = 512, height = 256, fringe = 0.05;
  const doc = scene(id, () => [
    camera(), mesh('White strip', 'cube', [0, 0, 0], [0.08, 0.1, 2], [1, 1, 1], { lit: false }),
    volume([fx('lensFlare', { u_threshold: 0.5, u_intensity: 0.5, u_ghosts: 1, u_haloWidth: radius, u_chromatic: fringe },
      { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  const scale = height / width;
  // In the right half of the image the mirrored halo tap reaches the strip
  // first for blue, then green, then red. The colour offsets are in short-side units.
  const expect = [-1, 0, 1].map(channel => {
    const edge = 1 - Math.abs(channel) * fringe * scale / Math.SQRT1_2;
    const rgb = [1, 0, -1].map(c => c === channel ? 0.5 * edge ** 4 : 0);
    return { x: 0.5 + (radius + channel * fringe) * scale, y: 0.5, rgb: encodeLinear8(rgb), tol: 6 };
  });
  return { id, doc, width, height, colorSpace: 'linear', expect,
    about: 'The halo fringe uses a fixed fraction of the short side at different radii' };
}

function flareSmallHalo(radiusPixels) {
  const id = radiusPixels === 0 ? 'oracle-lens-flare-zero-halo' : 'oracle-lens-flare-small-halo';
  const radius = radiusPixels / SIZE;
  const doc = scene(id, () => [
    camera(), mesh('Bright source', 'cube', [-35, 0, 0], [0.2, 0.1, 0.2], [1, 1, 1], { lit: false }),
    volume([fx('lensFlare', { u_threshold: 0.5, u_intensity: 0.5, u_ghosts: 1, u_haloWidth: radius, u_chromatic: 0 },
      { u_tint: { r: 1, g: 1, b: 1, a: 1 } })]),
  ]);
  // At the mirrored highlight, the first ghost is constant. A one-pixel halo adds half its usual light.
  const ghost = 0.25 * (1 - 0.175 / Math.SQRT1_2) ** 3;
  const halo = radiusPixels === 0 ? 0 : 0.25 * (1 - (0.175 - radius) / Math.SQRT1_2) ** 4;
  const light = ghost + halo;
  return { id, doc, colorSpace: 'linear', expect: [
    { x: 0.675, y: 0.5, rgb: encodeLinear8([light, light, light]), tol: 4 },
  ], about: radiusPixels === 0 ? 'A zero-radius halo adds no light to the mirrored ghost'
    : 'The halo fades as its radius approaches zero' };
}

export const LENS_SCENES = [
  motionBlurOcclusion(),
  snowCoverWideDepthRange(),
  snowCoverWorldAltitude(false),
  snowCoverWorldAltitude(true),
  snowCoverGrainOrigin(37),
  snowCoverGrainOrigin(251),
  rain2dCoverage(),
  fogOfWarCoverage(false),
  fogOfWarCoverage(true),
  spriteBesideFoggedWall(),
  spriteBesideFoggedWall(true),
  depthlessSpriteFog('height'),
  depthlessSpriteFog('froxel'),
  depthlessSpriteFog('water'),
  mist2dCoverage(false),
  mist2dCoverage(true),
  mist2dOrigin(37),
  mist2dOrigin(251),
  subsurfaceDepthBoundary(),
  outlineDepthStep('depthOutline'),
  outlineDepthStep('edgeOutline'),
  flareEdge(),
  flareBorderFilter(),
  flareHalo(512, 256),
  flareHalo(256, 512),
  flareHalo(512, 256, 0.5),
  flareHaloFringe(0.25),
  flareHaloFringe(0.5),
  flareGhostOverlap(),
  flareExpandedGhost(0.5),
  flareExpandedGhost(0.48),
  flareTintedHighlight(),
  flareThinHighlights(),
  flareThinHighlights(257),
  flareHDRRange(4),
  flareHDRRange(1.5),
  flareSmallHalo(0),
  flareSmallHalo(1),
  weatherFrameEdges(false),
  weatherFrameEdges(true),
  snowWallJunction(),
  rainWet({ id: 'oracle-rain-wet-ortho', ortho: true }),
  rainWet({ id: 'oracle-rain-wet-perspective', ortho: false }),
  rainGlint({ id: 'oracle-rain-wet-glint' }),
  rainGlint({ id: 'oracle-rain-wet-glint-soft-shadow', shadowStrength: 0.25 }),
  rainGlint({ id: 'oracle-rain-wet-glint-cloud-shadow', clouds: true }),
  rainSubpixelGlint(false),
  rainSubpixelGlint(true),
  rainWideDepth(),
  rainHidden({ id: 'oracle-rain-hidden-perspective' }),
  rainSheltered('oracle-rain-sheltered-ortho'),
  rainFalls({ id: 'oracle-rain-falls-perspective', ortho: false }),
  rainFalls({ id: 'oracle-rain-falls-ortho', ortho: true }),
  puddleRingRange({ id: 'oracle-rain-puddles-near', drop: 800, rings: true }),
  puddleRingRange({ id: 'oracle-rain-puddles-far-clip', drop: 4000, near: 3000 }),
  puddleRingRange({ id: 'oracle-rain-puddles-far-units', drop: 800, metre: 20 }),
  puddleRingRoll(),
  wallRivuletRoll(),
  puddleRingWorldProjection(37),
  puddleRingWorldProjection(251),
  splashWorldProjection(37),
  splashWorldProjection(251),
  wetBasinWorldProjection(37),
  wetBasinWorldProjection(251),
  wallRivuletWorldProjection(37),
  wallRivuletWorldProjection(251),
  wallRivuletWorldProjection(37, 45),
  wallRivuletWorldProjection(251, 45),
  puddleWorldProjection(37),
  puddleWorldProjection(251),
  depthOfField({ id: 'oracle-dof-ortho', ortho: true }),
  depthOfField({ id: 'oracle-dof-perspective', ortho: false }),
  depthOfField({ id: 'oracle-dof-wide-focus-plane', ortho: false, fov: 100, range: 4 }),
  depthOfField({ id: 'oracle-dof-wide-autofocus-plane', ortho: false, fov: 100, range: 4, autofocus: true }),
  depthOfField({ id: 'oracle-dof-wide-depth-range', ortho: false, fov: 100, range: 4, nearPlane: 0.0004 }),
  depthOfField({ id: 'oracle-dof-autofocus-wide-depth-range', ortho: false, fov: 100, range: 4, autofocus: true, nearPlane: 0.0004 }),
  depthOfField({ id: 'oracle-dof-autofocus-distant-plane', ortho: false, autofocus: true, nearPlane: 0.03, sceneScale: 300 }),
  depthOfFieldSkyCoverage(),
  lightShafts({ id: 'oracle-shafts-perspective', ortho: false, sunElevation: 20 }),
  lightShaftSourceOcclusion('blocked'),
  lightShaftSourceOcclusion('open'),
  lightShaftSourceOcclusion('translucent'),
  lightShaftSubpixelSource('blocked'),
  lightShaftSubpixelSource('open'),
  lightShaftSubpixelSource('partial'),
  lightShaftSubpixelSource('corner'),
  lightShaftTangentDisc(),
  lightShaftTangentDisc(true),
  lightShaftTangentDisc(false, 4.7),
  lightShaftDiscAtRidge(true),
  lightShaftDiscAtRidge(false),
  lightShaftSourceAtFrameEdge(),
  lightShaftSourceAtFrameEdge(1.002, '-outside'),
  lightShaftSourceAtFrameEdge(1.007, '-departed'),
  lightShafts({ id: 'oracle-shafts-low-quality-brightness', ortho: false, sunElevation: 20, decay: 0.8, intensity: 3,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { skipEffects: [], lightShaftSamples: 16 } } } }),
  lightShafts({ id: 'oracle-shafts-low-quality-no-decay', ortho: false, sunElevation: 20, decay: 1, intensity: 0.5,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { skipEffects: [], lightShaftSamples: 16 } } } }),
  lightShaftsFollowIntensity(0.25),
  lightShaftsFollowIntensity(0),
  lightShaftsAtSkyHorizon(0),
  lightShaftsAtAuthoredHorizon(),
  lightShaftsAtSkyHorizon(20),
  lightShaftsAtSkyHorizon(0, true),
  lightShaftsAtSkyHorizon(0, false, 0.25),
  lightShaftsAtSkyHorizon(0, false, 0, true),
  lightShaftsAtSkyHorizon(0, false, 0, true, true),
  lightShaftsAtSkyHorizon(20, false, 0, true),
  lightShaftsOvercast(1),
  lightShaftsOvercast(0.5, 0.25),
  lightShaftsOvercast(1, 0, true),
  lightShaftsThroughClouds(),
  lightShaftsThroughClouds(true),
  lightShaftsThroughClouds(false, true),
  clockSunset('ground'),
  clockSunset('high'),
  clockSunset('fog'),
  clockSunset('fog-preview'),
  brightLightShafts(),
  offscreenLightShafts(),
  offscreenLightShafts(0.96),
  lightShaftSilhouette(),
  lightShaftSilhouette('translucent'),
  lightShaftSilhouette('design'),
  lightShaftTransparentCamera(true),
  lightShaftTransparentCamera(false),
  lightShaftDepthOnlyOverlay(),
  splitCameraLinearOverlay(),
  splitCameraScissorMask(),
  adjacentScissorMasks(),
  fractionalCameraGrid(),
  impostorView(),
  impostorView(true),
  impostorFog(),
  impostorAlpha(),
  impostorScale(),
  splitCameraLinearOverlay(true),
  lightShafts({ id: 'oracle-shafts-no-depth', ortho: false, sunElevation: 20, wall: false }),
  lightShafts({ id: 'oracle-shafts-no-depth-wide', ortho: false, sunElevation: 20, wall: false, width: 512 }),
  // Keep the wall beyond the near plane and the sun at the same screen position.
  lightShafts({ id: 'oracle-shafts-perspective-near-plane', ortho: false, sunElevation: 20, scale: 10, nearPlane: 2500 }),
  lightShafts({ id: 'oracle-shafts-ortho', ortho: true, sunElevation: 20 }),
  lightShafts({ id: 'oracle-shafts-ortho-low-sun', ortho: true, sunElevation: 12, tint: [0.9, 0.9, 1], intensity: 0.8 }),
  nearlyAlignedOrthographicShafts(-0.05),
  nearlyAlignedOrthographicShafts(0),
  nearlyAlignedOrthographicShafts(0.05),
];
