// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  lights.mjs — oracle scenes for lights: a sphere's brightness is a formula.
 */
import { readFileSync } from 'node:fs';
import { scene, camera, entity, transform, mesh, sun, ambient, lamp, probe, SIZE } from './scene.mjs';
import { sunAim, axisAngle, smoothstep, dot, norm, encodeLinear8, encodeGamma8, inverseSquare, linearFalloff, srgbDecode } from './formulas.mjs';

/** A light's colour is authored as sRGB: a linear-light frame decodes it, a gamma frame uses it as it is. (MeshRenderer.color is linear already.) */
const lightColour = (colorSpace, c) => (colorSpace === 'linear' ? c.map(srgbDecode) : c);

const R = 50; // the builtin sphere is 100 units across

/** The normal of a ball of radius R, centred over the origin, at the point the camera sees at world (x, z). */
function ballNormal(x, z) {
  const r2 = x * x + z * z;
  if (r2 >= R * R) return null;
  return [x / R, Math.sqrt(R * R - r2) / R, z / R];
}

const BALL_PROBES = [[0, 0], [16, 0], [-16, 0], [0, 16], [0, -16], [30, 12], [-30, -12], [12, -34], [40, 0], [-40, 0]];

/**
 * A lit ball under a sun and one ambient light. Expected = albedo * (ambient + sun * max(N.L, 0)), sampled across the whole
 * disc: a wrong cosine, a flipped light direction or a lost channel each shows on a different probe.
 */
function ballUnderSun({ id, colorSpace, pitch, yaw, albedo, sunI, sunColor, ambientI, ambientColor }) {
  const aim = sunAim(pitch, yaw);
  const doc = scene(id, () => [
    camera(),
    mesh('Ball', 'sphere', [0, R, 0], [1, 1, 1], albedo),
    sun(aim, sunI, sunColor),
    ambient(ambientI, ambientColor),
  ]);
  const encode = colorSpace === 'linear' ? encodeLinear8 : encodeGamma8;
  const expect = BALL_PROBES.map(([x, z]) => {
    const p = probe(x, z), n = ballNormal(...p.at);
    const ac = lightColour(colorSpace, ambientColor), sc = lightColour(colorSpace, sunColor);
    const e = ac.map((c, k) => c * ambientI + sc[k] * sunI * Math.max(0, dot(n, aim.toLight)));
    return { x: p.x, y: p.y, rgb: encode(albedo.map((a, k) => a * e[k])), tol: 4 };
  });
  return { id, doc, colorSpace, expect, about: 'Lambert across a ball: albedo x (ambient + sun x N.L)' };
}

/** A flat floor with one point lamp over its middle: the falloff curve, sampled out along a radius. */
function floorUnderLamp({ id, colorSpace, height, intensity, light, fall }) {
  const floorTop = 5; // the 10-unit-thick slab's top face
  const doc = scene(id, () => [
    camera(),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [1, 1, 1]),
    lamp([0, floorTop + height, 0], intensity, [1, 1, 1], light),
  ]);
  const encode = colorSpace === 'linear' ? encodeLinear8 : encodeGamma8;
  const expect = [[0, 0], [40, 0], [-40, 0], [0, 70], [80, 0], [60, 60]].map(([x, z]) => {
    const p = probe(x, z), [wx, wz] = p.at;
    const toLamp = [-wx, height, -wz], dist = Math.hypot(...toLamp);
    const e = intensity * fall(dist) * Math.max(0, dot(norm(toLamp), [0, 1, 0]));
    return { x: p.x, y: p.y, rgb: encode([e, e, e]), tol: 4 };
  });
  return { id, doc, colorSpace, expect, about: 'Point lamp falloff over a floor' };
}

/**
 * A Toon floor under more lamps than the light block holds. One step and a black shade, so a lamp that faces the floor lights it by
 * its whole intensity and the answer is their sum: a shader that walks only the block's sixteen comes out at two thirds of it.
 */
function toonUnderManyLamps({ id, lamps, intensity }) {
  const material = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera(),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [1, 1, 1], { material: `/scenes/${material}` }),
    ...Array.from({ length: lamps }, () => lamp([0, 305, 0], intensity, [1, 1, 1], { radius: 4000, falloff: 0.001 })),
  ]);
  const rgb = encodeLinear8([lamps * intensity, lamps * intensity, lamps * intensity]);
  const expect = [[0, 0], [40, 0], [-40, 0], [0, 40], [0, -40]].map(([x, z]) => {
    const p = probe(x, z);
    return { x: p.x, y: p.y, rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect, uniform: true, count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:toon', blendMode: 0, depthTest: true,
      properties: { u_bands: 1, u_shadeColor: { r: 0, g: 0, b: 0, a: 1 }, u_specThreshold: 1 } } },
    about: 'Toon is lit by every lamp of the scene, past the sixteen of the light block' };
}

/**
 * A Toon floor with a two-colour ramp (red in its left half, green in its right) under one sun: facing the sun reads the right half,
 * turned from it the left. A ramp read backwards, or not at all, shows the wrong colour or white.
 */
function toonRamp({ id, pitch, colour }) {
  const material = `${id}_m0.esmaterial`, aim = sunAim(pitch, 0);
  const doc = scene(id, () => [
    camera(),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [1, 1, 1], { material: `/scenes/${material}` }),
    sun(aim, 0.8),
  ]);
  const rgb = encodeLinear8(colour.map((c) => c * 0.8));
  const expect = [[0, 0], [40, 0], [-40, 40]].map(([x, z]) => {
    const p = probe(x, z);
    return { x: p.x, y: p.y, rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect, runtimeTextures: true, warm: true, uniform: true, count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:toon', blendMode: 0, depthTest: true,
      properties: { u_rampMap: 'oracle-toon-ramp.png', u_rampStrength: 1, u_specThreshold: 1 } } },
    about: 'A Toon ramp is read from turned-away on its left to facing on its right' };
}

/**
 * A Toon floor whose face picture (left half 0.25, right half 0.75: how far round a lamp may go) is read under a sun that stands
 * level with the floor's own +Z, turned `yaw` toward its +X or -X. The floor is the mesh's top face, so nothing but the picture
 * decides: past 0.75 of the way round both halves are shaded, between the two only the 0.75 half is lit.
 */
function toonFace({ id, yaw, left, right }) {
  const material = `${id}_m0.esmaterial`;
  const aim = sunAim(30, yaw);
  const doc = scene(id, () => [
    camera(),
    mesh('Face', 'cube', [0, 0, 0], [4, 0.1, 4], [1, 1, 1], { material: `/scenes/${material}` }),
    sun(aim, 0.8),
  ]);
  const expect = [[-50, 0, left], [50, 0, right]].map(([x, z, lit]) => {
    const p = probe(x, z), e = lit * 0.8;
    return { x: p.x, y: p.y, rgb: encodeLinear8([e, e, e]), tol: 3 };
  });
  // One colour is the whole answer where both halves agree: the count says something drew it.
  const one = left === right ? { uniform: true, count: [{ rgb: expect[0].rgb, tol: 3, atLeast: SIZE * SIZE }] } : {};
  return { id, doc, colorSpace: 'linear', expect, ...one, runtimeTextures: true, warm: true,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:toon', blendMode: 0, depthTest: true,
      properties: { u_faceMap: 'oracle-toon-face.png', u_faceStrength: 1, u_specThreshold: 1, u_shadeColor: { r: 0, g: 0, b: 0, a: 1 } } } },
    about: 'A face picture shades by how far round the lamp is from the mesh\'s front, mirrored for the other side' };
}

/**
 * A Toon ball with a red outline 20 pixels wide in a 1080-line view, 4.7 in this frame: red just past the ball's edge, nothing a
 * few pixels further out, and the lit white ball (never the line) in the middle.
 */
function toonOutline() {
  const id = 'oracle-toon-outline', material = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera(),
    mesh('Ball', 'sphere', [0, R, 0], [1, 1, 1], [1, 1, 1], { material: `/scenes/${material}` }),
    sun(sunAim(90, 0), 0.8),
  ]);
  const lit = encodeLinear8([0.8, 0.8, 0.8]);
  const expect = [[0, 0, lit], [52, 0, [255, 0, 0]], [-52, 0, [255, 0, 0]], [0, 52, [255, 0, 0]], [60, 0, [0, 0, 0]]].map(([x, z, rgb]) => {
    const p = probe(x, z);
    return { x: p.x, y: p.y, rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:toon', blendMode: 0, depthTest: true,
      properties: { u_bands: 1, u_specThreshold: 1, u_outlineWidth: 20, u_outlineColor: { r: 1, g: 0, b: 0, a: 1 } } } },
    about: 'A Toon outline shows just past the silhouette and nowhere over the surface' };
}

/**
 * A black Toon ball over nothing, with a green edge light 20 pixels wide in a 1080-line view (4.7 here): green just inside the
 * silhouette, where something far lies just past it, and not in the middle.
 */
function toonEdgeLight() {
  const id = 'oracle-toon-edge-light', material = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera(),
    mesh('Ball', 'sphere', [0, R, 0], [1, 1, 1], [1, 1, 1], { material: `/scenes/${material}` }),
  ]);
  const expect = [[0, 0, [0, 0, 0]], [48, 0, [0, 255, 0]], [-48, 0, [0, 255, 0]], [0, 48, [0, 255, 0]], [40, 0, [0, 0, 0]], [56, 0, [0, 0, 0]]].map(([x, z, rgb]) => {
    const p = probe(x, z);
    return { x: p.x, y: p.y, rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', warm: true, expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:toon', blendMode: 0, depthTest: true,
      properties: { u_specThreshold: 1, u_edgeLightWidth: 20, u_edgeLightColor: { r: 0, g: 1, b: 0, a: 1 } } } },
    about: 'A Toon edge light shows where something farther lies just past the surface, and nowhere else' };
}

/**
 * A black Toon ball under one sun from straight above with a red hair ring at no shift: seen from above, the ring is where the
 * ball's own up lies across the eye, which seen from above is the middle and not the rim.
 */
function toonHairRing() {
  const id = 'oracle-toon-hair-ring', material = `${id}_m0.esmaterial`;
  const doc = scene(id, () => [
    camera(),
    mesh('Ball', 'sphere', [0, R, 0], [1, 1, 1], [0, 0, 0], { material: `/scenes/${material}` }),
    sun(sunAim(90, 0), 0.8),
  ]);
  const expect = [[8, 0, [255, 0, 0]], [-8, 0, [255, 0, 0]], [30, 0, [0, 0, 0]], [48, 0, [0, 0, 0]]].map(([x, z, rgb]) => {
    const p = probe(x, z);
    return { x: p.x, y: p.y, rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:toon', blendMode: 0, depthTest: true,
      properties: { u_bands: 1, u_specThreshold: 1, u_hairRing: 2, u_hairRingColor: { r: 1, g: 0, b: 0, a: 1 }, u_hairRingShift: 0, u_hairRingBreak: 0, u_hairRingWidth: 0.4 } } },
    about: 'A Toon hair ring is a band where the surface up lies across the line of sight' };
}

/** A ball under an ambient light with a hemisphere: sky colour from above, ground colour from below, blended by the facing. */
function ballUnderHemisphere({ id, colorSpace, albedo, intensity, sky, ground }) {
  const doc = scene(id, () => [
    camera(),
    mesh('Ball', 'sphere', [0, R, 0], [1, 1, 1], albedo),
    ambient(intensity, sky, { hemisphere: true, groundColor: { r: ground[0], g: ground[1], b: ground[2], a: 1 } }),
  ]);
  const encode = colorSpace === 'linear' ? encodeLinear8 : encodeGamma8;
  const skyC = lightColour(colorSpace, sky), groundC = lightColour(colorSpace, ground);
  const expect = BALL_PROBES.map(([x, z]) => {
    const p = probe(x, z), n = ballNormal(...p.at), up = 0.5 + 0.5 * n[1];
    const e = skyC.map((c, k) => intensity * (c * up + groundC[k] * (1 - up)));
    return { x: p.x, y: p.y, rgb: encode(albedo.map((a, k) => a * e[k])), tol: 4 };
  });
  return { id, doc, colorSpace, expect, about: 'Hemisphere ambient: sky x (0.5 + 0.5 N.y) + ground x (0.5 - 0.5 N.y)' };
}

/**
 * A spot lamp straight over a floor. `innerAngle` and `outerAngle` are the cone's FULL angles: the light is full strength inside
 * the inner half-angle, gone outside the outer one, and smoothstep between them in the cosine of the angle off the axis.
 */
function floorUnderSpot({ id, height, intensity, inner, outer, reach }) {
  const floorTop = 5;
  const doc = scene(id, () => [
    camera(),
    mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], [1, 1, 1]),
    lamp([0, floorTop + height, 0], intensity, [1, 1, 1], { type: 3, radius: reach, falloff: 1, innerAngle: inner, outerAngle: outer }),
  ]);
  // The lamp's rotation belongs to its Transform: aim it down its own -Z.
  const lampEntity = doc.entities.find((e) => e.name === 'Lamp');
  lampEntity.components[0].data.rotation = axisAngle([1, 0, 0], -90);
  const cosInner = Math.cos((inner * 0.5 * Math.PI) / 180), cosOuter = Math.cos((outer * 0.5 * Math.PI) / 180);
  const expect = [0, 10, 20, 30, 40, 50, 65].map((x) => {
    const p = probe(x, 0), [wx, wz] = p.at;
    const toLamp = [-wx, height, -wz], dist = Math.hypot(...toLamp);
    const cosine = height / dist;
    const cone = cosInner > cosOuter ? smoothstep(cosOuter, cosInner, cosine) : Number(cosine >= cosOuter);
    const e = intensity * linearFalloff(dist, reach, 0, 1) * cone * (height / dist);
    return { x: p.x, y: p.y, rgb: encodeLinear8([e, e, e]), tol: 4 };
  });
  return { id, doc, colorSpace: 'linear', expect, about: 'Spot cone: smoothstep(cos outer/2, cos inner/2, cos off-axis)' };
}

function parentedClockSun() {
  const id = 'oracle-parented-clock-sun';
  const albedo = [0.5, 0.5, 0.5];
  const doc = scene(id, () => {
    const rig = entity('Sun rig', [transform([0, 0, 0], axisAngle([1, 0, 0], 130), [1.7, 0.25, 3])]);
    const light = sun(sunAim(90, 0), 1, [1, 1, 1], { meshShadows: false });
    light.parent = rig.id;
    rig.children.push(light.id);
    return [
      camera(), rig, light,
      mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], albedo),
      entity('Noon', [{ type: 'TimeOfDay', data: { hour: 12, daySeconds: 0, latitude: 0, declination: 0, north: 0, drive: 1 } }]),
    ];
  });
  // Equatorial noon at equinox: the sun is straight up, at full intensity, with the clock's daylight tint.
  const rgb = encodeLinear8(lightColour('linear', [1, 0.97, 0.94]).map((channel, i) => channel * albedo[i]));
  // The lit floor fills the view: declared one colour, or a uniform frame reads as a bare clear.
  return { id, doc, colorSpace: 'linear', play: true, expect: [{ x: 0.5, y: 0.5, rgb, tol: 4 }],
    uniform: true, count: [{ rgb, tol: 4, atLeast: SIZE * SIZE }],
    about: 'The clock aims a nested sun in world space through a rotated and nonuniformly scaled parent' };
}

function clockWithDirectionalFill() {
  const id = 'oracle-clock-directional-fill';
  const fill = [
    { aim: sunAim(38, 90), strength: 0.85, color: [1, 0.55, 0.24] },
    { aim: sunAim(38, -90), strength: 0.70, color: [0.25, 0.8, 1] },
  ];
  const albedo = [0.74, 0.74, 0.74];
  const backdrop = [0.024, 0.03, 0.04];
  // At the crossover between sun and moon the clock's key light contributes zero.
  const hour = 6 - Math.asin(0.03) * 12 / Math.PI;
  const doc = scene(id, () => [
    camera(),
    mesh('Unlit backdrop', 'cube', [0, -15, 0], [3, 0.1, 3], backdrop, { lit: false }),
    mesh('Stone', 'sphere', [0, R, 0], [1, 1, 1], albedo),
    sun(sunAim(90, 0), 1, [1, 1, 1], { meshShadows: true }),
    ...fill.map(({ aim, strength, color }) => sun(aim, strength, color, { meshShadows: false })),
    entity('Sun to moon transition', [{ type: 'TimeOfDay', data: { hour, daySeconds: 0, latitude: 0, declination: 0, north: 0, drive: 1 } }]),
  ]);
  const expect = BALL_PROBES.map(([x, z]) => {
    const p = probe(x, z), normal = ballNormal(...p.at);
    const rgb = albedo.map((value, i) => value * fill.reduce((sum, { aim, strength, color }) =>
      sum + srgbDecode(color[i]) * strength * Math.max(0, dot(normal, aim.toLight)), 0));
    return { x: p.x, y: p.y, rgb: encodeLinear8(rgb), tol: 4 };
  });
  expect.push({ x: 0.12, y: 0.12, rgb: encodeLinear8(backdrop), tol: 3 });
  return { id, doc, colorSpace: 'linear', play: true, expect,
    about: 'Independent directional fill retains its brightness and hue while the clock runs the key light through twilight' };
}

function rebasedSpriteLight(moved) {
  const id = `oracle-sprite-point-light-rebased${moved ? '-moved' : ''}`;
  const colour = [1, 0.45, 0.14];
  let light;
  const doc = scene(id, () => {
    const high = 100000000;
    const eye = camera({ orthoSize: 4, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([0, high, 10]);
    const surface = entity('Sprite lit by the lamp', [transform([0, high, 0]), { type: 'Sprite', data: {
      size: { x: 8, y: 8 }, lit: true, enabled: true,
    } }]);
    const anchor = entity('World anchor', [transform([0, high, 0])]);
    light = lamp([0, 1.5, 0], 1, colour, { radius: 1.25, innerRadius: 0.125, falloff: 1 });
    anchor.children = [light.id];
    light.parent = anchor.id;
    return [eye, surface, anchor, light];
  });
  const y = moved ? 0.6875 : 0.3125;
  return { id, doc, originStep: 128, colorSpace: 'linear', warm: true,
    expect: [
      { x: 0.5, y, rgb: colour.map(c => Math.round(c * 255)), tol: 3 },
      { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 3 },
      { x: 0.5, y: 1 - y, rgb: [0, 0, 0], tol: 3 },
    ],
    ...(moved ? { setField: { entity: light.id, component: 'Transform', key: 'position.y', value: -1.5, steps: 3 } } : {}),
    about: 'A point light retains a parent-relative offset smaller than one world-position float step',
  };
}

function overlappingLightCookies(capped) {
  const id = `oracle-overlapping-light-cookies${capped ? '-capped' : ''}`;
  const cookie = { radius: 400, innerRadius: 200, cookie: '/scenes/light-cookie/cookie.png', cookieSize: { x: 400, y: 400 } };
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 300, clearFlags: 3 });
    eye.components[0] = transform([0, 0, 10]);
    const red = lamp([0, 0, 0], capped ? 0.5 : 1, [1, 0, 0], cookie);
    red.components[0] = transform([0, 0, 0], axisAngle([0, 0, 1], -90));
    return [eye, entity('Lit sprite', [transform([0, 0, 0]), { type: 'Sprite', data: {
      size: { x: 600, y: 600 }, lit: true, enabled: true,
    } }]), lamp([0, 0, 0], 1, [0, 1, 0], cookie), red];
  });
  return { id, doc, colorSpace: 'linear', warm: true,
    ...(capped ? { quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { loopLights: 1, tiledLights: 0 } } } } : {}),
    expect: [
      { x: 1 / 3, y: 1 / 3, rgb: [0, 255, 0], tol: 12 },
      { x: 2 / 3, y: 1 / 3, rgb: capped ? [0, 0, 0] : [255, 0, 0], tol: capped ? 3 : 12 },
      ...[1 / 3, 2 / 3].map(x => ({ x, y: 2 / 3, rgb: [0, 0, 0], tol: 3 })),
    ],
    about: capped ? 'A dropped light cannot replace the cookie of a light at the same position'
      : 'Two co-located lights keep the colours and rotations of their own cookies',
  };
}

function rebasedProbe(reflection) {
  const id = `oracle-${reflection ? 'reflection' : 'light'}-probe-rebased`;
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 4, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([100000000, 0, 10]);
    const anchor = entity('World anchor', [transform([100000000, 0, 0])]);
    const halfExtents = { x: 1.2, y: 1.2, z: 1.2 };
    const volume = entity('Baked probe', [transform([-2, 0, 0]), reflection
      ? { type: 'ReflectionProbe', data: { reflection: '/scenes/reflect-atlas.esenv', halfExtents, slot: 1, enabled: true } }
      : { type: 'LightProbeVolume', data: { probes: '/scenes/probe-red.esprobes', halfExtents, enabled: true } }]);
    const receivers = [-2, 2].map(x => mesh(x < 0 ? 'Inside' : 'Outside', 'cube', [x, 0, 0], [1.6, 1.6, 1], [1, 1, 1], {
      mesh: '/scenes/shadow-quad.esmesh', ...(reflection ? { material: '/scenes/mat-env/mirror.esmaterial' } : {}),
    }));
    const children = [volume, ...receivers];
    anchor.children = children.map(child => child.id);
    for (const child of children) child.parent = anchor.id;
    if (reflection) return [eye, anchor, ...children, ambient(1, [1, 1, 1], { environment: '/scenes/studio.esenv' })];
    return [eye, anchor, ...children];
  });
  return { id, doc, originStep: 128, warm: true, expect: [
    { x: 0.25, y: 0.5, rgb: [255, 0, 0], tol: 30 },
    { x: 0.75, y: 0.5, rgb: reflection ? [0, 228, 0] : [0, 0, 0], tol: 30 },
  ], about: `A parented ${reflection ? 'reflection' : 'light'} probe keeps its local box far from the world origin` };
}

function rebasedRadiance2D(emissiveSprite) {
  const id = `oracle-radiance2d-${emissiveSprite ? 'glow' : 'emitter'}-rebased`;
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 4, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([100000000, 0, 10]);
    const anchor = entity('World anchor', [transform([100000000, 0, 0])]);
    const surface = entity('Lit surface', [transform([0, 0, 0]), { type: 'Sprite', data: {
      size: { x: 560 / 75, y: 560 / 75 }, lit: true, enabled: true,
    } }]);
    const wall = entity('Divider', [transform([0.8, 0, 0]), { type: 'ShadowCaster2D', data: {
      size: { x: 0.4, y: 8 }, enabled: true,
    } }]);
    const size = { x: 40 / 75, y: 40 / 75 };
    const source = entity('Ember', [transform([-2, 0, 0]), emissiveSprite
      ? { type: 'Sprite', data: { size, order: 1, material: '/scenes/radiance2d-glow/ember.esmaterial', enabled: true } }
      : { type: 'Emitter2D', data: { size, color: { r: 1, g: 0.55, b: 0.2, a: 1 }, intensity: 6, enabled: true } }]);
    const gi = entity('Indirect lighting', [{ type: 'GlobalIllumination2D', data: {
      intensity: 1, resolution: 0.5, bounce: 1, enabled: true,
    } }]);
    const children = [surface, wall, source];
    anchor.children = children.map(child => child.id);
    for (const child of children) child.parent = anchor.id;
    return [eye, anchor, ...children, gi];
  });
  return { id, doc, originStep: 128, warm: true, steps: 30, expect: [
    { x: 0.35, y: 0.5, rgb: [255, 175, 64], tol: 30 },
    { x: 0.5, y: 0.5, rgb: [129, 71, 26], tol: 25 },
    { x: 0.85, y: 0.3, rgb: [6, 3, 1], tol: 10 },
  ], about: `A parented ${emissiveSprite ? 'emissive sprite' : 'emitter'} and wall keep their positions in 2D indirect lighting` };
}

function rebasedTileShadow() {
  const id = 'oracle-tilemap-shadow-rebased';
  const doc = JSON.parse(readFileSync(new URL('../../fixtures/scenes/tilemap-shadow2d.esscene', import.meta.url), 'utf8'));
  doc.name = id;
  const anchor = { id: 4, name: 'World anchor', parent: null, visible: true,
    components: [transform([1000000000, 0, 0])], children: doc.entities.map(item => item.id) };
  for (const item of doc.entities) {
    item.parent = anchor.id;
    item.components.find(component => component.type === 'Transform').data.position.x += 24;
  }
  const layer = doc.entities[1].components.find(component => component.type === 'TilemapLayer');
  layer.data.tileset = '/scenes/tilemap-flip/atlas.png';
  doc.entities.push(anchor);
  return { id, doc, originStep: 128, warm: true, expect: [
    { x: 0.175, y: 0.5, rgb: [236, 236, 236], tol: 30 },
    { x: 0.6, y: 0.4, rgb: [0, 187, 0], tol: 40 },
    { x: 0.8625, y: 0.5, rgb: [0, 0, 0], tol: 30 },
    { x: 0.5, y: 0.15, rgb: [187, 187, 187], tol: 40 },
  ], about: 'A tile layer and its shadows match the near-origin fixture after moving the scene under a far parent' };
}

function rebasedRadianceBounce() {
  const id = 'oracle-radiance2d-bounce-rebased';
  const doc = JSON.parse(readFileSync(new URL('../../fixtures/scenes/radiance2d-bounce.esscene', import.meta.url), 'utf8'));
  doc.name = id;
  const eye = doc.entities.find(item => item.name === 'Camera');
  eye.components.find(component => component.type === 'Transform').data.position.x = 255;
  for (const item of doc.entities) {
    const pose = item.components.find(component => component.type === 'Transform');
    if (item !== eye && pose) pose.data.position.x += 257;
  }
  return { id, doc, originStep: 256, warm: true, steps: 30,
    setField: { entity: eye.id, component: 'Transform', key: 'position.x', value: 257, steps: 1 },
    expect: [
      { x: 0.667, y: 0.667, rgb: [9, 9, 9], tol: 6 },
      { x: 0.75, y: 0.833, rgb: [11, 11, 11], tol: 6 },
    ], about: '2D walls sample the previous frame of bounced light at the same world position on the first frame after rebasing' };
}

export const LIGHT_SCENES = [
  rebasedRadianceBounce(),
  rebasedTileShadow(),
  rebasedRadiance2D(false),
  rebasedRadiance2D(true),
  rebasedProbe(false),
  rebasedProbe(true),
  parentedClockSun(),
  clockWithDirectionalFill(),
  rebasedSpriteLight(false),
  rebasedSpriteLight(true),
  overlappingLightCookies(false),
  overlappingLightCookies(true),
  ballUnderSun({ id: 'oracle-lambert-sun', colorSpace: 'linear', pitch: 50, yaw: 30, albedo: [0.9, 0.5, 0.2], sunI: 1.5, sunColor: [1, 1, 1], ambientI: 0.1, ambientColor: [1, 1, 1] }),
  ballUnderSun({ id: 'oracle-lambert-sun-gamma', colorSpace: 'gamma', pitch: 50, yaw: 30, albedo: [0.9, 0.5, 0.2], sunI: 1.0, sunColor: [1, 1, 1], ambientI: 0.1, ambientColor: [1, 1, 1] }),
  ballUnderSun({ id: 'oracle-sun-colour', colorSpace: 'linear', pitch: 35, yaw: -60, albedo: [0.8, 0.8, 0.8], sunI: 2, sunColor: [1, 0.5, 0.25], ambientI: 0.2, ambientColor: [0.4, 0.6, 1] }),
  floorUnderLamp({ id: 'oracle-point-linear', colorSpace: 'linear', height: 100, intensity: 1.2, light: { radius: 400, falloff: 1 }, fall: (d) => linearFalloff(d, 400, 0, 1) }),
  floorUnderLamp({ id: 'oracle-point-linear-gamma', colorSpace: 'gamma', height: 100, intensity: 0.9, light: { radius: 400, falloff: 1 }, fall: (d) => linearFalloff(d, 400, 0, 1) }),
  ballUnderSun({ id: 'oracle-sun-colour-gamma', colorSpace: 'gamma', pitch: 35, yaw: -60, albedo: [0.8, 0.8, 0.8], sunI: 0.9, sunColor: [1, 0.5, 0.25], ambientI: 0.2, ambientColor: [0.4, 0.6, 1] }),
  floorUnderLamp({ id: 'oracle-point-linear-curve', colorSpace: 'linear', height: 100, intensity: 1.2, light: { radius: 400, falloff: 2.5 }, fall: (d) => linearFalloff(d, 400, 0, 2.5) }),
  floorUnderLamp({ id: 'oracle-point-isq', colorSpace: 'linear', height: 100, intensity: 0.8, light: { radius: 800, inverseSquare: true }, fall: (d) => inverseSquare(d, 800, 100) }),
  toonUnderManyLamps({ id: 'oracle-toon-many-lamps', lamps: 24, intensity: 1 / 30 }),
  toonRamp({ id: 'oracle-toon-ramp-facing', pitch: 90, colour: [0, 1, 0] }),
  toonRamp({ id: 'oracle-toon-ramp-turned', pitch: -60, colour: [1, 0, 0] }),
  toonFace({ id: 'oracle-toon-face-front', yaw: 0, left: 1, right: 1 }),
  toonFace({ id: 'oracle-toon-face-side', yaw: 90, left: 0, right: 1 }),
  toonFace({ id: 'oracle-toon-face-other-side', yaw: -90, left: 1, right: 0 }),
  toonOutline(),
  toonEdgeLight(),
  toonHairRing(),
  ballUnderHemisphere({ id: 'oracle-hemisphere', colorSpace: 'linear', albedo: [0.8, 0.8, 0.8], intensity: 1.2, sky: [0.3, 0.5, 1], ground: [0.6, 0.4, 0.2] }),
  ballUnderHemisphere({ id: 'oracle-hemisphere-gamma', colorSpace: 'gamma', albedo: [0.8, 0.8, 0.8], intensity: 1.0, sky: [0.3, 0.5, 1], ground: [0.6, 0.4, 0.2] }),
  floorUnderSpot({ id: 'oracle-spot-cone', height: 100, intensity: 0.6, inner: 20, outer: 50, reach: 600 }),
  floorUnderSpot({ id: 'oracle-spot-hard-cone', height: 100, intensity: 0.6, inner: 40, outer: 40, reach: 600 }),
  floorUnderSpot({ id: 'oracle-spot-crossed-cone', height: 100, intensity: 0.6, inner: 70, outer: 40, reach: 600 }),
];
