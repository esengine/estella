// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  shadows.mjs — oracle scenes for shadows: where a shadow falls is geometry.
 *
 * A floor point is in shadow when the ray from it to the light meets a caster, and the share of a sun's disc that ray still
 * reaches is how dark a soft shadow is there. Both are ray/box and ray/sphere tests, written below from nothing but the scene's
 * own numbers. Probes are kept clear of a shadow's edge for a hard shadow (an edge is a pixel the shadow map may take either way)
 * and put across it for a soft one, where the share is the whole point.
 */
import { scene, camera, entity, transform, mesh, sun, ambient, lamp, volume, probe, probeFrom } from './scene.mjs';
import { axisAngle, sunAim, dot, norm, sub, encodeLinear8, linearFalloff } from './formulas.mjs';

const FLOOR_TOP = 5; // the 10-unit slab's upper face
const ALBEDO = 0.8;
const AMBIENT = 0.15;

/** The casters: a box and a ball standing on the floor. `min`/`max` and `centre`/`radius` are world units. */
const BOX = { min: [10, FLOOR_TOP, -40], max: [50, FLOOR_TOP + 60, 0] };
const BALL = { centre: [-45, FLOOR_TOP + 18, 25], radius: 18 };
const casters = () => [
  mesh('Box', 'cube', [30, FLOOR_TOP + 30, -20], [0.4, 0.6, 0.4], [0.6, 0.6, 0.6]),
  mesh('Ball', 'sphere', BALL.centre, [0.36, 0.36, 0.36], [0.6, 0.6, 0.6]),
];

/** Does the ray from `origin` along unit `dir` (up to `maxT`) meet the box? Slab test. */
function hitsBox(origin, dir, maxT = Infinity) {
  let t0 = 0, t1 = maxT;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(dir[a]) < 1e-9) { if (origin[a] < BOX.min[a] || origin[a] > BOX.max[a]) return false; continue; }
    let ta = (BOX.min[a] - origin[a]) / dir[a], tb = (BOX.max[a] - origin[a]) / dir[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}
/** Does the ray meet the ball? */
function hitsBall(origin, dir, maxT = Infinity) {
  const oc = sub(origin, BALL.centre), b = dot(oc, dir), c = dot(oc, oc) - BALL.radius * BALL.radius;
  const disc = b * b - c;
  if (disc < 0) return false;
  const t = -b - Math.sqrt(disc);
  return t > 0 && t < maxT;
}
const blocked = (origin, dir, maxT) => hitsBox(origin, dir, maxT) || hitsBall(origin, dir, maxT);

/** A floor point's world position (the camera sees the floor's top face). */
const floorPoint = (x, z) => [x, FLOOR_TOP + 0.01, z];

/** Under a caster's footprint the camera sees the caster, not the floor: no probe there. */
function underCaster(x, z, margin = 6) {
  const inBox = x > BOX.min[0] - margin && x < BOX.max[0] + margin && z > BOX.min[2] - margin && z < BOX.max[2] + margin;
  const inBall = Math.hypot(x - BALL.centre[0], z - BALL.centre[2]) < BALL.radius + margin;
  return inBox || inBall;
}

const GRID = (() => { const g = []; for (let x = -90; x <= 90; x += 10) for (let z = -90; z <= 90; z += 10) g.push([x, z]); return g; })();

/** The share of a sun's disc (angular radius `rho`, radians) a floor point can see: 1 = fully lit. */
function sunVisibility(p, toLight, rho) {
  if (rho < 1e-6) return blocked(p, toLight) ? 0 : 1;
  // Two axes spanning the disc, then a spiral of sample directions across it.
  const up = Math.abs(toLight[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
  const u = norm([up[1] * toLight[2] - up[2] * toLight[1], up[2] * toLight[0] - up[0] * toLight[2], up[0] * toLight[1] - up[1] * toLight[0]]);
  const v = [toLight[1] * u[2] - toLight[2] * u[1], toLight[2] * u[0] - toLight[0] * u[2], toLight[0] * u[1] - toLight[1] * u[0]];
  const N = 1500;
  let seen = 0;
  for (let i = 0; i < N; i++) {
    const r = Math.tan(rho) * Math.sqrt((i + 0.5) / N), a = i * 2.399963229728653;
    const d = norm([toLight[0] + r * (Math.cos(a) * u[0] + Math.sin(a) * v[0]), toLight[1] + r * (Math.cos(a) * u[1] + Math.sin(a) * v[1]), toLight[2] + r * (Math.cos(a) * u[2] + Math.sin(a) * v[2])]);
    if (!blocked(p, d)) seen++;
  }
  return seen / N;
}

/** The camera's height above the floor's top face, and the field of view a perspective variant looks down with. */
const DROP = 400 - FLOOR_TOP, FOV = 40;

function sunShadow({ id, pitch, yaw, intensity, sourceAngle, soft, extras, perspective = false, farPlane = 2000 }) {
  const aim = sunAim(pitch, yaw);
  const doc = scene(id, () => [
    camera(perspective ? { projectionType: 0, fov: FOV, farPlane } : {}),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [ALBEDO, ALBEDO, ALBEDO]),
    ...casters(),
    ...(extras ? extras() : []),
    sun(aim, intensity, [1, 1, 1], { meshShadows: true, sourceAngle, shadowSoftness: soft ?? 0 }),
    ambient(AMBIENT),
  ]);
  const rho = (sourceAngle * Math.PI) / 360;
  const cos = aim.toLight[1];
  const level = (vis) => ALBEDO * (AMBIENT + intensity * cos * vis);
  const visAt = (x, z) => sunVisibility(floorPoint(x, z), aim.toLight, rho);
  const hard = sourceAngle < 0.1;
  const expect = [];
  for (const [gx, gz] of GRID) {
    if (underCaster(gx, gz)) continue;
    // A perspective camera sees the floor's point itself (the pixel is half a unit from it at most, inside the edge margin below).
    const p = perspective ? { ...probeFrom(gx, gz, DROP, FOV), at: [gx, gz] } : probe(gx, gz), [x, z] = p.at;
    const vis = visAt(x, z);
    if (hard) {
      // Keep only points whose neighbourhood agrees: an edge pixel is the shadow map's to take either way.
      const same = [[5, 0], [-5, 0], [0, 5], [0, -5], [4, 4], [-4, -4]].every(([dx, dz]) => visAt(x + dx, z + dz) === vis);
      if (!same) continue;
    }
    expect.push({ x: p.x, y: p.y, rgb: encodeLinear8([level(vis), level(vis), level(vis)]), tol: hard ? 4 : 20, vis });
  }
  return { id, doc, colorSpace: 'linear', expect: expect.map(({ vis, ...e }) => e), shadowed: expect.filter((e) => e.vis < 0.05).length, lit: expect.filter((e) => e.vis > 0.95).length,
    about: hard ? 'Hard sun shadow: a point is dark when the ray to the sun meets the box or the ball' : `Soft sun shadow: the share of a ${sourceAngle} degree sun disc the point sees` };
}

function pointShadow({ id, position, intensity, reach, rebased = false }) {
  const doc = scene(id, () => {
    const actors = [
      camera(),
      mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [ALBEDO, ALBEDO, ALBEDO]),
      ...casters(),
      lamp(position, intensity, [1, 1, 1], { radius: reach, falloff: 1, meshShadows: true }),
      ambient(AMBIENT),
    ];
    if (!rebased) return actors;
    const anchor = entity('World anchor', [transform([0, 0, 2 ** 30])]);
    anchor.children = actors.map(actor => actor.id);
    for (const actor of actors) actor.parent = anchor.id;
    return [...actors, anchor];
  });
  const expect = [];
  const eval1 = (x, z) => {
    const p = floorPoint(x, z), to = sub(position, p), dist = Math.hypot(...to), dir = to.map((v) => v / dist);
    const vis = blocked(p, dir, dist) ? 0 : 1;
    return { vis, level: ALBEDO * (AMBIENT + intensity * linearFalloff(dist, reach, 0, 1) * dir[1] * vis) };
  };
  for (const [gx, gz] of GRID) {
    if (underCaster(gx, gz)) continue;
    const p = probe(gx, gz), [x, z] = p.at, here = eval1(x, z);
    if (![[5, 0], [-5, 0], [0, 5], [0, -5]].every(([dx, dz]) => eval1(x + dx, z + dz).vis === here.vis)) continue;
    expect.push({ x: p.x, y: p.y, rgb: encodeLinear8([here.level, here.level, here.level]), tol: 4, vis: here.vis });
  }
  return { id, doc, colorSpace: 'linear', ...(rebased ? { originStep: 128 } : {}), expect: expect.map(({ vis, ...e }) => e), shadowed: expect.filter((e) => e.vis === 0).length, lit: expect.filter((e) => e.vis === 1).length,
    about: 'Point-lamp shadow: the ray from a floor point to the lamp meets the box or the ball' };
}

const CASCADE_SIZE = 512;
const cascadeUv = i => i / (CASCADE_SIZE - 1);

function cascadeShadowScene(id, beamWidth, shadowDistance, depthOnly = false) {
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 48, farPlane: 1800 }),
    mesh('Terrain', 'cube', [0, 0, -800], [40, 0.1, 21], depthOnly ? [0, 0, 0] : [ALBEDO, ALBEDO, ALBEDO],
      { castShadows: false, lit: !depthOnly }),
    mesh('Raised beam', 'cube', [0, 54, -730], [beamWidth, 0.08, 13], depthOnly ? [0, 0, 0] : [0.24, 0.24, 0.24], { lit: !depthOnly }),
    sun(sunAim(55, 90), 1, [1, 1, 1], { meshShadows: true, sourceAngle: 0, shadowExtent: 0, cascadeSplit: 0.75 }),
    ambient(AMBIENT),
    ...(depthOnly ? [volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: 0.01, u_heightFalloff: 0, u_inscatter: 1, u_volumetric: 1, u_startDistance: 500, u_volumeRange: 1100, u_skyFog: 0,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }])] : []),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 92, z: 0 }, rotation: axisAngle([1, 0, 0], -13) });
  return { id, doc, width: CASCADE_SIZE, height: CASCADE_SIZE, colorSpace: 'linear',
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { fogSunShafts: true,
      // The Mobile lighting level draws one cascade, no cloud shadow and no caustics: this tests what Direct draws.
      lighting: 'direct',
      skipEffects: [], shadowAtlasSize: 512, shadowCellSize: 128, shadowCascades: 2, shadowDistance,
    } } } };
}

function cascadeShadowHandoff() {
  const test = cascadeShadowScene('oracle-sun-shadow-cascade-handoff', 0.035, 1250);
  const uv = cascadeUv;
  // This column stays within the beam's shadow across the finer map's projected edge.
  const pairs = Array.from({ length: 16 }, (_, i) => [uv(175), uv(325 + i), uv(175), uv(326 + i)]);
  // Follow the beam toward the camera. Adjacent pixels alone allowed most of the
  // contrast change to fall in eight rows, leaving a visible line across the floor.
  const centre = y => uv(Math.round(175 - 0.42 * (y - 332)));
  for (let y = 318; y <= 390; ++y) pairs.push([centre(y), uv(y), centre(y + 6), uv(y + 6)]);
  const expect = [[175, 318, 178], [175, 332, 176], [175, 340, 167], [164, 358, 129],
    [151, 390, 97], [350, 325, 227]].map(([x, y, v]) =>
    ({ x: uv(x), y: uv(y), rgb: [v, v, v], tol: 7 }));
  return { ...test, expect, twins: { pairs, tol: 16 },
    about: 'The shadow of a long beam crosses between cascades without an abrupt change in strength' };
}

function cascadeShadowEnd() {
  const test = cascadeShadowScene('oracle-sun-shadow-cascade-end', 0.18, 440);
  const uv = cascadeUv;
  const pairs = Array.from({ length: 12 }, (_, i) => [uv(220), uv(206 + i), uv(220), uv(207 + i)]);
  const expect = [[220, 206, 226], [220, 211, 219], [220, 213, 158], [220, 215, 98], [320, 213, 226]].map(([x, y, v]) =>
    ({ x: uv(x), y: uv(y), rgb: [v, v, v], tol: 7 }));
  return { ...test, expect, twins: { pairs, tol: 44 },
    about: 'The final directional shadow cascade fades to open light at the edge of its coverage' };
}

// Move along the ray through one floor pixel so it keeps seeing the same world point.
// These two camera positions straddle a texel snap of the final cascade. Its fade
// should be halfway between the two snapped readings (158 and 142) in both views.
function cascadeShadowTravel(side, distance) {
  const test = cascadeShadowScene(`oracle-sun-shadow-travel-${side}`, 0.18, 440);
  const x = 220, y = 213, half = CASCADE_SIZE / 2, scale = Math.tan(24 * Math.PI / 180) / half;
  const pitch = 13 * Math.PI / 180, up = (half - y - 0.5) * scale;
  const p = test.doc.entities[0].components[0].data.position;
  p.x += distance * (x + 0.5 - half) * scale;
  p.y += distance * (up * Math.cos(pitch) - Math.sin(pitch));
  p.z -= distance * (Math.cos(pitch) + up * Math.sin(pitch));
  return { ...test, expect: [{ x: cascadeUv(x), y: cascadeUv(y), rgb: [150, 150, 150], tol: 3 }],
    about: 'The fade at a fixed floor point stays continuous while the directional map snaps to a new texel' };
}

function rebasedCascadeShadow(test, probes) {
  const id = `${test.id}-rebased`;
  test.doc.name = id;
  // Only the render origin changes. These edge probes use the unrebased frame's shadow on the same surface.
  const edge = probes.map(([x, y, v]) => ({ x: cascadeUv(x), y: cascadeUv(y), rgb: [v, v, v], tol: 8 }));
  return { ...test, id, originStep: 16, expect: [...test.expect, ...edge],
    about: 'A render-origin change preserves the directional shadow texels sampled on a fixed surface' };
}

function volumetricCascadeEnd() {
  const test = cascadeShadowScene('oracle-volumetric-shadow-cascade-end', 0.3, 440, true);
  // The surface is black. Probe the scattered light inside the fade and in open light, away from the beam's silhouette.
  const expect = [[220, 195, 37], [218, 197, 37], [320, 205, 55], [208, 220, 0]].map(([x, y, v]) =>
    ({ x: cascadeUv(x), y: cascadeUv(y), rgb: [v, v, v], tol: 5 }));
  return { ...test, expect, about: 'Volumetric fog returns to open light at the same cascade coverage as surfaces' };
}

const CUTOUT_SUN = sunAim(45, 0);
function cutoutFloorProbe(x, z, shadowed = false) {
  const value = ALBEDO * (AMBIENT + (shadowed ? 0 : CUTOUT_SUN.toLight[1]));
  return { ...probe(x, z), rgb: encodeLinear8([value, value, value]), tol: 7 };
}

function cutoutShadow({ id, shader, properties, cutout, about }) {
  const files = {};
  const doc = scene(id, () => [
    camera(),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [ALBEDO, ALBEDO, ALBEDO], { castShadows: false }),
    ...[-43, 43].map((x, i) => {
      const material = `${id}_m${i}.esmaterial`;
      files[material] = { version: '1.0', type: 'material', shader, blendMode: 0, depthTest: true, depthWrite: true,
        properties: { u_alphaCutoff: 0.5, u_tint: { r: 0.2, g: 0.7, b: 0.25, a: 1 }, ...properties, ...(i === 0 ? cutout : {}) } };
      return mesh(i === 0 ? 'Cutout' : 'Opaque control', 'cube', [x, 55, 30], [0.47, 0.05, 0.38], [1, 1, 1],
        { material: `/scenes/${material}` });
    }),
    sun(CUTOUT_SUN, 1, [1, 1, 1], { meshShadows: true, sourceAngle: 0, shadowExtent: 200 }),
    ambient(AMBIENT),
  ]);
  const expect = [cutoutFloorProbe(-43, -20), cutoutFloorProbe(43, -20, true), cutoutFloorProbe(-43, 30),
    cutoutFloorProbe(0, -20)];
  return { id, doc, files, expect, colorSpace: 'linear', about };
}

function editedCutoutShadows() {
  const tint = { r: 0.2, g: 0.7, b: 0.25 };
  const base = cutoutShadow({
    id: 'oracle-cutout-shadow-before-edit', shader: 'builtin:sprite-unlit',
    properties: { u_alphaCutoff: 0, u_tint: { ...tint, a: 0.75 } },
    cutout: { u_alphaCutoff: 0.5, u_tint: { ...tint, a: 0.25 } },
    about: 'A clipped mesh leaves the floor lit in both its footprint and its projected shadow',
  });
  const materialRgb = encodeLinear8([tint.r, tint.g, tint.b]);
  const visible = (x) => ({ ...probe(x, 30), rgb: materialRgb, tol: 7 });
  const editedId = 'oracle-cutout-shadow-after-edit';
  return [
    { ...base, warm: true, expect: [...base.expect, visible(43)] },
    {
      ...base, id: editedId, doc: { ...base.doc, name: editedId }, warm: true,
      materialWrites: [
        { entity: base.doc.entities[2].id, component: 'MeshRenderer', field: 'material', name: 'u_alphaCutoff', value: 0 },
        { entity: base.doc.entities[3].id, component: 'MeshRenderer', field: 'material', name: 'u_alphaCutoff', value: 1 },
      ],
      expect: [cutoutFloorProbe(-43, -20, true), cutoutFloorProbe(43, -20), visible(-43), cutoutFloorProbe(43, 30),
        cutoutFloorProbe(0, -20)],
      about: 'Changing cutoffs on held casters updates the visible mesh and cached shadow in both directions',
    },
  ];
}

export const SHADOW_SCENES = [
  ...editedCutoutShadows(),
  cutoutShadow({ id: 'oracle-tinted-cutout-shadow', shader: 'builtin:toon',
    properties: { u_specThreshold: 1 },
    cutout: { u_tint: { r: 0.2, g: 0.7, b: 0.25, a: 0.2 } },
    about: 'A Toon mesh below its tint alpha cutoff leaves the floor lit while its opaque twin still casts a shadow' }),
  cutoutShadow({ id: 'oracle-hair-coverage-shadow', shader: 'builtin:hair',
    cutout: { u_coverageMap: '/scenes/detail-black.png' },
    about: 'A Hair mesh masked out by its strand coverage texture leaves the floor lit while its opaque twin still casts a shadow' }),
  cascadeShadowHandoff(),
  cascadeShadowEnd(),
  cascadeShadowTravel('before', 0.75),
  cascadeShadowTravel('after', 0.875),
  rebasedCascadeShadow(cascadeShadowHandoff(), [[244, 162, 212], [231, 204, 211], [223, 231, 212]]),
  rebasedCascadeShadow(cascadeShadowEnd(), [[83, 472, 97], [140, 356, 100], [131, 375, 97]]),
  volumetricCascadeEnd(),
  sunShadow({ id: 'oracle-sun-shadow', pitch: 40, yaw: 20, intensity: 1.0, sourceAngle: 0 }),
  sunShadow({ id: 'oracle-sun-shadow-low', pitch: 22, yaw: -115, intensity: 1.0, sourceAngle: 0 }),
  sunShadow({ id: 'oracle-sun-shadow-distant-far-plane', pitch: 40, yaw: 20, intensity: 1.0, sourceAngle: 0,
    perspective: true, farPlane: 1e9 }),
  // A sun 9 degrees up over the open floor, beside an unlit mesh that neither casts nor receives and is the size of the world (the rain's
  // drops are one: bounds that hold the world so they are never culled), far below where the camera sees. A map fitted to it was a
  // billion units deep: its depth a stair of acne across the floor under a perspective camera, and every shadow lost under this one.
  ...[false, true].map((perspective) => sunShadow({
    id: `oracle-sun-shadow-grazing${perspective ? '-perspective' : ''}`, pitch: 9, yaw: 168, intensity: 1.0, sourceAngle: 0, perspective,
    extras: () => [mesh('World', 'cube', [0, -2e9, 0], [1e7, 1e7, 1e7], [1, 1, 1], { lit: false, opaque: false, castShadows: false })],
  })),
  sunShadow({ id: 'oracle-sun-shadow-soft', pitch: 40, yaw: 20, intensity: 1.0, sourceAngle: 8, soft: 1 }),
  pointShadow({ id: 'oracle-point-shadow', position: [-10, FLOOR_TOP + 140, 60], intensity: 1.4, reach: 500 }),
  pointShadow({ id: 'oracle-point-shadow-rebased', position: [-10, FLOOR_TOP + 140, 60], intensity: 1.4, reach: 500, rebased: true }),
];
