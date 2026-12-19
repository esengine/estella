// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { ambient, camera, entity, HALF, mesh, probe, scene, SIZE, sun, transform, volume } from './scene.mjs';
import { axisAngle, dot, encodeLinear8, mulQ, norm, rotate, smoothstep, srgbDecode, sub, sunAim } from './formulas.mjs';

const arrowLayer = 'oracle-terrain-tiling-arrow.esterrainlayer';
const layer = (tile) => ({ tile, tint: [1, 1, 1], normalStrength: 0 });

function finiteTerrainShadow() {
  const id = 'oracle-terrain-finite-shadow';
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: 64 }), ambient(0.1),
    sun(sunAim(60, 90), 1, undefined, { meshShadows: true, shadowExtent: 256 }),
    mesh('Receiver', 'cube', [0, -1, 0], [1.28, 0.02, 1.28], [0.65, 0.65, 0.65], { roughness: 1 }),
    entity('Finite plateau', [transform([0, 20, 0]), { type: 'Terrain', data: {
      sizeX: 50, sizeZ: 50, height: 0, detail: 0.25, cellSize: 1, collision: false,
    } }]),
  ]);
  // The light projects the plateau to the left: the receiver has a real shadow there and direct sunlight farther out.
  return { id, doc, colorSpace: 'linear', warm: true, steps: 24,
    expect: [
      { x: 40 / (SIZE - 1), y: 0.5, rgb: [208, 208, 208], tol: 6 },
      { x: 66 / (SIZE - 1), y: 0.5, rgb: [72, 72, 72], tol: 6 },
      { x: 125 / (SIZE - 1), y: 0.5, rgb: [138, 172, 119], tol: 12 },
      { x: 200 / (SIZE - 1), y: 0.5, rgb: [208, 208, 208], tol: 6 },
    ],
    about: 'Only the visible footprint of a finite terrain projects a shadow onto the receiver' };
}

function terrainSlopeBorders() {
  const id = 'oracle-terrain-slope-borders', width = 320, height = 128;
  const doc = scene(id, () => {
    const pitch = 0.55, colour = { r: 0.6, g: 0.6, b: 0.6, a: 1 };
    const view = camera({ projectionType: 1, orthoSize: 48, nearPlane: 1, farPlane: 1500 });
    view.components[0] = transform([0, 510 * Math.sin(pitch), 510 * Math.cos(pitch)], axisAngle([1, 0, 0], -pitch * 180 / Math.PI));
    return [view, ambient(0.08), sun(sunAim(27, 0), 2.8),
      entity('Uniform slope', [transform([0, 0, 0]), { type: 'Terrain', data: {
        extent: 1, provider: 'verify-terrain-slope', cellSize: 4, detail: 2, drawDistance: 1500, collision: false,
        layerColor0: colour, layerColor1: colour, layerColor2: colour, layerColor3: colour,
      } }]),
    ];
  });
  // Orthographic view and constant slope. At this angle the footprint spans the guard texels.
  // A half-strength border normal used to produce two full-width lines at code 116 instead of 67.
  return { id, doc, width, height, colorSpace: 'linear', msaa: 1, warm: true, steps: 90,
    quality: { mode: 'medium', asyncShaderCompile: false }, uniform: true,
    count: [{ rgb: [67, 67, 67], tol: 4, atLeast: width * height }],
    about: 'A uniformly lit slope stays uniform across infinite terrain page borders' };
}

function terrainGrazingNormals() {
  const { doc, width, height } = terrainZoomBudget();
  const id = 'oracle-terrain-grazing-normals';
  doc.name = id;
  // Average 3x3 linear-light samples from a 1920x1080 render of the same view.
  // Each site lies on a foreshortened slope where a pixel spans multiple normals.
  // The second site lies on a raster edge. Software GL differs by 20 levels
  // from the reference there, versus over 40 without the footprint filter.
  const points = [[179, 290, [205, 153, 100]], [276, 102, [191, 142, 92], 22], [52, 19, [232, 173, 112]],
    [375, 69, [134, 99, 64]], [80, 156, [186, 139, 91]], [491, 20, [217, 162, 105]]];
  return { id, doc, width, height, colorSpace: 'linear', msaa: 1, warm: true, steps: 48,
    quality: { mode: 'off', asyncShaderCompile: false },
    // Remade after a device loss, the ground draws 0 to 2 of its 230k pixels across a fine shadow edge, at a different place
    // each run, and 400 more by 1/255.
    perturbTolerance: 4,
    expect: points.map(([x, y, rgb, tol = 12]) => ({ x: x / (width - 1), y: y / (height - 1), rgb, tol })),
    about: 'Grazing terrain slopes retain the light level of a supersampled view' };
}

function terrainRolledNormals() {
  const shot = terrainGrazingNormals();
  shot.id = shot.doc.name = 'oracle-terrain-rolled-normals';
  const [pose, lens] = shot.doc.entities[0].components;
  pose.data.position = { x: 388, y: 320, z: 1020 };
  pose.data.rotation = mulQ(axisAngle([1, 0, 0], -15), axisAngle([0, 0, 1], 45));
  lens.data.fov = 23;
  // Same linear-light 3x3 reference method, with the receding ground diagonal on screen.
  const points = [[403, 31, [238, 178, 115]], [502, 180, [244, 186, 121]],
    [454, 90, [249, 189, 122]], [347, 114, [230, 173, 112]], [215, 61, [229, 171, 111]]];
  shot.expect = points.map(([x, y, rgb]) => ({ x: x / (shot.width - 1), y: y / (shot.height - 1), rgb, tol: 12 }));
  shot.about = 'Diagonal slopes retain the light level of a supersampled view when the camera rolls';
  // The filtered ground normals bake their pages for about 55 s on a software rasteriser here, past the default 60 s on a runner.
  shot.warm = 150000;
  shot.watchdogMs = 420_000;
  return shot;
}

function terrainLayeredNormals() {
  const shot = terrainRolledNormals();
  shot.id = shot.doc.name = 'oracle-terrain-layered-normals';
  shot.doc.entities[2].components[1].data.intensity = 0.78;
  const ground = shot.doc.entities[3].components[1].data;
  // Neutral layers isolate the page normal from albedo, normal maps and baked surfaces.
  ground.layers = Array(4).fill('/scenes/terrain-layer-occlusion/open.esterrainlayer');
  ground.virtualTexture = false;
  shot.runtimeTextures = true;
  shot.steps = 20;
  // Linear-light averages of 3x3 pixels from the same view at 1920x1080.
  const points = [[598, 277, 225], [525, 201, 216],
    [458, 329, 180], [495, 131, 236], [404, 78, 201]];
  shot.expect = points.map(([x, y, c]) => ({ x: x / (shot.width - 1), y: y / (shot.height - 1), rgb: [c, c, c], tol: 15 }));
  shot.about = 'Layered terrain filters oblique ground normals even when the layers have no normal map';
  // On a 4-core runner's software rasteriser its hidden warm-up frames leave the page workers too little CPU: 218 s, 267 s and
  // six runs past 420 s, where it takes 95 s here on four cores. The second backend still draws it.
  shot.softwareGpu = false;
  return shot;
}

function terrainZoomBudget() {
  const id = 'oracle-terrain-zoom-budget', width = 640, height = 360;
  const { doc } = proceduralTerrainLodLighting();
  doc.name = id;
  const [pose, lens] = doc.entities[0].components;
  pose.data.position = { x: 10, y: 600, z: 1250 };
  pose.data.rotation = axisAngle([1, 0, 0], -25);
  Object.assign(lens.data, { projectionType: 0, fov: 12, nearPlane: 1, farPlane: 3500 });
  Object.assign(doc.entities[3].components[1].data, { drawDistance: 4096, detail: 2.5 });
  // Sample the ridges resolved by the same low profile with room for the full cut (2048 atlas).
  const points = [[107, 241, [254, 189, 121]], [189, 108, [255, 198, 125]], [276, 207, [255, 204, 130]],
    [419, 183, [255, 207, 132]], [564, 103, [255, 199, 127]]];
  return { id, doc, width, height, colorSpace: 'linear', msaa: 1, warm: true, steps: 220,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { terrainAtlasSize: 1024 } } },
    expect: points.map(([x, y, rgb]) => ({ x: x / (width - 1), y: y / (height - 1), rgb, tol: 8 })),
    about: 'A zoomed oblique camera keeps visible ridge detail under a small terrain page budget' };
}

function terrainDiagonalZoom() {
  const shot = terrainZoomBudget(), id = 'oracle-terrain-diagonal-zoom';
  const [view, , light, ground] = shot.doc.entities;
  shot.doc.name = id;
  view.components[0] = transform([10, 550 * Math.sin(12 * Math.PI / 180) + 50, 1250],
    mulQ(axisAngle([0, 1, 0], 45), axisAngle([1, 0, 0], -12)));
  view.components[1].data.fov = 6;
  ground.components[1].data.cellSize = 1;
  light.components[0] = transform([0, 0, 0], sunAim(17, 142).rotation);
  light.components[1].data.intensity = 1.4;
  // Ridge samples from the full cut with a 2048 atlas and identical lighting.
  const points = [[187, 86, [117, 85, 53]], [354, 100, [89, 64, 38]], [16, 162, [161, 119, 75]],
    [349, 224, [133, 97, 60]], [470, 175, [89, 64, 38]], [423, 255, [150, 110, 69]]];
  return { ...shot, id, steps: 240,
    expect: points.map(([x, y, rgb]) => ({ x: x / (shot.width - 1), y: y / (shot.height - 1), rgb, tol: 9 })),
    about: 'A diagonal telephoto view spends its limited page budget on visible ridges' };
}

function terrainPerspectiveZoom() {
  const id = 'oracle-terrain-perspective-zoom';
  const { doc, quality } = proceduralTerrainLodLighting();
  doc.name = id;
  const [pose, lens] = doc.entities[0].components;
  Object.assign(pose.data.position, { x: 10, y: 850, z: 365 });
  Object.assign(lens.data, { projectionType: 0, fov: 12, nearPlane: 1, farPlane: 2000 });
  // Reference from the same infinite source with drawDistance 850, detail raised
  // by tan(30 degrees) / tan(6 degrees) and no automatic FOV adjustment.
  const points = [[32, 208, [218, 161, 102]], [80, 83, [255, 194, 123]], [128, 26, [255, 195, 124]],
    [176, 220, [255, 193, 123]], [224, 181, [227, 168, 106]]];
  return { id, doc, quality, colorSpace: 'linear', msaa: 1, warm: true, steps: 150,
    expect: points.map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 8 })),
    about: 'Zooming a distant perspective camera resolves the same ridges as a finer reference cut' };
}

function terrainSnowlinePaint() {
  const id = 'oracle-terrain-snowline-paint';
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: 7 }), ambient(1),
    entity('Dirt rising into snow', [transform([0, 0, 0]), { type: 'Terrain', data: {
      heightmap: '/scenes/oracle-terrain-projected-normal-ramp.png',
      height: 1, sizeX: 16, sizeZ: 16, cellSize: 0.25, detail: 0.25, collision: false,
      dirtHeight: 0.24, snowHeight: 112 / 255, rockSlope: 1,
      layerColor0: { r: 0, g: 1, b: 0, a: 1 }, layerColor1: red, layerColor2: red, layerColor3: red,
    } }]),
  ]);
  // The ramp spans 0 to 224/255. Dirt and snow share a tint, so a green
  // stripe halfway up can only come from grass leaking into the snow line.
  return { id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 48,
    // Under unit ambient, the unpainted channels retain the material's specular floor.
    expect: [0.05, 0.46, 0.5, 0.54, 0.75].map(x => ({ x, y: 0.5, rgb: x < 0.1 ? [23, 246, 23] : [246, 23, 23], tol: 6 })),
    about: 'Partial snow does not bring grass back above the dirt transition' };
}

function proceduralTerrainLodLighting() {
  const id = 'oracle-terrain-procedural-lod-lighting';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 165, nearPlane: 0.1, farPlane: 1050 });
    view.components[0] = transform([110, 390, 190], { x: -0.55, y: 0, z: 0, w: Math.sqrt(1 - 0.55 ** 2) });
    const heading = { rotation: { x: -0.34, y: 0.31, z: 0.12, w: Math.sqrt(1 - 0.34 ** 2 - 0.31 ** 2 - 0.12 ** 2) } };
    return [
      view, ambient(0.23), sun(heading, 2.8),
      entity('Ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
        extent: 1, sizeX: 520, sizeZ: 520, height: 100, cellSize: 4, detail: 0.925,
        seed: 41, frequency: 5, octaves: 5, persistence: 0.55, ridged: 0.4, warp: 0, erosion: 0,
        rockSlope: 0.52, dirtHeight: 0.28, snowHeight: 0.83,
        layerColor0: { r: 0.22, g: 0.33, b: 0.10, a: 1 }, layerColor1: { r: 0.46, g: 0.23, b: 0.08, a: 1 },
        layerColor2: { r: 0.69, g: 0.62, b: 0.50, a: 1 }, layerColor3: { r: 0.31, g: 0.25, b: 0.18, a: 1 },
      } }]),
    ];
  });
  // The first four pixels follow the fine side of a vertical LOD join. The last is away from its blend band.
  // These sites are predominantly the authored dirt tint. Rescale their reference linear light
  // from the default dirt tint to the scene's tint before encoding the expected screenshot.
  const references = [[44, 55, [201, 183, 153]], [43, 85, [213, 194, 162]],
    [44, 131, [201, 183, 153]], [45, 185, [236, 214, 180]], [92, 131, [231, 209, 176]]];
  const dirtTintScale = [0.46 / 0.45, 0.23 / 0.36, 0.08 / 0.24];
  const points = references.map(([x, y, rgb]) => [x, y,
    encodeLinear8(rgb.map((byte, channel) => srgbDecode(byte / 255) * dirtTintScale[channel]))]);
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 120,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: points.map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 10 })),
    about: 'Procedural terrain shades the fine side of an LOD join with the neighbouring coarse normals' };
}

function terrainBacklitRidge() {
  const id = 'oracle-terrain-backlit-ridge';
  const { doc, quality } = proceduralTerrainLodLighting();
  doc.name = id;
  const [view, , light] = doc.entities;
  view.components[0] = transform([94, 78, 190], axisAngle([1, 0, 0], -0.12 * 180 / Math.PI));
  Object.assign(view.components[1].data, { projectionType: 0, fov: 55, nearPlane: 0.001, farPlane: 3000 });
  light.components[0] = transform([0, 0, 0], sunAim(0.16 * 180 / Math.PI, 180).rotation);
  doc.entities.push(volume([
    { type: 'skyAtmosphere', enabled: true, uniforms: { u_clouds: 0, u_haze: 0.7, u_sunBrightness: 400, u_sunSize: 2 } },
    { type: 'heightFog', enabled: true, uniforms: {
      u_density: 0.0015, u_heightFalloff: 0.01, u_skyFog: 0, u_inscatter: 0, u_volumetric: 0,
    }, colors: { u_fogColor: { r: 0.5, g: 0.5, b: 0.5, a: 1 } } },
  ]));
  const width = 640, height = 360;
  // Independent reference at the destination with a stationary camera and near = 1
  // (ordinary depth). Sample the sun, sky gradient, both sides of the skyline,
  // adjacent exposed and shaded ridges and the shadow towards the camera.
  const points = [[320, 80, [255, 254, 253]], [320, 110, [253, 227, 194]], [32, 40, [143, 163, 177]],
    [32, 128, [234, 211, 157]], [280, 137, [254, 224, 198]],
    [280, 143, [94, 83, 74]], [123, 165, [80, 55, 26]], [387, 175, [183, 158, 138]], [420, 330, [81, 52, 11]]];
  return { id, doc, width, height, quality, colorSpace: 'linear', outputTransform: 'neutral', msaa: 1, warm: true, steps: 24,
    // Some 140 s on a runner's software rasteriser, and past the default 240 s on a slow one.
    watchdogMs: 420_000,
    setField: { entity: view.id, component: 'Transform', key: 'position.x', value: 110, steps: 48 },
    counters: { 'render.depth.logarithmic': 1 },
    // Allow a bright solar disc (~40 pixels), but no white plateau over the ridge.
    count: [{ rgb: [255, 255, 255], tol: 7, atLeast: 12, atMost: 100 }],
    expect: points.map(([x, y, rgb]) => ({ x: x / (width - 1), y: y / (height - 1), rgb, tol: 10 })),
    about: 'A moving camera preserves backlit terrain contrast through fog with logarithmic depth and neutral output' };
}

function terrainReliefFootprint() {
  const id = 'oracle-terrain-relief-footprint';
  const material = `${id}.esmaterial`;
  const tile = '/scenes/oracle-terrain-displacement-stripes.png';
  const rotation = axisAngle([1, 0, 0], -13);
  const doc = scene(id, () => [
    ...[0, 1].map(i => {
      const view = camera({ projectionType: 0, fov: 48, farPlane: 3000, priority: i,
        clearFlags: 3, viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.components[0] = transform([0, 32, 0], i === 0 ? rotation : mulQ(rotation, axisAngle([0, 0, 1], 90)));
      return view;
    }),
    sun(sunAim(25, 90), 0.9), ambient(0.1),
    entity('Striped ground', [transform([0, 0, -1000]), { type: 'Terrain', data: {
      sizeX: 2048, sizeZ: 2400, height: 0, cellSize: 32, detail: 0.25, collision: false, material: `/scenes/${material}`,
    } }]),
  ]);
  const tint = { r: 1, g: 1, b: 1, a: 1 };
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_layer0: tile, u_layer1: tile, u_layer2: tile, u_layer3: tile,
      u_tile0: 100, u_tile1: 100, u_tile2: 100, u_tile3: 100,
      u_tint0: tint, u_tint1: tint, u_tint2: tint, u_tint3: tint,
      u_macroVariation: 0, u_antiTile: 0, u_blendNoise: 0, u_heightBlend: 0, u_relief: 50,
    },
  } };
  const points = [[229, 83], [191, 75], [163, 83], [153, 76], [107, 75], [124, 156], [117, 156]];
  // Undo the second camera's roll when comparing the same world points.
  const pairs = points.map(([x, y]) => [x / 511, y / 255, (511 - y) / 511, x / 255]);
  return { id, doc, files, width: 512, height: 256, colorSpace: 'linear', warm: true, steps: 30,
    // Near the camera the bright side of a stripe still catches the sun.
    expect: [{ x: 124 / 511, y: 156 / 255, rgb: [246, 246, 210], tol: 5 }],
    twins: { pairs, tol: 5 },
    about: 'Terrain relief responds to the ground footprint independently of the camera roll' };
}

function terrainReliefSlopeFade() {
  const id = 'oracle-terrain-relief-slope-fade', material = `${id}.esmaterial`;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 24, farPlane: 600 });
    view.components[0].data.position = { x: 88, y: 300, z: 0 };
    return [view, ambient(0.08), sun(sunAim(90, 0), 0.9), entity('Rounded slope with surface relief', [
      transform([88, 0, 0]), { type: 'Terrain', data: {
        sizeX: 128, sizeZ: 96, height: 128 * Math.sqrt(3), detail: 1, cellSize: 0.5, collision: false, rockSlope: 1,
        heightmap: `/scenes/${id}.png`, material: `/scenes/${material}`,
      } },
    ])];
  });
  const texture = '/scenes/oracle-terrain-projected-normal-ramp.png';
  const white = { r: 1, g: 1, b: 1, a: 1 };
  // The ramp's slope rises through 60° at the middle of the view.
  const pairs = [44, 128, 210].map(y => [124, y, 132, y].map(pixel => pixel / (SIZE - 1)));
  const expect = [[4, 55, 12], [124, 116, 5], [132, 118, 5], [220, 134, 5]].map(([x, value, tol]) =>
    ({ x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb: [value, value, value], tol }));
  return { id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 38, msaa: 1,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain', depthTest: true, depthWrite: true,
      blendMode: 0, cull: 0, properties: { u_relief: 160, u_macroVariation: 0, u_antiTile: 0, u_blendNoise: 0, u_heightBlend: 0,
        ...Object.fromEntries([0, 1, 2, 3].flatMap(i => [[`u_layer${i}`, texture], [`u_tile${i}`, 128], [`u_tint${i}`, white]])),
      } } },
    expect, twins: { pairs, tol: 5 },
    about: 'Relief fades before steep ground without imposing a hard lighting boundary across a continuous slope' };
}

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
    expect: [[176, [24, 24, 25]], [210, [90, 175, 223]], [217, [54, 104, 132]], [240, [90, 176, 223]]]
      .map(([x, rgb]) => ({ x: x / (SIZE - 1), y: 127 / (SIZE - 1), rgb, tol: 8 })),
  };
});
TERRAIN_SCENES.push(finiteTerrainShadow(), terrainSnowlinePaint(), proceduralTerrainLodLighting(), terrainBacklitRidge(), terrainPerspectiveZoom(), terrainZoomBudget(), terrainDiagonalZoom(), terrainSlopeBorders(), terrainGrazingNormals(), terrainRolledNormals(), terrainLayeredNormals(), terrainReliefFootprint(), terrainReliefSlopeFade());

{
  const id = 'oracle-planet-sparse-weights';
  const soil = `${id}-soil.esterrainlayer`, moss = `${id}-moss.esterrainlayer`;
  const colour = (r, g, b) => ({ r, g, b, a: 1 });
  const doc = scene(id, () => {
    const planet = (name, x, layers) => entity(name, [transform([x, 0, 0]), { type: 'Planet', data: {
      radius: 42, cellSize: 1.5, detail: 0.5, provider: 'verify-planet-sparse-weights', collision: false, macroVariation: 0,
      layerColor0: colour(0.66, 0.27, 0.07), layerColor1: colour(0.12, 0.46, 0.20),
      layers, tintLayers: layers.length > 0,
    } }]);
    return [camera({ clearFlags: 3 }), ambient(1),
      planet('Layer colours', -49, []),
      planet('Tinted layer materials', 49, [`/scenes/${soil}`, `/scenes/${moss}`])];
  });
  const soilColour = [213, 143, 79], mossColour = [101, 182, 126];
  const points = [-49, 49].flatMap(x => [[x - 18, 7, soilColour], [x + 18, 7, soilColour], [x - 18, -24, mossColour]]);
  TERRAIN_SCENES.push({ id, doc, width: SIZE, height: SIZE, colorSpace: 'linear', msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, warm: true, steps: 48,
    files: { [soil]: { ...layer(15), roughness: 0.92 }, [moss]: { ...layer(15), roughness: 0.92 } },
    expect: points.map(([x, z, rgb]) => ({ ...probe(x, z), rgb, tol: 6 })),
    about: 'Unpainted planet ground uses the first layer colour with and without tinted layer textures' });
}

{
  const id = 'oracle-terrain-brush-selection';
  const variants = [[-50, 'inside', 1], [50, 'outside', 2]];
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1), ...variants.map(([x, name]) => entity(`Paint ${name}`, [
    transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 88, sizeZ: 115, height: 0, cellSize: 3, collision: false, material: `/scenes/${id}-${name}.esmaterial`,
    } },
  ]))]);
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24, msaa: 1,
    files: Object.fromEntries(variants.map(([x, name, mode]) => [`${id}-${name}.esmaterial`, {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true,
      properties: {
        u_sculptBrush: { x, y: 0, z: 34, w: 0.5 }, u_macroVariation: 0, u_relief: 0,
        u_sculptRegion: { x: x - 40, y: -40, z: x, w: 40 }, u_sculptRegionMode: mode,
      },
    }])),
    expect: variants.flatMap(([x, , mode]) => [-10, 10].map(dx => ({
      ...probe(x + dx, 0), rgb: (dx < 0) === (mode === 1) ? [159, 170, 181] : [146, 181, 125], tol: 5,
    }))),
    about: 'The terrain paint preview shows only the part of a brush allowed by the selection mask',
  });
}

{
  const id = 'oracle-terrain-distant-brush';
  const material = `${id}.esmaterial`;
  const anchor = 1_000_001_024, radius = 80;
  const rim = [242, 240, 247];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 100 });
    view.components[0].data.position = { x: anchor, y: 400, z: -anchor };
    return [view, ambient(1), entity('Brush preview on distant ground', [transform([anchor, 0, -anchor]), {
      type: 'Terrain', data: { sizeX: 320, sizeZ: 320, height: 0, cellSize: 4, collision: false, material: `/scenes/${material}` },
    }])];
  });
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', originStep: 1024, msaa: 1, runtimeTextures: true, warm: true, steps: 24,
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true,
      properties: { u_sculptBrush: { x: anchor, y: -anchor, z: radius, w: 0.5 }, u_macroVariation: 0, u_relief: 0 },
    } },
    // A corner stays green and the brush's centre is filled. The circular rim crosses each of these three pixels.
    expect: [[8, 8, [146, 181, 125]], [128, 128, [159, 170, 181]], [25, 127, rim], [128, 25, rim], [53, 57, rim]]
      .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 7 })),
    about: 'A distant sculpt brush draws a smooth outline in the rebased terrain viewport',
  });
}

{
  const id = 'oracle-terrain-legacy-layer-distance';
  const eye = 3300, fov = 16, offset = 137;
  const tiles = [100, 1600];
  const materials = tiles.map(tile => `${id}-${tile}.esmaterial`);
  const plots = [-offset, offset];
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, farPlane: 5000, clearFlags: 3 });
    view.components[0].data.position.y = eye;
    return [view, ambient(1), ...plots.map((z, i) => entity(`First layer tile ${tiles[i]}`, [
      transform([0, 0, z]),
      { type: 'Terrain', data: {
        sizeX: 780, sizeZ: 176, height: 0, cellSize: 8, collision: false,
        splatmap: '/scenes/terrain-paint/splat.png', material: `/scenes/${materials[i]}`,
      } },
    ]))];
  });
  // Both strips are equally far from the camera. Their right halves carry only the second layer.
  // The sampled texture varies in world X, so paired pixels must see the same pattern.
  const half = eye * Math.tan(fov * Math.PI / 360);
  const imageX = x => (Math.floor((x / (2 * half) + 0.5) * SIZE)) / (SIZE - 1);
  const row = Math.floor((-offset / (2 * half) + 0.5) * SIZE);
  const pairs = [54, 78, 104, 127, 150, 175, 204, 228, 253, 278, 303, 329].map(x => [
    imageX(x), row / (SIZE - 1), imageX(x), 1 - row / (SIZE - 1),
  ]);
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: Object.fromEntries(materials.map((name, i) => [name, {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true,
      properties: {
        u_layer1: '/scenes/oracle-terrain-displacement-stripes.png', u_tint1: white, u_tile0: tiles[i], u_tile1: 100,
        u_antiTile: 0, u_blendNoise: 0, u_heightBlend: 0, u_relief: 0, u_macroVariation: 0,
      },
    }])),
    twins: { pairs, tol: 5 },
    expect: [{ x: imageX(-170), y: row / (SIZE - 1), rgb: encodeLinear8([0.28, 0.46, 0.2]), tol: 5 }],
    about: 'A painted terrain layer uses its own tile size for the distant texture blend',
  });
}

{
  const id = 'oracle-terrain-flat-paint-relief';
  const material = id + '.esmaterial';
  const tint = { r: 0.5, g: 0.5, b: 0.5, a: 1 };
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: 128 }), ambient(0.25), sun(sunAim(30, 90), 1),
    entity('Flat paint transition', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 512, sizeZ: 512, height: 0, cellSize: 4, collision: false,
      splatmap: '/scenes/terrain-paint/splat.png', material: '/scenes/' + material,
    } }]),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true,
      properties: { u_tint0: tint, u_tint1: tint, u_macroVariation: 0, u_blendNoise: 0, u_heightBlend: 0,
        u_sharpness: 4, u_relief: 500 },
    } },
    // Both sides use the same white texture. Amplify relief so a lost fraction
    // of paint at the sampling cutoff produces an unmistakable lighting error.
    uniform: true,
    count: [{ rgb: [165, 165, 165], tol: 2, atLeast: SIZE * SIZE }],
    about: 'Two equally bright terrain layers keep the same lighting across a sharp paint transition' });
}

for (const detail of ['macro', 'relief']) {
  const id = `oracle-terrain-legacy-layer-${detail}`;
  const material = `${id}.esmaterial`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: 1250 }), ambient(0.30), sun(sunAim(24, 90), 1.0),
    entity('Ground painted with the second layer', [transform([-1350, 0, 0]), { type: 'Terrain', data: {
      sizeX: 5600, sizeZ: 2900, height: 0, cellSize: 32, collision: false,
      splatmap: '/scenes/terrain-paint/splat.png', material: `/scenes/${material}`,
    } }]),
  ]);
  // The first layer has no paint in the view. Use the colours from the control with both tiles set to 100,
  // where the former first-layer scale happened to match the painted layer's scale.
  const points = detail === 'macro'
    ? [[52, 64, [183, 163, 133]], [217, 211, [188, 168, 137]]]
    : [[103, 128, [146, 130, 106]], [188, 128, [212, 189, 155]]];
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true,
      properties: {
        u_tile0: 1600, u_tile1: 100, u_tint1: { r: 0.65, g: 0.5, b: 0.32, a: 1 },
        u_antiTile: 0, u_blendNoise: 0, u_heightBlend: 0,
        u_macroVariation: detail === 'macro' ? 1 : 0,
        u_relief: detail === 'relief' ? 100 : 0,
        ...(detail === 'relief' ? { u_layer1: '/scenes/oracle-terrain-displacement-stripes.png' } : {}),
      },
    } },
    expect: points.map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 })),
    about: `A painted terrain layer uses its own scale for ${detail === 'macro' ? 'broad variation' : 'relief fading'}`,
  });
}

{
  const id = 'oracle-terrain-sharp-paint-blend';
  const material = `${id}.esmaterial`, legacy = `${id}-legacy.esmaterial`;
  const names = ['soil', 'grass', 'sand', 'rock'].map(name => `${id}-${name}.esterrainlayer`);
  const tint = [0.65, 0.4, 0.16];
  const properties = { u_sharpness: 8, u_blendNoise: 0, u_heightBlend: 0, u_macroVariation: 0, u_antiTile: 0 };
  const materialDoc = (shader, properties) => ({
    version: '1.0', type: 'material', shader, blendMode: 0, depthTest: true, depthWrite: true, properties,
  });
  const plots = [[-60, 'Live layers'], [0, 'Baked layers'], [60, 'Legacy material']];
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1), ...plots.map(([x, name]) => entity(name, [
    transform([x, 0, 0]),
    { type: 'Terrain', data: {
      sizeX: 48, sizeZ: 96, height: 0, cellSize: 2, collision: false,
      splatmap: `/scenes/${id}.png`, material: `/scenes/${x === 60 ? legacy : material}`,
      ...(x === 60 ? {} : { layers: names.map(name => `/scenes/${name}`) }),
      virtualTexture: x === 0, virtualTextureFrom: 0,
    } },
  ]))]);
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 36,
    files: {
      ...Object.fromEntries(names.map(name => [name, { ...layer(10), tint }])),
      [material]: materialDoc('builtin:terrain-layers', properties),
      [legacy]: materialDoc('builtin:terrain', {
        ...properties, u_relief: 0,
        ...Object.fromEntries(names.map((_, i) => [`u_tint${i}`, { r: tint[0], g: tint[1], b: tint[2], a: 1 }])),
      }),
    },
    countersMin: { 'render.bakes.drawn': 2 },
    // All four layers have the same tint. A four-way blend in the centre should match pure paint on either end.
    expect: plots.flatMap(([x]) => [-36, 0, 36].map(z => ({ ...probe(x, z), rgb: encodeLinear8(tint), tol: 5 }))),
    about: 'Sharp paint blends preserve brightness in live, baked and legacy terrain materials',
  });
}

for (const infinite of [false, true]) {
  const id = `oracle-terrain-world-scale-${infinite ? 'endless' : 'area'}`;
  const green = { r: 0.15, g: 0.8, b: 0.24, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 490_000, farPlane: 2_000_000 });
    view.components[0].data.position.y = 1_000_000;
    return [view, ambient(1), entity('Expansive terrain', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 1_000_000, sizeZ: 1_000_000, height: 0, cellSize: 0.01, detail: 0.25, resolution: 17, collision: false,
      layerColor0: green, layerColor1: green, layerColor2: green, layerColor3: green,
      ...(infinite ? { extent: 1, drawDistance: 700_000 } : {}),
    } }])];
  });
  // The view is inside both extents. The tiniest cell sizes still need only
  // a few coarse patches to cover it from this height.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', msaa: 1, steps: 48, stepWaitMs: 20,
    quality: { mode: 'off', asyncShaderCompile: false },
    count: [{ rgb: [110, 230, 135], tol: 16, atLeast: Math.floor(SIZE * SIZE * 0.98) }],
    about: 'Coarse root patches cover a world-scale view even when the finest cells are centimetre-sized' });
}

{
  const id = 'oracle-terrain-parented-rebased';
  const green = { r: 0.15, g: 0.8, b: 0.24, a: 1 };
  const ochre = { r: 0.75, g: 0.38, b: 0.1, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 6, nearPlane: 0.1, farPlane: 40 });
    view.components[0].data.position = { x: 100000000, y: 12, z: 0 };
    const root = entity('World anchor', [transform([100000000, 0, 0])]);
    const plots = [-2.5, 2.5].map((x, i) => {
      const tint = i ? ochre : green;
      const plot = entity(i ? 'Raised dry plot' : 'Green plot', [transform([x, i * 0.5, 0]), { type: 'Terrain', data: {
        sizeX: 3, sizeZ: 6, cellSize: 0.125, height: 0, collision: false,
        layerColor0: tint, layerColor1: tint, layerColor2: tint, layerColor3: tint,
      } }]);
      plot.parent = root.id;
      return plot;
    });
    root.children = plots.map(plot => plot.id);
    const markers = [-2.5, 2.5].map(x => {
      const marker = mesh('Plot marker', 'cube', [x, 1, -4], [0.007, 0.007, 0.007], [1, 1, 1], { lit: false });
      marker.parent = root.id;
      root.children.push(marker.id);
      return marker;
    });
    return [view, ambient(1), root, ...plots, ...markers];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 32, stepWaitMs: 20, msaa: 1,
    expect: [
      { x: 7 / 24, y: 0.5, rgb: encodeLinear8([green.r, green.g, green.b]), tol: 8 },
      { x: 17 / 24, y: 0.5, rgb: encodeLinear8([ochre.r, ochre.g, ochre.b]), tol: 8 },
      { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 3 },
      ...[7 / 24, 17 / 24].map(x => ({ x, y: 1 / 6, rgb: [255, 255, 255], tol: 3 })),
    ], about: 'Two parented terrain plots stay separated and aligned to their markers after rebasing' });
}

{
  const id = 'oracle-road-decal-rebased';
  const grass = { r: 0.15, g: 0.42, b: 0.2, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 6, nearPlane: 0.1, farPlane: 40 });
    const pitch = Math.atan2(6, 8);
    view.components[0] = transform([100_000_000, 6, 8], { x: -Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) });
    const root = entity('World anchor', [transform([100_000_000, 0, 0])]);
    const plots = [-2.5, 2.5].flatMap((x, i) => {
      const terrain = entity('Raised ground', [transform([x, 0.8 + i * 0.5, 0]), { type: 'Terrain', data: {
        sizeX: 2, sizeZ: 5, cellSize: 0.125, height: 0, collision: false,
        layerColor0: grass, layerColor1: grass, layerColor2: grass, layerColor3: grass,
      } }]);
      const road = entity(i ? 'Rotated and scaled road' : 'Straight road', [
        transform([x, 0, 0], i ? { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } : undefined, i ? [2, 2, 1] : undefined),
        { type: 'Spline', data: { points: [-2, 0, 2].map(p => ({ x: i ? p / 2 : 0, y: 0, z: i ? 0 : p, width: 0.85 })), closed: false } },
        { type: 'RoadDecal', data: { step: 0.15, across: 5, lift: 0.07, edgeFade: 0.35 } },
        { type: 'MeshRenderer', data: { color: { r: 1, g: 0.5, b: 0, a: 1 }, lit: false } },
      ]);
      terrain.parent = road.parent = root.id;
      return [terrain, road];
    });
    root.children = plots.map(plot => plot.id);
    return [view, ambient(1), root, ...plots];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 32, stepWaitMs: 20, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: [[7 / 24, 0.365], [7 / 24, 0.45], [17 / 24, 0.33], [17 / 24, 0.41]].map(([x, y]) => ({
      x, y, rgb: [255, 188, 0], tol: 6,
    })),
    about: 'Road decals on raised terrain sample their actual drawn positions, including a rotated and scaled spline' });
}

{
  const id = 'oracle-terrain-endless-origin-limit';
  const green = { r: 0.15, g: 0.8, b: 0.24, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 350, farPlane: 1600 });
    view.components[0].data.position = { x: 1_000_001_024, y: 900, z: 0 };
    return [view, ambient(1), entity('Endless terrain', [transform([0, 0, 0]), { type: 'Terrain', data: {
      extent: 1, drawDistance: 8000, height: 0, cellSize: 16, detail: 0.25, collision: false,
      layerColor0: green, layerColor1: green, layerColor2: green, layerColor3: green,
    } }])];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', msaa: 1, originStep: 1024, steps: 48, stepWaitMs: 20, uniform: true,
    quality: { mode: 'off', asyncShaderCompile: false },
    count: [{ rgb: [110, 230, 135], tol: 16, atLeast: Math.floor(SIZE * SIZE * 0.98) }],
    about: 'Endless terrain remains visible beyond the old terrain clip limit with a rebased camera' });
}

{
  const id = 'oracle-terrain-endless-split-coverage';
  const grass = { r: 0.23, g: 0.49, b: 0.14, a: 1 };
  const doc = scene(id, () => {
    const views = [0, 1].map(i => {
      const view = camera({ clearFlags: 3, orthoSize: 290, farPlane: 1800, priority: i,
        viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.name = i === 0 ? 'West camera' : 'East camera';
      view.components[0] = transform([i === 0 ? -12000 : 12000, 680, 64], axisAngle([1, 0, 0], -59));
      return view;
    });
    return [...views, ambient(0.52), sun(sunAim(32, 77), 0.8),
      entity('Endless hills', [transform([0, 0, 0]), { type: 'Terrain', data: {
        extent: 1, drawDistance: 2200, height: 230, sizeX: 1150, sizeZ: 1150,
        frequency: 4.5, seed: 41, cellSize: 12, detail: 1, collision: false,
        layerColor0: grass, layerColor1: { r: 0.48, g: 0.32, b: 0.18, a: 1 },
        layerColor2: { r: 0.7, g: 0.73, b: 0.68, a: 1 }, layerColor3: { r: 0.38, g: 0.35, b: 0.3, a: 1 },
      } }])];
  });
  TERRAIN_SCENES.push({ id, doc, width: SIZE * 2, height: SIZE, colorSpace: 'linear', msaa: 1,
    originStep: 512, warm: true, steps: 90, stepWaitMs: 15,
    quality: { mode: 'off', asyncShaderCompile: false },
    count: [{ rgb: [0, 0, 0], tol: 2, atMost: 0 }],
    about: 'Distant split-screen views each retain coverage from the same endless terrain' });
}

{
  const id = 'oracle-terrain-endless-ortho-travel';
  const green = { r: 0.15, g: 0.8, b: 0.24, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 8, farPlane: 800 });
    view.components[0] = transform([0, 12, 0], axisAngle([1, 0, 0], -4));
    return [view, ambient(1), entity('Endless terrain', [transform([0, 0, 0]), { type: 'Terrain', data: {
      extent: 1, drawDistance: 480, height: 0, cellSize: 2, detail: 0.25, collision: false,
      layerColor0: green, layerColor1: green, layerColor2: green, layerColor3: green,
    } }])];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 1024, warm: true, steps: 40, uniform: true,
    setField: { entity: doc.entities[0].id, component: 'Transform', key: 'position.z', value: -8192, steps: 48 },
    expect: [0.2, 0.5, 0.8].map(y => ({ x: 0.5, y, rgb: [108, 231, 134], tol: 16 })),
    count: [{ rgb: [108, 231, 134], tol: 16, atLeast: Math.floor(SIZE * SIZE * 0.98) }],
    about: 'A shallow orthographic camera still sees endless ground after crossing a distant render origin' });
}

for (const far of [false, true]) {
  const id = `oracle-terrain-endless-lod-${far ? 'far' : 'near'}`;
  const worldX = far ? 2 ** 29 : 0;
  const tint = { r: 0.64, g: 0.48, b: 0.25, a: 1 };
  const material = 'oracle-terrain-endless-lod.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 2.6, nearPlane: 0.1, farPlane: 18 });
    view.components[0].data.position = { x: 1.375, y: 4, z: 0.6875 };
    const anchor = entity('Camera anchor', [transform([worldX, 0, -worldX])]);
    anchor.children = [view.id];
    view.parent = anchor.id;
    return [anchor, view, ambient(0.24), sun(sunAim(29, 85), 1.45),
      entity('Ripples in endless terrain', [transform([0, 0, 0]), { type: 'Terrain', data: {
        extent: 1, drawDistance: 24, cellSize: 0.0625, detail: 1, collision: false,
        provider: 'verify-terrain-lod-ripples', material: `/scenes/${material}`,
      } }])];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', msaa: 1, originStep: 16, warm: true, steps: 72, stepWaitMs: 12,
    // The periodic provider gives the two views the same heights and page layout. The near view supplies the reference for both.
    expect: [[44, 38, [124, 109, 80]], [111, 59, [228, 201, 151]], [170, 84, [255, 233, 175]], [216, 107, [255, 230, 173]],
      [77, 141, [109, 96, 70]], [133, 166, [243, 215, 161]], [183, 202, [110, 96, 71]], [223, 225, [110, 96, 71]]]
      .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 12 })),
    count: [{ rgb: [181, 160, 120], tol: 80, atLeast: SIZE * SIZE }],
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0,
      depthTest: true, depthWrite: true, properties: { u_antiTile: 0, u_relief: 0, u_macroVariation: 0,
        ...Object.fromEntries([0, 1, 2, 3].map(i => [`u_tint${i}`, tint])) } } },
    about: 'Endless terrain keeps the same detail transition close to and far from the world origin',
  });
}

{
  const id = 'oracle-terrain-low-detail-lod-seam';
  const width = 640, height = 360;
  const tint = { r: 0.15, g: 0.8, b: 0.24, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 40, nearPlane: 0.1, farPlane: 220, clearFlags: 3 });
    view.components[0] = transform([43, 24, 22], mulQ(axisAngle([0, 1, 0], 90), axisAngle([1, 0, 0], -15)));
    return [view, ambient(1), entity('Ridges', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 256, sizeZ: 256, height: 50, cellSize: 1, detail: 0.25, collision: false,
      heightmap: '/scenes/oracle-terrain-low-detail-lod-seam.png',
      layerColor0: tint, layerColor1: tint, layerColor2: tint, layerColor3: tint,
    } }])];
  });
  // 56 frames at 640x360: 14 s on a software rasteriser with cores to spare, past 45 s on a runner's two.
  TERRAIN_SCENES.push({ id, doc, width, height, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 56, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false },
    // The first three points fell in separate holes between LOD 0 and LOD 2. The fourth is an interior reference.
    expect: [[134, 158], [320, 178], [410, 180], [320, 330]].map(([x, y]) => ({
      x: x / (width - 1), y: y / (height - 1), rgb: [109, 223, 133], tol: 12,
    })),
    about: 'Low-detail terrain closes the common edges where distant coarse patches meet its nearby ridges' });
}

for (const directional of [false, true]) {
  const id = directional ? 'oracle-terrain-relief-page-border' : 'oracle-terrain-ortho-lod-seam';
  const width = 640, height = 360;
  const tint = directional ? { r: 0.45, g: 0.45, b: 0.45, a: 1 } : { r: 0.15, g: 0.8, b: 0.24, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 65, farPlane: 2300 });
    view.components[0] = transform([0, 137, -8192], axisAngle([1, 0, 0], -4));
    const lights = directional ? [ambient(0.32, [0.83, 0.91, 1]), sun(sunAim(32, 128), 1.6, [1, 0.88, 0.72])] : [ambient(1)];
    return [view, ...lights, entity('Endless hills', [transform([0, 0, 0]), { type: 'Terrain', data: {
      extent: 1, drawDistance: 1700, height: 110, cellSize: 3, detail: 1, collision: false,
      sizeX: 1200, sizeZ: 1200, seed: 214, frequency: 3.2, octaves: 5, persistence: 0.48, ridged: 0.25,
      layerColor0: tint, layerColor1: tint, layerColor2: tint, layerColor3: tint,
    } }])];
  });
  // All four default layer textures are white. Relief is flat and should leave the painted slopes in their ordinary lighting range.
  const lit = directional ? { rgb: [170, 153, 136], tol: 42 } : { rgb: [108, 231, 134], tol: 20 };
  // 48 frames of 1200-cell hills at 640x360: 14 s on a software rasteriser with cores to spare, past 45 s on a runner's two.
  TERRAIN_SCENES.push({ id, doc, width, height, colorSpace: 'linear', outputTransform: directional ? 'neutral' : undefined,
    originStep: 1024, warm: true, steps: 48, msaa: 1, uniform: true, count: [{ ...lit, atLeast: width * height }],
    about: directional ? 'Grazing hills with flat relief keep their ordinary lighting at the atlas border'
      : 'Shallow orthographic hills cover the entire frame across resident LOD seams' });
}

{
  const id = 'oracle-planet-sea-translated-parent';
  const doc = scene(id, () => {
    const planet = x => entity('Planet', [transform([x, 0, 0]), { type: 'Planet', data: {
      radius: 18, cellSize: 2, detail: 0.25, provider: 'verify-flat-planet', collision: false,
      sea: true, seaLevel: 7, seaWaveSteepness: 0, seaColor: { r: 0.04, g: 0.24, b: 0.7, a: 1 },
      // Said rather than left to the defaults, which follow the project's world units.
      macroScale: 90, seaWaveLength: 30, seaShallowDepth: 8,
    } }]);
    const reference = planet(-50);
    const parent = entity('Rotated and scaled group', [transform([50, 0, 0], axisAngle([0, 1, 0], 28), [1.8, 0.55, 0.65])]);
    const child = planet(0);
    child.parent = parent.id;
    parent.children.push(child.id);
    return [camera({ clearFlags: 3, farPlane: 800 }), ambient(1), reference, parent, child];
  });
  const pairs = [[0, 0], [-12, 0], [21, 0], [0, 21], [35, 0]].map(([x, z]) => {
    const left = probe(-50 + x, z), right = probe(50 + x, z);
    return [left.x, left.y, right.x, right.y];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 32,
    expect: [
      { ...probe(-50, 0), rgb: [98, 156, 202], tol: 8 },
      { ...probe(85, 0), rgb: [0, 0, 0], tol: 2 },
    ],
    twins: { pairs, tol: 4 },
    about: 'An inherited scale and rotation cannot stretch a planet’s ground or sea away from its radius',
  });
}

{
  const id = 'oracle-terrain-fractional-edge-height';
  const span = 32.5, height = 520, width = 1024, heightPixels = 256;
  const rampTop = 224 / 255 * height;
  const heightAt = (x) => (x / span + 0.5) * rampTop;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 5, farPlane: 800 });
    view.components[0].data.position.y = 600;
    const witness = (x, dy) => mesh('Height witness', 'cube', [x, heightAt(x) + dy - 0.005, 0],
      [0.001, 0.0001, 0.02], [0, 1, 0], { lit: false });
    return [
      view, ambient(1),
      entity('Sloped terrain', [transform([0, 0, 0]), { type: 'Terrain', data: {
        heightmap: '/scenes/oracle-terrain-projected-normal-ramp.png', height, sizeX: span, sizeZ: 32,
        detail: 0.25, cellSize: 1, collision: false, layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
      } }]),
      witness(-16.18, 0.75), witness(16.18, -0.75),
    ];
  });
  const screenX = x => 0.5 + x / 40;
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24, width, height: heightPixels,
    expect: [
      { x: screenX(-16.18), y: 0.5, rgb: [0, 255, 0], tol: 4 },
      { x: screenX(16.18), y: 0.5, rgb: [246, 58, 58], tol: 14 },
    ], about: 'A clipped terrain patch keeps the authored ramp height where the area edge falls between page samples' });
}

{
  const id = 'oracle-terrain-colour-boundary';
  const originX = -160.25, span = 30.09999;
  const edgeX = Math.fround(originX + Math.fround(span) / 2);
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    // Magnify the rounding error at the positive edge of a translated fractional span.
    const view = camera({ clearFlags: 3, orthoSize: 0.00015, farPlane: 50 });
    view.components[0].data.position = { x: edgeX, y: 10, z: 0 };
    return [
      view, ambient(1),
      entity('Finite ground', [transform([originX, 0, 0]), { type: 'Terrain', data: {
        sizeX: span, sizeZ: 28, height: 0, cellSize: 1, collision: false,
        heightmap: '/scenes/terrain-paint/height.png',
        layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
      } }]),
      mesh('Underneath', 'cube', [edgeX, -0.5, 0], [0.1, 0.002, 0.1], [0, 1, 0], { lit: false }),
    ];
  });
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', msaa: 1, originStep: 1024, warm: true, steps: 30, stepWaitMs: 20,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: [
      { x: 104 / (SIZE - 1), y: 0.5, rgb: [246, 23, 23], tol: 8 },
      { x: 123 / (SIZE - 1), y: 0.5, rgb: [246, 23, 23], tol: 8 },
      { x: 143 / (SIZE - 1), y: 0.5, rgb: [0, 255, 0], tol: 4 },
    ],
    about: 'The shared clipped terrain mesh reaches the fractional border without colour discarding covered pixels',
  });
}

for (const spherical of [false, true]) {
  const id = `oracle-${spherical ? 'planet' : 'terrain'}-root-detail`;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const colors = { layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red };
  const x = spherical ? 32 * Math.sin(Math.PI / 64) : 1;
  // The green witness sits under the odd grid vertex, above the chord obtained by dropping it.
  const y = spherical ? 31.94 : 3;
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: 4, farPlane: 500 }), ambient(1),
    entity('Ground', [transform([0, 0, 0]), spherical
      ? { type: 'Planet', data: { radius: 32, detail: 0.25, cellSize: 3, provider: 'verify-flat-planet', collision: false, ...colors } }
      : { type: 'Terrain', data: { heightmap: '/scenes/oracle-terrain-root-detail.png', height: 8, sizeX: 32, sizeZ: 32,
        detail: 0.25, cellSize: 1, collision: false, ...colors } }]),
    mesh('Witness', 'cube', [x, y - 0.01, 0], [0.004, 0.0002, 0.01], [0, 1, 0], { lit: false }),
  ]);
  // The flat field kept whole hides the unlit witness and covers the frame in its one red: that colour is the answer, counted.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12, uniform: !spherical,
    ...(spherical ? {} : { count: [{ rgb: [255, 0, 0], tol: 28, atLeast: 60000 }] }),
    expect: [{ x: 0.5 + x / 8, y: 0.5, rgb: [255, 0, 0], tol: 28 }],
    about: 'The selected root patch keeps the odd grid vertex when viewed from beyond its morph range' });
}

for (const spherical of [false, true]) {
  const id = `oracle-${spherical ? 'planet' : 'terrain'}-lod-height-range`;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const colors = { layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red };
  const x = spherical ? 32 * Math.sin(Math.PI / 128) : 1;
  const y = spherical ? 31.986 : 12;
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize: 4, farPlane: 600 });
    if (spherical) eye.components[0].data.position.y = 100;
    return [eye, ambient(1), entity('Ground', [transform([0, 0, 0]), spherical
      ? { type: 'Planet', data: { radius: 32, detail: 0.25, cellSize: 1, provider: 'verify-wide-height-range', collision: false, ...colors } }
      : { type: 'Terrain', data: { heightmap: '/scenes/oracle-terrain-lod-height-range.png', height: 480, sizeX: 64, sizeZ: 64,
        detail: 1, cellSize: 1, collision: false, ...colors } }]),
    mesh('Witness', 'cube', [x, y - 0.01, 0], [0.004, 0.0002, 0.01], [0, 1, 0], { lit: false })];
  });
  // With the unlit witness fully behind the ridge, the ambient-lit red field can cover the frame in one colour.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 20, uniform: !spherical,
    ...(spherical ? {} : { count: [{ rgb: [255, 0, 0], tol: 35, atLeast: 60000 }] }),
    expect: [{ x: 0.5 + x / 8, y: 0.5, rgb: [255, 0, 0], tol: 35 }],
    about: 'A fine patch retains its near-eye grid while the eye is within the terrain height range' });
}

for (const [view, altitude, orthoSize] of [['low', 100, 8], ['high', 1200, 8], ['wide', 1200, 80]]) {
  const id = `oracle-terrain-ortho-lod-${view}`;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize, farPlane: 1800 });
    eye.components[0].data.position.y = altitude;
    return [eye, ambient(1), entity('Ridges one cell wide', [transform([0, 0, 0]), { type: 'Terrain', data: {
      heightmap: '/scenes/oracle-terrain-lod-height-range.png', height: 480, sizeX: 64, sizeZ: 64,
      detail: 1, cellSize: 1, collision: false,
      layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
    } }]), mesh('Plane between the tops and valleys', 'cube', [0, 12, 0], [0.2, 0.0002, 0.2], [0, 1, 0], { lit: false })];
  });
  const wide = view === 'wide';
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 30, expect: [
    { x: 0.5 + 1 / (2 * orthoSize), y: 0.5, rgb: wide ? [0, 255, 0] : [255, 0, 0], tol: 28 },
    { x: 0.5, y: 0.5, rgb: [0, 255, 0], tol: 4 },
  ], about: wide ? 'Zooming out coarsens the terrain in an orthographic view' : 'Orthographic terrain at the same zoom keeps its ridges at different camera heights' });
}

for (const [view, distance] of [['low', 40], ['high', 480]]) {
  const id = `oracle-foliage-orthographic-streaming-${view}`;
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize: 35, farPlane: 900 });
    eye.components[0] = transform([0, distance * Math.sqrt(3) / 2, distance / 2], axisAngle([1, 0, 0], -60));
    return [eye, ambient(0.65), sun(sunAim(55, 45), 0.6),
      mesh('Soil', 'cube', [0, -1, 0], [2, 0.02, 2], [0.11, 0.061, 0.032], { lit: false }),
      entity('Grass field', [transform([0, 0, 0]), { type: 'Foliage', data: {
        sizeX: 136, sizeZ: 112, cellSize: 20, count: 36, seed: 5, minScale: 0.9, maxScale: 1.25,
        bladeHeight: 5.5, bladeWidth: 1.65, bladeLean: 0.55, lodDistance: 68, drawDistance: 85, castShadows: false,
      } }]),
    ];
  });
  // Count grass colors without depending on subpixel edges of individual blades.
  const count = [{ rgb: [122, 139, 96], tol: 20, atLeast: 3000 }];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 48, stepWaitMs: 15, count,
    about: 'The same orthographic ground footprint stays populated when the camera moves back along an angled view ray' });
}

for (const [view, orthoSize] of [['near', 35], ['wide', 95]]) {
  const id = `oracle-foliage-orthographic-band-${view}`;
  const material = 'oracle-foliage-orthographic-band.esmaterial';
  const source = TERRAIN_SCENES.find(o => o.id === 'oracle-foliage-orthographic-streaming-low');
  const doc = structuredClone(source.doc);
  doc.name = id;
  doc.entities[0].components[1].data.orthoSize = orthoSize;
  Object.assign(doc.entities.at(-1).components[1].data, {
    material: `/scenes/${material}`, farKeep: 0.42, farGrow: 3.2, farLevels: 1,
  });
  const files = view === 'near' ? { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_baseColor: { r: 0.10, g: 0.29, b: 0.08, a: 1 }, u_tipColor: { r: 0.49, g: 0.66, b: 0.18, a: 1 },
      u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0, u_groundNormal: 0,
    },
  } } : undefined;
  // A wide frame keeps a visible cover of blades without the extra cover
  // from drawing the full mesh over the far mesh.
  const count = [{ rgb: [115, 142, 75], tol: 28,
    ...(view === 'near' ? { atLeast: 7000 } : { atLeast: 1000, atMost: 3500 }) }];
  TERRAIN_SCENES.push({ ...source, id, doc, files, count,
    about: 'Orthographic foliage draws a single level of detail per field cell' });
}

for (const faceEye of [false, true]) {
  const id = `oracle-foliage-orthographic-facing-${faceEye ? 'on' : 'off'}`;
  const material = id + '.esmaterial';
  const source = TERRAIN_SCENES.find(o => o.id === 'oracle-foliage-orthographic-band-near');
  const doc = structuredClone(source.doc);
  doc.name = id;
  const pitch = 42 * Math.PI / 180;
  doc.entities[0].components[0] = transform([0, 85 * Math.sin(pitch), 85 * Math.cos(pitch)], axisAngle([1, 0, 0], -42));
  doc.entities.at(-1).components[1].data.material = `/scenes/${material}`;
  const base = Object.values(source.files)[0];
  const files = { [material]: { ...base, properties: { ...base.properties, u_bladeFaceEye: Number(faceEye) } } };
  // Looking across the field, the turned blades expose more of their faces.
  const count = [{ rgb: [115, 142, 75], tol: 28,
    ...(faceEye ? { atLeast: 16000 } : { atLeast: 13000, atMost: 15750 }) }];
  TERRAIN_SCENES.push({ ...source, id, doc, files, count,
    about: faceEye ? 'Grass with camera-facing blades turns toward a parallel view direction'
      : 'Grass with camera-facing disabled keeps its authored orientation' });
}

for (const [view, distance, faceEye] of [['on', 100, true], ['on-raised', 230, true], ['off', 100, false]]) {
  const id = `oracle-foliage-orthographic-flower-${view}`;
  const material = 'oracle-foliage-orthographic-flower.esmaterial';
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize: 29, farPlane: 900 });
    const pitch = 27 * Math.PI / 180;
    eye.components[0] = transform([0, distance * Math.sin(pitch), distance * Math.cos(pitch)], axisAngle([1, 0, 0], -27));
    return [eye, ambient(0.85), sun(sunAim(56, 35), 0.45),
      mesh('Soil', 'cube', [0, -1, 0], [2, 0.02, 2], [0.063, 0.038, 0.022], { lit: false }),
      entity('Flower field', [transform([0, 0, 0]), { type: 'Foliage', data: {
        mesh: '/scenes/oracle-foliage-flower.esmesh', material: `/scenes/${material}`,
        sizeX: 74, sizeZ: 96, cellSize: 20, count: 9, seed: 6, minScale: 0.85, maxScale: 1.15,
        lodDistance: 90, drawDistance: 115, farCards: false, farLevels: 1, faceEyeNear: faceEye ? 0.65 : 0,
        faceEye: Number(faceEye), castShadows: false,
      } }]),
    ];
  });
  const files = view === 'on' ? { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_baseColor: { r: 0.055, g: 0.22, b: 0.045, a: 1 }, u_tipColor: { r: 1, g: 0.53, b: 0.035, a: 1 },
      u_tipFrom: 0.88, u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0,
    },
  } } : undefined;
  // A head turned toward the view exposes the yellow face instead of its edge.
  const count = [{ rgb: [255, 199, 57], tol: 28,
    ...(faceEye ? { atLeast: 13000 } : { atLeast: 5000, atMost: 11000 }) }];
  TERRAIN_SCENES.push({ id, doc, files, colorSpace: 'linear', warm: true, steps: 48, stepWaitMs: 15, count,
    about: faceEye ? 'Orthographic plant heads face the view using zoom to choose the strength'
      : 'Plant heads keep their rest orientation when camera facing is disabled' });
}

for (const [view, distance] of [['low', 40], ['high', 550]]) {
  const id = `oracle-terrain-ortho-oblique-${view}`;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize: 8, farPlane: 1800 });
    const pitch = 65 * Math.PI / 180;
    eye.components[0] = transform([0, 2 + distance * Math.sin(pitch), distance * Math.cos(pitch)], axisAngle([1, 0, 0], -65));
    return [eye, ambient(1), entity('Ridges one cell wide', [transform([0, 0, 0]), { type: 'Terrain', data: {
      heightmap: '/scenes/oracle-terrain-lod-height-range.png', height: 64, sizeX: 64, sizeZ: 64,
      detail: 1, cellSize: 1, collision: false,
      layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
    } }]), mesh('Plane between the tops and valleys', 'cube', [0, 2, 0], [0.24, 0.0002, 0.24], [0, 1, 0], { lit: false })];
  });
  // At either end of the same view ray, the ridge tops must break through
  // the green reference plane while the valleys stay below it.
  const expect = [
    { x: 112 / (SIZE - 1), y: 0.5, rgb: [255, 0, 0], tol: 28 },
    { x: 128 / (SIZE - 1), y: 0.5, rgb: [0, 255, 0], tol: 4 },
    { x: 144 / (SIZE - 1), y: 0.5, rgb: [255, 0, 0], tol: 28 },
  ];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 30, expect,
    about: 'The same orthographic ground footprint holds its ridges when the camera moves back along an angled view ray' });
}

for (const [view, altitude] of [['low', 40], ['high', 500]]) {
  const id = `oracle-planet-ortho-lod-${view}`;
  const radius = 32, orthoSize = 2, offset = 0.4;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize, farPlane: 600 });
    eye.components[0].data.position = { x: offset, y: altitude, z: 0 };
    return [
      eye, ambient(1),
      entity('Planet', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius, cellSize: 1, detail: 0.25, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
        layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
      } }]),
      mesh('Plane above the coarse chord', 'cube', [0, 31.976, 0], [0.04, 0.0002, 0.04], [0, 1, 0], { lit: false }),
    ];
  });
  const x = radius * Math.sin(Math.PI / 128);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 80,
    expect: [{ x: 0.5 + (x - offset) / (2 * orthoSize), y: 0.5, rgb: [255, 0, 0], tol: 28 }],
    about: 'A planet viewed off-centre keeps the same fine curvature when an orthographic camera moves back along its viewing axis' });
}

{
  const id = 'oracle-planet-ortho-lod-clipped-limb';
  const radius = 32, orthoSize = 1.4, offset = 31;
  const ochre = { r: 0.77, g: 0.41, b: 0.13, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize, farPlane: 1.8 });
    eye.components[0].data.position = { x: offset, y: 2, z: 0 };
    return [eye, ambient(0.3), sun(sunAim(30, 70), 1, undefined, { meshShadows: false }),
      entity('Planet at the clipped limb', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius, cellSize: 0.085, detail: 0.35, provider: 'verify-planet-clipped-ridges', collision: false, macroVariation: 0,
        layerColor0: ochre, layerColor1: ochre, layerColor2: ochre, layerColor3: ochre,
      } }]),
    ];
  });
  // Short-clip views still resolve the alternating peaks and gaps on the exposed rim.
  const expect = [[209, 37, [0, 0, 0]], [227, 37, [228, 174, 107]], [206, 109, [218, 166, 102]], [228, 213, [233, 178, 109]]]
    .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 12 }));
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 80, expect,
    about: 'A short orthographic clip range selects ground detail near the visible planet limb' });
}

for (const seam of [false, true]) {
  const baseId = 'oracle-planet-shallow-rise' + (seam ? '-face-seam' : '');
  const radius = 2 ** 21;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  // Aim straight at the common edge of the +X and +Z faces in the seam case.
  const normal = seam ? [Math.SQRT1_2, 0, Math.SQRT1_2] : [0, 0, 1];
  const centre = normal.map(n => -Math.round(radius * n));
  const shellOffset = radius - Math.hypot(...centre);
  const yaw = axisAngle([0, 1, 0], seam ? 45 : 0);
  const at = (across, height) => [
    normal[2] * across + normal[0] * (shellOffset + height), 0,
    -normal[0] * across + normal[2] * (shellOffset + height),
  ];
  function plate(name, across, height, color) {
    const panel = mesh(name, 'cube', at(across, height), [0.02, 0.08, 0.0002], color, { lit: false });
    panel.components[0].data.rotation = yaw;
    return panel;
  }
  const buildScene = () => {
    const eye = camera({ projectionType: 0, fov: 50, nearPlane: 0.5, farPlane: 120, clearFlags: 3 });
    eye.components[0] = transform(at(0, 8), yaw);
    return [
      eye, ambient(1),
      entity('Planet', [transform(centre), { type: 'Planet', data: {
        radius, cellSize: 0.5, provider: 'verify-planet-shallow-rise', collision: false, macroVariation: 0,
        layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
      } }]),
      plate('Below the raised ground', -1.3, 0.025, [0, 1, 0]),
      plate('Above the raised ground', 1.3, 0.085, [0, 0, 1]),
    ];
  };
  for (const terrainAtlasSize of [2048, 512]) {
    const id = baseId + (terrainAtlasSize === 512 ? '-small-atlas' : '');
    TERRAIN_SCENES.push({ id, doc: scene(id, buildScene), colorSpace: 'linear', warm: true, steps: 96, stepWaitMs: 15,
      quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { terrainAtlasSize, planetDrawLevels: 12, renderScale: 1 } } },
      expect: [
        { x: 0.35, y: 0.5, rgb: [255, 23, 23], tol: 8 },
        { x: 0.5, y: 0.5, rgb: [255, 23, 23], tol: 8 },
        { x: 0.65, y: 0.5, rgb: [0, 0, 255], tol: 3 },
      ],
      // At the smaller budget, the mesh still approximates the curved surface at its edges.
      count: [
        { rgb: [0, 255, 0], tol: 3, atMost: terrainAtlasSize === 512 ? (seam ? 512 : 4800) : 0 },
        { rgb: [0, 0, 255], tol: 3, atLeast: 16500 },
      ],
      about: terrainAtlasSize === 512 ? 'A small atlas preserves near-ground detail and reduces occlusion errors along a lower reference plane'
        : seam ? 'Shallow terrain keeps its height across adjacent faces of a large planet'
        : 'Near a large planet, shallow terrain sits between two reference planes at different heights' });
  }
}

{
  const id = 'oracle-planet-local-cut-pan';
  const radius = 4096, height = 3;
  const startU = -109 / 110, v = 0.003;
  const radial = (u) => norm([Math.tan(u * Math.PI / 4), Math.tan(v * Math.PI / 4), 1]);
  const start = radial(startU).map(value => value * (radius + height));
  const normal = radial(startU + 0.0025);
  const finish = normal.map(value => value * (radius + height));
  const yaw = Math.atan2(normal[0], normal[2]);
  const pitch = -Math.asin(normal[1]);
  const rotation = mulQ(axisAngle([0, 1, 0], yaw * 180 / Math.PI), axisAngle([1, 0, 0], pitch * 180 / Math.PI));
  const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const at = (across, altitude) => normal.map((value, axis) => value * (radius + altitude) + right[axis] * across);
  function plate(name, across, altitude, color) {
    const panel = mesh(name, 'cube', at(across, altitude), [0.007, 0.03, 0.00016], color, { lit: false });
    panel.components[0].data.rotation = rotation;
    return panel;
  }
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ projectionType: 0, fov: 50, nearPlane: 0.2, farPlane: 100, clearFlags: 3 });
    eye.components[0] = transform(start, rotation);
    return [
      eye, ambient(1),
      entity('Planet', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius, cellSize: 0.05, provider: 'verify-planet-shallow-rise', collision: false, macroVariation: 0,
        layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
      } }]),
      plate('Below the ground', -0.45, 0.025, [0, 1, 0]),
      plate('Above the ground', 0.45, 0.085, [0, 0, 1]),
    ];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 110, stepWaitMs: 15,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { terrainAtlasSize: 512, planetDrawLevels: 12, renderScale: 1 } } },
    setField: { entity: doc.entities[0].id, component: 'Transform', key: 'position', value: { x: finish[0], y: finish[1], z: finish[2] }, steps: 2 },
    expect: [
      { x: 0.35, y: 0.5, rgb: [255, 23, 23], tol: 8 },
      { x: 0.65, y: 0.5, rgb: [0, 0, 255], tol: 3 },
    ],
    count: [{ rgb: [0, 0, 0], tol: 4, atMost: 0 }, { rgb: [0, 255, 0], tol: 3, atMost: 0 }],
    about: 'An eight-metre camera move keeps resident near-ground detail while replacement pages load in a small atlas' });
}

{

  const id = 'oracle-planet-tall-tree';
  const radius = 1048576, fov = 50;
  const red = { r: 1, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ projectionType: 0, fov, nearPlane: 20000, farPlane: 8 * radius, clearFlags: 3 });
    eye.components[0] = transform([0, 0, 3 * radius]);
    return [
      eye, ambient(0.85), sun(sunAim(35, 30), 0.35),
      mesh('Deep space', 'cube', [0, 0, -3 * radius], [8 * radius / 100, 8 * radius / 100, 1],
        [0.018, 0.034, 0.085], { lit: false, castShadows: false }),
      entity('Planet', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius, cellSize: 0.5, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
        layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
      } }]),
    ];
  });
  const projectedRadius = (SIZE / 2) * Math.tan(Math.asin(1 / 3)) / Math.tan(fov * Math.PI / 360);
  const discArea = Math.PI * projectedRadius ** 2;
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 24, stepWaitMs: 15,
    count: [{ rgb: [255, 0, 0], tol: 65, atLeast: Math.floor(0.99 * discArea), atMost: Math.ceil(1.01 * discArea) }],
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { planetDrawLevels: 1, terrainAtlasSize: 512, renderScale: 1 } } },
    expect: [
      { x: 0.5, y: 0.5, rgb: [255, 0, 0], tol: 25 },
      { x: 0.5, y: 0.25, rgb: [255, 0, 0], tol: 30 },
      { x: 0.25, y: 0.5, rgb: [255, 0, 0], tol: 30 },
      { x: 0.90, y: 0.5, rgb: encodeLinear8([0.018, 0.034, 0.085]), tol: 4 },
    ],
    about: 'A planet renders its whole sphere from orbit when requested surface detail gives the tree more than sixteen levels' });
}

{
  const id = 'oracle-planet-sun-horizon-slope';
  const neutral = { r: 0.8, g: 0.8, b: 0.8, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 80, farPlane: 1200, clearFlags: 3 });
    eye.components[0] = transform([0, 0, 1430]);
    return [
      eye, ambient(0.18), sun(sunAim(0, 259), 0.9, undefined, { meshShadows: false }),
      entity('Slope across the geometric horizon', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius: 1024, cellSize: 0.5, provider: 'verify-planet-horizon-slope', collision: false, macroVariation: 0,
        layerColor0: neutral, layerColor1: neutral, layerColor2: neutral, layerColor3: neutral,
      } }]),
    ];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 96, stepWaitMs: 15,
    expect: [
      { x: 0.275, y: 0.5, rgb: encodeLinear8([0.144, 0.144, 0.144]), tol: 6 },
      { x: 0.725, y: 0.5, rgb: [178, 178, 178], tol: 8 },
    ],
    about: 'The planet masks a below-horizon sun on the low slope while the high slope still sees sunlight' });
}

{
  const id = 'oracle-planet-morph-seam';
  const radius = 1024;
  const radial = 110, across = 96;
  const rotation = mulQ(axisAngle([0, 1, 0], 90), axisAngle([1, 0, 0], Math.atan2(radial - across, radial + across) * 180 / Math.PI));
  const position = [(radius + radial + across) * Math.SQRT1_2, (-radius - radial + across) * Math.SQRT1_2, 0];
  const red = { r: 1, g: 0.02, b: 0.02, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize: 8, farPlane: 350 });
    eye.components[0] = transform(position, rotation);
    return [eye, ambient(1), entity('Ridges crossing two planet faces', [transform([0, 0, 0]), {
      type: 'Planet', data: {
        radius, cellSize: 2, detail: 1, provider: 'verify-planet-morph-seam', collision: false, macroVariation: 0,
        layerColor0: red, layerColor1: red, layerColor2: red, layerColor3: red,
      },
    }])];
  });
  const expect = [0.25, 0.75].map(y => ({ x: 0.5, y, rgb: [255, 52, 52], tol: 20 }));
  const count = [{ rgb: [0, 0, 0], tol: 4, atMost: 0 }];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 120, stableRasterization: true, expect, count,
    about: 'Resident planet ridges stay closed along a reversed cube-face seam during an LOD morph' });
  const painted = 'oracle-planet-painted-seam';
  const paintedDoc = structuredClone(doc);
  paintedDoc.name = painted;
  paintedDoc.entities[0].components[1].data.orthoSize = 180;
  Object.assign(paintedDoc.entities[2].components[1].data, {
    provider: 'verify-planet-painted-seam', layerColor0: { r: 0.62, g: 0.22, b: 0.06, a: 1 },
    layerColor1: { r: 0.15, g: 0.61, b: 0.17, a: 1 },
  });
  // Sample the authored centre, feathered edges, and corners within and between coarse pages.
  const paintedExpect = [[247, 250, [203, 137, 78]], [48, 177, [135, 195, 111]], [112, 440, [140, 192, 110]],
    [436, 25, [141, 191, 109]], [474, 102, [137, 194, 110]], [36, 134, [196, 146, 82]], [475, 349, [193, 150, 85]],
    [252, 31, [165, 176, 100]], [259, 445, [160, 179, 102]]]
    .map(([x, y, rgb]) => ({ x: x / 511, y: y / 511, rgb, tol: 6 }));
  // Some 170 s on a runner's software rasteriser, and past the default 240 s on a slow one.
  TERRAIN_SCENES.push({ id: painted, doc: paintedDoc, width: 512, height: 512, colorSpace: 'linear', warm: true, steps: 120, watchdogMs: 420_000,
    stableRasterization: true, expect: paintedExpect,
    about: 'Planet paint fades across the fine and coarse page boundary without a sharpened band' });
  const moved = `${id}-moved`;
  const setField = { entity: doc.entities[0].id, component: 'Transform', key: 'position.z', value: 3.5, steps: 12 };
  TERRAIN_SCENES.push({ id: moved, doc: { ...doc, name: moved }, colorSpace: 'linear', warm: true, steps: 120,
    stableRasterization: true, expect, count, setField,
    about: 'A camera pan along a planet face seam keeps the resident ground closed' });

  const warp = 'oracle-planet-camera-warp';
  const warpDoc = structuredClone(doc);
  warpDoc.name = warp;
  const poses = [[0, 90], [0, -90], [0, 0], [0, 180], [85, 0], [-85, 0], [-24, 136], [26, 41], [70, 75], [-60, 160], [-45, 90], [40, 5]]
    .map(([pitch, yaw]) => {
      const { rotation, shines } = sunAim(pitch, yaw);
      return transform(shines.map(v => -1100 * v), rotation).data;
    });
  const warpCamera = warpDoc.entities[0];
  warpCamera.components[0].data = poses[0];
  const jumps = poses.slice(1).flatMap(({ position, rotation }, i) => [
    { entity: warpCamera.id, component: 'Transform', key: 'position', value: position, steps: 0 },
    { entity: warpCamera.id, component: 'Transform', key: 'rotation', value: rotation, steps: i === poses.length - 2 ? 2 : 32 },
  ]);
  const quality = { mode: 'low', asyncShaderCompile: false, profiles: { low: { terrainAtlasSize: 512, planetDrawLevels: 12 } } };
  // The last pose looks at nothing but ground, so the frame is the ground's one colour.
  const covered = [...count, { rgb: expect[0].rgb, tol: expect[0].tol, atLeast: SIZE * SIZE }];
  TERRAIN_SCENES.push({ id: warp, doc: warpDoc, colorSpace: 'linear', warm: true, steps: 64,
    stableRasterization: true, uniform: true, count: covered, expect, setField: jumps, quality,
    about: 'Repeated jumps around a planet keep complete coarse coverage in a small terrain atlas' });
}

{
  const id = 'oracle-terrain-orthographic-clipped-anchor';
  const green = { r: 0.15, g: 0.8, b: 0.24, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 24, farPlane: 40, clearFlags: 3 });
    view.components[0] = transform([0, 4, 0], axisAngle([1, 0, 0], -6));
    return [view, ambient(1), entity('Scene background', [transform([0, 0, 0]), { type: 'Canvas', data: {
      designResolution: { x: SIZE, y: SIZE }, backgroundColor: { r: 0.09, g: 0.2, b: 0.34, a: 1 },
    } }]), entity('Endless green ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
      extent: 1, height: 0, cellSize: 0.25, detail: 1, drawDistance: 22, collision: false,
      layerColor0: green, layerColor1: green, layerColor2: green, layerColor3: green,
    } }]), mesh('Reference boulder', 'sphere', [7, 0.9, -19], [0.044, 0.042, 0.05], [0.55, 0.38, 0.24], { lit: false })];
  });
  const setField = { entity: doc.entities[0].id, component: 'Transform', key: 'position.y', value: 16, steps: 90 };
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 50, setField,
    expect: [0.27, 0.5, 0.73].map(x => ({ x, y: 0.82, rgb: encodeLinear8([green.r, green.g, green.b]), tol: 12 })),
    about: 'A rising orthographic camera still draws visible ground when its centre ray meets terrain past the far clip plane' });
}

{
  const id = 'oracle-terrain-orthographic-road-height';
  const grass = { r: 0.16, g: 0.36, b: 0.10, a: 1 };
  const point = (id, x, z, yaw) => ({
    id, x, y: 4.5, z, rotation: { x: 0, y: yaw, z: 0 }, width: 5, sideFalloff: 4, endFalloff: 4,
    layer: -1, raise: true, lower: true, mesh: '', material: '',
  });
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 36, farPlane: 500, clearFlags: 3 });
    view.components[0].data.position.y = 72;
    return [view, ambient(1), sun(sunAim(38, 45), 0.65, undefined, { meshShadows: false }),
      entity('Rolling ground and road', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 96, sizeZ: 96, height: 16, heightmap: '/scenes/oracle-terrain-low-detail-lod-seam.png',
        cellSize: 1, detail: 1, collision: false,
        layerColor0: grass, layerColor1: grass, layerColor2: grass, layerColor3: grass,
        landscapeSpline: {
          points: [point(1, -42, -12, 44), point(2, 0, 0, 0), point(3, 42, 12, 44)],
          segments: [1, 2].map(i => ({
            id: i, start: { point: i, tangent: 42, socket: '' }, end: { point: i + 1, tangent: 42, socket: '' },
            layer: -1, raise: true, lower: true, flipped: false, seed: i, castShadow: false, hidden: false,
            drawDistance: 100, sortPriority: 0, collisionProfile: 'None', stream: false,
            meshes: [{ mesh: '/scenes/lightmap-quad-lit.esmesh', material: '', center: true, scaleToWidth: true,
              offset: { x: 0, y: 0, z: 2.6 }, scale: { x: 1, y: 1, z: 1 }, forward: 'X', up: 'Z' }],
          })),
        },
      } }])];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 48, stepWaitMs: 15,
    setField: { entity: doc.entities[0].id, component: 'Transform', key: 'position.y', value: 240, steps: 18 },
    expect: [{ x: 0.5, y: 0.5, rgb: [255, 255, 255], tol: 12 }],
    about: 'A spline road remains visible when an orthographic camera rises without changing zoom' });
}

{
  const id = 'oracle-foliage-orthographic-clipped-anchor';
  const ground = TERRAIN_SCENES.find(o => o.id === 'oracle-terrain-orthographic-clipped-anchor');
  const doc = structuredClone(ground.doc);
  doc.name = id;
  const data = doc.entities.find(e => e.name === 'Endless green ground').components[1].data;
  const soil = { r: 0.12, g: 0.075, b: 0.045, a: 1 };
  for (const index of [0, 1, 2, 3]) data[`layerColor${index}`] = soil;
  doc.entities.push({
    id: doc.entities.length, name: 'Grass on the visible ground', parent: null, children: [], visible: true,
    components: [transform([0, 0, -22]), { type: 'Foliage', data: {
      sizeX: 56, sizeZ: 42, cellSize: 8, count: 22, seed: 5, minScale: 0.8, maxScale: 1.2,
      bladeHeight: 3.2, bladeWidth: 0.85, bladeLean: 0.32, lodDistance: 32, drawDistance: 62, castShadows: false,
    } }],
  });
  TERRAIN_SCENES.push({ ...ground, id, doc, expect: [], stepWaitMs: 15,
    count: [{ rgb: [122, 139, 96], tol: 34, atLeast: 1500 }],
    about: 'Grass remains on visible terrain after a shallow orthographic camera rises past its centre ray’s ground intersection' });
}

{
  const id = 'oracle-terrain-translation-frame';
  const colour = { r: 0.8, g: 0.02, b: 0.02, a: 1 };
  const doc = scene(id, () => {
    const parent = entity('Rotated and scaled group', [transform([0, 12, 0], { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
      { x: 1.5, y: 0.5, z: 0.75 })]);
    const terrain = entity('Wide terrain', [transform([8, 0, 0]), { type: 'Terrain', data: {
      sizeX: 160, sizeZ: 48, height: 0, cellSize: 1, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png',
      layerColor0: colour, layerColor1: colour, layerColor2: colour, layerColor3: colour,
    } }]);
    parent.children.push(terrain.id);
    terrain.parent = parent.id;
    return [camera({ clearFlags: 3 }), ambient(1), parent, terrain];
  });
  // The parent carries the terrain's origin to (0, 12, -12). Its 160 × 48 footprint stays aligned to the world axes.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12,
    expect: [[55, -12, [223, 45, 45]], [0, -12, [223, 45, 45]], [0, -52, [0, 0, 0]], [0, 28, [0, 0, 0]]]
      .map(([x, z, rgb]) => ({ ...probe(x, z), rgb, tol: 8 })),
    about: 'A child terrain uses its composed world position while its footprint ignores inherited rotation and scale' });
}

{
  const id = 'oracle-terrain-dark-layer-tint';
  // The reference PNG stores these bytes. A solid white layer tinted by their linear values should draw the same color.
  const darkTint = [10, 25, 48].map(byte => srgbDecode(byte / 255));
  const terrain = (name, x, soil) => entity(name, [transform([x, 0, 0]), { type: 'Terrain', data: {
    sizeX: 70, sizeZ: 80, height: 1, cellSize: 3, detail: 1, collision: false,
    heightmap: '/scenes/terrain-paint/height.png', splatmap: '/scenes/terrain-paint/splat.png',
    layers: [`/scenes/${soil}`, `/scenes/${soil}`],
  } }]);
  const untinted = `${id}-reference.esterrainlayer`;
  const tinted = `${id}-dark.esterrainlayer`;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, farPlane: 200 });
    view.components[0].data.position.y = 40;
    return [view, ambient(1), terrain('Textured reference', -48, untinted), terrain('Tinted layer', 48, tinted)];
  });
  const left = probe(-48, 0), right = probe(48, 0);
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12,
    files: {
      [untinted]: { ...layer(2), albedo: `/scenes/${id}.png` },
      [tinted]: { ...layer(2), tint: darkTint },
    },
    twins: { pairs: [[left.x, left.y, right.x, right.y]], tol: 2 },
    about: 'A dark terrain-layer tint is multiplied in linear light before the sRGB texture is uploaded',
  });
}

{
  const id = 'oracle-planet-projection-fade';
  const soil = `${id}.esterrainlayer`;
  const radius = 128, z = 37.5, tile = 50, half = 5;
  const projectionWeights = x => {
    const ySquared = radius * radius - x * x - z * z;
    const powers = [x ** 6, ySquared ** 3, z ** 6];
    const sum = powers.reduce((a, b) => a + b, 0);
    return powers.map(weight => weight / sum);
  };
  // Centre the view on the 4% side-projection cutoff of a smooth sphere.
  let low = 0, high = radius * 0.75;
  for (let i = 0; i < 26; i++) {
    const mid = (low + high) * 0.5;
    if (projectionWeights(mid)[0] < 0.04) low = mid;
    else high = mid;
  }
  const center = (low + high) * 0.5;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: half, farPlane: 200 });
    Object.assign(view.components[0].data.position, { x: center, y: 156, z });
    return [view, ambient(1), entity('Planet with contrasting projections', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius, cellSize: 0.75, detail: 1, provider: 'verify-flat-planet', macroVariation: 0, collision: false, layers: [`/scenes/${soil}`],
    } }])];
  });
  // The two unmixed colours in the planet layer-distance fixture under the same ambient light.
  const blue = [44, 104, 171].map(v => srgbDecode(v / 255));
  const ochre = [234, 157, 61].map(v => srgbDecode(v / 255));
  const expect = [64, 116, 140, 190].map(px => {
    const x = center + ((px + 0.5) / SIZE * 2 - 1) * half;
    const [sideWeight, topWeight] = projectionWeights(x).map(weight => weight * smoothstep(0.02, 0.04, weight));
    const side = sideWeight / (sideWeight + topWeight);
    const rgb = encodeLinear8(blue.map((value, channel) => value * (1 - side) + ochre[channel] * side));
    return { x: px / (SIZE - 1), y: 128 / (SIZE - 1), rgb, tol: 5 };
  });
  TERRAIN_SCENES.push({ id, doc, files: { [soil]: { ...layer(tile), albedo: '/scenes/oracle-planet-perspective-layer-distance.png' } },
    colorSpace: 'linear', runtimeTextures: true, warm: true, msaa: 1, steps: 36, stepWaitMs: 10, expect,
    twins: { pairs: [[116, 128, 140, 128].map(px => px / (SIZE - 1))], tol: 4 },
    about: 'A contrasting side projection fades in continuously across a curved planet instead of drawing a contour at the tap cutoff' });
}

{
  const id = 'oracle-planet-layer-roughness';
  const smooth = `${id}-smooth.esterrainlayer`, rough = `${id}-rough.esterrainlayer`;
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const planet = (name, x, layers) => entity(name, [transform([x, 0, 0]), { type: 'Planet', data: {
    radius: 28, cellSize: 4, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
    layerColor0: black, layerColor1: black, layerColor2: black, layerColor3: black, layers,
  } }]);
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), sun(sunAim(90, 180), 0.65, undefined, { meshShadows: false }),
    planet('Smooth layer', -64, [`/scenes/${smooth}`]),
    planet('Colour only', 0, []),
    planet('Rough layer', 64, [`/scenes/${rough}`]),
  ]);
  // Black albedo isolates the solar highlight. The colour-only planet keeps its material roughness.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 30, runtimeTextures: true,
    files: { [smooth]: { ...layer(4), tint: [0, 0, 0], roughness: 0.33 }, [rough]: { ...layer(4), tint: [0, 0, 0], roughness: 0.8 } },
    expect: [[-64, 136], [0, 15], [64, 22]].map(([x, brightness]) => ({
      ...probe(x, 0), rgb: [brightness, brightness, brightness], tol: 5,
    })),
    about: 'A planet lit by the sun shows the gloss of its terrain layers and keeps the default for colour-only ground',
  });
}

{
  const id = 'oracle-planet-perspective-layer-distance';
  const surface = `${id}.esterrainlayer`;
  const radius = 128;
  const make = (name, farEyeFirst) => scene(name, () => [
    ...[12, 220].map((distance, i) => {
      const view = camera({ projectionType: 0, fov: 2 * Math.atan(7 / distance) * 180 / Math.PI,
        nearPlane: 0.1, farPlane: 300, clearFlags: 3, priority: farEyeFirst ? 1 - i : i,
        viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.components[0].data.position.y = radius + distance;
      return view;
    }),
    ambient(1),
    entity('Planet painted with one repeating layer', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius, cellSize: 512, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0, layers: [`/scenes/${surface}`],
    } }]),
  ]);
  // Both views must keep their paint when the camera used to select the planet's patches changes.
  const expect = [[16, [44, 104, 171]], [29, [234, 157, 61]], [103, [234, 157, 61]],
    [272, [195, 141, 115]], [285, [234, 157, 61]], [359, [150, 126, 144]], [453, [150, 126, 144]]]
    .map(([x, rgb]) => ({ x: x / 511, y: 128 / 255, rgb, tol: 6 }));
  for (const farEyeFirst of [false, true]) {
    const name = farEyeFirst ? `${id}-reverse` : id;
    TERRAIN_SCENES.push({ id: name, doc: make(name, farEyeFirst), width: 512, height: 256, colorSpace: 'linear', runtimeTextures: true,
      warm: true, steps: 60, stepWaitMs: 10, msaa: 1, expect,
      files: { [surface]: { ...layer(4), albedo: `/scenes/${id}.png` } },
      about: 'Each perspective view of the same planet uses its own distance for the layer repeat' });
  }
}

{
  const id = 'oracle-planet-wide-repeat-fade';
  const soil = `${id}.esterrainlayer`;
  const radius = 10000;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 65, nearPlane: 0.1, farPlane: 300, clearFlags: 3 });
    view.components[0].data.position.y = radius + 72;
    return [view, ambient(1), entity('Planet with high-contrast repeats', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius, cellSize: 2, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
      layers: [`/scenes/${soil}`],
    } }])];
  });
  // Each pair crosses the 1% wide-repeat cutoff while remaining in the same
  // dark near stripe. The corresponding wide stripe is bright.
  const pairs = [[188, 234, 188, 241], [190, 233, 190, 240], [192, 231, 192, 238]]
    .map(pair => pair.map(px => px / (SIZE - 1)));
  const expect = [[190, 233, 25], [190, 240, 25], [205, 214, 255]].map(([x, y, value]) =>
    ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: [value, value, value], tol: 4 }));
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 38, stepWaitMs: 10, msaa: 1,
    files: { [soil]: { ...layer(10), albedo: `/scenes/${id}.png` } },
    expect, twins: { pairs, tol: 3 },
    about: 'The wider detail repeat starts without a hard ring crossing dark stripes on the planet' });
}

for (const overviewFirst of [false, true]) {
  const id = `oracle-planet-orthographic-layer-zoom${overviewFirst ? '-reverse' : ''}`;
  const surface = 'oracle-planet-orthographic-layer-zoom.esterrainlayer';
  const shift = 2 ** 28;
  const doc = scene(id, () => [
    ...[7, 85].map((orthoSize, i) => {
      const view = camera({ orthoSize, nearPlane: 0.1, farPlane: 400, clearFlags: 3,
        priority: overviewFirst ? 1 - i : i, viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.components[0].data.position = { x: shift, y: 320, z: shift };
      return view;
    }),
    ambient(1),
    entity('Planet with a repeating layer', [transform([shift, 0, shift]), { type: 'Planet', data: {
      radius: 128, cellSize: 512, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
      layers: [`/scenes/${surface}`],
    } }]),
  ]);
  // The near view keeps its high-contrast stripes. The overview always mixes in its wide repeat.
  const expect = [[58, [44, 104, 171]], [101, [234, 157, 61]],
    [285, [150, 126, 144]], [453, [225, 153, 79]]]
    .map(([x, rgb]) => ({ x: x / 511, y: 128 / 255, rgb, tol: 6 }));
  TERRAIN_SCENES.push({ id, doc, width: 512, height: 256, colorSpace: 'linear', runtimeTextures: true, originStep: 16,
    warm: true, steps: 30, stepWaitMs: 12, msaa: 1, expect,
    files: { [surface]: { ...layer(4), albedo: '/scenes/oracle-planet-perspective-layer-distance.png' } },
    about: 'An orthographic planet view keeps its layer texture scale when the camera selecting terrain patches changes' });
}

{
  const id = 'oracle-planet-local-layer-repeat';
  const surface = `${id}.esterrainlayer`;
  const radius = 2 ** 21;
  const direction = [0.6, 0.8, 0];
  const centre = direction.map(value => -Math.round(radius * value));
  const altitude = radius - Math.hypot(...centre) + 8;
  const rotation = mulQ(axisAngle([0, 1, 0], 90), axisAngle([1, 0, 0], -Math.asin(direction[1]) * 180 / Math.PI));
  const make = name => scene(name, () => {
    const eye = camera({ projectionType: 0, fov: 12, nearPlane: 0.5, farPlane: 120, clearFlags: 3 });
    eye.components[0] = transform(direction.map(value => altitude * value), rotation);
    return [eye, ambient(1),
      entity('Planet with short texture repeats', [transform(centre), { type: 'Planet', data: {
        radius, cellSize: 0.5, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0, layers: [`/scenes/${surface}`],
      } }]),
    ];
  });
  // Both render origins must see the same alternating repeats. At the old planet-relative float precision, three of these land in one stripe.
  const expect = [[64, 34, [234, 157, 61]], [64, 57, [197, 142, 113]], [64, 78, [234, 157, 61]],
    [64, 134, [172, 133, 133]], [128, 160, [157, 128, 141]], [224, 51, [190, 139, 120]]]
    .map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 6 }));
  for (const [name, originStep] of [[id, 2], [`${id}-rebased`, 7]]) {
    TERRAIN_SCENES.push({ id: name, doc: make(name), width: 256, height: 256, originStep, colorSpace: 'linear', runtimeTextures: true,
      warm: true, steps: 96, stepWaitMs: 15, msaa: 1, expect,
      files: { [surface]: { ...layer(0.23), albedo: '/scenes/oracle-planet-perspective-layer-distance.png' } },
      about: 'Submetre texture repeats stay anchored to the surface of a large planet as the render origin changes' });
  }
}

{
  const id = 'oracle-planet-local-macro-noise';
  const radius = 2 ** 21, fov = 12;
  const direction = [0.6, 0.8, 0];
  const centre = direction.map(value => -Math.round(radius * value));
  const altitude = radius - Math.hypot(...centre) + 8;
  const eyePosition = direction.map(value => altitude * value);
  const rotation = mulQ(axisAngle([0, 1, 0], 90), axisAngle([1, 0, 0], -Math.asin(direction[1]) * 180 / Math.PI));
  const tint = { r: 0.8, g: 0.55, b: 0.32, a: 1 };
  const fract = x => x - Math.floor(x);
  const frequencies = [0.1031, 0.1030, 0.0973].map(Math.fround);
  const hash = cell => {
    const p = cell.map((v, axis) => fract(v * frequencies[axis]));
    const scatter = dot(p, [p[1] + 33.33, p[2] + 33.33, p[0] + 33.33]);
    return fract((p[0] + p[1] + 2 * scatter) * (p[2] + scatter));
  };
  const noise = p => {
    const cell = p.map(Math.floor);
    const f = p.map(v => smoothstep(0, 1, fract(v)));
    let value = 0;
    for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) {
      const corner = [x, y, z];
      const weight = corner.reduce((w, side, axis) => w * (side ? f[axis] : 1 - f[axis]), 1);
      value += hash(cell.map((v, axis) => v + corner[axis])) * weight;
    }
    return value;
  };
  const eyeLocal = sub(eyePosition, centre);
  const tanHalfFov = Math.tan(fov * Math.PI / 360);
  // Intersect each camera ray with the untextured sphere and evaluate the two noise octaves at the planet-relative hit in double precision.
  const expect = [24, 66, 104, 151, 197, 232].flatMap(x => [34, 107, 179, 218].map(y => {
    const screen = pixel => ((pixel + 0.5) / SIZE * 2 - 1) * tanHalfFov;
    const ray = rotate(rotation, norm([screen(x), -screen(y), -1]));
    const along = dot(eyeLocal, ray);
    const distance = -along - Math.sqrt(along * along - dot(eyeLocal, eyeLocal) + radius * radius);
    const hit = eyeLocal.map((v, axis) => v + ray[axis] * distance);
    const broad = noise(hit) * 0.6 + noise(hit.map(v => v * Math.fround(4.1) + 7)) * 0.4;
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8([tint.r, tint.g, tint.b].map(c => c * (0.7 + 0.6 * broad))), tol: 4 };
  }));
  for (const [name, originStep] of [[id, 2], [`${id}-rebased`, 7]]) {
    const doc = scene(name, () => {
      const eye = camera({ projectionType: 0, fov, nearPlane: 0.5, farPlane: 120, clearFlags: 3 });
      eye.components[0] = transform(eyePosition, rotation);
      return [eye, ambient(1), entity('Planet with one-metre colour variation', [transform(centre), { type: 'Planet', data: {
        radius, cellSize: 0.5, detail: 1, provider: 'verify-flat-planet', collision: false, macroScale: 1, macroVariation: 1,
        layerColor0: tint, layerColor1: tint, layerColor2: tint, layerColor3: tint,
      } }])];
    });
    TERRAIN_SCENES.push({ id: name, doc, colorSpace: 'linear', originStep, warm: true, steps: 96, stepWaitMs: 15, msaa: 1, expect,
      about: 'Fine planet colour variation stays continuous across the surface and independent of the render origin' });
  }
}

{
  const id = 'oracle-terrain-local-layer-repeat';
  const tile = 0.42, farScale = 2.75, half = 1.125;
  const centre = [2 ** 22, 0, -(2 ** 22)];
  const areaEdge = 2 ** 27 + 0.375;
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const stripe = (uv, wide) => {
    const u = uv - Math.floor(uv);
    // Sample the middle of each authored band, clear of the filtering footprints.
    return u > 0.10 && u < (wide ? 0.32 : 0.20) ? [34, 101, 170]
      : u > 0.57 && u < (wide ? 0.80 : 0.67) ? [234, 156, 55] : null;
  };
  for (const mode of ['live', 'baked', 'wide', 'legacy', 'legacy-wide', 'endless', 'endless-baked', 'endless-legacy',
                       'large-area', 'large-area-baked', 'large-area-legacy']) {
    const endless = mode.startsWith('endless');
    const largeArea = mode.startsWith('large-area');
    const baked = mode.endsWith('baked'), wide = mode.endsWith('wide'), legacy = mode.includes('legacy');
    const name = mode === 'live' ? id : `${id}-${mode}`;
    const surfaceMaterial = legacy ? `${id}-legacy.esmaterial` : material;
    const eyeHeight = wide ? 18 : 4;
    const cameraX = largeArea ? 2 ** 27 : centre[0] + 2;
    const cameraZ = largeArea ? 1.75 : centre[2] + 1.75;
    const doc = scene(name, () => {
      const view = camera({ clearFlags: 3, orthoSize: half, nearPlane: 0.1, farPlane: 32,
        ...(wide ? { projectionType: 0, fov: 2 * Math.atan(half / eyeHeight) * 180 / Math.PI } : {}) });
      view.components[0].data.position = { x: cameraX, y: eyeHeight, z: cameraZ };
      return [view, ambient(1), entity('Ground with short world-space repeats', [transform(endless || largeArea ? [0, 0, 0] : centre), { type: 'Terrain', data: {
        sizeX: 16, sizeZ: 16, cellSize: 0.125, height: 0, collision: false, material: `/scenes/${surfaceMaterial}`,
        ...(endless ? { extent: 1, drawDistance: 32 } : {}),
        ...(largeArea ? { sizeX: areaEdge * 2, resolution: 17 } : {}),
        ...(legacy ? {} : { layers: [`/scenes/${soil}`], virtualTexture: baked, virtualTextureFrom: 0 }),
      } }])];
    });
    const expect = [];
    for (let x = 16; x < SIZE - 16; x += wide ? 5 : 7) {
      const worldX = cameraX + ((x + 0.5) / SIZE * 2 - 1) * half;
      if (largeArea && worldX > areaEdge) {
        expect.push({ x: x / (SIZE - 1), y: 0.5, rgb: [0, 0, 0], tol: 2 });
        continue;
      }
      const nearBand = stripe(worldX / Math.fround(tile), wide);
      if (!nearBand) continue;
      // The perspective camera is beyond 40 tile periods, so the wide read supplies 65 percent of the colour.
      const wideBand = wide ? stripe(worldX / Math.fround(Math.fround(tile) * farScale) + 0.21, true) : nearBand;
      if (!wideBand) continue;
      const rgb = wide ? encodeLinear8(nearBand.map((c, i) =>
        0.35 * srgbDecode(c / 255) + 0.65 * srgbDecode(wideBand[i] / 255))) : nearBand;
      expect.push({ x: x / (SIZE - 1), y: 0.5, rgb, tol: 11 });
    }
    // The true boundary falls between pixels 170 and 171. Single-precision
    // terrain-local bounds would clip at the centre of the view instead.
    if (largeArea) {
      expect.push({ x: 170 / (SIZE - 1), y: 0.5, rgb: [234, 156, 55], tol: 11 });
      expect.push({ x: 171 / (SIZE - 1), y: 0.5, rgb: [0, 0, 0], tol: 2 });
    }
    TERRAIN_SCENES.push({ id: name, doc, colorSpace: 'linear', originStep: baked ? 7 : 16, runtimeTextures: true,
      warm: true, steps: 64, stepWaitMs: 12, msaa: 1, expect,
      ...(baked ? { countersMin: { 'render.bakes.drawn': 4 } } : {}),
      files: {
        [surfaceMaterial]: { version: '1.0', type: 'material', shader: legacy ? 'builtin:terrain' : 'builtin:terrain-layers', blendMode: 0,
          depthTest: true, depthWrite: true, properties: {
            u_antiTile: 0, u_macroVariation: 0,
            ...(legacy ? { u_layer0: '/scenes/oracle-planet-perspective-layer-distance.png', u_tile0: tile,
              u_tint0: { r: 1, g: 1, b: 1, a: 1 }, u_relief: 0 } : { u_surfaceSharp: 0 }),
            u_farScale: farScale,
          } },
        ...(legacy ? {} : { [soil]: { ...layer(tile), albedo: '/scenes/oracle-planet-perspective-layer-distance.png' } }),
      }, about: largeArea ? 'A large terrain area clips at its fractional edge while keeping its world-space repeats'
        : 'Live and baked flat terrain preserve world-space texture repeats far from the origin' });
  }
}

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

for (const far of [false, true]) {
  const id = `oracle-terrain-mesh-wetness-${far ? 'rebased' : 'near'}`;
  const material = `${id}.esmaterial`;
  const base = far ? 2 ** 28 : 0;
  const ochre = { r: 0.65, g: 0.42, b: 0.19, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 5, nearPlane: 0.1, farPlane: 40, clearFlags: 3 });
    view.components[0].data.position.y = base + 8;
    const bank = mesh('Modelled bank with a wetness band', 'cube', [0, base, 0], [0.09, 0.00002, 0.075], [1, 1, 1],
      { material: `/scenes/${material}`, castShadows: false });
    bank.components[0].data.rotation = axisAngle([0, 0, 1], 0.5);
    return [view, ambient(1), bank];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 8, msaa: 1, warm: true,
    expect: [
      { x: 0.26, y: 0.5, rgb: [164, 136, 98, 255], tol: 4 },
      { x: 0.65, y: 0.5, rgb: [164, 136, 98, 255], tol: 4 },
      { x: 0.85, y: 0.5, rgb: [178, 148, 106, 255], tol: 4 },
      { x: 0.94, y: 0.5, rgb: [198, 164, 116, 255], tol: 4 },
    ],
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_tint0: ochre, u_tint1: ochre, u_tint2: ochre, u_tint3: ochre, u_relief: 0,
        u_macroVariation: 0, u_wetLevel: base + 0.023, u_wetBand: 0.026 },
    } },
    about: 'A modelled shore keeps its authored wetness band at the same height far above the origin' });
}

for (const layered of [false, true]) {
  const id = `oracle-terrain-wetness-precision${layered ? '-layers' : ''}`;
  const material = `${id}.esmaterial`, base = 99840, width = 640, height = 240;
  const waterline = 0.042, band = 0.055, span = 16, rampHeight = 0.16, half = 7;
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ orthoSize: half, nearPlane: 0.1, farPlane: 60, clearFlags: 3 });
    view.components[0].data.position.y = base + 16;
    return [view, ambient(1), entity('Shore', [transform([0, base, 0]), { type: 'Terrain', data: {
      height: rampHeight, sizeX: span, sizeZ: span, cellSize: 0.25, detail: 0.25, collision: false,
      heightmap: '/scenes/oracle-terrain-projected-normal-ramp.png', material: `/scenes/${material}`,
      ...(layered ? { layers: ['/scenes/terrain-layer-occlusion/open.esterrainlayer'], virtualTexture: true, virtualTextureFrom: 0 } : {}),
    } }])];
  });
  TERRAIN_SCENES.push({
    id, doc, width, height, colorSpace: 'linear', originStep: 16, msaa: 1, runtimeTextures: true, warm: true, steps: 60,
    quality: { mode: 'high', asyncShaderCompile: false, profiles: { high: { renderScale: 1, skipEffects: [] } } },
    files: { [material]: {
      version: '1.0', type: 'material', shader: layered ? 'builtin:terrain-layers' : 'builtin:terrain',
      blendMode: 0, depthTest: true, depthWrite: true, properties: {
        ...(layered ? { u_surfaceSharp: 0 } : { u_tint0: white, u_tint1: white, u_tint2: white, u_tint3: white, u_relief: 0 }),
        u_macroVariation: 0, u_wetLevel: base + waterline, u_wetBand: band,
      },
    } },
    ...(layered ? { countersMin: { 'render.bakes.drawn': 4 } } : {}),
    expect: [225, 270, 290, 300, 310, 320, 330, 350, 395].map(x => {
      const worldX = (x + 0.5 - width / 2) * 2 * half / height;
      const localHeight = (0.5 + worldX / span) * rampHeight * 224 / 255;
      const dry = smoothstep(waterline, waterline + band, localHeight);
      const light = 0.55 + 0.45 * dry;
      return { x: x / (width - 1), y: 0.5, rgb: encodeLinear8([light, light, light]), tol: 3 };
    }),
    about: 'A narrow wetness transition keeps its smooth gradient and authored waterline at high altitude',
  });
}

{
  const id = 'oracle-terrain-baked-orthographic-tiling';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const ground = (x, virtualTexture) => entity(virtualTexture ? 'Baked' : 'Live', [transform([x, 0, 0]), {
    type: 'Terrain', data: { sizeX: 36, sizeZ: 36, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
      virtualTexture, virtualTextureFrom: 0 },
  }]);
  const doc = scene(id, () => [camera({ clearFlags: 3, farPlane: 800 }), ambient(1), ground(-50, false), ground(50, true)]);
  // The plots are exactly 128 screen pixels apart and share the phase of both texture scales.
  // The source is already at the packed size, so only the live and baked sampling paths differ.
  const pairs = [62, 65, 71, 75, 78].map(x => [x / (SIZE - 1), 0.5, (x + SIZE / 2) / (SIZE - 1), 0.5]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        cull: 0, properties: { u_antiTile: 0, u_macroVariation: 0, u_blendNoise: 0, u_farScale: 4 } },
      [soil]: { ...layer(5), albedo: `/scenes/${id}.png` },
    },
    countersMin: { 'render.bakes.drawn': 2 }, twins: { pairs, tol: 8 },
    about: 'Orthographic baked terrain keeps the same texture scale as the live layers' });
}

{
  const id = 'oracle-terrain-layer-linear-resampling';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(1),
    entity('Ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 48, sizeZ: 48, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
    } }]),
  ]);
  const tint = [0.5, 1, 0.25];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        cull: 0, properties: { u_antiTile: 0, u_macroVariation: 0, u_blendNoise: 0 } },
      [soil]: { ...layer(12.5), tint, albedo: `/scenes/${id}.png` },
    },
    // The source has one black and one white texel. These screen pixels are
    // centred on texels 0, 2, 8 and 12 of the 16-wide packed texture.
    // Allow for the ground shader's small ambient specular term.
    expect: [[0, 0.4375], [2, 0.1875], [8, 0.5625], [12, 0.9375]].map(([texel, white]) => ({
      ...probe((texel + 0.5) * 0.78125, 0), rgb: encodeLinear8(tint.map(c => c * white)), tol: 5,
    })),
    about: 'Terrain albedo preserves linear colour through resampling before lighting',
  });
}

{
  const id = 'oracle-terrain-layer-downsampling';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(1),
    entity('Ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 48, sizeZ: 48, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
    } }]),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        cull: 0, properties: { u_antiTile: 0, u_macroVariation: 0, u_blendNoise: 0 } },
      [soil]: { ...layer(12.5), albedo: `/scenes/${id}.png` },
    },
    // One white column in every four. Both the 1024- and 512-wide slices
    // should preserve one quarter of the white light from the 4096-wide source.
    expect: [-15, 0, 15].map(x => ({ ...probe(x, 0), rgb: encodeLinear8([0.25, 0.25, 0.25]), tol: 4 })),
    about: 'Sub-texel stripes survive the terrain layer size cap on desktop and minigames',
  });
}

{
  const id = 'oracle-terrain-baked-hdr-colour';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3, farPlane: 800 }), ambient(0.5),
    entity('Ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 160, sizeZ: 160, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
      virtualTexture: true, virtualTextureFrom: 0,
    } }]),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        cull: 0, properties: { u_antiTile: 0, u_macroVariation: 1, u_blendNoise: 0 } },
      [soil]: layer(4),
    },
    countersMin: { 'render.bakes.drawn': 2 },
    // The white layer's broad noise reaches 1.13 and 1.11 at the first two
    // probes, and 0.78 at the third. Ambient light exposes that range on screen.
    expect: [[60, 0, 1.13], [-2, 30, 1.11], [0, 0, 0.78]].map(([x, z, colour]) => ({
      ...probe(x, z), rgb: encodeLinear8(Array(3).fill(0.5 * colour)), tol: 3,
    })),
    about: 'Baked terrain preserves the bright end of its live surface colour range',
  });
}

{
  const id = 'oracle-terrain-distant-macro-colour';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const x = 100000128;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, farPlane: 800, orthoSize: 5 });
    view.components[0].data.position.x = x;
    return [view, ambient(0.5), entity('Ground', [transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 24, sizeZ: 24, height: 0, cellSize: 0.5, detail: 1, collision: false,
      material: `/scenes/${material}`, layers: [`/scenes/${soil}`], virtualTexture: true, virtualTextureFrom: 0,
    } }])];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 48, stepWaitMs: 15,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        cull: 0, properties: { u_antiTile: 0, u_macroVariation: 1, u_blendNoise: 0, u_surfaceSharp: 0 } },
      [soil]: layer(0.5),
    },
    countersMin: { 'render.bakes.drawn': 2 },
    expect: [[100, 44, 174], [15, 135, 185], [149, 183, 176], [218, 220, 178]].map(([x, y, value]) =>
      ({ x: x / 255, y: y / 255, rgb: [value, value, value], tol: 3 })),
    about: 'Baked terrain keeps its smooth broad colour variation when a float world coordinate would create stripes',
  });
}

for (const blend of [false, true]) {
  const id = `oracle-terrain-distant-legacy-${blend ? 'paint' : 'macro'}`;
  const material = `${id}.esmaterial`;
  const x = 100000128;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, farPlane: 800, orthoSize: 5 });
    view.components[0].data.position.x = x;
    return [view, ambient(blend ? 0.8 : 0.5), entity('Ground', [transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 24, sizeZ: 24, height: 0, cellSize: 0.5, detail: 1, collision: false,
      material: `/scenes/${material}`,
      ...(blend ? { splatmap: '/scenes/oracle-terrain-sharp-paint-blend.png' } : {}),
    } }])];
  });
  const colours = blend ? [[0.95, 0.45, 0.10], [0.07, 0.52, 0.06], [0.08, 0.2, 0.72], [0.52, 0.07, 0.18]] : [[1, 1, 1]];
  // Across the old world-X rounding boundary the paint now varies smoothly.
  // The single-layer variation matches the packed terrain test above.
  const samples = blend
    ? [[15, 52, [180, 150, 119]], [35, 52, [174, 151, 115]], [90, 106, [141, 140, 110]], [140, 72, [173, 121, 137]]]
    : [[100, 44, [174, 174, 174]], [15, 135, [185, 185, 185]], [149, 183, [176, 176, 176]], [218, 220, [178, 178, 178]]];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 48, stepWaitMs: 15,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true,
      cull: 0, properties: {
        u_antiTile: 0, u_relief: 0, u_heightBlend: 0, u_sharpness: 3,
        u_macroVariation: blend ? 0 : 1, u_blendNoise: blend ? 1 : 0,
        ...Object.fromEntries(colours.flatMap(([r, g, b], i) => [
          [`u_tile${i}`, [0.5, 0.75, 1.25, 2.5][i]], [`u_tint${i}`, { r, g, b, a: 1 }],
        ])),
      } } },
    expect: samples.map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 4 })),
    about: blend ? 'Four-layer terrain paint keeps its irregular transitions far from the origin'
      : 'Four-layer terrain keeps smooth broad colour variation far from the origin',
  });
}

{
  const id = 'oracle-terrain-baked-waterline-after-move';
  const material = `${id}.esmaterial`;
  const soil = '/scenes/terrain-layer-occlusion/open.esterrainlayer';
  const terrain = (name, x, y, virtualTexture) => entity(name, [transform([x, y, 0]), { type: 'Terrain', data: {
    sizeX: 50, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false,
    heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [soil],
    virtualTexture, virtualTextureFrom: 0,
  } }]);
  const doc = scene(id, () => [
    camera({ clearFlags: 3, farPlane: 450 }), ambient(1),
    terrain('Moved baked ground', -64, 0, true), terrain('Wet baked control', 0, 0, true),
    terrain('Dry live control', 64, 50, false),
  ]);
  const moved = doc.entities[2].id;
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12,
    // Three plots baked, moved and rebaked: about 20 s on a desktop in software, about 2 minutes on CI's software WebGL.
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_macroVariation: 0, u_wetLevel: 10, u_wetBand: 5 },
    } },
    setField: [
      { entity: moved, component: 'Transform', key: 'position.y', value: 0, steps: 24 },
      { entity: moved, component: 'Transform', key: 'position.y', value: 50, steps: 24 },
      { entity: doc.entities[3].id, component: 'Terrain', key: 'detail', value: 0.5, steps: 24 },
    ],
    // Four pages per baked plot, each with a colour and a normal pass.
    // The move rebakes one plot. Orthographic tiling does not depend on the detail range.
    countersMin: { 'render.bakes.drawn': 24 },
    expect: [[-64, 1], [0, 0.55], [64, 1]].map(([x, light]) => ({
      ...probe(x, 0), rgb: encodeLinear8([light, light, light]), tol: 4,
    })),
    about: 'A baked terrain lifted out of the water keeps the same dry colour as live terrain at that height',
  });
}

{
  const id = 'oracle-terrain-baked-displacement-waterline';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const tint = [0.65, 0.2, 0.06];
  const plot = (x, virtualTexture) => entity(virtualTexture ? 'Baked slope' : 'Live slope', [
    transform([x, 0, 0]),
    { type: 'Terrain', data: {
      sizeX: 30, sizeZ: 44, height: 0, cellSize: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
      virtualTexture, virtualTextureFrom: 0,
    } },
  ]);
  const doc = scene(id, () => [camera({ clearFlags: 3, orthoSize: 50 }), ambient(1), plot(-19, true), plot(19, false)]);
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 36, msaa: 4,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_layerDisplace: 0.1, u_wetLevel: 0.5, u_wetBand: 1, u_macroVariation: 0, u_antiTile: 0 } },
      // This mask raises the rendered surface by about two units, from below the wet band to above it.
      [soil]: { ...layer(40), tint, mask: '/scenes/skin-detail.png' },
    },
    countersMin: { 'render.bakes.drawn': 4 },
    expect: [-19, 19].flatMap(x => [-12, 0, 12].map(z => ({
      x: x / 100 + 0.5, y: z / 100 + 0.5, rgb: [202, 122, 74], tol: 5,
    }))),
    about: 'Baked and live terrain both use the displaced surface height for wetness at the waterline',
  });
}

{
  const id = 'oracle-terrain-baked-displaced-strata';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const plot = (x, virtualTexture) => entity(virtualTexture ? 'Baked slope' : 'Live slope', [
    transform([x, 0, 0]),
    { type: 'Terrain', data: {
      sizeX: 34, sizeZ: 44, height: 45.9 * 255 / 224, cellSize: 1, collision: false,
      heightmap: '/scenes/oracle-terrain-projected-normal-ramp.png',
      material: `/scenes/${material}`, layers: [`/scenes/${soil}`], virtualTexture, virtualTextureFrom: 0,
    } },
  ]);
  const doc = scene(id, () => [camera({ clearFlags: 3, orthoSize: 50 }), ambient(1), plot(-25, true), plot(25, false)]);
  // Both slopes have the same shape and are 128 pixels (five material repeats) apart.
  const pairs = [39, 45, 53, 61, 69, 77, 83, 91].map(x => [x / (SIZE - 1), 0.5, (x + SIZE / 2) / (SIZE - 1), 0.5]);
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 36, twins: { pairs, tol: 6 },
    // Two plots bake their pages before the frame is read: 17 s on a software rasteriser with cores to spare, past 45 s on a runner's two.
    countersMin: { 'render.bakes.drawn': 4 },
    // The live slope gives two distinct reference bands, so an empty frame cannot satisfy the pairs.
    expect: [[167, [216, 163, 95]], [189, [117, 130, 165]]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.5, rgb, tol: 8,
    })),
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_layerDisplace: 0.1, u_surfaceUp: 0.4, u_triplanarFrom: 0, u_wallBreak: 0, u_macroVariation: 0, u_antiTile: 0 } },
      [soil]: { ...layer(10), albedo: '/scenes/oracle-terrain-displaced-strata.png', mask: '/scenes/skin-detail.png' },
    },
    about: 'Rock strata on a displaced slope stay aligned when virtual textures are enabled',
  });
}

function terrainVirtualTextureRelief(viewMode = 'perspective') {
  const orthographic = viewMode === 'orthographic';
  const rolled = viewMode === 'rolled';
  const checkSharpness = rolled || orthographic;
  const id = orthographic ? 'oracle-terrain-virtual-texture-orthographic'
    : rolled ? 'oracle-terrain-virtual-texture-footprint' : 'oracle-terrain-virtual-texture-relief';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => {
    const view = camera({ projectionType: orthographic ? 1 : 0, fov: 35, nearPlane: 0.1, farPlane: 100, clearFlags: 3,
      ...(orthographic ? { orthoSize: 4 } : {}) });
    const rotation = sunAim(25, 0).rotation;
    view.components[0] = transform([0, 4, 8], orthographic ? { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }
      : rolled ? mulQ(rotation, axisAngle([0, 0, 1], 45)) : rotation);
    return [
      view, ambient(1),
      entity('Relief ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 28, sizeZ: 60, height: 0, cellSize: 0.25, detail: 0.25, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
        virtualTexture: true, virtualTextureFrom: 0,
      } }]),
    ];
  });
  return {
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: checkSharpness ? 56 : 40,
    ...(checkSharpness ? { quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: {
      terrainSurfaceTexels: 64, skipEffects: [], sharpUpscale: true, // a texel pattern: Low's single bilinear present softens it
    } } } } : {}),
    countersMin: { 'render.bakes.drawn': 4 },
    expect: (orthographic ? [
      // The magnified view shows both colours of the live stripes even after the pages have baked.
      [64, 192, [36, 120, 187], 5], [128, 128, [242, 176, 61], 5], [64, 92, [242, 176, 61], 5],
    ] : rolled ? [
      // The rolled view must keep matching the live layers in the band where the atlas is stretched. Far stripes there are narrower
      // than a pixel, and a software rasteriser averages them 9 codes from where a GPU does.
      [229, 56, [158, 146, 158], 11], [222, 49, [158, 146, 159], 11],
      [236, 39, [203, 162, 141], 5], [120, 130, [209, 163, 117], 5],
    ] : [
      // The near probes preserve live relief. The distant probe also matches the live scene because its tiling differs from the bake.
      [160, 110, [42, 121, 187], 7], [80, 143, [187, 155, 137], 8],
      [128, 152, [245, 178, 57], 7], [184, 185, [39, 121, 187], 7],
      [128, 12, [193, 158, 136], 14],
    ]).map(([x, y, rgb, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol })),
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_layerRelief: checkSharpness ? 0 : 0.2, u_antiTile: 0, u_macroVariation: 0,
          ...(rolled ? { u_surfaceSharp: 0.7 } : {}) } },
      [soil]: { ...layer(1.5), albedo: '/scenes/oracle-terrain-displaced-strata.png', mask: '/scenes/oracle-terrain-relief-mask.png' },
    },
    about: orthographic ? 'A magnified orthographic view reads live terrain layers when baked pages lack the required detail'
      : rolled ? 'The shortest axis of a tilted ground pixel determines whether its baked page holds enough detail'
      : 'A perspective view preserves the layer relief near the eye while virtual texture pages are available',
  };
}
/** A narrow sun highlight at two phases of a perspective pixel. */
function terrainSurfaceGlint(betweenPixels, surface = 'layer') {
  const legacy = surface === 'legacy', planet = surface === 'planet';
  const phase = betweenPixels ? 'between-pixels' : 'on-pixel';
  const id = planet ? 'oracle-planet-layer-glint-' + phase
    : legacy ? 'oracle-terrain-legacy-glint' : 'oracle-terrain-layer-glint-' + phase;
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const size = 128, fov = 150, intensity = 0.06;
  const roughness = legacy ? 0.1 : 26 / 255;
  const step = 2 * Math.tan(fov * Math.PI / 360) / size;
  const aim = sunAim(betweenPixels ? 90 : Math.atan2(1, Math.SQRT2 * step * 0.5) * 180 / Math.PI, 45);
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, clearFlags: 3, farPlane: 800 });
    if (planet) {
      const radius = 10000;
      view.components[0].data.position.y = radius + 30;
      return [view, sun(aim, intensity), entity('Glossy planet', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius, cellSize: 4, detail: 1, provider: 'verify-flat-planet',
        collision: false, macroVariation: 0, layers: [`/scenes/${soil}`],
      } }])];
    }
    view.components[0].data.position.y = 30;
    return [view, sun(aim, intensity), entity('Glossy ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 260, sizeZ: 260, height: 0, cellSize: 4, detail: 0.5, collision: false,
      material: `/scenes/${material}`,
      ...(!legacy ? { layers: [`/scenes/${soil}`] } : {}),
    } }])];
  });
  const view = (x, y) => norm([-x * step, 1, -y * step]);
  const L = aim.toLight;
  const expect = [[0, 0], [0, -1], [-1, 0], [-1, -1], [2, 2]].map(([x, y]) => {
    const V = view(x + 0.5, y + 0.5), H = norm(L.map((v, i) => v + V[i]));
    const xPair = x - (x & 1) + 0.5, yPair = y - (y & 1) + 0.5;
    const dx = sub(view(xPair + 1, y + 0.5), view(xPair, y + 0.5));
    const dy = sub(view(x + 0.5, yPair + 1), view(x + 0.5, yPair));
    const a2 = roughness ** 4 + 0.125 * (dot(dx, dx) + dot(dy, dy));
    const d = H[1] ** 2 * (a2 - 1) + 1;
    const visibility = 0.5 / (L[1] * Math.sqrt(V[1] ** 2 * (1 - a2) + a2) + V[1] * Math.sqrt(L[1] ** 2 * (1 - a2) + a2));
    const reflectance = 0.5 * (0.04 + 0.96 * (1 - dot(V, H)) ** 5);
    const value = intensity * L[1] * reflectance * visibility * a2 / d ** 2;
    return { x: (size / 2 + x) / (size - 1), y: (size / 2 + y) / (size - 1), rgb: encodeLinear8([value, value, value]), tol: 8 };
  });
  const files = planet ? { [soil]: { tile: 10, tint: [0, 0, 0], roughness: 0.1, normalStrength: 0 } } : {
    [material]: { version: '1.0', type: 'material', shader: legacy ? 'builtin:terrain' : 'builtin:terrain-layers', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0,
      properties: legacy ? { u_macroVariation: 0, u_relief: 0, u_roughness: roughness, u_tint0: black, u_tint1: black, u_tint2: black, u_tint3: black }
        : { u_macroVariation: 0, u_antiTile: 0 } },
    ...(!legacy ? { [soil]: { tile: 10, tint: [0, 0, 0], roughness: 0.1, normalStrength: 0 } } : {}),
  };
  return { id, doc, files, size, colorSpace: 'linear', msaa: 1, warm: true, steps: 48, expect,
    ...(planet ? { runtimeTextures: true, stepWaitMs: 10 } : {}),
    about: planet ? 'A narrow planet highlight uses the same perspective pixel footprint as flat ground'
      : 'A narrow terrain highlight remains visible while moving between perspective pixels' };
}

TERRAIN_SCENES.push(terrainSurfaceGlint(false), terrainSurfaceGlint(true), terrainSurfaceGlint(true, 'legacy'),
  terrainSurfaceGlint(false, 'planet'), terrainSurfaceGlint(true, 'planet'));

for (const shader of ['terrain', 'terrain-layers']) {
  const id = `oracle-${shader}-orthographic-crest-glint`;
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const layered = shader === 'terrain-layers';
  const tint = { r: 0.08, g: 0.15, b: 0.06, a: 1 };
  const size = 128;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 48, farPlane: 220 });
    // Put the crest partway between pixel centers. The 16-bit heightmap samples
    // max(0, 65 - (x*x + z*z)/72) on a one-world-unit grid from -72 to +72.
    view.components[0].data.position = { x: 0.09375, y: 120, z: 0.09375 };
    return [view, ambient(0.18), sun(sunAim(90, 45), 0.12),
      entity('Glossy hill', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 144, sizeZ: 144, height: 70, cellSize: 0.75, detail: 1, collision: false, virtualTexture: false,
        heightmap: '/scenes/oracle-terrain-orthographic-glint-crest.png', heightmapFormat: 1,
        material: `/scenes/${material}`, ...(layered ? { layers: [`/scenes/${soil}`] } : {}),
      } }])];
  });
  TERRAIN_SCENES.push({ id, doc, size, colorSpace: 'linear', msaa: 1, warm: true, steps: 48,
    files: {
      [material]: { version: '1.0', type: 'material', shader: `builtin:${shader}`, depthTest: true, depthWrite: true,
        properties: { u_macroVariation: 0, u_antiTile: 0,
          ...(layered ? {} : { u_relief: 0, u_roughness: 0.1, u_tint0: tint, u_tint1: tint, u_tint2: tint, u_tint3: tint }) } },
      ...(layered ? { [soil]: { tile: 10, tint: [tint.r, tint.g, tint.b], roughness: 0.1, normalStrength: 0 } } : {}),
    },
    expect: [[63, 63, [220, 223, 219], 12], [65, 65, [72, 83, 69], 8], [48, 48, [45, 61, 39], 5]]
      .map(([x, y, rgb, tol]) => ({ x: x / (size - 1), y: y / (size - 1), rgb, tol })),
    about: 'Area terrain filters a narrow highlight where the ground normal turns across an orthographic pixel',
  });
}

function planetOrthographicGlint(betweenPixels) {
  const id = 'oracle-planet-orthographic-glint-' + (betweenPixels ? 'between-pixels' : 'on-pixel');
  const soil = `${id}.esterrainlayer`;
  const size = 128, orthoSize = 48, radius = 34, intensity = 0.06;
  const step = 2 * orthoSize / size / radius;
  const normal = (x, y) => [x * step, Math.sqrt(1 - (x * x + y * y) * step * step), y * step];
  const target = betweenPixels ? 0 : 0.5;
  const pitch = 90 - 2 * Math.asin(Math.SQRT2 * step * target) * 180 / Math.PI;
  const aim = sunAim(pitch, 45);
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize, farPlane: 180 });
    view.components[0].data.position.y = 84;
    return [view, sun(aim, intensity), entity('Glossy planet in a parallel view', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius, cellSize: 0.75, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0, layers: [`/scenes/${soil}`],
    } }])];
  });
  const L = aim.toLight, H = norm([L[0], L[1] + 1, L[2]]);
  const expect = [[0, 0], [0, -1], [-1, 0], [-1, -1], [2, 2]].map(([x, y]) => {
    const N = normal(x + 0.5, y + 0.5);
    const light = dot(N, L), view = N[1], half = dot(N, H);
    const xPair = x - (x & 1) + 0.5, yPair = y - (y & 1) + 0.5;
    const dx = sub(normal(xPair + 1, y + 0.5), normal(xPair, y + 0.5));
    const dy = sub(normal(x + 0.5, yPair + 1), normal(x + 0.5, yPair));
    const a2 = (26 / 255) ** 4 + 0.5 * (dot(dx, dx) + dot(dy, dy));
    const d = half * half * (a2 - 1) + 1;
    const visibility = 0.5 / (light * Math.sqrt(view ** 2 * (1 - a2) + a2) + view * Math.sqrt(light ** 2 * (1 - a2) + a2));
    const reflectance = 0.5 * (0.04 + 0.96 * (1 - H[1]) ** 5);
    const value = intensity * light * reflectance * visibility * a2 / d ** 2;
    return { x: (size / 2 + x) / (size - 1), y: (size / 2 + y) / (size - 1), rgb: encodeLinear8([value, value, value]), tol: 8 };
  });
  return { id, doc, files: { [soil]: { ...layer(10), tint: [0, 0, 0], roughness: 0.1 } },
    size, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 38, stepWaitMs: 10, msaa: 1, expect,
    about: 'Planet curvature widens a narrow highlight even when the view direction is constant' };
}

TERRAIN_SCENES.push(planetOrthographicGlint(false), planetOrthographicGlint(true));

function terrainVirtualTextureMinification() {
  const source = terrainVirtualTextureRelief();
  const id = 'oracle-terrain-virtual-texture-minification';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const { doc } = source;
  doc.name = id;
  const camera = doc.entities[0];
  camera.components[0] = transform([0, 80, 315], axisAngle([1, 0, 0], -12));
  Object.assign(camera.components[1].data, { projectionType: 1, orthoSize: 60, farPlane: 1200 });
  Object.assign(doc.entities.find(e => e.name === 'Relief ground').components[1].data, {
    sizeX: 144, sizeZ: 900, cellSize: 1, detail: 5, material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
  });
  // Ran past 120 s twice on the CI runner's software rasteriser, as the virtual texture scene it starts from: checked where there is a GPU.
  return { ...source, id, doc, steps: 145, uniform: true, softwareGpu: false,
    quality: { mode: 'high', asyncShaderCompile: false, profiles: { high: { terrainSurfaceTexels: 128 } } },
    countersMin: { 'render.bakes.drawn': 80 },
    files: {
      [material]: { ...source.files['oracle-terrain-virtual-texture-relief.esmaterial'],
        properties: { u_layerRelief: 0, u_antiTile: 0, u_macroVariation: 0 } },
      [soil]: { ...source.files['oracle-terrain-virtual-texture-relief.esterrainlayer'], tile: 2 },
    },
    // At this angle the live texture's mip levels average the stripes. A base
    // level read from the baked atlas gives alternating rows on the same plane.
    expect: [],
    count: [{ rgb: [183, 154, 142], tol: 5, atLeast: Math.floor(SIZE * SIZE * 0.99) }],
    about: 'A grazing view uses mip-filtered layers where the baked surface would alias across many texels',
  };
}

TERRAIN_SCENES.push(terrainVirtualTextureMinification());

function terrainSurfaceSplitProjection() {
  const id = 'oracle-terrain-surface-split-projection';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => {
    const cameras = [false, true].map((ortho, i) => {
      const view = camera({ projectionType: ortho ? 1 : 0, priority: i, clearFlags: 3,
        fov: 29, orthoSize: 48, farPlane: 600, viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.name = ortho ? 'Orthographic camera' : 'Perspective camera';
      view.components[0] = transform([ortho ? 64 : -64, 120, 0], axisAngle([1, 0, 0], -90));
      return view;
    });
    return [...cameras, ambient(1), entity('Shared baked terrain', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 240, sizeZ: 112, height: 0, cellSize: 1, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
      virtualTexture: true, virtualTextureFrom: 0,
    } }])];
  });
  return {
    id, doc, width: SIZE * 2, height: SIZE, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 72,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { terrainSurfaceTexels: 256, renderScale: 1 } } },
    countersMin: { 'render.bakes.drawn': 4 },
    expect: [
      { x: 384 / 511, y: 31 / 255, rgb: [38, 120, 187], tol: 6 },
      { x: 384 / 511, y: 36 / 255, rgb: [245, 178, 56], tol: 6 },
    ],
    count: [{ rgb: [0, 0, 0], tol: 2, atMost: 0 }],
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_antiTile: 0, u_macroVariation: 0, u_layerRelief: 0 } },
      [soil]: { ...layer(14), albedo: '/scenes/oracle-terrain-displaced-strata.png' },
    },
    about: 'Perspective and orthographic split views preserve the shared terrain surface and can both use baked pages',
  };
}

TERRAIN_SCENES.push(terrainSurfaceSplitProjection());

const orthographicTexture = terrainVirtualTextureRelief('orthographic');
TERRAIN_SCENES.push(terrainVirtualTextureRelief(), terrainVirtualTextureRelief('rolled'), orthographicTexture);

{
  const id = 'oracle-terrain-virtual-texture-clipped';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = structuredClone(orthographicTexture.doc);
  doc.name = id;
  doc.entities[0].components[0].data.position.z = 0;
  Object.assign(doc.entities.find(e => e.name === 'Relief ground').components[1].data, {
    sizeX: 8, sizeZ: 8, cellSize: 1, material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
  });
  const width = 448, height = 448;
  TERRAIN_SCENES.push({ ...orthographicTexture, id, doc, width, height,
    quality: { ...orthographicTexture.quality, profiles: { low: {
      ...orthographicTexture.quality.profiles.low, renderScale: 1,
    } } },
    files: {
      [material]: { ...orthographicTexture.files['oracle-terrain-virtual-texture-orthographic.esmaterial'],
        properties: { u_layerRelief: 0, u_antiTile: 0, u_macroVariation: 0, u_surfaceSharp: 0 } },
      [soil]: { ...orthographicTexture.files['oracle-terrain-virtual-texture-orthographic.esterrainlayer'], tile: 6 },
    },
    // Each 32-unit mesh patch shows only four units along each edge. The page must still resolve both strata.
    expect: [[200, 80, [245, 178, 53]], [200, 367, [35, 120, 187]],
      [55, 367, [35, 120, 187]], [380, 80, [245, 178, 53]]].map(([x, y, rgb]) => ({
      x: x / (width - 1), y: y / (height - 1), rgb, tol: 14,
    })),
    about: 'A terrain uses the full surface page to resolve strata on a clipped mesh patch' });
}

{
  const id = 'oracle-terrain-relief-crest';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 35, nearPlane: 0.1, farPlane: 100, clearFlags: 3 });
    view.components[0] = transform([0, 4, 8], sunAim(25, 0).rotation);
    return [view, ambient(1), entity('Banded relief', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 28, sizeZ: 60, height: 0, cellSize: 0.25, detail: 0.25, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
    } }])];
  });
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 40,
    quality: { mode: 'off', asyncShaderCompile: false },
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
        properties: { u_layerRelief: 0.2, u_antiTile: 0, u_macroVariation: 0 } },
      [soil]: { ...layer(1.5), albedo: `/scenes/${id}-albedo.png`, mask: `/scenes/${id}-mask.png` },
    },
    // The first three rays start on the gold crest. At y=214 a ray starts in a groove but hits a gold wall farther in.
    expect: [[149, [235, 161, 64]], [188, [235, 161, 64]], [245, [235, 160, 63]],
      [214, [235, 160, 63]], [226, [48, 87, 130]]]
      .map(([y, rgb]) => ({ x: 128 / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 })),
    about: 'Relief preserves the first surface hit on the crest without flattening the grooves',
  });
}

{
  const id = 'oracle-terrain-relief-tiling-blend';
  const crest = TERRAIN_SCENES.find(o => o.id === 'oracle-terrain-relief-crest');
  const soil = '/scenes/oracle-terrain-relief-crest.esterrainlayer';
  const below = `${id}-below.esmaterial`, above = `${id}-above.esmaterial`;
  const doc = scene(id, () => {
    const view = (index, y) => {
      const cameraEntity = camera({ projectionType: 0, fov: 35, nearPlane: 0.1, farPlane: 100, clearFlags: 3,
        priority: index, viewport: { x: index / 2, y: 0, z: 0.5, w: 1 } });
      cameraEntity.components[0] = transform([0, y + 4, 8], sunAim(25, 0).rotation);
      return cameraEntity;
    };
    const ground = (y, material) => entity('Banded relief', [transform([0, y, 0]), { type: 'Terrain', data: {
      sizeX: 28, sizeZ: 60, height: 0, cellSize: 0.25, detail: 0.25, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [soil],
    } }]);
    return [view(0, 0), view(1, 200), ambient(1), ground(0, below), ground(200, above)];
  });
  const material = crest.files['oracle-terrain-relief-crest.esmaterial'];
  // Vertical separation lets each camera see its own material at the same world XZ, keeping the tile phases identical.
  const pairs = [[80, 200], [50, 220], [200, 220], [96, 190], [168, 148], [128, 176]]
    .map(([x, y]) => [x / (2 * SIZE - 1), y / (SIZE - 1), (x + SIZE) / (2 * SIZE - 1), y / (SIZE - 1)]);
  TERRAIN_SCENES.push({
    // Two views of relief at twice the width: 15 s on a software rasteriser with cores to spare, past 45 s on a runner's two.
    ...crest, id, doc, width: 2 * SIZE,
    expect: [[167, 165, [176, 131, 104]], [80, 180, [49, 87, 130]]]
      .map(([x, y, rgb]) => ({ x: x / (2 * SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 })),
    files: {
      [below]: { ...material, properties: { ...material.properties, u_antiTile: 0.07999 } },
      [above]: { ...material, properties: { ...material.properties, u_antiTile: 0.08001 } },
    },
    // A jump is tens of levels. SwiftShader rounds the first pair 3 apart ([215,150,81] against [218,151,79]) from the
    // same source that draws it 0-2 apart on a GPU, and a runner's CPU decides which side of 2 it lands on.
    twins: { pairs, tol: 3 },
    about: 'Relief does not jump while plain and hex tiling cross the midpoint of their blend',
  });
}

{
  const crest = TERRAIN_SCENES.find(o => o.id === 'oracle-terrain-relief-crest');
  const id = 'oracle-terrain-orthographic-parallax';
  const doc = structuredClone(crest.doc);
  doc.name = id;
  Object.assign(doc.entities[0].components[1].data, { projectionType: 1, orthoSize: 2.75 });
  Object.assign(doc.entities[2].components[1].data, { virtualTexture: true, virtualTextureFrom: 0 });
  TERRAIN_SCENES.push({
    ...crest, id, doc, files: undefined, steps: 56,
    countersMin: { 'render.bakes.drawn': 4 },
    // In the flat view the first two rays read the groove and the last reads the crest.
    expect: [[101, [235, 161, 65]], [133, [235, 161, 65]], [146, [50, 88, 131]]]
      .map(([y, rgb]) => ({ x: 128 / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 })),
    about: 'An angled orthographic view keeps the layer parallax after the virtual texture has baked',
  });
}

{
  const id = 'oracle-terrain-virtual-texture-transition';
  const doc = structuredClone(orthographicTexture.doc);
  doc.name = id;
  // At this zoom the centre page covers more than the minimum, but is still within the transition.
  doc.entities[0].components[1].data.orthoSize = 18;
  // Pages are made for the orthographic LOD eye over the ground (694c37bcf), which stands higher than the camera here,
  // so the edge of the view at (215, 168) is already wholly the baked page, as (128, 48) is, and the centre wholly the live layers.
  TERRAIN_SCENES.push({ ...orthographicTexture, id, doc, files: undefined,
    expect: [[215, 168, [154, 143, 157]], [127, 127, [204, 161, 122]], [128, 132, [204, 161, 122]],
      [128, 48, [154, 143, 157]]].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 })),
    about: 'A terrain with enough detail to begin using its baked page blends into it as the camera zooms out',
  });
}

for (const displaced of [false, true]) {
  const id = displaced ? 'oracle-terrain-virtual-texture-displaced-slope' : 'oracle-terrain-virtual-texture-slope';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = structuredClone(orthographicTexture.doc);
  doc.name = id;
  const view = doc.entities[0];
  Object.assign(view.components[0].data.position, { x: 0, y: 128, z: 0 });
  Object.assign(view.components[1].data, { orthoSize: 27, farPlane: 240 });
  // The 16-bit heightmap follows x² across its width, so the normal crosses the slope limit gradually.
  const ground = doc.entities.find(e => e.name === 'Relief ground').components[1].data;
  Object.assign(ground, { sizeX: 64, sizeZ: 64, height: 64, cellSize: 1, heightmapFormat: 1,
    heightmap: '/scenes/terrain-cache-slope-ramp.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`] });
  TERRAIN_SCENES.push({ ...orthographicTexture, id, doc,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
        // Isolate the slope transition from the independent page magnification transition.
        properties: { u_surfaceUp: 0.65, u_triplanarFrom: 0, u_wallBreak: 0, u_macroVariation: 0, u_antiTile: 0, u_surfaceSharp: 0,
          ...(displaced ? { u_surfaceUp: 0, u_triplanarFrom: 0.22, u_layerDisplace: 1 } : {}) } },
      [soil]: { ...layer(1.8), albedo: '/scenes/oracle-terrain-displaced-strata.png', mask: '/scenes/oracle-terrain-relief-mask.png' },
    },
    // Where the page and the live layers are mixed, the share comes from an 8-bit normal read between two texels: rasterisers weigh
    // the two differently, up to 11 codes of this ramp. The ends, drawn from one source alone, are held to 5.
    expect: (displaced
      ? [[58, [182, 152, 141], 5], [73, [195, 157, 130], 5], [82, [209, 163, 116], 12],
        [94, [221, 167, 102], 12], [101, [221, 168, 102], 12], [142, [210, 163, 115], 12]]
      : [[90, [182, 152, 141], 5], [120, [191, 156, 134], 5], [134, [202, 160, 125], 12],
        [142, [211, 163, 115], 12], [152, [213, 164, 112], 12], [156, [218, 166, 107], 5]])
      .map(([x, rgb, tol]) => ({ x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb, tol })),
    about: displaced ? 'Displaced strata blend to live layers before their side projections begin'
      : 'Terrain blends from its baked page to live layers as it approaches the slope limit',
  });
}

for (const yaw of [90, 270]) {
  const id = `oracle-terrain-flat-grazing-sun-${yaw}`;
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: 100 }),
    ambient(0.025), sun(sunAim(0.24, yaw), 32, undefined, { meshShadows: false }),
    ...[-65, 0, 65].map((x, i) => entity(['Terrain', 'Live layers', 'Baked layers'][i], [transform([x, 0, 0]), {
      type: 'Terrain', data: {
        sizeX: 50, sizeZ: 68, height: 0, cellSize: 2, collision: false, heightmap: '/scenes/terrain-paint/height.png',
        layerColor0: white, layerColor1: white, layerColor2: white, layerColor3: white,
        ...(i === 0 ? {} : { material: `/scenes/${material}`, layers: [`/scenes/${soil}`], virtualTexture: i === 2, virtualTextureFrom: 0 }),
      },
    }])),
  ]);
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 40,
    countersMin: { 'render.bakes.drawn': 4 },
    // The high test intensity makes even half a normal byte visible at this elevation.
    expect: [[46, 107], [128, 111], [210, 111]].map(([x, value]) => ({
      x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb: [value, value, value], tol: 5,
    })),
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0,
        depthTest: true, depthWrite: true, properties: { u_macroVariation: 0, u_antiTile: 0 } },
      [soil]: { ...layer(4), roughness: 1 },
    },
    about: 'Changing the sun to the opposite horizon leaves level terrain equally lit, with and without baked layers',
  });
}

{
  const id = 'oracle-terrain-baked-map-update';
  const map = '/scenes/terrain-paint/height.png';
  const soil = '/scenes/terrain-layer-occlusion/open.esterrainlayer';
  const terrain = (x, field, virtualTexture) => entity(`${virtualTexture ? 'Baked' : 'Live'} ${field}`, [
    transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 40, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false, heightmap: map, layers: [soil],
      [field]: map, virtualTexture, virtualTextureFrom: 0,
    } },
  ]);
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(1.2),
    terrain(-75, 'colorMap', true), terrain(-25, 'colorMap', false),
    terrain(25, 'occlusionMap', true), terrain(75, 'occlusionMap', false),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12,
    textureWrites: [2, 4].map(i => ({ entity: doc.entities[i].id, component: 'Terrain',
      field: i === 2 ? 'colorMap' : 'occlusionMap', rgba: [255, 255, 255, 255] })),
    countersMin: { 'render.bakes.drawn': 16 },
    expect: [-75, -25, 25, 75].map(x => ({ ...probe(x, 0), rgb: [255, 255, 255], tol: 4 })),
    about: 'Changing texture pixels behind the same handle updates the colour and occlusion on cached terrain without rebaking layers',
  });
}

{
  const id = 'oracle-terrain-baked-linear-filter';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: 128 }), ambient(0.6),
    ...[-64, 64].map((z, i) => entity(i ? 'Live layers' : 'Baked layers', [
      transform([0, 0, z]), { type: 'Terrain', data: {
        sizeX: 1024, sizeZ: 112, cellSize: 32, height: 0, collision: false,
        material: `/scenes/${material}`, layers: [`/scenes/${soil}`], virtualTexture: !i, virtualTextureFrom: 0,
      } },
    ])),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 40,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { terrainSurfaceTexels: 64 } } },
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_macroVariation: 0, u_antiTile: 0, u_surfaceSharp: 0, u_blendNoise: 0 } },
      [soil]: { ...layer(128), albedo: '/scenes/oracle-terrain-displacement-stripes.png', roughness: 1 },
    },
    countersMin: { 'render.bakes.drawn': 4 },
    // The source and page samples align in X. The small transverse footprint
    // must not broaden the transition when the page is displayed.
    expect: [64, 192].flatMap(y => [[109, 203], [122, 203], [127, 157], [128, 141], [134, 13], [154, 13]].map(([x, blue]) =>
      ({ x: x / 255, y: y / 255, rgb: [203, 203, blue], tol: 4 }))),
    twins: { pairs: [122, 127, 128, 134].map(x => [x / 255, 64 / 255, x / 255, 192 / 255]), tol: 4 },
    about: 'Terrain surface pages blend contrasting albedo in linear light like live terrain',
  });
}

{
  const id = 'oracle-terrain-baked-area-edge';
  const origin = 2 ** 28, half = 128;
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: half });
    view.components[0].data.position = { x: origin, y: 400, z: origin };
    return [view, ambient(1), ...[-64, 64].map(x => entity(x < 0 ? 'Baked layers' : 'Live layers', [
      transform([origin + x, 0, origin]), { type: 'Terrain', data: {
        sizeX: 116, sizeZ: 1400, cellSize: 48, height: 0, collision: false,
        material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
        virtualTexture: x < 0, virtualTextureFrom: 0,
      } },
    ]))];
  });
  // Long patches stretch each surface-page texel across many screen pixels in Z.
  // The map is narrow and its edges fall between the baked sample centres.
  const rows = [81, 95, 96, 97, 98, 99, 100, 104, 110, 119, 120, 121, 122, 124, 132];
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', originStep: 512, msaa: 1, runtimeTextures: true, warm: true, steps: 36,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { terrainSurfaceTexels: 64 } } },
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_macroVariation: 0, u_antiTile: 0, u_surfaceSharp: 0, u_colorMap: '/scenes/detail-black.png',
          u_colorMapArea: { x: -48, y: -31, z: 96, w: 24 }, u_colorMapStrength: 1 } },
      [soil]: { ...layer(8), tint: [0.28, 0.61, 0.23], roughness: 1 },
    },
    countersMin: { 'render.bakes.drawn': 4 },
    twins: { pairs: rows.map(y => [64 / 255, y / 255, 192 / 255, y / 255]), tol: 5 },
    expect: [64, 192].flatMap(x => [[81, [145, 205, 133]], [110, [19, 19, 19]]].map(([y, rgb]) => ({
      x: x / 255, y: y / 255, rgb, tol: 5,
    }))),
    about: 'A narrow terrain area map has the same edges on baked and live ground after a world-origin rebase',
  });
}

{
  const id = 'oracle-terrain-mixed-area-maps';
  const grey = `/scenes/${id}.png`, black = '/scenes/detail-black.png';
  const soil = `${id}.esterrainlayer`;
  const filename = field => `${id}-${field}.esmaterial`;
  const plots = [[-75, 'colorMap', true], [-25, 'colorMap', false], [25, 'occlusionMap', true], [75, 'occlusionMap', false]];
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1),
    ...plots.map(([x, field, virtualTexture]) => entity(`${virtualTexture ? 'Baked' : 'Live'} ${field}`, [
      transform([x, 0, 0]), { type: 'Terrain', data: {
        sizeX: 42, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${filename(field)}`, layers: [`/scenes/${soil}`],
        ...(field === 'colorMap' ? { colorMap: grey } : { occlusionMap: black, occlusionStrength: 0.5 }),
        virtualTexture, virtualTextureFrom: 0,
      } },
    ])),
  ]);
  const material = properties => ({ version: '1.0', type: 'material', shader: 'builtin:terrain-layers',
    blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: {
      u_macroVariation: 0, u_colorMapArea: { x: -10, y: -10, z: 20, w: 20 }, ...properties,
    },
  });
  const oracle = { id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [filename('colorMap')]: material({ u_occlusionMap: black, u_occlusionStrength: 1 }),
      [filename('occlusionMap')]: material({ u_colorMap: grey, u_colorMapStrength: 1 }),
      [soil]: { ...layer(4), roughness: 1 },
    },
    countersMin: { 'render.bakes.drawn': 16 },
    expect: plots.flatMap(([x, field]) => [[0, field === 'colorMap' ? 0 : 0.25], [19, 0.5]].map(([z, light]) => ({
      ...probe(x, z), rgb: encodeLinear8([light, light, light]), tol: 4,
    }))),
    about: 'A component map and an inherited map each keep their coverage on live and baked terrain',
  };
  TERRAIN_SCENES.push(oracle);

  const rebasedId = 'oracle-terrain-rebased-area-maps';
  const rebased = structuredClone(doc);
  rebased.name = rebasedId;
  const centres = [-96, -32, 32, 96];
  const half = 128;
  rebased.entities[0].components.find(c => c.type === 'Camera').data.orthoSize = half;
  for (const [i, item] of rebased.entities.entries()) {
    const { position } = item.components.find(c => c.type === 'Transform').data;
    // The centres are representable as float transforms. The smaller map
    // rectangles and page edges still need to be addressed relative to them.
    position.x = 2 ** 28 + (centres[i - 2] ?? 0);
    position.z = 2 ** 28;
  }
  TERRAIN_SCENES.push({ ...oracle, id: rebasedId, doc: rebased, originStep: 512,
    expect: oracle.expect.map(({ rgb, tol }, i) => ({
      ...probe(centres[Math.floor(i / 2)] * HALF / half, (i % 2 ? 19 : 0) * HALF / half), rgb, tol,
    })),
    about: 'Finite terrain and both area-map projections retain the same footprint after a world-origin rebase',
  });
}

for (const far of [false, true]) {
  const id = `oracle-terrain-mesh-noise-${far ? 'rebased' : 'near'}`;
  const material = `${id}.esmaterial`;
  // 10-unit tiles have 23, 73 and 290-unit noise cells. Translate by a common period,
  // keeping both authored transforms representable by the engine's float positions.
  const period = 23 * 73 * 290 * 10000;
  const farX = Math.fround(period);
  const centre = far ? farX : farX - period;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 120, farPlane: 40 });
    view.components[0].data.position = { x: centre, y: 8, z: 0 };
    return [view, ambient(1), mesh('Procedurally coloured bank', 'cube', [centre, 0, 0], [2, 0.001, 1.7], [1, 1, 1],
      { material: `/scenes/${material}`, castShadows: false })];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 37, msaa: 1, warm: true,
    expect: [
      [100, 70, [139, 139, 90, 255]], [180, 70, [147, 138, 88, 255]],
      [110, 112, [135, 129, 82, 255]], [170, 164, [139, 156, 101, 255]],
      [84, 173, [137, 147, 100, 255]], [130, 198, [169, 158, 89, 255]],
    ].map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 5 })),
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_tint0: { r: 0.36, g: 0.11, b: 0.03, a: 1 }, u_tint1: { r: 0.08, g: 0.42, b: 0.18, a: 1 },
        u_tint2: { r: 0.50, g: 0.40, b: 0.06, a: 1 }, u_tint3: { r: 0.23, g: 0.20, b: 0.14, a: 1 },
        u_tile0: 10, u_tile1: 10, u_tile2: 10, u_tile3: 10, u_blendNoise: 1, u_macroVariation: 1,
        u_antiTile: 0, u_relief: 0, u_heightBlend: 0,
      },
    } },
    about: 'A terrain material on a mesh keeps its procedural layer transitions and tint far from the world origin' });
}

for (const [wrap, far] of [['repeat', false], ['repeat', true], ['mirror', false], ['mirror', true], ['clamp', true]]) {
  const id = `oracle-terrain-mesh-tiles-${wrap}-${far ? 'rebased' : 'near'}`;
  const material = `${id}.esmaterial`;
  const texture = '/scenes/oracle-planet-perspective-layer-distance.png';
  const x = far ? 2 ** 26 : 0;
  const wide = wrap === 'mirror', eye = wide ? 96 : 8;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 6, nearPlane: 0.1, farPlane: 150,
      ...(wide ? { projectionType: 0, fov: 2 * Math.atan(6 / eye) * 180 / Math.PI } : {}) });
    view.components[0].data.position = { x, y: eye, z: 0 };
    return [view, ambient(1), mesh('Mapped ground', 'cube', [x, 0, 0], [0.1, 0.0001, 0.075], [1, 1, 1],
      { material: `/scenes/${material}`, castShadows: false })];
  });
  doc.textureImporterSettings = { [texture]: { filterMode: 'linear', wrapMode: wrap, mipmaps: false } };
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const blue = [43, 103, 171, 255], orange = [234, 157, 61, 255];
  const samples = wrap === 'repeat' ? [[36, orange], [46, blue], [110, orange], [135, blue]]
    : wrap === 'mirror' ? [[36, blue], [68, [150, 126, 144, 255]], [135, blue], [193, [195, 141, 115, 255]]]
      : [[36, orange], [110, orange], [193, orange]];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 37, msaa: 1, warm: true,
    expect: samples.map(([x, rgb]) => ({ x: x / 255, y: 128 / 255, rgb, tol: 6 })),
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_layer0: texture, u_layer1: texture, u_layer2: texture, u_layer3: texture,
        u_tint0: white, u_tint1: white, u_tint2: white, u_tint3: white,
        u_tile0: 2, u_tile1: 2, u_tile2: 2, u_tile3: 2, u_farScale: 4,
        u_antiTile: 0, u_macroVariation: 0, u_blendNoise: 0, u_relief: 0, u_heightBlend: 0,
      },
    } },
    about: `A distant terrain mesh preserves its ${wrap} sampler${wide ? ' across near and wide tiles' : ' across an origin shift'}` });
}

for (const originStep of [37, 251]) {
  const id = `oracle-terrain-mesh-hex-origin-${originStep}`;
  const texture = '/scenes/oracle-planet-perspective-layer-distance.png';
  const material = `${id}.esmaterial`;
  const x = 2 ** 33;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 6, nearPlane: 0.1, farPlane: 32 });
    view.components[0].data.position = { x, y: 8, z: 0 };
    return [view, ambient(1), mesh('Hex-tiled ground', 'cube', [x, 0, 0], [0.1, 0.0001, 0.075], [1, 1, 1],
      { material: `/scenes/${material}`, castShadows: false })];
  });
  doc.textureImporterSettings = { [texture]: { filterMode: 'linear', wrapMode: 'repeat', mipmaps: false } };
  const white = { r: 1, g: 1, b: 1, a: 1 };
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep, msaa: 1, warm: true,
    expect: [
      [52, 82, [48, 104, 171, 255]], [75, 153, [193, 140, 117, 255]],
      [151, 70, [228, 154, 74, 255]], [175, 154, [130, 120, 153, 255]],
      [202, 130, [234, 157, 61, 255]], [224, 199, [177, 135, 129, 255]],
    ].map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 5 })),
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_layer0: texture, u_layer1: texture, u_layer2: texture, u_layer3: texture,
        u_tint0: white, u_tint1: white, u_tint2: white, u_tint3: white,
        u_tile0: 2, u_tile1: 2, u_tile2: 2, u_tile3: 2,
        u_antiTile: 1, u_macroVariation: 0, u_blendNoise: 0, u_relief: 0, u_heightBlend: 0,
      },
    } },
    about: 'The same distant ground keeps its randomized tile colours across different render origins' });
}

for (const mode of ['near', 'rebased', 'component-rebased']) {
  const id = `oracle-terrain-mesh-area-map-${mode}`;
  const far = mode !== 'near';
  const base = far ? 2 ** 28 : 0;
  const rows = [
    { z: -2, origin: base, corner: -2.75 },
    { z: 2, origin: 0, corner: base - 2.75 },
  ];
  const tint = { r: 0.42, g: 0.45, b: 0.40, a: 1 };
  const material = i => `${id}-${i}.esmaterial`;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 5, farPlane: 120 });
    view.components[0].data.position = { x: base, y: 5, z: 0 };
    return [view, ambient(1), ...rows.map(({ z }, i) =>
      mesh(`Mapped bank ${i + 1}`, 'cube', [base, 0, z], [0.08, 0.001, 0.03], [1, 1, 1],
        { material: `/scenes/${material(i)}`, castShadows: false }))];
  });
  const files = Object.fromEntries(rows.map(({ z, origin, corner }, i) => [material(i), {
    version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_tint0: tint, u_tint1: tint, u_tint2: tint, u_tint3: tint,
      u_macroVariation: 0, u_antiTile: 0, u_relief: 0, u_blendNoise: 0, u_heightBlend: 0,
      u_terrainOrigin: { x: origin, y: 0, z: 0, w: 0 },
      u_colorMap: '/scenes/oracle-planet-perspective-layer-distance.png', u_colorMapStrength: 1,
      u_colorMapArea: { x: corner, y: z - 1, z: 5.5, w: 2 },
      ...(mode === 'component-rebased' && i === 1 ? {
        u_terrainOrigin: { x: 0, y: 0, z: 0, w: 0 },
        u_terrainBounds: { x: base - 2.75, y: z - 1, z: base + 2.75, w: z + 1 },
        u_componentAreaMaps: { x: 1, y: 0 },
        u_colorMapArea: { x: 30, y: 30, z: 1, w: 1 },
      } : {}),
    },
  }]));
  TERRAIN_SCENES.push({ id, doc, files, colorSpace: 'linear', originStep: 8, msaa: 1, warm: true,
    expect: [76, 179].flatMap(y => [
      [45, [174, 180, 171, 255]],
      [102, [43, 103, 171, 255]],
      [158, [234, 157, 61, 255]],
    ].map(([x, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 4 }))),
    about: mode === 'component-rebased' ? 'Component bounds and authored map bounds preserve their texture detail at the same rebased location'
      : 'A modelled bank keeps its area map coverage and texture detail under a large render-origin shift' });
}

for (const mode of ['live', 'baked', 'legacy']) {
  const id = `oracle-terrain-large-area-maps-${mode}`;
  const farX = 2 ** 27, tint = { r: 0.16, g: 0.5, b: 0.22, a: 1 };
  const black = '/scenes/detail-black.png', grey = '/scenes/oracle-terrain-mixed-area-maps.png';
  const stripes = '/scenes/oracle-planet-perspective-layer-distance.png';
  const soil = 'oracle-terrain-large-area-maps.esterrainlayer';
  const legacy = mode === 'legacy', baked = mode === 'baked';
  const name = kind => `oracle-terrain-large-area-maps-${legacy ? 'legacy-' : ''}${kind}.esmaterial`;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 3.75, farPlane: 120 });
    view.components[0].data.position = { x: farX, y: 5, z: 0 };
    return [view, ambient(1), ...['colour', 'occlusion'].map((kind, i) => entity(`Local ${kind} map`, [
      transform([0, 0, i === 0 ? -1.65 : 1.65]), { type: 'Terrain', data: {
        sizeX: 2 * (farX + 4), sizeZ: 3, cellSize: 0.125, height: 0, resolution: 17, collision: false,
        material: `/scenes/${name(kind)}`,
        ...(legacy ? {} : { layers: [`/scenes/${soil}`], virtualTexture: baked, virtualTextureFrom: 0 }),
        ...(kind === 'colour' ? { occlusionMap: black, occlusionStrength: 0.35 } : { colorMap: grey, colorMapStrength: 1 }),
      } },
    ]))];
  });
  const material = properties => ({
    version: '1.0', type: 'material', shader: legacy ? 'builtin:terrain' : 'builtin:terrain-layers',
    blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: { u_macroVariation: 0, u_antiTile: 0, u_colorMapArea: { x: farX + 0.3125, y: -0.625, z: 1.4, w: 1.25 },
      ...(legacy ? { u_relief: 0, ...Object.fromEntries([0, 1, 2, 3].map(i => [`u_tint${i}`, tint])) } : {}),
      ...properties,
    },
  });
  // A rectangle begins at x=139 and ends at x=185. Across the same range
  // the broad component maps still cover each plot inside and outside it.
  const green = [92, 156, 107], blue = [34, 84, 141], orange = [193, 129, 49];
  const lit = [189, 189, 189], dark = [0, 0, 0];
  const samples = [
    [138, 70, green], [143, 70, blue], [181, 70, orange], [186, 70, green],
    [155, 49, green], [155, 50, blue], [155, 92, blue], [155, 93, green],
    [138, 186, lit], [139, 186, dark], [185, 186, dark], [186, 186, lit],
    [160, 162, lit], [160, 163, dark], [160, 205, dark], [160, 206, lit],
  ];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 16, msaa: 1, runtimeTextures: true, warm: true, steps: 64,
    expect: samples.map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 6 })),
    ...(baked ? { countersMin: { 'render.bakes.drawn': 4 } } : {}),
    files: {
      [name('colour')]: material({ u_colorMap: stripes, u_colorMapStrength: 1 }),
      [name('occlusion')]: material({ u_occlusionMap: black, u_occlusionStrength: 1 }),
      ...(legacy ? {} : { [soil]: { ...layer(4), tint: [tint.r, tint.g, tint.b] } }),
    },
    about: 'Small material maps and wide component maps preserve their separate footprints far inside a large terrain',
  });
}

{
  const id = 'oracle-terrain-restore-material-maps';
  const map = '/scenes/detail-black.png', soil = '/scenes/terrain-layer-occlusion/open.esterrainlayer';
  const filename = name => `${id}-${name}.esmaterial`;
  const plots = [[-75, 'colorMap', true], [-25, 'colorMap', false], [25, 'occlusionMap', true], [75, 'occlusionMap', false]];
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1.2),
    ...plots.map(([x, name, virtualTexture]) => entity(`${virtualTexture ? 'Baked' : 'Live'} ${name}`, [
      transform([x, 0, 0]), { type: 'Terrain', data: {
        sizeX: 42, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${filename(name)}`, layers: [soil],
        [name]: map, virtualTexture, virtualTextureFrom: 0,
      } },
    ])),
  ]);
  const material = (name, strength) => ({ version: '1.0', type: 'material', shader: 'builtin:terrain-layers',
    blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: {
      u_macroVariation: 0, u_colorMapArea: { x: -10, y: -10, z: 20, w: 20 }, [name]: map, [strength]: 1,
    },
  });
  // Four terrains, two of them baked, each restored after a map is removed: 140 s on SwiftShader here, past 240 s on a runner.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24, watchdogMs: 420_000,
    files: { [filename('colorMap')]: material('u_colorMap', 'u_colorMapStrength'),
      [filename('occlusionMap')]: material('u_occlusionMap', 'u_occlusionStrength') },
    setField: plots.map(([, name], i) => ({ entity: doc.entities[i + 2].id, component: 'Terrain', key: name, value: 0, steps: 22 })),
    countersMin: { 'render.bakes.drawn': 16 },
    expect: plots.flatMap(([x, name]) => {
      const dark = name === 'colorMap' ? 22 : 0;
      return [{ ...probe(x, 0), rgb: [dark, dark, dark], tol: 5 }, { ...probe(x, 19), rgb: [255, 255, 255], tol: 4 }];
    }),
    about: 'Removing a terrain component map restores its material map and its smaller area on live and baked ground',
  });
}

{
  const id = 'oracle-terrain-baked-material-map-update';
  const image = '/scenes/detail-black.png';
  const soil = '/scenes/terrain-layer-occlusion/open.esterrainlayer';
  const file = map => `${id}-${map}.esmaterial`;
  const terrain = (x, map, virtualTexture) => entity(`${virtualTexture ? 'Baked' : 'Live'} ${map}`, [
    transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 42, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${file(map)}`, layers: [soil],
      // Keep a handle for the pixel write without overriding either of the inherited map bindings.
      colorMap: image, colorMapStrength: 0, virtualTexture, virtualTextureFrom: 0,
    } },
  ]);
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1.2),
    terrain(-75, 'colorMap', true), terrain(-25, 'colorMap', false),
    terrain(25, 'occlusionMap', true), terrain(75, 'occlusionMap', false),
  ]);
  const material = (map, strength) => ({ version: '1.0', type: 'material', shader: 'builtin:terrain-layers',
    blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: {
      u_macroVariation: 0, u_colorMapArea: { x: -21, y: -26, z: 42, w: 52 }, [map]: image, [strength]: 1,
    },
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12,
    files: { [file('colorMap')]: material('u_colorMap', 'u_colorMapStrength'),
      [file('occlusionMap')]: material('u_occlusionMap', 'u_occlusionStrength') },
    // The occlusion map is read as data, so it is an upload of its own beside the colour one: write both.
    textureWrites: [{ entity: doc.entities[2].id, component: 'Terrain', field: 'colorMap', rgba: [255, 255, 255, 255] },
      { entity: doc.entities[4].id, component: 'Terrain', field: 'material', uniform: 'u_occlusionMap', rgba: [255, 255, 255, 255] }],
    countersMin: { 'render.bakes.drawn': 16 },
    expect: [-75, -25, 25, 75].map(x => ({ ...probe(x, 0), rgb: [255, 255, 255], tol: 4 })),
    about: 'Changing pixels of inherited material maps updates the same distant surfaces as component maps',
  });
}

{
  const id = 'oracle-terrain-baked-material-edit';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const terrain = (x, virtualTexture) => entity(virtualTexture ? 'Baked ground' : 'Live ground', [
    transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 42, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
      virtualTexture, virtualTextureFrom: 0,
    } },
  ]);
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1), terrain(-30, false), terrain(30, true)]);
  TERRAIN_SCENES.push({ id, doc, runtimeTextures: true, warm: true, steps: 12, colorSpace: 'linear', msaa: 4,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true,
        depthWrite: true, cull: 0, properties: { u_macroVariation: 0, u_wetBand: 10, u_wetLevel: -100 } },
      [soil]: layer(4),
    },
    materialWrites: [{ entity: doc.entities[2].id, component: 'Terrain', field: 'material', name: 'u_wetLevel', value: 100 }],
    countersMin: { 'render.bakes.drawn': 16 },
    expect: [-30, 30].map(x => ({ ...probe(x, 0), rgb: encodeLinear8([0.55, 0.55, 0.55]), tol: 4 })),
    about: 'An in-place material edit re-bakes distant terrain to match live ground',
  });
}

{
  const id = 'oracle-foliage-weather-wind-edit';
  const material = 'oracle-foliage-weather-wind-restore.esmaterial';
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(1),
    entity('Temporary wind', [{ type: 'Weather', data: { preset: 4, target: -1, progress: 0, drive: 128 } }]),
    mesh('Edited canopy', 'cube', [-40, 0, 0], [0.8, 0.02, 0.8], [1, 1, 1], { material: `/scenes/${material}` }),
  ]);
  TERRAIN_SCENES.push({ id, doc, play: true, colorSpace: 'linear', warm: true, steps: 24,
    materialWrites: [{ entity: doc.entities[3].id, component: 'MeshRenderer', field: 'material', name: 'u_swayWind', value: 3.2 }],
    setField: { entity: doc.entities[2].id, component: 'Weather', key: 'drive', value: 0, steps: 16 },
    // The edit matches the storm's multiplier. Stopping the storm should leave the canopy at its wind-shifted position.
    expect: [[-64, 0], [0, 255], [20, 255], [31, 0]].map(([x, value]) => ({
      ...probe(x, 0), rgb: [value, value, value], tol: 4,
    })),
    about: 'A material edit equal to the temporary weather multiplier survives when weather wind stops',
  });
}

{
  const id = 'oracle-foliage-weather-wind-restore';
  const material = `${id}.esmaterial`, white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(1),
    entity('Temporary wind', [{ type: 'Weather', data: { preset: 4, target: -1, progress: 0, drive: 128 } }]),
    mesh('Restored canopy', 'cube', [-40, 0, 0], [0.8, 0.02, 0.8], [1, 1, 1], { material: `/scenes/${material}` }),
  ]);
  TERRAIN_SCENES.push({ id, doc, play: true, colorSpace: 'linear', warm: true, steps: 24,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: {
        u_baseColor: white, u_tipColor: white, u_translucency: 0, u_specular: 0, u_groundNormal: 1,
        u_windStrength: 20, u_windSpeed: 0, u_windDirection: 90, u_gustScale: 0, u_flutter: 0, u_swayWind: 0.25,
      },
    } },
    setField: { entity: doc.entities[2].id, component: 'Weather', key: 'drive', value: 0, steps: 16 },
    // The restored gust shifts the canopy by 2 units, giving a span of [-78, 2].
    expect: [[-75, 255], [-40, 255], [5, 0]].map(([x, value]) => ({
      ...probe(x, 0), rgb: [value, value, value], tol: 4,
    })),
    about: 'Stopping weather wind restores the material multiplier of a foliage canopy',
  });
}

{
  const id = 'oracle-foliage-weather-wind';
  const material = `${id}.esmaterial`, white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(1),
    entity('Wind only', [{ type: 'Weather', data: { preset: 4, target: -1, progress: 0, drive: 128 } }]),
    mesh('Individually placed canopy', 'cube', [-40, 0, 0], [0.8, 0.02, 0.8], [1, 1, 1], { material: `/scenes/${material}` }),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', play: true, warm: true, steps: 24,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0,
      properties: { u_baseColor: white, u_tipColor: white, u_translucency: 0, u_specular: 0, u_groundNormal: 1,
        u_windStrength: 20, u_windSpeed: 0, u_windDirection: 90, u_gustScale: 0, u_flutter: 0 },
    } },
    // The constant half gust moves the 80-wide canopy right by 0.8 × 20 × 0.5 × 3.2 = 25.6 units.
    expect: [[-64, 0], [0, 255], [20, 255], [31, 0]].map(([x, value]) => ({
      ...probe(x, 0), rgb: [value, value, value], tol: 4,
    })),
    about: 'The weather wind multiplier bends individually placed foliage as well as scattered plants',
  });
}

/** Flat, glossy foliage: changing the view over one pixel should not drop a narrow sunlight reflection. */
function foliageGlint(betweenPixels) {
  const id = betweenPixels ? 'oracle-foliage-glint-between-pixels' : 'oracle-foliage-glint-on-pixel';
  const material = 'oracle-foliage-glint.esmaterial';
  const size = 128, fov = 150, roughness = 0.1, intensity = 0.06;
  const step = 2 * Math.tan(fov * Math.PI / 360) / size;
  const aim = sunAim(betweenPixels ? 90 : Math.atan2(1, Math.SQRT2 * step * 0.5) * 180 / Math.PI, 45);
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, clearFlags: 3 }),
    sun(aim, intensity),
    mesh('Glossy foliage canopy', 'cube', [0, 0, 0], [50, 0.02, 50], [1, 1, 1],
      { material: '/scenes/' + material }),
  ]);
  const files = { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0,
    depthTest: true, depthWrite: true, cull: 0,
    properties: { u_baseColor: black, u_tipColor: black, u_specular: 1, u_roughness: roughness,
      u_translucency: 0, u_windStrength: 0, u_flutter: 0 },
  } };
  const view = (x, y) => norm([-x * step, 1, -y * step]);
  const L = aim.toLight;
  const expect = [[0, 0], [0, -1], [-1, 0], [-1, -1], [2, 2]].map(([x, y]) => {
    const V = view(x + 0.5, y + 0.5), H = norm(L.map((v, i) => v + V[i]));
    const xPair = x - (x & 1) + 0.5, yPair = y - (y & 1) + 0.5;
    const dx = sub(view(xPair + 1, y + 0.5), view(xPair, y + 0.5));
    const dy = sub(view(x + 0.5, yPair + 1), view(x + 0.5, yPair));
    const a2 = roughness ** 4 + 0.125 * (dot(dx, dx) + dot(dy, dy));
    const d = H[1] ** 2 * (a2 - 1) + 1;
    const visibility = 0.5 / (L[1] * Math.sqrt(V[1] ** 2 * (1 - a2) + a2) + V[1] * Math.sqrt(L[1] ** 2 * (1 - a2) + a2));
    const reflectance = 0.04 + 0.96 * (1 - dot(V, H)) ** 5;
    const value = intensity * L[1] * reflectance * visibility * a2 / d ** 2;
    return { x: (size / 2 + x) / (size - 1), y: (size / 2 + y) / (size - 1), rgb: encodeLinear8([value, value, value]), tol: 6 };
  });
  return { id, doc, files, size, colorSpace: 'linear', expect,
    about: 'Glossy foliage integrates a narrow reflected highlight over the perspective pixel' };
}

TERRAIN_SCENES.push(foliageGlint(false), foliageGlint(true));

{
  const id = 'oracle-foliage-strand-shadow';
  const material = `${id}.esmaterial`;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 50, farPlane: 460, clearFlags: 3 });
    view.components[0] = transform([0, 110, 110], axisAngle([1, 0, 0], -45));
    const blade = mesh('Thin blade', 'cube', [0, 0, 0], [1, 1, 1], [1, 1, 1],
      { material: `/scenes/${material}`, castShadows: true, cullBackfaces: false });
    blade.components[1].data.mesh = `/scenes/${id}.esmesh`;
    return [view, ambient(0.15), sun(sunAim(30, 0), 1, [1, 1, 1], { meshShadows: true, shadowExtent: 350, shadowBias: 0.001 }),
      mesh('Receiver', 'cube', [0, -0.6, 0], [1.5, 0.01, 1.5], [0.75, 0.75, 0.75], { castShadows: false }),
      blade, mesh('Reference caster', 'cube', [-20, 7, 0], [0.07, 0.14, 0.02], [0.35, 0.35, 0.35], { castShadows: true })];
  });
  const green = { r: 0.1, g: 0.65, b: 0.14, a: 1 };
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 35, msaa: 4,
    quality: { mode: 'off', asyncShaderCompile: false },
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true,
      cull: 0, properties: { u_bladeWidth: 0.4, u_strandMinPx: 4, u_windStrength: 0, u_flutter: 0, u_baseColor: green, u_tipColor: green },
    } },
    // The wide patch behind the blade should be lit like the adjacent ground. The solid caster still has a shadow.
    twins: { pairs: [[128, 90, 106, 90], [127, 102, 106, 102], [124, 92, 106, 92]]
      .map(pair => pair.map(value => value / (SIZE - 1))), tol: 2 },
    expect: [[76, 90, [94, 94, 94], 5], [106, 90, [186, 186, 186], 5], [128, 123, [169, 194, 171], 12]]
      .map(([x, y, rgb, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol })),
    about: 'Screen-space grass widening keeps the blade visible without enlarging its shadow',
  });
}

function foliageBurst(far) {
  const id = `oracle-foliage-burst-${far ? 'rebased' : 'near'}`;
  const material = 'oracle-foliage-burst.esmaterial';
  const shift = far ? 2 ** 28 : 0;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 22, farPlane: 260, clearFlags: 3 });
    view.components[0] = transform([shift, 64, 64], axisAngle([1, 0, 0], -45));
    const origin = entity('Field origin', [transform([shift, 0, 0])]);
    const blade = mesh('Grass blade', 'cube', [0, 0, 0], [1, 1, 1], [1, 1, 1],
      { material: `/scenes/${material}`, castShadows: false, cullBackfaces: false });
    blade.components[1].data.mesh = '/scenes/oracle-foliage-strand-shadow.esmesh';
    const burst = mesh('Burst origin', 'cube', [8, 1, 0], [0.022, 0.022, 0.022], [1, 0.26, 0.08],
      { castShadows: false, lit: false });
    burst.components.push({ type: 'WindBurst', data: { speed: 100, strength: 50, reach: 28 } });
    const ground = mesh('Ground', 'cube', [0, -1, 0], [0.46, 0.012, 0.52], [0.09, 0.07, 0.055],
      { lit: false, castShadows: false });
    const contents = [ground, blade, burst];
    origin.children = contents.map(e => e.id);
    for (const e of contents) e.parent = origin.id;
    return [view, origin, ...contents, ambient(1)];
  });
  const green = { r: 0.1, g: 0.72, b: 0.18, a: 1 };
  return { id, doc, colorSpace: 'linear', originStep: 16, warm: true, play: true, steps: 17, msaa: 1,
    expect: [[56, 106], [86, 115]].map(([x, y]) => ({ x: x / 255, y: y / 255, rgb: [89, 221, 118], tol: 8 })),
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', depthTest: true, depthWrite: true, cull: 0,
        properties: { u_baseColor: green, u_tipColor: green, u_windStrength: 0, u_flutter: 0, u_wakeBend: 0.55,
          u_wakeMax: 18, u_bladeWidth: 0.4, u_strandMinPx: 2, u_bladeFaceEye: 0, u_specular: 0 } },
    }, about: 'A pressure front bends a nearby blade at the same place in a rebased world' };
}
TERRAIN_SCENES.push(foliageBurst(false), foliageBurst(true));

{
  const id = 'oracle-foliage-projected-strand';
  const material = `${id}.esmaterial`;
  const fov = 130, depth = 100;
  const pixel = 2 * depth * Math.tan(fov * Math.PI / 360) / SIZE;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, nearPlane: 1, farPlane: 300, clearFlags: 3 });
    view.components[0] = transform([0, 13, 0]);
    const blades = [-100, 0, 100].map(offset => {
      const blade = mesh('Blade', 'cube', [(offset + 0.5) * pixel, 0, -depth], [1, 1, 1], [1, 1, 1],
        { material: `/scenes/${material}`, castShadows: false, cullBackfaces: false });
      blade.components[1].data.mesh = `/scenes/${id}.esmesh`;
      return blade;
    });
    return [view, ambient(1), ...blades];
  });
  const green = { r: 0.15, g: 0.9, b: 0.2, a: 1 };
  const pixels = [[128, 123], [127, 126], [125, 126], [131, 134]];
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 18, msaa: 4,
    quality: { mode: 'off', asyncShaderCompile: false },
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true,
      cull: 0, properties: { u_bladeWidth: 3.3, u_strandMinPx: 4, u_windStrength: 0, u_flutter: 0,
        u_baseColor: green, u_tipColor: green, u_specular: 0 },
    } },
    twins: { pairs: pixels.flatMap(([x, y]) => [-100, 100].map(offset =>
      [x, y, x + offset, y].map(value => value / (SIZE - 1)))), tol: 2 },
    expect: pixels.map(([x, y], i) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: i < 2 ? [54, 130, 63] : [0, 0, 0], tol: 6 })),
    about: 'Thin blades at the same view depth keep the same screen width and coverage near the centre and edges',
  });
}

{
  const id = 'oracle-foliage-inherited-colours';
  const map = '/scenes/oracle-terrain-mixed-area-maps.png', black = '/scenes/detail-black.png';
  const wash = `${id}-wash.esmaterial`, palette = `${id}-palette.esmaterial`;
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const field = (name, x, material, override = {}) => entity(name, [transform([x, 0, 0]), {
    type: 'Foliage', data: { mesh: 'builtin:cube', material: `/scenes/${material}`, sizeX: 12, sizeZ: 12, cellSize: 12,
      count: 1, minScale: 0.4, maxScale: 0.4, castShadows: false, lodDistance: 1000, drawDistance: 1200, ...override },
  }]);
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(1), field('Inherited wash', -60, wash),
    field('Covered wash', 0, wash, { colorMap: black }), field('Covered palette', 60, palette, { palette: black }),
  ]);
  const material = properties => ({ version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true,
    depthWrite: true, cull: 0,
    properties: { u_baseColor: white, u_tipColor: white, u_windStrength: 0, u_flutter: 0, u_translucency: 0, u_specular: 0, ...properties },
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [wash]: material({ u_colorMap: map, u_colorMapStrength: 1, u_colorMapArea: { x: -100, y: -100, z: 200, w: 200 } }),
      [palette]: material({ u_palette: map, u_paletteOn: 1 }),
    },
    setField: ['colorMap', 'palette'].map((key, i) => ({ entity: doc.entities[i + 3].id, component: 'Foliage', key, value: 0, steps: 16 })),
    // The sole plant in cell 0 with seed 1 has a top shade of about 0.79.
    expect: [-60, 0, 60].map(x => ({ ...probe(x, 0), rgb: encodeLinear8(Array(3).fill(0.79 * srgbDecode(188 / 255))), tol: 4 })),
    about: 'Generated plants inherit their material colour map or palette when the field has no override',
  });
}

{
  const id = 'oracle-placed-foliage-rotated-streaming';
  const component = { type: 'PlacedFoliage', data: {
    sizeX: 160, sizeZ: 20, cellSize: 10,
    kinds: [{ parts: [{ mesh: 'builtin:cube', lod1Mesh: '', material: '', texture: '', tint: [1, 1, 1, 1], opaque: true,
      castShadows: false }], lodDistance: 128, drawDistance: 12, far: [], farDistance: 0 }],
    records: [0, 72, 0, 0, 0, 0.06],
  } };
  const doc = scene(id, () => [camera({ clearFlags: 3, orthoSize: 10 }), ambient(1),
    entity('Source by transformed plant', [transform([0, 0, -72]), { type: 'WorldStreamingSource', data: { enabled: true } }]),
    entity('Turned planted strip', [transform([0, 0, 0], { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }), component]),
  ]);
  doc.entities[0].components[0].data.position = { x: 0, y: 8, z: -72 };
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 24, expect: [
    { x: 0.5, y: 0.5, rgb: [255, 255, 255], tol: 5 },
    { x: 0.85, y: 0.5, rgb: [0, 0, 0], tol: 2 },
  ], about: 'A hand-placed plant loads near a source in its turned world position' });
}

{
  const id = 'oracle-placed-foliage-orthographic-dolly';
  const moveTo = (distance) => [0, distance / 2, distance * Math.sqrt(3) / 2];
  const crown = [0.042, 0.43, 0.115];
  const distant = [0.055, 0.33, 0.30];
  const kind = (shape, tint) => ({
    parts: [{ mesh: `builtin:${shape}`, lod1Mesh: '', material: '', texture: '', tint: [...tint, 1], opaque: true, castShadows: false }],
    lodDistance: 16, drawDistance: 22, far: [], farDistance: 0,
  });
  const grove = [[-16, -8, 1], [-9, 4, 0.85], [-3, -12, 0.8], [1, 5, 1.05], [9, -4, 0.95], [15, 6, 0.9]];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 23, farPlane: 240 });
    view.components[0] = transform(moveTo(20), axisAngle([1, 0, 0], -30));
    return [view, ambient(1),
      mesh('Soil', 'cube', [0, -1, 0], [1.4, 0.02, 1.4], [0.18, 0.12, 0.075], { lit: false }),
      entity('Hand-placed grove', [transform([0, 0, 0]), { type: 'PlacedFoliage', data: {
        sizeX: 48, sizeZ: 80, cellSize: 8,
        kinds: [kind('cube', [0.23, 0.12, 0.058]), kind('sphere', crown),
          { ...kind('sphere', crown), far: kind('sphere', distant).parts, farDistance: 56 }],
        records: [
          ...grove.flatMap(([x, z, scale]) => [0, x, 2 * scale, z, 0, 0.035 * scale, 1, x, 5.5 * scale, z, 0, 0.078 * scale]),
          ...[-15, -5, 5, 15].flatMap(x => [2, x, 1.6, -34, 0, 0.05]),
        ],
      } }]),
    ];
  });
  const pose = moveTo(180);
  const setField = { entity: doc.entities[0].id, component: 'Transform', key: 'position', value: { x: pose[0], y: pose[1], z: pose[2] }, steps: 72 };
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 36, stepWaitMs: 15, setField, expect: [],
    count: [{ rgb: encodeLinear8(crown), tol: 17, atLeast: 4000 }, { rgb: encodeLinear8(distant), tol: 17, atLeast: 1200 }],
    about: 'Hand-placed trees and their distant counterparts stay visible when an orthographic view dollies away along the same ray' });
}

{
  const id = 'oracle-placed-foliage-orthographic-detail';
  const near = [0.065, 0.47, 0.13], far = [0.06, 0.33, 0.43];
  const part = (shape, tint) => ({ mesh: `builtin:${shape}`, lod1Mesh: '', material: '', texture: '', tint: [...tint, 1], opaque: true, castShadows: false });
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 14, farPlane: 220, clearFlags: 3 });
    view.components[0] = transform([0, 40, 0], axisAngle([1, 0, 0], -90));
    return [view, ambient(1),
      mesh('Soil', 'cube', [0, -1, 0], [2, 0.02, 2], [0.18, 0.12, 0.075], { lit: false }),
      entity('Planted trees', [transform([0, 0, 0]), { type: 'PlacedFoliage', data: {
        sizeX: 60, sizeZ: 60, cellSize: 10,
        kinds: [{ parts: [part('sphere', near)], lodDistance: 20, drawDistance: 37, far: [part('plane', far)], farDistance: 75 }],
        records: [[-8, -5], [-3, 5], [4, -3], [9, 6]].flatMap(([x, z]) => [0, x, 1.5, z, 0, 0.063]),
      } }]),
    ];
  });
  for (const [suffix, zoom] of [['', []], ['-wide', [29]], ['-return', [29, 14]]]) {
    const name = id + suffix;
    const order = suffix === '-wide' ? [far, near] : [near, far];
    const setField = zoom.length ? zoom.map(value => ({ entity: doc.entities[0].id, component: 'Camera', key: 'orthoSize', value, steps: 12 })) : undefined;
    TERRAIN_SCENES.push({ id: name, doc: { ...structuredClone(doc), name }, colorSpace: 'linear', warm: true, steps: 45, stepWaitMs: 15,
      setField, expect: [], count: [{ rgb: encodeLinear8(order[0]), tol: 16, atLeast: 1500 }, { rgb: encodeLinear8(order[1]), tol: 16, atMost: 0 }],
      about: 'A placed tree shows one representation per orthographic zoom level' });
  }
}

{
  const id = 'oracle-placed-foliage-perspective-handoff';
  const near = [0.065, 0.47, 0.13], far = [0.06, 0.33, 0.43];
  const part = (shape, tint) => ({ mesh: `builtin:${shape}`, lod1Mesh: '', material: '', texture: '', tint: [...tint, 1], opaque: true, castShadows: false });
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 50, nearPlane: 1, farPlane: 220, clearFlags: 3 });
    view.components[0] = transform([0, 39, 0], axisAngle([1, 0, 0], -90));
    return [view, ambient(1),
      mesh('Soil', 'cube', [0, -1.5, 0], [2, 0.02, 2], [0.18, 0.12, 0.075], { lit: false }),
      entity('Tree and proxy with the same origin', [transform([0, 0, 0]), { type: 'PlacedFoliage', data: {
        sizeX: 20, sizeZ: 20, cellSize: 10,
        kinds: [{ parts: [part('sphere', near)], lodDistance: 20, drawDistance: 40, far: [part('plane', far)], farDistance: 80 }],
        records: [0, 0, 0, 0, 0, 0.16],
      } }]),
    ];
  });
  for (const [suffix, heights] of [['', []], ['-at-boundary', [40]], ['-outside', [41]], ['-return', [41, 39]]]) {
    const name = id + suffix;
    const farther = suffix === '-at-boundary' || suffix === '-outside';
    const order = farther ? [far, near] : [near, far];
    const setField = heights.length ? heights.map(value => ({ entity: doc.entities[0].id, component: 'Transform', key: 'position.y', value, steps: 12 })) : undefined;
    TERRAIN_SCENES.push({ id: name, doc: { ...structuredClone(doc), name }, colorSpace: 'linear', warm: true, steps: 32,
      setField, expect: [], count: [{ rgb: encodeLinear8(order[0]), tol: 16, atLeast: 6000 }, { rgb: encodeLinear8(order[1]), tol: 16, atMost: 0 }],
      about: 'A perspective view hands a plant from the detailed mesh to its proxy exactly once at the shared distance' });
  }
}

function foliageStrandCoverage() {
  const id = 'oracle-foliage-strand-coverage';
  const material = id + '.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, projectionType: 0, fov: 120, nearPlane: 1, farPlane: 300 });
    view.components[0] = transform([0, 13, 0]);
    const patch = mesh('Paired blades in one cell', 'cube', [0, 0, -100], [1, 1, 1], [1, 1, 1], {
      material: `/scenes/${material}`, castShadows: false, cullBackfaces: false, color: { r: 1, g: 1, b: 1, a: 0.45 },
    });
    patch.components[1].data.mesh = `/scenes/${id}.esmesh`;
    return [view, ambient(1), patch];
  });
  const green = { r: 0.15, g: 0.9, b: 0.2, a: 1 };
  return { id, doc, colorSpace: 'linear', warm: true, steps: 72, msaa: 4,
    quality: { mode: 'off', asyncShaderCompile: false },
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_baseColor: green, u_tipColor: green, u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0,
        u_thinDistance: 200, u_thinStep: 2, u_thinKeep: 0.34, u_thinGrow: 4,
        u_bladeWidth: 0.85, u_bladeHeight: 28, u_strandMinPx: 2,
      },
    } },
    // The tip is left out: its coverage is a share of a pixel, and how a share becomes samples (alpha to coverage) is the GPU's own —
    // a software rasteriser drops the top six rows a D3D GPU keeps and Metal keeps one more. Mid-blade every sample is covered.
    expect: [
      [128, 130, [45, 111, 53]], [212, 130, [45, 111, 53]], [128, 133, [43, 106, 50]], [212, 115, [0, 0, 0]], [128, 115, [0, 0, 0]],
    ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 6 })),
    twins: { pairs: [115, 129, 130, 133, 136, 145].map(y => [128, y, 212, y].map(v => v / (SIZE - 1))), tol: 2 },
    about: 'Blade coverage follows the vertex widening in the same cell, even away from the centre of the camera',
  };
}
TERRAIN_SCENES.push(foliageStrandCoverage());

function foliageGridShadow() {
  const id = 'oracle-foliage-grid-shadow';
  const material = id + '.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, projectionType: 0, fov: 42, nearPlane: 0.1, farPlane: 498 });
    view.components[0] = transform([0, 105, 106], axisAngle([1, 0, 0], -45));
    return [view, ambient(0.16), sun(sunAim(43, 80), 1, [1, 1, 1], { meshShadows: true, shadowExtent: 275, shadowBias: 0.001 }),
      mesh('Soil', 'cube', [0, -0.7, 0], [2.24, 0.014, 2.24], [0.55, 0.47, 0.37], { castShadows: false }),
      mesh('Shadow reference', 'cube', [38, 11, 0], [0.1, 0.22, 0.12], [0.9, 0.44, 0.12], { castShadows: true }),
      entity('Meadow', [transform([-20, 0, 0]), { type: 'Foliage', data: {
        material: `/scenes/${material}`, sizeX: 30, sizeZ: 27, cellSize: 64, count: 32, seed: 54,
        minScale: 0.9, maxScale: 1.1, bladeHeight: 18, bladeWidth: 5.3, bladeLean: 0.10,
        drawDistance: 500, lodDistance: 500, castShadows: true, farLevels: 1,
      } }]),
    ];
  });
  const dark = [84, 78, 70], lit = [182, 170, 153];
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 72,
    quality: { mode: 'off', asyncShaderCompile: false },
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_baseColor: { r: 0.09, g: 0.38, b: 0.047, a: 1 }, u_tipColor: { r: 0.43, g: 0.69, b: 0.14, a: 1 }, u_tipFrom: 0.10,
        u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0, u_strandMinPx: 0,
      },
    } },
    // The first three points receive shadows from individual blades of grass, each inside a blade's shadow by a pixel all round: the
    // edge of one moves by a part of a pixel as the cells are grown.
    expect: [[35, 141, dark], [85, 121, dark], [88, 132, dark], [55, 138, lit], [170, 122, dark]]
      .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 8 })),
    about: 'GPU grass casts shadows from the same root positions as the visible blades, including the nearest distance band',
  };
}
TERRAIN_SCENES.push(foliageGridShadow());

function foliageShadowCameraDistance() {
  const id = 'oracle-foliage-shadow-camera-distance';
  const faded = id + '-fade.esmaterial';
  const control = id + '-control.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, projectionType: 0, fov: 42, nearPlane: 0.1, farPlane: 500 });
    view.components[0] = transform([0, 105, 105], axisAngle([1, 0, 0], -45));
    return [view, ambient(0.16), sun(sunAim(42, 0), 1, [1, 1, 1], { meshShadows: true, shadowExtent: 270, shadowBias: 0.001 }),
      mesh('Soil', 'cube', [0, -0.7, 0], [2.24, 0.014, 2.24], [0.55, 0.47, 0.37], { castShadows: false }),
      mesh('Faded foliage', 'cube', [-24, 12, 0], [0.16, 0.24, 0.12], [1, 1, 1],
        { material: `/scenes/${faded}`, castShadows: true }),
      mesh('Shadow control', 'cube', [24, 12, 0], [0.16, 0.24, 0.12], [1, 1, 1],
        { material: `/scenes/${control}`, castShadows: true }),
    ];
  });
  const green = { r: 0.11, g: 0.42, b: 0.08, a: 1 };
  const material = (fade) => ({
    version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_baseColor: green, u_tipColor: green, u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0,
      u_thinDistance: fade ? 240 : 0, u_thinEnd: fade ? 110 : 0,
    },
  });
  const litSoil = [181, 169, 152];
  return { id, doc, colorSpace: 'linear', warm: true, steps: 72, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false },
    files: { [faded]: material(true), [control]: material(false) },
    // Two positions under the vanished caster and one under the still-visible one.
    expect: [
      [80, 110, litSoil], [79, 124, litSoil], [162, 100, [84, 78, 70]], [184, 106, [75, 141, 64]],
    ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 8 })),
    about: 'Foliage follows the perspective scene camera distance in both the colour pass and the directional shadow pass',
  };
}
TERRAIN_SCENES.push(foliageShadowCameraDistance());

function foliageWaterDepthEdge() {
  const id = 'oracle-foliage-water-depth-edge';
  const grass = id + '-grass.esmaterial';
  const water = id + '-pool.esmaterial';
  const waterColor = { r: 0.016, g: 0.26, b: 0.42, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, projectionType: 0, fov: 39, nearPlane: 0.1, farPlane: 300 });
    view.components[0] = transform([-1, 49, 25], axisAngle([1, 0, 0], -57));
    return [view, ambient(1),
      mesh('Bank and pool floor', 'cube', [0, -1, 0], [1.36, 0.02, 1.36], [0.23, 0.14, 0.076], { lit: false }),
      entity('Water zone', [transform([0, 0, 0]), { type: 'WaterZone', data: {
        sizeX: 142, sizeZ: 140, resolution: 192, surf: 0, ripples: 0, farDistance: false, material: `/scenes/${water}`,
      } }]),
      entity('Shallow pool', [transform([-29.8, 0.55, 0]), { type: 'WaterBody', data: {
        form: 1, sizeX: 58, sizeZ: 87, waveHeight: 0, shoreWidth: 0, affectsTerrain: false,
      } }]),
      entity('Meadow', [transform([0, 0, 0]), { type: 'Foliage', data: {
        material: `/scenes/${grass}`, sizeX: 100, sizeZ: 80, cellSize: 112, count: 6200, seed: 41,
        minScale: 0.9, maxScale: 1.1, bladeHeight: 3.2, bladeWidth: 0.89, bladeLean: 0.075,
        drawDistance: 178, lodDistance: 140, castShadows: false, farLevels: 1, waterDepth: 0,
      } }]),
    ];
  });
  const files = {
    [grass]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_baseColor: { r: 0.062, g: 0.38, b: 0.043, a: 1 }, u_tipColor: { r: 0.42, g: 0.75, b: 0.145, a: 1 },
        u_tipFrom: 0.07, u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0, u_strandMinPx: 0,
      } },
    [water]: { version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_shallowColor: waterColor, u_deepColor: waterColor, u_waveHeight: 0, u_density: 0.72, u_mirror: 0,
        u_foamWidth: 0, u_foamCrest: 0, u_rippleStrength: 0, u_reflectance: 0.03, u_causticStrength: 0,
        u_refractionStrength: 0, u_edgeSoftness: 0,
      } },
  };
  return { id, doc, files, colorSpace: 'linear', warm: true, steps: 80, msaa: 1,
    // The first four rays lie inside the pool where blended grid density previously planted blades.
    expect: [
      [116, 50, [119, 117, 103], 8], [120, 74, [119, 117, 103], 8],
      [121, 156, [119, 116, 102], 8], [120, 201, [120, 116, 101], 8],
      [185, 62, [124, 177, 78], 18],
    ].map(([x, y, rgb, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol })),
    about: 'Grass with a dry-ground depth limit stops at the pool edge even when the shoreline crosses the interior of a foliage cell',
  };
}
TERRAIN_SCENES.push(foliageWaterDepthEdge());

function foliageRaisedGroundEdge() {
  const id = 'oracle-foliage-raised-ground-edge';
  const material = id + '.esmaterial';
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, projectionType: 0, fov: 36, nearPlane: 0.1, farPlane: 320 });
    eye.components[0] = transform([-14, 41, 35], axisAngle([1, 0, 0], -26));
    const clay = { r: 0.245, g: 0.125, b: 0.074, a: 1 };
    return [eye, ambient(0.95), sun(sunAim(45, 95), 0.34),
      mesh('Lower ground', 'cube', [-14, -1, -43], [2, 0.02, 2], [0.10, 0.158, 0.22], { lit: false }),
      entity('Raised plateau', [transform([-38.4, 13, -37]), { type: 'Terrain', data: {
        sizeX: 64, sizeZ: 48, cellSize: 1, collision: false, height: 0, baseY: 0,
        layerColor0: clay, layerColor1: clay, layerColor2: clay, layerColor3: clay,
      } }]),
      entity('Grass', [transform([0, 0, -39]), { type: 'Foliage', data: {
        material: `/scenes/${material}`, sizeX: 96, sizeZ: 52, cellSize: 96, count: 4200, seed: 49,
        minScale: 0.94, maxScale: 1.06, bladeHeight: 2.1, bladeWidth: 1.22, bladeLean: 0.10,
        drawDistance: 245, lodDistance: 170, castShadows: false, farLevels: 1,
      } }]),
    ];
  });
  const lower = [89, 111, 129];
  return { id, doc, colorSpace: 'linear', warm: true, steps: 72, msaa: 1,
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_baseColor: { r: 0.079, g: 0.35, b: 0.048, a: 1 }, u_tipColor: { r: 0.44, g: 0.68, b: 0.19, a: 1 }, u_tipFrom: 0.06,
        u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0, u_strandMinPx: 0,
      },
    } },
    // The first three rays pass below the plateau lip; the fourth sees grass immediately inside the edge.
    expect: [
      [166, 163, lower, 5], [168, 176, lower, 5], [170, 181, lower, 5], [160, 145, [108, 154, 75], 18],
    ].map(([x, y, rgb, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol })),
    about: 'Grass roots stay on raised terrain where its edge cuts through a streamed foliage cell',
  };
}
TERRAIN_SCENES.push(foliageRaisedGroundEdge());

function foliageScaledGrassFade() {
  const id = 'oracle-foliage-scaled-grass-fade';
  const material = id + '.esmaterial';
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, projectionType: 0, fov: 34, nearPlane: 0.1, farPlane: 300 });
    eye.components[0] = transform([0, 26, 0], axisAngle([1, 0, 0], -22));
    return [eye, ambient(1), mesh('Soil', 'cube', [0, -1, -65], [1.6, 0.02, 1.7], [0.23, 0.12, 0.061], { lit: false }),
      ...[-53, -79, -91].map((z, i) => entity('Meadow band ' + i, [transform([0, 0, z]), {
        type: 'Foliage', data: {
          material: `/scenes/${material}`, sizeX: 48, sizeZ: 8, cellSize: 64, count: 750, seed: 23,
          minScale: 0.32, maxScale: 0.32, bladeHeight: 14, bladeWidth: 2.8, bladeLean: 0.07,
          drawDistance: 103, lodDistance: 110, castShadows: false, farLevels: 1,
        },
      }])),
    ];
  });
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_baseColor: { r: 0.09, g: 0.35, b: 0.035, a: 1 },
      u_tipColor: { r: 0.56, g: 0.78, b: 0.19, a: 1 },
      u_windStrength: 0, u_wakeBend: 0, u_flutter: 0, u_specular: 0, u_thinFade: 0.5, u_strandMinPx: 0,
    },
  } };
  return { id, doc, files, colorSpace: 'linear', warm: true, steps: 52, msaa: 1,
    // The fields use the same short blades. The two distant fields still have visible tips partway into the fade.
    expect: [
      [107, 78, [136, 167, 82]], [130, 94, [138, 174, 83]], [125, 147, [149, 186, 91]],
      [128, 114, [132, 97, 70]],
    ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 18 })),
    count: [{ rgb: [146, 172, 77], tol: 17, atLeast: 4100 }],
    about: 'Short GPU grass stays above ground partway into the distance fade',
  };
}
TERRAIN_SCENES.push(foliageScaledGrassFade());

for (const far of [false, true]) {
  const id = `oracle-tree-wind-phase-${far ? 'rebased' : 'near'}`;
  const shift = far ? 2 ** 28 : 0;
  const material = 'oracle-tree-wind-phase.esmaterial';
  // The translation is a whole number of wind cycles to within 0.000001 radians at this float frequency.
  const frequency = 30223290 / 2 ** 28;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 150, nearPlane: 1, farPlane: 500, clearFlags: 3 });
    view.components[0] = transform([shift, 0, 180]);
    const anchor = entity('Grove anchor', [transform([shift, 0, 0])]);
    const trees = [-110, -55, 0, 55, 110].map(x => mesh('Tree sway sample', 'cube', [x, 0, 0], [0.8, 1, 1], [1, 1, 1], {
      mesh: '/scenes/tree-sway.esmesh', material: `/scenes/${material}`, castShadows: false,
    }));
    anchor.children = trees.map(tree => tree.id);
    for (const tree of trees) tree.parent = anchor.id;
    return [view, ambient(1), anchor, ...trees];
  });
  const crown = [105, 216, 115], empty = [0, 0, 0];
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 32, warm: true, steps: 24, msaa: 1,
    // Sample both sides of the displaced crown edges, as well as fixed roots.
    expect: [[34, 92, crown], [38, 98, crown], [60, 96, empty], [82, 96, crown], [156, 98, empty],
      [177, 95, crown], [225, 95, crown], [38, 160, crown], [107, 160, empty], [177, 160, crown]]
      .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 10 })),
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:tree', blendMode: 0, depthTest: true, depthWrite: true,
      properties: { u_tint: { r: 0.13, g: 0.68, b: 0.16, a: 1 }, u_roughness: 1, u_metallic: 0,
        u_windDirection: 90, u_gustScale: frequency, u_windSpeed: 0, u_windStrength: 1,
        u_trunkSway: 0.2, u_branchSway: 0, u_leafFlutter: 0, u_treeHeight: 140, u_vertexReach: 45 },
    } }, about: 'Tree crowns sample the same frozen gust on both sides of a large world translation while the roots stay put',
  });
}

for (const far of [false, true]) {
  const id = `oracle-foliage-wind-phase-${far ? 'rebased' : 'near'}`;
  // A direction of 90 degrees and a frequency of 0.5 give the same phase
  // in the distant field and a field translated by the remainder of one wave.
  const distant = 2 ** 28;
  const shift = far ? distant : (distant * 0.5 % (2 * Math.PI)) / 0.5;
  const grass = 'oracle-foliage-wind-phase.esmaterial';
  const ground = { r: 0.11, g: 0.06, b: 0.03, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 7.4, farPlane: 20 });
    view.components[0].data.position = { x: shift, y: 7, z: 0 };
    const anchor = entity('Field anchor', [transform([shift, 0, 0])]);
    const field = entity('Grass', [transform([0, 0, 0]), { type: 'Foliage', data: {
      material: `/scenes/${grass}`, sizeX: 12, sizeZ: 6, count: 220, cellSize: 16, seed: 17,
      bladeWidth: 0.2, bladeHeight: 1.7, minScale: 0.9, maxScale: 1, bladeLean: 0.15,
      lodDistance: 20, drawDistance: 32, castShadows: false,
    } }]);
    const lawn = entity('Soil', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 16, sizeZ: 16, cellSize: 0.5, height: 0, collision: false,
      layerColor0: ground, layerColor1: ground, layerColor2: ground, layerColor3: ground,
    } }]);
    anchor.children = [field.id, lawn.id];
    for (const child of [field, lawn]) child.parent = anchor.id;
    return [view, ambient(1), anchor, field, lawn];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 16, warm: true, steps: 64, msaa: 1,
    expect: [[71, 111, [77, 110, 58]], [100, 90, [91, 122, 66]], [205, 86, [92, 124, 68]],
      [81, 123, [95, 73, 54]], [106, 97, [95, 73, 54]], [147, 171, [95, 73, 54]]]
      .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 10 })),
    files: { [grass]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_windDirection: 90, u_gustScale: 0.5, u_windSpeed: 0, u_windStrength: 2, u_flutter: 0,
        u_translucency: 0, u_specular: 0, u_bladeFaceEye: 0 },
    } }, about: 'A frozen gust bends grass in the same bands near and far from the world origin',
  });
}

for (const far of [false, true]) {
  const id = `oracle-foliage-contact-${far ? 'rebased' : 'near'}`;
  const shift = far ? 2 ** 28 : 0;
  const grass = 'oracle-foliage-contact.esmaterial', soil = 'oracle-foliage-contact-ground.esmaterial';
  const green = { r: 0.08, g: 0.65, b: 0.15, a: 1 };
  const ground = { r: 0.11, g: 0.06, b: 0.03, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 2.8, farPlane: 20 });
    view.components[0].data.position = { x: shift, y: 6, z: shift };
    const anchor = entity('Field anchor', [transform([shift, 0, shift])]);
    const field = entity('Grass', [transform([0, 0, 0]), { type: 'Foliage', data: {
      material: `/scenes/${grass}`, sizeX: 5, sizeZ: 5, count: 580, cellSize: 8, seed: 17,
      bladeWidth: 0.10, bladeHeight: 1.15, minScale: 0.9, maxScale: 1, bladeLean: 0.15,
      lodDistance: 20, drawDistance: 32, castShadows: false,
    } }]);
    const contact = entity('Parting point', [transform([0.625, 0, 0.125]), { type: 'FoliageContact', data: {
      radius: 1.45, strength: 1, recovery: 0.6,
    } }]);
    const lawn = entity('Soil', [transform([0, 0, 0]), { type: 'Terrain', data: {
      material: `/scenes/${soil}`, sizeX: 10, sizeZ: 10, cellSize: 0.5, height: 0, collision: false,
    } }]);
    anchor.children = [field.id, contact.id, lawn.id];
    for (const child of [field, contact, lawn]) child.parent = anchor.id;
    return [view, ambient(1), anchor, field, contact, lawn];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 16, warm: true, play: true, steps: 64, msaa: 1,
    // Probe the stems bent out of the contact as well as the soil they uncover.
    expect: [[152, 69, [65, 176, 89]], [114, 105, [64, 173, 87]], [197, 116, [56, 154, 77]],
      [138, 80, [96, 74, 55]], [158, 94, [96, 74, 55]], [179, 109, [96, 74, 55]]]
      .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 8 })),
    count: [{ rgb: [63, 171, 86], tol: 36, atLeast: 8500 }],
    files: {
      [grass]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
        properties: { u_baseColor: green, u_tipColor: green, u_groundNormal: 1, u_windStrength: 0, u_flutter: 0,
          u_translucency: 0, u_specular: 0, u_contactBend: 1.8, u_contactMax: 0.7, u_bladeFaceEye: 0 } },
      [soil]: { version: '1.0', type: 'material', shader: 'builtin:terrain', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_antiTile: 0, u_macroVariation: 0, u_relief: 0,
          ...Object.fromEntries([0, 1, 2, 3].map(i => [`u_tint${i}`, ground])) } },
    }, about: 'Grass bends around the same parent-relative contact on the ground near and far from the origin',
  });
}

{
  const id = 'oracle-foliage-parented-ground-rebased';
  const material = `${id}.esmaterial`;
  const green = { r: 0.08, g: 0.62, b: 0.17, a: 1 };
  const soil = { r: 0.44, g: 0.28, b: 0.14, a: 1 };
  const centres = [15, 25].flatMap(x => [-7, 5].map(z => [x, z]));
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 36, nearPlane: 0.1, farPlane: 140 });
    view.components[0].data.position = { x: 1000000000, y: 70, z: 0 };
    const anchor = entity('World anchor', [transform([1000000000, 0, 0])]);
    const group = entity('Plot group', [transform([0, 0, 0])]);
    const plots = [-20, 20].map(x => entity('Soil plot', [transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 26, sizeZ: 30, height: 0, cellSize: 0.5, collision: false,
      layerColor0: soil, layerColor1: soil, layerColor2: soil, layerColor3: soil,
    } }]));
    const fields = centres.map(([x, z]) => entity('Plant field', [transform([x, 0, z]), { type: 'Foliage', data: {
      mesh: 'builtin:cube', material: `/scenes/${material}`, sizeX: 9, sizeZ: 10, cellSize: 12,
      count: 1, seed: 1, minScale: 0.037, maxScale: 0.037, castShadows: false, lodDistance: 200, drawDistance: 300,
    } }]));
    const children = [...plots, ...fields];
    anchor.children = [group.id];
    group.parent = anchor.id;
    group.children = children.map(child => child.id);
    for (const child of children) child.parent = group.id;
    return [view, ambient(1), anchor, group, ...children];
  });
  const pixel = (x, z) => ({ x: 0.5 + x / 72, y: 0.5 + z / 72 });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 48, stepWaitMs: 20, msaa: 1,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: {
        u_baseColor: green, u_tipColor: green, u_windStrength: 0, u_flutter: 0, u_translucency: 0, u_specular: 0,
      },
    } },
    expect: [
      ...centres.map(([x, z]) => ({ ...pixel(x + 0.057 * 9, z + 0.452 * 10), rgb: encodeLinear8([green.r, green.g, green.b].map(c => c * 0.79)), tol: 8 })),
      { ...pixel(-20, 0), rgb: encodeLinear8([soil.r, soil.g, soil.b]), tol: 8 },
      { ...pixel(0, 0), rgb: [0, 0, 0], tol: 3 },
    ], about: 'Parented foliage samples the soil under its real placement, keeping all four plants on the right plot' });
}

{
  const id = 'oracle-foliage-scaled-distribution';
  const material = id + '.esmaterial';
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1),
    entity('Stretched rectangular field', [transform([20, 0, -10], null, [1.8, 1, 0.5]), {
      type: 'Foliage', data: { mesh: 'builtin:cube', material: '/scenes/' + material, sizeX: 60, sizeZ: 16, cellSize: 60,
        count: 1, seed: 1, minScale: 0.055, maxScale: 0.055, castShadows: false, lodDistance: 1000, drawDistance: 1200 },
    }]),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 24,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: {
        u_baseColor: white, u_tipColor: white, u_windStrength: 0, u_flutter: 0, u_translucency: 0, u_specular: 0,
      },
    } },
    // Seed 1 puts the plant 5.7% across from the centre and 45.2% down from it.
    expect: [[26, -6.4, 0.79], [26, 3.6, 0]].map(([x, z, value]) => ({
      ...probe(x, z), rgb: encodeLinear8([value, value, value]), tol: 4,
    })),
    about: 'A deterministic plant stays inside the scaled rectangular area and clear of the former spill position',
  });
}

{
  const id = 'oracle-foliage-rotated-field-map';
  const material = id + '.esmaterial';
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1),
    entity('Turned and stretched field', [transform([0, 0, 0], { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, [1.8, 1, 0.5]), {
      type: 'Foliage', data: { mesh: 'builtin:cube', material: '/scenes/' + material, sizeX: 60, sizeZ: 12, cellSize: 60,
        count: 1, seed: 1, minScale: 0.055, maxScale: 0.055, castShadows: false, lodDistance: 1000, drawDistance: 1200,
        colorMap: '/scenes/oracle-terrain-mixed-area-maps.png', colorMapStrength: 1, colorMapFrom: 0 },
    }]),
  ]);
  const oracle = { id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: {
        u_baseColor: white, u_tipColor: white, u_windStrength: 0, u_flutter: 0, u_translucency: 0, u_specular: 0,
      },
    } },
    // The plant's centre lies at about (2.7, -6.2), outside the old unturned map's Z range of -3 to 3.
    expect: [
      { ...probe(2.7, -6.2), rgb: encodeLinear8(Array(3).fill(0.79 * srgbDecode(188 / 255))), tol: 4 },
      { ...probe(2.7, 10), rgb: [0, 0, 0], tol: 2 },
    ],
    about: 'The colour map follows a plant on a turned and stretched foliage field',
  };
  TERRAIN_SCENES.push(oracle);

  const rebasedId = 'oracle-foliage-rebased-field-map';
  const rebased = structuredClone(doc);
  rebased.name = rebasedId;
  for (const item of rebased.entities) {
    const { position } = item.components.find(c => c.type === 'Transform').data;
    position.x += 2 ** 28;
    position.z += 2 ** 28;
  }
  TERRAIN_SCENES.push({ ...oracle, id: rebasedId, doc: rebased, originStep: 512,
    about: 'The colour map still follows the turned foliage field when its corner lies between world-space float values',
  });
}

{
  const id = 'oracle-foliage-area-map-projection';
  const material = `${id}.esmaterial`;
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1),
    mesh('Broad horizontal leaves', 'cube', [0, 0, 0], [0.96, 0.01, 0.96], [1, 1, 1], { material: `/scenes/${material}` }),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:foliage', blendMode: 0, depthTest: true,
      depthWrite: true, cull: 0, properties: {
        u_baseColor: white, u_tipColor: white, u_windStrength: 0, u_flutter: 0, u_translucency: 0, u_specular: 0,
        u_colorMap: '/scenes/oracle-terrain-area-map-minification.png', u_colorMapStrength: 1,
        u_colorMapArea: { x: -22, y: -22, z: 44, w: 44 },
      },
    } },
    // Each pixel inside the rectangle covers several checks. Outside it, the leaf keeps its white material.
    expect: [[-30, 0, 1], [0, -30, 1], [30, 0, 1], [0, 30, 1], [-9, 0, 0.5], [0, 0, 0.5], [9, 0, 0.5]].map(([x, z, value]) => ({
      ...probe(x, z), rgb: encodeLinear8([value, value, value]), tol: 4,
    })),
    about: 'A foliage colour map averages fine detail and affects only its own world-space area',
  });
}

{
  const id = 'oracle-terrain-area-map-minification';
  const image = `/scenes/${id}.png`, soil = `${id}.esterrainlayer`;
  const layered = `${id}-layers.esmaterial`, rock = `${id}-rock.esmaterial`;
  const terrain = (x, layers, baked, map = 'occlusionMap') => entity(baked ? 'Baked layered terrain' : layers ? 'Live layered terrain' : `Rock terrain with ${map}`, [
    transform([x, 0, 0]), { type: 'Terrain', data: {
      sizeX: 42, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${layers ? layered : rock}`,
      ...(layers ? { layers: [`/scenes/${soil}`] } : {}),
      [map]: image, virtualTexture: baked, virtualTextureFrom: 0,
    } },
  ]);
  const columns = [-75, -25, 25, 75];
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1),
    terrain(columns[0], false, false), terrain(columns[1], true, false), terrain(columns[2], true, true),
    terrain(columns[3], false, false, 'colorMap'),
  ]);
  const material = shader => ({ version: '1.0', type: 'material', shader, blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: { u_antiTile: 0, u_macroVariation: 0, u_blendNoise: 0 } });
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const standard = material('builtin:terrain');
  Object.assign(standard.properties, { u_tint0: white, u_tint1: white, u_tint2: white, u_tint3: white, u_relief: 0 });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: { [rock]: standard, [layered]: material('builtin:terrain-layers'), [soil]: layer(4) },
    countersMin: { 'render.bakes.drawn': 2 },
    // The black and white checks cover equal areas, and each pixel
    // spans multiple checks along both axes at this distance.
    expect: columns.flatMap(x => [-6, 0, 6].map(dx => ({
      ...probe(x + dx, 0), rgb: encodeLinear8([0.5, 0.5, 0.5]), tol: 5,
    }))),
    about: 'Area colour and occlusion maps keep their average contribution on distant live and baked terrain',
  });
}

{
  const id = 'oracle-terrain-projection-brightness';
  const layered = `${id}-layers.esmaterial`, rock = `${id}-rock.esmaterial`;
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const columns = [-75, -25, 25, 75];
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(0.5),
    ...[[-42, layered, [0, 37, 38, 42]], [42, rock, [0, 28, 32, 36]]].flatMap(([z, material, angles]) => columns.map((x, i) => {
      const angle = angles[i];
      const plot = mesh(`Ground at ${angle} degrees`, 'cube', [x, 0, z], [0.42, 0.02, 0.42],
        z < 0 ? [1, 1, 1] : [0, 0, 0], { material: `/scenes/${material}` });
      plot.components[0].data.rotation = axisAngle([Math.SQRT1_2, 0, Math.SQRT1_2], angle);
      return plot;
    })),
  ]);
  const material = (shader, properties) => ({ version: '1.0', type: 'material', shader,
    blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: { u_macroVariation: 0, u_antiTile: 0, u_blendNoise: 0, u_heightBlend: 0, ...properties },
  });
  const expect = [-42, 42].flatMap(z => columns.map(x => ({
    ...probe(x, z), rgb: encodeLinear8([0.5, 0.5, 0.5]), tol: 1,
  })));
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, expect,
    files: { [layered]: material('builtin:terrain-layers', { u_layerCount: 1 }),
      [rock]: material('builtin:terrain', { u_tint3: white, u_relief: 0 }) },
    about: 'A uniform ground material stays equally bright as slopes begin to use side projections',
  });
}

{
  const id = 'oracle-terrain-normal-vector-resize';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(0.1), sun(sunAim(40, 270), 0.8, undefined, { meshShadows: false }),
    entity('Ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 48, sizeZ: 48, height: 0, cellSize: 3, detail: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
    } }]),
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        cull: 0, properties: { u_antiTile: 0, u_macroVariation: 0 } },
      [soil]: { ...layer(12.5), tint: [0.5, 0.5, 0.5], normal: `/scenes/${id}.png`, normalStrength: 1, roughness: 1 },
    },
    // At the tile seam the first packed texel contains 9/16 steep and 7/16 flat.
    // Its filtered slope exceeds tan(40 degrees), so the sun contributes no direct light.
    expect: [{ ...probe(0.390625, 0), rgb: encodeLinear8([0.05, 0.05, 0.05]), tol: 4 }],
    about: 'Filtering steep and flat normals during layer resize preserves where they face away from the sun',
  });
}

{
  const id = 'oracle-terrain-normal-map-slopes';
  const material = `${id}.esmaterial`, hexMaterial = `${id}-hex.esmaterial`;
  const normal = `/scenes/${id}.png`;
  const strengths = [0, 1, 1, 0.5], positions = [-75, -25, 25, 75];
  const layerFile = strength => `${id}-${strength * 10}.esterrainlayer`;
  const doc = scene(id, () => [
    camera({ clearFlags: 3, farPlane: 800 }), ambient(0.1),
    sun(sunAim(50, 270), 0.8, undefined, { meshShadows: false }),
    ...positions.map((x, i) => entity(i === 2 ? 'Baked terrain' : `Live terrain ${i}`, [transform([x, 0, 0]),
      { type: 'Terrain', data: { sizeX: 42, sizeZ: 56, height: 0, cellSize: 3, detail: 1, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${i === 3 ? hexMaterial : material}`,
        layers: [`/scenes/${layerFile(strengths[i])}`], virtualTexture: i === 2, virtualTextureFrom: 0 } },
    ])),
  ]);
  const groundMaterial = { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true,
    depthWrite: true, cull: 0, properties: { u_antiTile: 0, u_macroVariation: 0 } };
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24,
    files: {
      [material]: groundMaterial,
      [hexMaterial]: { ...groundMaterial, properties: { ...groundMaterial.properties, u_antiTile: 1, u_antiTileTurn: 0 } },
      ...Object.fromEntries([0, 0.5, 1].map(normalStrength => [layerFile(normalStrength),
        { ...layer(4), tint: [0.5, 0.5, 0.5], roughness: 1, normal, normalStrength }])),
    },
    countersMin: { 'render.bakes.drawn': 2 },
    // The authored normal tilts about 74 degrees and the half-strength normal
    // about 60 degrees. Both face away from the sun, 40 degrees off vertical.
    expect: positions.map((x, i) => {
      const light = 0.5 * (0.1 + (i === 0 ? 0.8 * Math.sin(50 * Math.PI / 180) : 0));
      return { ...probe(x, 0), rgb: encodeLinear8([light, light, light]), tol: 5 };
    }),
    about: 'Strong authored terrain normals keep live and baked ground facing the correct way',
  });
}

for (const distant of [false, true]) {
  const id = `oracle-terrain-wide-layer-normals-${distant ? 'far' : 'near'}`;
  const material = `${id}.esmaterial`, mapped = `${id}.esterrainlayer`;
  const drop = distant ? 360 : 16, half = 20, tile = 4, farScale = 4.3;
  const sunAngle = 50;
  const aim = sunAim(sunAngle, 270);
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: Math.atan(half / drop) * 360 / Math.PI, clearFlags: 3, farPlane: 900 });
    view.components[0].data.position.y = drop;
    return [
      view, ambient(0.1), sun(aim, 0.8, undefined, { meshShadows: false }),
      entity('Normal mapped ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 44, sizeZ: 44, cellSize: 2, height: 0, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${mapped}`],
      } }]),
    ];
  });
  // Each texture half has one normal. Probe inside both halves at both scales,
  // keeping away from their filtering boundary and testing each mix direction.
  const tilt = (220 - 128) / 127;
  const steep = tilt / (Math.round(Math.sqrt(1 - tilt * tilt) * 127) / 127);
  const expect = [[1, steep, steep], [3, 0, steep], [9, steep, 0], [11, 0, 0]].map(([x, near, wide]) => {
    const slope = distant ? 0.35 * near + 0.65 * wide : near;
    const sunlight = Math.max(0, dot(norm([slope, 1, 0]), aim.toLight));
    const level = 0.5 * (0.1 + 0.8 * sunlight);
    return { ...probe(x * HALF / half, 0), rgb: encodeLinear8([level, level, level]), tol: 5 };
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24, expect,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        cull: 0, properties: { u_antiTile: 0, u_macroVariation: 0, u_farScale: farScale } },
      [mapped]: { ...layer(tile), tint: [0.5, 0.5, 0.5], normal: '/scenes/oracle-terrain-wide-layer-normals.png',
        normalStrength: 1, roughness: 1 },
    },
    about: 'The wider terrain repeat carries its normal detail into the distant layer blend',
  });
}

{
  const id = 'oracle-terrain-projected-normal';
  const material = `${id}.esmaterial`, mapped = `${id}.esterrainlayer`, neutral = `${id}-neutral.esterrainlayer`;
  const normal = `/scenes/${id}-normal.png`;
  // The ramp spans grey values 0 through 224 and rises three units per unit across.
  const terrain = (name, x, slope, layerName) => entity(name, [transform([x, 0, 0]), { type: 'Terrain', data: {
    sizeX: 60, sizeZ: 56, height: slope ? 180 * 255 / 224 : 0, cellSize: 2, detail: 1, collision: false,
    heightmap: `/scenes/${id}-ramp.png`, material: `/scenes/${material}`, layers: [`/scenes/${layerName}`],
  } }]);
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }), ambient(0.1), sun(sunAim(Math.atan(1 / 3) * 180 / Math.PI, 270), 0.8, undefined, { meshShadows: false }),
    terrain('Flat mapped control', -68, false, mapped), terrain('Mapped slope', 0, true, mapped),
    terrain('Neutral slope', 68, true, neutral),
  ]);
  const layerMaterial = { ...layer(4), tint: [0.5, 0.5, 0.5], roughness: 1, normal, normalStrength: 1 };
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
        properties: { u_antiTile: 0, u_macroVariation: 0, u_triplanarFrom: 1 } },
      [mapped]: layerMaterial,
      [neutral]: { ...layerMaterial, normalStrength: 0 },
    },
    // The flat and neutral controls keep their brightness. The mapped ramp
    // gets a tangent slope of (0.804 / 0.595) / sqrt(10) along the uphill axis.
    // Its cosine to the light is 1/sqrt(1+slope²), giving about 0.418 linear radiance.
    expect: [[-68, 64], [0, 173], [68, 180]].map(([x, brightness]) => ({
      ...probe(x, 0), rgb: [brightness, brightness, brightness], tol: 3,
    })),
    about: 'Top-projected normal detail in the uphill direction grows weaker on a steep slope',
  });
}

{
  const id = 'oracle-planet-sloped-face-seam';
  const direction = norm([1, 1, 0.8]);
  const aim = sunAim(Math.asin(direction[1]) * 180 / Math.PI, Math.atan2(direction[0], direction[2]) * 180 / Math.PI);
  const grey = { r: 0.6, g: 0.6, b: 0.6, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 38, farPlane: 1600, clearFlags: 3 });
    view.components[0] = transform(direction.map(v => v * 1000), aim.rotation);
    return [view, sun(sunAim(0, 90), 0.75, undefined, { meshShadows: false }),
      entity('Offset spherical ground', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius: 450, cellSize: 18, detail: 1, provider: 'verify-offset-sphere', collision: false, macroVariation: 0,
        layerColor0: grey, layerColor1: grey, layerColor2: grey, layerColor3: grey,
      } }])];
  });
  // The visible ground is a sphere centred on (0, 0, 292.5). Across the
  // +Y/+X cube edge its true normal's x component rises gently through 0.70.
  const expect = [[0.30, 0.696], [0.425, 0.701], [0.575, 0.707], [0.70, 0.712]].map(([x, normalX]) => ({
    x, y: 0.5, rgb: encodeLinear8([grey.r, grey.g, grey.b].map(c => c * 0.75 * normalX)), tol: 4,
  }));
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 30, expect,
    about: 'The lit normals of continuous sloping planet ground agree on both sides of a cube face edge',
  });
}

{
  const id = 'oracle-planet-cut-render-origin';
  const colour = { r: 0.8, g: 0.8, b: 0.8, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 520, farPlane: 1300 });
    view.components[0].data.position = { x: 950, y: 900, z: 0 };
    return [view, ambient(1), entity('Planet', [transform([1100, 0, 0]), { type: 'Planet', data: {
      radius: 450, cellSize: 32, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
      layerColor0: colour, layerColor1: colour, layerColor2: colour, layerColor3: colour,
    } }])];
  });
  // The cut crosses the 1000-unit origin threshold with the same terrain pages resident.
  const setField = { entity: doc.entities[0].id, component: 'Transform', key: 'position.x', value: 1100, steps: 1 };
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', originStep: 1000, warm: true, steps: 30, setField,
    expect: [0.35, 0.5, 0.65].map(x => ({ x, y: 0.5, rgb: encodeLinear8([0.8, 0.8, 0.8]), tol: 8 })),
    about: 'A resident planet stays in place on the first frame whose camera shifts the render origin',
  });
}

// A Terrain hides a sun lower than the horizon its occlusion and horizon maps hold toward it (eight ways: east, south-east, south in
// the first's green, blue, alpha; south-west, west, north-west, north in the second; north-east what the first's red leaves). Level
// plots under one sun, each with sin 0.5 one way; lit by albedo x N.L above the horizon between the neighbouring bearings.
for (const [name, pitch, yaw] of [['east-low', 17.46, 90], ['east-high', 38.3, 90], ['north-low', 17.46, 180], ['west-low', 17.46, 270],
  ['north-east-low', 17.46, 135], ['overhead', 90, 90], ['east-grazing', 1.6, 90], ['east-north-east', 5, 100]]) {
  const id = `oracle-terrain-horizon-${name}`;
  const soil = '/scenes/terrain-layer-occlusion/open.esterrainlayer';
  // [x, the occlusion map, the horizon map, horizonShadow, the way its horizon stands (0 east, then round by south), or none]
  const plots = [[-85, 'occ-east', 'rest-none', 1, 0], [-51, 'occ-bare', 'rest-west', 1, 4], [-17, 'occ-bare', 'rest-north', 1, 6],
    [17, 'occ-bare', 'rest-none', 1, 7], [51, 'occ-open', 'rest-none', 1, -1], [85, 'occ-east', 'rest-none', 0, -1]];
  // These quaternion components are exact floats, so the light has no horizontal component after rotation.
  const overhead = pitch === 90;
  const aim = overhead ? { rotation: { x: -0.5, y: 0.5, z: 0.5, w: 0.5 }, toLight: [0, 1, 0] } : sunAim(pitch, yaw);
  const doc = scene(id, () => [camera({ clearFlags: 3 }), sun(aim, 1),
    ...plots.map(([x, occlusion, rest, horizonShadow]) => entity(`Horizon ${occlusion} ${rest}${horizonShadow ? '' : ' off'}`, [
      transform([x, 0, 0]), { type: 'Terrain', data: {
        sizeX: 26, sizeZ: 52, height: 0, cellSize: 3, detail: 1, collision: false, heightmap: '/scenes/terrain-paint/height.png', layers: [soil],
        occlusionMap: `/scenes/oracle-terrain-horizon-${occlusion}.png`, occlusionStrength: 1,
        horizonMap: `/scenes/oracle-terrain-horizon-${rest}.png`, horizonShadow,
      } },
    ])),
  ]);
  const ly = aim.toLight[1], bearing = (450 - yaw) % 360 / 45;
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 12,
    // Six layered plots: past the 45 s a scene is given on CI's software WebGL.
    expect: plots.map(([x, , , , way]) => {
      const arc = Math.abs(way - bearing);
      const rise = way < 0 || overhead ? 0 : 0.502 * Math.max(1 - Math.min(arc, 8 - arc), 0);
      const light = way < 0 || overhead ? ly : ly * smoothstep(rise - 0.03, rise + 0.03, ly);
      // At full brightness small surface shading differences span more byte values.
      return { ...probe(x, 0), rgb: encodeLinear8([light, light, light]), tol: overhead ? 8 : 6 };
    }),
    about: 'A terrain hides a sun lower than the horizon its maps hold toward it, of eight ways, and no other' });
}

{
  const id = 'oracle-terrain-horizon-strength';
  const reference = TERRAIN_SCENES.find(o => o.id === 'oracle-terrain-horizon-east-low');
  const doc = structuredClone(reference.doc);
  doc.name = id;
  // Identical east-facing ridges: the sun is below their horizon at every strength.
  const strengths = [1, 0.75, 0.5, 0.25, 0, 1];
  const unshadowed = sunAim(17.46, 90).toLight[1];
  for (const [i, e] of doc.entities.slice(2).entries()) {
    e.name = `Horizon strength ${strengths[i]}`;
    Object.assign(e.components.find(c => c.type === 'Terrain').data, {
      occlusionMap: '/scenes/oracle-terrain-horizon-occ-east.png',
      horizonMap: '/scenes/oracle-terrain-horizon-rest-none.png',
      horizonShadow: strengths[i],
    });
  }
  TERRAIN_SCENES.push({ ...reference, id, doc,
    expect: reference.expect.map((p, i) => {
      const intensity = unshadowed * (1 - strengths[i]);
      return { ...p, rgb: encodeLinear8([intensity, intensity, intensity]) };
    }),
    about: 'Horizon Shadow blends direct visibility without scaling the baked obstruction height' });
}

{
  const id = 'oracle-terrain-horizon-without-ambient-occlusion';
  const reference = TERRAIN_SCENES.find(o => o.id === 'oracle-terrain-horizon-east-low');
  const doc = structuredClone(reference.doc);
  doc.name = id;
  for (const entity of doc.entities) {
    const terrain = entity.components.find(c => c.type === 'Terrain');
    if (terrain) terrain.data.occlusionStrength = 0;
  }
  TERRAIN_SCENES.push({ ...reference, id, doc,
    about: 'A baked directional horizon still shades the terrain when ambient occlusion is disabled' });
}

{
  const id = 'oracle-terrain-horizon-runtime-mip';
  const reference = TERRAIN_SCENES.find(o => o.id === 'oracle-terrain-horizon-east-low');
  const doc = structuredClone(reference.doc);
  doc.name = id;
  // A narrow, odd-sized map puts most of its east-facing obstruction in the final row.
  // Nearest filtering makes the minified plot use a generated level instead of picking level 0 with anisotropy.
  doc.entities = [doc.entities[0], doc.entities[1], doc.entities[2], doc.entities[7]];
  doc.entities[2].components.find(c => c.type === 'Terrain').data.occlusionMap = `/scenes/${id}.png`;
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 12,
    expect: [reference.expect[5]], webgpuExpect: [reference.expect[0]], webglExpect: [reference.expect[0]],
    about: 'Runtime mips retain the last row of an odd-sized terrain obstruction map',
  });
}

{
  const id = 'oracle-terrain-displacement-unpainted';
  const soil = `${id}-soil`, moss = `${id}-moss`, material = `${id}.esmaterial`;
  const binding = (name, slot) => ({ name, slot, blend: 'alpha', info: '', physicalMaterial: '', hardness: 0.5, painted: true });
  const doc = scene(id, () => {
    // A layer lifting the flat ground two units brings it inside the camera's far plane.
    const view = camera({ clearFlags: 3, orthoSize: 28, nearPlane: 1, farPlane: 9 });
    view.components[0].data.position.y = 10;
    return [view, ambient(1), entity('Ground with paint only on its left half', [transform([0, 0, 0]), { type: 'Terrain', data: {
      sizeX: 44, sizeZ: 32, height: 0, cellSize: 1, collision: false,
      heightmap: '/scenes/terrain-paint/height.png', splatmap: '/scenes/terrain-paint/splat.png',
      material: `/scenes/${material}`, layers: [`/scenes/${soil}.esterrainlayer`, `/scenes/${moss}.esterrainlayer`],
      paintLayers: [binding(soil, 2), binding(moss, 0)],
    } }])];
  });
  const high = { ...layer(40), mask: '/scenes/skin-detail.png' };
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24, msaa: 1,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_layerDisplace: 0.1, u_macroVariation: 0, u_antiTile: 0 } },
      [`${soil}.esterrainlayer`]: { ...high, tint: [0.65, 0.2, 0.06] },
      [`${moss}.esterrainlayer`]: { ...high, tint: [0.18, 0.61, 0.17] },
    },
    // The painted half is the control for the equally displaced unpainted half.
    expect: [-16, -8, 8, 16].map(x => ({ x: 0.5 + x / 56, y: 0.5, rgb: x < 0 ? [116, 196, 113] : [202, 122, 74], tol: 6 })),
    about: 'Unpainted terrain uses the same fallback layer for height displacement as for its surface',
  });
}

{
  const id = 'oracle-terrain-alpha-only-blend';
  const soil = `${id}-soil`, moss = `${id}-moss`, material = `${id}.esmaterial`;
  const binding = (name, slot, blend) => ({ name, slot, blend, info: '', physicalMaterial: '', hardness: 0.5, painted: true });
  const doc = scene(id, () => [camera({ clearFlags: 3 }), ambient(1),
    ...[['Opacity-only paint', -38, 'alpha'], ['Weighted base with opacity paint', 38, 'weight']].map(([name, z, blend]) =>
      entity(name, [transform([0, 0, z]), { type: 'Terrain', data: {
        sizeX: 164, sizeZ: 52, height: 0, cellSize: 5, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', splatmap: `/scenes/${id}.png`,
        material: `/scenes/${material}`, layers: [`/scenes/${soil}.esterrainlayer`, `/scenes/${moss}.esterrainlayer`],
        paintLayers: [binding(soil, 0, blend), binding(moss, 1, 'alpha')],
      } }])),
  ]);
  const pairs = [-66, -43, -24, -10, 0, 15, 37, 65].map(x => {
    const top = probe(x, -38), bottom = probe(x, 38);
    return [top.x, top.y, bottom.x, bottom.y];
  });
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 24, msaa: 1,
    twins: { pairs, tol: 5 },
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_sharpness: 1, u_heightBlend: 0, u_blendNoise: 0, u_macroVariation: 0, u_antiTile: 0 } },
      [`${soil}.esterrainlayer`]: { ...layer(40), tint: [0.65, 0.2, 0.06] },
      [`${moss}.esterrainlayer`]: { ...layer(40), tint: [0.18, 0.61, 0.17] },
    },
    expect: [{ ...probe(-66, 38), rgb: [212, 126, 74], tol: 7 }, { ...probe(0, 38), rgb: [173, 172, 99], tol: 7 },
      { ...probe(65, 38), rgb: [120, 205, 117], tol: 7 }],
    about: 'Independent opacity channels fade in over the first terrain layer when there are no weighted channels',
  });
}

for (const rises of [true, false]) {
  const id = `oracle-terrain-displacement-${rises ? 'past-far' : 'past-near'}`;
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => {
    // Ground at y=0 is outside the clip range. A constant layer height shifts it by ±2 into view.
    const view = camera({ clearFlags: 3, orthoSize: 20, nearPlane: rises ? 1 : 11, farPlane: rises ? 9 : 20 });
    view.components[0].data.position.y = 10;
    return [
      view,
      sun(sunAim(90, 0), 1),
      entity('Displaced ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 30, sizeZ: 24, height: 0, cellSize: 1, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
      } }]),
    ];
  });
  TERRAIN_SCENES.push({
    id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 18,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_layerDisplace: 0.1 } },
      [soil]: { ...layer(40), tint: [0.65, 0.2, 0.06],
        mask: rises ? '/scenes/skin-detail.png' : '/scenes/detail-black.png' },
    },
    // Compare the displaced patch's lit colour with a camera whose clip range contains the undisplaced page as well.
    expect: [{ x: 0.5, y: 0.5, rgb: rises ? [215, 141, 102] : [226, 158, 127], tol: 6 },
      { x: 0.05, y: 0.05, rgb: [0, 0, 0], tol: 2 }],
    about: 'Terrain displaced by its material stays visible when its original page bounds are outside the camera clip range',
  });
}

{
  const id = 'oracle-terrain-local-layer-displacement';
  const origin = 2 ** 22, tile = 1.3, half = 1.125;
  const cameraX = origin + 2, cameraZ = -origin + 1.75;
  const regular = [];
  for (let x = 24; x < SIZE - 24; x += 12) {
    const worldX = cameraX + ((x + 0.5) / SIZE * 2 - 1) * half;
    const repeat = worldX / Math.fround(tile);
    const u = repeat - Math.floor(repeat);
    // The clip plane sits above the original ground. Only the raised half of the mask can show through it.
    const rgb = u > 0.62 && u < 0.83 ? [234, 157, 61] : u > 0.12 && u < 0.36 ? [0, 0, 0] : null;
    if (rgb) regular.push({ x: x / (SIZE - 1), y: 0.5, rgb, tol: 6 });
  }
  const random = (x, z) => {
    const hash = (value) => {
      value = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
      value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
      return ((value ^ (value >>> 16)) >>> 8) / 16777216;
    };
    const seed = Math.imul(x, 0x9e3779b9) + Math.imul(z, 0x85ebca6b);
    return [hash(seed), hash(seed + 0x68bc21eb)];
  };
  const hex = [];
  for (let y = 20; y < SIZE - 20; y += 10) {
    for (let x = 20; x < SIZE - 20; x += 10) {
      const u = (cameraX + ((x + 0.5) / SIZE * 2 - 1) * half) / Math.fround(tile);
      const v = (cameraZ + ((y + 0.5) / SIZE * 2 - 1) * half) / Math.fround(tile);
      const skewX = u * 2 * Math.sqrt(3) - v * 2, skewZ = v * 4;
      const c = Math.round(skewX), d = Math.round(skewZ);
      const dx = skewX - c, dz = skewZ - d;
      if (Math.abs(dx) + Math.abs(dz) > 0.2) continue;
      // Very near the hex centre the other weights vanish. Test the interior
      // of the raised or lowered half of the independently rotated repeat.
      const [rx] = random(c, d);
      const angle = rx * 2 * Math.PI;
      const relativeX = (dx + 0.5 * dz) / (2 * Math.sqrt(3));
      const relativeZ = dz / 4;
      const rotated = u + (Math.cos(angle) - 1) * relativeX + Math.sin(angle) * relativeZ + rx;
      const phase = rotated - Math.floor(rotated);
      const rgb = phase > 0.64 && phase < 0.83 ? [234, 157, 61] : phase > 0.14 && phase < 0.33 ? [0, 0, 0] : null;
      if (rgb) hex.push({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 8 });
    }
  }
  for (const endless of [false, true]) for (const randomized of [false, true]) for (const baked of [false, true]) {
    const base = randomized ? `${id}-randomized` : id;
    const name = `${endless ? `${id}-endless${randomized ? '-randomized' : ''}` : base}${baked ? '-baked' : ''}`;
    const material = `${base}.esmaterial`, soil = `${base}.esterrainlayer`;
    const expect = randomized ? hex : regular;
    const doc = scene(name, () => {
      const view = camera({ clearFlags: 3, orthoSize: half, nearPlane: 0.1, farPlane: 3.97 });
      view.components[0].data.position = { x: cameraX, y: 4, z: cameraZ };
      return [view, ambient(1), entity('Striped height and albedo', [transform(endless ? [0, 0, 0] : [origin, 0, -origin]), { type: 'Terrain', data: {
        sizeX: 16, sizeZ: 16, cellSize: 0.0625, height: 0, collision: false, material: `/scenes/${material}`,
        ...(endless ? { extent: 1, drawDistance: 28 } : {}),
        layers: [`/scenes/${soil}`], virtualTexture: baked, virtualTextureFrom: 0,
      } }])];
    });
    TERRAIN_SCENES.push({ id: name, doc, colorSpace: 'linear', originStep: baked ? 7 : 16, runtimeTextures: true,
      warm: true, steps: 72, stepWaitMs: 12, msaa: 1, expect,
      ...(baked ? { countersMin: { 'render.bakes.drawn': 4 } } : {}),
      files: {
        [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0,
          depthTest: true, depthWrite: true, properties: { u_antiTile: randomized ? 0.6 : 0, u_macroVariation: 0, u_layerDisplace: 0.1, u_surfaceSharp: 0 } },
        [soil]: { ...layer(tile), albedo: '/scenes/oracle-planet-perspective-layer-distance.png',
          mask: '/scenes/oracle-terrain-displacement-stripes.png' },
      }, about: randomized
        ? 'Displacement and albedo use the same hex cells and retain sub-texel precision far from the origin'
        : 'Displaced ground reveals the same world-anchored repeats as its colour far from the origin' });
  }
}

{
  const id = 'oracle-terrain-local-layer-blend';
  // A whole number of noise periods for both tile sizes and all three octaves.
  const offset = 4554000, half = 1.125;
  const material = `${id}.esmaterial`, soil = `${id}-soil.esterrainlayer`, moss = `${id}-moss.esterrainlayer`;
  const fract = x => x - Math.floor(x);
  const hash = (x, z) => {
    const a = fract(x * 0.1031), b = fract(z * 0.103);
    const mix = a * (b + 33.33) + b * (a + 33.33);
    return fract((a + b + 2 * mix) * (a + mix));
  };
  // The noise repeats over 10000 cells (layerSurfaceShader GROUND_NOISE_PERIOD).
  const period = 10000, wrap = x => x - Math.floor((x + period / 2) / period) * period;
  const noise = (x, z) => {
    const i = Math.floor(x), j = Math.floor(z);
    const u = smoothstep(0, 1, fract(x)), v = smoothstep(0, 1, fract(z));
    const [i0, i1, j0, j1] = [wrap(i), wrap(i + 1), wrap(j), wrap(j + 1)];
    return (hash(i0, j0) * (1 - u) + hash(i1, j0) * u) * (1 - v)
      + (hash(i0, j1) * (1 - u) + hash(i1, j1) * u) * v;
  };
  // The world's own pattern: the world position over the cell the GPU divides by, tile times span in single precision. Over 4.5
  // million units that cell's rounding moves the pattern by a part of a cell, so the offset is not a whole number of periods.
  const weighted = (x, z, tile, index) => {
    const octave = (span, seed) => {
      const cell = Math.fround(Math.fround(tile) * Math.fround(span));
      return noise(wrap((offset + x) / cell) + seed, wrap((z - offset) / cell) + seed);
    };
    const wander = octave(2.3, index * 11 + 3) * 0.5 + octave(0.45, index * 7 + 17) * 0.3 + octave(0.11, index * 5 + 29) * 0.2;
    return (0.35 + 1.3 * wander) ** 5;
  };
  const expect = [];
  for (const y of [36, 80, 128, 176, 218]) for (const x of [36, 80, 128, 176, 218]) {
    const worldX = 2 + ((x + 0.5) / SIZE * 2 - 1) * half;
    const worldZ = 2 + ((y + 0.5) / SIZE * 2 - 1) * half;
    const a = weighted(worldX, worldZ, 1, 0), b = weighted(worldX, worldZ, 2, 1);
    // Account for the ground's ambient specular term in the diffuse reference.
    const rgb = encodeLinear8([a / (a + b), b / (a + b), 0].map(c => c * 0.99 + 0.008));
    expect.push({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 9 });
  }
  for (const baked of [false, true]) {
    const name = baked ? `${id}-baked` : id;
    const doc = scene(name, () => {
      const view = camera({ clearFlags: 3, orthoSize: half, nearPlane: 0.1, farPlane: 10 });
      view.components[0].data.position = { x: offset + 2, y: 4, z: -offset + 2 };
      // The two terrain frames start on opposite sides of a periodic origin,
      // but should give the same noise at the camera's world position.
      const shift = baked ? -0.5 : 0.5;
      return [view, ambient(1), entity('Two equally painted layers', [transform([offset + shift, 0, -offset - shift]), { type: 'Terrain', data: {
        sizeX: 16, sizeZ: 16, cellSize: 0.0625, height: 0, collision: false,
        splatmap: '/scenes/oracle-terrain-sharp-paint-blend.png', material: `/scenes/${material}`,
        layers: [`/scenes/${soil}`, `/scenes/${moss}`], virtualTexture: baked, virtualTextureFrom: 0,
      } }])];
    });
    TERRAIN_SCENES.push({ id: name, doc, colorSpace: 'linear', originStep: baked ? 7 : 16, runtimeTextures: true,
      warm: true, steps: 72, stepWaitMs: 12, msaa: 1, expect,
      ...(baked ? { countersMin: { 'render.bakes.drawn': 4 } } : {}),
      files: {
        [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0,
          depthTest: true, depthWrite: true, properties: { u_sharpness: 5, u_blendNoise: 1, u_heightBlend: 0,
            u_antiTile: 0, u_macroVariation: 0, u_surfaceSharp: 0 } },
        [soil]: { ...layer(1), tint: [1, 0, 0] }, [moss]: { ...layer(2), tint: [0, 1, 0] },
      }, about: 'The blend between two painted layers retains the shape of all three noise octaves far from the origin' });
  }
}

{
  const id = 'oracle-terrain-local-strata-warp';
  // The displacement along X and Z covers whole periods at the authored scales.
  // Shader rounding moves the fine band slightly, so probe inside its colour.
  const offset = 4650000;
  const rock = `${id}.esterrainlayer`;
  // Band interiors from the same slope at its unshifted position, where both
  // octaves are resolved. The warp must carry the bands to the same positions.
  const expect = [
    [28, 29, [245, 179, 64]], [79, 29, [53, 124, 188]], [135, 29, [245, 179, 64]], [228, 29, [53, 124, 188]],
    [28, 73, [49, 123, 188]], [51, 73, [241, 177, 74]], [139, 73, [49, 123, 188]],
    [51, 130, [245, 179, 65]], [79, 130, [245, 179, 65]], [139, 130, [245, 179, 65]], [171, 130, [51, 123, 188]],
    [28, 177, [52, 123, 188]], [79, 177, [245, 179, 64]], [207, 177, [52, 123, 188]],
    [51, 223, [245, 179, 65]], [139, 223, [50, 123, 188]], [168, 223, [245, 179, 65]], [207, 223, [50, 123, 188]],
  ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 9 }));
  for (const [suffix, baked, edited] of [['', false, false], ['-baked', true, false], ['-edited', true, true]]) {
    const name = id + suffix;
    const material = `${edited ? name : id}.esmaterial`;
    const doc = scene(name, () => {
      const view = camera({ clearFlags: 3, orthoSize: 1.5, nearPlane: 0.1, farPlane: 120 });
      view.components[0].data.position = { x: offset + 2.5, y: 96, z: -offset + 3.5 };
      return [view, ambient(1), entity('Banded slope', [transform([offset + 0.5, 0, -offset + 1.5]), { type: 'Terrain', data: {
        sizeX: 16, sizeZ: 16, height: 64 * 255 / 224, cellSize: 0.0625, collision: false,
        heightmap: '/scenes/oracle-terrain-projected-normal-ramp.png', material: `/scenes/${material}`,
        layers: [`/scenes/${rock}`], virtualTexture: baked, virtualTextureFrom: 0,
      } }])];
    });
    TERRAIN_SCENES.push({ id: name, doc, colorSpace: 'linear', originStep: baked ? 7 : 16, runtimeTextures: true,
      warm: true, steps: 72, stepWaitMs: 12, msaa: 1, expect,
      ...(baked ? { countersMin: { 'render.bakes.drawn': 4 } } : {}),
      ...(edited ? { materialWrites: [
        { entity: doc.entities[2].id, component: 'Terrain', field: 'material', name: 'u_strataSpan', value: 1 },
      ] } : {}),
      files: {
        [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0,
          depthTest: true, depthWrite: true, properties: { u_strataSpan: edited ? 2.25 : 1, u_strataWarp: 1.25, u_triplanarFrom: 0,
            u_wallBreak: 0, u_macroVariation: 0, u_antiTile: 0, u_surfaceUp: 0, u_surfaceSharp: 0 } },
        [rock]: { ...layer(4), albedo: '/scenes/oracle-terrain-displaced-strata.png' },
      }, about: edited ? 'Editing the scale of the warped strata updates the world phase and the baked surface'
        : 'Side-projected strata keep the same continuous warp after moving the slope by whole noise periods' });
  }
}

for (const baked of [false, true]) {
  const id = `oracle-terrain-displacement-light-${baked ? 'baked' : 'live'}`;
  const material = 'oracle-terrain-displacement-light.esmaterial';
  const soil = 'oracle-terrain-displacement-light.esterrainlayer';
  const width = 640, height = 360;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 48, nearPlane: 0.1, farPlane: 350, clearFlags: 3 });
    view.components[0] = transform([43, 28, 43], mulQ(axisAngle([0, 1, 0], 30), axisAngle([1, 0, 0], -36)));
    return [view, ambient(0.3), sun(sunAim(48, 108), 1),
      entity('Striped ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 256, sizeZ: 256, height: 0, cellSize: 1, detail: 0.5, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
        virtualTexture: baked, virtualTextureFrom: 0,
      } }])];
  });
  // Only the blue channel of the mask varies. The dark and bright samples are
  // opposite faces of the displacement, and the middle sample sits on level ground.
  const expect = [[302, 338, [104, 124, 79]], [45, 202, [199, 237, 153]], [205, 330, [183, 218, 141]]]
    .map(([x, y, rgb]) => ({ x: x / (width - 1), y: y / (height - 1), rgb, tol: 8 }));
  TERRAIN_SCENES.push({ id, doc, width, height, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 80, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, expect,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true,
        depthWrite: true, properties: { u_layerDisplace: 0.1, u_antiTile: 0, u_macroVariation: 0, u_surfaceUp: 0, u_surfaceSharp: 0 } },
      [soil]: { ...layer(22), tint: [0.45, 0.67, 0.25], mask: '/scenes/oracle-terrain-displacement-stripes.png' },
    },
    about: `Material displacement tilts the lighting normal on ${baked ? 'baked pages' : 'live terrain layers'}` });
}

for (const baked of [false, true]) {
  const mode = baked ? 'baked' : 'live';
  const source = TERRAIN_SCENES.find(o => o.id === `oracle-terrain-displacement-light-${mode}`);
  const id = `oracle-terrain-displacement-corner-${mode}`;
  const doc = structuredClone(source.doc);
  doc.name = id;
  // Move the shared corner off the periodic mask's repeat seam, where the
  // different mip levels would otherwise happen to return the same height.
  const offset = baked ? 1.25 : 0.85;
  doc.entities.at(-1).components[0].data.position.x = offset;
  const [x, y, z, yaw, pitch] = baked ? [59, 24, 53, 35, -35] : [43, 28, 43, 30, -36];
  doc.entities[0].components[0] = transform([x + offset, y, z], mulQ(axisAngle([0, 1, 0], yaw), axisAngle([1, 0, 0], pitch)));
  const pixels = baked ? [[217, 47], [222, 51], [225, 54]] : [[211, 100], [213, 102], [221, 109]];
  const rgb = baked ? [195, 232, 150] : [199, 237, 153];
  const { width, height } = source;
  TERRAIN_SCENES.push({ ...source, id, doc,
    expect: pixels.map(([px, py]) => ({ x: px / (width - 1), y: py / (height - 1), rgb, tol: 10 })),
    count: [{ rgb: [0, 0, 0], tol: 0, atMost: 0 }],
    about: `The ${mode} terrain covers the corners and collapsed edge vertices shared by different detail levels` });
}

{
  const id = 'oracle-terrain-displacement-anti-tile';
  const material = `${id}.esmaterial`, soil = `${id}.esterrainlayer`;
  const doc = scene(id, () => {
    // The far plane rejects the low half of each height repeat, so a displacement mismatch is visible in the silhouette.
    const view = camera({ clearFlags: 3, orthoSize: 20, nearPlane: 1, farPlane: 9.5 });
    view.components[0].data.position.y = 10;
    return [
      view, sun(sunAim(90, 0), 1),
      entity('Striped ground', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 30, sizeZ: 24, height: 0, cellSize: 1, collision: false,
        heightmap: '/scenes/terrain-paint/height.png', material: `/scenes/${material}`, layers: [`/scenes/${soil}`],
      } }]),
    ];
  });
  // The material's tint in the reference render with anti-tiling disabled.
  const expect = [-8, 0, 8].flatMap(z => [
    { x: 0.25, y: 0.5 + z / 40, rgb: [206, 122, 70], tol: 6 },
    { x: 0.75, y: 0.5 + z / 40, rgb: [0, 0, 0], tol: 3 },
  ]);
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, steps: 18, expect,
    files: {
      [material]: { version: '1.0', type: 'material', shader: 'builtin:terrain-layers', blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_layerDisplace: 0.1, u_antiTile: 0.005 } },
      [soil]: { ...layer(32), tint: [0.65, 0.2, 0.06], mask: '/scenes/oracle-terrain-displacement-stripes.png' },
    },
    about: 'Terrain height samples the plain tile while anti-tiling strength is below the visible blend threshold' });
}

{
  const id = 'oracle-planet-quantized-height-bounds';
  const colour = { r: 0.8, g: 0.08, b: 0.03, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 64, nearPlane: 1, farPlane: 130 });
    view.components[0].data.position.y = 350;
    return [
      view, ambient(1),
      entity('Quantized planet shell', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius: 200, cellSize: 16, detail: 0.25, provider: 'verify-quantized-planet-bounds', collision: false, macroVariation: 0,
        layerColor0: colour, layerColor1: colour, layerColor2: colour, layerColor3: colour,
      } }]),
    ];
  });
  // The raw radius is 216 and the decoded radius is about 230.52. The camera's far plane cuts at y=220.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 20,
    expect: [
      ...[0.25, 0.5, 0.75].map(x => ({ x, y: 0.5, rgb: [231, 84, 55], tol: 6 })),
      { x: 0.03, y: 0.03, rgb: [0, 0, 0], tol: 2 },
    ],
    about: 'The planet bounds include the shell that the GPU actually decodes from a wide height range' });
}

{
  const id = 'oracle-terrain-quantized-height-bounds';
  const colour = { r: 0.8, g: 0.08, b: 0.03, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 20, nearPlane: 1, farPlane: 40 });
    view.components[0].data.position.y = 60;
    return [
      view, ambient(1),
      entity('Quantized terrain page', [transform([0, 0, 0]), { type: 'Terrain', data: {
        sizeX: 30, sizeZ: 24, cellSize: 1, collision: false, provider: 'verify-quantized-terrain-bounds',
        layerColor0: colour, layerColor1: colour, layerColor2: colour, layerColor3: colour,
      } }]),
    ];
  });
  // Raw heights are 16, decoded heights are about 30.52, and the far plane cuts at y=20.
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 18,
    expect: [{ x: 0.5, y: 0.5, rgb: [223, 81, 53], tol: 6 },
      { x: 0.03, y: 0.03, rgb: [0, 0, 0], tol: 2 }],
    about: 'A flat terrain page stays visible when its decoded heights are on the visible side of the far plane' });
}

{
  const id = 'oracle-planet-closest-edge-detail';
  const point = (u, v, r) => norm([1, Math.tan(v * Math.PI / 4), -Math.tan(u * Math.PI / 4)]).map(axis => axis * r);
  const eye = point(1.7, 0.72, 5100), target = point(0.984375, 0.3125, 4000);
  const towardEye = norm(eye.map((value, i) => value - target[i]));
  const pitch = Math.asin(towardEye[1]) * 180 / Math.PI, yaw = Math.atan2(towardEye[0], towardEye[2]) * 180 / Math.PI;
  const red = { r: 0.8, g: 0.04, b: 0.03, a: 1 }, green = { r: 0.05, g: 0.42, b: 0.13, a: 1 };
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 2, clearFlags: 3, nearPlane: 1, farPlane: 8000 });
    view.components[0] = transform(eye, sunAim(pitch, yaw).rotation);
    return [view, ambient(1), entity('Paint on the planet face edge', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius: 4000, cellSize: 100, detail: 0.36, provider: 'verify-planet-edge-detail', collision: false, macroVariation: 0,
      layerColor0: red, layerColor1: green, layerColor2: green, layerColor3: green,
    } }])];
  });
  TERRAIN_SCENES.push({ id, doc, colorSpace: 'linear', warm: true, steps: 24,
    expect: [
      { x: 0.5, y: 0.5, rgb: [228, 82, 70], tol: 6 },
      { x: 0.85, y: 0.5, rgb: [78, 176, 110], tol: 6 },
      // These pixels used to show the clear colour through the cube-face seam.
      { x: 168 / 255, y: 9 / 255, rgb: [78, 176, 109], tol: 6 },
      { x: 151 / 255, y: 96 / 255, rgb: [78, 176, 109], tol: 6 },
    ],
    about: 'A patch on the neighbouring face keeps the fine paint sample when its closest point is within detail range' });
}
