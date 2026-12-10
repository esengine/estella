// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  reflection.mjs — oracle scenes for Screen Space Reflections.
 *
 * A mirror floor and a box standing on it, seen from a camera that looks down at both. A pixel of the floor shows what its reflected ray
 * meets, and that is geometry: the view ray meets the floor, reflects about its up normal, and meets the box or not. Where it does, the
 * pixel is  mix(floor, box, w x hit)  with
 *
 *   w   = fresnel x gloss x intensity,  fresnel = f0 + (1 - f0)(1 - cos)^5 (Schlick; f0 = 0.9 for a metal, 0.04 for an insulator),
 *         cos = the angle between the floor's normal and the way back to the eye, gloss = (1 - roughness)^2,
 *   hit = how far the hit is from the picture's edge (a ramp over the outer tenth) x how far the ray went (a ramp from 0.6 to 1 of
 *         the search distance).
 *
 * The box is unlit and one colour, and the floor is lit by nothing, so the floor itself is black and the reflection is the box's colour
 * times that weight. Probes are taken where the ray meets the middle of the box's near face, clear of its edges.
 *
 * A floor rough enough (0.06 and over) reflects along its GGX lobe, not one direction: each pixel's ray is drawn from the lobe over the
 * normals the eye can see (Heitz 2018), its tail past 0.8 of the way left out, a new one each frame, and the neighbours' rays and the
 * frames before are averaged in. Its pixel is then  w x  the lobe's average of what its rays meet (the colour times that ray's hit
 * ramp, black where it meets nothing), taken here over a 40 x 40 grid of the same draws, from a run long enough to settle.
 */

/** A direction off a floor (normal +y) drawn from roughness `rough`'s GGX lobe over the visible normals, as the trace draws it. */
function lobeDirection(view, rough, u1, u2) {
  const alpha = rough * rough;
  // The trace's frame for an up normal: T = +z, B = +x.
  const Ve = [-view[2], -view[0], Math.max(-view[1], 1e-4)];
  const Vh = norm([alpha * Ve[0], alpha * Ve[1], Ve[2]]);
  const lensq = Vh[0] * Vh[0] + Vh[1] * Vh[1];
  const T1 = lensq > 0 ? [-Vh[1] / Math.sqrt(lensq), Vh[0] / Math.sqrt(lensq), 0] : [1, 0, 0];
  const T2 = [Vh[1] * T1[2] - Vh[2] * T1[1], Vh[2] * T1[0] - Vh[0] * T1[2], Vh[0] * T1[1] - Vh[1] * T1[0]];
  const r = Math.sqrt(u1 * 0.8), phi = 2 * Math.PI * u2;
  const t1 = r * Math.cos(phi), k = 0.5 * (1 + Vh[2]);
  const t2 = (1 - k) * Math.sqrt(Math.max(1 - t1 * t1, 0)) + k * r * Math.sin(phi);
  const n3 = Math.sqrt(Math.max(1 - t1 * t1 - t2 * t2, 0));
  const Nh = [0, 1, 2].map((a) => t1 * T1[a] + t2 * T2[a] + n3 * Vh[a]);
  const He = norm([alpha * Nh[0], alpha * Nh[1], Math.max(Nh[2], 0)]);
  // Back to the world: tangent x along +z, y along +x, z along +y.
  const H = [He[1], He[2], He[0]];
  const vd = dot(view, H);
  const R = [view[0] - 2 * vd * H[0], view[1] - 2 * vd * H[1], view[2] - 2 * vd * H[2]];
  return R[1] > 0 ? R : [view[0], -view[1], view[2]];
}

/** Where the ray from `origin` along `dir` first enters `box`, or null. */
function boxEntry(origin, dir, box) {
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(dir[a]) < 1e-9) { if (origin[a] < box.min[a] || origin[a] > box.max[a]) return null; continue; }
    let ta = (box.min[a] - origin[a]) / dir[a], tb = (box.max[a] - origin[a]) / dir[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return t0;
}

/**
 * The lobe's average of what the rays from floor point P meet, by the effect's own rule for a hit: a ray meets the surface the eye sees
 * along the way to it, wherever the ray is behind that surface by no more than `thickness` (the depth buffer holds only the near side of
 * each thing, so it is taken to be that thick). A ray that passes beside a box but within that depth behind its face, where the box hides
 * it from the eye, meets the box; one that passes behind it by more goes on. The colour is that surface's, times the hit ramp at the
 * point the eye sees; black where a ray meets nothing before it leaves the picture or its reach.
 */
function lobeReflection({ P, view, rough, boxes, project, eye, maxDistance, thickness = THICKNESS }) {
  const n = 40, sum = [0, 0, 0];
  const reach = maxDistance, step = 0.5;
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    const R = lobeDirection(view, rough, (a + 0.5) / n, (b + 0.5) / n);
    for (let t = step; t <= reach; t += step) {
      const Q = [P[0] + R[0] * t, P[1] + R[1] * t, P[2] + R[2] * t];
      const [u, v] = project(Q);
      if (u < 0 || u > 1 || v < 0 || v > 1) break;
      const toQ = sub(Q, eye), dist = Math.hypot(...toQ), look = toQ.map((c) => c / dist);
      let seen = null;
      for (const box of boxes) { const te = boxEntry(eye, look, box); if (te !== null && (seen === null || te < seen.t)) seen = { t: te, box }; }
      if (seen === null || seen.t > dist || dist - seen.t > thickness) continue;
      const S = [eye[0] + look[0] * seen.t, eye[1] + look[1] * seen.t, eye[2] + look[2] * seen.t];
      const [su, sv] = project(S);
      const ramp = smoothstep(0, 0.1, Math.min(su, 1 - su, sv, 1 - sv)) * (1 - smoothstep(0.6, 1, t / maxDistance));
      for (let c = 0; c < 3; c++) sum[c] += seen.box.colour[c] * ramp;
      break;
    }
  }
  return sum.map((c) => c / (n * n));
}
import { readFileSync } from 'node:fs';
import { scene, camera, mesh, ambient, volume, SIZE } from './scene.mjs';
import { encodeLinear8, axisAngle, rotate, norm, dot, sub, smoothstep, clamp01 } from './formulas.mjs';

const FOV = 50, PITCH = -35, EYE = [0, 230, 280], FLOOR_TOP = 5;
const BOX = { min: [-60, FLOOR_TOP, -170], max: [60, FLOOR_TOP + 90, -150] };
const BOX_COLOUR = [0.9, 0.35, 0.2];
const MAX_DISTANCE = 700;
/** The effect's u_thickness in these scenes: how far behind the face the eye sees a ray still meets it. */
const THICKNESS = 12;

const material = (metallic, roughness) => ({ version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_metallic: metallic, u_roughness: roughness } });

function mirrorFloor({ id, metallic, roughness, intensity = 1, floorBias = 0, ssrIntensity = intensity }) {
  const materialName = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV, nearPlane: 1, farPlane: 4000 }),
    mesh('Floor', 'cube', [0, 0, 0], [8, 0.1, 8], [0.5, 0.5, 0.5], { lit: true, material: `/scenes/${materialName}` }),
    mesh('Box', 'cube', [0, (BOX.min[1] + BOX.max[1]) / 2, (BOX.min[2] + BOX.max[2]) / 2], [1.2, 0.9, 0.2], BOX_COLOUR, { lit: false }),
    volume([{ type: 'ssr', enabled: true, uniforms: { u_intensity: ssrIntensity, u_maxDistance: MAX_DISTANCE, u_thickness: THICKNESS, u_floorBias: floorBias, u_skyReflection: 0 } }]),
  ]);
  const cam = doc.entities.find((e) => e.name === 'Camera');
  cam.components[0].data.position = { x: EYE[0], y: EYE[1], z: EYE[2] };
  const q = axisAngle([1, 0, 0], PITCH);
  cam.components[0].data.rotation = q;
  const t = Math.tan((FOV * Math.PI) / 360);
  const f0 = 0.04 + (0.9 - 0.04) * metallic, gloss = (1 - roughness) ** 2;
  const slab = (origin, dir) => {
    let t0 = 0, t1 = Infinity;
    for (let a = 0; a < 3; a++) {
      if (Math.abs(dir[a]) < 1e-9) { if (origin[a] < BOX.min[a] || origin[a] > BOX.max[a]) return null; continue; }
      let ta = (BOX.min[a] - origin[a]) / dir[a], tb = (BOX.max[a] - origin[a]) / dir[a];
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) return null;
    }
    return t0;
  };
  const right = rotate(q, [1, 0, 0]), up = rotate(q, [0, 1, 0]), forward = rotate(q, [0, 0, -1]);
  const project = (p) => { const rel = sub(p, EYE); const cz = dot(rel, forward); return [0.5 + 0.5 * dot(rel, right) / (cz * t), 0.5 + 0.5 * dot(rel, up) / (cz * t)]; };

  const reflected = [], clear = [];
  for (let j = 10; j < SIZE - 6; j += 4) {
    for (let i = 6; i < SIZE - 6; i += 4) {
      const nx = (2 * (i + 0.5)) / SIZE - 1, ny = 1 - (2 * (j + 0.5)) / SIZE;
      const dir = norm([forward[0] + nx * t * right[0] + ny * t * up[0], forward[1] + nx * t * right[1] + ny * t * up[1], forward[2] + nx * t * right[2] + ny * t * up[2]]);
      if (dir[1] >= -0.02) continue;
      const s = (FLOOR_TOP - EYE[1]) / dir[1], P = [EYE[0] + dir[0] * s, FLOOR_TOP, EYE[2] + dir[2] * s];
      if (Math.abs(P[0]) > 380 || Math.abs(P[2]) > 380) continue;          // off the floor
      if (slab(EYE, dir) !== null && slab(EYE, dir) < s) continue;           // the box stands in front of this floor point
      const R = [dir[0], -dir[1], dir[2]], tHit = slab(P, R);
      const cosT = clamp01(-dir[1]);
      const fresnel = f0 + (1 - f0) * Math.pow(1 - cosT, 5);
      const w = roughness > 0.75 ? 0 : fresnel * gloss * ssrIntensity;      // a surface rougher than Max Roughness (0.75) is not marched at all
      if (tHit === null) { clear.push({ i, j, near: false }); continue; }
      const H = [P[0] + R[0] * tHit, P[1] + R[1] * tHit, P[2] + R[2] * tHit];
      // Well inside the box's near face (z = -150): clear of its edges, where the blur reads the background.
      const insideFace = Math.abs(H[2] - BOX.max[2]) < 0.5 && H[0] > BOX.min[0] + 22 && H[0] < BOX.max[0] - 22 && H[1] > BOX.min[1] + 18 && H[1] < BOX.max[1] - 18;
      if (!insideFace) continue;
      const [u, v] = project(H), edge = smoothstep(0, 0.1, Math.min(u, 1 - u, v, 1 - v));
      const hit = edge * (1 - smoothstep(0.6, 1, tHit / MAX_DISTANCE));
      reflected.push({ i, j, k: clamp01(w * hit) });
    }
  }
  const pick = (list, n) => list.filter((_, idx) => idx % Math.max(1, Math.floor(list.length / n)) === 0).slice(0, n);
  if (roughness >= 0.06 && roughness <= 0.75) {
    // A glossy floor: each probe the lobe's average, from a run that has settled.
    const boxes = [{ min: BOX.min, max: BOX.max, colour: BOX_COLOUR }];
    const glossyAt = ({ i, j }) => {
      const nx = (2 * (i + 0.5)) / SIZE - 1, ny = 1 - (2 * (j + 0.5)) / SIZE;
      const dir = norm([forward[0] + nx * t * right[0] + ny * t * up[0], forward[1] + nx * t * right[1] + ny * t * up[1], forward[2] + nx * t * right[2] + ny * t * up[2]]);
      const s = (FLOOR_TOP - EYE[1]) / dir[1], P = [EYE[0] + dir[0] * s, FLOOR_TOP, EYE[2] + dir[2] * s];
      const fresnel = f0 + (1 - f0) * Math.pow(1 - clamp01(-dir[1]), 5);
      const w = fresnel * gloss * ssrIntensity;
      const lobe = lobeReflection({ P, view: dir, rough: roughness, boxes, project, eye: EYE, maxDistance: MAX_DISTANCE });
      return { x: i / (SIZE - 1), y: j / (SIZE - 1), rgb: encodeLinear8(lobe.map((c) => clamp01(c * w))), tol: 10 };
    };
    const expect = [...pick(reflected, 14).map(glossyAt), ...pick(clear.filter((c) => c.j > 150), 6).map(glossyAt)];
    return { id, doc, colorSpace: 'linear', expect, steps: 60, files: { [materialName]: material(metallic, roughness) }, reflectedCount: reflected.length,
      lobe: { boxes, project, forward, right, up, t, f0, gloss },
      about: `SSR on a floor of metallic ${metallic}, roughness ${roughness}: each pixel the GGX lobe's average of the box, x fresnel x gloss` };
  }
  const expect = [
    ...pick(reflected, 14).map(({ i, j, k }) => ({ x: i / (SIZE - 1), y: j / (SIZE - 1), rgb: encodeLinear8(BOX_COLOUR.map((c) => c * k)), tol: 5 })),
    // Where the reflected ray misses the box there is nothing on screen to find: the floor is what lit it, which is nothing.
    ...pick(clear.filter((c) => c.j > 150), 6).map(({ i, j }) => ({ x: i / (SIZE - 1), y: j / (SIZE - 1), rgb: [0, 0, 0], tol: 2 })),
  ];
  return { id, doc, colorSpace: 'linear', expect, files: { [materialName]: material(metallic, roughness) }, reflectedCount: reflected.length,
    about: `SSR on a floor of metallic ${metallic}, roughness ${roughness}: the box's reflection is its colour x fresnel x gloss` };
}

function glossyDepthEdge(wideDepthRange = false) {
  const boxRed = 0.9, roughness = 0.4;
  const id = wideDepthRange ? 'oracle-ssr-glossy-wide-depth-range' : 'oracle-ssr-glossy-depth-edge';
  const oracle = mirrorFloor({ id, metallic: 1, roughness, floorBias: 1 });
  const box = oracle.doc.entities.find(e => e.name === 'Box').components.find(c => c.type === 'MeshRenderer');
  box.data.color = { r: boxRed, g: 0, b: 0, a: 1 };
  oracle.doc.entities.push(mesh('Green backdrop', 'cube', [0, 70, -265], [3, 1.3, 0.1], [0, 1, 0], { lit: false }));
  const rotation = axisAngle([1, 0, 0], PITCH);
  const tan = Math.tan(FOV * Math.PI / 360);
  const probes = [[98, 127], [99, 127], [100, 127], [99, 131], [100, 131], [128, 127]];
  if (wideDepthRange) {
    Object.assign(oracle.doc.entities[0].components[1].data, { nearPlane: 0.002, farPlane: 200000 });
    probes.push([97, 126]);
    oracle.msaa = 1;
    oracle.counters = { 'render.depth.logarithmic': 1 };
  }
  // These reflected rays meet the red box's front face, close enough to its left edge that the lobe takes in the green wall behind it
  // as well, as a glossy floor does: each probe is the lobe's average of the two, at the depths each stands at. The rays that reach the
  // wall are a few in each pixel's lobe, and they read within a few levels of it on both backends: a temporal pass that clipped each
  // frame's history to its 3 x 3 neighbours dropped them, and the green read up to 37 under. A depth range of 1e8 puts the depth's
  // rounding on top: there the green wall's front is barely told from its back (it is ten units thick, 260 past the eye), and the box
  // takes some of the wall's share; the room is wider there, and the box's own share has to be right at that range all the same.
  const silhouette = wideDepthRange ? 35 : 10;
  const boxes = [
    { min: BOX.min, max: BOX.max, colour: [boxRed, 0, 0] },
    { min: [-150, 5, -270], max: [150, 135, -260], colour: [0, 1, 0] },
  ];
  oracle.expect = probes.map(([x, y]) => {
    const ray = rotate(rotation, norm([(2 * (x + 0.5) / SIZE - 1) * tan, (1 - 2 * (y + 0.5) / SIZE) * tan, -1]));
    const s = (FLOOR_TOP - EYE[1]) / ray[1], P = [EYE[0] + ray[0] * s, FLOOR_TOP, EYE[2] + ray[2] * s];
    const fresnel = 0.9 + 0.1 * Math.pow(1 - clamp01(-ray[1]), 5);
    const w = fresnel * (1 - roughness) ** 2;
    const lobe = lobeReflection({ P, view: ray, rough: roughness, boxes, project: oracle.lobe.project, eye: EYE, maxDistance: MAX_DISTANCE });
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(lobe.map((c) => clamp01(c * w))), tol: silhouette };
  });
  if (wideDepthRange) {
    // This mirror ray clears the red box on the left and passes above the backdrop; the lobe still takes in some of both.
    const [x, y] = [92, 121];
    const ray = rotate(rotation, norm([(2 * (x + 0.5) / SIZE - 1) * tan, (1 - 2 * (y + 0.5) / SIZE) * tan, -1]));
    const s = (FLOOR_TOP - EYE[1]) / ray[1], P = [EYE[0] + ray[0] * s, FLOOR_TOP, EYE[2] + ray[2] * s];
    const w = (0.9 + 0.1 * Math.pow(1 - clamp01(-ray[1]), 5)) * (1 - roughness) ** 2;
    const lobe = lobeReflection({ P, view: ray, rough: roughness, boxes, project: oracle.lobe.project, eye: EYE, maxDistance: MAX_DISTANCE });
    oracle.expect.push({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(lobe.map((c) => clamp01(c * w))), tol: silhouette });
  }
  oracle.about = 'A glossy floor near the red box\'s edge reflects the lobe\'s share of the box and of the green wall behind it';
  return oracle;
}

function orthographicDepth() {
  const scale = 100;
  const oracle = mirrorFloor({ id: 'oracle-ssr-orthographic-depth', metallic: 1, roughness: 0.05, floorBias: 1 });
  const cam = oracle.doc.entities.find(e => e.name === 'Camera');
  Object.assign(cam.components[1].data, { projectionType: 1, orthoSize: 800 * scale, farPlane: 2000 * scale });
  cam.components[0].data.position = { x: 0, y: 230 * scale, z: 280 * scale };
  cam.components[0].data.rotation = axisAngle([1, 0, 0], -60);
  const floor = oracle.doc.entities.find(e => e.name === 'Floor');
  floor.components[0].data.scale = { x: 18 * scale, y: 0.1 * scale, z: 18 * scale };
  const box = oracle.doc.entities.find(e => e.name === 'Box');
  Object.assign(box.components[0].data, {
    position: { x: 0, y: 270 * scale, z: -150 * scale }, scale: { x: 3 * scale, y: 5.4 * scale, z: 0.2 * scale },
  });
  box.components[1].data.color = { r: 0.9, g: 0, b: 0, a: 1 };
  const look = oracle.doc.entities.find(e => e.name === 'Look');
  Object.assign(look.components[1].data.effects[0].uniforms, { u_maxDistance: 900 * scale, u_thickness: 2 * scale });

  const fresnel = 0.9 + 0.1 * (1 - Math.sin(Math.PI / 3)) ** 5;
  const reflected = encodeLinear8([0.9 * fresnel * 0.95 ** 2, 0, 0]);
  const probe = (y, rgb) => ({ x: 128 / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 });
  // The floor rays at 115 and 125 meet the box. Below them the reflected
  // rays pass over its top, even though the box's image lies along the march.
  oracle.expect = [probe(115, reflected), probe(125, reflected), ...[135, 145, 165, 185].map(y => probe(y, [0, 0, 0]))];
  oracle.about = 'Large orthographic views preserve the order of depth along reflected rays';
  return oracle;
}

function faceOnEnvironment(enabled) {
  const id = `oracle-ssr-face-on-environment-${enabled ? 'on' : 'off'}`;
  const materialName = 'oracle-ssr-face-on-environment.esmaterial';
  const doc = scene(id, () => [
    camera(),
    mesh('Mirror', 'cube', [0, 0, 0], [1.6, 0.1, 1.6], [0, 0, 0], { material: `/scenes/${materialName}` }),
    ambient(1, [1, 1, 1], { environment: '/scenes/studio.esenv' }),
    volume([{ type: 'ssr', enabled: true, uniforms: { u_skyReflection: enabled ? 1 : 0, u_maxDistance: 400 } }]),
  ]);
  // The orthographic mirror faces the eye, and its black base leaves the
  // post-process environment sample as the only colour.
  const rgb = enabled ? [0, 1, 185] : [0, 0, 0];
  const expect = [[96, 100], [128, 128], [160, 150]].map(([x, y]) => ({
    x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 4,
  }));
  return { id, doc, colorSpace: 'linear', runtimeTextures: true, warm: true, msaa: 1, steps: 8, expect,
    ...(enabled ? {} : { uniform: true, count: [{ rgb, tol: 0, atLeast: SIZE * SIZE }] }),
    files: { [materialName]: material(1, 0.05) } };
}

function rebasedPlanarCapture() {
  const id = 'oracle-planar-capture-rebased';
  const doc = JSON.parse(readFileSync(new URL('../../fixtures/scenes/planar-reflection.esscene', import.meta.url), 'utf8'));
  doc.name = id;
  const receiver = doc.entities.find(item => item.name === 'Mirror');
  receiver.components.find(component => component.type === 'PlanarReflection').data.update = 2; // OnDemand
  const eye = doc.entities.find(item => item.name === 'Camera');
  const move = 2.2;
  const shift = move / 12; // The orthographic view spans 12 world units.
  return { id, doc, originStep: 2, warm: true,
    setField: { entity: eye.id, component: 'Transform', key: 'position.x', value: move, steps: 3 },
    expect: [
      { x: 0.390625 - shift, y: 0.41015625, rgb: [255, 0, 0], tol: 25 },
      { x: 0.390625 - shift, y: 0.56640625, rgb: [255, 0, 0], tol: 25 },
      { x: 0.60546875 - shift, y: 0.5234375, rgb: [0, 255, 0], tol: 25 },
    ], about: 'An on-demand planar reflection stays on its original world geometry after the camera crosses an origin boundary' };
}

function rebasedProbeCapture() {
  const id = 'oracle-probe-capture-parented-rebased';
  const doc = JSON.parse(readFileSync(new URL('../../fixtures/scenes/probe-capture.esscene', import.meta.url), 'utf8'));
  doc.name = id;
  const anchor = {
    id: 7, name: 'Distant room anchor', parent: null, children: [],
    visible: true, components: [{ type: 'Transform', data: { position: { x: 10_000_000_000, y: 0, z: 0 } } }],
  };
  for (const item of doc.entities) {
    item.parent = anchor.id;
    anchor.children.push(item.id);
    item.components.find(component => component.type === 'Transform').data.position.x += 400;
  }
  doc.entities.push(anchor);
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true, play: true, msaa: 1, steps: 60, stepWaitMs: 20,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: [
      { x: 0.645, y: 0.5, rgb: [144, 93, 32], tol: 20 },
      { x: 0.355, y: 0.5, rgb: [34, 93, 142], tol: 20 },
      { x: 0.5, y: 0.36, rgb: [92, 142, 91], tol: 20 },
    ], about: 'A distant capture samples the walls around its volume and preserves their directional lighting' };
}

export const REFLECTION_SCENES = [
  rebasedProbeCapture(),
  rebasedPlanarCapture(),
  mirrorFloor({ id: 'oracle-ssr-mirror', metallic: 1, roughness: 0.05 }),
  mirrorFloor({ id: 'oracle-ssr-glossy', metallic: 1, roughness: 0.4 }),
  mirrorFloor({ id: 'oracle-ssr-dielectric', metallic: 0, roughness: 0.05 }),
  mirrorFloor({ id: 'oracle-ssr-half', metallic: 1, roughness: 0.05, ssrIntensity: 0.5 }),
  mirrorFloor({ id: 'oracle-ssr-rough', metallic: 1, roughness: 0.9 }),
  glossyDepthEdge(),
  glossyDepthEdge(true),
  orthographicDepth(),
  faceOnEnvironment(true),
  faceOnEnvironment(false),
];
