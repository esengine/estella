// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  water.mjs — what the water module does to the picture, through the module itself: a WaterBody and a WaterZone in the scene, the
 *        camera put under the water by them, the underwater look worked out from the water material and the body as a game's would be.
 *
 * The post-process oracle (post.mjs) authors the underwater effect's numbers itself, so it never sees what the water module hands it; a
 * stock water material handed it a density a hundred times too thick and nothing failed. These scenes take the module's numbers.
 *
 * Nothing lights the patches (unlit, no sun, no ambient), so what is left is Beer-Lambert transmission along the view ray through water:
 * colour * exp(-absorption * density * length), per channel. The camera is a perspective one 400 units up looking straight down,
 * near plane 1 (an orthographic one draws what is behind it, the water's surface above it); the ocean stands at 450.
 */
import { scene, camera, mesh, entity, transform, volume, ambient, probeFrom, sun, SIZE } from './scene.mjs';
import { axisAngle, dot, encodeLinear8, highlightCompression, mulQ, norm, pbrNeutral, srgbDecode, sunAim } from './formulas.mjs';

/** The Water shader's own default density per world unit (sdk/src/water/waterShader.ts WATER_DENSITY): 0.6 a metre at 100 units a metre. */
const WATER_DENSITY = 0.006;
const ABSORPTION = [0.45, 0.09, 0.05];
const SLOTS = [[-75, -50], [-25, -50], [25, -50], [75, -50], [-75, 50], [-25, 50], [25, 50], [75, 50]];
const TOPS = [5, 45, 85, 125, 165, 205, 245, 285];
const COLOURS = [0.9, 0.7, 0.5, 0.35, 0.25, 0.6, 0.8, 1].map((v) => [v, v * 0.95, v * 0.9]);
const LEVEL = 450;
// The nearest patch is 75 units off-axis with 115 units of depth.
const FOV = 75;

/** The length of water from the submerged eye to the patch's top. */
function rayLength([x, z], top) {
  return Math.hypot(x, 400 - top, z);
}

function underwaterScene(id, body, density, about, nearPlane = 1) {
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV, nearPlane }),
    ...COLOURS.map((c, i) => mesh(`Patch${i}`, 'cube', [SLOTS[i][0], TOPS[i] / 2, SLOTS[i][1]], [0.4, TOPS[i] / 100, 0.4], c, { lit: false })),
    entity('Zone', [transform([0, 0, 0]), { type: 'WaterZone', data: { sizeX: 4000, sizeZ: 4000, resolution: 64, surf: 0, ripples: 0, farDistance: false } }]),
    entity('Sea', [transform([0, LEVEL, 0]), { type: 'WaterBody', data: { form: 0, waveHeight: 0, shoreWidth: 0, ...body } }]),
  ]);
  const expect = COLOURS.map((c, i) => {
    const p = probeFrom(...SLOTS[i], 400 - TOPS[i], FOV);
    if (p.x === 0 || p.x === 1 || p.y === 0 || p.y === 1) {
      throw new Error(`${id}: Patch${i} must be sampled inside the frame to measure its ray length`);
    }
    // Light travels from the surface down to the patch (Bed Shade), then along the view ray to the camera.
    const len = LEVEL - TOPS[i] + rayLength(SLOTS[i], TOPS[i]);
    return { x: p.x, y: p.y, rgb: encodeLinear8(c.map((v, k) => v * Math.exp(-ABSORPTION[k] * density * len))), tol: 4 };
  });
  return { id, doc, colorSpace: 'linear', warm: true, expect, about };
}

function scaledLakeDilation() {
  const id = 'oracle-water-scaled-lake-dilation';
  const colour = [0.8, 0.8, 0.8], bottom = 80, density = 0.004;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 45, nearPlane: 1, clearFlags: 3 }),
    mesh('Bottom plate', 'cube', [0, bottom - 1, 0], [0.4, 0.02, 0.4], colour, { lit: false }),
    entity('Zone', [transform([0, 0, 0]), {
      type: 'WaterZone', data: { sizeX: 320, sizeZ: 320, resolution: 128, surf: 0, ripples: 0, farDistance: false },
    }]),
    entity('Scaled pool', [transform([52, LEVEL, 0], null, [0.5, 0.5, 0.5]), {
      type: 'WaterBody', data: {
        form: 1, sizeX: 160, sizeZ: 240, shapeDilation: 40, waveHeight: 0, shoreWidth: 0,
        underwaterLook: 1, underwaterDensity: 0.4, underwaterAbsorption: { r: 0.45, g: 0.09, b: 0.05, a: 1 },
      },
    }]),
  ]);
  // The scaled lake begins at x = 12. Its world dilation of 20 includes the camera at x = 0.
  // Applying those 20 units before scaling would move the edge only to x = 2, leaving the camera dry.
  // Down from the surface to the plate (Bed Shade), then up to the camera.
  const rgb = encodeLinear8(colour.map((v, i) => v * Math.exp(-ABSORPTION[i] * density * (LEVEL - bottom + 400 - bottom))));
  return { id, doc, colorSpace: 'linear', warm: true, expect: [{ x: 0.5, y: 0.5, rgb, tol: 4 }],
    about: 'A scaled lake applies its shoreline dilation in world units to the underwater camera' };
}

function underwaterRebasedLake() {
  const id = 'oracle-underwater-rebased-lake';
  const colour = [0.82, 0.64, 0.42], density = 0.02, level = 82;
  const rocks = [
    { x: -2.75, z: 2, top: 18, color: [0.24, 0.34, 0.42] },
    { x: 3.25, z: -2, top: 10, color: [0.34, 0.22, 0.09] },
  ];
  const doc = scene(id, () => {
    const anchor = entity('World anchor', [transform([100000000, 0, 0])]);
    const view = camera({ projectionType: 0, fov: 10, nearPlane: 0.25, clearFlags: 3 });
    const lookDown = view.components[0].data.rotation;
    view.components[0] = transform([1.5, 80, 0], lookDown);
    const bottom = mesh('Lake bed', 'cube', [1.5, -1, 0], [0.2, 0.02, 0.2], colour, { lit: false });
    const zone = entity('Zone', [transform([1.5, 0, 0]), {
      type: 'WaterZone', data: { sizeX: 16, sizeZ: 16, resolution: 64, surf: 0, ripples: 0, farDistance: false },
    }]);
    const lake = entity('Narrow flooded shaft', [transform([1.5, level, 0]), {
      type: 'WaterBody', data: { form: 1, sizeX: 2, sizeZ: 12, affectsTerrain: false,
        waveHeight: 0, shoreWidth: 0, underwaterLook: 1, underwaterDensity: density * 100,
        underwaterAbsorption: { r: 0.45, g: 0.09, b: 0.05, a: 1 }, underwaterCaustics: 0 },
    }]);
    const depths = rocks.map(({ x, z, top, color }) => mesh('Submerged rock', 'cube', [x + 1.5, top / 2, z],
      [0.026, top / 100, 0.026], color, { lit: false }));
    const children = [view, bottom, zone, lake, ...depths];
    anchor.children = children.map(child => child.id);
    for (const child of children) child.parent = anchor.id;
    return [view, anchor, bottom, zone, lake, ...depths];
  });
  const expect = [{ x: 0, z: 0, top: 0, color: colour }, ...rocks].map(({ x, z, top, color }) => {
    const depth = 80 - top;
    const { x: u, y: v } = probeFrom(x, z, depth, 10);
    // Light travels from the surface to the bed, then along the view ray to the camera.
    const length = level - top + Math.hypot(x, z, depth);
    return { x: u, y: v, rgb: encodeLinear8(color.map((c, i) => c * Math.exp(-ABSORPTION[i] * density * length))), tol: 5 };
  });
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 24, stepWaitMs: 20,
    expect,
    about: 'A camera inside a narrow parented lake receives the underwater look after rebasing' };
}

function underwaterProceduralCaustics() {
  const id = 'oracle-underwater-distant-procedural-caustics';
  const material = id + '.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 5, nearPlane: 0.1, farPlane: 60, clearFlags: 3 });
    view.components[0].data.position = { x: 100000128, y: 2, z: 0 };
    const anchor = entity('World anchor', [transform([100000128, 0, 0])]);
    const bed = mesh('Lake bed', 'cube', [0, -0.25, 0], [0.14, 0.005, 0.14], [0.28, 0.34, 0.4], { lit: false });
    const zone = entity('Zone', [transform([0, 0, 0]), { type: 'WaterZone', data: {
      sizeX: 16, sizeZ: 16, resolution: 64, surf: 0, ripples: 0, farDistance: false, material: '/scenes/' + material,
    } }]);
    const lake = entity('Lake', [transform([0, 3.25, 0]), { type: 'WaterBody', data: {
      form: 1, sizeX: 14, sizeZ: 14, waveHeight: 0, shoreWidth: 0, affectsTerrain: false,
    } }]);
    for (const child of [bed, zone, lake]) child.parent = anchor.id;
    anchor.children = [bed.id, zone.id, lake.id];
    return [view, anchor, bed, zone, lake, sun(sunAim(75, 270), 2),
      volume([{ type: 'underwater', enabled: true, uniforms: { u_shaftStrength: 0, u_causticStrength: 4 } }])];
  });
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: { u_density: 0, u_causticScale: 5, u_causticSpeed: 0, u_causticStrength: 2, u_rippleStrength: 0 },
  } };
  return { id, doc, files, colorSpace: 'linear', originStep: 128, warm: true, steps: 36, stepWaitMs: 20, msaa: 1,
    // The bed fills the image and its light pattern spans only a few 8-bit levels, fewer than the packed scene colour of Low tells apart.
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { waterCaustics: true, waterCausticFieldSize: 0, packedSceneColor: false } } },
    uniform: true, count: [{ rgb: [146, 160, 172], tol: 3, atLeast: SIZE * SIZE }],
    expect: [
      { x: 132 / 255, y: 61 / 255, rgb: [148, 162, 174], tol: 2 },
      { x: 40 / 255, y: 75 / 255, rgb: [148, 162, 174], tol: 2 },
      { x: 40 / 255, y: 106 / 255, rgb: [144, 158, 170], tol: 2 },
      { x: 208 / 255, y: 200 / 255, rgb: [148, 162, 174], tol: 2 },
    ],
    about: 'Procedural underwater caustics keep fine detail on the bed far from the world origin' };
}

function underwaterTargetedExclusion(inRoom) {
  const id = inRoom ? 'oracle-water-underwater-targeted-exclusion' : 'oracle-water-underwater-targeted-exclusion-control';
  const colour = [0.8, 0.8, 0.8], bottom = 100, density = 0.004;
  const lowerAbsorption = [0.125, 0.25, 0.75], upperAbsorption = [0.75, 0.25, 0.125];
  const lake = (name, size, priority, [r, g, b]) => entity(name, [transform([0, LEVEL, 0]), {
    type: 'WaterBody', data: { form: 1, sizeX: size, sizeZ: size, waveHeight: 0, underwaterLook: 1,
      underwaterDensity: density * 100, underwaterAbsorption: { r, g, b, a: 1 }, underwaterPriority: priority, underwaterCaustics: 0 },
  }]);
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 45 });
    const floor = mesh('Bottom', 'cube', [0, bottom - 1, 0], [4, 0.02, 4], colour, { lit: false });
    const zone = entity('Zone', [transform([0, 0, 0]), {
      type: 'WaterZone', data: { sizeX: 1200, sizeZ: 1200, resolution: 64, surf: 0, ripples: 0, farDistance: false },
    }]);
    const primary = lake('Main lake', 1000, 0, lowerAbsorption);
    const overlay = lake('Overlapping lake', 800, 10, upperAbsorption);
    const room = entity('Exclusion room', [transform([inRoom ? 0 : 160, 400, 0]), {
      type: 'WaterBody', data: { form: 4, sizeX: 120, sizeY: 80, sizeZ: 120, excludeAllOverlapping: false, excludeBodies: [overlay.id] },
    }]);
    return [view, floor, zone, primary, overlay, room];
  });
  const absorption = inRoom ? lowerAbsorption : upperAbsorption;
  // Down from the surface to the bottom (Bed Shade), then up to the camera.
  const rgb = encodeLinear8(colour.map((v, i) => v * Math.exp(-absorption[i] * density * (LEVEL - bottom + 400 - bottom))));
  // The bottom fills the view, so one colour is the answer, within what the longer slant paths at its edges absorb.
  return { id, doc, colorSpace: 'linear', warm: true, expect: [{ x: 0.5, y: 0.5, rgb, tol: 5 }], uniform: true, count: [{ rgb, tol: 10, atLeast: SIZE * SIZE }],
    about: inRoom ? 'A targeted exclusion removes only the excluded body’s underwater look inside the room'
      : 'The higher priority underwater look still applies outside its exclusion room' };
}

function underwaterLensEntry() {
  const id = 'oracle-underwater-lens-entry';
  const surface = 350, density = 0.004, colour = [0.8, 0.8, 0.8];
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV, nearPlane: 200 }),
    mesh('Bottom', 'cube', [0, -1, 0], [6, 0.02, 6], colour, { lit: false }),
    volume([{ type: 'underwater', enabled: true, uniforms: { u_planeD: surface, u_density: density } }]),
  ]);
  // The eye is 50 units above the water and the near clip is 150 units below it.
  // Only the 350 units from the surface to the bottom absorb the middle ray, and the light that reached the bottom crossed as much.
  const rgb = encodeLinear8(colour.map((v, i) => v * Math.exp(-ABSORPTION[i] * density * 2 * surface)));
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 3 }],
    about: 'A submerged near plane preserves the underwater path and excludes the air between camera and surface' };
}

function underwaterLensExit(nearPlane = 1, managed = false) {
  const id = managed ? 'oracle-water-body-exit-before-near-plane'
    : nearPlane > 1 ? 'oracle-underwater-exit-before-near-plane' : 'oracle-underwater-lens-exit';
  const height = 1250, depth = 10, wallDistance = 80, density = 0.06;
  const colour = [0.8, 0.8, 0.8];
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 90, nearPlane });
    view.components[0] = transform([0, height, 0]);
    return [view, mesh('Wall through the waterline', 'cube', [0, height, -wallDistance - 1], [3, 3, 0.02], colour, { lit: false }),
      ...(managed ? [
        entity('Zone', [transform([0, height + depth, 0]), {
          type: 'WaterZone', data: { sizeX: 800, sizeZ: 800, resolution: 64, surf: 0, ripples: 0, farDistance: false },
        }]),
        entity('Flat water', [transform([0, height + depth, 0]), {
          type: 'WaterBody', data: { form: 0, waveHeight: 0, shoreWidth: 0 },
        }]),
      ] : []),
      volume([{ type: 'underwater', enabled: true, uniforms: { u_planeD: height + depth, u_density: density } }])];
  });
  const expect = [48, 80, 128, 192].map(y => {
    const x = 128;
    const slopeX = (x + 0.5) * 2 / SIZE - 1, slopeY = 1 - (y + 0.5) * 2 / SIZE;
    const exit = slopeY > 0 ? depth / slopeY : Infinity;
    const submerged = Math.min(exit, wallDistance) * Math.hypot(slopeX, slopeY, 1);
    // The wall under the waterline was lit through the water over it.
    const receiverDepth = Math.max(depth - slopeY * wallDistance, 0);
    return { x: x / (SIZE - 1), y: y / (SIZE - 1),
      rgb: encodeLinear8(colour.map((v, i) => v * Math.exp(-ABSORPTION[i] * density * (submerged + receiverDepth)))), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', originStep: 1000, expect,
    ...(managed ? { steps: 12, stepWaitMs: 20, watchdogMs: 120_000, quality: { mode: 'low', asyncShaderCompile: false } } : {}),
    about: nearPlane > 1 ? 'A rising ray absorbs through water even when it exits before the near plane'
      : 'A rising ray absorbs through the submerged part of its path to a wall above the waterline' };
}

function perspectiveWaterlineSamples(rows, normal, aboveSurface, band, wallDistance, density, colour) {
  const x = SIZE / 2;
  return rows.map(y => {
    const slopeX = (x + 0.5) * 2 / SIZE - 1, slopeY = (y + 0.5) * 2 / SIZE - 1;
    const drop = normal[1] * slopeY - normal[0] * slopeX;
    const t = Math.max(0, Math.min(1, (drop - aboveSurface + band) / (2 * band)));
    const wet = t * t * (3 - 2 * t);
    const submerged = (wallDistance - aboveSurface / drop) * Math.hypot(slopeX, slopeY, 1);
    // The receiver also loses light on the way down from the surface.
    const receiverDepth = Math.max(wallDistance * drop - aboveSurface, 0);
    const rgb = encodeLinear8(colour.map((value, i) =>
      value * (1 - wet + wet * Math.exp(-ABSORPTION[i] * density * (submerged + receiverDepth)))));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  });
}

function underwaterRebasedWaterline() {
  const id = 'oracle-underwater-rebased-waterline';
  const height = 983040, aboveSurface = 0.125, band = 0.025, wallDistance = 80, density = 0.04;
  const colour = [0.8, 0.8, 0.8];
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 90, nearPlane: 1, clearFlags: 3 });
    view.components[0] = transform([0, height, 0]);
    return [
      view, mesh('Wall', 'cube', [0, height, -wallDistance - 1], [3, 3, 0.02], colour, { lit: false }),
      volume([{ type: 'underwater', enabled: true, uniforms: { u_planeD: height - aboveSurface, u_band: band, u_density: density } }]),
    ];
  });
  const expect = perspectiveWaterlineSamples([136, 141, 144, 147, 153, 192], [0, 1, 0], aboveSurface, band, wallDistance, density, colour);
  return { id, doc, colorSpace: 'linear', originStep: 512, expect,
    about: 'A thin waterline keeps its blend and absorption when the lens is far above the world origin' };
}

function underwaterRebasedTiltedWaterline() {
  const id = 'oracle-underwater-rebased-tilted-waterline';
  const height = 100_000_000, xOrigin = height;
  const normal = [0.6, 0.8, 0];
  const surface = dot(normal, [xOrigin, height, 0]);
  const aboveSurface = 0.125, band = 0.025, wallDistance = 80, density = 0.04;
  const colour = [0.8, 0.8, 0.8];
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 90, nearPlane: 1, clearFlags: 3 });
    view.components[0] = transform([xOrigin, height, 0]);
    const anchor = entity('World anchor', [transform([xOrigin, height, 0])]);
    const wall = mesh('Wall', 'cube', [0, 0, -wallDistance - 1], [3, 3, 0.02], colour, { lit: false });
    wall.parent = anchor.id;
    anchor.children = [wall.id];
    return [view, anchor, wall, volume([{ type: 'underwater', enabled: true, uniforms: {
      u_planeNx: normal[0], u_planeNy: normal[1], u_planeNz: normal[2],
      u_planeD: surface - aboveSurface, u_band: band, u_density: density,
    } }])];
  });
  const expect = perspectiveWaterlineSamples([139, 144, 148, 152, 161, 192], normal, aboveSurface, band, wallDistance, density, colour);
  return { id, doc, colorSpace: 'linear', originStep: 128, expect,
    about: 'A tilted underwater plane keeps a thin blend at a large world origin' };
}

function underwaterOrthographicWaterline({ rebased = false, managed = false, raised = false } = {}) {
  const id = `oracle-underwater-orthographic-waterline${raised ? '-raised-body' : managed ? '-water-body' : rebased ? '-rebased' : ''}`;
  const height = raised ? 100_000_000 : rebased ? 983040 : 0;
  const half = raised ? 6 : 100, atEye = raised ? 3.75 : 5, distance = raised ? 12 : 160;
  const density = raised ? 0.22 : 0.025, falloff = raised ? 0.04 : 0.01;
  const colour = [0.56, 0.55, 0.45], scatter = [0.35, 0.75, 1];
  const doc = scene(id, () => {
    const foreground = [
      camera({ orthoSize: half }),
      mesh('Ahead of the camera plane', 'cube', [-half / 2, height, -distance - 1], [half / 100, half / 50, 0.02], colour, { lit: false }),
      mesh('Behind the camera plane', 'cube', [half / 2, height, distance + 1], [half / 100, half / 50, 0.02], colour, { lit: false }),
      ambient(1),
    ];
    const waterEntities = managed ? [
      entity('Zone', [transform([0, height, 0]), {
        type: 'WaterZone', data: { sizeX: 800, sizeZ: 800, resolution: 64, surf: 0, ripples: 0, farDistance: false },
      }]),
      entity('Flat water', [transform([0, raised ? atEye : height + atEye, 0]), {
        type: 'WaterBody', data: { form: 0, waveHeight: 0, shoreWidth: 0 },
      }]),
    ] : [];
    if (raised) {
      const [zone, water] = waterEntities;
      water.parent = zone.id;
      zone.children = [water.id];
    }
    return [
      ...foreground, ...waterEntities,
      volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: height + atEye, u_cameraDepth: atEye, u_density: density, u_lightFalloff: falloff,
        u_causticStrength: 0, u_shaftStrength: 0,
      }, colors: { u_scatterColor: { r: scatter[0], g: scatter[1], b: scatter[2], a: 1 } } }]),
    ];
  });
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: height, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const expect = [44, 124, 153, 189, 227].flatMap(row => {
    const depth = atEye - half * (1 - 2 * (row + 0.5) / SIZE);
    const water = depth <= 0 ? colour : colour.map((value, i) => {
      const sigma = ABSORPTION[i] * density;
      const transmission = Math.exp(-sigma * distance);
      const lightAtDepth = Math.exp(-(sigma / 0.8 + falloff) * depth);
      return value * Math.exp(-sigma * depth) * transmission + srgbDecode(scatter[i]) * lightAtDepth * (1 - transmission);
    });
    return [[0.25, water], [0.75, colour]].map(([x, rgb]) => ({ x, y: row / (SIZE - 1), rgb: encodeLinear8(rgb), tol: 4 }));
  });
  return { id, doc, colorSpace: 'linear', expect, ...(raised || rebased ? { originStep: 512 } : {}),
    ...(managed ? { steps: 12, stepWaitMs: 20, watchdogMs: 120_000, quality: { mode: 'low', asyncShaderCompile: false } } : {}),
    about: raised ? 'Water at a fractional elevation dims a submerged wall by the same amount far from the origin'
      : 'Orthographic underwater light fades with each ray’s depth and skips geometry behind the camera plane' };
}

function orthographicLensTouchesWater({ rolled = false, dry = false } = {}) {
  const id = `oracle-water-orthographic-lens-${dry ? 'clear' : rolled ? 'rolled' : 'submerged-edge'}`;
  const level = rolled ? 983040 : 0;
  const height = level + (dry ? 130 : rolled ? 70 : 45);
  const half = rolled ? 50 : 100, distance = 160, density = 0.025;
  const colour = [0.62, 0.52, 0.38];
  const doc = scene(id, () => [
    camera({ orthoSize: half }),
    mesh('Shore wall', 'cube', [0, height, -distance - 1], [2, 2, 0.02], colour, { lit: false }),
    entity('Zone', [transform([0, level, 0]), {
      type: 'WaterZone', data: { sizeX: 800, sizeZ: 800, resolution: 64, surf: 0, ripples: 0, farDistance: false },
    }]),
    entity('Still water', [transform([0, level, 0]), { type: 'WaterBody', data: {
      form: 0, waveHeight: 0, shoreWidth: 0, underwaterLook: 1,
      underwaterDensity: density * 100, underwaterCaustics: 0,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: dry ? 45 : height, z: 0 }, rotation: axisAngle([0, 0, 1], rolled ? 90 : 0),
  });
  const positions = rolled ? [[0.07, 0.5], [0.4, 0.5], [0.9, 0.5]] : [[0.5, 0.2], [0.5, 0.6], [0.5, 0.9]];
  // The wall where a probe sees it, under the surface by "under": the light that reached it crossed that water too (Bed Shade). Rolled,
  // the frame's width (twice its height) runs up the wall.
  const wallUnder = ([x, y]) => level - height - (rolled
    ? 2 * half * (2 * (Math.round(x * 511) + 0.5) / 512 - 1)
    : half * (1 - 2 * (Math.round(y * (SIZE - 1)) + 0.5) / SIZE));
  const underwaterAt = (at) => colour.map((v, k) => v * Math.exp(-ABSORPTION[k] * density * (distance + Math.max(wallUnder(at), 0))));
  // A cold WebGL2 run can spend more than the default watchdog in the water passes.
  return { id, doc, colorSpace: 'linear', steps: 12, stepWaitMs: 20, watchdogMs: 120_000,
    ...(rolled ? { width: 512, height: SIZE, originStep: 512 } : {}),
    ...(dry ? {
      uniform: true,
      count: [{ rgb: encodeLinear8(colour), tol: 4, atLeast: SIZE * SIZE }],
      setField: { entity: doc.entities[0].id, component: 'Transform', key: 'position.y', value: height, steps: 4 },
    } : {}),
    quality: { mode: 'low', asyncShaderCompile: false },
    expect: positions.map(([x, y], i) => ({ x, y, rgb: encodeLinear8(!dry && (rolled ? i === 0 : i === 2) ? underwaterAt([x, y]) : colour), tol: 4 })),
    about: 'A WaterBody uses the orthographic image plane to resolve which rays start under the surface' };
}

function underwaterSplitView() {
  const id = 'oracle-water-underwater-split-view';
  const color = [0.8, 0.8, 0.8];
  const faceDistance = 100;
  const doc = scene(id, () => [
    ...[40, -40].flatMap((height, i) => {
      const view = camera({ projectionType: 0, fov: 60, nearPlane: 1, clearFlags: 3, priority: i,
        viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.name = i === 0 ? 'Dry camera' : 'Submerged camera';
      view.components[0] = transform([0, height, 0], { x: 0, y: 0, z: 0, w: 1 });
      return [view, mesh(`Panel${i}`, 'cube', [0, height, -faceDistance - 1], [0.5, 0.4, 0.02], color, { lit: false })];
    }),
    entity('Zone', [transform([0, 0, 0]), { type: 'WaterZone', data: { sizeX: 4000, sizeZ: 4000, resolution: 64, surf: 0, ripples: 0, farDistance: false } }]),
    entity('Sea', [transform([0, 0, 0]), { type: 'WaterBody', data: { form: 0, waveHeight: 0, shoreWidth: 0 } }]),
  ]);
  // The submerged panel is 40 under the surface, and the light that reached it crossed that water too (Bed Shade).
  const wet = color.map((value, i) => value * Math.exp(-ABSORPTION[i] * WATER_DENSITY * (faceDistance + 40)));
  return { id, doc, colorSpace: 'linear', quality: { mode: 'low' }, warm: true, expect: [
    { x: 0.25, y: 0.5, rgb: encodeLinear8(color), tol: 4 },
    { x: 0.75, y: 0.5, rgb: encodeLinear8(wet), tol: 4 },
  ], about: 'Each split-screen camera sees the water at its own eye' };
}

function underwaterUpscaledEdge() {
  const id = 'oracle-underwater-upscaled-edge';
  const sky = [0.1, 0.2, 0.9], absorption = [0.6, 0.4, 0.3];
  const density = 0.02, depth = 100, bedDepth = 300, range = bedDepth + depth;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    view.components[0] = transform([0, -bedDepth, 0]);
    return [view, mesh('Ledge', 'cube', [-50, -bedDepth, -depth - 1], [1, 1.5, 0.02], sky, { lit: false }),
      volume([{ type: 'verifySky', enabled: true, uniforms: {} }, {
        type: 'underwater', enabled: true,
        uniforms: { u_density: density, u_range: range, u_shaftStrength: 0, u_causticStrength: 0 },
        colors: { u_absorption: { r: absorption[0], g: absorption[1], b: absorption[2], a: 1 },
          u_scatterColor: { r: 0, g: 0, b: 0, a: 1 } },
      }])];
  });
  // At the centre row, light travels as far through water on its way to and from the ledge as from the sky.
  const shade = distance => encodeLinear8(pbrNeutral(sky.map((c, i) => c * Math.exp(-density * absorption[i] * distance))));
  const expect = [-5, -2, -1, 0, 1, 4].map(dx => ({ x: (SIZE / 2 + dx) / (SIZE - 1), y: 0.5, rgb: shade(range), tol: 3 }));
  expect.push({ x: 0.25, y: 0.25, rgb: shade(range - 50), tol: 3 });
  return { id, doc, colorSpace: 'linear', outputTransform: 'neutral', warm: true, steps: 12, msaa: 1, expect,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { renderScale: 0.75, skipEffects: [] } } },
    about: 'A submerged ledge and sky with equal transmission meet without a bright rim after upscaling' };
}

function underwaterSkyEdge(waterFirst = false, amount = 1) {
  const id = amount < 1 ? 'oracle-underwater-partial-sky-edge'
    : waterFirst ? 'oracle-underwater-before-sky-edge' : 'oracle-underwater-after-sky-edge';
  const ledge = [0.8, 0.35, 0.1], sky = [0.1, 0.2, 0.9];
  const absorption = [0.4, 0.32, 0.24];
  const density = 0.01, depth = 100, range = 600, bedDepth = 300;
  const background = { type: 'verifySky', enabled: true, uniforms: {} };
  const grade = { type: 'colorGrade', enabled: true, uniforms: { u_exposure: 0 } };
  const fog = { type: 'underwater', enabled: true,
    uniforms: { ...(amount < 1 ? { u_amount: amount } : {}), u_density: density, u_range: range, u_shaftStrength: 0, u_causticStrength: 0 },
    colors: { u_absorption: { r: absorption[0], g: absorption[1], b: absorption[2], a: 1 },
      u_scatterColor: { r: 0, g: 0, b: 0, a: 1 } } };
  const doc = scene(id, () => {
    const view = camera();
    view.components[0] = transform([0, -bedDepth, 0], axisAngle([1, 0, 0], 0));
    const left = 64.5 * 200 / SIZE - 100, right = 53;
    return [view, mesh('Submerged ledge', 'cube', [(left + right) / 2, -bedDepth, -depth - 1], [(right - left) / 100, 1.2, 0.02],
      ledge, { lit: false }), volume(waterFirst ? [fog, background] : [background, grade, fog])];
  });
  const shade = (color, distance) => color.map((c, i) => c * (1 - amount + amount * Math.exp(-absorption[i] * density * distance)));
  // The ledge receives light through its depth below the water, then the camera sees it through another segment.
  const darkSky = shade(sky, range), litLedge = shade(ledge, bedDepth + depth);
  const edge = litLedge.map((c, i) => (c + darkSky[i]) * 0.5);
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true,
    expect: [[63, darkSky], [64, edge], [65, litLedge]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8(rgb), tol: 4,
    })),
    about: amount < 1 ? 'Partial underwater blending preserves the original ledge and sky contributions at a mixed pixel'
      : 'An underwater silhouette applies separate transmission to surface and sky samples in either authored effect order' };
}

function underwaterFarPlane() {
  const id = 'oracle-underwater-distant-far-plane';
  const height = 1250;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, nearPlane: 1, farPlane: 1e9, fov: 60, clearFlags: 3 });
    view.components[0] = transform([0, height, 0], { x: 0, y: 0, z: 0, w: 1 });
    return [view, mesh('Finite depth control', 'cube', [-25, height, -130], [0.16, 0.16, 0.04], [0.6, 0.2, 0.1], { lit: false }),
      sun(sunAim(20, 180), 4, undefined, { meshShadows: false }),
      volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: height + 125, u_density: 0.004, u_range: 600, u_shaftRange: 600, u_shaftSteps: 16, u_shaftStrength: 0.12,
      }, colors: { u_scatterColor: { r: 0, g: 0, b: 0, a: 1 } } }])];
  });
  // With only shafts lighting the empty pixels, a ray at the far plane matches the same ray with a 2000-unit clip plane.
  // The control block is 125 under the surface and lit through that water (Bed Shade, exp(-sigma 125) taken out of the reference).
  const expect = [[82, 128, [169, 126, 98]], [128, 128, [75, 102, 106]], [200, 128, [71, 97, 100]], [128, 200, [48, 72, 76]]]
    .map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 4 }));
  return { id, doc, colorSpace: 'linear', originStep: 1000, warm: true, steps: 12, expect,
    about: 'Underwater shafts keep their direction for empty pixels at a distant far plane' };
}

function underwaterLongShafts() {
  const id = 'oracle-underwater-long-light-shafts';
  const depth = 20000, range = 160000, wall = 60000, density = 0.004;
  const absorption = [0.001, 0.00175, 0.003];
  const light = sunAim(28, 180), intensity = 4, strength = 0.22;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 60, farPlane: 400000, clearFlags: 3 });
    view.components[0] = transform([0, 0, 0]);
    return [view, mesh('Black rock face', 'cube', [40000, 0, -wall - 50], [800, 1800, 1], [0, 0, 0], { lit: false }),
      sun(light, intensity, undefined, { meshShadows: false }),
      volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: depth, u_density: density, u_range: range, u_shaftWalk: 0, u_shaftStrength: strength,
      }, colors: { u_absorption: { r: absorption[0], g: absorption[1], b: absorption[2], a: 1 },
        u_scatterColor: { r: 0, g: 0, b: 0, a: 1 } } }])];
  });
  // Integrate the light traveling from the surface to each point and back to
  // the camera. An opaque black rock shortens the path on the right.
  const [sx, airCos, sz] = light.toLight;
  const ior = 1.333;
  const waterCos = Math.sqrt(1 - (1 - airCos ** 2) / ior ** 2);
  const waterSun = [sx / ior, waterCos, sz / ior];
  const rs = (airCos - ior * waterCos) / (airCos + ior * waterCos);
  const rp = (ior * airCos - waterCos) / (ior * airCos + waterCos);
  const flux = airCos * (1 - (rs ** 2 + rp ** 2) / 2) / waterCos;
  const extinction = Math.max(density * absorption.reduce((sum, channel) => sum + channel, 0) / 3, 1e-5);
  const expect = [[63, 128], [192, 128], [85, 77], [85, 197]].map(([x, y]) => {
    const dx = ((x + 0.5) * 2 / SIZE - 1) / Math.sqrt(3), dy = (1 - (y + 0.5) * 2 / SIZE) / Math.sqrt(3);
    const ray = norm([dx, dy, -1]);
    const len = Math.min(x > SIZE / 2 ? wall / -ray[2] : range, ray[1] > 0 ? depth / ray[1] : Infinity);
    const g = 0.55, phase = 0.25 * (1 - g * g) / (1 + g * g - 2 * g * dot(ray, waterSun)) ** 1.5;
    const rgb = absorption.map((channel) => {
      const samples = 512, step = len / samples;
      let integral = 0;
      for (let i = 0; i < samples; i++) {
        const s = step * (i + 0.5);
        const lightPath = (depth - s * ray[1]) / waterCos;
        integral += Math.exp(-channel * density * (s + lightPath)) * step;
      }
      return integral * phase * extinction * flux * strength * intensity * 4;
    });
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(rgb), tol: 4 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: 'Sun shafts through clear water integrate absorption over long paths and stop at opaque receivers' };
}

function underwaterLongScatter() {
  const id = 'oracle-underwater-long-ambient-scatter';
  const depth = 100000, range = 650000, wall = 110000, density = 0.001;
  const absorption = [0.0009, 0.0018, 0.0035], scatter = [0.7, 0.85, 1];
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 60, farPlane: 900000, clearFlags: 3 });
    view.components[0] = transform([0, 0, 0]);
    return [view, mesh('Black rock face', 'cube', [60000, 0, -wall - 50], [1200, 1800, 1], [0, 0, 0], { lit: false }),
      ambient(1), volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: depth, u_cameraDepth: depth, u_density: density, u_range: range, u_shaftStrength: 0,
      }, colors: { u_absorption: { r: absorption[0], g: absorption[1], b: absorption[2], a: 1 },
        u_scatterColor: { r: scatter[0], g: scatter[1], b: scatter[2], a: 1 } } }])];
  });
  const expect = [[63, 128], [192, 128], [85, 52], [85, 140], [85, 196]].map(([x, y]) => {
    const dx = ((x + 0.5) * 2 / SIZE - 1) / Math.sqrt(3), dy = (1 - (y + 0.5) * 2 / SIZE) / Math.sqrt(3);
    const ray = norm([dx, dy, -1]);
    const len = Math.min(x > SIZE / 2 ? wall / -ray[2] : range, ray[1] > 0 ? depth / ray[1] : Infinity);
    const rgb = absorption.map((channel, c) => {
      // Sample light incident from above and transmitted back to the eye over the actual water path.
      const sigma = channel * density, samples = 512, ds = len / samples;
      let sum = 0;
      for (let i = 0; i < samples; i++) {
        const s = (i + 0.5) * ds;
        sum += Math.exp(-sigma * (s + (depth - ray[1] * s) / 0.8));
      }
      return srgbDecode(scatter[c]) * sigma * ds * sum;
    });
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(rgb), tol: 4 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: 'Ambient underwater scattering fades continuously on long paths at any viewing angle' };
}

function riverTileWinding() {
  const id = 'oracle-water-river-tile-winding';
  const width = 512, height = 384;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 50, nearPlane: 5, farPlane: 20000 });
    view.components[0] = transform([0, 5600, 0], { x: -0.706489444943837, y: 0, z: 0, w: 0.7077235789366842 });
    return [
      view,
      sun({ rotation: { x: -0.403, y: 0.2725, z: 0.1271, w: 0.8644 } }, 3),
      entity('Water zone', [transform([0, 0, 0]), { type: 'WaterZone', data: {
        sizeX: 40000, sizeZ: 40000, resolution: 256, surf: 0, ripples: 64, rippleSize: 2000,
        rippleSpeed: 600, rippleDamping: 0.8, foamFade: 0.4, farDistance: false,
      } }]),
      entity('River', [transform([0, 0, 0]), { type: 'Spline', data: { closed: false, points: [
        { x: -11490.66664678467, y: 0, z: -9641.814145298089, width: 5000 },
        { x: 11490.66664678467, y: 0, z: 9641.814145298089, width: 5000 },
      ] } }, { type: 'WaterBody', data: { form: 2, flowSpeed: 300, waveHeight: 25, shoreWidth: 60, affectsTerrain: false } }]),
      mesh('River bed and banks', 'cube', [0, -110, 0], [240, 1, 240], [0.27, 0.22, 0.13], { lit: false }),
    ];
  });
  // Its water programs take minutes to compile on a software rasteriser (9 to 15 s each through D3D11 here, near three minutes in all
  // through SwiftShader), more than a shard's budget gives one scene; Metal runs it.
  return { id, doc, width, height, colorSpace: 'linear', outputTransform: 'neutral', msaa: 1, warm: true, steps: 24,
    quality: { mode: 'high', asyncShaderCompile: false }, softwareGpu: false,
    expect: [[240, 180, [113, 128, 106]], [27, 350, [132, 118, 85]]].map(([x, y, rgb]) => ({
      x: x / (width - 1), y: y / (height - 1), rgb, tol: 5,
    })),
    // Folded triangles select the underwater colour, creating cyan lines across the river.
    count: [{ rgb: [106, 148, 143], tol: 4, atMost: 0 }],
    about: 'River tiles held at a shoreline LOD keep their top faces during wave displacement' };
}

function underwaterDistantCamera(ortho) {
  const id = 'oracle-underwater-distant-' + (ortho ? 'orthographic' : 'perspective');
  const height = 2 ** 29, immersion = 12.5, half = 64, distance = 64, density = 0.04;
  const colour = [0.85, 0.7, 0.5];
  const doc = scene(id, () => {
    const view = camera({ projectionType: ortho ? 1 : 0, orthoSize: half, nearPlane: 1, farPlane: 1000, fov: 90 });
    view.components[0] = transform([0, height, 0], { x: 0, y: 0, z: 0, w: 1 });
    return [view,
      mesh('Wall crossing the waterline', 'cube', [0, height, -distance - 1], [4, 4, 0.02], colour, { lit: false }),
      volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: height + immersion, u_cameraDepth: immersion, u_density: density, u_causticStrength: 0, u_shaftStrength: 0,
      } }]),
    ];
  });
  // Bed shading follows the depth of the hit. Only the submerged portion
  // of the view ray absorbs its light, even when the hit is above water.
  const expect = [32, 127, 203].flatMap(x => [12, 75, 98, 110, 128, 163, 232].map(y => {
    const u = (2 * x + 1) / SIZE - 1, v = 1 - (2 * y + 1) / SIZE;
    const rise = (ortho ? half : distance) * v;
    const below = Math.max(0, immersion - rise);
    const path = ortho ? (below > 0 ? distance : 0)
      : Math.hypot(1, u, v) * (rise > immersion ? immersion / v : distance);
    const rgb = encodeLinear8(colour.map((c, i) => c * Math.exp(-ABSORPTION[i] * density * (below + path))));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  }));
  return { id, doc, colorSpace: 'linear', msaa: 1, expect,
    about: 'A distant ' + (ortho ? 'orthographic' : 'perspective') + ' camera preserves waterline and submerged path length' };
}

function underwaterWideDepthRange() {
  const id = 'oracle-underwater-wide-depth-range';
  const distance = 110000, density = 0.00002;
  const receiver = [0.8, 0.6, 0.3];
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, nearPlane: 0.01, farPlane: 200000, fov: 60, clearFlags: 3 });
    view.components[0] = transform([0, 0, 0], { x: 0, y: 0, z: 0, w: 1 });
    return [view, mesh('Distant receiver', 'cube', [0, 0, -distance - 500], [420, 220, 10], receiver, { lit: false }),
      volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: 200000, u_density: density, u_shaftStrength: 0,
      } }])];
  });
  // Along the view to the receiver, and down from the surface (200000 over it) to it: the light it has came through that water (Bed Shade).
  const transmitted = receiver.map((color, channel) => color * Math.exp(-ABSORPTION[channel] * density * (distance + 200000)));
  return { id, doc, colorSpace: 'linear', counters: { 'render.depth.logarithmic': 1 },
    expect: [{ x: 0.5, y: 0.5, rgb: encodeLinear8(transmitted), tol: 5 }],
    about: 'Underwater absorption reads the distance to a receiver at a wide perspective clip range' };
}

function waterRefractionBank(absorption = false) {
  const id = absorption ? 'oracle-water-refraction-depth' : 'oracle-water-refraction-bank';
  const materialName = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 90 }),
    mesh('Bed', 'cube', [0, -305, 0], [30, 0.1, 30], [0, 0.8, 0], { lit: false }),
    mesh('Dry bank', 'cube', [-380, 10, -750], [4.4, 0.1, 15], [0.9, 0, 0], { lit: false }),
    mesh('Submerged shelf', 'cube', [-380, -35, 750], [4.4, 0.1, 15], [0.9, 0, 0], { lit: false }),
    mesh('Water', 'cube', [0, -1, 0], [20, 0.02, 20], [1, 1, 1],
      { material: `/scenes/${materialName}`, opaque: false, castShadows: false }),
  ]);
  const files = {
    [materialName]: {
      version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: {
        u_waveHeight: 0, u_rippleStrength: 0, u_detailMap: '/scenes/detail-black.png', u_detailStrength0: 0.15,
        u_refractionStrength: 4, u_distortionRange: 500, u_density: 0, u_foamWidth: 0,
        u_foamCrest: 0, u_mirror: 0, u_reflectance: 0.02, u_edgeSoftness: 0,
        ...(absorption ? { u_density: 0.02, u_absorption: { r: 1, g: 0, b: 0, a: 1 }, u_bedShade: 0.5, u_foamWidth: 260 } : {}),
      },
    },
  };
  // A uniform detail map bends the lookup toward the bank. The bed stays green
  // beside the dry bank, while the red shelf can be seen through the water.
  const shelf = absorption ? [85, 95, 105, 115].map(x => {
    const y = 192;
    const view = norm([1 - 2 * (x + 0.5) / SIZE, 1, 1 - 2 * (y + 0.5) / SIZE]);
    const cross = Math.sqrt(1 - (1 - view[1] ** 2) / 1.333 ** 2);
    const fresnel = 0.02 + 0.98 * (1 - dot(view, norm([0.6, 1, 0.6]))) ** 5;
    // The shelf is 30 units down. Foam stays at the actual shore: the
    // straight-through bed under these pixels is 300 units down.
    const red = 0.9 * Math.exp(-0.02 * 30 * (1 / cross + 0.5)) * (1 - fresnel);
    return [x, y, encodeLinear8([red, 0, 0])];
  }) : [85, 95, 105].map(x => [x, 192, [239, 0, 0]]);
  const expect = [
    ...[80, 85, 90, 95].map(x => [x, 95, [0, 229, 0]]),
    ...shelf,
    [65, 95, [243, 0, 0]], [130, 192, [0, 225, 0]],
    // The refracted depth is wet here, but the colour filter straddles the red bank.
    ...(absorption ? [] : [[112, 51], [111, 59], [110, 68], [109, 79], [108, 94], [109, 94]]
      .map(([x, y]) => [x, y, [0, 229, 0]])),
  ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 4 }));
  return { id, doc, files, colorSpace: 'linear', runtimeTextures: true, warm: true, expect,
    about: absorption ? 'A shallow refracted receiver absorbs light by its depth without extending the shoreline foam'
      : 'Water refraction rejects dry bank pixels across the colour filter and keeps a submerged shelf' };
}

function waterRefractionShelfEdge() {
  const id = 'oracle-water-refraction-shelf-edge';
  const material = id + '.esmaterial';
  const half = 100, shelfDepth = 20, bedDepth = 100, pixel = 154;
  const density = 0.02, reflectance = 0.02, detail = 0.15;
  const normal = norm([4 * detail, 1, 4 * detail]);
  const eta = 1 / 1.333;
  const lateral = normal[0] * (Math.sqrt(1 - eta * eta * (1 - normal[1] ** 2)) - eta * normal[1]);
  const worldX = half * (2 * (pixel + 0.5) / SIZE - 1);
  // The refracted ray ends a fraction of a pixel on the deep side of the shelf's edge.
  const refractionStrength = (worldX - 0.1) / (lateral * bedDepth);
  const doc = scene(id, () => [
    camera({ orthoSize: half, clearFlags: 3 }),
    mesh('Deep green bed', 'cube', [0, -bedDepth - 1, 0], [3, 0.02, 3], [0, 0.9, 0], { lit: false }),
    mesh('Shallow red shelf', 'cube', [-50, -shelfDepth - 1, 0], [1, 0.02, 3], [0.9, 0, 0], { lit: false }),
    mesh('Water', 'cube', [0, -1, 0], [3, 0.02, 3], [1, 1, 1], {
      material: '/scenes/' + material, opaque: false, castShadows: false,
    }),
  ]);
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_waveHeight: 0, u_rippleStrength: 0, u_detailMap: '/scenes/detail-black.png', u_detailStrength0: detail,
      u_refractionStrength: refractionStrength, u_distortionRange: 500, u_density: density, u_bedShade: 0,
      u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_reflectance: reflectance, u_edgeSoftness: 0,
    },
  } };
  const transmitted = 0.9 * (1 - reflectance) * (1 - (1 - normal[1]) ** 5);
  const shelf = encodeLinear8([transmitted * Math.exp(-density * ABSORPTION[0] * shelfDepth), 0, 0]);
  const bed = encodeLinear8([0, transmitted * Math.exp(-density * ABSORPTION[1] * bedDepth), 0]);
  return { id, doc, files, colorSpace: 'linear', runtimeTextures: true, warm: true,
    expect: [[pixel - 1, shelf], [pixel, bed], [pixel + 1, bed]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.5, rgb, tol: 4,
    })),
    about: 'The refracted colour at an underwater shelf edge uses the same receiving surface as the absorption depth',
  };
}

function waterSnellWindow() {
  const id = 'oracle-water-tilted-snell-window';
  const material = `${id}.esmaterial`;
  const pitch = 25 * Math.PI / 180, fov = 30;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, nearPlane: 1, clearFlags: 3 });
    view.components[0] = transform([0, -20, 0], { x: 0, y: Math.cos(pitch / 2), z: -Math.sin(pitch / 2), w: 0 });
    return [
      view,
      mesh('Red panel', 'cube', [-80, 75, 221], [1.44, 1.5, 0.02], [1, 0, 0], { lit: false }),
      mesh('Blue panel', 'cube', [80, 75, 221], [1.76, 1.5, 0.02], [0, 0, 1], { lit: false }),
      mesh('Water', 'cube', [0, -1, 0], [10, 0.02, 10], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false }),
    ];
  });
  // The centre ray meets the flat normal past the critical angle. A constant
  // detail tilt brings it inside the window and refracts it onto the red panel.
  const view = norm([0, -Math.sin(pitch), -Math.cos(pitch)]);
  const normal = norm([-0.6, -1, -0.6]);
  const cosExit = Math.sqrt(1 - 1.333 ** 2 * (1 - dot(view, normal) ** 2));
  const transmission = 0.98 * (1 - (1 - cosExit) ** 5);
  return { id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, files: {
    [material]: { version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_waveHeight: 0, u_rippleStrength: 0, u_detailMap: '/scenes/detail-black.png', u_detailStrength0: 0.15,
        u_refractionStrength: 0.5, u_distortionRange: 500, u_density: 0, u_foamWidth: 0,
        u_foamCrest: 0, u_mirror: 0, u_reflectance: 0.02, u_edgeSoftness: 0 } },
  }, expect: [
    { x: 128 / (SIZE - 1), y: 128 / (SIZE - 1), rgb: encodeLinear8([transmission, 0, 0]), tol: 5 },
    { x: 235 / (SIZE - 1), y: 128 / (SIZE - 1), rgb: [0, 0, 0], tol: 3 },
  ], about: 'A tilted wave transmits a ray that a flat surface would totally reflect' };
}

function waterCausticShelfEdge(immersed = false) {
  const id = immersed ? 'oracle-underwater-caustic-shelf-edge' : 'oracle-water-caustic-shelf-edge';
  const material = `${id}.esmaterial`;
  const rock = [0.12, 0.12, 0.12];
  const litRock = [202, 202, 202];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 128 });
    if (immersed) view.components[0].data.position.y = 30;
    return [view,
      mesh('Lower bed', 'cube', [0, -5, 0], [3, 0.1, 3], rock, { lit: false, castShadows: false }),
      mesh('Raised shelf', 'cube', [-4, 20, 0], [1.06, 0.04, 1.60], rock, { lit: false, castShadows: false }),
      sun(sunAim(90, 180), 2, undefined, { meshShadows: false }),
      immersed ? volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: 39, u_density: 0, u_shaftStrength: 0, u_causticScale: 200000, u_causticSpeed: 0, u_causticStrength: 4,
      } }]) : mesh('Water', 'cube', [0, 38, 0], [3, 0.02, 3], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false }),
    ];
  });
  const files = immersed ? {} : { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_density: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_reflectance: 0, u_edgeSoftness: 0,
      u_causticScale: 200000, u_causticSpeed: 0, u_causticStrength: 4, u_crestScatter: 0,
    },
  } };
  return { id, doc, files, colorSpace: 'linear', msaa: 1, warm: true, steps: 72,
    quality: { mode: 'off', asyncShaderCompile: false },
    uniform: true, count: [{ rgb: litRock, tol: 4, atLeast: SIZE * SIZE }],
    expect: [67, 70, 71, 74, 174, 176, 177, 180].map(x => ({
      x: x / (SIZE - 1), y: 0.5, rgb: litRock, tol: 4,
    })),
    about: 'Procedural caustics use the normal of the surface on each side of a depth step on the bed' };
}

function waterCausticsMinified(immersed = false) {
  const id = immersed ? 'oracle-underwater-caustics-minified' : 'oracle-water-caustics-minified';
  const source = waterCausticShelfEdge(immersed);
  const doc = structuredClone(source.doc);
  doc.name = id;
  doc.entities[0].components[1].data.orthoSize *= 12;
  for (const e of doc.entities.filter(entity => entity.components.some(c => c.type === 'MeshRenderer'))) {
    const tr = e.components[0].data;
    tr.position.x *= 12;
    tr.position.z *= 12;
    tr.scale.x *= 12;
    tr.scale.z *= 12;
  }
  const material = `${id}.esmaterial`;
  let files = {};
  if (immersed) {
    doc.entities.at(-1).components.find(c => c.type === 'PostProcessVolume').data.effects[0].uniforms.u_causticScale = 5;
  } else {
    const original = Object.values(source.files)[0];
    doc.entities.at(-1).components[1].data.material = `/scenes/${material}`;
    files = { [material]: { ...original, properties: { ...original.properties, u_causticScale: 5 } } };
  }
  // The two sides of the submerged step have the same material and light.
  const pairs = [[54, 51, 55, 51], [86, 121, 87, 121], [149, 164, 150, 164], [213, 202, 214, 202]]
    .map(pair => pair.map(pixel => pixel / (SIZE - 1)));
  return { id, doc, files, colorSpace: 'linear', msaa: 1, warm: true, steps: 36, quality: source.quality,
    uniform: true, count: [{ rgb: [144, 144, 144], tol: 4, atLeast: SIZE * SIZE }],
    expect: [86, 213].map(x => ({ x: x / (SIZE - 1), y: 121 / (SIZE - 1), rgb: [144, 144, 144], tol: 5 })),
    twins: { pairs, tol: 3 },
    about: 'Sunlight on a submerged bed keeps its average intensity when the caustic pattern is smaller than a pixel' };
}

function waterCausticsRolled(immersed = false) {
  const id = immersed ? 'oracle-underwater-caustics-rolled' : 'oracle-water-caustics-rolled';
  const material = `${id}.esmaterial`;
  const size = 129;
  const scale = 40;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 270, farPlane: 1900 });
    const pitch = axisAngle([1, 0, 0], -18);
    view.components[0] = transform([0, 230, 708], mulQ(pitch, axisAngle([0, 0, 1], 45)));
    return [view,
      mesh('Pool floor', 'cube', [0, -5, 0], [24, 0.1, 24], [0.12, 0.12, 0.12], { lit: false, castShadows: false }),
      sun(sunAim(90, 180), 2, undefined, { meshShadows: false }),
      immersed ? volume([{ type: 'underwater', enabled: true, uniforms: {
        u_planeD: 500, u_density: 0, u_shaftStrength: 0, u_causticScale: scale, u_causticSpeed: 0, u_causticStrength: 4,
      } }]) : mesh('Water', 'cube', [0, 38, 0], [24, 0.02, 24], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false }),
    ];
  });
  const original = waterCausticShelfEdge().files['oracle-water-caustic-shelf-edge.esmaterial'];
  const files = immersed ? undefined : { [material]: { ...original, properties: { ...original.properties, u_causticScale: scale } } };
  // The bed footprint spans 2 * 270 / (129 * sin(18°)) world units along its
  // longest axis. The pattern must reach its constant mean even after roll
  // places that axis between the screen derivatives.
  const mean = immersed ? 143 : 132;
  const expect = [48, 64, 80].flatMap(y => [48, 64, 80].map(x => ({
    x: x / (size - 1), y: y / (size - 1), rgb: [mean, mean, mean], tol: 4,
  })));
  return { id, doc, files, size, colorSpace: 'linear', msaa: 1, warm: true,
    // The surface variant compiles the full water material. A cold ANGLE
    // draw on Windows can outlast the default 45 s scene watchdog.
    ...(!immersed ? { watchdogMs: 120_000 } : {}),
    quality: { mode: 'off', asyncShaderCompile: false }, expect,
    about: 'A rolled grazing camera averages unresolved caustics across the longest bed footprint' };
}

function waterRefractionShadowStrength() {
  const id = 'oracle-water-refraction-shadow-strength';
  const materialName = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 30 }),
    mesh('Bed', 'cube', [0, 0, 0], [3, 0.1, 3], [0.12, 0.12, 0.12], { lit: false }),
    mesh('Roof', 'cube', [-50, 500, 0], [0.8, 0.02, 1.4], [0, 0, 0], { lit: false }),
    sun(sunAim(90, 180), 2, undefined, { meshShadows: true, shadowExtent: 1600, shadowStrength: 0.25 }),
    mesh('Water', 'cube', [0, 38, 0], [3, 0.02, 3], [1, 1, 1],
      { material: `/scenes/${materialName}`, opaque: false, castShadows: false }),
  ]);
  const files = { [materialName]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_density: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_reflectance: 0, u_edgeSoftness: 0,
      u_causticScale: 200000, u_causticSpeed: 0, u_causticStrength: 4, u_crestScatter: 0,
    },
  } };
  // The two controls are the bare bed (97) and the caustic with the roof's shadow
  // disabled (202). Apply the shadow strength to the boost in linear light.
  return { id, doc, files, colorSpace: 'linear', warm: true, expect: [
    { x: 0.25, y: 0.5, rgb: [183, 183, 183], tol: 4 },
    { x: 0.75, y: 0.5, rgb: [202, 202, 202], tol: 4 },
  ], about: 'A quarter-strength shadow leaves three quarters of the procedural caustic light seen through the water' };
}

function waterRefractionCascadeEnd() {
  const id = 'oracle-water-refraction-cascade-end';
  const material = `${id}.esmaterial`;
  const size = 512;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 48, farPlane: 1800 }),
    mesh('Bed', 'cube', [0, 0, -800], [40, 0.1, 21], [0.12, 0.12, 0.12], { lit: false, castShadows: false }),
    mesh('Raised beam', 'cube', [0, 54, -730], [0.18, 0.08, 13], [0, 0, 0], { lit: false }),
    sun(sunAim(55, 90), 2, undefined, { meshShadows: true, shadowExtent: 0, sourceAngle: 0, cascadeSplit: 0.75 }),
    mesh('Water', 'cube', [0, 19, -800], [40, 0.02, 21], [1, 1, 1],
      { material: `/scenes/${material}`, opaque: false, castShadows: false }),
  ]);
  doc.entities[0].components[0] = transform([0, 92, 0], axisAngle([1, 0, 0], -13));
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_density: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_reflectance: 0, u_edgeSoftness: 0,
      u_causticScale: 200000, u_causticSpeed: 0, u_causticStrength: 4, u_crestScatter: 0,
    },
  } };
  const uv = pixel => pixel / (size - 1);
  // The probe column stays inside the beam's shadow as the atlas runs out of coverage.
  const pairs = Array.from({ length: 8 }, (_, i) => [uv(220), uv(208 + i), uv(220), uv(209 + i)]);
  const expect = [[220, 208, 142], [220, 212, 125], [220, 214, 85], [220, 216, 74], [320, 214, 145]]
    .map(([x, y, value]) => ({ x: uv(x), y: uv(y), rgb: [value, value, value], tol: 6 }));
  return { id, doc, files, size, colorSpace: 'linear', warm: true,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: {
      skipEffects: [], shadowAtlasSize: 512, shadowCellSize: 128, shadowCascades: 2, shadowDistance: 440,
    } } },
    expect, twins: { pairs, tol: 26 },
    about: 'Shallow-water caustics recover sunlight gradually at the end of directional shadow coverage' };
}

function waterCrestScene(flat = false) {
  const id = flat ? 'oracle-water-flat-crest' : 'oracle-water-crest-shadow-strength';
  const materialName = `${id}_m0.esmaterial`;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 30 });
    view.components[0] = transform([0, 32, 0], axisAngle([1, 0, 0], -12));
    return [view,
      mesh('Bed', 'cube', [0, -12, -200], [16, 0.1, 16], [0, 0, 0], { lit: false }),
      mesh('Roof', 'cube', [-100, 50, -330], [1.9, 0.02, 1.8], [0, 0, 0], { lit: false }),
      sun(sunAim(16, 180), 1.5, undefined, { meshShadows: true, shadowExtent: 1600, shadowStrength: 0.25 }),
      mesh('Water', 'cube', [0, -1, -200], [16, 0.02, 16], [1, 1, 1],
        { material: `/scenes/${materialName}`, opaque: false, castShadows: false }),
    ];
  });
  const files = { [materialName]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_waveHeight: flat ? 0 : 8, u_waveSpeed: 0, u_waveDirection: 0, u_waveLength: 180, u_waveCount: 1, u_geoWaves: 0,
      u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_density: 0, u_foamWidth: 0, u_foamCrest: flat ? 1 : 0, u_mirror: 0, u_reflectance: 0, u_edgeSoftness: 0,
      u_causticStrength: 0, u_crestScatter: 4, u_shallowColor: { r: 0.24, g: 0.24, b: 0.24, a: 1 },
    },
  } };
  // Without the roof's shadow the left crest reads 173. A nonlinear display
  // value near 152 represents 75 percent of that scatter in linear light.
  const levels = flat ? [0, 0] : [152, 191];
  return { id, doc, files, colorSpace: 'linear', warm: true,
    expect: levels.map((c, i) => ({ x: i === 0 ? 0.25 : 0.75, y: 0.5, rgb: [c, c, c], tol: 4 })),
    about: flat ? 'Flat water has neither crest glow nor crest foam when both effects are enabled'
      : 'A sunlit wave crest preserves the partial sunlight left by the shadow above it' };
}

function waterPixelFootprint(mode) {
  const distant = mode === 'distant', detail = mode === 'detail';
  const id = 'oracle-water-' + mode + '-pixel-footprint';
  const material = id + '.esmaterial';
  const size = 128, origin = 2 ** 29 + 8192;
  const doc = scene(id, () => [
    camera({ orthoSize: 1536 }),
    sun(sunAim(51, 30), 1),
    mesh('Open water beyond the local origin', 'cube', [origin, 0, origin], [82, 0.01, 82], [1, 1, 1],
      { material: '/scenes/' + material, opaque: false, castShadows: false }),
  ]);
  Object.assign(doc.entities[0].components[0].data.position, { x: origin, z: origin });
  const detailMap = '/scenes/oracle-water-detail-footprint.png';
  if (detail) doc.textureImporterSettings = {
    [detailMap]: { filterMode: 'linear', wrapMode: 'repeat', sRGB: false, mipmaps: true },
  };
  const deep = { r: 0.007, g: 0.024, b: 0.04, a: 1 };
  const files = { [material]: { version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0,
    depthTest: true, depthWrite: true, cull: 0, properties: {
      u_oceanWaves: 1, u_waveLength: 64, u_waveSpeed: 0, u_waveCount: 1, u_waveDirection: 19,
      u_roughness: 0.3, u_reflectance: 0.25, u_deepColor: deep,
      ...(distant ? { u_farSurface: 1, u_waveHeight: 8 } : {
        u_waveHeight: 0, u_rippleStrength: detail ? 0 : 0.8, u_rippleLength: 16, u_rippleTile: 1, u_rippleGusts: 0,
        u_detailStrength0: detail ? 0.8 : 0, u_detailStrength1: 0, u_refractionStrength: 0, u_density: 0, u_shallowColor: deep,
        ...(detail ? { u_detailMap: detailMap, u_detailTile0: 16 } : {}),
        u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_edgeSoftness: 0, u_causticStrength: 0, u_crestScatter: 0,
      }),
    },
  } };
  // At 24 units per pixel neither the ocean waves nor the ripple texture is resolved.
  const rgb = distant ? [53, 60, 66] : detail ? [48, 48, 48] : [50, 50, 50];
  return { id, doc, files, size, colorSpace: 'linear', originStep: 512, warm: true,
    expect: [60, 61, 62, 63, 64, 65, 66, 67].map(n => ({ x: n / (size - 1), y: n / (size - 1), rgb, tol: 2 })),
    uniform: true, count: [{ rgb, tol: 2, atLeast: size * size }],
    about: distant ? 'Distant ocean filters unresolved waves from the render-local pixel footprint after rebasing'
      : 'Water ' + mode + ' uses its minification filter when far from world zero' };
}

function waterOrthographicSpray(raised) {
  const id = raised ? 'oracle-water-orthographic-spray-raised' : 'oracle-water-orthographic-spray';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 1400, farPlane: 4000 });
    view.components[0].data.position.y = raised ? 1800 : 110;
    return [view,
      sun(sunAim(60, 35), 1.15),
      entity('Shallow shelf', [transform([0, -52, 0]), { type: 'Terrain', data: {
        sizeX: 3200, sizeZ: 3200, height: 0, cellSize: 64, collision: false,
      } }]),
      entity('Zone', [transform([0, 0, 0]), { type: 'WaterZone', data: {
        sizeX: 3200, sizeZ: 3200, resolution: 128, surf: 1.3, surfLength: 460, spray: 1,
        waveLength: 600, cellSize: 32, cells: 64, rings: 3, ripples: 0, farDistance: false,
      } }]),
      entity('Lake', [transform([0, 0, 0]), { type: 'WaterBody', data: {
        form: 1, sizeX: 2330, sizeZ: 1850, waveHeight: 55, shoreWidth: 0,
      } }]),
    ];
  });
  // Pale blue pixels between droplets and green water are plentiful in
  // face-on mist, but almost entirely absent when seen edge-on.
  const count = [{ rgb: [124, 173, 149], tol: 5, atLeast: 90 }];
  // A software rasteriser does not finish the mist's 48 steps at 512 pixels within a shard's budget; Metal runs it.
  return { id, doc, size: 512, steps: 48, stepWaitMs: 20, colorSpace: 'linear', warm: true, count, softwareGpu: false,
    about: 'Orthographic breaker spray keeps the same projected shape as the camera moves along its view axis' };
}

function waterOrthographicWaves({ distant = false, shift = 0, unresolved = false } = {}) {
  const group = distant ? 'oracle-water-orthographic-distant-waves' : 'oracle-water-orthographic-waves';
  const id = unresolved ? group + '-unresolved' : shift ? group + '-shifted' : group;
  const material = group + '.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: unresolved ? 16384 : 160 });
    view.components[0].data.position.y += shift;
    const extent = unresolved ? 400 : 6;
    return [view,
      sun(sunAim(66, 35), 1.6),
      mesh('Water', 'cube', [0, shift - 1, 0], [extent, 0.02, extent], [1, 1, 1],
        { material: '/scenes/' + material, opaque: false, castShadows: false }),
    ];
  });
  const blue = { r: 0.014, g: 0.055, b: 0.085, a: 1 };
  const files = shift || unresolved ? undefined : { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0,
    depthTest: true, depthWrite: true, cull: 0, properties: {
      u_farSurface: distant ? 1 : 0, u_oceanWaves: 1,
      u_waveLength: 64, u_waveHeight: 5, u_waveSpeed: 0, u_waveCount: 4, u_geoWaves: 0, u_waveDirection: 17,
      u_roughness: 0.26, u_reflectance: 0.18, u_shallowColor: blue, u_deepColor: blue,
      u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_edgeSoftness: 0, u_causticStrength: 0, u_crestScatter: 0,
    },
  } };
  // Close up, the wave facets remain visible at both elevations. Zoomed
  // out, each pixel spans 128 units, twice the longest wavelength.
  const flat = [110, 125, 135];
  const expect = [
    [96, 48, [175, 184, 190]], [64, 128, [43, 76, 92]], [128, 192, [63, 88, 103]],
  ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: unresolved ? flat : rgb, tol: 4 }));
  return { id, doc, files, colorSpace: 'linear', warm: true, expect,
    // Every pixel is the one filtered colour: that is the answer, not a bare clear.
    ...(unresolved ? { uniform: true, count: [{ rgb: flat, tol: 4, atLeast: SIZE * SIZE }] } : {}),
    about: unresolved ? 'Orthographic water filters waves smaller than a screen pixel'
      : 'Orthographic wave detail follows the projected footprint when the water and camera change elevation together' };
}

function waterRolledFootprint() {
  const id = 'oracle-water-rolled-footprint';
  const material = `${id}.esmaterial`;
  const size = 129;
  const pitch = axisAngle([1, 0, 0], -32);
  const doc = scene(id, () => {
    const views = [0, 45].map((roll, i) => {
      const view = camera({ clearFlags: 3, orthoSize: 12, farPlane: 140, priority: i,
        viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.name = roll ? 'Rolled camera' : 'Level camera';
      view.components[0] = transform([0.1875, 24, 39], mulQ(pitch, axisAngle([0, 0, 1], roll)));
      return view;
    });
    return [...views,
      mesh('Dark bed', 'cube', [0, -14, 0], [2, 0.025, 2], [0.003, 0.004, 0.007], { lit: false }),
      sun(sunAim(32, 180), 0.13),
      mesh('Open water', 'cube', [0, 0, 0], [2, 0.01, 2], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false }),
    ];
  });
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0,
    depthTest: true, depthWrite: true, cull: 0, properties: {
      u_farSurface: 1, u_roughness: 0.095, u_reflectance: 0.04,
      u_waveHeight: 0.16, u_waveLength: 1.4, u_waveDirection: 28, u_waveChop: 0, u_waveSpeed: 0,
      u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_density: 0,
      u_refractionStrength: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0,
      u_edgeSoftness: 0, u_causticStrength: 0, u_crestScatter: 0,
      u_shallowColor: { r: 0.016, g: 0.042, b: 0.054, a: 1 },
      u_deepColor: { r: 0.008, g: 0.024, b: 0.041, a: 1 },
    },
  } };
  // Each odd-width view samples the same world point at its centre. Camera roll
  // cannot change wavelength coverage, and the sun glint must survive in both views.
  return { id, doc, files, width: size * 2, height: size, colorSpace: 'linear', warm: true,
    expect: [64, 193].map((x) => ({ x: x / (size * 2 - 1), y: 0.5, rgb: [64, 64, 65], tol: 6 })),
    about: 'Rolling a grazing camera preserves the water wave footprint and centre reflection' };
}

function waterSubpixelGlint(betweenPixels, distant = false) {
  const id = distant ? 'oracle-water-glint-distant' : betweenPixels ? 'oracle-water-glint-between-pixels' : 'oracle-water-glint-on-pixel';
  const material = `${id}.esmaterial`;
  const size = 128, fov = 150, roughness = 0.1, intensity = 0.06, reflectance = 0.04;
  const step = 2 * Math.tan(fov * Math.PI / 360) / size;
  const offset = step * 0.5;
  const aim = sunAim(betweenPixels ? 90 : Math.atan2(1, Math.SQRT2 * offset) * 180 / Math.PI, 45);
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov }),
    mesh('Black bed', 'cube', [0, -30, 0], [50, 0.04, 50], [0, 0, 0], { lit: false }),
    sun(aim, intensity),
    mesh('Flat water', 'cube', [0, 0, 0], [50, 0.02, 50], [1, 1, 1],
      { material: `/scenes/${material}`, opaque: false, castShadows: false }),
  ]);
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_roughness: roughness, u_reflectance: reflectance,
      ...(distant ? { u_farSurface: 1 } : {}),
      u_shallowColor: { r: 0, g: 0, b: 0, a: 1 }, u_deepColor: { r: 0, g: 0, b: 0, a: 1 },
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0,
      u_density: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_edgeSoftness: 0,
      u_causticStrength: 0, u_crestScatter: 0,
    },
  } };
  // Normal incidence maps the pixel's two view derivatives into half-vector
  // space at half scale. The coat then evaluates the filtered GGX lobe.
  const V = norm([-offset, 1, -offset]);
  const L = aim.toLight;
  const H = norm(L.map((v, i) => v + V[i]));
  const a2 = roughness ** 4 + step ** 2 / 4;
  const d = H[1] ** 2 * (a2 - 1) + 1;
  const vh = dot(V, H);
  const fresnel = reflectance + (1 - reflectance) * (1 - vh) ** 5;
  const light = intensity * L[1] * a2 / d ** 2 * (0.25 / vh ** 2) * fresnel;
  const rgb = encodeLinear8([light, light, light]);
  return { id, doc, files, size, colorSpace: 'linear', warm: true,
    expect: [{ x: 0.5, y: 0.5, rgb, tol: 6 }],
    about: 'The water coat keeps a narrow sun reflection from aliasing across perspective pixels' };
}

function waterReflectionDepthEdge(below = false) {
  const id = below ? 'oracle-water-reflection-below-depth-edge' : 'oracle-water-reflection-depth-edge';
  const material = `${id}.esmaterial`;
  const side = below ? -1 : 1;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    view.components[0] = transform([0, side * 40, 40], axisAngle([1, 0, 0], side * -30));
    return [
      view,
      mesh('Black bed', 'cube', [0, side * -32, 0], [3, 0.04, 3], [0, 0, 0], { lit: false }),
      mesh('Reflection receiver', 'cube', [0, side * 50, -76], [2.4, 1, 0.02], [0, 0.8, 0], { lit: false }),
      mesh('Foreground colour edge', 'cube', [55, side * 61.85, -20], [1.1, 0.3, 0.02], [4, 0, 0], { lit: false }),
      mesh('Water', 'cube', [0, side * -1, 0], [2, 0.02, 0.7], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false }),
    ];
  });
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_shallowColor: { r: 0, g: 0, b: 0, a: 1 }, u_deepColor: { r: 0, g: 0, b: 0, a: 1 },
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_density: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 1, u_reflectance: 0.2, u_edgeSoftness: 0,
      u_reflectSteps: 20, u_reflectGrowth: 1.25, u_causticStrength: 0, u_crestScatter: 0,
    },
  } };
  // The two rays hit the same green wall. Only the right ray's colour
  // footprints overlap the closer red panel at the edge of the receiver.
  // From underwater the glancing views exceed the critical angle and reflect all the light.
  const reflection = below ? 1 : (0.2 + 0.8 * 0.5 ** 5) * 0.9;
  const rgb = encodeLinear8([0, 0.8 * reflection, 0]);
  const row = below ? SIZE - 1 - 135 : 135;
  return { id, doc, files, colorSpace: 'linear', warm: true,
    expect: [64, 192].map(x => ({ x: x / (SIZE - 1), y: row / (SIZE - 1), rgb, tol: 4 })),
    about: below ? 'The underside of the water reflects its underwater receiver beyond the critical angle'
      : 'A reflection keeps the colour of its receiver beside a foreground depth edge' };
}

function underwaterReflectionFallback(mode = 'mirror') {
  const id = mode === 'mirror' ? 'oracle-water-underwater-reflection-fallback' : `oracle-water-far-surface-${mode}`;
  const window = mode === 'snell-window';
  const sea = [0.025, 0.2, 0.35];
  const shore = [0.55, 0.12, 0.04];
  const doc = scene(id, () => {
    const eye = camera({ clearFlags: 3, orthoSize: 48 });
    eye.components[0] = transform([0, -40, 40], axisAngle([1, 0, 0], window ? 70 : 30));
    return [eye, ambient(1),
      ...(window ? [mesh('Rock above the surface', 'cube', [0, 26, 17], [2, 0.4, 0.27], shore, { lit: false })] : []),
      ...[-1, 1].map((side, i) => mesh(mode === 'mirror' ? (i ? 'Screen reflection off' : 'Screen reflection on')
        : (i ? 'Ocean apron' : 'Tiled water'),
        'cube', [side * 48, 0, -140], [0.96, 0.01, 4.8], [1, 1, 1],
        { material: `/scenes/${id}-${i}.esmaterial`, opaque: false, castShadows: false })),
    ];
  });
  const color = { r: sea[0], g: sea[1], b: sea[2], a: 1 };
  const files = Object.fromEntries([0, 1].map(i => [`${id}-${i}.esmaterial`, {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_shallowColor: color, u_deepColor: color, u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0,
      u_detailStrength1: 0, u_density: 0, u_foamWidth: 0, u_foamCrest: 0,
      ...(mode === 'mirror' ? { u_mirror: 1 - i } : { u_mirror: 0, u_farSurface: i }),
      u_edgeSoftness: 0, u_causticStrength: 0,
    },
  }]));
  // At 60 degrees to the normal the surface reflects open water in full.
  // At 20 degrees it transmits about 98% of the rock's light.
  const rgb = encodeLinear8(sea.map((channel, i) => window ? 0.98 * shore[i] + 0.02 * channel + 0.02 : channel + 0.05));
  return { id, doc, files, colorSpace: 'linear', warm: true,
    ...(!window ? { uniform: true, count: [{ rgb, tol: 3, atLeast: Math.floor(SIZE * SIZE * 0.95) }] } : {}),
    expect: [0.25, 0.75].map(x => ({ x, y: 0.5, rgb, tol: 3 })),
    twins: { pairs: (window ? [0.15, 0.5, 0.85] : [0.5]).map(y => [0.25, y, 0.75, y]), tol: 2 },
    about: mode === 'mirror' ? 'With screen reflections disabled, a fully reflected underwater ray still sees the ambient-lit water'
      : window ? 'Rock above the water stays visible through both the tiled water and the ocean apron'
      : 'A totally reflected ray sees the same open water under the ocean apron as under the tiled water' };
}

function waterDepthlessBackdrop(sky = true) {
  const id = sky ? 'oracle-water-depthless-backdrop' : 'oracle-water-opaque-clear';
  const backdrop = `${id}-panel.esmaterial`;
  const colors = [[0.85, 0.23, 0.06], [0.06, 0.65, 0.77]];
  const sea = [0.025, 0.2, 0.35];
  const water = i => `${id}-${i}.esmaterial`;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 48 });
    view.components[0] = transform([0, -40, 40], axisAngle([1, 0, 0], 70));
    return [view, ambient(1),
      ...(sky ? [volume([{ type: 'skyAtmosphere', enabled: true, uniforms: { u_clouds: 0, u_stars: 0, u_moon: 0 } }])] : []),
      ...[-1, 1].flatMap((side, i) => [
        ...(sky ? [mesh(i ? 'Cyan painted backdrop' : 'Orange painted backdrop', 'cube', [side * 24, 26, 17],
          [0.35, 0.08, 0.36], colors[i], { lit: false, opaque: false, castShadows: false, material: `/scenes/${backdrop}` })] : []),
        mesh(i ? 'Ocean apron' : 'Tiled water', 'cube', [side * 48, 0, -140], [0.96, 0.01, 4.8],
          [1, 1, 1], { material: `/scenes/${water(i)}`, opaque: false, castShadows: false }),
      ]),
    ];
  });
  const files = sky ? { [backdrop]: {
    version: '1.0', type: 'material', shader: 'refraction-coverage-pane.esshader', blendMode: 9,
    depthTest: true, depthWrite: false, cull: 1, properties: {},
  } } : {};
  for (const i of [0, 1]) files[water(i)] = {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_shallowColor: { r: sea[0], g: sea[1], b: sea[2], a: 1 },
      u_deepColor: { r: sea[0], g: sea[1], b: sea[2], a: 1 },
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_density: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_reflectance: 0.02,
      u_edgeSoftness: 0, u_causticStrength: 0, u_farSurface: i,
    },
  };
  const expect = [0.25, 0.75].flatMap((x, i) => [
    { x, y: 0.16, rgb: [255, 255, 255], tol: 5 },
    { x, y: 0.5, rgb: sky ? encodeLinear8(colors[i].map((c, j) => 0.98 * c + 0.02 * sea[j] + 0.02)) : [255, 255, 255], tol: 5 },
  ]);
  // With no backdrops every pixel looks up through one of the two waters at the sky (with the waters hidden the frame is the black
  // clear): one colour is the answer, so it is declared.
  const uniform = sky ? {} : { uniform: true, count: [{ rgb: [255, 255, 255], tol: 5, atLeast: Math.floor(SIZE * SIZE * 0.95) }] };
  return { id, doc, files, colorSpace: 'linear', warm: true, expect, ...uniform,
    about: sky ? 'Opaque painted backdrops without depth stay visible from under the tiled water and its ocean apron'
      : 'The opaque camera clear does not replace the sky seen through either water surface',
  };
}

function waterPartialBackdrop() {
  const id = 'oracle-water-partial-backdrop';
  const { doc } = waterDepthlessBackdrop();
  doc.name = id;
  const expect = [];
  const sea = [0.025, 0.2, 0.35];
  const panels = doc.entities.flatMap(e => e.components)
    .filter(c => c.type === 'MeshRenderer' && c.data.material?.endsWith('-panel.esmaterial'));
  for (const [i, x] of [0.25, 0.75].entries()) {
    const panel = panels[i].data;
    panel.material = '/scenes/refraction-coverage-pane.esmaterial';
    const alpha = i === 0 ? 0.5 : 0.25;
    panel.color.a = alpha;
    // The panel covers part of the white sky. The surface transmits 98% of that composite.
    const through = [panel.color.r, panel.color.g, panel.color.b].map(c => c * alpha + (1 - alpha));
    expect.push({ x, y: 0.5, rgb: encodeLinear8(through.map((c, j) => 0.98 * c + 0.02 * sea[j] + 0.02)), tol: 5 },
      { x, y: 0.16, rgb: [255, 255, 255], tol: 5 });
  }
  return { id, doc, colorSpace: 'linear', warm: true, expect,
    about: 'Partial coverage over clear depth transmits both the panel and the sky through near water and the ocean apron' };
}

function waterOrthographicReflection(shift = 0) {
  const id = shift ? 'oracle-water-orthographic-reflection-shifted' : 'oracle-water-orthographic-reflection';
  const material = 'oracle-water-reflection-depth-edge.esmaterial';
  const bedColor = [0.025, 0.26, 0.62];
  const doc = scene(id, () => {
    const point = (x, y, z) => [x, y - shift / 2, z - shift * Math.sqrt(3) / 2];
    const view = camera({ clearFlags: 3 });
    view.components[0] = transform(point(0, 60, 60 * Math.sqrt(3)), axisAngle([1, 0, 0], -30));
    return [
      view,
      mesh('Lake bed', 'cube', point(0, -42, 0), [4, 0.04, 7], bedColor, { lit: false }),
      mesh('Shore wall', 'cube', point(0, 15, -26), [1.2, 0.2, 0.02], [0.8, 0, 0], { lit: false }),
      mesh('Water', 'cube', point(0, -1, 0), [3.6, 0.02, 3.4], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false }),
    ];
  });
  // The reflection crosses the center. The two rows near its lower edge
  // still see the wall and transmit the same share of the bed as unreflected water.
  const fresnel = 0.2 + 0.8 * 0.5 ** 5;
  const mirror = fresnel * 0.9;
  const bed = bedColor.map(channel => channel * (1 - fresnel));
  const reflected = bed.map((channel, index) => channel + (index === 0 ? 0.8 * mirror : 0));
  const expect = [
    [95, [0.8, 0, 0]], [123, reflected], [128, reflected], [131, reflected], [132, reflected], [139, bed],
  ].map(([row, color]) => ({ x: 0.5, y: row / (SIZE - 1), rgb: encodeLinear8(color), tol: 4 }));
  return { id, doc, colorSpace: 'linear', warm: true, expect,
    about: 'An orthographic shore reflection keeps the bed visible through the water, even when the scene translates along the view ray' };
}

function waterHDRGlint() {
  const id = 'oracle-water-hdr-glint';
  const tint = [1, 0.5, 0.25], compression = 4, threshold = 0.8;
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }),
    sun(sunAim(90, 0), 2400, tint),
    mesh('Dark bed', 'cube', [0, -35, 0], [2.2, 0.04, 2.2], [0.01, 0.035, 0.07], { lit: false }),
    ...['Detail water', 'Ocean apron'].map((name, i) =>
      mesh(name, 'cube', [i ? 50 : -50, -1, 0], [0.9, 0.02, 1.4], [1, 1, 1],
        { material: `/scenes/${id}-${i}.esmaterial`, opaque: false, castShadows: false })),
    volume([{ type: 'highlightCompression', enabled: true,
      uniforms: { u_threshold: threshold, u_intensity: compression } }]),
  ]);
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const files = Object.fromEntries([0, 1].map(i => [`${id}-${i}.esmaterial`, {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: { u_shallowColor: black, u_deepColor: black, u_farSurface: i, u_oceanWaves: 0,
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0,
      u_density: 0, u_refractionStrength: 0, u_foamWidth: 0, u_foamCrest: 0,
      u_mirror: 0, u_reflectance: 0.18, u_roughness: 0.115, u_edgeSoftness: 0, u_causticStrength: 0 },
  }]));
  const rgb = encodeLinear8(highlightCompression(tint.map(channel => srgbDecode(channel) * 65504), compression, threshold));
  return { id, doc, files, colorSpace: 'linear', warm: true, expect: [
    { x: 0.25, y: 0.5, rgb, tol: 4 },
    { x: 0.75, y: 0.5, rgb, tol: 4 },
    { x: 0.5, y: 0.5, rgb: encodeLinear8([0.01, 0.035, 0.07]), tol: 4 },
  ], about: 'A bright sun glint keeps its colour on both detail water and the ocean apron' };
}

function planetSeaDepth(offset = 0) {
  const id = offset ? 'oracle-planet-sea-offset-depth' : 'oracle-planet-sea-depth';
  const materialName = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera({ farPlane: 8192 }),
    ambient(0.8),
    mesh('Shallow bottom', 'cube', [-50, -2, 0], [1, 0.02, 2], [0.6, 0.32, 0.1], { lit: false }),
    mesh('Deeper bottom', 'cube', [25, -6, 0], [0.5, 0.02, 2], [0.6, 0.32, 0.1], { lit: false }),
    mesh('Sea surface', 'cube', [0, -1, 0], [3, 0.02, 3], [1, 1, 1],
      { material: `/scenes/${materialName}`, opaque: false, castShadows: false }),
  ]);
  // Translate the camera and geometry together. Orthographic depth encodes
  // signed world distances, so a large offset can expose lost precision.
  for (const entity of doc.entities) entity.components[0].data.position.y += offset;
  const files = {
    [materialName]: {
      version: '1.0', type: 'material', shader: 'builtin:planet-sea', blendMode: 0, depthTest: true, depthWrite: false, cull: 0,
      properties: { u_waveSteepness: 0, u_foam: 0, u_shallowDepth: 8 },
    },
  };
  // Reference pixels from the same material with a neutral colour pass keeping
  // scene depth available. The right edge sees open water with no opaque bottom.
  const expect = [
    [55, [102, 93, 67]], [100, [102, 93, 67]], [150, [98, 151, 161]], [177, [98, 151, 161]], [225, [87, 118, 136]],
  ].map(([x, rgb]) => ({ x: x / (SIZE - 1), y: 0.5, rgb, tol: 4 }));
  return { id, doc, files, colorSpace: 'gamma', warm: true, expect,
    about: offset ? 'Moving an orthographic scene away from the origin preserves the colors of its shallow and deep water'
      : 'Planet Sea uses scene depth on its own, with shallow, deeper, and open water in a gamma frame' };
}

function planetSeaSphericalBed(rebased) {
  const id = `oracle-planet-sea-spherical-bed${rebased ? '-rebased' : ''}`;
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 12, farPlane: 20000, clearFlags: 3 });
    eye.components[0].data.position = { x: 993, y: 1500, z: 0 };
    return [eye, ambient(0.8), entity('Ocean planet', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius: 990, cellSize: 80, detail: 0.25, provider: 'verify-flat-planet', collision: false,
      sea: true, seaLevel: 10, seaOpacity: 1, seaWaveSteepness: 0, seaShallowDepth: 100,
      seaColor: { r: 0.05, g: 0.3, b: 0.45, a: 1 },
      // Said rather than left to the defaults, which follow the project's world units.
      macroScale: 90, seaWaveLength: 30,
    } }]),
    mesh('Receiver beyond the sea', 'cube', [993, -165, -7], [0.25, 0.0002, 0.05], [0.65, 0.2, 0.09], { lit: false, castShadows: false }),
    mesh('Submerged shelf', 'cube', [993, -40, 7], [0.25, 0.0002, 0.05], [0.18, 0.49, 0.34], { lit: false, castShadows: false })];
  });
  if (rebased) for (const e of doc.entities) {
    const { position } = e.components[0].data;
    position.x += 1_000_000;
    position.y += 10_000;
    position.z -= 2_000_000;
  }
  // At X ≈ 993 the water ends at about Y = -118 on the far side of its radius-1000 sphere.
  // Only the submerged shelf can tint the water. Its depth is radial, about six units.
  return { id, doc, colorSpace: 'gamma', steps: 24, ...(rebased ? { originStep: 1000 } : {}),
    expect: [{ x: 0.5, y: 0.8, rgb: [68, 134, 133], tol: 5 }],
    twins: { pairs: [[0.5, 0.2, 0.5, 0.5]], tol: 2 },
    about: 'Planet Sea colours submerged receivers by radial depth and ignores geometry past the far side of the sea sphere' };
}

function parentedPlanetSea() {
  const id = 'oracle-parented-planet-sea-rebased';
  const doc = scene(id, () => {
    const x0 = 1000000000;
    const eye = camera({ orthoSize: 42, nearPlane: 0.1, farPlane: 160, clearFlags: 3 });
    eye.components[0].data.position = { x: x0, y: 70, z: 0 };
    const anchor = entity('World anchor', [transform([x0, 0, 0])]);
    const ground = { r: 0.78, g: 0.38, b: 0.1, a: 1 };
    const planets = [-20, 20].map((x, i) => entity(i ? 'Ocean planet' : 'Dry planet', [transform([x, 0, 0]), { type: 'Planet', data: {
      radius: 12, cellSize: 0.75, detail: 0.5, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
      layerColor0: ground, layerColor1: ground, layerColor2: ground, layerColor3: ground,
      sea: i === 1, seaLevel: 2, seaOpacity: 1, seaWaveSteepness: 0, seaShallowDepth: 1,
      seaColor: { r: 0.04, g: 0.32, b: 0.52, a: 1 },
    } }]));
    const markers = [-20, 20].map(x => mesh('Centre marker', 'cube', [x, 1, -22], [0.025, 0.02, 0.025], [1, 1, 1], { lit: false }));
    const attached = [...planets, ...markers];
    anchor.children = attached.map(item => item.id);
    for (const item of attached) item.parent = anchor.id;
    return [eye, ambient(1), anchor, ...attached];
  });
  const pixelX = x => 0.5 + x / 84;
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 40, stepWaitMs: 20, msaa: 1,
    expect: [
      { x: pixelX(-20), y: 0.5, rgb: [229, 167, 92], tol: 8 },
      { x: pixelX(20), y: 0.5, rgb: [73, 157, 192], tol: 8 },
      { x: pixelX(33), y: 0.5, rgb: [90, 163, 196], tol: 10 },
      { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 3 },
      ...[-20, 20].map(x => ({ x: pixelX(x), y: 0.5 - 22 / 84, rgb: [255, 255, 255], tol: 3 })),
    ], about: 'Separate parented planets retain their centres, including the ocean silhouette beyond the ground' };
}

function planetSeaNearShore() {
  const id = 'oracle-planet-sea-near-shore';
  const radius = 200_000, angle = 17.5 * Math.PI / 96;
  const ground = { r: 0.62, g: 0.24, b: 0.05, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 45, farPlane: 300, clearFlags: 3 });
    Object.assign(eye.components[0].data, {
      position: { x: -30, y: (radius + 70) * Math.cos(angle), z: (radius + 70) * Math.sin(angle) },
      rotation: axisAngle([1, 0, 0], angle * 180 / Math.PI - 90),
    });
    return [eye, ambient(0.82), entity('Ocean and sloping coast', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius, cellSize: 9, detail: 1, provider: 'verify-planet-horizon-slope', collision: false, macroVariation: 0,
      layerColor0: ground, layerColor1: ground, layerColor2: ground, layerColor3: ground,
      sea: true, seaLevel: 8, seaOpacity: 1, seaWaveSteepness: 0, seaShallowDepth: 2,
      seaColor: { r: 0.03, g: 0.32, b: 0.54, a: 1 },
    } }])];
  });
  const expect = [[32, [57, 143, 179], 5], [118, [74, 145, 177], 10], [192, [189, 124, 62], 5]]
    .map(([x, rgb, tol]) => ({ x: x / (SIZE - 1), y: 0.5, rgb, tol }));
  // Its sea and shore programs ran past 120 s twice on the CI runner's software rasteriser: checked where there is a GPU.
  return { id, doc, colorSpace: 'linear', warm: true, steps: 80, softwareGpu: false, expect,
    about: 'A large planet keeps water above submerged terrain between the original sphere rings' };
}

function planetSeaShallowCoast(perspective = false, split = false) {
  const id = split ? 'oracle-planet-sea-split-coast'
    : perspective ? 'oracle-planet-sea-perspective-coast' : 'oracle-planet-sea-shallow-coast';
  const radius = 12_000, angle = 17.5 * Math.PI / 96;
  const ground = { r: 0.62, g: 0.24, b: 0.05, a: 1 };
  const doc = scene(id, () => {
    const eyes = (split ? [angle, angle + 0.32] : [angle]).map((azimuth, index) => {
      const eye = camera(perspective ? { projectionType: 0, fov: 1.3, farPlane: 1600, clearFlags: 3 }
        : { orthoSize: 45, farPlane: 300, clearFlags: 3 });
      if (split) Object.assign(eye.components[1].data, { priority: index, viewport: { x: index * 0.5, y: 0, z: 0.5, w: 1 } });
      const altitude = perspective ? 50 : 55;
      Object.assign(eye.components[0].data, {
        position: { x: -5, y: (radius + altitude) * Math.cos(azimuth), z: (radius + altitude) * Math.sin(azimuth) },
        rotation: axisAngle([1, 0, 0], azimuth * 180 / Math.PI + (perspective ? 185.9 : -90)),
      });
      return eye;
    });
    return [...eyes, ambient(0.82), entity('Ocean and sloping coast', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius, cellSize: 2, detail: 1, provider: 'verify-planet-shallow-coast', collision: false, macroVariation: 0,
      layerColor0: ground, layerColor1: ground, layerColor2: ground, layerColor3: ground,
      sea: true, seaLevel: 8, seaOpacity: 1, seaWaveSteepness: 0, seaShallowDepth: 2,
      seaColor: { r: 0.03, g: 0.32, b: 0.54, a: 1 },
    } }])];
  });
  const pixels = split ? [
    [19, 55, [160, 188, 197], 12], [96, 125, [191, 128, 73], 8],
    [192, 125, [160, 189, 199], 12], [221, 235, [191, 128, 73], 8],
  ] : perspective ? [
    [35, 55, [159, 187, 197], 14], [40, 182, [161, 190, 201], 14],
    [190, 25, [191, 128, 73], 8],
  ] : [
    [32, 127, [85, 147, 176], 8], [86, 115, [113, 152, 169], 14],
    [192, 127, [189, 124, 62], 5],
  ];
  const expect = pixels.map(([x, y, rgb, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol }));
  // A cold software GPU links the planet sea's programs past the default watchdog.
  return { id, doc, colorSpace: 'linear', warm: true, steps: 80, expect,
    about: split ? 'Two cameras see shallow water above each of their coasts in the same frame'
      : perspective ? 'The denser sea surface follows an oblique perspective view over shallow terrain'
      : 'A shallow coast retains water over the submerged slope even on a smaller planet' };
}

function planetSeaDistantFoam() {
  const id = 'oracle-planet-sea-distant-foam';
  const radius = 5000;
  const ground = { r: 0.19, g: 0.13, b: 0.075, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 48, farPlane: 220, clearFlags: 3 });
    eye.components[0].data.position.y = radius + 90;
    return [eye, ambient(0.82),
      entity('Shallow ocean', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius, cellSize: 2, detail: 1, provider: 'verify-flat-planet', collision: false, macroVariation: 0,
        layerColor0: ground, layerColor1: ground, layerColor2: ground, layerColor3: ground,
        sea: true, seaLevel: 0.25, seaOpacity: 1, seaWaveSteepness: 0, seaWaveLength: 0.1, seaShallowDepth: 4,
        seaColor: { r: 0.03, g: 0.22, b: 0.46, a: 1 },
      } }]),
      mesh('Land above the sea', 'cube', [35, radius + 0.85, 0], [0.45, 0.008, 0.98],
        [0.58, 0.25, 0.08], { lit: false, castShadows: false }),
    ];
  });
  // These neighbours see the same shallow bed, but span different phases of a
  // foam crest shorter than one pixel. They should reflect the mean coverage.
  const pairs = [[70, 66, 71, 66], [84, 112, 85, 112], [92, 144, 93, 144], [103, 194, 104, 194]]
    .map(pair => pair.map(pixel => pixel / (SIZE - 1)));
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 46, stepWaitMs: 10,
    expect: [
      { x: 84 / (SIZE - 1), y: 112 / (SIZE - 1), rgb: [117, 144, 150], tol: 5 },
      { x: 103 / (SIZE - 1), y: 194 / (SIZE - 1), rgb: [117, 144, 150], tol: 5 },
      { x: 0.88, y: 0.5, rgb: encodeLinear8([0.58, 0.25, 0.08]), tol: 5 },
    ],
    twins: { pairs, tol: 4 },
    about: 'Unresolved foam crests average to their coverage on a distant shallow sea' };
}

function planetSeaShortWaves() {
  const id = 'oracle-planet-sea-short-waves';
  const radius = 2 ** 22, seaLevel = 192, angle = Math.PI / 5;
  const up = [0, Math.cos(angle), Math.sin(angle)];
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 1.1, nearPlane: 0.1, farPlane: 180, clearFlags: 3 });
    eye.components[0] = transform(up.map(v => v * 18), axisAngle([1, 0, 0], angle * 180 / Math.PI - 90));
    return [eye, ambient(0.18), sun(sunAim(28, 47), 1.4),
      entity('Ocean planet', [transform(up.map(v => -(radius + seaLevel) * v)), { type: 'Planet', data: {
        radius, seaLevel, sea: true, seaOpacity: 1, seaWaveLength: 0.38, seaWaveSteepness: 1.3,
        seaShallowDepth: 0.01, cellSize: 2, detail: 0.6, collision: false,
        provider: 'verify-planet-horizon-slope', macroVariation: 0,
      } }])];
  });
  // If the phase is rounded at the scale of the sphere, the crest normals and
  // their derivatives jump in blocks. The small sun glints disappear.
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 96,
    count: [{ rgb: [255, 255, 255], tol: 44, atLeast: 400 }],
    about: 'Short waves on a large planet keep their surface detail at close range' };
}

function planetSeaGlint(betweenPixels, orthographic = false) {
  const id = `oracle-planet-sea-glint-${orthographic ? 'orthographic' : betweenPixels ? 'between-pixels' : 'on-pixel'}`;
  const size = 128, fov = 150, radius = 100_000, seaLevel = 80, height = radius + seaLevel + 120;
  const waterRadius = radius + seaLevel, intensity = orthographic ? 0.025 : 0.06;
  const orthoSize = waterRadius * 0.85;
  const step = 2 * (orthographic ? orthoSize / waterRadius : Math.tan(fov * Math.PI / 360)) / size;
  const offset = step / 2;
  const at = (x, z) => {
    const view = orthographic ? [0, 1, 0] : norm([-x, 1, -z]);
    const distance = orthographic ? 0 : height * view[1] - Math.sqrt(waterRadius ** 2 - height ** 2 * (1 - view[1] ** 2));
    const normal = orthographic ? [x, Math.sqrt(1 - x * x - z * z), z]
      : norm([-distance * view[0], height - distance * view[1], -distance * view[2]]);
    const reflection = normal.map((n, i) => 2 * dot(normal, view) * n - view[i]);
    return { view, normal, reflection };
  };
  const { view, normal, reflection } = at(offset, offset);
  const target = betweenPixels ? [0, 1, 0] : reflection;
  const aim = sunAim(Math.asin(target[1]) * 180 / Math.PI, Math.atan2(target[0], target[2]) * 180 / Math.PI);
  const doc = scene(id, () => {
    const eye = camera({ projectionType: orthographic ? 1 : 0, orthoSize, fov, farPlane: 300_000 });
    eye.components[0].data.position.y = height;
    return [eye, sun(aim, intensity), entity('Ocean planet', [
      transform([0, 0, 0]),
      { type: 'Planet', data: {
        radius, cellSize: 2000, detail: 0.25, provider: 'verify-flat-planet', collision: false,
        sea: true, seaLevel, seaOpacity: 1, seaWaveSteepness: 0, seaShallowDepth: 0.01,
        seaColor: { r: 0, g: 0, b: 0, a: 1 },
      } },
    ])];
  });
  const footprint = [at(offset + step, offset).reflection, at(offset, offset - step).reflection]
    .reduce((sum, direction) => sum + direction.reduce((d, axis, i) => d + (axis - reflection[i]) ** 2, 0), 0);
  const alphaSquared = 0.1 ** 4 + 0.125 * footprint;
  const L = aim.toLight, H = norm(L.map((v, i) => v + view[i]));
  const noL = dot(normal, L), noV = dot(normal, view), noH = dot(normal, H);
  const d = noH ** 2 * (alphaSquared - 1) + 1;
  const smith = 0.5 / (noL * Math.sqrt(noV ** 2 * (1 - alphaSquared) + alphaSquared)
    + noV * Math.sqrt(noL ** 2 * (1 - alphaSquared) + alphaSquared));
  const fresnel = 0.04 + 0.96 * (1 - dot(view, H)) ** 5;
  const light = intensity * noL * alphaSquared / d ** 2 * smith * fresnel * 0.5;
  // A peak between four pixels is drawn the same on all four by a GPU (109 each, WebGL2 and WebGPU alike). A software rasteriser
  // draws it off-centre, 116 in one row and 124 in the next, and still does with the pixel footprint taken out of the filter: what
  // it shows is where its rasteriser puts the pixels, not the filter. Metal checks it.
  return { id, doc, size, colorSpace: 'linear', warm: true, steps: 24, ...(betweenPixels && !orthographic ? { softwareGpu: false } : {}),
    expect: [{ x: 0.5, y: 0.5, rgb: encodeLinear8([light, light, light]), tol: 7 }],
    about: orthographic ? 'A curved sea filters highlights even when the viewing direction is constant'
      : 'The planetary ocean filters the sun highlight across both view direction and surface slope' };
}

function planetSeaTerminator() {
  const id = 'oracle-planet-sea-terminator';
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 340, farPlane: 12000 });
    eye.components[0].data.position.y = 6000;
    return [eye, ambient(0.18), sun(sunAim(0, 90), 2.0, [1, 0.8, 0.55], { meshShadows: false }),
      entity('Ocean planet', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius: 4000, cellSize: 100, detail: 0.25, provider: 'verify-flat-planet', collision: false,
        sea: true, seaLevel: 120, seaOpacity: 1, seaWaveLength: 130, seaWaveSteepness: 1.2, seaShallowDepth: 0.01,
        seaColor: { r: 0.035, g: 0.24, b: 0.38, a: 1 },
      } }])];
  });
  // The wave at the first sample faces the light, but the sun is below its radial horizon.
  const expect = [[72, 75, [25, 60, 75]], [193, 70, [51, 106, 104]], [207, 128, [49, 101, 101]]]
    .map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 5 }));
  return { id, doc, colorSpace: 'linear', steps: 24, warm: true, expect,
    about: 'The radial horizon occludes direct sunlight on the night side of a spherical sea while wave normals retain daylight detail' };
}

function planetSeaGrazingWaves() {
  const id = 'oracle-planet-sea-grazing-waves';
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 512, farPlane: 20000, clearFlags: 3 });
    eye.components[0].data.position = { x: 3970, y: 6000, z: 0 };
    return [eye, ambient(0.06), sun(sunAim(27, 55), 1.15, [1, 0.93, 0.83], { meshShadows: false }),
      entity('Ocean planet', [transform([0, 0, 0]), { type: 'Planet', data: {
        radius: 4000, cellSize: 100, detail: 0.25, provider: 'verify-flat-planet', collision: false,
        sea: true, seaLevel: 120, seaOpacity: 1, seaWaveLength: 30, seaWaveSteepness: 1.2, seaShallowDepth: 0.01,
        seaColor: { r: 0.035, g: 0.24, b: 0.38, a: 1 },
      } }]),
      volume([{ type: 'skyAtmosphere', enabled: true, uniforms: { u_clouds: 0, u_stars: 0, u_moon: 0, u_haze: 0.5 } }])];
  });
  // A pixel on this strip spans about 25 to 30 metres in depth but only four across the view.
  // The long train changes slowly along the view, so its crests and troughs remain visible.
  const expect = [[150, 76, [52, 100, 110]], [141, 105, [58, 124, 136]], [152, 103, [54, 108, 119]]]
    .map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 4 }));
  return { id, doc, colorSpace: 'linear', steps: 24, warm: true, expect,
    about: 'Planet Sea keeps the wave trains resolved across a grazing pixel footprint' };
}

function planetSeaSnowCover() {
  const id = 'oracle-planet-sea-snow-cover';
  const material = `${id}.esmaterial`;
  const doc = scene(id, () => [
    camera(),
    mesh('Opaque sea', 'cube', [-50, 0, 0], [0.96, 0.02, 2], [0, 0, 0], { material: `/scenes/${material}` }),
    mesh('Dry ground', 'cube', [50, 0, 0], [0.96, 0.02, 2], [0, 0, 0], { lit: false }),
    volume([{
      type: 'snowCover', enabled: true,
      uniforms: { u_amount: 1, u_slopeLimit: 0.3, u_snowLineBand: 0 },
      colors: { u_snowColor: { r: 1, g: 1, b: 1, a: 1 } },
    }]),
  ]);
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:planet-sea', blendMode: 9, depthTest: true, depthWrite: true, cull: 0,
    properties: { u_seaColor: { r: 0, g: 0, b: 0, a: 1 }, u_seaOpacity: 1, u_waveSteepness: 0, u_foam: 0 },
  } };
  return { id, doc, files, colorSpace: 'linear', warm: true,
    expect: [
      { x: 0.25, y: 0.5, rgb: [0, 0, 0], tol: 3 },
      { x: 0.75, y: 0.5, rgb: encodeLinear8([0.32, 0.32, 0.32]), tol: 5 },
    ],
    about: 'The snow effect covers dry ground and recognises opaque Planet Sea as water' };
}

function transparentPlanetSea(snow, foreground = false) {
  const id = foreground ? 'oracle-planet-sea-transparent-foreground'
    : snow ? 'oracle-planet-sea-transparent-snow' : 'oracle-planet-sea-transparent-colour';
  const doc = scene(id, () => [
    camera({ orthoSize: 150, farPlane: 600, clearFlags: 3 }),
    ambient(0.6),
    entity('Planet with transparent sea', [transform([0, 0, 0]), { type: 'Planet', data: {
      radius: 100, cellSize: 4, detail: 0.25, provider: 'verify-flat-planet', collision: false,
      sea: true, seaLevel: 8, seaOpacity: 0.45, seaShallowDepth: 8, seaWaveSteepness: 0,
    } }]),
    mesh('Shallow orange bed', 'cube', [0, 103, 0], [0.4, 0.02, 1], [0.8, 0.26, 0.05], { lit: false }),
    mesh('Dry ground', 'cube', [127, 0, 0], [0.24, 0.02, 1], [0, 0, 0], { lit: false }),
    ...(foreground ? [mesh('Half-covered foreground', 'cube', [0, 200, 0], [0.6, 0.01, 1], [0, 1, 0], {
      lit: false, opaque: false, material: '/scenes/refraction-coverage-pane.esmaterial',
      color: { r: 0, g: 1, b: 0, a: 0.5 },
    })] : []),
    volume([
      { type: 'verifySky', enabled: true, uniforms: {} },
      ...(snow ? [{ type: 'snowCover', enabled: true,
        uniforms: { u_amount: 1, u_slopeLimit: 0.3, u_snowLineBand: 0 },
        colors: { u_snowColor: { r: 1, g: 1, b: 1, a: 1 } },
      }] : []),
    ]),
  ]);
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 24,
    expect: [
      { x: 0.5, y: 0.5, rgb: foreground ? [142, 207, 75] : [194, 137, 105], tol: 5 },
      { x: 0.845, y: 0.5, rgb: [172, 118, 117], tol: 5 },
      { x: 0.925, y: 0.5, rgb: snow ? encodeLinear8([0.32, 0.32, 0.32]) : [0, 0, 0], tol: 5 },
    ],
    about: foreground ? 'The transparent foreground blends once over the sea while the post-process sees water'
      : snow ? 'The default translucent sea leaves the visible bed snow-free while dry ground takes snow'
      : 'The default translucent sea keeps the shallow bed and the sky behind the horizon edge visible' };
}

function waterDepthAtEdge(planet = true) {
  const id = planet ? 'oracle-planet-sea-depth-edge' : 'oracle-water-refraction-edge';
  const width = 1024;
  const { doc, files, expect } = planetSeaDepth();
  doc.name = id;
  const [, light, shallow, deeper, sea] = doc.entities;
  const control = structuredClone(shallow);
  control.id = doc.entities.length;
  control.name = 'Shallow control';
  Object.assign(control.components[0].data, { position: { x: -350, y: -2, z: 0 }, scale: { x: 0.12, y: 0.02, z: 2 } });
  doc.entities.push(control);
  // The first pixel's centre is just inside this bed. The second pixel sees open water.
  Object.assign(shallow.components[0].data, { position: { x: -399.61, y: -2, z: 0 }, scale: { x: 0.0075, y: 0.02, z: 2 } });
  deeper.visible = false;
  sea.components[0].data.scale.x = 9;
  if (!planet) {
    light.components[1].data.enabled = false;
    const material = `${id}_m0.esmaterial`;
    sea.components[1].data.material = `/scenes/${material}`;
    // With shaders uncached, this fixture can exceed WebGL2's usual 45 s watchdog.
    return { id, doc, colorSpace: 'linear', width, warm: true, watchdogMs: 120_000, files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: false, cull: 0,
      properties: { u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
        u_density: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_reflectance: 0.02, u_edgeSoftness: 0 },
    } }, twins: { pairs: [[0, 0.5, 64 / (width - 1), 0.5]], tol: 2 },
    expect: [[1, [0, 0, 0]], [64, encodeLinear8([0.6 * 0.98, 0.32 * 0.98, 0.1 * 0.98])]].map(([x, rgb]) => ({
      x: x / (width - 1), y: 0.5, rgb, tol: 4,
    })), about: 'Undistorted water reads scene colour and depth from the edge pixel' };
  }
  return { id, doc, colorSpace: 'gamma', width, warm: true, expect: [
    [0, expect[0].rgb], [1, expect[4].rgb], [64, expect[0].rgb],
  ].map(([x, rgb]) => ({ x: x / (width - 1), y: 0.5, rgb, tol: 4 })),
  about: 'The planet sea measures the bottom from the same pixel at the edge of a wide frame' };
}

function planetSeaForegroundFoam() {
  const id = 'oracle-planet-sea-foreground-foam';
  const material = `${id}.esmaterial`;
  const edgeX = 100 / SIZE;
  const doc = scene(id, () => [
    camera({ orthoSize: 100, clearFlags: 3 }),
    ambient(0.8),
    mesh('Foreground shelf above water', 'cube', [edgeX - 40, 20, 0], [0.8, 0.02, 1.25], [0.9, 0.13, 0.02], { lit: false }),
    mesh('Sea surface', 'cube', [0, 0, 0], [2.02, 0.002, 2.02], [1, 1, 1], {
      material: `/scenes/${material}`, opaque: false, castShadows: false,
    }),
  ]);
  // The open sea in u_seaColor's own colour: taken again once a colour written as a list was read (it had been the default).
  const shelf = [243, 101, 39], sea = [155, 174, 197];
  const edge = encodeLinear8(shelf.map((v, i) => 0.5 * (srgbDecode(v / 255) + srgbDecode(sea[i] / 255))));
  const expect = [[127, shelf], [128, edge], [129, sea]].map(([x, rgb]) => ({
    x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb, tol: 4,
  }));
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, expect, files: { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:planet-sea', blendMode: 0, depthTest: true, depthWrite: false, cull: 0,
    properties: { u_seaColor: [0.025, 0.22, 0.5, 1], u_seaOpacity: 1, u_waveSteepness: 0, u_shallowDepth: 4, u_foam: 1 },
  } }, about: 'A nearer opaque depth sample on a multisampled edge cannot seed shore foam in the uncovered sea samples' };
}

function waterForegroundReceiver() {
  const id = 'oracle-water-foreground-receiver';
  const { doc } = planetSeaForegroundFoam();
  doc.name = id;
  const material = `${id}.esmaterial`;
  doc.entities[3].components[1].data.material = `/scenes/${material}`;
  const bed = mesh('Green bottom below the water', 'cube', [0, -18, 0], [2.05, 0.02, 2.05], [0.09, 0.48, 0.25], { lit: false });
  doc.entities.push({ ...bed, id: doc.entities.length });
  const shelf = [243, 101, 39], water = [91, 185, 140];
  const edge = encodeLinear8(shelf.map((v, i) => 0.5 * (srgbDecode(v / 255) + srgbDecode(water[i] / 255))));
  const expect = [[127, shelf], [128, edge], [129, water]].map(([x, rgb]) => ({
    x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb, tol: 4,
  }));
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, expect, files: { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: false, cull: 0,
    properties: { u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_refractionStrength: 0,
      u_density: 0, u_foamWidth: 2, u_foamCrest: 0, u_mirror: 0, u_reflectance: 0.02, u_edgeSoftness: 1 },
  } }, about: 'Water uses a submerged receiver instead of a foreground sample that owns the resolved depth at a multisampled edge' };
}

function planetSeaDistantBed() {
  const id = 'oracle-planet-sea-distant-bed';
  const material = `${id}.esmaterial`;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 60, nearPlane: 1e6, farPlane: 2e8 }),
    ambient(0.8),
    mesh('Distant bed', 'cube', [-3e7, -9e7, 0], [6e5, 20, 12e5], [0.6, 0.32, 0.1], { lit: false }),
    mesh('Sea surface', 'cube', [0, -8e7, 0], [12e5, 20, 12e5], [1, 1, 1],
      { material: `/scenes/${material}`, opaque: false, castShadows: false }),
  ]);
  doc.entities[0].components[0].data.position.y = 0;
  // The opaque bed at the left is too deep to affect the sea's surface colour.
  // Compare it with open water on the same surface and with the deep-water colour.
  return { id, doc, colorSpace: 'gamma', warm: true, files: { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:planet-sea', blendMode: 0, depthTest: true, depthWrite: false, cull: 0,
    properties: { u_waveSteepness: 0, u_foam: 0, u_shallowDepth: 8 },
  } }, expect: [0.25, 0.75].map(x => ({ x, y: 0.5, rgb: [87, 118, 136], tol: 4 })),
  twins: { pairs: [[0.25, 0.5, 0.75, 0.5]], tol: 2 },
  // The sea fills the view, so the frame is one colour by design.
  uniform: true, count: [{ rgb: [87, 118, 136], tol: 4, atLeast: SIZE * SIZE }],
  about: 'A distant deep bed keeps the same surface colour as open water when the copied distance exceeds 67 million units' };
}

function waterfallOnRebasedTerrain() {
  const id = 'oracle-waterfall-parented-rebased';
  const distantX = 10_000_000_000;
  const angle = Math.PI / 12;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 450, nearPlane: 10, farPlane: 4000 });
    view.components[0] = transform([distantX, 360, -1000], { x: 0, y: Math.cos(angle / 2), z: Math.sin(angle / 2), w: 0 });
    const root = entity('World anchor', [transform([distantX, 0, 0])]);
    const grass = { r: 0.19, g: 0.42, b: 0.22, a: 1 };
    const ledge = entity('Landing shelf', [transform([-250, 70, 0]), { type: 'Terrain', data: {
      sizeX: 240, sizeZ: 300, height: 0, cellSize: 12.5, collision: false,
      layerColor0: grass, layerColor1: grass, layerColor2: grass, layerColor3: grass,
    } }]);
    const fall = entity('Waterfall', [transform([-250, 260, 0]), { type: 'Waterfall', data: {
      width: 75, speed: 70, flare: 0.38, sheets: 1, sheetGap: 0, maxDrop: 400, rows: 48, across: 6,
    } }]);
    const marker = mesh('Waterfall foot marker', 'cube', [0, 0, 0], [0.18, 0.18, 0.18], [1, 1, 0], { lit: false });
    marker.components.push({ type: 'WaterfallAnchor', data: { at: 1, lift: 24 } });
    for (const item of [ledge, fall]) item.parent = root.id;
    root.children = [ledge.id, fall.id];
    marker.parent = fall.id;
    fall.children = [marker.id];
    return [view, ambient(1), root, ledge, fall, marker];
  });
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true, msaa: 1, steps: 48, stepWaitMs: 20,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: [
      { x: 7 / 9, y: 0.51, rgb: [255, 255, 0], tol: 4 },
      { x: 7 / 9, y: 0.74, rgb: [0, 0, 0], tol: 4 },
    ], about: 'A parented waterfall and its foot anchor meet the same rebased terrain shelf as the renderer' };
}

function rebasedLakeShore() {
  const id = 'oracle-water-rebased-lake-shore';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 6, nearPlane: 1, farPlane: 400 });
    view.components[0].data.position = { x: 100_000_000, y: 12, z: 0 };
    const root = entity('World anchor', [transform([100_000_000, 0, 0])]);
    const zone = entity('Zone', [transform([1.25, 0, 0]), { type: 'WaterZone', data: {
      sizeX: 16, sizeZ: 16, resolution: 128, tileSize: 2, extentInTiles: { x: 4, y: 4 }, surf: 0, ripples: 0, farDistance: false,
    } }]);
    const pools = [-2.5, 2.5].flatMap((x, i) => [
      mesh('Sand bed', 'cube', [x, -160, 0], [0.029, 0.004, 0.061], [0.38, 0.24, 0.08], { lit: false }),
      entity('Shallow lake', [transform([x, 0, 0]), { type: 'WaterBody', data: {
        form: 1, sizeX: 1.6, sizeZ: 5, waveHeight: 0, shoreWidth: 0.25, affectsTerrain: false,
        surfaceLook: 1, waterColor: i ? { r: 0.08, g: 0.42, b: 0.36, a: 1 } : { r: 0.08, g: 0.28, b: 0.55, a: 1 },
      } }]),
    ]);
    for (const item of [zone, ...pools]) item.parent = root.id;
    root.children = [zone, ...pools].map(item => item.id);
    return [view, ambient(1), root, zone, ...pools];
  });
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true, msaa: 1, steps: 36, stepWaitMs: 20,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: [
      { x: 7 / 24, y: 0.5, rgb: [119, 137, 110], tol: 8 },
      { x: 17 / 24, y: 0.5, rgb: [119, 140, 102], tol: 8 },
      { x: 0.24, y: 0.5, rgb: [151, 163, 148], tol: 12 },
      { x: 0.19, y: 0.5, rgb: [166, 134, 80], tol: 5 },
      { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 4 },
    ],
    about: 'Two small distant shorelines keep their distinct shapes and colors within one baked field' };
}

function raisedLakeSurfaces() {
  const id = 'oracle-water-raised-lake-surfaces';
  const height = 100_000_000;
  const material = id + '.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 6, nearPlane: 1, farPlane: 300 });
    view.components[0] = transform([0, height + 8, 12], axisAngle([1, 0, 0], -30));
    const root = entity('World anchor', [transform([0, height, 0])]);
    const zone = entity('Zone', [transform([0, 0, 0]), { type: 'WaterZone', data: {
      sizeX: 16, sizeZ: 16, resolution: 128, tileSize: 2, extentInTiles: { x: 4, y: 4 },
      surf: 0, ripples: 0, farDistance: false, material: `/scenes/${material}`,
    } }]);
    const floor = mesh('Sand bed', 'cube', [0, -70.25, -90], [0.13, 0.005, 1.6], [0.54, 0.31, 0.10], { lit: false });
    const bar = mesh('Sandbar across both lakes', 'cube', [0, 1.75, 0], [0.12, 0.005, 0.018], [0.68, 0.38, 0.12], { lit: false });
    const lakes = [-2.7, 2.7].map((x, i) => entity(i ? 'Higher lake' : 'Lower lake', [
      transform([x, i ? 3.25 : 1.25, 0]),
      { type: 'WaterBody', data: {
        form: 1, sizeX: 3.2, sizeZ: 4.8, waveHeight: 0, shoreWidth: 0.25, affectsTerrain: false,
        surfaceLook: 1, waterColor: { r: 0.08, g: 0.38, b: 0.55, a: 1 },
      } },
    ]));
    const children = [zone, floor, bar, ...lakes];
    for (const child of children) child.parent = root.id;
    root.children = children.map(child => child.id);
    return [view, ambient(1), root, ...children];
  });
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_density: 0.4, u_refractionStrength: 0, u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0,
      u_detailStrength0: 0, u_detailStrength1: 0, u_reflectance: 0, u_causticStrength: 0,
    },
  } };
  return { id, doc, files, colorSpace: 'linear', originStep: 128, warm: true, msaa: 1, steps: 36, stepWaitMs: 20,
    quality: { mode: 'off', asyncShaderCompile: false }, expect: [
      // Above the sandbar only the higher lake is in view; below it only the lower lake remains.
      { x: 70 / 255, y: 75 / 255, rgb: [194, 151, 89], tol: 3 },
      { x: 184 / 255, y: 75 / 255, rgb: [59, 90, 122], tol: 19 },
      { x: 70 / 255, y: 142 / 255, rgb: [59, 90, 122], tol: 19 },
      { x: 184 / 255, y: 142 / 255, rgb: [194, 151, 89], tol: 3 },
    ],
    about: 'Two lakes retain their height difference and their occlusion by a sandbar at a large altitude' };
}

function raisedWaveCaustics() {
  const id = 'oracle-water-raised-wave-caustics';
  const altitude = 100_000_000, material = id + '.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 6, nearPlane: 0.1, farPlane: 100, clearFlags: 3 });
    view.components[0].data.position.y = altitude + 8;
    const anchor = entity('World anchor', [transform([0, altitude, 0])]);
    const bed = mesh('Caustic receiver', 'cube', [0, 1.75, 0], [0.15, 0.005, 0.15], [0.35, 0.37, 0.42]);
    const zone = entity('Water zone', [transform([0, 0, 0]), { type: 'WaterZone', data: {
      sizeX: 24, sizeZ: 24, resolution: 64, tileSize: 2, extentInTiles: { x: 6, y: 6 },
      tessellationFactor: 4, waveLength: 8, waveSpeed: 0, waveChop: 0, surf: 0, ripples: 0,
      farDistance: false, material: '/scenes/' + material,
    } }]);
    const water = entity('Water surface', [transform([0, 3.75, 0]), {
      type: 'WaterBody', data: { form: 0, waveHeight: 0.8, shoreWidth: 0 },
    }]);
    for (const child of [bed, zone, water]) child.parent = anchor.id;
    anchor.children = [bed.id, zone.id, water.id];
    return [view, anchor, bed, zone, water, ambient(0.12), sun(sunAim(78, 30), 0.55)];
  });
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0,
    depthTest: true, depthWrite: true, cull: 0, properties: {
      u_causticStrength: 3, u_density: 0.02, u_reflectance: 0, u_refractionStrength: 0,
      u_detailStrength0: 0, u_detailStrength1: 0, u_foamWidth: 0, u_foamCrest: 0,
    },
  } };
  return { id, doc, files, colorSpace: 'linear', originStep: 128, warm: true, steps: 36, stepWaitMs: 20, msaa: 1,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: {
      // The Mobile lighting level draws one cascade, no cloud shadow and no caustics: this tests what Direct draws.
      lighting: 'direct',
      waterCaustics: true, waterCausticFieldSize: 64, waterDisplacement: true,
    } } }, expect: [
      // The fixture freezes the wave phase; the same crests focus light on the same parts of the bed at either altitude.
      { x: 70 / 255, y: 105 / 255, rgb: [181, 185, 196], tol: 10 },
      { x: 96 / 255, y: 106 / 255, rgb: [158, 162, 172], tol: 10 },
      { x: 170 / 255, y: 35 / 255, rgb: [158, 162, 171], tol: 10 },
    ],
    about: 'Baked wave caustics still focus on a shallow bed when the water is far above the world origin' };
}

function distantCausticShore(wind = false) {
  const id = wind ? 'oracle-water-distant-wind-ripples' : 'oracle-water-distant-caustic-shore';
  // Use a translation aligned to the optical texel grid as well as the render-origin grid.
  const at = 100_000_128, material = id + '.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 5, nearPlane: 0.1, farPlane: 60, clearFlags: 3 });
    view.components[0].data.position = { x: at, y: 8, z: 0 };
    const anchor = entity('World anchor', [transform([at, 0, 0])]);
    const bed = mesh('Bed', 'cube', [0, -0.25, 0], [0.13, 0.005, 0.13], [0.45, 0.48, 0.52]);
    const stone = mesh('Suspended stone', 'cube', [-1.4, 1.8, 0], [0.012, 0.006, 0.027],
      [0.4, 0.28, 0.18], { castShadows: false });
    const zone = entity('Water zone', [transform([1.1, 0, 0]), { type: 'WaterZone', data: {
      sizeX: 16, sizeZ: 16, resolution: 128, tileSize: 2, extentInTiles: { x: 4, y: 4 },
      waveLength: 4, waveSpeed: 0, surf: 0, ripples: 0, farDistance: false, material: '/scenes/' + material,
    } }]);
    const lake = entity('Lake', [transform([0.35, 3.25, 0]), {
      type: 'WaterBody', data: { form: 1, sizeX: 4.8, sizeZ: 8, waveHeight: 0, shoreWidth: 0, affectsTerrain: false },
    }]);
    for (const child of [bed, stone, zone, lake]) child.parent = anchor.id;
    anchor.children = [bed.id, stone.id, zone.id, lake.id];
    return [view, anchor, bed, stone, zone, lake, ambient(0.14), sun(sunAim(38, 270), 0.8)];
  });
  const files = { [material]: {
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0,
    depthTest: true, depthWrite: true, cull: 0, properties: {
      u_causticStrength: 3, u_density: 0, u_reflectance: 0, u_refractionStrength: 0,
      // The wind variant uses three different repeat lengths that divide the scene translation.
      ...(wind ? { u_rippleStrength: 0.3, u_rippleLength: 2, u_rippleTile: 2, u_rippleFineSize: 0.5,
        u_rippleWideSize: 2, u_rippleGusts: 0 } : { u_rippleStrength: 0 }),
      u_detailStrength0: 0, u_detailStrength1: 0, u_foamWidth: 0, u_foamCrest: 0,
    },
  } };
  // The wind case also offsets the render origin from the scene translation, giving the layers nonzero phases.
  return { id, doc, files, colorSpace: 'linear', originStep: wind ? 127 : 128, warm: true, steps: 36, stepWaitMs: 20, msaa: 1,
    ...(wind ? {
      watchdogMs: 120_000,
      // At this glint GPUs resolve different intensities, each the same before and after rebasing: WebGL2 through D3D11 198, WebGL2
      // through SwiftShader 215 and WebGPU 216. Not the backend: the GPU under it.
      webgpuExpect: [{ x: 142 / 255, y: 204 / 255, rgb: [207, 213, 220], tol: 16 }],
      webglExpect: [{ x: 142 / 255, y: 204 / 255, rgb: [207, 213, 220], tol: 16 }],
    } : {}),
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: {
      // The Mobile lighting level draws one cascade, no cloud shadow and no caustics: this tests what Direct draws.
      lighting: 'direct',
      waterCaustics: true, waterCausticFieldSize: 64, waterDisplacement: true,
    } } }, expect: wind ? [
      { x: 154 / 255, y: 69 / 255, rgb: [191, 196, 203], tol: 16 },
      { x: 170 / 255, y: 90 / 255, rgb: [148, 152, 158], tol: 16 },
      { x: 170 / 255, y: 190 / 255, rgb: [202, 208, 215], tol: 16 },
    ] : [
      // Dry bed, dark water-side bank, and the edges of the narrow shadow cast by the suspended stone.
      { x: 64 / 255, y: 67 / 255, rgb: [146, 151, 156], tol: 7 },
      { x: 93 / 255, y: 58 / 255, rgb: [72, 74, 77], tol: 5 },
      { x: 103 / 255, y: 186 / 255, rgb: [72, 74, 77], tol: 5 },
      { x: 126 / 255, y: 132 / 255, rgb: [72, 74, 77], tol: 5 },
      { x: 138 / 255, y: 127 / 255, rgb: [72, 74, 77], tol: 5 },
      { x: 170 / 255, y: 127 / 255, rgb: [146, 151, 156], tol: 8 },
      { x: 142 / 255, y: 55 / 255, rgb: [150, 154, 160], tol: 12 },
      { x: 142 / 255, y: 190 / 255, rgb: [150, 155, 160], tol: 12 },
    ],
    about: wind ? 'Wind ripples keep their separate texture phases and focus sunlight far from the world origin'
      : 'The baked refraction shadow respects a narrow lake’s actual boundary far from the world origin' };
}

function localRippleWindow(far) {
  const id = `oracle-water-local-ripple-window-${far ? 'rebased' : 'near'}`;
  const shift = far ? 2 ** 28 : 0;
  const material = 'oracle-water-local-ripple-window.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 4.5, nearPlane: 0.1, farPlane: 28, clearFlags: 3 });
    view.components[0].data.position = { x: shift, y: 7, z: shift };
    const anchor = entity('Lake anchor', [transform([shift, 0, shift])]);
    const bed = mesh('Dark lake bed', 'cube', [0, -1.75, 0], [0.1, 0.005, 0.1], [0.045, 0.12, 0.15], { lit: false });
    const markers = [-3.1, -2.35, -1.6, -0.85, -0.1, 0.65, 1.4, 2.15, 2.9].map(x =>
      mesh('Bed marker', 'cube', [x, -1.47, 0], [0.0018, 0.0004, 0.07], [0.75, 0.71, 0.48], { lit: false }));
    const zone = entity('Zone', [transform([0, 0, 0]), { type: 'WaterZone', data: {
      sizeX: 12, sizeZ: 12, resolution: 64, tileSize: 2, extentInTiles: { x: 3, y: 3 },
      waveSpeed: 0, surf: 0, ripples: 48, rippleSize: 9, rippleSpeed: 4, rippleDamping: 2, foamFade: 0, farDistance: false,
      material: `/scenes/${material}`,
    } }]);
    const lake = entity('Still lake', [transform([0, 0.4, 0]), { type: 'WaterBody', data: {
      form: 1, sizeX: 8, sizeZ: 8, waveHeight: 0, shoreWidth: 0, affectsTerrain: false,
    } }]);
    const children = [bed, ...markers, zone, lake];
    for (const child of children) child.parent = anchor.id;
    anchor.children = children.map(child => child.id);
    return [view, anchor, ...children, ambient(0.12), sun(sunAim(82, 55), 2)];
  });
  return { id, doc, colorSpace: 'linear', originStep: 16, warm: true, steps: 5, stepWaitMs: 12, msaa: 1, watchdogMs: 120_000,
    // The bright part of the ring and its darker centre differ from the undisturbed water.
    expect: [[138, 169, [105, 128, 136], 8], [139, 170, [104, 127, 135], 8],
      [100, 130, [67, 102, 112], 6], [92, 139, [67, 101, 111], 6],
      [12, 12, [60, 97, 108], 6], [146, 50, [228, 223, 188], 8]]
      .map(([x, y, rgb, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol })),
    waterDisturb: [shift - 0.85, shift + 0.45, 1.4, 0.4],
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: {
      // The Mobile lighting level draws one cascade, no cloud shadow and no caustics: this tests what Direct draws.
      lighting: 'direct',
      waterCaustics: false, waterDisplacement: true, waterRippleCells: 64,
    } } },
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_foamWidth: 0, u_foamCrest: 0,
        u_causticStrength: 0, u_refractionStrength: 2, u_density: 0.05, u_roughness: 0.27, u_reflectance: 0.09 },
    } }, about: 'A local disturbance keeps its visible ripple when its lake is translated into a large world',
  };
}

function waterDetailReflection(far) {
  const id = `oracle-water-detail-reflection-${far ? 'rebased' : 'near'}`;
  const shift = far ? 2 ** 28 : 0;
  const material = 'oracle-water-detail-reflection.esmaterial';
  const detailMap = '/scenes/oracle-water-detail-reflection.png';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 5, nearPlane: 0.1, farPlane: 30, clearFlags: 3 });
    view.components[0].data.position = { x: shift, y: 6, z: shift };
    const water = mesh('Still pool', 'cube', [shift, -0.65, shift], [0.09, 0.01, 0.075], [1, 1, 1],
      { material: `/scenes/${material}`, opaque: false, castShadows: false });
    return [view, sun(sunAim(74, 33), 1.8), water];
  });
  doc.textureImporterSettings = { [detailMap]: { filterMode: 'linear', wrapMode: 'repeat', sRGB: false, mipmaps: true } };
  const expect = [
    { x: 190 / 255, y: 178 / 255, rgb: [250, 250, 250], tol: 16 },
    { x: 98 / 255, y: 62 / 255, rgb: [186, 186, 186], tol: 20 },
    { x: 140 / 255, y: 88 / 255, rgb: [65, 65, 65], tol: 14 },
    { x: 4 / 255, y: 4 / 255, rgb: [0, 0, 0], tol: 2 },
  ];
  return { id, doc, colorSpace: 'linear', originStep: 16, warm: true, steps: 4, msaa: 1, expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true,
      cull: 0, properties: { u_waveHeight: 0, u_waveSpeed: 0, u_rippleStrength: 0, u_geoWaves: 0,
        u_detailMap: detailMap, u_detailTile0: 4, u_detailTile1: 2, u_detailStrength0: 0.8, u_detailStrength1: 0.6,
        u_detailFlow0: { x: 0, y: 0 }, u_detailFlow1: { x: 0, y: 0 }, u_bodyShading: 0.35,
        u_roughness: 0.22, u_reflectance: 0.16, u_refractionStrength: 0, u_density: 0, u_causticStrength: 0,
        u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_edgeSoftness: 0, u_crestScatter: 0 },
    } }, about: 'Small normal-map reflections keep both tiled detail layers when the water moves far from the world origin',
  };
}

function waterGrazingShelf(steep = false) {
  const base = 'oracle-water-grazing-shelf';
  const id = steep ? base + '-steep' : base;
  const foamMaterial = base + '-foam.esmaterial';
  const edgeMaterial = base + '-edge.esmaterial';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: 33, nearPlane: 0.1, farPlane: 1900 });
    view.components[0] = transform([0, 34, 251], axisAngle([1, 0, 0], steep ? -12 : -3.5));
    return [view, ambient(0.24, [0.36, 0.56, 0.87]),
      mesh('Sand bottom', 'cube', [0, -4.2, -150], [1.54, 0.014, 22], [0.48, 0.27, 0.105], { lit: false, castShadows: false }),
      mesh('Shelf marker', 'cube', [16, -3.1, -84], [0.30, 0.008, 2.4], [0.76, 0.40, 0.105], { lit: false, castShadows: false }),
      ...[-1, 1].map((side, i) => mesh(i ? 'Edge fade' : 'Shore foam', 'cube', [side * 40, 0, -150], [0.8, 0.001, 22], [1, 1, 1],
        { material: `/scenes/${i ? edgeMaterial : foamMaterial}`, opaque: false, castShadows: false })),
    ];
  });
  const deep = { r: 0.012, g: 0.09, b: 0.25, a: 1 };
  const material = foam => ({
    version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
    properties: {
      u_shallowColor: deep, u_deepColor: deep, u_foamColor: { r: 0.95, g: 0.98, b: 1, a: 1 },
      u_waveHeight: 0, u_rippleStrength: 0, u_detailStrength0: 0, u_detailStrength1: 0, u_density: 0,
      u_mirror: 0, u_foamCrest: 0, u_crestScatter: 0, u_causticStrength: 0, u_refractionStrength: 0, u_reflectance: 0.02,
      u_foamWidth: foam ? 16 : 0, u_edgeSoftness: foam ? 0 : 11, u_rippleLength: 160, u_foamRelief: 0,
    },
  });
  const probes = steep
    ? [[165, 80, [221, 166, 93]], [170, 147, [178, 138, 94]], [60, 192, [156, 125, 100]]]
    : [[60, 199, [54, 73, 111]], [80, 204, [61, 74, 108]], [170, 147, [169, 133, 96]], [172, 198, [214, 162, 94]]];
  return { id, doc, colorSpace: 'linear', warm: true, msaa: 1, steps: 72,
    quality: { mode: 'off', asyncShaderCompile: false },
    files: { [foamMaterial]: material(true), [edgeMaterial]: material(false) },
    expect: probes.map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 10 })),
    about: steep ? 'A steeper view of the shallow shelf keeps its ordinary foam and shore fade'
      : 'Foam and shore fade at a grazing view use the physical depth to the visible shelf',
  };
}

function waterShoreFoam(far, procedural = false) {
  const mode = procedural ? 'breakup' : 'texture';
  const id = `oracle-water-shore-foam-${mode}-${far ? 'rebased' : 'near'}`;
  // The procedural pair is translated by whole noise periods so the same foam pattern is expected.
  const shift = far ? (procedural ? 320_000_000 : 2 ** 28) : 0;
  const span = procedural ? 16 : 1;
  const material = `oracle-water-shore-foam-${mode}.esmaterial`;
  const foamMap = '/scenes/oracle-water-shore-foam-texture.png';
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 5 * span, nearPlane: 0.1, farPlane: 30, clearFlags: 3 });
    view.components[0].data.position = { x: shift, y: 6, z: shift };
    const anchor = entity('Shore anchor', [transform([shift, 0, shift])]);
    const children = [
      mesh('Deep bed', 'cube', [0, -9, 0], [0.12 * span, 0.01, 0.12 * span], [0.04, 0.14, 0.19], { lit: false }),
      mesh('Shallow shelf', 'cube', [-4 * span, -0.65, 0], [0.07 * span, 0.002, 0.12 * span], [0.28, 0.24, 0.13], { lit: false }),
      mesh('Water', 'cube', [0, 0, 0], [0.12 * span, 0.001, 0.12 * span], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false })];
    for (const child of children) child.parent = anchor.id;
    anchor.children = children.map(child => child.id);
    return [view, anchor, ...children, ambient(0.25), sun(sunAim(43, 29), 0.8)];
  });
  if (!procedural) doc.textureImporterSettings = { [foamMap]: { filterMode: 'linear', wrapMode: 'repeat', sRGB: false, mipmaps: true } };
  const properties = { u_foamWidth: 4, ...(!procedural && { u_foamMap: foamMap, u_foamTile: 1 }), u_foamCrest: 0,
    u_foamFlow: { x: 0, y: 0 }, u_foamColor: { r: 0.9, g: 0.97, b: 1, a: 1 }, u_foamRelief: 0,
    u_waveHeight: 0, u_geoWaves: 0, u_rippleStrength: 0, u_refractionStrength: 1,
    u_edgeSoftness: 0, u_density: 0.1, u_rippleLength: procedural ? 40 / 3 : 250 };
  // Both modes keep bright foam and gaps through which the bed is visible.
  const probes = procedural ? [[52, 169, [217, 224, 226], 10], [108, 207, [143, 137, 105], 10]]
    : [[47, 56, far ? [197, 201, 198] : [219, 226, 228], 12], [11, 33, far ? [141, 135, 103] : [215, 221, 223], 12]];
  const expect = [...probes, [173, 159, [50, 113, 132], 8]]
    .map(([x, y, rgb, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol }));
  return { id, doc, colorSpace: 'linear', originStep: 16, warm: true, steps: 4, msaa: 1, expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties } },
    about: procedural ? 'The procedural breakup and pulse keep uneven foam along the shore of a translated lake'
      : 'The material texture keeps its pattern in the foam along the shore of a translated lake',
  };
}

function waterShoreFoamMinified() {
  const id = 'oracle-water-shore-foam-minified';
  const source = waterShoreFoam(false, true);
  const doc = structuredClone(source.doc);
  doc.name = id;
  const material = `${id}.esmaterial`, magnification = 80;
  const water = doc.entities.find(e => e.name === 'Water');
  water.components[1].data.material = `/scenes/${material}`;
  doc.entities[0].components[1].data.orthoSize *= magnification;
  for (const e of doc.entities.filter(entity => entity.components.some(c => c.type === 'MeshRenderer'))) {
    const tr = e.components[0].data;
    tr.position.x *= magnification;
    tr.position.z *= magnification;
    tr.scale.x *= magnification;
    tr.scale.z *= magnification;
  }
  const properties = Object.values(source.files)[0].properties;
  // The camera sees several small foam breakup cells in every pixel.
  const pairs = [[39, 57, 40, 57], [51, 119, 52, 119], [65, 171, 66, 171], [83, 221, 84, 221]]
    .map(pair => pair.map(pixel => pixel / (SIZE - 1)));
  return { ...source, id, doc, originStep: undefined,
    files: { [material]: { ...Object.values(source.files)[0], properties: { ...properties, u_rippleLength: 10 } } },
    expect: [
      { x: 51 / (SIZE - 1), y: 119 / (SIZE - 1), rgb: [178, 179, 168], tol: 9 },
      { x: 173 / (SIZE - 1), y: 159 / (SIZE - 1), rgb: [50, 113, 132], tol: 8 },
    ],
    twins: { pairs, tol: 4 },
    about: 'Unresolved breakup noise on a shallow lake keeps the foam coverage stable from pixel to pixel' };
}

function waterWindGusts(far) {
  const id = `oracle-water-wind-gusts-${far ? 'rebased' : 'near'}`;
  const material = 'oracle-water-wind-gusts.esmaterial';
  // Whole repeats of each normal layer and of both gust bands.
  const shift = far ? 1_700_000_000 : 0;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 400, nearPlane: 0.1, farPlane: 300, clearFlags: 3 });
    view.components[0].data.position = { x: shift, y: 60, z: shift };
    return [view, sun(sunAim(74, 33), 1.8),
      mesh('Wind on the water', 'cube', [shift, 0, shift], [7.2, 0.01, 6], [1, 1, 1],
        { material: `/scenes/${material}`, opaque: false, castShadows: false })];
  });
  const properties = { u_waveHeight: 0, u_waveSpeed: 0, u_geoWaves: 0, u_rippleStrength: 0.45,
    u_rippleLength: 10, u_rippleTile: 5, u_rippleFineSize: 0.5, u_rippleWideSize: 2,
    u_gustSize: 100, u_rippleGusts: 1, u_gustCalm: 0.08, u_gustRuffle: 1.8, u_bodyShading: 0.35,
    u_roughness: 0.24, u_reflectance: 0.16, u_refractionStrength: 0, u_density: 0, u_causticStrength: 0,
    u_foamWidth: 0, u_foamCrest: 0, u_mirror: 0, u_edgeSoftness: 0, u_crestScatter: 0 };
  const expect = [[230, 88, 25, 14], [62, 70, 255, 14], [46, 110, 56, 18], [11, 14, 0, 2]]
    .map(([x, y, level, tol]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: [level, level, level], tol }));
  return { id, doc, colorSpace: 'linear', originStep: 127, warm: true, steps: 4, msaa: 1, expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties } },
    about: 'Gusts and the three normal layers keep their pattern and strength after rebasing a water mesh',
  };
}

export const WATER_SCENES = [
  waterCausticsMinified(), waterCausticsMinified(true),
  waterCausticsRolled(), waterCausticsRolled(true),
  waterWindGusts(false), waterWindGusts(true),
  waterGrazingShelf(), waterGrazingShelf(true),
  waterShoreFoam(false), waterShoreFoam(true),
  waterShoreFoam(false, true), waterShoreFoam(true, true),
  waterShoreFoamMinified(),
  waterDetailReflection(false), waterDetailReflection(true),
  localRippleWindow(false), localRippleWindow(true),
  distantCausticShore(),
  distantCausticShore(true),
  raisedWaveCaustics(),
  raisedLakeSurfaces(),
  rebasedLakeShore(),
  waterfallOnRebasedTerrain(),
  underwaterSplitView(),
  riverTileWinding(),
  underwaterScene('oracle-water-underwater', {}, WATER_DENSITY,
    'Under an ocean with the stock water material: the underwater look takes the Water shader\'s own density, 0.6 a metre'),
  underwaterScene('oracle-water-underwater-own', { underwaterLook: 1, underwaterDensity: 0.4, underwaterAbsorption: { r: 0.45, g: 0.09, b: 0.05, a: 1 } }, 0.4 / 100,
    'Under a body with its own underwater look: its density is per metre, 0.4 of it 0.004 a world unit at 100 units a metre'),
  underwaterScene('oracle-water-underwater-near-plane', { underwaterLook: 1, underwaterDensity: 0.4 }, 0.4 / 100,
    'The water body keeps the same transmission when the near clipping plane moves', 100),
  scaledLakeDilation(),
  underwaterRebasedLake(),
  underwaterProceduralCaustics(),
  underwaterTargetedExclusion(true),
  underwaterTargetedExclusion(false),
  underwaterLensEntry(),
  underwaterLensExit(),
  underwaterLensExit(48),
  underwaterLensExit(48, true),
  underwaterRebasedWaterline(),
  underwaterRebasedTiltedWaterline(),
  underwaterOrthographicWaterline(),
  underwaterOrthographicWaterline({ rebased: true }),
  underwaterOrthographicWaterline({ managed: true }),
  underwaterOrthographicWaterline({ managed: true, raised: true }),
  orthographicLensTouchesWater(),
  orthographicLensTouchesWater({ rolled: true }),
  orthographicLensTouchesWater({ dry: true }),
  underwaterFarPlane(),
  underwaterLongShafts(),
  underwaterLongScatter(),
  underwaterUpscaledEdge(),
  underwaterSkyEdge(),
  underwaterSkyEdge(true),
  underwaterSkyEdge(false, 0.35),
  underwaterDistantCamera(false),
  underwaterDistantCamera(true),
  underwaterWideDepthRange(),
  waterRefractionBank(),
  waterRefractionBank(true),
  waterRefractionShelfEdge(),
  waterSnellWindow(),
  waterCausticShelfEdge(),
  waterCausticShelfEdge(true),
  waterRefractionShadowStrength(),
  waterRefractionCascadeEnd(),
  waterCrestScene(),
  waterCrestScene(true),
  waterRolledFootprint(),
  waterSubpixelGlint(false),
  waterSubpixelGlint(true),
  waterSubpixelGlint(false, true),
  waterPixelFootprint('distant'),
  waterPixelFootprint('ripple'),
  waterPixelFootprint('detail'),
  waterOrthographicSpray(false),
  waterOrthographicSpray(true),
  waterOrthographicWaves(),
  waterOrthographicWaves({ shift: -16000 }),
  waterOrthographicWaves({ unresolved: true }),
  waterOrthographicWaves({ distant: true }),
  waterOrthographicWaves({ distant: true, shift: -16000 }),
  waterReflectionDepthEdge(),
  waterReflectionDepthEdge(true),
  underwaterReflectionFallback(),
  underwaterReflectionFallback('reflection'),
  underwaterReflectionFallback('snell-window'),
  waterDepthlessBackdrop(),
  waterDepthlessBackdrop(false),
  waterPartialBackdrop(),
  waterOrthographicReflection(),
  waterOrthographicReflection(100),
  waterHDRGlint(),
  planetSeaDepth(),
  planetSeaSphericalBed(false),
  planetSeaSphericalBed(true),
  parentedPlanetSea(),
  planetSeaDepth(4096),
  planetSeaNearShore(),
  planetSeaShallowCoast(),
  planetSeaShallowCoast(true),
  planetSeaShallowCoast(true, true),
  planetSeaDistantFoam(),
  planetSeaShortWaves(),
  planetSeaGlint(false),
  planetSeaGlint(true),
  planetSeaGlint(true, true),
  planetSeaTerminator(),
  planetSeaGrazingWaves(),
  planetSeaSnowCover(),
  transparentPlanetSea(false),
  transparentPlanetSea(true),
  transparentPlanetSea(true, true),
  waterDepthAtEdge(),
  waterDepthAtEdge(false),
  planetSeaForegroundFoam(),
  waterForegroundReceiver(),
  planetSeaDistantBed(),
];
