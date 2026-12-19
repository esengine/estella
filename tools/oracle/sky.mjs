// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  sky.mjs — oracle scenes for the Sky Atmosphere dome.
 *
 * The dome is Nishita's single-scattering model: Rayleigh and Mie scattering through an exponential atmosphere, the sun's light
 * attenuated on its way in and the view ray attenuated on its way out, with the Rayleigh and Henyey-Greenstein phase functions
 * (Nishita et al. 1993; Scratchapixel's "Simulating the Colors of the Sky", whose constants these are). The shader integrates it
 * with 16 view steps and 4 light steps, which is what a frame can afford; the reference here integrates the same integral with
 * hundreds, so a disagreement is the shader's integration, or its structure, and not the model.
 *
 * Probes keep clear of the sun's disc and its glow, and the scenes carry no clouds, no moon and no stars (the sun is well up).
 */
import { scene, camera, mesh, sun, ambient, lamp, probe, probeFrom, turnPlanetScene, HALF, SIZE } from './scene.mjs';
import { entity, transform, volume } from './scene.mjs';
import { axisAngle, mulQ, rotate, norm, dot, encodeLinear8, clamp01, smoothstep, srgbDecode, srgbEncode, sunAim, scale, pbrNeutral, acesNarkowicz, highlightCompression } from './formulas.mjs';

const R_E = 6360, R_A = 6420;
const BETA_R = [0.0058, 0.0135, 0.0331], BETA_M = 0.021, H_R = 8, H_M = 1.2, SUN_I = 22, G = 0.76, SKY_GLOW = 0.03;
// Ozone absorbs and scatters nothing; per kilometre at its densest, 25 km up, thinning to nothing 15 km either side (Hillaire 2020).
// Integrated here sample by sample along the whole path, where the shader takes the layer's crossing in closed form.
const BETA_O = [0.00065, 0.001881, 0.000085];
const ozone = (h) => Math.max(0, 1 - Math.abs(h - 25) / 15);

const sphereFar = (o, d, r) => {
  const b = dot(o, d), disc = b * b - (dot(o, o) - r * r);
  return disc < 0 ? -1 : -b + Math.sqrt(disc);
};
const sphereNear = (o, d, r) => {
  const b = dot(o, d), disc = b * b - (dot(o, o) - r * r);
  return disc < 0 ? -1 : -b - Math.sqrt(disc);
};
const along = (o, d, t) => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
const height = (p) => Math.hypot(...p) - R_E;

/** The air between p and the top of the atmosphere along d as (Rayleigh, Mie, ozone) optical depth, or null when the planet is in the way. */
function lightDepth(p, d, steps) {
  if (sphereFar(p, d, R_E) > 0 && sphereNear(p, d, R_E) >= 0) return null;
  const len = sphereFar(p, d, R_A), ds = len / steps;
  let r = 0, m = 0, o = 0;
  for (let j = 0; j < steps; j++) {
    const h = height(along(p, d, ds * (j + 0.5)));
    r += Math.exp(-h / H_R) * ds; m += Math.exp(-h / H_M) * ds; o += ozone(h) * ds;
  }
  return [r, m, o];
}

/** `beta` is the air's Rayleigh coefficients per km: the Earth's unless an Air Colour and Air Density say otherwise. */
export function scatterRef(dir, sun, alt, haze, N = 480, M = 96, beta = BETA_R, stopAtGround = alt > R_A - R_E) {
  const BETA_R = beta;
  const o = [0, R_E + alt, 0], start = Math.max(0, sphereNear(o, dir, R_A));
  const ground = stopAtGround ? sphereNear(o, dir, R_E) : -1;
  const end = ground > 0 ? ground : sphereFar(o, dir, R_A);
  if (end <= start) return [0, 0, 0];
  const ds = (end - start) / N, mu = dot(dir, sun);
  const phaseR = (3 / (16 * Math.PI)) * (1 + mu * mu);
  const phaseM = (3 / (8 * Math.PI)) * (((1 - G * G) * (1 + mu * mu)) / ((2 + G * G) * Math.pow(1 + G * G - 2 * G * mu, 1.5)));
  let odR = 0, odM = 0, odO = 0;
  const sumR = [0, 0, 0], sumM = [0, 0, 0], sumG = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const p = along(o, dir, start + ds * (i + 0.5)), h = height(p);
    const dR = Math.exp(-h / H_R) * ds, dM = Math.exp(-h / H_M) * ds, dO = ozone(h) * ds;
    const midR = odR + dR * 0.5, midM = odM + dM * 0.5, midO = odO + dO * 0.5;
    odR += dR; odM += dM; odO += dO;
    const ol = lightDepth(p, sun, M);
    if (!ol) continue;
    const fromSun = BETA_R.map((b, k) => Math.exp(-(b * ol[0] + BETA_M * haze * 1.1 * ol[1] + BETA_O[k] * ol[2])));
    const grey = (fromSun[0] + fromSun[1] + fromSun[2]) / 3;
    for (let k = 0; k < 3; k++) {
      const toEye = Math.exp(-(BETA_R[k] * midR + BETA_M * haze * 1.1 * midM + BETA_O[k] * midO));
      const attn = toEye * fromSun[k];
      sumR[k] += attn * dR; sumM[k] += attn * dM;
      sumG[k] += toEye * (fromSun[k] + grey) * 0.5 * (BETA_R[k] * dR + BETA_M * haze * dM);
    }
  }
  return sumR.map((r, k) => (r * BETA_R[k] * phaseR + sumM[k] * BETA_M * haze * phaseM + sumG[k] * SKY_GLOW) * SUN_I);
}

/** What the composite shows of that radiance: x 0.55 x brightness, dimmed below the horizon (a cloud-free day, so no night glow). */
export function domeRef(dir, sun, { altitude, haze, intensity, beta = BETA_R }) {
  const dip = Math.acos(R_E / (R_E + altitude));
  const horizon = -Math.sin(dip);
  const azimuth = Math.atan2(dir[0], dir[2]);
  const ray = dir[1] >= horizon ? dir : [Math.cos(dip) * Math.sin(azimuth), horizon, Math.cos(dip) * Math.cos(azimuth)];
  const col = scatterRef(ray, sun, altitude, haze, 480, 96, beta).map((v) => v * 0.55 * intensity);
  const below = 1 - 0.75 * smoothstep(0, 0.3, horizon - dir[1]);
  return col.map((v) => v * below);
}

const FOV = 70;
/** The world direction a pixel of a perspective camera, pitched `pitch` degrees up and turned `yaw` about Y, looks along. */
function pixelDir(i, j, pitch, yaw, fov = FOV) {
  const t = Math.tan((fov * Math.PI) / 360);
  const nx = (2 * (i + 0.5)) / SIZE - 1, ny = 1 - (2 * (j + 0.5)) / SIZE;
  const q = axisAngle([0, 1, 0], yaw), p = axisAngle([1, 0, 0], pitch);
  const cam = norm([nx * t, ny * t, -1]);
  return norm(rotate(q, rotate(p, cam)));
}
const cameraQuat = (pitch, yaw) => {
  const a = axisAngle([0, 1, 0], yaw), b = axisAngle([1, 0, 0], pitch);
  return { w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z, x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w };
};

/** The share of pixel (x, y) inside the sun's disc: its soft edge averaged over the pixel's area, as the sky draws a disc under 2.5 pixels wide. */
function sunDiscShare(x, y, sun, { pitch, yaw, fov = FOV, size = 1, steps = 32 }) {
  const [inner, outer] = [0.425, 0.575].map(edge => (2 * Math.sin((0.265 * size * edge * Math.PI) / 180)) ** 2);
  let share = 0;
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      const ray = pixelDir(x + (i + 0.5) / steps - 0.5, y + (j + 0.5) / steps - 0.5, pitch, yaw, fov);
      share += 1 - smoothstep(inner, outer, ray.reduce((sum, value, k) => sum + (value - sun[k]) ** 2, 0));
    }
  }
  return share / steps ** 2;
}

const sunVector = (elevation, azimuth) => {
  const el = (elevation * Math.PI) / 180, az = (azimuth * Math.PI) / 180;
  return [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
};

/** The sun's light by the time it reaches the viewer (the disc's colour): the transmittance along the sun's own ray. */
function sunTransmittance(sun, alt, haze, beta = BETA_R) {
  const od = lightDepth([0, R_E + alt, 0], sun, 256);
  if (!od) return [0, 0, 0];
  return beta.map((b, k) => Math.exp(-(b * od[0] + BETA_M * haze * 1.1 * od[1] + BETA_O[k] * od[2])));
}

function twilightAirglow(dir, sun) {
  const night = 1 - smoothstep(-0.10, 0.12, sun[1]);
  const nearHorizon = (1 - Math.max(dir[1], 0)) ** 3;
  const zenith = [0.003, 0.006, 0.02].map(srgbDecode);
  const horizon = [0.016, 0.024, 0.06].map(srgbDecode);
  return zenith.map((value, i) => night * (value * (1 - nearHorizon) + horizon[i] * nearHorizon));
}

function skyDome({ id, colorSpace = 'linear', elevation, azimuth, pitch, yaw, nearPlane = 1, farPlane = 2000, haze = 1, intensity = 0.5, tol = 18, grid = 5,
  glow = false, sunBrightness = 40, disc = glow, minElevation = 10, maxElevation = 90, twilight = false, altitude = 0.1,
  fov = FOV, quality, air = null }) {
  // An air of another colour: { color: [r, g, b], density }, whose Rayleigh coefficients are colour x 0.0331 x density per km (airScatter.ts).
  const beta = air ? air.color.map((c) => c * 0.0331 * air.density) : BETA_R;
  const sun = sunVector(elevation, azimuth);
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, nearPlane, farPlane }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: { u_clouds: 0, u_sunElevation: elevation, u_sunAzimuth: azimuth, u_haze: haze, u_intensity: intensity, u_altitude: altitude, u_sunBrightness: sunBrightness,
      ...(twilight ? { u_moon: 0, u_stars: 0 } : {}), ...(air ? { u_airDensity: air.density } : {}) },
      ...(air ? { colors: { u_airColor: { r: air.color[0], g: air.color[1], b: air.color[2], a: 1 } } } : {}) }]),
  ]);
  const cam = doc.entities.find((e) => e.name === 'Camera');
  cam.components[0].data.position = { x: 0, y: 0, z: 0 };
  cam.components[0].data.rotation = cameraQuat(pitch, yaw);
  const low = Math.sin(minElevation * Math.PI / 180), high = Math.sin(maxElevation * Math.PI / 180);
  const expect = [];
  for (let a = 0; a < grid; a++) {
    for (let b = 0; b < grid; b++) {
      const i = Math.round(((a + 0.5) / grid) * (SIZE - 1)), j = Math.round(((b + 0.5) / grid) * (SIZE - 1));
      const dir = pixelDir(i, j, pitch, yaw, fov);
      if (dot(dir, sun) > Math.cos(((glow ? 1.5 : 12) * Math.PI) / 180)) continue; // the sun's disc, and its glow unless this scene is about it
      if (dir[1] < low || dir[1] > high) continue;
      const col = domeRef(dir, sun, { altitude, haze, intensity, beta });
      if (twilight) {
        const airglow = twilightAirglow(dir, sun);
        for (let k = 0; k < 3; k++) col[k] += airglow[k];
      }
      expect.push({ x: i / (SIZE - 1), y: j / (SIZE - 1), rgb: encodeLinear8(col.map(clamp01)), tol, dir });
    }
  }
  if (disc) {
    // The frame's middle is the corner of four pixels, so the disc lies over a part of each: that share of the sun's own transmitted
    // light is added to the dome.
    const j = SIZE / 2, dir = pixelDir(j, j, pitch, yaw, fov), trans = sunTransmittance(sun, altitude, haze, beta);
    const share = sunDiscShare(j, j, sun, { pitch, yaw, fov });
    const col = domeRef(dir, sun, { altitude, haze, intensity, beta }).map((v, k) => v + trans[k] * sunBrightness * share);
    expect.push({ x: j / (SIZE - 1), y: j / (SIZE - 1), rgb: encodeLinear8(col.map(clamp01)), tol, dir });
  }
  return { id, doc, colorSpace, quality, expect: expect.map(({ dir, ...e }) => e), range: [Math.min(...expect.map((e) => Math.min(...e.rgb))), Math.max(...expect.map((e) => Math.max(...e.rgb)))],
    about: 'Sky dome: the single-scattering integral, converged, against the shader\'s 16 view steps' };
}

function lowQualityTwilightRidges() {
  const id = 'oracle-sky-low-quality-twilight-ridges';
  const elevation = -1.5, azimuth = 160, pitch = 8, fov = 25;
  const altitude = 0.1, haze = 1, intensity = 3;
  const near = [0.006, 0.009, 0.014], far = [0.015, 0.022, 0.032];
  const ridge = (name, position, size, tilt, colour) => {
    const object = mesh(name, 'cube', position, size, colour, { lit: false, castShadows: false });
    object.components[0] = transform(position, axisAngle([0, 0, 1], tilt), size);
    return object;
  };
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, projectionType: 0, fov, farPlane: 12000 });
    view.components[0] = transform([0, 0, 0], cameraQuat(pitch, 0));
    return [view,
      ridge('Distant ridge', [550, -400, -4200], [22, 4, 10], 11, far),
      ridge('Near ridge', [-500, -500, -2400], [14, 6, 4], -13, near),
      volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
        u_sunElevation: elevation, u_sunAzimuth: azimuth, u_altitude: altitude, u_haze: haze, u_intensity: intensity,
        u_clouds: 0, u_sunBrightness: 0, u_stars: 0, u_moon: 0, u_lightScene: 0,
      } }]),
    ];
  });
  const source = sunVector(elevation, azimuth);
  // Cover the reddish gradient immediately around the tangent as well as the
  // brighter sky above it. The reference integrates hundreds of view samples.
  const sky = [[36, 84], [148, 116], [204, 144], [92, 172], [244, 180], [36, 204], [92, 208], [148, 211], [204, 214]];
  const expect = sky.map(([x, y]) => {
    const ray = pixelDir(x, y, pitch, 0, fov);
    const airglow = twilightAirglow(ray, source);
    const rgb = domeRef(ray, source, { altitude, haze, intensity }).map((c, i) => c + airglow[i]);
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(rgb), tol: y >= 204 ? 8 : 5 };
  });
  for (const [x, y, colour] of [[7, 254, near], [215, 241, far]]) {
    expect.push({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(colour), tol: 3 });
  }
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, expect,
    quality: { mode: 'low', asyncShaderCompile: false },
    about: 'The low sky preset keeps the twilight gradient and both ridge silhouettes with the sun below the horizon' };
}

function skyBelowAtmosphereGround() {
  const reference = skyDome({ id: 'oracle-sky-below-atmosphere-ground', elevation: 30, azimuth: 30,
    pitch: 24, yaw: 180, altitude: 0, haze: 1.2, intensity: 0.8, tol: 12 });
  reference.doc.entities.at(-1).components[1].data.effects[0].uniforms.u_altitude = -0.4;
  return { ...reference, count: [{ rgb: [0, 0, 0], tol: 4, atMost: 0 }],
    about: 'A camera below the atmospheric model ground sees the sea-level sky without a black horizon band' };
}

function orbitAtmosphere(transition = false) {
  const id = transition ? 'oracle-sky-orbit-transition' : 'oracle-sky-orbit-atmosphere';
  // At 52 km the eye is halfway through the 44–60 km blend between the
  // terrestrial backdrop and the atmosphere in front of the planet.
  const altitude = transition ? 52 : 5000, pitch = transition ? -8 : -55.5, fov = transition ? 30 : 4;
  const elevation = 24, azimuth = 180;
  const haze = 1, intensity = 0.8;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: altitude, u_followSun: 0, u_sunElevation: elevation, u_sunAzimuth: azimuth,
      u_intensity: intensity, u_haze: haze, u_clouds: 0, u_moon: 0, u_stars: 0, u_sunBrightness: 0,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 },
    rotation: cameraQuat(pitch, 0),
  });
  const sun = sunVector(elevation, azimuth);
  const expect = [26, 104, 134, 145, 172, 208, 237].map(y => {
    const ray = pixelDir(128, y, pitch, 0, fov);
    let light = scatterRef(ray, sun, altitude, haze, 480, 96, BETA_R, true).map(v => v * 0.55 * intensity);
    if (transition && sphereNear([0, R_E + altitude, 0], ray, R_E) > 0) {
      const tangent = domeRef(ray, sun, { altitude, haze, intensity });
      light = light.map((value, i) => (value + tangent[i]) * 0.5);
    }
    const rgb = encodeLinear8(light);
    return { x: 128 / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 6 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: transition ? 'At 52 km only rays below the horizon blend the tangent sky and the ground-limited ray'
      : 'From orbit the atmosphere scatters only along the visible path through its shell' };
}

function orbitAtmosphereReflection() {
  const id = 'oracle-sky-orbit-reflection';
  const mirror = `${id}_metal.esmaterial`;
  const pitch = 55.5;
  const aim = cameraQuat(pitch, 180);
  const eye = rotate(aim, [0, 0, 300]);
  const doc = scene(id, () => [
    camera(),
    mesh('Polished metal', 'sphere', [0, 0, 0], [2.25, 2.25, 2.25], [0.9, 0.9, 0.9],
      { material: `/scenes/${mirror}` }),
    mesh('Neutral backdrop', 'cube', rotate(aim, [0, 0, -150]), [3, 3, 0.01], [0.01, 0.014, 0.02], { lit: false }),
    ambient(1),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: 5000, u_followSun: 0, u_sunElevation: 24, u_sunAzimuth: 180, u_lightScene: 1,
      u_intensity: 0.8, u_haze: 1, u_groundAlbedo: 0, u_clouds: 0, u_moon: 0, u_stars: 0, u_sunBrightness: 0,
    } }]),
  ]);
  doc.entities[0].components[0].data.position = { x: eye[0], y: eye[1], z: eye[2] };
  doc.entities[0].components[0].data.rotation = aim;
  doc.entities[2].components[0].data.rotation = aim;
  return { id, doc, colorSpace: 'linear', steps: 12, warm: true,
    files: { [mirror]: { version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: { u_metallic: 1, u_roughness: 0.06 } } },
    expect: [
      { x: 128 / (SIZE - 1), y: 139 / (SIZE - 1), rgb: [72, 96, 133], tol: 12 },
      { x: 128 / (SIZE - 1), y: 188 / (SIZE - 1), rgb: [59, 76, 104], tol: 12 },
    ],
    about: 'The orbital sky environment preserves the atmospheric limb reflected in polished metal' };
}

function pixelSunTransmission(x, y, pitch, sun, radius, altitude, fov = FOV) {
  const rgb = [0, 0, 0];
  const steps = 64;
  const inner = Math.cos(radius * 0.85), outer = Math.cos(radius * 1.15);
  for (let j = 0; j < steps; j++) for (let i = 0; i < steps; i++) {
    const ray = pixelDir(x + (i + 0.5) / steps - 0.5, y + (j + 0.5) / steps - 0.5, pitch, 0, fov);
    const coverage = smoothstep(outer, inner, dot(ray, sun));
    if (coverage <= 0) continue;
    const light = sunTransmittance(ray, altitude, 0);
    for (let c = 0; c < 3; c++) rgb[c] += light[c] * coverage / steps ** 2;
  }
  return rgb;
}

function sunAtHorizon({ id, altitude, elevation, size, rows, uniform = false, brightness = 40, discTolerance = 12, fov = FOV,
  about = 'Each ray through the sun disc is clipped at the planet horizon for the camera altitude' }) {
  const sun = sunVector(elevation, 180);
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: altitude, u_sunElevation: elevation, u_sunAzimuth: 180, u_sunSize: size,
      u_sunBrightness: brightness, u_haze: 0, u_intensity: 0, u_clouds: 0, u_moon: 0, u_stars: 0,
    } }]),
  ]);
  const cam = doc.entities.find((e) => e.name === 'Camera');
  cam.components[0].data.position = { x: 0, y: 0, z: 0 };
  cam.components[0].data.rotation = cameraQuat(elevation, 0);
  const night = 1 - smoothstep(-0.10, 0.12, sun[1]);
  const horizon = [0.016, 0.024, 0.06].map(srgbDecode);
  const zenith = [0.003, 0.006, 0.02].map(srgbDecode);
  const radius = 0.265 * size * Math.PI / 180;
  const horizonY = -Math.sqrt(altitude * (2 * R_E + altitude)) / (R_E + altitude);
  const expect = rows.map((y) => {
    const x = SIZE / 2;
    const dir = pixelDir(x, y, elevation, 0, fov);
    const disc = smoothstep(Math.cos(radius * 1.15), Math.cos(radius * 0.85), dot(dir, sun));
    const cutsPixel = pixelDir(x, y - 0.5, elevation, 0, fov)[1] > horizonY
      && pixelDir(x, y + 0.5, elevation, 0, fov)[1] < horizonY;
    const transmission = cutsPixel ? pixelSunTransmission(x, y, elevation, sun, radius, altitude, fov)
      : sunTransmittance(dir, altitude, 0).map(value => value * disc);
    const nearHorizon = (1 - Math.max(dir[1], 0)) ** 3;
    const rgb = encodeLinear8(transmission.map((t, i) =>
      clamp01(night * (zenith[i] * (1 - nearHorizon) + horizon[i] * nearHorizon) + brightness * t)));
    const tol = transmission.some((t) => t > 0) ? discTolerance : 2;
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol };
  });
  return { id, doc, colorSpace: 'linear', expect,
    ...(uniform ? { uniform: true, count: [{ rgb: expect[0].rgb, tol: 7, atLeast: SIZE * SIZE }] } : {}),
    about };
}

function stillLight(cut = false) {
  const id = cut ? 'oracle-sky-still-light-cut' : 'oracle-sky-still-light';
  const aim = sunAim(6, 169), color = [1, 0.62, 0.25], intensity = 0.85;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 52, farPlane: 5000 });
    view.components[0] = transform([0, 0, 0]);
    return [view, sun(aim, intensity, color, { meshShadows: false }),
      mesh('Ridge', 'cube', [0, -156, -400], [10, 1.6, 0.01], [0.04, 0.06, 0.035], { lit: false }),
      volume([{ type: 'oracleStillLight', enabled: true, uniforms: { u_lightScene: 0 } }])];
  });
  const expect = [[179, 100], [151, 101], [192, 120], [85, 110]].map(([x, y]) => {
    const ray = pixelDir(x, y, 0, 0, 52);
    const glow = (cut ? 0.2 : intensity) * Math.exp(-104 * (1 - dot(ray, aim.toLight)));
    const rgb = encodeLinear8([0.035, 0.09, 0.21].map((c, i) => c + srgbDecode(color[i]) * glow));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  });
  // Distinguish an actual panorama from a live fallback by its angular pixel size.
  // A cut must use the live view immediately, even before the previous-view light cache updates.
  const t = Math.tan(26 * Math.PI / 180);
  const footprint = 2 * t / SIZE / Math.pow(1 + ((1 - 17 / SIZE) * t) ** 2 + (t / SIZE) ** 2, 0.75);
  const patch = (cut ? footprint : Math.PI / 1024) * 128;
  expect.push({ x: 0.5, y: 8 / (SIZE - 1), rgb: encodeLinear8([patch, patch, patch]), tol: 2 });
  return { id, doc, colorSpace: 'linear', steps: 18, play: true, msaa: 1,
    quality: { mode: 'medium', asyncShaderCompile: false, prewarmShaders: false }, expect,
    ...(cut ? { setField: [{ entity: 1, component: 'Light', key: 'intensity', value: intensity, steps: 18 },
      { entity: 1, component: 'Light', key: 'intensity', value: 0.2, steps: 1 }] } : {}),
    about: cut ? 'A cached sky follows an intensity cut on the first frame' : 'A cached custom sky follows the low directional light and its linear colour and intensity' };
}

function stillPalette() {
  const id = 'oracle-sky-still-palette';
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 52, farPlane: 5000 });
    view.components[0] = transform([0, 0, 0]);
    return [view, mesh('Ridge', 'cube', [0, -156, -400], [10, 1.6, 0.01], [0.04, 0.06, 0.035], { lit: false }),
      volume([{ type: 'oracleStillPalette', enabled: true, uniforms: { u_lightScene: 0 } }])];
  });
  const palette = [[25, 38, 88], [250, 112, 45], [92, 130, 205], [12, 32, 102]];
  const expect = [[24, 14], [62, 58], [156, 95], [192, 129], [70, 152]].map(([x, y]) => {
    const [dx, dy] = pixelDir(x, y, 0, 0, 52);
    // Linear filtering between texel centres with horizontal repeat.
    const u = (1.35 + dy * 1.3 + dx * 0.15) * 4 - 0.5;
    const i = Math.floor(u), t = u - i;
    const rgb = encodeLinear8(palette[i % 4].map((c, k) => (c * (1 - t) + palette[(i + 1) % 4][k] * t) / 255));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  });
  const patch = Math.PI / 1024 * 128;
  expect.push({ x: 0.5, y: 8 / (SIZE - 1), rgb: encodeLinear8([patch, patch, patch]), tol: 2 });
  return { id, doc, colorSpace: 'linear', steps: 18, play: true, msaa: 1,
    quality: { mode: 'medium', asyncShaderCompile: false, prewarmShaders: false }, expect,
    about: 'A still sky samples its repeating built-in texture when baking the panorama' };
}

function stillRegion() {
  const id = 'oracle-sky-still-region';
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 52, farPlane: 5000 });
    view.components[0] = transform([0, 0, 0]);
    const type = 'oracleStillRegion';
    const base = volume([{ type, enabled: true, uniforms: {} }]);
    const local = volume([{ type, enabled: true, uniforms: { u_glow: 0.65 },
      colors: { u_tint: { r: 0.32, g: 0.055, b: 0.045, a: 1 } } }]);
    Object.assign(local.components[1].data, {
      isGlobal: false, shape: 'box', size: { x: 100, y: 100, z: 100 }, blendDistance: 0, priority: 1,
    });
    return [view, base, local,
      mesh('Ridge', 'cube', [250, -156, -400], [20, 1.6, 0.01], [0.04, 0.06, 0.035], { lit: false })];
  });
  // Finish the warm local panorama, then walk out into the sky with no overrides.
  const move = { entity: 0, component: 'Transform', key: 'position.x', steps: 18 };
  const expect = [[64, 28], [190, 121], [32, 150]].map(([x, y]) => {
    const glow = 0.15 * Math.exp(-8 * Math.abs(pixelDir(x, y, 0, 0, 52)[1]));
    const rgb = encodeLinear8([0.04 + glow, 0.18 + 0.68 * glow, 0.52 + 0.32 * glow]);
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  });
  const patch = Math.PI / 1024 * 128;
  expect.push({ x: 0.5, y: 8 / (SIZE - 1), rgb: encodeLinear8([patch, patch, patch]), tol: 2 });
  return { id, doc, colorSpace: 'linear', play: true, msaa: 1, expect,
    setField: [{ ...move, value: 0 }, { ...move, value: 500 }],
    quality: { mode: 'medium', asyncShaderCompile: false, prewarmShaders: false },
    about: 'Leaving a local sky volume restores the default glow and tint on the next panorama' };
}

function stillSun() {
  const id = 'oracle-sky-still-sun';
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 52, farPlane: 5000 });
    view.components[0] = transform([0, 0, 0]);
    return [view,
      mesh('Ridge', 'cube', [0, -190, -400], [10, 1.6, 0.01], [0.04, 0.06, 0.035], { lit: false }),
      volume([{ type: 'oracleStillSun', enabled: true, uniforms: { u_intensity: 1 / 64, u_lightScene: 0 } }])];
  });
  // The source reaches 54 before brightness. Probe the centre, the falloff and the blue sky.
  const expect = [[128, 128], [126, 110], [80, 128], [20, 52], [240, 100]].map(([x, y]) => {
    const [dx, dy] = pixelDir(x, y, 0, 0, 52);
    const glow = Math.exp(-24 * (dx * dx + dy * dy));
    const rgb = encodeLinear8([2 + 52 * glow, 6 + 21 * glow, 12 + 3 * glow].map(c => c / 64));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  });
  // The top patch encodes the angular pixel size. A live fallback uses the
  // camera's footprint instead of the panorama's and must fail this check.
  const patch = Math.PI / 1024 * 8192 / 64;
  expect.push({ x: 0.5, y: 8 / (SIZE - 1), rgb: encodeLinear8([patch, patch, patch]), tol: 2 });
  expect.push({ x: 0.5, y: 0.9, rgb: encodeLinear8([0.04, 0.06, 0.035]), tol: 2 });
  return { id, doc, colorSpace: 'linear', steps: 18, play: true, msaa: 1,
    quality: { mode: 'medium', asyncShaderCompile: false, prewarmShaders: false }, expect,
    about: 'A still sky preserves HDR solar radiance and hue before applying brightness' };
}

function sunGlowAtHorizon(altitude = 0) {
  const id = altitude > 0 ? 'oracle-sky-visible-sun-glow-at-altitude' : 'oracle-sky-hidden-sun-glow';
  const elevation = -3, fov = 12;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov });
    view.components[0] = transform([0, 0, 0]);
    return [view, mesh('Distant hillside', 'cube', [0, -42, -400], [3, 0.8, 0.01], [0.04, 0.06, 0.035], { lit: false }),
      volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
        u_altitude: altitude, u_followSun: 0, u_sunElevation: elevation, u_sunAzimuth: 180,
        u_sunSize: 8, u_sunBrightness: 400, u_sunGlow: 4,
        u_intensity: 0, u_haze: 0, u_clouds: 0, u_moon: 0, u_stars: 0,
      } }]),
    ];
  });
  const night = 1 - smoothstep(-0.10, 0.12, sunVector(elevation, 180)[1]);
  const expect = [[128, 112], [128, 75], [208, 112]].map(([x, y]) => {
    const ray = pixelDir(x, y, 0, 0, fov);
    const nearHorizon = (1 - Math.max(ray[1], 0)) ** 3;
    const rgb = [0.016, 0.024, 0.06].map((h, i) => night *
      (srgbDecode([0.003, 0.006, 0.02][i]) * (1 - nearHorizon) + srgbDecode(h) * nearHorizon));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: altitude > 0 ? [255, 255, 255] : encodeLinear8(rgb), tol: 3 };
  });
  expect.push({ x: 128 / (SIZE - 1), y: 185 / (SIZE - 1), rgb: encodeLinear8([0.04, 0.06, 0.035]), tol: 3 });
  return { id, doc, colorSpace: 'linear', expect,
    about: altitude > 0 ? 'From 55 km a sun below level remains above the geometric horizon and still illuminates its halo'
      : 'A fully occulted sun cannot add its direct artistic halo above the horizon' };
}

function integratedSunAtHorizon(resolved = false) {
  const id = resolved ? 'oracle-sky-resolved-sun-at-horizon' : 'oracle-sky-subpixel-sun-at-horizon';
  const altitude = resolved ? 0 : 20, size = resolved ? 12 : 0.2, brightness = resolved ? 7 : 36;
  const elevation = resolved ? 0.45 : -Math.acos(R_E / (R_E + altitude)) * 180 / Math.PI;
  // The sea-level horizon in the resolved case crosses a quarter of the way down row 128.
  // The subpixel sun sits between four raster samples, cut in half by the planet.
  const pitch = resolved ? Math.atan(0.5 * Math.tan(FOV * Math.PI / 360) / SIZE) * 180 / Math.PI : elevation;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: altitude, u_sunElevation: elevation, u_sunAzimuth: 180, u_sunSize: size,
      u_sunBrightness: brightness, u_haze: 0, u_intensity: 0, u_clouds: 0, u_moon: 0, u_stars: 0, u_followSun: 0,
    } }]),
  ]);
  doc.entities[0].components[0].data.position = { x: 0, y: 0, z: 0 };
  doc.entities[0].components[0].data.rotation = cameraQuat(pitch, 0);
  const direction = sunVector(elevation, 180);
  const radius = 0.265 * size * Math.PI / 180;
  const night = 1 - smoothstep(-0.10, 0.12, direction[1]);
  const nightGlow = [0.016, 0.024, 0.06].map(c => srgbDecode(c) * night);
  const expect = [];
  for (let y = 126; y <= 129; y++) for (let x = 126; x <= 129; x++) {
    const rgb = pixelSunTransmission(x, y, pitch, direction, radius, altitude)
      .map((value, c) => nightGlow[c] + brightness * value);
    expect.push({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(rgb), tol: 5 });
  }
  return { id, doc, colorSpace: 'linear', expect,
    about: resolved ? 'A resolved sun contributes only the area above the sea-level horizon in a partially covered pixel'
      : 'A subpixel sun partly above the planet horizon contributes light only on the visible side' };
}

/** A sun smaller than one pixel has the same energy whether it falls at a pixel centre or at four corners. */
function subpixelSun(pixelCenter, resolvedEdge = false) {
  const name = resolvedEdge ? 'small-sun' : 'subpixel-sun';
  const id = `oracle-sky-${name}-${pixelCenter ? 'centred' : 'between-pixels'}`;
  const pitch = 35, altitude = 0.1;
  const size = resolvedEdge ? 0.99 : 0.2, brightness = resolvedEdge ? 0.8 : 6;
  const centre = SIZE / 2 + (pixelCenter ? 0.5 : 0);
  const direction = pixelDir(centre - 0.5, centre - 0.5, pitch, 0);
  const degrees = 180 / Math.PI;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: altitude, u_haze: 0, u_intensity: 0, u_clouds: 0, u_moon: 0, u_stars: 0, u_followSun: 0,
      u_sunElevation: Math.asin(direction[1]) * degrees,
      u_sunAzimuth: (Math.atan2(direction[0], direction[2]) * degrees + 360) % 360,
      u_sunBrightness: brightness, u_sunSize: size,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(pitch, 0),
  });
  const focal = SIZE / (2 * Math.tan(FOV / (2 * degrees)));
  const chord = [0.425, 0.575].map(edge => 2 * Math.sin(0.265 * size * edge / degrees));
  const pixelArea = Math.PI * (chord[0] ** 2 + chord[1] ** 2) * 0.5 * focal ** 2;
  const light = sunTransmittance(direction, altitude, 0);
  const expect = [];
  const averageDisc = (x, y) => {
    let coverage = 0;
    const steps = 32;
    for (let j = 0; j < steps; j++) {
      for (let i = 0; i < steps; i++) {
        const ray = pixelDir(x + (i + 0.5) / steps - 0.5, y + (j + 0.5) / steps - 0.5, pitch, 0);
        const distance2 = ray.reduce((sum, value, k) => sum + (value - direction[k]) ** 2, 0);
        coverage += 1 - smoothstep(chord[0] ** 2, chord[1] ** 2, distance2);
      }
    }
    return coverage / steps ** 2;
  };
  for (let y = SIZE / 2 - 2; y <= SIZE / 2 + 1; y++) {
    for (let x = SIZE / 2 - 2; x <= SIZE / 2 + 1; x++) {
      const lit = pixelCenter ? x === SIZE / 2 && y === SIZE / 2
        : x >= SIZE / 2 - 1 && x < SIZE / 2 + 1 && y >= SIZE / 2 - 1 && y < SIZE / 2 + 1;
      const fraction = resolvedEdge ? averageDisc(x, y) : lit ? pixelArea * (pixelCenter ? 1 : 0.25) : 0;
      expect.push({
        x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(light.map(channel => fraction * brightness * channel)), tol: 3,
      });
    }
  }
  return { id, doc, colorSpace: 'linear', expect,
    about: resolvedEdge ? 'A partly resolved solar disc integrates light over the area of each pixel'
      : 'An unresolved solar disc keeps its integrated light as it crosses pixel boundaries' };
}

function polarClockSun() {
  const id = 'oracle-sky-polar-clock-sun';
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV }),
    entity('North Pole morning', [{ type: 'TimeOfDay', data: { hour: 8, latitude: 90, declination: 15, north: 20, drive: 2 } }]),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_intensity: 0, u_clouds: 0, u_moon: 0, u_stars: 0, u_sunBrightness: 40, u_sunSize: 8,
    } }]),
  ]);
  // The summer sun circles the pole at 15° elevation. At 08:00 it is 120° clockwise from north, then the scene turns north by 20°.
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(15, 140 - 180),
  });
  return { id, doc, colorSpace: 'linear', play: true, warm: true, steps: 12, expect: [
    { x: 0.5, y: 0.5, rgb: [255, 255, 255], tol: 3 },
    { x: 0.5, y: 0.75, rgb: [0, 0, 0], tol: 2 },
  ], about: 'A clock at the North Pole draws the morning sun at its polar azimuth and declination' };
}

function moonHaloAtHorizon(altitude) {
  const id = 'oracle-sky-moon-halo-' + (altitude === 0 ? 'ground' : 'altitude');
  const elevation = 0, azimuth = 0, fov = 20, pitch = 0;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: altitude, u_followSun: 0, u_sunElevation: elevation, u_sunAzimuth: azimuth,
      u_intensity: 0, u_clouds: 0, u_moon: 4, u_stars: 0, u_sunBrightness: 0,
    } }]),
  ]);
  doc.entities[0].components[0].data.rotation = cameraQuat(pitch, 0);
  const moon = sunVector(12, 180);
  const horizon = -Math.sqrt(altitude * (2 * R_E + altitude)) / (R_E + altitude);
  const night = 1 - smoothstep(-0.10, 0.12, 0);
  const expect = [45, 95, 122, 135, 151, 171, 189, 205].map(y => {
    const ray = pixelDir(128, y, pitch, 0, fov);
    const md = Math.max(0, dot(ray, moon));
    const moonGlow = 0.5 * md ** 2500 + 0.015 * md ** 60;
    const visibility = smoothstep(0, 0.04, ray[1] - horizon);
    const nearHorizon = (1 - Math.max(0, ray[1])) ** 3;
    const rgb = encodeLinear8([0.8, 0.88, 1].map((tint, k) => {
      const zenith = srgbDecode([0.003, 0.006, 0.02][k]);
      const ground = srgbDecode([0.016, 0.024, 0.06][k]);
      return night * (zenith * (1 - nearHorizon) + ground * nearHorizon + 4 * moonGlow * visibility * srgbDecode(tint));
    }));
    return { x: 128 / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect, about: 'Moon glow follows the visible horizon as camera altitude changes' };
}

function smallMoon(pixelCenter) {
  const id = `oracle-sky-small-moon-${pixelCenter ? 'centred' : 'between-pixels'}`;
  const fov = 140, elevation = -30, brightness = 0.22;
  const mEl = -elevation * 0.85 + 12;
  const step = Math.tan(fov * Math.PI / 360) / SIZE;
  const pitch = mEl - (pixelCenter ? Math.atan(step) * 180 / Math.PI : 0);
  const yaw = pixelCenter ? Math.atan(step / Math.cos(mEl * Math.PI / 180)) * 180 / Math.PI : 0;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_followSun: 0, u_sunElevation: elevation, u_sunAzimuth: 0, u_sunBrightness: 0,
      u_intensity: 0, u_clouds: 0, u_moon: brightness, u_stars: 0,
    } }]),
  ]);
  doc.entities[0].components[0].data.rotation = cameraQuat(pitch, yaw);
  const moon = sunVector(mEl, 180);
  const radius = 0.65 * Math.PI / 180;
  const inner = Math.cos(radius * 0.9), outer = Math.cos(radius * 1.1);
  const expect = [];
  for (let y = 126; y <= 129; y++) for (let x = 126; x <= 129; x++) {
    let disc = 0;
    for (let j = 0; j < 64; j++) for (let i = 0; i < 64; i++) {
      const ray = pixelDir(x + (i + 0.5) / 64 - 0.5, y + (j + 0.5) / 64 - 0.5, pitch, yaw, fov);
      disc += smoothstep(outer, inner, dot(ray, moon)) / 4096;
    }
    const ray = pixelDir(x, y, pitch, yaw, fov);
    const md = Math.max(0, dot(ray, moon));
    const halo = 0.5 * md ** 2500 + 0.015 * md ** 60;
    const nearHorizon = (1 - ray[1]) ** 3;
    const rgb = encodeLinear8([0.8, 0.88, 1].map((tint, k) => {
      const zenith = srgbDecode([0.003, 0.006, 0.02][k]);
      const ground = srgbDecode([0.016, 0.024, 0.06][k]);
      return zenith * (1 - nearHorizon) + ground * nearHorizon + brightness * (3 * disc + halo) * srgbDecode(tint);
    }));
    expect.push({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 });
  }
  return { id, doc, colorSpace: 'linear', expect,
    about: 'The moon disc retains its area and brightness across pixel centres and corners in a wide-angle view' };
}

function translatedSunHistory(effect) {
  const id = `oracle-sky-sun-during-${effect}-translation`;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 30, nearPlane: 0.1, farPlane: 240 }),
    mesh('Ridge', 'cube', [6, -15, -180], [0.8, 0.09, 0.005], [0.055, 0.075, 0.095], { lit: false }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_followSun: 0, u_sunElevation: 6, u_sunAzimuth: 180, u_sunBrightness: 3,
      u_sunSize: 10, u_intensity: 0.55, u_clouds: 0, u_moon: 0, u_stars: 0,
    } }, { type: effect, enabled: true, uniforms: { u_blend: 0.05, u_objectMotion: 0 } }]),
  ]);
  doc.entities[0].components[0] = transform([0, 0, 0]);
  const move = { entity: doc.entities[0].id, component: 'Transform', key: 'position.x' };
  const setField = [{ ...move, value: 0, steps: 24 }, { ...move, value: 6, steps: 1 }];
  // Compare the sun's edge with a stationary camera at the same destination and frame.
  const sunEdge = effect === 'taa' ? [202, 208, 221, 213] : [201, 207, 220, 210];
  const expect = [[117, 56], [118, 56], [125, 55], [133, 55]].map(([x, y], i) =>
    ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: [255, 255, sunEdge[i]], tol: 6 }));
  expect.push({ x: 32 / (SIZE - 1), y: 167 / (SIZE - 1), rgb: encodeLinear8([0.055, 0.075, 0.095]), tol: 3 });
  return { id, doc, colorSpace: 'linear', setField, expect,
    about: 'A sideways camera move reuses the same sky directions while the ridge moves in perspective' };
}

function revealedSkyHistory(effect) {
  const id = `oracle-sky-disocclusion-during-${effect}`;
  const radiance = [0.9, 0.55, 0.3];
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 60, nearPlane: 0.1, farPlane: 240 }),
    mesh('Shaded ridge', 'cube', [-6, 0, -12], [0.12, 0.14, 0.0001], [0.004, 0.008, 0.015], { lit: false }),
    volume([
      { type: 'oracleFlatSky', enabled: true, uniforms: { u_r: radiance[0], u_g: radiance[1], u_b: radiance[2] } },
      { type: effect, enabled: true, uniforms: { u_blend: 0.05 } },
    ]),
  ]);
  doc.entities[0].components[0] = transform([0, 0, 0]);
  const move = { entity: doc.entities[0].id, component: 'Transform', key: 'position.x' };
  const setField = [{ ...move, value: 0, steps: 24 }, { ...move, value: 0.45, steps: 1 }];
  // The first column whose centre is clear of the ridge after the move (its edge falls at about 119.7), then the sky beyond it. Column
  // 119 is still covered, by three hundredths of a pixel: it is not revealed sky under either resolve.
  const edge = 120;
  const expect = [edge, 122, 124, 128].map(x => ({
    x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb: encodeLinear8(radiance), tol: x === edge ? 12 : 6,
  }));
  return { id, doc, colorSpace: 'linear', msaa: 1, setField, expect,
    about: 'Newly revealed sky beside a shaded ridge rejects history from the previously covering surface' };
}

function moonlessStars(shifted = false) {
  const id = shifted ? 'oracle-sky-moonless-stars-shifted' : 'oracle-sky-moonless-stars';
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 40 }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_followSun: 0, u_sunElevation: -30, u_sunAzimuth: 0, u_sunBrightness: 0,
      u_intensity: 0, u_moon: 0, u_stars: 0.25, u_clouds: 0,
    } }]),
  ]);
  // Tilt by a quarter of a pixel at the centre, without changing the stars.
  const tilt = shifted ? Math.atan(0.5 * Math.tan(20 * Math.PI / 180) / SIZE) * 180 / Math.PI : 0;
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(37.5 + tilt, 0),
  });
  // Reference: average 5x5 centre samples from a 1280px render in linear light.
  // Use one fifth star intensity to avoid clipping, then restore the star contribution.
  const expect = [
    [147, 86, shifted ? [158, 139, 127] : [164, 144, 131]],
    [107, 115, shifted ? [118, 107, 106] : [115, 105, 103]],
    [160, 139, shifted ? [84, 78, 81] : [83, 77, 80]], [128, 128, [1, 2, 6]],
  ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 8 }));
  return { id, doc, colorSpace: 'linear', expect, about: shifted ? 'A quarter-pixel camera tilt keeps the energy of unresolved stars'
    : 'Disabling the atmospheric moon leaves nearby stars at their full brightness' };
}

function starfieldNoStars(narrow) {
  const id = narrow ? 'oracle-starfield-small-sun' : 'oracle-starfield-zero-density';
  const width = narrow ? 257 : 640, height = narrow ? 257 : 360;
  const fov = narrow ? 1 : 90, diameter = narrow ? 0.02 : 1;
  const intensity = 0.03, colour = [1, 0.65, 0.27];
  const doc = scene(id, () => {
    const cam = camera({ projectionType: 0, fov, clearFlags: 3 });
    cam.components[0] = transform([0, 0, 0]);
    return [cam, sun(sunAim(0, 180), intensity, colour, { meshShadows: false }),
      volume([{ type: 'starfield', enabled: true, uniforms: { u_density: 0, u_sunSize: diameter, u_sunGlow: 0 } }])];
  });
  const common = { id, doc, width, height, colorSpace: 'linear', msaa: 1, warm: true };
  if (!narrow) {
    // Only the central sun may light the frame. Its radius (1.57 pixels) plus
    // the one-pixel transition fits inside the middle six rows and columns.
    const rgb = encodeLinear8(colour.map(c => srgbDecode(c) * intensity * 24));
    return { ...common, expect: [{ x: 0.5, y: 0.5, rgb, tol: 4 }],
      count: [{ rgb: [0, 0, 0], tol: 1, atLeast: width * height - 36 }],
      about: 'Zero density leaves the sun but no stars even in cells whose hash is zero' };
  }
  // The sun points down the view axis. Measure the angle directly on the image plane.
  const step = 2 * Math.tan(fov * Math.PI / 360) / height;
  const radius = diameter * Math.PI / 360;
  const expect = [[0, 0], [2, 0], [2, 1], [2, 2], [3, 0], [0, -3], [-3, 1], [4, 0]].map(([x, y]) => {
    const r = Math.hypot(x, y) * step;
    const span = step / (1 + r * r) ** 0.75;
    const disc = 1 - smoothstep(radius - span, radius + span, Math.atan(r));
    const rgb = encodeLinear8(colour.map(c => srgbDecode(c) * intensity * 24 * disc));
    return { x: 0.5 + x / (width - 1), y: 0.5 + y / (height - 1), rgb, tol: 4 };
  });
  return { ...common, expect, about: 'A narrow field of view preserves the soft edge of a small starfield sun' };
}

function starfieldSubpixelSun(corner) {
  const id = 'oracle-starfield-subpixel-' + (corner ? 'corner' : 'centre');
  // Odd and even viewports place the same sun on a pixel centre and a four-pixel junction.
  const size = corner ? 256 : 257, fov = 60, diameter = 0.064, colour = [1, 0.65, 0.27];
  const doc = scene(id, () => {
    const cam = camera({ projectionType: 0, fov, clearFlags: 3 });
    cam.components[0] = transform([0, 0, 0]);
    return [cam, sun(sunAim(0, 180), 1, colour, { meshShadows: false }),
      volume([{ type: 'starfield', enabled: true, uniforms: { u_density: 0, u_sunSize: diameter, u_sunGlow: 0 } }])];
  });
  // A unit-integral Gaussian with the variance of the pixel filter and the disc.
  const radius = diameter * Math.PI / 360 * size / (2 * Math.tan(fov * Math.PI / 360));
  const variance = 0.32 + radius ** 2 / 4;
  const flux = Math.PI * radius ** 2 * 24;
  const expect = [];
  for (let y = 126; y <= 129; y++) for (let x = 126; x <= 129; x++) {
    const distance = Math.hypot(x - (size - 1) / 2, y - (size - 1) / 2);
    const light = flux * Math.exp(-(distance ** 2) / (2 * variance)) / (2 * Math.PI * variance);
    expect.push({ x: x / (size - 1), y: y / (size - 1), rgb: encodeLinear8(colour.map(c => srgbDecode(c) * light)), tol: 3 });
  }
  return { id, doc, width: size, height: size, colorSpace: 'linear', msaa: 1, warm: true, expect,
    about: 'A subpixel starfield sun distributes its light by angular area without saturating the central pixel' };
}

function starfieldRolledFootprint() {
  const id = 'oracle-starfield-rolled-footprint';
  const size = 129, centre = (size - 1) / 2, sunX = 114;
  const fov = 150, diameter = 1.9, intensity = 0.03, sunColour = [1, 0.65, 0.27];
  const step = 2 * Math.tan(fov * Math.PI / 360) / size;
  const azimuth = Math.atan((sunX - centre) * step) * 180 / Math.PI;
  const aim = sunAim(0, 180 - azimuth);
  const doc = scene(id, () => {
    const views = [0, 90].map((roll, i) => {
      const view = camera({ clearFlags: 3, projectionType: 0, fov, farPlane: 22000, priority: i,
        viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.name = roll ? 'Rolled camera' : 'Level camera';
      view.components[0] = transform([0, 0, 0], axisAngle([0, 0, 1], roll));
      return view;
    });
    const ridge = mesh('Far ridge', 'cube', [14100, -2500, -5500], [90, 40, 1], [0.018, 0.028, 0.045],
      { lit: false, castShadows: false });
    ridge.components[0].data.rotation = axisAngle([0, 0, 1], -6);
    return [...views, ridge, sun(aim, intensity, sunColour, { meshShadows: false }),
      volume([{ type: 'starfield', enabled: true, uniforms: { u_density: 0, u_sunSize: diameter, u_sunGlow: 0 } }])];
  });
  // The solid angle per perspective pixel is proportional to the cube of
  // the cosine from the view axis. The disc edge uses its square root.
  const points = [[112, 63], [114, 63], [114, 64], [117, 64], [118, 64]];
  const expect = points.map(([x, y]) => {
    const ray = [(x - centre) * step, (centre - y) * step, -1];
    const off = Math.acos(clamp01(dot(norm(ray), aim.toLight)));
    const span = step / Math.hypot(...ray) ** 1.5;
    const radius = diameter * Math.PI / 360;
    const disc = 1 - smoothstep(radius - span, radius + span, off);
    return { x: x / (2 * size - 1), y: y / (size - 1), rgb: encodeLinear8(sunColour.map(c => srgbDecode(c) * disc * intensity * 24)), tol: 4 };
  });
  const pairs = points.map(([x, y]) => [x / (2 * size - 1), y / (size - 1),
    (2 * size - 1 - y) / (2 * size - 1), x / (size - 1)]);
  return { id, doc, width: 2 * size, height: size, colorSpace: 'linear', msaa: 1, warm: true, expect,
    twins: { pairs, tol: 3 }, about: 'The starfield sun keeps its off-axis shape when the camera rolls' };
}

function starsAtAltitude(high) {
  const id = high ? 'oracle-sky-altitude-stars' : 'oracle-sky-sea-level-stars';
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 8 }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: high ? 20 : 0, u_followSun: 0, u_sunElevation: -30, u_sunBrightness: 0,
      u_intensity: 0, u_moon: 0, u_stars: 4, u_clouds: 0,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(-4.5, 0),
  });
  // The whole frame points below level. From 20 km up the upper part still sees sky above the tangent at about -4.54 degrees.
  const glow = [0.016, 0.024, 0.06].map(srgbDecode);
  const clear = encodeLinear8(glow);
  const expect = [
    { x: 202 / (SIZE - 1), y: 70 / (SIZE - 1), rgb: high ? [217, 215, 237] : clear, tol: high ? 16 : 2 },
    { x: 0.5, y: 0.75, rgb: clear, tol: 2 },
  ];
  return { id, doc, colorSpace: 'linear', expect,
    ...(high ? {} : { uniform: true, count: [{ rgb: clear, tol: 2, atLeast: SIZE * SIZE }] }),
    about: high ? 'High-altitude night skies show stars down to the geometric horizon'
      : 'At sea level the same downward-facing camera sees no stars' };
}

function overcastNightSky() {
  const id = 'oracle-sky-overcast-night';
  const pitch = 37.5, fov = 40;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_followSun: 0, u_sunElevation: -30, u_sunAzimuth: 0, u_sunBrightness: 0,
      u_intensity: 0, u_moon: 1, u_stars: 0.25, u_overcast: 1,
      // The camera is just inside the top of the slab: little of the marched cloud is in view.
      u_altitude: 0.399, u_cloudBase: 0.2, u_cloudThickness: 0.2,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(pitch, 0),
  });
  const zenith = [0.003, 0.006, 0.02].map(srgbDecode);
  const horizon = [0.016, 0.024, 0.06].map(srgbDecode);
  const expect = [[128, 128], [147, 86], [107, 115], [160, 139]].map(([x, y]) => {
    const glow = (1 - pixelDir(x, y, pitch, 0, fov)[1]) ** 3;
    const tint = zenith.map((value, i) => value * (1 - glow) + horizon[i] * glow);
    const luma = dot(tint, [0.2126, 0.7152, 0.0722]);
    const rgb = encodeLinear8(tint.map(value => (value + luma) * 0.5));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  });
  // The night glow changes by less than one 8-bit step across this view: declared one colour, or it reads as a bare clear.
  return { id, doc, colorSpace: 'linear', expect, uniform: true, count: [{ rgb: expect[0].rgb, tol: 3, atLeast: SIZE * SIZE }],
    about: 'Full overcast hides direct moonlight and stars while keeping the night sky glow' };
}

function orthographicCloudSlab() {
  const id = 'oracle-sky-orthographic-cloud-slab';
  const doc = scene(id, () => [
    camera({ orthoSize: 1000, farPlane: 5000, clearFlags: 3 }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_followSun: 0, u_sunElevation: 60, u_sunAzimuth: 40, u_sunBrightness: 0,
      u_intensity: 0, u_moon: 0, u_stars: 0, u_overcast: 1, u_clouds: 1,
      u_altitude: 1.25, u_cloudBase: 0.2, u_cloudThickness: 0.75, u_unitsPerKm: 1000,
      u_windSpeed: 0, u_bakedClouds: 1,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 2 ** 28, z: 0 }, rotation: cameraQuat(35, 0),
  });
  return { id, doc, colorSpace: 'linear', originStep: 512, warm: true, steps: 24,
    expect: [
      { x: 0.5, y: 0.2, rgb: [0, 0, 0], tol: 2 },
      { x: 0.5, y: 0.85, rgb: [145, 142, 139], tol: 12 },
    ],
    about: 'Parallel rays from below a cloud slab can see it while rays starting above it stay clear',
  };
}

function distantCloudHeight(shadow) {
  const id = 'oracle-sky-cloud-height-' + (shadow ? 'anchored' : 'local');
  const { doc, expect } = orthographicCloudSlab();
  doc.name = id;
  const [view, sky] = doc.entities;
  view.components[0].data.position.y = 2 ** 32;
  view.components[1].data.orthoSize = 100;
  Object.assign(sky.components[1].data.effects[0].uniforms, {
    u_unitsPerKm: 100, u_cloudShadow: shadow ? 1 : 0, u_bakedClouds: 0,
  });
  return { id, doc, colorSpace: 'linear', warm: true, steps: 12, expect,
    about: 'An orthographic camera retains the cloud layer across its image even when its position dwarfs the view height' };
}

function southPoleSky() {
  const o = skyDome({ id: 'oracle-sky-planet-south', elevation: 40, azimuth: 40, pitch: 30, yaw: 200 });
  o.doc.entities.push(sun(sunAim(40, 40), 1));
  turnPlanetScene(o.doc, axisAngle([1, 0, 0], 180), { earthSky: 0.1 });
  o.about = 'Rotating the camera and sunlight together keeps the sky facing up at the south pole';
  return o;
}

function skyAmbient(planet) {
  const id = 'oracle-sky-ambient-' + planet;
  const azimuth = planet === 'south' ? 180 : planet === 'side' ? 45 : 0;
  const elevation = planet === 'south' ? -45 : planet === 'side' ? 0 : 45;
  const doc = scene(id, () => [
    camera(),
    mesh('Sky-lit floor', 'cube', [0, 0, 0], [1.8, 0.1, 1.8], [0.8, 0.8, 0.8]),
    ambient(1),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_lightScene: 1, u_followSun: 0, u_sunAzimuth: azimuth, u_sunElevation: elevation,
      u_clouds: 0, u_groundAlbedo: 0,
    } }]),
  ]);
  // A planet's sky is seen from the eye's height over the planet: with air as thin for the planet as the Earth's and the eye at the flat
  // sky's altitude, it is the same sky.
  if (planet === 'south') turnPlanetScene(doc, axisAngle([1, 0, 0], 180), { earthSky: 0.1 });
  if (planet === 'side') turnPlanetScene(doc, axisAngle([0, 0, 1], -90), { earthSky: 0.1 });
  const expect = [0.3, 0.5, 0.7].map(x => ({ x, y: 0.5, rgb: [110, 132, 164], tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, about: 'The same local noon sky lights the ground on a flat world and on a tilted planet' };
}

function skyAmbientAnchoredClouds() {
  const id = 'oracle-sky-ambient-anchored-clouds';
  const { doc } = skyAmbient('flat');
  doc.name = id;
  const [view, floor, , look] = doc.entities;
  for (const entity of [view, floor]) {
    const position = entity.components[0].data.position;
    position.x += 2000;
    position.z -= 3000;
  }
  Object.assign(look.components[1].data.effects[0].uniforms, {
    u_sunElevation: 18, u_sunAzimuth: 35, u_clouds: 0.85, u_cloud2Coverage: 0.9,
    u_unitsPerKm: 1000, u_cloudShadow: 1, u_cloudBrightness: 3, u_windSpeed: 0,
  });
  // No directional light: the difference on the floor is from the baked sky alone.
  const expect = [0.375, 0.5, 0.625].map((x) => ({ x, y: 0.5, rgb: [136, 136, 142], tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, about: 'World-anchored cloud layers light a surface from the same phase seen by the camera' };
}

function skyAmbientSceneSun(refused) {
  const id = 'oracle-sky-ambient-' + (refused ? 'refused-sun' : 'retained-sun');
  const doc = scene(id, () => [
    camera(),
    mesh('Sky-lit floor', 'cube', [0, 0, 0], [1.8, 0.1, 1.8], [0.8, 0.8, 0.8]),
    ambient(1),
    // A follower with no HDR sun is refused. Otherwise the brighter light is the frame's sun when the loop fills.
    ...(refused
      ? [sun(sunAim(45, 0), 0.00002, undefined, { meshShadows: false, followEnvironmentSun: true })]
      : [sun(sunAim(-45, 0), 0.00001, undefined, { meshShadows: false }),
         sun(sunAim(45, 0), 0.00002, undefined, { meshShadows: false }),
         ...Array.from({ length: 15 }, (_, i) => lamp([50000 + i * 100, 100, 0], 0.001, undefined, { radius: 1 }))]),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_lightScene: 1, u_followSun: 1, u_sunAzimuth: 0, u_sunElevation: -45,
      u_clouds: 0, u_groundAlbedo: 0,
    } }]),
  ]);
  const expect = [0.3, 0.5, 0.7].map(x => ({ x, y: 0.5, rgb: refused ? [1, 2, 5] : [110, 132, 164], tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, about: refused
    ? 'Diffuse sky lighting falls back to the authored angles when the renderer refuses the only directional light'
    : 'Diffuse sky lighting uses the same retained directional light as the rendered sky when the loop fills' };
}

function upscaledFogRidge(mode = '') {
  const id = 'oracle-upscaled-fog-ridge' + (mode ? '-' + mode : '');
  const froxel = mode === 'froxel';
  const exposure = [];
  const ev = -2, contrast = 0.5;
  // The bright fog and negative bias pin the meter to its lower limit.
  if (mode === 'auto') exposure.push({ type: 'autoExposure', enabled: true, uniforms: { u_bias: -4, u_minEV: ev, u_maxEV: 0 } });
  if (mode === 'local') exposure.push({ type: 'localExposure', enabled: true, uniforms: {
    u_highlightContrast: contrast, u_shadowContrast: contrast, u_edge: 0.1,
  } });
  const paint = froxel ? [1, 1, 1] : [0, 0, 0];
  const density = froxel ? 0.02 : 0.05;
  const fog = froxel
    ? { type: 'froxelFog', enabled: true, uniforms: { u_density: density, u_far: 1500, u_blend: 1 } }
    : { type: 'heightFog', enabled: true, uniforms: {
        u_density: density, u_heightFalloff: 0, u_skyFog: 1, u_skyFogDistance: 1500, u_inscatter: 0, u_volumetric: 0,
      }, colors: { u_fogColor: { r: 1, g: 1, b: 1, a: 1 } } };
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }),
    mesh('Ridge', 'cube', [-50, 0, -1500], [1, 2, 0.1], paint, { lit: false }),
    mesh('Near marker', 'cube', [-70, 0, -6], [0.2, 0.2, 0.02], paint, { lit: false }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: { u_clouds: 0, u_sunBrightness: 0 } }, fog, ...exposure]),
  ]);
  doc.entities[0].components[0] = transform([0, 0, 0]);
  // At least 29 optical depths hide the ridge. The near marker still shows through five units of fog.
  const output = distance => {
    const transmission = Math.exp(-density * distance);
    let light = paint.map(c => c * transmission + (1 - c) * (1 - transmission));
    if (mode === 'auto') light = scale(light, 2 ** ev);
    // Each probe is in a uniform grey field, so the local base equals its own luminance.
    if (mode === 'local') light = light.map(c => 0.18 * (c / 0.18) ** contrast);
    return encodeLinear8(pbrNeutral(light));
  };
  const expect = [-6, -2, -1, 0, 1, 5].map(dx => ({ x: (SIZE / 2 + dx) / (SIZE - 1), y: 0.5, rgb: output(1495), tol: 3 }));
  expect.push({ x: 0.15, y: 0.5, rgb: output(5), tol: 3 });
  return { id, doc, colorSpace: 'linear', outputTransform: 'neutral', warm: true, steps: 12, msaa: 1, expect,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { renderScale: 0.75, skipEffects: [] } } },
    about: 'Upscaling and tone mapping keep a fully fogged silhouette invisible against the same fog on the sky' };
}

function backlitRidge(mode = 'clear') {
  const id = `oracle-sky-backlit-ridge${mode === 'clear' ? '' : `-${mode}`}`;
  const withShoulder = mode === 'shoulder';
  const elevation = 12, azimuth = 180, altitude = 0.1, haze = 0.3, distance = 100000;
  const rotation = cameraQuat(elevation, 0);
  const patches = [
    { name: 'Shaded slope', x: -25, distance, value: 0.04 },
    { name: 'Exposed rock', x: 25, distance, value: 0.16 },
  ];
  const effects = [{ type: 'skyAtmosphere', enabled: true, uniforms: {
    u_clouds: 0, u_sunElevation: elevation, u_sunAzimuth: azimuth, u_haze: haze, u_sunBrightness: 400,
  } }];
  // Uniform mist lets the surface transmittance be predicted from distance alone.
  const density = mode === 'clear' ? 0 : -Math.log(0.65) / distance;
  const fogGrey = 0.5;
  if (density > 0) {
    patches.push({ name: 'Near rock', x: -75, distance: 1000, value: 0.16 });
    effects.push({
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0, u_volumetric: 0 },
      colors: { u_fogColor: { r: fogGrey, g: fogGrey, b: fogGrey, a: 1 } },
    });
  }
  const ev = 1, strength = 2, threshold = 0.45, sunBrightness = 2.5;
  if (withShoulder) {
    // Fix exposure so the reference isolates the order of the passes from the meter's scene response.
    Object.assign(effects[0].uniforms, { u_altitude: altitude, u_intensity: 0, u_sunBrightness: sunBrightness, u_sunSize: 8 });
    effects.push({ type: 'autoExposure', enabled: true, uniforms: { u_minEV: ev, u_maxEV: ev } },
      { type: 'highlightCompression', enabled: true, uniforms: { u_intensity: strength, u_threshold: threshold } });
  }
  const doc = scene(id, () => [
    camera({ farPlane: 200000 }),
    ...patches.map(({ name, x, distance, value }) =>
      mesh(name, 'cube', rotate(rotation, [x, -20, -distance]), [0.5, 0.4, 0.02], [value, value, value], { lit: false })),
    volume(effects),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation });
  const output = rgb => encodeLinear8(withShoulder ? pbrNeutral(highlightCompression(scale(rgb, 2 ** ev), strength, threshold)) : rgb);
  const sun = withShoulder
    // Orthographic sky rays are parallel. Probe above the ridge to avoid its partially covered edge pixels.
    // The real-time optical-depth integration uses fewer samples than the reference, especially near the horizon.
    ? { x: 0.5, y: 0.36, rgb: output(scale(sunTransmittance(sunVector(elevation, azimuth), altitude, haze), sunBrightness)), tol: 7 }
    : { x: 0.5, y: 0.36, rgb: [255, 255, 255], tol: 2 };
  return { id, doc, colorSpace: 'linear', ...(withShoulder ? { outputTransform: 'neutral', warm: true } : {}), expect: [
    sun,
    ...patches.map(({ x, distance, value }) => {
      const point = probe(x, 20);
      const transmission = Math.exp(-density * distance);
      const light = value * transmission + srgbDecode(fogGrey) * (1 - transmission);
      return { x: point.x, y: point.y, rgb: output([light, light, light]), tol: 2 };
    }),
  ], about: withShoulder
    ? 'Exposure and highlight compression retain the sun colour and distinct distant slope tones after fog'
    : density > 0
    ? 'A clipped sun leaves distant slope contrast at the predicted fog transmittance and preserves a near reference'
    : 'A clipped sun in the sky leaves the distinct tones of a distant opaque ridge visible' };
}

function overcastRidge(overcast, panorama = 0) {
  const id = 'oracle-sky-overcast-ridge' + (panorama ? '-blend' : overcast === 1 ? '' : '-partial');
  const pitch = 5, fov = 38, density = 0.00024;
  const aim = { u_followSun: 0, u_sunElevation: 8, u_sunAzimuth: 180 };
  const fog = [0.36, 0.43, 0.54], tint = [1, 0.82, 0.55];
  const slopes = [
    { x: -650, y: -930, depth: 4200, tilt: 14, light: [0.026, 0.042, 0.06] },
    { x: 730, y: -860, depth: 4400, tilt: -10, light: [0.09, 0.13, 0.15] },
    { x: -600, y: -1135, depth: 2400, tilt: -17, light: [0.008, 0.015, 0.021] },
  ];
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, nearPlane: 5, farPlane: 12000, clearFlags: 3 });
    view.components[0] = transform([0, 0, 0], cameraQuat(pitch, 0));
    return [view, ...slopes.map(({ x, y, depth, tilt, light }, i) => {
      const pos = [x, y, -depth - 1], size = [26, 20, 0.02];
      const slope = mesh(`Ridge ${i}`, 'cube', pos, size, light, { lit: false, castShadows: false });
      slope.components[0] = transform(pos, axisAngle([0, 0, 1], tilt), size);
      return slope;
    }), volume([
      { type: 'skyAtmosphere', enabled: true, uniforms: { ...aim, u_clouds: 0.28, u_overcast: overcast,
        u_panorama: panorama, u_sunBrightness: 40, u_intensity: 0.6, u_windSpeed: 0, u_cloudChange: 0, u_temporal: 0 } },
      { type: 'heightFog', enabled: true, uniforms: { ...aim, u_density: density, u_heightFalloff: 0,
        u_skyFogDistance: 5000, u_skyFog: 0.6, u_inscatter: 1, u_sunExponent: 8, u_volumetric: 0 },
        colors: { u_fogColor: { r: fog[0], g: fog[1], b: fog[2], a: 1 },
          u_sunColor: { r: tint[0], g: tint[1], b: tint[2], a: 1 } } },
    ])];
  });
  const sunDir = sunVector(aim.u_sunElevation, aim.u_sunAzimuth);
  const expect = [[85, 167, 0], [180, 153, 1], [190, 179, 1], [45, 222, 2]].map(([x, y, index]) => {
    const ray = pixelDir(x, y, pitch, 0, fov);
    const { depth, light } = slopes[index];
    const trans = Math.exp(density * depth / ray[2]);
    const glow = Math.max(0, dot(ray, sunDir)) ** 8 * (1 - overcast * (1 - panorama));
    const rgb = light.map((c, i) => c * trans + (1 - trans) *
      (srgbDecode(fog[i]) * (1 - glow) + srgbDecode(tint[i]) * glow));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(rgb), tol: 3 };
  });
  // Native 512px reference, no tone mapping. Check the solar direction,
  // its shoulder and the falloff above it, independently of the ridge probes.
  if (overcast === 1 && panorama === 0) {
    expect.push(
      { x: 128 / (SIZE - 1), y: 108 / (SIZE - 1), rgb: [199, 186, 177], tol: 5 },
      { x: 24 / (SIZE - 1), y: 108 / (SIZE - 1), rgb: [177, 168, 163], tol: 5 },
      { x: 128 / (SIZE - 1), y: 72 / (SIZE - 1), rgb: [170, 162, 160], tol: 5 },
    );
  }
  return { id, doc, colorSpace: 'linear', msaa: 1, steps: 8, expect,
    about: 'Height fog loses the shared sun glow in proportion to overcast and the visible procedural sky' };
}

function perspectiveBacklitRidge({ nearPlane = 0.1, distantDepth = 100000, suffix = '', farComponent = 'mesh', shoulder = false } = {}) {
  const id = `oracle-sky-perspective-backlit-ridge${suffix}`;
  const elevation = 12, fov = 36, farPlane = 200000;
  const rotation = cameraQuat(elevation, 0);
  const density = -Math.log(0.65) / 100000;
  const rocks = [
    { name: 'Near shaded rock', x: -210, y: 130, depth: 1000, light: 0.04 },
    { name: 'Distant shaded slope', x: -distantDepth * 0.1, y: distantDepth * 0.13, depth: distantDepth, light: 0.04 },
    { name: 'Distant exposed slope', x: distantDepth * 0.1, y: distantDepth * 0.13, depth: distantDepth, light: 0.16 },
  ];
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, nearPlane, farPlane }),
    ...rocks.map(({ name, x, y, depth, light }, i) => {
      const position = rotate(rotation, [x, -y, -depth]);
      if (i === 2 && farComponent === 'sprite') {
        return entity('Distant depth-tested sprite', [transform(position, rotation), { type: 'Sprite', data: {
          size: { x: depth * 0.06, y: depth * 0.045 }, pivot: { x: 0.5, y: 0.5 },
          color: { r: light, g: light, b: light, a: 1 }, layer: 1,
        } }]);
      }
      if (i === 2 && farComponent === 'particle') {
        const size = depth * 0.06, color = { r: 1, g: 0, b: 0, a: 1 };
        return entity('Distant depth-tested particle', [transform(position), { type: 'ParticleEmitter', data: {
          rate: 0, burstCount: 1, maxParticles: 1, lifetimeMin: 10, lifetimeMax: 10, shape: 0,
          speedMin: 0, speedMax: 0, startSizeMin: size, startSizeMax: size, endSizeMin: size, endSizeMax: size,
          gravity: { x: 0, y: 0, z: 0 }, simulationSpace: 0, looping: false, playOnStart: true,
          startColor: color, endColor: color, material: `/scenes/${id}.esmaterial`,
        } }]);
      }
      return mesh(name, 'cube', position, [depth * 0.0006, depth * 0.00045, 0.01], [light, light, light], { lit: false });
    }),
    volume([
      { type: 'skyAtmosphere', enabled: true, uniforms: {
        u_clouds: 0, u_sunElevation: elevation, u_sunAzimuth: 180, u_haze: 0.3, u_sunBrightness: 400, u_sunSize: 8,
      } },
      { type: 'heightFog', enabled: true, uniforms: {
        u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0, u_volumetric: 0,
      }, colors: { u_fogColor: { r: 0.5, g: 0.5, b: 0.5, a: 1 } } },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation });
  const mist = srgbDecode(0.5);
  // Keep the wide ridge's lighting and camera. Raise exposure by one stop
  // and predict the highlight shoulder before the neutral display transform.
  const ev = 1, strength = 2, threshold = 0.45;
  const output = rgb => encodeLinear8(shoulder
    ? pbrNeutral(highlightCompression(scale(rgb, 2 ** ev), strength, threshold)) : rgb);
  const expect = rocks.map(({ x, y, depth, light }, i) => {
    // The blended sprite tests scene depth but leaves it unwritten, so the fog leaves its tint.
    if (i === 2 && farComponent === 'sprite') {
      const channel = Math.round(light * 255);
      return { ...probeFrom(x, y, depth, fov), rgb: [channel, channel, channel], tol: 2 };
    }
    if (i === 2 && farComponent === 'particle') return { ...probeFrom(x, y, depth, fov), rgb: [255, 0, 0], tol: 2 };
    const transmission = Math.exp(-density * Math.hypot(x, y, depth));
    const value = light * transmission + mist * (1 - transmission);
    return { ...probeFrom(x, y, depth, fov), rgb: output([value, value, value]), tol: 2 };
  });
  if (shoulder) {
    const { effects } = doc.entities.at(-1).components[1].data;
    const sky = effects[0].uniforms;
    effects.push({ type: 'autoExposure', enabled: true, uniforms: { u_minEV: ev, u_maxEV: ev, u_meterSkyWeight: 0 } },
      { type: 'highlightCompression', enabled: true, uniforms: { u_intensity: strength, u_threshold: threshold } });
    const sun = sunVector(elevation, sky.u_sunAzimuth);
    const atmosphere = { altitude: 0.1, haze: sky.u_haze, intensity: 1 };
    // The central pixel is fully inside the enlarged disc.
    const centre = domeRef(pixelDir(SIZE / 2, SIZE / 2, elevation, 0, fov), sun, atmosphere);
    const trans = sunTransmittance(sun, atmosphere.altitude, atmosphere.haze);
    expect.push({ x: 0.5, y: 0.5, rgb: output(centre.map((v, k) => v + trans[k] * sky.u_sunBrightness)), tol: 7 });
    // Clear of both the solar disc and the geometry. Probe the bright
    // horizon as well as the dimmer upper sky on the same view column.
    for (const j of [32, 128, 192]) {
      const i = 24, dir = pixelDir(i, j, elevation, 0, fov);
      const air = domeRef(dir, sun, atmosphere);
      expect.push({ x: i / (SIZE - 1), y: j / (SIZE - 1), rgb: output(air), tol: 12 });
    }
    return { id, doc, colorSpace: 'linear', outputTransform: 'neutral', warm: true, steps: 12, expect,
      counters: { 'render.depth.logarithmic': 1 },
      about: 'A backlit perspective ridge keeps its fog contrast and sky gradient after exposure and highlight compression' };
  }
  expect.push({ x: 0.5, y: 0.5, rgb: [255, 255, 255], tol: 2 });
  return { id, doc, colorSpace: 'linear', warm: true, expect,
    ...(farComponent === 'sprite' ? { depthLayers: 2 } : {}),
    ...(farComponent === 'particle' ? { play: true, steps: 12, files: { [`${id}.esmaterial`]: {
      version: '1.0', type: 'material', shader: 'builtin:particle', blendMode: 0, depthTest: true, depthWrite: false, cull: 0,
      properties: { u_softness: 0 },
    } } } : {}),
    ...(suffix ? { counters: { 'render.depth.logarithmic': 1 } } : {}),
    about: farComponent !== 'mesh' ? `A depth-tested ${farComponent} remains visible beside a distant mesh in the same wide perspective view`
      : 'A clipped sun preserves near and distant slopes, with perspective fog applied over their individual ray lengths' };
}

function perspectiveRidgeWithoutEffects() {
  const id = 'oracle-perspective-ridge-without-effects';
  const ridge = perspectiveBacklitRidge({ nearPlane: 0.03, distantDepth: 180000 });
  const doc = structuredClone(ridge.doc);
  doc.name = id;
  doc.entities.pop();
  const lights = [0.25, 0.4, 0.72];
  for (const [index, object] of doc.entities.slice(1).entries()) {
    const light = lights[index];
    object.components[1].data.color = { r: light, g: light, b: light, a: 1 };
  }
  const expect = [...lights, 0].map((light, i) => {
    const channel = Math.round(light * 255);
    return { ...ridge.expect[i], rgb: [channel, channel, channel] };
  });
  return { id, doc, play: true, warm: true, steps: 12, expect, counters: { 'render.depth.logarithmic': 1 },
    about: 'An independent perspective camera retains distant geometry without a post-processing stack' };
}

function perspectiveRidgeWithExposure(local = false) {
  const suffix = local ? '-with-local-exposure' : '-with-exposure';
  const ridge = perspectiveBacklitRidge({ nearPlane: 0.01, distantDepth: 180000, suffix });
  const { effects } = ridge.doc.entities.at(-1).components[1].data;
  // Hold a unit gain so the depth-enabled and exposure-free fixtures have the same expected colours.
  effects.push({ type: 'autoExposure', enabled: true, uniforms: { u_minEV: 0, u_maxEV: 0, u_meterSkyWeight: 0 } });
  if (local) effects.push({ type: 'localExposure', enabled: true, uniforms: { u_highlightContrast: 1, u_shadowContrast: 1 } });
  const effect = local ? 'Local exposure after auto exposure' : 'Auto exposure';
  return { ...ridge, steps: 12, about: `${effect} keeps precise depth for backlit slopes` };
}

function perspectiveRidgeDepthPrecision(guides = false) {
  const id = `oracle-perspective-ridge-depth-precision${guides ? '-guides' : ''}`;
  const ridge = perspectiveBacklitRidge({ nearPlane: 0.05, distantDepth: 180000 });
  const { doc } = ridge;
  doc.name = id;
  doc.entities.pop(); // Isolate depth from the sky and fog.
  const front = structuredClone(doc.entities.at(-1));
  front.id = Math.max(...doc.entities.map(entity => entity.id)) + 1;
  front.name = 'Closer blue slope';
  const { position, scale } = front.components[0].data;
  for (const axis of ['x', 'y', 'z']) {
    // Move along the same view ray and retain the projected footprint.
    position[axis] *= 0.985;
    scale[axis] *= 0.985;
  }
  const blue = [0.1, 0.55, 0.82];
  front.components[1].data.color = { r: blue[0], g: blue[1], b: blue[2], a: 1 };
  doc.entities.push(front);
  const colors = [[0.04, 0.04, 0.04], [0.04, 0.04, 0.04], blue, [0, 0, 0]];
  const expect = ridge.expect.map((point, i) => ({ ...point, rgb: encodeLinear8(colors[i]) }));
  if (guides) {
    const rotation = cameraQuat(12, 0);
    const depthTestedSceneGuides = [[-0.1, 190000], [0.1, 170000]].map(([center, depth]) =>
      [-0.046, 0.046].map(offset => {
        const [x, y, z] = rotate(rotation, [(offset + center) * depth, -0.13 * depth, -depth]);
        return { x, y, z };
      }));
    const orange = [255, 153, 0];
    expect[2] = { ...expect[2], rgb: orange };
    expect.push({ ...probeFrom(-0.062, 0.13, 1, 36), rgb: orange, tol: 3 });
    expect.push({ ...probeFrom(0.1, 0.119, 1, 36), rgb: encodeLinear8(blue), tol: 3 });
    return { id, doc, colorSpace: 'linear', steps: 8, stepWaitMs: 20, expect, depthTestedSceneGuides,
      quality: { mode: 'off', asyncShaderCompile: false },
      about: 'Depth-tested world guides leave logarithmic depth active and remain visible only in front of the far slopes' };
  }
  return { id, doc, colorSpace: 'linear', steps: 8, stepWaitMs: 20,
    quality: { mode: 'off', asyncShaderCompile: false }, expect,
    about: 'At a 4000000:1 clip range WebGPU retains a distant silhouette and resolves two overlapping slopes by depth' };
}

function perspectiveRidgesInSplitViews() {
  const source = perspectiveRidgeDepthPrecision();
  const id = 'oracle-perspective-ridges-in-split-views';
  const { doc } = source;
  doc.name = id;
  const left = doc.entities[0];
  const right = structuredClone(left);
  right.id = Math.max(...doc.entities.map(entity => entity.id)) + 1;
  right.name = 'Right camera';
  for (const [i, camera] of [left, right].entries()) {
    Object.assign(camera.components[1].data, { priority: i, viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
  }
  doc.entities.unshift(right);
  const colors = [[10, 10, 10], [10, 10, 10], [26, 140, 209], [0, 0, 0]];
  const expect = [0, 1].flatMap(half => source.expect.map((point, i) => ({
    ...point, x: (point.x + half) * 0.5, rgb: colors[i],
  })));
  return { ...source, id, colorSpace: 'gamma', play: true, width: SIZE * 2, height: SIZE,
    counters: { 'render.depth.logarithmic': 1 }, expect,
    about: 'Two independently clearing cameras preserve wide-depth silhouettes without post-processing effects' };
}

function perspectiveRidgeInCameraPreview() {
  const ridge = perspectiveRidgeDepthPrecision();
  const id = 'oracle-perspective-ridge-in-camera-preview';
  ridge.doc.name = id;
  const preview = ridge.doc.entities[0];
  preview.components[1].data.isActive = false;
  const live = structuredClone(preview);
  live.id = Math.max(...ridge.doc.entities.map(entity => entity.id)) + 1;
  live.name = 'Live camera';
  live.components[1].data.isActive = true;
  live.components[1].data.farPlane = 100;
  ridge.doc.entities.push(live);
  const colors = [[10, 10, 10], [10, 10, 10], [26, 140, 209], [0, 0, 0]];
  return { ...ridge, id, colorSpace: 'gamma', previewCamera: preview.id, play: true,
    expect: ridge.expect.map((point, i) => ({ ...point, rgb: colors[i] })),
    about: 'The offscreen color preview of an inactive perspective camera retains distant geometry without a post-processing stack' };
}

function perspectiveRidgeWithScreenGuide() {
  const ridge = perspectiveRidgeDepthPrecision();
  const id = 'oracle-perspective-ridge-with-screen-guide';
  ridge.doc.name = id;
  const depth = 1000, rotation = cameraQuat(12, 0);
  const overScreenGuide = [-0.245, -0.054].map(offset => {
    const [x, y, z] = rotate(rotation, [offset * depth, -0.13 * depth, -depth]);
    return { x, y, z };
  });
  const colors = [[0, 255, 230], [0, 255, 230], [26, 140, 209], [0, 0, 0]];
  const expect = ridge.expect.map((point, i) => ({ ...point, rgb: colors[i] }));
  expect.push({ ...probeFrom(-0.1, 0.112, 1, 36), rgb: [10, 10, 10], tol: 3 });
  return { ...ridge, id, colorSpace: 'gamma', play: true, overScreenGuide, expect,
    counters: { 'render.depth.logarithmic': 1 },
    about: 'A color-only screen overlay keeps both the guide and the distant slopes visible without a post-processing stack' };
}

function perspectiveRidgeWithScreenEffect() {
  const ridge = perspectiveRidgeWithoutEffects();
  const id = 'oracle-perspective-ridge-with-screen-effect';
  const doc = structuredClone(ridge.doc);
  doc.name = id;
  const plate = structuredClone(doc.entities.at(-1));
  plate.id = doc.entities.length;
  plate.name = 'Closer plate in front of the distant slope';
  const { position, scale } = plate.components[0].data;
  for (const axis of ['x', 'y', 'z']) {
    position[axis] *= 0.92;
    scale[axis] *= 0.92;
  }
  plate.components[1].data.color = { r: 0.1, g: 0.55, b: 0.82, a: 1 };
  doc.entities.splice(doc.entities.length - 1, 0, plate);
  const expect = [[0.25, 0.25, 0.25], [0.4, 0.4, 0.4], [0.1, 0.55, 0.82], [0, 0, 0]]
    .map((color, i) => ({ ...ridge.expect[i], rgb: encodeLinear8(color.map(channel => channel * 0.5)) }));
  return { ...ridge, id, doc, expect, colorSpace: 'linear', screenEffect: { type: 'colorGrade', uniforms: { u_exposure: -1 } },
    about: 'The screen stack grades the composed camera picture after depth resolves overlapping far geometry' };
}

function perspectiveRidgeWithUnderlay() {
  const ridge = perspectiveRidgeDepthPrecision();
  const id = 'oracle-perspective-ridge-with-underlay';
  ridge.doc.name = id;
  const depth = 190000;
  const rotation = cameraQuat(12, 0);
  const preSceneGuide = [-0.146, -0.054].map(offset => {
    const [x, y, z] = rotate(rotation, [offset * depth, -0.13 * depth, -depth]);
    return { x, y, z };
  });
  return { ...ridge, id, preSceneGuide, counters: { 'render.depth.logarithmic': 1 },
    expect: [...ridge.expect, { ...probeFrom(-0.062, 0.13, 1, 36), rgb: [0, 255, 230], tol: 3 }],
    about: 'The scene keeps precise depth after a color-only underlay, with the distant slope covering the line' };
}

function fogAgainstSky(fogFirst, height = false) {
  const id = `oracle-${height ? 'height-fog' : 'froxel'}-${fogFirst ? 'before' : 'after'}-sky`;
  const elevation = 16, fogFar = height ? 100000 : 3000, density = Math.log(4) / fogFar, surfaceDepth = 600;
  const rotation = cameraQuat(elevation, 0);
  const rgb = [0.2, 0.14, 0.07];
  const sky = { type: 'skyAtmosphere', enabled: true, uniforms: {
    u_clouds: 0, u_moon: 0, u_stars: 0, u_intensity: 0, u_haze: 0.2, u_sunAzimuth: 180,
    u_sunElevation: elevation, u_sunBrightness: 1, u_sunSize: 8,
  } };
  const fog = height ? {
    type: 'heightFog', enabled: true, uniforms: { u_density: density, u_skyFog: 1, u_heightFalloff: 0, u_inscatter: 0 },
    colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
  } : { type: 'froxelFog', enabled: true, uniforms: { u_density: density, u_far: fogFar, u_blend: 1 } };
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: FOV, nearPlane: 1, farPlane: 5000 }),
    mesh('Backlit near slope', 'cube', rotate(rotation, [-250, 0, -surfaceDepth - 1]), [1.2, 2, 0.02], rgb, { lit: false }),
    volume(fogFirst ? [fog, sky] : [sky, fog]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation });
  // With the dome, stars and moon disabled, only the atmosphere-filtered sun feeds the fog along the sky ray.
  const centrePixel = SIZE / 2;
  const centre = centrePixel / (SIZE - 1);
  const solar = sunTransmittance(pixelDir(centrePixel, centrePixel, elevation, 0), 0.1, 0.2);
  const skyRgb = encodeLinear8(solar.map(c => c * Math.exp(-density * fogFar)));
  const surfaceRgb = encodeLinear8(rgb.map(c => c * Math.exp(-density * Math.hypot(surfaceDepth, 250))));
  return { id, doc, colorSpace: 'linear', warm: true, expect: [
    { x: centre, y: centre, rgb: skyRgb, tol: 12 },
    { x: 0.2, y: 0.5, rgb: surfaceRgb, tol: 3 },
  ], about: 'Fog extinction attenuates the sky and stops at the nearer slope in either authored effect order' };
}

function backlitSubsurface() {
  const id = 'oracle-sky-backlit-subsurface';
  const material = `${id}.esmaterial`;
  const { doc } = backlitRidge();
  doc.name = id;
  const marked = doc.entities[1].components[1].data;
  const reference = doc.entities[2].components[1].data;
  marked.color = reference.color = { r: 0, g: 0, b: 0, a: 1 };
  marked.material = `/scenes/${material}`;
  marked.lit = true;
  doc.entities[3].components[1].data.effects[0].uniforms.u_sunSize = 8;
  // The first solid pixel at the left edge carries the subsurface alpha.
  // It must occlude the same HDR background as the ordinary opaque patch.
  return {
    id, doc, colorSpace: 'linear', warm: true, steps: 8,
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: { u_roughness: 1, u_subsurface: 1 },
    } },
    expect: [
      { x: 63 / (SIZE - 1), y: 0.6, rgb: [255, 255, 255], tol: 2 },
      ...[64, 65, 191].map((x) => ({ x: x / (SIZE - 1), y: 0.6, rgb: [0, 0, 0], tol: 2 })),
    ],
  };
}

function distanceFogSkyEdge(fogFirst) {
  const id = `oracle-distance-fog-${fogFirst ? 'before' : 'after'}-sky-edge`;
  const { doc } = backlitSubsurface();
  doc.name = id;
  // Move the left panel by a quarter pixel, so the first pixel is 3/4 covered.
  doc.entities[1].components[0].data.position.x += 0.2;
  const sky = { type: 'verifySky', enabled: true, uniforms: {} };
  const fog = { type: 'distanceFog', enabled: true, uniforms: { u_fogNear: 0, u_fogFar: 500 },
    colors: { u_fogColor: { r: 1, g: 0, b: 0, a: 1 } } };
  doc.entities[3].components[1].data.effects = fogFirst ? [fog, sky] : [sky, fog];
  // verifySky is constant blue above the horizon. The depth belongs to the
  // red fogged geometry, but the remaining samples still see the blue sky.
  const blue = [0.1, 0.2, 0.9];
  const red = [1, 0, 0];
  const edge = blue.map((b, i) => b * 0.25 + red[i] * 0.75);
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: [[63, blue], [64, edge], [65, red]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 3,
    })),
  };
}

function distanceFogPerspectiveFragmentRange() {
  const id = 'oracle-distance-fog-perspective-fragment-range';
  const distance = 100000, fogNear = 80000, fogFar = 120000, fov = 60;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, nearPlane: 0.01, farPlane: 1e9 }),
    mesh('Distant slope', 'cube', [0, 0, -distance - 50], [1200, 900, 1], [0, 0, 0], { lit: false }),
    volume([
      { type: 'distanceFog', enabled: true, uniforms: { u_fogNear: fogNear, u_fogFar: fogFar },
        colors: { u_fogColor: { r: 1, g: 0, b: 0, a: 1 } } },
      { type: 'verifySky', enabled: true, uniforms: {} },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(0, 0),
  });
  const row = SIZE / 2;
  // WebGL shades the covered samples before resolving MSAA. The centre and
  // off-axis probes distinguish the actual ray length from axial clip distance.
  const webglExpect = [32, 128, 224].map((x) => {
    const ray = pixelDir(x, row, 0, 0, fov);
    const fog = clamp01((distance / -ray[2] - fogNear) / (fogFar - fogNear));
    return { x: x / (SIZE - 1), y: row / (SIZE - 1), rgb: encodeLinear8([fog, 0, 0]), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: [{ x: 0.5, y: 0.06, rgb: encodeLinear8([0.1, 0.2, 0.9]), tol: 3 }],
    webglExpect, about: 'Distance fog applied before MSAA resolve retains the range of a distant perspective surface' };
}

function fxaaSkyCoverage(outputTransform) {
  const id = outputTransform ? 'oracle-fxaa-before-neutral-output' : 'oracle-fxaa-sky-coverage';
  const rotation = cameraQuat(12, 0), angle = 24;
  const silhouette = axisAngle([0, 0, 1], angle);
  const panels = [[-56, [0, 0, 0]], [56, [1, 0.35, 0.06]]];
  const fxaa = { type: 'fxaa', enabled: true, uniforms: { u_intensity: 1 } };
  const sky = outputTransform ? { type: 'oracleFlatSky', enabled: true, uniforms: { u_r: 8, u_g: 8, u_b: 8 } }
    : { type: 'verifySky', enabled: true, uniforms: {} };
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: SIZE / 2, clearFlags: 3 });
    Object.assign(eye.components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation });
    return [eye, ...panels.map(([x, rgb], i) => {
      const panel = mesh(i === 0 ? 'Dark silhouette' : 'Lit silhouette', 'cube', rotate(rotation, [x, 0, -400]),
        [0.36, 1.22, 0.002], rgb, { lit: false });
      panel.components[0].data.rotation = mulQ(rotation, silhouette);
      return panel;
    }), volume(outputTransform ? [sky, fxaa] : [fxaa, sky])];
  });
  const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
  const mask = (x, y) => {
    const u = x + 0.5 - SIZE / 2 + 56, v = SIZE / 2 - 0.5 - y;
    return Math.abs(u * cos + v * sin) < 18 && Math.abs(v * cos - u * sin) < 61 ? 1 : 0;
  };
  const filtered = (x, y, surfaceLuma) => {
    // After the sky the original FXAA decision reads combined luminance.
    // Before the sky it reads the coverage boundary directly.
    const guide = outputTransform ? (x, y) => mask(x, y) ? surfaceLuma : 8 : mask;
    const a = guide(x - 1, y - 1), b = guide(x + 1, y - 1), c = guide(x - 1, y + 1), d = guide(x + 1, y + 1);
    const dx = c + d - a - b, dy = a + c - b - d;
    const divisor = Math.min(Math.abs(dx), Math.abs(dy)) + Math.max((a + b + c + d) / 32, 1 / 128);
    const sample = t => {
      const u = x + Math.max(-8, Math.min(8, dx / divisor)) * t;
      const v = y + Math.max(-8, Math.min(8, dy / divisor)) * t;
      const i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j;
      return (mask(i, j) * (1 - f) + mask(i + 1, j) * f) * (1 - g)
        + (mask(i, j + 1) * (1 - f) + mask(i + 1, j + 1) * f) * g;
    };
    return (sample(-1 / 6) + sample(1 / 6) + sample(-0.5) + sample(0.5)) / 4;
  };
  const background = outputTransform ? pbrNeutral([8, 8, 8]) : [0.1, 0.2, 0.9];
  const expect = panels.flatMap(([, rgb], i) => [[52, 128], [53, 128], [54, 128], [72, 128], [44, 128]].map(([x, y]) => {
    const coverage = filtered(x, y, dot(rgb, [0.299, 0.587, 0.114]));
    const surface = outputTransform ? pbrNeutral(rgb) : rgb;
    return { x: (x + i * 112) / (SIZE - 1), y: y / (SIZE - 1), tol: 4,
      rgb: encodeLinear8(background.map((b, channel) => b * (1 - coverage) + surface[channel] * coverage)) };
  }));
  return { id, doc, colorSpace: 'linear', outputTransform, msaa: 1, warm: true, steps: 8, expect,
    about: outputTransform ? 'FXAA keeps dark and lit silhouettes separate from the bright sky for Neutral output'
      : 'FXAA filters silhouette coverage before underlaying the sky, including radiance-free black surfaces' };
}

function sharpenSkyCoverage() {
  const id = 'oracle-sharpen-sky-coverage';
  const { doc } = fxaaSkyCoverage();
  doc.name = id;
  const surface = doc.entities[2].components[1].data;
  Object.assign(surface, { opaque: false, color: { ...surface.color, a: 0.4 } });
  doc.entities[3].components[1].data.effects[0] = { type: 'sharpen', enabled: true, uniforms: { u_intensity: 1, u_limit: 0.75 } };
  const background = [0.1, 0.2, 0.9];
  const covered = background.map((v, i) => v * 0.6 + [1, 0.35, 0.06][i] * 0.4);
  const expect = [[52, background], [53, [0, 0, 0]], [164, background], [165, covered], [166, covered], [184, covered]]
    .map(([x, rgb]) => ({ x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb: encodeLinear8(rgb), tol: 3 }));
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 8, expect,
    about: 'Sharpen leaves a flat translucent surface uniform instead of turning its coverage edge into a bright rim' };
}

function heightFogOnSkyEdge(skyHaze, graded = false) {
  const id = graded ? 'oracle-height-fog-graded-sky-edge'
    : skyHaze ? 'oracle-height-fog-hazy-sky-edge' : 'oracle-height-fog-clear-sky-edge';
  const { doc } = distanceFogSkyEdge(false);
  doc.name = id;
  // Half of this pixel sees the black ridge at 100,000 units and half sees the sky.
  doc.entities[1].components[0].data.position.x += 0.2;
  delete doc.entities[1].components[1].data.material;
  doc.entities[1].components[1].data.lit = false;
  const effects = doc.entities[3].components[1].data.effects;
  const brightness = 0.35;
  if (!skyHaze) effects[0] = { type: 'skyAtmosphere', enabled: true, uniforms: {
    u_sunElevation: 12, u_sunAzimuth: 180, u_sunBrightness: brightness,
    u_haze: 0, u_altitude: 0.1, u_intensity: 0, u_clouds: 0, u_moon: 0, u_stars: 0,
  } };
  effects[1] = {
    type: 'heightFog', enabled: true,
    uniforms: { u_density: Math.log(4) / 100000, u_heightFalloff: 0, u_skyFog: skyHaze,
      u_fogSkyDistance: 100000, u_inscatter: 0 },
    colors: { u_fogColor: { r: 1, g: 0, b: 0, a: 1 } },
  };
  const intensity = 0.25;
  if (skyHaze) {
    const light = sun(sunAim(12, 180), intensity, undefined, { meshShadows: false });
    doc.entities.push({ ...light, id: doc.entities.length });
    Object.assign(effects[1].uniforms, { u_volumetric: 1, u_inscatter: 1, u_volumeRange: 100000 });
  }
  const background = skyHaze ? [0.1, 0.2, 0.9] : sunTransmittance(sunVector(12, 180), 0.1, 0).map(v => v * brightness);
  const phase = (1 + 0.55) / (4 * (1 - 0.55) ** 2);
  const scatter = skyHaze ? intensity * 0.5 * phase : 0;
  const ridge = [1, 0, 0].map(value => 0.75 * (value + scatter));
  const sky = background.map((value, i) => value * (1 - 0.75 * skyHaze) + ridge[i] * skyHaze);
  const edge = sky.map((value, i) => (value + ridge[i]) * 0.5);
  if (graded) effects.splice(1, 0, { type: 'colorGrade', enabled: true, uniforms: { u_exposure: -1 } });
  if (!skyHaze) effects.splice(1, 0, { type: 'gtao', enabled: true, uniforms: {} });
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: [[63, sky], [64, edge], [65, ridge]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(graded ? rgb.map(value => value * 0.5) : rgb), tol: x === 63 && !skyHaze ? 5 : 3,
    })), about: graded ? 'Grading sees the complete sky and ridge after their separate height fog paths'
      : 'Height fog uses the distinct sky and ridge paths at a multisampled silhouette' };
}

function heightFogAuthoredSkyDistance() {
  const id = 'oracle-height-fog-authored-sky-distance';
  const { doc, msaa, warm, steps } = heightFogOnSkyEdge(1);
  doc.name = id;
  doc.entities.pop();
  const fog = doc.entities[3].components[1].data.effects[1];
  const skyDistance = 20000, ridgeDistance = 100000, tint = [0.96, 0.83, 0.65];
  Object.assign(fog.uniforms, { u_skyFogDistance: skyDistance, u_inscatter: 0, u_volumetric: 0 });
  fog.colors.u_fogColor = { r: tint[0], g: tint[1], b: tint[2], a: 1 };
  const haze = (colour, distance) => {
    const transmission = Math.exp(-fog.uniforms.u_density * distance);
    return colour.map((value, i) => value * transmission + srgbDecode(tint[i]) * (1 - transmission));
  };
  const sky = haze([0.1, 0.2, 0.9], skyDistance);
  const ridge = haze([0, 0, 0], ridgeDistance);
  return { id, doc, colorSpace: 'linear', msaa, warm, steps,
    expect: [[63, sky], [64, sky.map((value, i) => (value + ridge[i]) * 0.5)], [65, ridge]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 4,
    })), about: 'The authored height fog distance controls sky transmittance independently of the ridge depth' };
}

export function heightFogSkyOverlayEdge(translucent = false) {
  const id = translucent ? 'oracle-height-fog-sky-overlay-pane' : 'oracle-height-fog-sky-overlay-edge';
  const { doc, msaa, warm, steps } = heightFogOnSkyEdge(1);
  doc.name = id;
  doc.entities.pop();
  const effects = doc.entities[3].components[1].data.effects;
  Object.assign(effects[1].uniforms, { u_skyFog: 0, u_inscatter: 0, u_volumetric: 0 });
  effects[1].colors.u_fogColor = { r: 0.18, g: 0.43, b: 0.32, a: 1 };
  effects.splice(1, 0, { type: 'verifySkyOverlay', enabled: true, uniforms: {} });
  const sky = [0.9, 0.5, 0.95];
  const rock = [0.18, 0.43, 0.32].map(tint => srgbDecode(tint) * 0.75);
  const mixed = rock.map((value, i) => (value + sky[i]) * 0.5);
  if (translucent) doc.entities[1].components[1].data.color = { r: 0, g: 0, b: 0, a: 0.5 };
  const samples = translucent ? [[50, sky], [80, mixed], [170, rock]] : [[63, sky], [64, mixed], [65, rock]];
  return { id, doc, colorSpace: 'linear', msaa: translucent ? 1 : msaa, warm, steps, expect: samples.map(([x, rgb]) => ({
    x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 4,
  })), about: 'An additive sky preserves the distant ridge coverage and gives only the visible sky its light' };
}

function gammaCustomSkyRidge(overlay) {
  const id = overlay ? 'oracle-gamma-custom-sky-overlay-ridge' : 'oracle-gamma-custom-sky-ridge';
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  const effects = doc.entities[3].components[1].data.effects;
  const [base, layer, fog] = effects;
  const baseGain = 0.8, layerGain = overlay ? 0.5 : 0;
  base.uniforms.u_intensity = baseGain;
  layer.uniforms.u_intensity = layerGain;
  if (!overlay) effects.splice(1, 1);
  const sky = [0.1, 0.2, 0.9].map((v, i) => srgbEncode(v * baseGain + [0.8, 0.3, 0.05][i] * layerGain));
  const rock = [fog.colors.u_fogColor.r, fog.colors.u_fogColor.g, fog.colors.u_fogColor.b].map(value => value * 0.75);
  const mixed = rock.map((value, i) => (value + sky[i]) * 0.5);
  return { ...reference, id, colorSpace: 'gamma',
    expect: [[63, sky], [64, mixed], [65, rock]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.6, rgb: rgb.map(v => Math.round(255 * v)), tol: 4,
    })),
    about: overlay ? 'A gamma sky adds the overlay in linear light before compositing the fogged ridge edge'
      : 'A gamma sky encodes the light returned by the custom shader and preserves the fogged ridge edge',
  };
}

function hdrCustomSkyRidge(overlay) {
  const id = overlay ? 'oracle-hdr-custom-sky-overlay-ridge' : 'oracle-hdr-custom-sky-ridge';
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  const [base, layer, fog] = doc.entities[3].components[1].data.effects;
  const baseGain = overlay ? 0.42 : 1;
  const effects = [{ ...base, type: 'verifyHdrSky', uniforms: { u_intensity: baseGain } }];
  if (overlay) effects.push({ ...layer, type: 'verifyHdrSkyOverlay' });
  effects.push(fog,
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: 4 } },
    { type: 'colorGrade', enabled: true, uniforms: { u_exposure: -2 } });
  doc.entities[3].components[1].data.effects = effects;
  const fullSky = [100000, 35000, 16000].map((v, i) => v * baseGain + (overlay ? [110000, 50000, 20000][i] : 0));
  const rock = [fog.colors.u_fogColor.r, fog.colors.u_fogColor.g, fog.colors.u_fogColor.b].map(v => srgbDecode(v) * 0.75);
  const grade = rgb => highlightCompression(rgb, 4, 0).map(v => v * 0.25);
  const surface = grade(rock);
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => {
    const skyCoverage = 1 - coverage;
    // The target stores premultiplied sky. Grading later measures its straight
    // radiance, independent of how much of the fogged ridge covers the pixel.
    const sky = grade(scale(fullSky, Math.min(1, 65504 / (fullSky[0] * skyCoverage))));
    const rgb = encodeLinear8(sky.map((v, i) => v * skyCoverage + surface[i] * coverage));
    return { x: x / (SIZE - 1), y: 0.6, rgb, tol: 4 };
  });
  return { ...reference, id, expect, about: 'An over-range custom sky retains its hue through fog and highlight compression at a ridge edge' };
}

function lensEffectBeforeSkyGrade(type = 'bloom') {
  const id = `oracle-${type === 'bloom' ? 'bloom' : 'lens-flare'}-before-sky-grade-ridge`;
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  doc.entities[3].components[1].data.effects.push(
    { type, enabled: true, uniforms: { u_threshold: 2, u_intensity: 1.5 } },
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: 4 } },
  );
  // The sky peak is below the bloom knee and the flare threshold, so
  // the two sides of the ridge must still enter the shoulder separately.
  const sky = highlightCompression([0.9, 0.5, 0.95], 4, 0);
  const ridge = highlightCompression([0.18, 0.43, 0.32].map(tint => srgbDecode(tint) * 0.75), 4, 0);
  const edge = ridge.map((c, i) => 0.5 * (c + sky[i]));
  return { ...reference, id, expect: [[63, sky], [64, edge], [65, ridge]].map(([x, rgb]) => ({
    x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 3,
  })), about: 'The lens effect keeps the sky and ridge separate for the highlight shoulder even with no glow' };
}

function tonemapSkyRidge(gamma) {
  const id = `oracle-tonemap-sky-ridge${gamma ? '-gamma' : ''}`;
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  doc.entities[3].components[1].data.effects.push({ type: 'tonemap', enabled: true, uniforms: { u_exposure: 2 } });
  const sky = [0.9, 0.5, 0.95].map(value => acesNarkowicz(4 * value));
  const ridge = [0.18, 0.43, 0.32].map(tint => acesNarkowicz(4 * (gamma ? srgbDecode(tint * 0.75) : srgbDecode(tint) * 0.75)));
  const displaySky = gamma ? sky.map(srgbEncode) : sky;
  const displayRidge = gamma ? ridge.map(srgbEncode) : ridge;
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => {
    const rgb = displaySky.map((value, i) => value * (1 - coverage) + displayRidge[i] * coverage);
    return { x: x / (SIZE - 1), y: 0.6, rgb: gamma ? rgb.map(value => Math.round(255 * value)) : encodeLinear8(rgb), tol: 4 };
  });
  return { ...reference, id, colorSpace: gamma ? 'gamma' : 'linear', expect,
    about: 'Manual ACES maps the bright sky and shaded ridge independently at their partially covered edge' };
}

function outputSkyRidge(outputTransform, grading = 'none', scaled = false) {
  const screen = grading === 'screen', graded = grading !== 'none';
  const id = `oracle-output-${outputTransform}-sky-ridge` + (screen ? '-screen' : '') + (scaled ? '-scaled' : '');
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  const sky = [8, 8, 8], ridge = [0.01, 0.02, 0.05];
  doc.entities[1].components[1].data.color = { r: ridge[0], g: ridge[1], b: ridge[2], a: 1 };
  const effects = [{ type: 'oracleFlatSky', enabled: true, uniforms: { u_r: sky[0], u_g: sky[1], u_b: sky[2] } }];
  // Spelling out neutral controls must yield the same exposure as leaving them unset.
  const grade = { type: 'colorGrade', enabled: true, uniforms: { u_exposure: -1 } };
  if (scaled) {
    Object.assign(grade.uniforms, { u_contrast: 1, u_saturation: 1, u_temperature: 0, u_tint: 0,
      u_toneLow: 0.03, u_toneHigh: 0.55, u_curve: 0, u_gain: 1, u_offset: 0 });
    grade.colors = {
      u_shadowTint: { r: 1, g: 1, b: 1, a: 1 },
      u_highlightTint: { r: 1, g: 1, b: 1, a: 1 },
      u_lift: { r: 0, g: 0, b: 0, a: 1 },
    };
  }
  if (grading === 'scene') effects.push(grade);
  doc.entities[3].components[1].data.effects = effects;
  const curve = outputTransform === 'neutral' ? pbrNeutral : rgb => rgb.map(acesNarkowicz);
  const skyLight = curve(scale(sky, graded ? 0.5 : 1)), ridgeLight = curve(scale(ridge, graded ? 0.5 : 1));
  // Whole-multiple presentation copies each internal texel to a 2x2 block.
  const size = scaled ? 2 * SIZE : SIZE;
  const samples = scaled ? [[127, 0], [128, 0.5], [129, 0.5], [130, 1]] : [[63, 0], [64, 0.5], [65, 1]];
  const expect = samples.map(([x, coverage]) => ({
    x: x / (size - 1), y: 0.6, tol: 4,
    rgb: encodeLinear8(skyLight.map((channel, i) => channel * (1 - coverage) + ridgeLight[i] * coverage)),
  }));
  return { ...reference, id, outputTransform, expect, ...(screen ? { screenEffect: grade } : {}),
    ...(scaled ? { width: size, height: size, quality: { mode: 'low', asyncShaderCompile: false,
      profiles: { low: { renderScale: 0.5, msaaSamples: 4, skipEffects: [] } } } } : {}),
    about: 'The project output curve combines the sky and shaded ridge in display light, after any scene or screen grade' };
}

function vignetteBeforeSkyGrade() {
  const id = 'oracle-vignette-before-sky-grade-ridge';
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  const intensity = 0.95, radius = 0.95, softness = 0.9;
  doc.entities[3].components[1].data.effects.push(
    { type: 'vignette', enabled: true, uniforms: { u_intensity: intensity, u_radius: radius, u_softness: softness } },
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: 4 } },
  );
  const sky = [0.9, 0.5, 0.95];
  const ridge = [0.18, 0.43, 0.32].map(tint => srgbDecode(tint) * 0.75);
  const expect = [145, 153, 169].flatMap(y => [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => {
    const distance = Math.hypot(2 * (x + 0.5) / SIZE - 1, 2 * (y + 0.5) / SIZE - 1);
    const gain = 1 - intensity * smoothstep(radius - softness, radius, distance);
    const shoulder = rgb => highlightCompression(scale(rgb, gain), 4, 0);
    const surface = shoulder(ridge);
    const rgb = encodeLinear8(shoulder(sky).map((c, i) => c * (1 - coverage) + surface[i] * coverage));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 3 };
  }));
  return { ...reference, id, expect, about: 'Vignette attenuates both the sky and the ridge before the highlight shoulder' };
}

function grayscaleBeforeSkyGrade() {
  const id = 'oracle-grayscale-before-sky-grade-ridge';
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  doc.entities[3].components[1].data.effects.push(
    { type: 'grayscale', enabled: true, uniforms: { u_intensity: 1 } },
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: 4 } },
  );
  const shoulder = ([r, g, b]) => {
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    return highlightCompression([luminance, luminance, luminance], 4, 0);
  };
  const sky = shoulder([0.9, 0.5, 0.95]);
  const ridge = shoulder([0.18, 0.43, 0.32].map(tint => srgbDecode(tint) * 0.75));
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => ({
    x: x / (SIZE - 1), y: 0.6,
    rgb: encodeLinear8(sky.map((channel, i) => channel * (1 - coverage) + ridge[i] * coverage)), tol: 3,
  }));
  return { ...reference, id, expect, about: 'Grayscale keeps the fogged ridge separate for highlight compression' };
}

function sharpenAfterSkyGrade() {
  const id = 'oracle-sharpen-after-sky-grade-ridge';
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  doc.entities[3].components[1].data.effects.push(
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: 4 } },
    { type: 'sharpen', enabled: true, uniforms: { u_intensity: 0.5, u_limit: 0 } },
  );
  const sky = highlightCompression([0.9, 0.5, 0.95], 4, 0);
  const ridge = highlightCompression([0.18, 0.43, 0.32].map(tint => srgbDecode(tint) * 0.75), 4, 0);
  // The three middle columns form a linear ramp after separate grading.
  // Sharpening leaves the midpoint in place and clamps the two endpoints.
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => ({
    x: x / (SIZE - 1), y: 0.6,
    rgb: encodeLinear8(sky.map((channel, i) => channel * (1 - coverage) + ridge[i] * coverage)), tol: 3,
  }));
  return { ...reference, id, expect, about: 'Sharpen reads its neighbours after sky and terrain highlights are graded separately' };
}

function sceneLutBeforeSkyGrade() {
  const id = 'oracle-scene-lut-before-sky-grade-ridge';
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  doc.entities[3].components[1].data.effects.push(
    { type: 'lutGrade', enabled: true, uniforms: { u_intensity: 1 },
      textures: { u_lut: '/scenes/lut-grade/lut.png' } },
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: 4 } },
  );
  // The fixture LUT exchanges red and blue. Grade each layer before resolving the edge.
  const grade = ([r, g, b]) => highlightCompression([b, g, r], 4, 0);
  const sky = grade([0.9, 0.5, 0.95]);
  const ridge = grade([0.18, 0.43, 0.32].map(tint => srgbDecode(tint) * 0.75));
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => ({
    x: x / (SIZE - 1), y: 0.6,
    rgb: encodeLinear8(sky.map((channel, i) => channel * (1 - coverage) + ridge[i] * coverage)), tol: 4,
  }));
  return { ...reference, id, expect, play: true, steps: 16,
    about: 'A scene LUT preserves the separate sky and fogged terrain colors for subsequent highlight compression' };
}

function shaftsBeforeSkyGrade(unlit = false) {
  const id = unlit ? 'oracle-unlit-shafts-before-sky-grade-ridge' : 'oracle-shafts-before-sky-grade-ridge';
  const reference = heightFogSkyOverlayEdge();
  const { doc } = reference;
  doc.name = id;
  doc.entities[3].components[1].data.effects.push(
    { type: 'lightShafts', enabled: true,
      // With no scene sun the effect is unlit. With the authored direction aligned to the
      // orthographic camera, each ray samples only the openness of its own pixel.
      uniforms: { u_followSun: unlit ? 1 : 0, u_sunAzimuth: 180, u_sunElevation: 12, u_decay: 1, u_intensity: 0.45 },
      colors: { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } } },
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: 4 } },
  );
  const sky = [0.9, 0.5, 0.95];
  const ridge = [0.18, 0.43, 0.32].map(tint => srgbDecode(tint) * 0.75);
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => {
    const glow = unlit ? 0 : 0.45 * (1 - coverage);
    const shoulder = rgb => highlightCompression(rgb.map(channel => channel + glow), 4, 0);
    const surface = shoulder(ridge);
    return { x: x / (SIZE - 1), y: 0.6,
      rgb: encodeLinear8(shoulder(sky).map((channel, i) => channel * (1 - coverage) + surface[i] * coverage)), tol: 3 };
  });
  return { ...reference, id, expect, about: unlit ? 'Light shafts with no sun leave the ridge coverage available for grading'
    : 'Shaft light is added to each covered sample before the sky and ridge are graded separately' };
}

function heightFogThinRidge(stacked = false, graded = false) {
  const id = graded ? 'oracle-stacked-fog-graded-ridge-depth'
    : stacked ? 'oracle-stacked-fog-thin-ridge-depth' : 'oracle-height-fog-thin-ridge-depth';
  const rotation = cameraQuat(12, 0);
  const fov = 20, tanHalf = Math.tan(fov * Math.PI / 360);
  const near = 400, far = 100000, density = Math.log(4) / far;
  const ridge = [0.04, 0.24, 0.08], slope = stacked ? ridge : [0.29, 0.24, 0.19];
  const localFar = 1800, localDensity = 0.001;
  const panel = (name, left, right, top, bottom, depth, value) => {
    const width = (stacked ? 2 * depth * tanHalf : 200) / SIZE;
    const center = [(0.5 * (left + right) - SIZE / 2) * width, (SIZE / 2 - 0.5 * (top + bottom)) * width, -depth - 0.1];
    const entity = mesh(name, 'cube', rotate(rotation, center), [(right - left) * width / 100, (bottom - top) * width / 100, 0.002],
      value, { lit: false, castShadows: false });
    entity.components[0].data.rotation = rotation;
    return entity;
  };
  const doc = scene(id, () => [
    camera({ farPlane: 200000, ...(stacked ? { projectionType: 0, fov, nearPlane: 100 } : {}) }),
    panel('Thin foreground ridge', 64.5, 65.5, 152, 200, near, ridge),
    panel('Distant slope', 60, 80, 120, 152, far, slope),
    volume([
      { type: 'verifySky', enabled: true, uniforms: {} },
      ...(graded ? [{ type: 'colorGrade', enabled: true, uniforms: { u_exposure: -1 } }] : []),
      { type: 'heightFog', enabled: true, uniforms: { u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0 },
        colors: { u_fogColor: { r: 1, g: 0, b: 0, a: 1 } } },
      ...(stacked ? [{ type: 'froxelFog', enabled: true, uniforms: {
        u_density: localDensity, u_far: localFar, u_blend: 1,
      } }] : []),
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation });
  const localTransmit = distance => stacked ? Math.exp(-localDensity * Math.min(distance, localFar)) : 1;
  const sky = [0.1, 0.2, 0.9].map(color => color * localTransmit(localFar));
  const fog = (rgb, depth, x, y) => {
    const rayScale = stacked ? Math.hypot(1, (2 * (x + 0.5) / SIZE - 1) * tanHalf, (2 * (y + 0.5) / SIZE - 1) * tanHalf) : 1;
    const distance = depth * rayScale;
    const transmit = Math.exp(-density * distance);
    return rgb.map((color, i) => ((i === 0 ? 1 - transmit : 0) + color * transmit) * localTransmit(distance));
  };
  const edge = x => fog(ridge, near, x, 152).map((color, i) => (color + sky[i]) * 0.5);
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: [[63, 152, sky], [64, 151, fog(slope, far, 64, 151)], [64, 152, edge(64)], [65, 152, edge(65)]].map(([x, y, rgb]) => ({
      x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(graded ? rgb.map(value => value * 0.5) : rgb), tol: 4,
    })), about: graded ? 'The two fog effects share the preserved sky and ridge before grading the final colour'
      : 'A one-pixel ridge does not borrow fog depth from a more distant surface next to it' };
}

function heightFogDiagonalSilhouette(withForeground = false) {
  const id = withForeground ? 'oracle-height-fog-diagonal-depth-match' : 'oracle-height-fog-diagonal-silhouette';
  const rotation = cameraQuat(12, 0);
  const colour = [0.04, 0.24, 0.08], sky = [0.1, 0.2, 0.9];
  const distance = 100000, pixel = 200 / SIZE;
  const foregroundDistance = 3000, foregroundColour = [0.05, 0.20, 0.07];
  const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
  const panel = (name, left, right, top, bottom, depth = distance, rgb = colour) => {
    const center = [(0.5 * (left + right) - SIZE / 2) * pixel, (SIZE / 2 - 0.5 * (top + bottom)) * pixel, -depth - 0.1];
    const entity = mesh(name, 'cube', rotate(rotation, center), [(right - left) * pixel / 100, (bottom - top) * pixel / 100, 0.002],
      rgb, { lit: false, castShadows: false });
    entity.components[0].data.rotation = rotation;
    return entity;
  };
  const start = 92, stride = 24, row = 152;
  const doc = scene(id, () => [
    camera({ orthoSize: 100, farPlane: 200000 }),
    ...corners.flatMap(([dx, dy], i) => {
      const x = start + stride * i;
      const tinyX = x + (dx < 0 ? 0 : 0.5), tinyY = row + (dy < 0 ? 0 : 0.5);
      // In one pixel only a quarter is covered. The continuation of the ridge is across its corner.
      const panels = [panel('Ridge corner', tinyX, tinyX + 0.5, tinyY, tinyY + 0.5),
        panel('Ridge', x + dx, x + dx + 1, row + dy, row + dy + 1)];
      if (withForeground) {
        panels.push(panel('Near slope', x + dx, x + dx + 1, row, row + 1, foregroundDistance, foregroundColour));
      }
      return panels;
    }),
    volume([
      { type: 'verifySky', enabled: true, uniforms: {} },
      { type: 'heightFog', enabled: true, uniforms: {
        u_density: Math.log(4) / distance, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0,
      }, colors: { u_fogColor: { r: 1, g: 0, b: 0, a: 1 } } },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation });
  const fogged = (rgb, depth) => {
    const transmission = 4 ** (-depth / distance);
    return rgb.map((c, i) => c * transmission + (i === 0 ? 1 - transmission : 0));
  };
  const ridge = fogged(colour, distance);
  const side = withForeground ? fogged(foregroundColour, foregroundDistance) : sky;
  const edge = ridge.map((c, i) => 0.25 * c + 0.75 * sky[i]);
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: corners.flatMap(([dx, dy], i) => {
      const x = start + stride * i;
      return [[x, row, edge], [x + dx, row + dy, ridge], [x + dx, row, side]].map(([u, v, rgb]) => ({
        x: u / (SIZE - 1), y: v / (SIZE - 1), rgb: encodeLinear8(rgb), tol: 4,
      }));
    }),
    about: withForeground
      ? 'A distant ridge corner gets its fog depth from a matching diagonal even beside a similarly coloured near slope'
      : 'Fog preserves the depth of a partially covered ridge corner beside diagonal geometry' };
}

function subsurfaceBeforeDistanceFog() {
  const id = 'oracle-subsurface-before-distance-fog-edge';
  const reference = distanceFogOnPartialDepth();
  reference.doc.name = id;
  reference.doc.entities[3].components[1].data.effects.unshift({ type: 'subsurface', enabled: true, uniforms: {} });
  return { ...reference, id, about: 'Distance fog shades the covered part of a resolved silhouette even after subsurface scattering' };
}

function subsurfaceBeforeSkyEdge() {
  const id = 'oracle-subsurface-before-sky-edge';
  const reference = distanceFogOnPartialDepth();
  reference.doc.name = id;
  const panel = reference.doc.entities[1].components[1].data;
  panel.color = { r: 1, g: 0, b: 0, a: 1 };
  const effects = reference.doc.entities[3].components[1].data.effects;
  effects.splice(0, effects.length, { type: 'subsurface', enabled: true, uniforms: {} }, effects[0]);
  return { ...reference, id, about: 'Subsurface passes preserve coverage for unmarked surfaces before the sky composite' };
}

function froxelFogOnSkyEdge(order) {
  const id = `oracle-sky-edge-${order}`;
  const { doc } = distanceFogOnPartialDepth();
  doc.name = id;
  const near = 200, far = 1000, density = 0.002, strength = 0.24;
  const transform = doc.entities[1].components[0].data;
  const rotation = doc.entities[0].components[0].data.rotation;
  const [x, y, z] = rotate(rotation, [0, 0, 100000 - near]);
  transform.position = { x: transform.position.x + x, y: transform.position.y + y, z: transform.position.z + z };
  const light = lamp([0, 0, 0], strength, [1, 0, 0], { radius: 5000, innerRadius: 4000 });
  doc.entities.push({ ...light, id: doc.entities.length });
  const froxel = { type: 'froxelFog', enabled: true, uniforms: {
    u_density: density, u_far: far, u_blend: 1, u_anisotropy: 0,
  } };
  const height = { type: 'heightFog', enabled: true, uniforms: {
    u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0,
  }, colors: { u_fogColor: { r: 0, g: 1, b: 0, a: 1 } } };
  const effects = order === 'froxel' ? [froxel] : order === 'height-froxel' ? [height, froxel] : [froxel, height];
  doc.entities[3].components[1].data.effects.splice(1, 1, ...effects);
  const fog = (rgb, distance, colour) => {
    const transmission = Math.exp(-density * distance);
    return rgb.map((v, i) => v * transmission + colour[i] * (1 - transmission));
  };
  const sky = fog([0.1, 0.2, 0.9], far, [strength, 0, 0]);
  const ground = effects.reduce((rgb, effect) =>
    fog(rgb, near, effect.type === 'froxelFog' ? [strength, 0, 0] : [0, 1, 0]), [0, 0, 0]);
  const edge = sky.map((v, i) => (v + ground[i]) * 0.5);
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: [[63, sky], [64, edge], [65, ground]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 3,
    })), about: 'Local-light fog keeps separate sky and surface colours, including when stacked with height fog' };
}

function brightHeightFogBeforeFroxelAtSkyEdge() {
  const id = 'oracle-height-fog-hdr-froxel-edge';
  const { doc } = froxelFogOnSkyEdge('height-froxel');
  doc.name = id;
  doc.entities.pop(); // No local light. The froxel fog only attenuates each layer.
  const [, heightFog, froxelFog] = doc.entities[3].components[1].data.effects;
  const density = 0.004, surfaceDistance = 200, skyDistance = froxelFog.uniforms.u_far;
  const cast = [200, 95, 55], compression = 4, stops = -2;
  Object.assign(heightFog.uniforms, { u_density: density, u_skyFog: 1, u_fogSkyDistance: skyDistance });
  heightFog.colors.u_fogColor = { r: cast[0], g: cast[1], b: cast[2], a: 1 };
  doc.entities[3].components[1].data.effects.push(
    { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: compression } },
    { type: 'colorGrade', enabled: true, uniforms: { u_exposure: stops } },
  );
  const tint = cast.map(srgbDecode);
  const haze = (rgb, distance) => rgb.map((channel, i) => {
    const transmission = Math.exp(-density * distance);
    return channel * transmission + tint[i] * (1 - transmission);
  });
  const sky = haze([0.1, 0.2, 0.9], skyDistance);
  const surface = haze([0, 0, 0], surfaceDistance);
  const skyTransmission = Math.exp(-froxelFog.uniforms.u_density * skyDistance);
  const surfaceTransmission = Math.exp(-froxelFog.uniforms.u_density * surfaceDistance);
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => {
    const total = sky.map((channel, i) => channel * (1 - coverage) + surface[i] * coverage);
    const scale = Math.min(1, 65504 / Math.max(...total));
    const fogged = sky.map((channel, i) => scale * (channel * (1 - coverage) * skyTransmission
      + surface[i] * coverage * surfaceTransmission));
    const display = highlightCompression(fogged, compression, 0).map(channel => channel * 2 ** stops);
    return { x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(display), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8, expect,
    about: 'Stacked fog retains the correct split between sky and surface at an HDR multisample edge' };
}

function brightFroxelFogAtSkyEdge(overflow = 'composite') {
  const id = 'oracle-froxel-hdr-sky-edge' + (overflow === 'composite' ? '' : '-' + overflow);
  const reference = brightHeightFogBeforeFroxelAtSkyEdge();
  const { doc } = reference;
  doc.name = id;
  const [, height, froxel] = doc.entities[3].components[1].data.effects;
  // Isolate the first half-float overflow at the light, integrated fog, or final scene composite.
  const cast = [235, 125, 73], lampColor = [1, 0.25, 0.96];
  const radiance = lampColor.map(srgbDecode);
  const intensity = overflow === 'light' ? 250000 : 45000;
  const gain = overflow === 'light' ? 1 : overflow === 'integral' ? 16 : 4;
  const density = overflow === 'light' ? 0.0004 : 0.0003;
  height.colors.u_fogColor = { r: cast[0], g: cast[1], b: cast[2], a: 1 };
  Object.assign(froxel.uniforms, { u_density: density, u_intensity: gain });
  if (overflow === 'light') froxel.uniforms.u_blend = 0.35;
  doc.entities.push({ ...lamp([0, 0, 0], intensity, lampColor, { radius: 5000, innerRadius: 4000 }), id: doc.entities.length });
  const heightFog = (rgb, len) => rgb.map((v, i) => v * Math.exp(-0.004 * len) + srgbDecode(cast[i]) * -Math.expm1(-0.004 * len));
  const sky = heightFog([0.1, 0.2, 0.9], 1000);
  const ground = heightFog([0, 0, 0], 200);
  const expect = [[63, 0], [64, 0.5], [65, 1]].map(([x, coverage]) => {
    const before = sky.map((v, i) => v * (1 - coverage) + ground[i] * coverage);
    const scale = Math.min(1, 65504 / Math.max(...before));
    const layer = (c, len, i) => c * scale * Math.exp(-density * len) + radiance[i] * intensity * gain * -Math.expm1(-density * len);
    const skyLayer = sky.map((v, i) => layer(v, 1000, i)), groundLayer = ground.map((v, i) => layer(v, 200, i));
    const fogged = skyLayer.map((v, i) => v * (1 - coverage) + groundLayer[i] * coverage);
    const fit = Math.min(1, 65504 / Math.max(...fogged));
    // The grade compresses the sky and the ridge each as they are and lays them by their coverage, as the samples of the edge are
    // each compressed before they are averaged: not the average compressed, which a curve this bent would read darker and bluer.
    const graded = (rgb) => highlightCompression(rgb.map(v => v * fit), 4, 0);
    const [skyGraded, groundGraded] = [graded(skyLayer), graded(groundLayer)];
    return { x: x / (SIZE - 1), y: 0.6,
      rgb: encodeLinear8(skyGraded.map((v, i) => (v * (1 - coverage) + groundGraded[i] * coverage) * 0.25)), tol: 4 };
  });
  return { ...reference, id, expect, about: 'Bright local light through fog retains sky and ridge colours when the ' + overflow + ' exceeds half-float range' };
}

function distanceFogOnPartialDepth(overlapping = false) {
  const id = overlapping ? 'oracle-distance-fog-overlapping-depth' : 'oracle-distance-fog-partial-depth';
  const { doc, expect } = distanceFogSkyEdge(false);
  doc.name = id;
  // Half a pixel over leaves two covered samples and sample zero uncovered.
  doc.entities[1].components[0].data.position.x += 0.2;
  const surface = doc.entities[1].components[1].data;
  delete surface.material;
  surface.lit = false;
  const blue = [0.1, 0.2, 0.9];
  const red = [1, 0, 0];
  let edge = blue.map((value, i) => (value + red[i]) * 0.5);
  let left = expect[0];
  let right = expect[2];
  if (overlapping) {
    // All four samples have geometry here. The nearest samples are in front
    // of the fog, while the sample to their left is on the distant panel.
    const foreground = doc.entities[1].components[0].data;
    const background = structuredClone(doc.entities[1]);
    background.id = doc.entities.length;
    background.name = 'Distant panel behind foreground';
    background.components[0].data.scale.x *= 2;
    doc.entities.push(background);
    const [x, y, z] = rotate(doc.entities[0].components[0].data.rotation, [foreground.position.x, -20, -100]);
    foreground.position = { x, y, z };
    doc.entities[3].components[1].data.effects[1].uniforms.u_fogNear = 200;
    edge = [0, 0, 0];
    left = { ...left, rgb: [255, 0, 0] };
    right = { ...right, rgb: [0, 0, 0] };
  }
  const probe = (rgb) => ({ x: 64 / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 3 });
  return {
    id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: overlapping ? [left, right] : [left, right, probe(edge)],
    ...(overlapping ? { webglExpect: [probe([0.5, 0, 0])], webgpuExpect: [probe(edge)] } : {}),
  };
}


function distanceFogWithAlphaCoverage() {
  const id = 'oracle-distance-fog-alpha-coverage';
  const { doc } = distanceFogOnPartialDepth();
  doc.name = id;
  doc.entities[1].components[1].data.color.a = 0.5;
  const sky = [0.1, 0.2, 0.9];
  const fog = [1, 0, 0];
  const probe = (x, coverage) => ({
    x: x / (SIZE - 1), y: 0.6,
    rgb: encodeLinear8(sky.map((value, i) => value * (1 - coverage) + fog[i] * coverage)), tol: 3,
  });
  return {
    id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    // The depth writer leaves half alpha in each covered sample.
    expect: [probe(63, 0), probe(64, 0.25), probe(65, 0.5), probe(80, 0.5)],
  };
}

function distanceFogWithScreenEffect() {
  const id = 'oracle-distance-fog-overlapping-depth-with-screen-effect';
  const edge = SIZE / 2;
  const edgeX = ((edge + 0.5) / SIZE - 0.5) * 2 * HALF;
  const red = [1, 0, 0];
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }),
    mesh('Near red panel', 'cube', [edgeX - 45, 300, 0], [0.9, 0.02, 1.1], red, { lit: false }),
    mesh('Distant red panel', 'cube', [0, -400, 0], [1.6, 0.02, 1.5], red, { lit: false }),
    volume([
      { type: 'distanceFog', enabled: true, uniforms: { u_fogNear: 200, u_fogFar: 500 },
        colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } },
      { type: 'verifySky', enabled: true, uniforms: {} },
    ]),
  ]);
  // The near panel covers half the samples in the edge pixel. The others see
  // the distant panel through opaque fog. The screen grade halves the exposure.
  const sample = (x, coverage, tol = 4) => ({ x: x / (SIZE - 1), y: 0.5,
    rgb: encodeLinear8([0.5 * coverage, 0, 0]), tol });
  return {
    id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: [sample(80, 1), sample(176, 0)], webglExpect: [sample(edge, 0.5, 8)],
    screenEffect: { type: 'colorGrade', uniforms: { u_exposure: -1 } },
    about: 'A screen grade preserves distance fog on multisampled surfaces that overlap at different depths',
  };
}

function skyBehindCutoutAndBackdrop(kind = 'backdrop') {
  const layered = kind === 'layered';
  const screen = kind === 'screen';
  const refraction = layered || screen || kind === 'refraction';
  const id = layered ? 'oracle-sky-cutout-layered-refraction'
    : screen ? 'oracle-sky-cutout-screen-refraction'
      : refraction ? 'oracle-sky-cutout-refraction' : 'oracle-sky-cutout-backdrop';
  const material = `${id}.esmaterial`;
  const screenMaterial = `${id}-screen.esmaterial`;
  const { doc } = distanceFogOnPartialDepth();
  doc.name = id;
  doc.entities[3].components[1].data.effects = [{ type: 'verifySky', enabled: true, uniforms: {} }];
  const panel = doc.entities[1].components[1].data;
  panel.material = `/scenes/${material}`;
  panel.lit = true;
  panel.color = { r: 1, g: 1, b: 1, a: 1 };
  // The cut-out covers half the samples from its own alpha. The red backdrop
  // fills the rest, so no amount of blue sky should appear at the overlap.
  const backing = structuredClone(doc.entities[2]);
  backing.id = doc.entities.length;
  backing.name = 'Red backdrop';
  const cameraRotation = doc.entities[0].components[0].data.rotation;
  const [x, y, z] = rotate(cameraRotation, [-24.6, -20, -100250]);
  Object.assign(backing.components[0].data, { position: { x, y, z }, scale: { x: 0.55, y: 0.44, z: 0.02 } });
  backing.components[1].data.color = { r: 1, g: 0, b: 0, a: 1 };
  doc.entities.push(backing);
  // A different depth writer retains intentional alpha. It still sees the sky
  // in a view which also contains the cut-out.
  doc.entities[2].components[1].data.color.a = 0.5;
  if (refraction) {
    // A small glass object in the same view, away from the probes. Its grab
    // must leave the scene samples above available to the sky.
    const glass = structuredClone(doc.entities[2]);
    glass.id = doc.entities.length;
    glass.name = 'Glass in the upper right';
    const [gx, gy, gz] = rotate(cameraRotation, [25, 24, -500]);
    Object.assign(glass.components[0].data, { position: { x: gx, y: gy, z: gz }, scale: { x: 0.08, y: 0.08, z: 0.01 } });
    Object.assign(glass.components[1].data, {
      material: '/scenes/sky-restore-glass_m0.esmaterial', opaque: false, lit: true,
      color: { r: 1, g: 1, b: 1, a: 1 },
    });
    doc.entities.push(glass);
  }
  if (layered || screen) {
    const pane = structuredClone(doc.entities[2]);
    pane.id = doc.entities.length;
    pane.name = screen ? 'Deferred screen effect away from the probes' : 'Transparent panel away from the probes';
    const [px, py, pz] = rotate(cameraRotation, [-24, 31, -500]);
    Object.assign(pane.components[0].data, { position: { x: px, y: py, z: pz }, scale: { x: 0.08, y: 0.08, z: 0.01 } });
    Object.assign(pane.components[1].data, {
      opaque: false, material: `/scenes/${screen ? screenMaterial : 'refraction-coverage-pane.esmaterial'}`,
    });
    doc.entities.push(pane);
  }
  const skyThroughAlpha = { x: 190 / (SIZE - 1), y: 0.6, rgb: encodeLinear8([0.05, 0.1, 0.45]), tol: 3 };
  return {
    id, doc, colorSpace: 'linear', msaa: 4, prepass: true, warm: true, steps: 8,
    files: {
      [material]: {
        version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0,
        depthTest: true, depthWrite: true, cull: 0,
        properties: { u_alphaCutoff: 0.5, u_tint: { r: 0, g: 0, b: 0, a: 0.5 }, u_roughness: 1 },
      },
      ...(screen ? { [screenMaterial]: {
        version: '1.0', type: 'material', shader: 'screen-color-depth-filter.esshader', blendMode: 0,
        depthTest: true, depthWrite: false, cull: 1, properties: { u_requiresSceneDepth: 0 },
      } } : {}),
    },
    expect: [[62, [1, 0, 0]], [80, [0.5, 0, 0]], [126, [0.5, 0, 0]]].map(([pixel, rgb]) => ({
      x: pixel / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 3,
    })),
    webgpuExpect: [skyThroughAlpha],
    ...(layered ? { webglExpect: [{
      ...skyThroughAlpha, webglExtension: 'OES_sample_variables', withoutExtensionRgb: [0, 0, 0],
      webglRendererOverride: { contains: 'Direct3D', rgb: [0, 0, 0] },
    }] } : {}),
    ...(screen ? { webglExpect: [{
      ...skyThroughAlpha, webglExtension: 'OES_sample_variables', withoutExtensionRgb: [0, 0, 0],
    }] } : {}),
  };
}

function skyBehindLayeredRefraction(withGuide = false) {
  const id = `oracle-sky-layered-refraction-${withGuide ? 'guide' : 'coverage'}`;
  const { doc } = distanceFogOnPartialDepth();
  doc.name = id;
  doc.entities[3].components[1].data.effects = [{ type: 'verifySky', enabled: true, uniforms: {} }];
  const orientation = doc.entities[0].components[0].data.rotation;
  const put = (entity, position) => {
    const [x, y, z] = rotate(orientation, position);
    entity.components[0].data.position = { x, y, z };
  };
  put(doc.entities[1], [-24.6, -20, -10000]);
  doc.entities[1].components[1].data.color = { r: 1, g: 0, b: 0, a: 1 };

  const pane = structuredClone(doc.entities[2]);
  pane.id = doc.entities.length;
  pane.name = 'Green panel behind the silhouette';
  put(pane, [-29, -20, -11000]);
  pane.components[0].data.scale = { x: 0.65, y: 0.32, z: 0.01 };
  Object.assign(pane.components[1].data, {
    color: { r: 0, g: 1, b: 0, a: 0.5 },
    opaque: false,
    material: '/scenes/refraction-coverage-pane.esmaterial',
  });
  doc.entities.push(pane);

  // This glass triggers layered drawing but sits far from the probes.
  const glass = structuredClone(doc.entities[2]);
  glass.id = doc.entities.length;
  glass.name = 'Glass away from the two panels';
  put(glass, [25, 24, -500]);
  glass.components[0].data.scale = { x: 0.08, y: 0.08, z: 0.01 };
  Object.assign(glass.components[1].data, {
    material: '/scenes/sky-restore-glass_m0.esmaterial', lit: true, opaque: false,
  });
  doc.entities.push(glass);

  const pixel = (x, rgb) => ({ x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 3 });
  if (withGuide) {
    // The shader colours the glass magenta only when it sees the green channel
    // of the guide in its grab. Checking the guide itself would miss a lost grab.
    const filename = 'refraction-coverage-guide.esmaterial';
    glass.components[0].data.scale = { x: 0.27, y: 0.24, z: 0.01 };
    Object.assign(glass.components[1].data, { material: `/scenes/${filename}`, lit: false });
    const preSceneGuide = [[-15, 0, -800], [15, 0, -800]].map(position => {
      const [x, y, z] = rotate(orientation, position);
      return { x, y, z };
    });
    return {
      id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8, preSceneGuide,
      files: { [filename]: {
        version: '1.0', type: 'material', shader: 'refraction-coverage-guide.esshader',
        blendMode: 0, depthTest: true, depthWrite: false, cull: 1, properties: {},
      } },
      expect: [
        { x: 128 / (SIZE - 1), y: 125 / (SIZE - 1), rgb: [0, 255, 230], tol: 3 },
        { x: 160 / (SIZE - 1), y: 96 / (SIZE - 1), rgb: [255, 0, 255], tol: 3 },
      ],
    };
  }
  return {
    id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    files: { 'refraction-coverage-pane.esmaterial': {
      version: '1.0', type: 'material', shader: 'refraction-coverage-pane.esshader',
      blendMode: 0, depthTest: true, depthWrite: false, cull: 1, properties: {},
    } },
    // Two samples are red. The others have half green over half sky.
    expect: [pixel(63, [0.05, 0.6, 0.45]), {
      ...pixel(64, [0.525, 0.3, 0.225]),
      // D3D11 restores a resolved colour image to avoid on-draw shader recompilation.
      webglRendererOverride: { contains: 'Direct3D', rgb: [172, 154, 157] },
    }, pixel(65, [1, 0, 0])],
  };
}

function distanceFogBehindTransparency() {
  const id = 'oracle-distance-fog-behind-transparency';
  const { doc } = distanceFogOnPartialDepth(true);
  doc.name = id;
  const foreground = doc.entities[1].components[1].data;
  foreground.opaque = false;
  foreground.color = { r: 0, g: 1, b: 0, a: 0.5 };
  return {
    id, doc, colorSpace: 'linear', msaa: 4, warm: true, steps: 8,
    expect: [{ x: 63 / (SIZE - 1), y: 0.6, rgb: [255, 0, 0], tol: 3 }],
    // The foreground covers two of the four samples at 64 and all four at 65.
    webglExpect: [[64, [0.75, 0.25, 0]], [65, [0.5, 0.5, 0]]].map(([x, rgb]) => ({
      x: x / (SIZE - 1), y: 0.6, rgb: encodeLinear8(rgb), tol: 3,
    })),
  };
}

function refractionCopyCoverage() {
  const id = 'oracle-refraction-copy-coverage';
  const material = 'refraction-copy-coverage.esmaterial';
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }),
    mesh('Half-covered centre', 'cube', [0, 0, 0], [0.6, 0.02, 2], [0, 0, 0], {
      lit: false, opaque: false, material: '/scenes/refraction-coverage-pane.esmaterial',
      color: { r: 0, g: 0, b: 0, a: 0.5 },
    }),
    mesh('Solid ground on the right', 'cube', [70, 0, 0], [0.6, 0.02, 2], [0, 0, 0], { lit: false }),
    mesh('Read the captured coverage', 'cube', [0, 20, 0], [2, 0.02, 2], [1, 1, 1], {
      lit: false, material: `/scenes/${material}`,
    }),
    volume([{ type: 'verifySky', enabled: true, uniforms: {} }]),
  ]);
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true,
    files: { [material]: {
      version: '1.0', type: 'material', shader: 'refraction-copy-coverage.esshader',
      blendMode: 9, depthTest: true, depthWrite: true, cull: 0, properties: {},
    } },
    expect: [[0.16, 0], [0.5, 0.5], [0.84, 1]].map(([x, coverage]) => ({
      x, y: 0.5, rgb: encodeLinear8([coverage, coverage, coverage]), tol: 4,
    })),
    about: 'The refraction grab distinguishes clear sky, blended coverage, and opaque geometry' };
}

/**
 * Cloud shadows on a floor. The slab stands by `u_altitude` (km) and the floor's drop below the eye: floor altitude = u_altitude - drop /
 * u_unitsPerKm. Below the floor it casts nothing; a dense one above (overcast) leaves a fifth of the SUN's light, loosely (noise makes gaps).
 * A floor nothing lights (its own colour, as an emissive surface) keeps that colour under it. The two-layer case puts the floor between the slabs.
 */
function cloudShadow({ id, ortho, altitude, shadowed, lit = true, upper = false, planetTurn = null, height = 400, azimuth = 40 }) {
  const FLOOR_TOP = 5, UNITS_PER_KM = 1000, ALBEDO = 0.8;
  const aim = sunAim(40, azimuth);
  const doc = scene(id, () => [
    camera(ortho ? {} : { projectionType: 0, fov: 40, nearPlane: 1, farPlane: 2000 }),
    mesh('Floor', 'cube', [0, 0, 0], [1.8, 0.1, 1.8], [ALBEDO, ALBEDO, ALBEDO], { lit }),
    ...(lit ? [sun(aim, 1)] : []),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_clouds: 1, u_overcast: 1, u_cloudShadow: 1, u_unitsPerKm: UNITS_PER_KM, u_sunElevation: 40,
      u_sunAzimuth: azimuth, u_altitude: altitude, u_windSpeed: 0,
      ...(upper ? { u_cloud2Coverage: 1, u_cloud2Base: 8, u_cloud2Thickness: 8, u_cloud2Scale: 0.1 } : {}),
    } }]),
  ]);
  if (height !== 400) {
    doc.entities[0].components[0].data.position.y = height;
    doc.entities[0].components[1].data.farPlane = height + 2000;
  }
  if (planetTurn) turnPlanetScene(doc, planetTurn);
  const floorAltitude = altitude - (height - FLOOR_TOP) / UNITS_PER_KM;
  const grid = [-60, -20, 20, 60];
  const open = lit ? ALBEDO * Math.max(0, aim.toLight[1]) : ALBEDO;
  const expect = [];
  for (const x of grid) {
    for (const z of grid) {
      const p = ortho ? probe(x, z) : probeFrom(x, z, height - FLOOR_TOP, 40);
      // Unshadowed, or not lit by the sun: what the floor is with no cloud. Shadowed and sunlit: 20% of that, give or take the gaps.
      const v = shadowed && lit ? open * 0.2 : open;
      expect.push({ x: p.x, y: p.y, rgb: encodeLinear8([v, v, v]), tol: shadowed && lit ? 40 : 3 });
    }
  }
  const placement = upper ? 'floor between two cloud layers' : `slab ${shadowed ? 'above' : 'below'} the floor`;
  return { id, doc, colorSpace: 'linear', expect, floorAltitude,
    about: `Cloud shadow on the sun, ${ortho ? 'orthographic' : 'perspective'} camera, ${placement}${lit ? '' : ', a floor the sun does not light'}` };
}

function independentSkySunShadow() {
  const id = 'oracle-cloud-shadow-independent-sky-sun';
  const oracle = cloudShadow({ id, ortho: true, altitude: 5, shadowed: true, upper: true });
  const { doc } = oracle;
  const look = doc.entities[3];
  const sky = look.components[1].data.effects[0];
  Object.assign(sky.uniforms, { u_followSun: 1, u_sunElevation: -20, u_clouds: 0, u_overcast: 0 });
  const edit = { entity: look.id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  const setField = [
    { ...edit, value: { ...sky.uniforms }, steps: 24 },
    { ...edit, value: { ...sky.uniforms, u_followSun: 0 }, steps: 1 },
  ];
  const expect = oracle.expect.map(sample => ({ ...sample, tol: 6 }));
  return { id, doc, colorSpace: oracle.colorSpace, expect, setField,
    about: 'Turning off Follow Sun for the sky leaves cloud shadows on the submitted directional light' };
}

function cloudShadowAcrossAltitudes(planet = false) {
  const id = `oracle-cloud-shadow-across-altitudes${planet ? '-planet' : ''}`;
  const colour = [0.8, 0.8, 0.8];
  const upperThickness = 0.35;
  const doc = scene(id, () => [
    camera({ farPlane: 9000 }),
    mesh('Ground below the clouds', 'cube', [-66, 0, 0], [0.67, 0.1, 2], colour),
    mesh('Slope between cloud layers', 'cube', [0, 5000, 0], [0.67, 0.1, 2], colour),
    mesh('Peak above the clouds', 'cube', [66, 7000, 0], [0.67, 0.1, 2], colour),
    sun(sunAim(90, 0), 1),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: 7.5, u_unitsPerKm: 1000, u_clouds: 1, u_overcast: 1, u_cloudShadow: 1, u_windSpeed: 0,
      u_cloud2Base: 6, u_cloud2Coverage: 1, u_cloud2Thickness: upperThickness, u_cloud2Scale: 0.1,
    } }]),
  ]);
  doc.entities[0].components[0].data.position.y = 7500;
  if (planet) turnPlanetScene(doc, axisAngle([0, 0, 1], -90));
  // With a saturated spatial field, the 30% base fade and 50% top fade each
  // contribute half their width. The slope below only the upper deck sees 60%.
  const upperOnly = 1 - 0.8 * (1 - Math.exp(-2.6 * upperThickness * 0.6));
  return { id, doc, colorSpace: 'linear', expect: [
    { x: 0.17, y: 0.5, rgb: encodeLinear8(colour.map(v => v * 0.2)), tol: 8 },
    { x: 0.5, y: 0.5, rgb: encodeLinear8(colour.map(v => v * upperOnly)), tol: 5 },
    { x: 0.83, y: 0.5, rgb: encodeLinear8(colour), tol: 3 },
  ], about: 'A camera above two cloud decks sees shaded ground, a slope shaded only by the upper deck, and a sunlit peak' };
}

function uniformCloudShadow(samples) {
  const id = 'oracle-cloud-shadow-uniform-' + samples;
  const aim = sunAim(45, 90);
  const thickness = 0.45;
  const doc = scene(id, () => [
    camera({ farPlane: 1000 }),
    mesh('Ground', 'cube', [0, -5, 0], [2, 0.1, 2], [0.8, 0.8, 0.8]),
    sun(aim, Math.SQRT2),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: 0.4, u_unitsPerKm: 1000, u_cloudShadow: 1, u_cloudShadowExtentKm: 1,
      u_cloudBase: 1, u_cloudThickness: thickness, u_cloudSoftness: 0.02, u_clouds: 1,
      u_overcast: 0, u_cloud2Coverage: 0, u_windSpeed: 0, u_cloudChange: 0,
    } }]),
  ]);
  // With the two-octave noise floor above the soft edge, every ray sees
  // the same column. Each smoothstep fade integrates to half its width.
  const depth = 1.3 * thickness * (0.14 / 2 + 0.41 + 0.45 / 2) / aim.toLight[1];
  const value = 0.8 * (0.2 + 0.8 * Math.exp(-depth));
  const rgb = encodeLinear8([value, value, value]);
  return { id, doc, colorSpace: 'linear', uniform: true,
    expect: [{ x: 0.5, y: 0.5, rgb, tol: 1 }],
    count: [{ rgb, tol: 1, atLeast: SIZE * SIZE }],
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: {
      // The Mobile lighting level draws one cascade, no cloud shadow and no caustics: this tests what Direct draws.
      lighting: 'direct',
      skipEffects: [], shadowAtlasSize: 512, shadowCellSize: 128, cloudShadowSamples: samples,
    } } },
    about: 'A uniform cloud casts an even shadow at oblique incidence with ' + samples + ' sample(s)' };
}

function cloudShadowProfile(layer, distant = false) {
  const upper = layer === 'upper';
  const id = 'oracle-' + layer + '-cloud-shadow-profile' + (distant ? '-rebased' : '');
  const colour = [0.8, 0.8, 0.8];
  const thickness = 1.4;
  const baseFade = upper ? 0.3 : 0.14;
  const topStart = upper ? 0.5 : 0.55;
  const extinction = upper ? 2.6 : 3.25;
  const heights = [0, 0.15, 0.3, 0.5, 0.65, 0.8, 1];
  const doc = scene(id, () => [
    camera({ farPlane: 9000 }),
    ...heights.map((h, i) => mesh('Cloud height ' + h, 'cube',
      [28 * (i - 3), 6000 + 1000 * thickness * h - 5, 0], [0.28, 0.1, 2], colour)),
    sun(sunAim(90, 0), 1),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: 8, u_unitsPerKm: 1000, u_clouds: 1, u_overcast: 1, u_cloudShadow: 1,
      ...(upper ? {
        u_cloud2Base: 6, u_cloud2Coverage: 1, u_cloud2Thickness: thickness, u_cloud2Scale: 0.1,
      } : {
        // Saturate the noise threshold to isolate the vertical density profile.
        u_cloudBase: 6, u_cloudThickness: thickness, u_cloudSoftness: 0.02, u_cloud2Coverage: 0,
      }),
      u_cloudChange: 0, u_windSpeed: 0,
    } }]),
  ]);
  doc.entities[0].components[0].data.position.y = 8000;
  if (distant) {
    // Shift the planet and its local weather together so the same cloud covers the steps.
    const shift = 2 ** 26;
    for (const e of doc.entities) {
      const p = e.components.find(c => c.type === 'Transform').data.position;
      p.x += shift;
      p.y += shift;
      p.z -= shift;
    }
    Object.assign(doc.entities.at(-1).components[1].data.effects[0].uniforms, {
      u_planetRadius: 100000, u_planetX: shift, u_planetY: shift - 100000, u_planetZ: -shift,
    });
  }
  // Integrate the two smooth density fades numerically, independent of the shader's antiderivative.
  const expect = heights.map((h, i) => {
    const step = (1 - h) / 256;
    let depth = 0;
    for (let j = 0; j < 256; j++) {
      const y = h + step * (j + 0.5);
      depth += step * smoothstep(0, baseFade, y) * (1 - smoothstep(topStart, 1, y));
    }
    const light = 0.2 + 0.8 * Math.exp(-extinction * thickness * depth);
    return { x: 0.5 + 0.14 * (i - 3), y: 0.5, rgb: encodeLinear8(colour.map(v => v * light)), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', originStep: distant ? 512 : 0, expect,
    about: 'A surface rising through the ' + layer + ' deck receives light through the integrated density still above it' };
}

function rebasedPlanetCloudShadow() {
  const id = 'oracle-cloud-shadow-rebased-planet-altitude';
  const at = 100_000_000;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 65, nearPlane: 0.1, farPlane: 50 });
    Object.assign(view.components[0].data.position, { x: at, y: 8 });
    const anchor = entity('World anchor', [transform([at, 0, 0])]);
    const ground = mesh('Ground under the cloud deck', 'cube', [0, -0.2, 0], [0.13, 0.004, 0.13], [0.8, 0.8, 0.8]);
    ground.parent = anchor.id;
    anchor.children = [ground.id];
    return [view, anchor, ground, sun(sunAim(90, 0), 1), volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_planetRadius: 8, u_planetX: at - 3.25, u_altitude: 4.83, u_unitsPerKm: 2,
      u_cloudBase: 0.2, u_cloudThickness: 0.6, u_clouds: 1, u_overcast: 1, u_cloudShadow: 1,
      u_cloudShadowExtentKm: 5, u_cloudChange: 0, u_windSpeed: 0, u_cloud2Coverage: 0,
    } }])];
  });
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 12, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false }, expect: [
      // Reference is the same scene translated to the world origin (`at` 0), taken again once the planet's sky became the planet's own.
      { x: 20 / 255, y: 0.5, rgb: [151, 151, 151], tol: 6 },
      { x: 64 / 255, y: 0.5, rgb: [163, 163, 163], tol: 6 },
      { x: 170 / 255, y: 0.5, rgb: [152, 152, 152], tol: 3 },
    ],
    about: 'The ground beneath a planetary cloud deck has the same lighting at a distant world origin' };
}

function cloudShadowCameraWeatherCut() {
  const id = 'oracle-cloud-shadow-camera-weather-cut';
  const colour = [0.8, 0.8, 0.8];
  const uniforms = {
    u_altitude: 2, u_unitsPerKm: 1000, u_cloudShadowExtentKm: 1.6,
    u_clouds: 1, u_overcast: 1, u_cloudShadow: 1, u_windSpeed: 0,
  };
  const doc = scene(id, () => [
    camera(),
    mesh('Open ground', 'cube', [0, 0, 0], [20, 0.1, 20], colour),
    sun(sunAim(90, 0), 1),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms }]),
  ]);
  const setField = [
    { entity: doc.entities[0].id, component: 'Transform', key: 'position.x', value: 300, steps: 4 },
    { entity: doc.entities[3].id, component: 'PostProcessVolume', key: 'effects.0.uniforms',
      value: { ...uniforms, u_cloudShadow: 0.15 }, steps: 1 },
  ];
  const ground = encodeLinear8(colour.map(v => v * (1 - 0.8 * 0.15)));
  return { id, doc, colorSpace: 'linear', setField,
    expect: [{ x: 0.5, y: 0.5, rgb: ground, tol: 3 }],
    uniform: true, count: [{ rgb: ground, tol: 3, atLeast: SIZE * SIZE }],
    about: 'Reducing cloud shadow strength as a moving camera finishes staging its map lights the ground on the first frame' };
}

function cloudShadowMapEdge(moving = false) {
  const id = moving ? 'oracle-cloud-shadow-map-edge-during-pan' : 'oracle-cloud-shadow-map-edge';
  const half = 1200, reach = 1000;
  const colour = [0.8, 0.8, 0.8];
  const doc = scene(id, () => [
    camera({ orthoSize: half }),
    mesh('Open ground', 'cube', [0, 0, 0], [28, 0.1, 24], colour),
    sun(sunAim(90, 0), 1),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: 2, u_unitsPerKm: 1000, u_cloudShadowExtentKm: 1,
      u_clouds: 1, u_overcast: 1, u_cloudShadow: 1, u_windSpeed: 0,
    } }]),
  ]);
  // The sun is directly above the ground. With a dense cloud deck, the full
  // shadow removes 80% of direct light. The outer eighth of the map radius
  // blends that shadow toward open sunlight.
  const expect = [0.5, 0.86, 0.88, 0.9, 0.914, 0.95].flatMap(x => (
    [[x, 0.5], [0.5, x]].map(([u, v]) => {
      const pixel = Math.round(x * (SIZE - 1));
      const distance = Math.abs((2 * (pixel + 0.5) / SIZE - 1) * half);
      const t = clamp01((reach - distance) / (reach / 8));
      const shade = 1 - 0.8 * t * t * (3 - 2 * t);
      return { x: u, y: v, rgb: encodeLinear8(colour.map(c => c * shade)), tol: 4 };
    })
  ));
  const setField = moving
    ? { entity: doc.entities[0].id, component: 'Transform', key: 'position.x', value: 200, steps: 1 }
    : undefined;
  return { id, doc, colorSpace: 'linear', expect, setField,
    about: moving ? 'A camera pan keeps the same shadow fade while the atlas is still at its previous position'
      : 'Dense cloud shade fades smoothly into sunlight at the edge of the shadow map' };
}

function cloudShadowGrid() {
  const id = 'oracle-cloud-shadow-world-grid';
  const { doc, setField } = cloudShadowMapEdge(true);
  doc.name = id;
  const sky = doc.entities[3].components[1].data.effects[0];
  Object.assign(sky.uniforms, {
    u_clouds: 0.68, u_overcast: 0, u_cloudChange: 0,
    u_cloudScale: 4, u_cloudShadowSamples: 3, u_sunBrightness: 0,
  });
  setField.steps = 5; // Four staged strips, then the frame that adopts their map.
  // These shaded patches are sampled from the atlas before the swap. The
  // weather is stationary, so the new atlas must produce the same image.
  const expect = [[80, 80, 157], [100, 80, 164], [100, 100, 183], [120, 100, 152], [100, 120, 147], [80, 160, 134]]
    .map(([x, y, value]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: [value, value, value], tol: 3 }));
  return { id, doc, colorSpace: 'linear', expect, setField,
    about: 'Replacing a staged atlas preserves the pattern of a still cloud shadow' };
}

function cloudShadowRebasedGrid() {
  const id = 'oracle-cloud-shadow-world-grid-rebased';
  const test = cloudShadowGrid();
  test.doc.name = id;
  test.setField.steps = 8;
  Object.assign(test.doc.entities[3].components[1].data.effects[0].uniforms, { u_cloudScale: 8 });
  // Sample the stationary pattern after the replacement atlas is ready, using the same camera pan without rebasing as reference.
  const expect = [[99, 120, 138], [114, 87, 161], [116, 127, 157], [62, 216, 171], [96, 131, 171]]
    .map(([x, y, value]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: [value, value, value], tol: 4 }));
  return { ...test, id, originStep: 63, steps: 8, expect,
    countersMin: { 'render.shadow.cloudRecentres': 2 },
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: {
      // The Mobile lighting level draws one cascade, no cloud shadow and no caustics: this tests what Direct draws.
      lighting: 'direct', sharpUpscale: true, // a 4-level tolerance: Low's bilinear present moves it
      skipEffects: [], shadowAtlasSize: 512, shadowCellSize: 128, cloudShadowSamples: 3,
    } } },
    about: 'A staged cloud shadow atlas keeps its world-space texels when the camera crosses a render-origin boundary' };
}

function movingPlanetCloudShadow(ortho) {
  const id = 'oracle-cloud-shadow-planet-move' + (ortho ? '-ortho' : '');
  const aim = sunAim(12, 0);
  const doc = scene(id, () => [
    camera(ortho ? {} : { projectionType: 0, fov: 8, nearPlane: 1, farPlane: 2000 }),
    mesh('Floor', 'cube', [0, 0, 0], [1.8, 0.1, 1.8], [0.8, 0.8, 0.8], { lit: true }),
    sun(aim, 3, undefined, { meshShadows: false }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_planetRadius: 150, u_planetY: 250, u_clouds: 1, u_overcast: 1, u_cloudShadow: 1,
      u_cloudScale: 0.1, u_windSpeed: 0, u_cloudChange: 0,
    } }]),
  ]);
  // The sun stays fixed. Moving the eye at constant Y takes it below the local horizon,
  // even though the camera is still well inside the atlas tile mapped before it moved.
  const open = encodeLinear8([1, 1, 1].map(() => 0.8 * 3 * aim.toLight[1]));
  const expect = [0.35, 0.5, 0.65].map(x => ({ x, y: 0.5, rgb: open, tol: 3 }));
  const setField = { entity: doc.entities[0].id, component: 'Transform', key: 'position.z', value: -60, steps: 1 };
  // The open floor fills the narrow view: declared one colour, or a uniform frame reads as a bare clear.
  const uniform = ortho ? {} : { uniform: true, count: [{ rgb: open, tol: 3, atLeast: SIZE * SIZE }] };
  return { id, doc, colorSpace: 'linear', expect, setField, ...uniform,
    about: 'A camera move at constant world height updates the cloud shadow when the sun sets on the local horizon' };
}

function bakedUpperCloudAnchor(cut = false, baked = true) {
  const id = `oracle-sky-${baked ? 'baked' : 'live'}-upper-cloud-${cut ? 'cut' : 'anchor'}`;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 70 }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_followSun: 0, u_sunElevation: 40, u_sunAzimuth: 30, u_sunBrightness: 0, u_intensity: 0.5,
      u_clouds: 0, u_cloudChange: 0, u_windSpeed: 0, u_cloud2Wind: 0, u_cloudShadow: 1,
      u_unitsPerKm: 1000, u_cloud2Base: 4, u_cloud2Thickness: 2.5, u_cloud2Scale: 1.5,
      u_cloud2Coverage: 0.75, u_bakedClouds: baked ? 1 : 0,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(25, 0),
  });
  // The cut should match a fresh march at the destination, even with history enabled.
  const expect = [
    { x: 0.2, y: 0.15, rgb: [125, 126, 131], tol: 6 },
    { x: 0.4, y: 0.15, rgb: [130, 130, 134], tol: 6 },
    { x: 0.8, y: 0.25, rgb: [115, 118, 127], tol: 6 },
    { x: 0.2, y: 0.35, rgb: [117, 121, 131], tol: 6 },
  ];
  const move = { entity: doc.entities[0].id, component: 'Transform', key: 'position.x', value: 12500, steps: cut ? 1 : 28 };
  const setField = cut ? [{ ...move, value: 0, steps: 24 }, move] : move;
  return { id, doc, colorSpace: 'linear', expect, setField, about: cut
    ? 'A camera cut shows fresh upper clouds before its bake has refilled'
    : 'Baked upper clouds keep the realtime cloud phase after a camera move' };
}

function planetCloudTangentCut() {
  const id = 'oracle-sky-planet-cloud-tangent-cut';
  const { doc } = bakedUpperCloudAnchor(false, false);
  doc.name = id;
  const cameraEntity = doc.entities[0];
  Object.assign(cameraEntity.components[0].data, {
    position: { x: 3000, y: 4000, z: 0 }, rotation: cameraQuat(0, -90),
  });
  cameraEntity.components[1].data.fov = 50;
  const sky = doc.entities[1].components[1].data.effects[0];
  Object.assign(sky.uniforms, {
    u_planetRadius: 5000, u_sunElevation: 10, u_sunAzimuth: 90,
    u_clouds: 0.65, u_cloud2Coverage: 0.75, u_temporal: 1,
  });
  const edit = { entity: cameraEntity.id, component: 'Transform', key: 'position.y' };
  const setField = [{ ...edit, value: 4000, steps: 24 }, { ...edit, value: -4000, steps: 1 }];
  // Match a full march at the destination with temporal feedback disabled (taken again once the planet's sky became the planet's own).
  const expect = [
    [25, 45, [105, 114, 130]], [216, 84, [112, 119, 134]],
    [55, 126, [109, 116, 131]], [193, 168, [103, 111, 127]],
    [79, 213, [100, 108, 123]], [216, 213, [138, 140, 147]],
  ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 5 }));
  return { id, doc, colorSpace: 'linear', setField, expect,
    about: 'A camera cut across the planet equator draws clouds in the new tangent frame on its first frame' };
}

function liveCloudClipPlane(distantFarPlane = false) {
  const id = distantFarPlane ? 'oracle-sky-live-cloud-distant-far-plane' : 'oracle-sky-live-cloud-near-plane';
  const { doc } = bakedUpperCloudAnchor(true, false);
  doc.name = id;
  Object.assign(doc.entities[0].components[1].data, distantFarPlane
    ? { nearPlane: 1, farPlane: 1e9 }
    : { nearPlane: 4500, farPlane: 20000 });
  doc.entities[1].components[1].data.effects[0].uniforms.u_temporal = 0;
  // Reference view with the same pose at a near clip of 1 and with frozen clouds.
  const expect = [
    [0.2, 0.15, [212, 204, 196]], [0.4, 0.15, [101, 105, 115]],
    [0.8, 0.25, [128, 129, 135]], [0.2, 0.35, [137, 139, 145]],
    [0.5, 0.2, [115, 117, 124]], [0.7, 0.35, [148, 147, 150]],
  ].map(([x, y, rgb]) => ({ x, y, rgb, tol: 6 }));
  return { id, doc, colorSpace: 'linear', expect, about: 'Moving a perspective clip plane leaves world-anchored clouds in place' };
}

function cloudShadowNearPlane() {
  const id = 'oracle-cloud-shadow-near-plane';
  const { doc, expect: [shadow] } = cloudShadow({ id, ortho: false, altitude: 5, shadowed: true, height: 5500 });
  Object.assign(doc.entities[0].components[1].data, { nearPlane: 4500, farPlane: 20000 });
  doc.entities[1].components[0].data.scale = { x: 60, y: 0.1, z: 60 };
  // The visible ground remains well below the thick cloud deck at either near clip.
  const expect = [[0.48, 0.47], [0.5, 0.5], [0.52, 0.53]].map(([x, y]) => ({ x, y, rgb: shadow.rgb, tol: 6 }));
  return { id, doc, colorSpace: 'linear', expect, uniform: true, count: [{ rgb: shadow.rgb, tol: 6, atLeast: SIZE * SIZE }],
    about: 'Moving the perspective near plane keeps the cloud shadow on the ground' };
}

function mixedCloudViewports() {
  const id = 'oracle-sky-mixed-cloud-viewports';
  const { doc } = bakedUpperCloudAnchor();
  doc.name = id;
  const [bakedCamera, globalLook] = doc.entities;
  Object.assign(bakedCamera.components[1].data, {
    clearFlags: 3, viewport: { x: 0, y: 0, z: 0.5, w: 1 },
  });
  const liveCamera = structuredClone(bakedCamera);
  liveCamera.id = 2;
  liveCamera.name = 'Realtime Camera';
  liveCamera.components[0].data.position.x = 12500;
  liveCamera.components[1].data.viewport.x = 0.5;
  const localLook = structuredClone(globalLook);
  localLook.id = 3;
  localLook.name = 'Realtime Clouds';
  localLook.components[0].data.position.x = 12500;
  Object.assign(localLook.components[1].data, {
    isGlobal: false, shape: 'box', size: { x: 1000, y: 1000, z: 1000 }, priority: 1,
  });
  Object.assign(localLook.components[1].data.effects[0].uniforms, { u_bakedClouds: 0, u_temporal: 0 });
  doc.entities.push(liveCamera, localLook);
  // Let the panorama fill. Probe stable parts of the baked view on the left and the live view on the right.
  // These points agree with the same cloud march at a higher sample count, away from narrow cloud edges.
  const setField = { entity: bakedCamera.id, component: 'Camera', key: 'isActive', value: true, steps: 40 };
  const expect = [
    [98, 167, [111, 126, 144]], [61, 99, [117, 122, 132]], [88, 147, [106, 118, 135]], [109, 81, [140, 140, 144]],
    [188, 91, [166, 164, 165]], [220, 160, [108, 122, 141]],
  ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'A baked sky and a realtime sky can share a frame' };
}

function cloudWindViewports() {
  const id = 'oracle-sky-shared-wind-viewports';
  const { doc } = mixedCloudViewports();
  doc.name = id;
  const [camera, globalLook, , localLook] = doc.entities;
  const cloudSettings = look => look.components[1].data.effects[0].uniforms;
  Object.assign(cloudSettings(globalLook), { u_bakedClouds: 0, u_temporal: 0, u_cloud2Wind: 1 });
  Object.assign(cloudSettings(localLook), { u_windSpeed: 1, u_windDirection: 0, u_cloud2Wind: 1 });
  const setField = { entity: camera.id, component: 'Camera', key: 'isActive', value: true, steps: 60 };
  // Probe the interior of the cloud bands so subpixel shifts of their edges do not change the expected colours.
  const expect = [
    [17, 136, [172, 172, 176]], [52, 129, [145, 147, 155]], [113, 132, [203, 199, 196]],
    [240, 119, [147, 148, 154]], [204, 88, [186, 182, 179]], [213, 147, [163, 165, 171]],
  ].map(([x, y, rgb]) => ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'Both views read the cloud drift set by the primary camera' };
}

function bakedCloudMaskRemoval(filled) {
  const id = filled ? 'oracle-sky-cloud-mask-removed' : 'oracle-sky-cloud-mask-removal';
  const { doc } = bakedUpperCloudAnchor(true);
  doc.name = id;
  const sky = doc.entities[1].components[1].data.effects[0];
  Object.assign(sky.uniforms, { u_cloud2Coverage: 0, u_clouds: 0.72, u_cloudMaskTile: 4 });
  sky.textures = { u_cloudMask: '/scenes/detail-black.png' };
  const edit = { entity: doc.entities[1].id, component: 'PostProcessVolume', key: 'effects.0.textures' };
  const setField = [
    { ...edit, value: { ...sky.textures }, steps: 24 },
    { ...edit, value: {}, steps: filled ? 24 : 1 },
  ];
  const expect = [
    { x: 0.2, y: 0.12, rgb: [159, 156, 156], tol: 4 },
    { x: 0.6, y: 0.2, rgb: [158, 156, 156], tol: 4 },
    { x: 0.8, y: 0.35, rgb: [138, 141, 150], tol: 4 },
    { x: 0.8, y: 0.5, rgb: [228, 223, 218], tol: 4 },
  ];
  return { id, doc, colorSpace: 'linear', runtimeTextures: true, expect, setField, about: filled
    ? 'The refilled cloud panorama uses procedural coverage after the mask is removed'
    : 'Removing a cloud mask falls back immediately to the same coverage as a sky with no mask' };
}

function cloudSunCut(baked) {
  const id = baked ? 'oracle-sky-baked-sun-cut' : 'oracle-sky-live-sun-cut';
  const { doc } = bakedUpperCloudAnchor();
  doc.name = id;
  const sky = doc.entities[1].components[1].data.effects[0];
  sky.uniforms.u_bakedClouds = baked ? 1 : 0;
  const edit = { entity: doc.entities[1].id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  const setField = [
    { ...edit, value: { ...sky.uniforms }, steps: 24 },
    { ...edit, value: { ...sky.uniforms, u_sunElevation: -30 }, steps: 1 },
  ];
  const expect = [0.2, 0.4, 0.65, 0.8].map(x => ({ x, y: 0.15, rgb: [13, 18, 29], tol: 6 }));
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'An authored sunset uses night clouds on the first frame after a sun cut' };
}

function upperCloudRadiance({ elevation, ray, haze, thickness = 2, airScale = 1, brightness = 1, silver = 0 }) {
  const sun = sunVector(elevation, 180);
  const night = 1 - smoothstep(-0.10, 0.12, sun[1]);
  const nightHorizon = (1 - Math.max(ray[1], 0)) ** 3;
  const dome = [0.003, 0.006, 0.02].map((v, i) =>
    (srgbDecode(v) * (1 - nightHorizon) + srgbDecode([0.016, 0.024, 0.06][i]) * nightHorizon) * night);
  // The fades integrate to 0.6 of a saturated column. Use the closed-form
  // whole-slab answer, independent of the renderer's quadrature intervals.
  const mass = 0.6 * 1.3 * thickness;
  const eyeDepth = mass / ray[1];
  const sunDepth = mass / Math.abs(sun[1]);
  const a = sun[1] < 0 ? 0 : sunDepth;
  const b = sun[1] < 0 ? eyeDepth + sunDepth : eyeDepth;
  const scatter = eyeDepth * (a === b ? Math.exp(-a) : (Math.exp(-a) - Math.exp(-b)) / (b - a));
  const through = Math.exp(-eyeDepth);
  const eyeSun = sunTransmittance(sun, 0, haze);
  const cloudSun = sunTransmittance(sun, (10 + thickness / 2) / airScale, haze);
  const eyeWeight = smoothstep(0, 0.10, sun[1]);
  const g = 0.86;
  const phase = 0.42 + 0.018 * silver * (1 - g * g) / (1 + g * g - 2 * g * dot(ray, sun)) ** 1.5;
  return dome.map((v, i) => v * through
    + (0.7 * v + srgbDecode([0.55, 0.65, 0.9][i]) * 0.015 * night) * (1 - through)
    + (cloudSun[i] * (1 - eyeWeight) + eyeSun[i] * eyeWeight) * scatter * 2.4 * brightness * phase);
}

function saturatedUpperCloud(params) {
  return encodeLinear8(upperCloudRadiance(params));
}

function twilightCloudLight({ upper, baked = false, elevation = -1.8 }) {
  const id = elevation > 0 ? 'oracle-sky-low-sun-upper-cloud'
    : `oracle-sky-twilight-cloud-${upper ? (baked ? 'upper-baked' : 'upper') : 'lower'}`;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 26 }),
    volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_followSun: 0, u_sunAzimuth: 180, u_sunElevation: elevation, u_altitude: 0, u_sunBrightness: 0,
      u_intensity: 0, u_moon: 0, u_stars: 0, u_haze: 0.6, u_cloudBrightness: 1, u_cloudSilver: 0,
      u_clouds: upper ? 0 : 1, u_cloudBase: 0.25, u_cloudThickness: 0.65,
      u_cloud2Coverage: upper ? 1 : 0, u_cloud2Base: 10, u_cloud2Thickness: 2,
      u_cloudChange: 0, u_windSpeed: 0, u_cloud2Wind: 0, u_cloud2Scale: 0.05,
      u_bakedClouds: baked ? 1 : 0, u_temporal: 0,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(47, 0) });
  // The observer and the low deck are inside the planet's shadow. The upper deck still sees sunset.
  const rgb = upper ? saturatedUpperCloud({ elevation, ray: pixelDir(128, 128, 47, 0, 26), haze: 0.6 }) : [6, 8, 17];
  const tol = upper ? 7 : 3;
  // A deck that covers the sky after sunset is one colour across the frame: the count is what says the deck drew it.
  const whole = elevation > 0 ? {} : { uniform: true, count: [{ rgb, tol, atLeast: Math.round(SIZE * SIZE * 0.9) }] };
  return { id, doc, colorSpace: 'linear', steps: baked ? 48 : 12, ...whole,
    expect: [{ x: 0.5, y: 0.5, rgb, tol }],
    about: elevation > 0 ? 'Low sunlight crosses the upper cloud from the top to its visible underside'
      : upper ? 'High clouds receive direct sunlight through the base after the observer has lost sight of the sun'
      : 'Clouds inside the planet shadow receive only ambient twilight' };
}

// The sun disc and dome are off. All HDR energy comes from the cloud's
// forward scattering, so clamping it before grading flattens the entire row.
function backlitCloud(neutral) {
  const id = neutral ? 'oracle-sky-cloud-hdr-neutral' : 'oracle-sky-cloud-hdr-exposure';
  const elevation = 47, brightness = 4, silver = 0.6;
  const { doc } = twilightCloudLight({ upper: true, elevation });
  doc.name = id;
  const effects = doc.entities[1].components[1].data.effects;
  Object.assign(effects[0].uniforms, { u_cloudBrightness: brightness, u_cloudSilver: silver });
  if (!neutral) effects.push({ type: 'colorGrade', enabled: true, uniforms: { u_exposure: -2 } });
  const expect = [16, 48, 80, 112, 128, 180, 230].map(x => {
    const ray = pixelDir(x, 128, 47, 0, 26);
    const hdr = upperCloudRadiance({ elevation, ray, haze: 0.6, brightness, silver });
    const rgb = encodeLinear8(neutral ? pbrNeutral(hdr) : scale(hdr, 0.25));
    return { x: x / (SIZE - 1), y: 128 / (SIZE - 1), rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', outputTransform: neutral ? 'neutral' : 'none', steps: 12, expect,
    about: neutral ? 'Neutral preserves the hue and gradient of a bright cloud facing the sun'
      : 'Reducing exposure by two stops recovers cloud detail above display white' };
}

function thinAirTwilight() {
  const id = 'oracle-sky-thin-air-twilight';
  const { doc } = twilightCloudLight({ upper: true });
  doc.name = id;
  // Keep the same saturated 2 km column. With the ground and atmosphere both
  // scaled by 1/4, sunlight at 11 km crosses the terrestrial path at 44 km.
  const airScale = 0.25;
  Object.assign(doc.entities[1].components[1].data.effects[0].uniforms, { u_airScale: airScale, u_skyGroundKm: R_E * airScale });
  const expect = [64, 128, 192].map(y => {
    const ray = pixelDir(128, y, 47, 0, 26);
    const rgb = saturatedUpperCloud({ elevation: -1.8, ray, haze: 0.6, airScale });
    return { x: 128 / (SIZE - 1), y: y / (SIZE - 1), rgb, tol: 7 };
  });
  return { id, doc, colorSpace: 'linear', steps: 12, expect,
    about: 'The high cloud receives twilight through a thin atmosphere while retaining its physical thickness' };
}

function evenUpperCloudSampling() {
  const id = 'oracle-sky-upper-cloud-even-sampling';
  const { doc } = twilightCloudLight({ upper: true });
  doc.name = id;
  // Parallel rays within a metre sample essentially the same cloud column at 10 km.
  Object.assign(doc.entities[0].components[1].data, { projectionType: 1, orthoSize: 0.5 });
  Object.assign(doc.entities[1].components[1].data.effects[0].uniforms, { u_unitsPerKm: 1000 });
  const rgb = saturatedUpperCloud({ elevation: -1.8, ray: norm([0, Math.sin(47 * Math.PI / 180), -Math.cos(47 * Math.PI / 180)]), haze: 0.6 });
  const tol = 3;
  const expect = [[124, 124], [127, 130], [129, 127], [131, 131]].map(([x, y]) =>
    ({ x: x / (SIZE - 1), y: y / (SIZE - 1), rgb, tol }));
  return { id, doc, colorSpace: 'linear', expect,
    uniform: true, count: [{ rgb, tol, atLeast: SIZE * SIZE }],
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { skipEffects: [], cloudUpperSteps: 2 } } },
    about: 'A nearly uniform high cloud column has no screen-aligned grid at low sampling quality' };
}

function cloudSamplingProfile(baked) {
  const id = `oracle-sky-${baked ? 'baked' : 'live'}-cloud-sampling-profile`;
  const { doc } = twilightCloudLight({ upper: true, baked, elevation: 34 });
  doc.name = id;
  doc.entities[0].components[1].data.fov = 70;
  Object.assign(doc.entities[1].components[1].data.effects[0].uniforms, {
    u_sunBrightness: 25, u_intensity: 1, u_clouds: 0.52, u_cloudBase: 1, u_cloudThickness: 2,
    u_cloud2Coverage: 0.2, u_cloud2Scale: 1.8,
  });
  // At the live pass's low sample counts these two small wisps are visible.
  // High shader defaults miss both. Allow for filtering the 512 px dome.
  const expect = [[24, 87, [159, 165, 183]], [399, 8, [169, 172, 183]], [130, 230, [166, 176, 197]]]
    .map(([x, y, rgb]) => ({ x: x / 511, y: y / 511, rgb, tol: 12 }));
  return { id, doc, width: 512, height: 512, colorSpace: 'linear', msaa: 1, steps: 32, expect,
    quality: { mode: 'medium', asyncShaderCompile: false, prewarmShaders: false,
      profiles: { medium: { cloudSteps: 12, cloudUpperSteps: 3, cloudShadowSamples: 3 } } },
    about: `The ${baked ? 'baked' : 'live'} cloud pass respects custom cloud sampling on the medium profile` };
}

function backlitUpperDetail(baked, thin = false) {
  const id = thin ? 'oracle-sky-baked-upper-cloud-detail-thin' : `oracle-sky-${baked ? 'baked' : 'live'}-upper-cloud-detail`;
  const { doc } = twilightCloudLight({ upper: true, baked, elevation: 46 });
  doc.name = id;
  doc.entities[0].components[1].data.fov = 35;
  Object.assign(doc.entities[1].components[1].data.effects[0].uniforms, {
    u_sunBrightness: 3, u_sunGlow: 0.05, u_intensity: 0.6, u_cloud2Coverage: 0.41,
    u_cloud2Scale: 3.5, u_cloudSilver: 1.2, u_cloudBrightness: 0.6,
    u_clouds: thin ? 0.011 : 0,
  });
  // Live upper deck at fixed sample positions. Preserve both small highlights
  // and the darker gaps beside the sun when the dome takes over.
  const expect = [[230, 265, [231, 229, 232]], [335, 411, [212, 214, 221]],
    [295, 271, [179, 184, 197]], [254, 287, [181, 186, 199]]]
    .map(([x, y, rgb]) => ({ x: x / 511, y: y / 511, rgb, tol: 14 }));
  return { id, doc, width: 512, height: 512, colorSpace: 'linear', msaa: 1, steps: 36, expect,
    quality: { mode: 'medium', asyncShaderCompile: false, prewarmShaders: false },
    about: thin ? 'Crossing the lower cloud coverage threshold preserves fine detail in the upper deck'
      : `The ${baked ? 'baked' : 'live'} upper cloud preserves detail around the sun without a lower deck` };
}

function lowerCloudInShade(baked) {
  const id = baked ? 'oracle-sky-baked-lower-cloud-in-shade' : 'oracle-sky-live-lower-cloud-in-shade';
  const { doc } = twilightCloudLight({ upper: true, baked, elevation: 25 });
  doc.name = id;
  const atmosphere = doc.entities[1].components[1].data.effects[0];
  Object.assign(atmosphere.uniforms, {
    u_clouds: 1, u_cloudBase: 1.5, u_cloudThickness: 2.5, u_cloud2Coverage: 1, u_cloud2Base: 6,
    u_cloud2Thickness: 8, u_cloud2Scale: 0.05,
  });
  // The shaded deck fills the frame and no light reaches it: every pixel is the answer.
  const dark = { rgb: [0, 0, 0], tol: 5 };
  return { id, doc, colorSpace: 'linear', steps: baked ? 60 : 16,
    uniform: true, count: [{ ...dark, atLeast: SIZE * SIZE }],
    expect: [{ x: 0.5, y: 0.5, ...dark }],
    about: 'A dense high cloud shades the lower deck from direct sunlight' };
}

function renderedSunCut(baked) {
  const id = `oracle-sky-${baked ? 'baked' : 'live'}-scene-sun-cut`;
  const { doc } = bakedUpperCloudAnchor();
  doc.name = id;
  const sky = doc.entities[1].components[1].data.effects[0];
  sky.uniforms.u_bakedClouds = baked ? 1 : 0;
  sky.uniforms.u_followSun = 1;
  const before = sunAim(40, 30), after = sunAim(-30, 30);
  const entity = doc.entities.length;
  doc.entities.push({ ...sun(before, 1, undefined, { meshShadows: false }), id: entity });
  const edit = { entity, component: 'Transform', key: 'rotation' };
  const setField = [{ ...edit, value: before.rotation, steps: 24 }, { ...edit, value: after.rotation, steps: 1 }];
  const expect = [0.2, 0.4, 0.65, 0.8].map(x => ({ x, y: 0.15, rgb: [13, 18, 29], tol: 6 }));
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'Clouds show the direction of the current scene sun on the first frame' };
}

function cloudLightingCut(baked, skyIntensity = false) {
  const id = `oracle-sky-${baked ? 'baked' : 'live'}-${skyIntensity ? 'sky-intensity' : 'brightness'}-cut`;
  const { doc } = bakedUpperCloudAnchor();
  doc.name = id;
  const sky = doc.entities[1].components[1].data.effects[0];
  sky.uniforms.u_bakedClouds = baked ? 1 : 0;
  const edit = { entity: doc.entities[1].id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  const setField = [
    { ...edit, value: { ...sky.uniforms }, steps: 24 },
    { ...edit, value: { ...sky.uniforms, ...(skyIntensity ? { u_intensity: 2 } : { u_cloudBrightness: 0.05 }) }, steps: 1 },
  ];
  // References from the stabilized live render at the final lighting settings.
  const colours = skyIntensity ? [[222, 225, 237], [126, 146, 181], [141, 158, 188], [155, 171, 202]]
    : [[68, 79, 97], [49, 66, 90], [52, 67, 90], [57, 72, 96]];
  const expect = [0.2, 0.4, 0.65, 0.8].map((x, i) => ({ x, y: 0.15, rgb: colours[i], tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'Clouds use the current atmosphere lighting immediately' };
}

function upperCloudCoverageCut(baked) {
  const id = `oracle-sky-${baked ? 'baked' : 'live'}-coverage-cut`;
  const { doc } = bakedUpperCloudAnchor();
  doc.name = id;
  const sky = doc.entities[1].components[1].data.effects[0];
  sky.uniforms.u_bakedClouds = baked ? 1 : 0;
  const edit = { entity: doc.entities[1].id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  const setField = [
    { ...edit, value: { ...sky.uniforms }, steps: 24 },
    { ...edit, value: { ...sky.uniforms, u_cloud2Coverage: 0.04 }, steps: 1 },
  ];
  // Reference colours from the settled realtime march at the new coverage.
  const expect = [
    { x: 0.2, y: 0.15, rgb: [54, 74, 103], tol: 4 },
    { x: 0.4, y: 0.15, rgb: [52, 72, 101], tol: 4 },
    { x: 0.65, y: 0.15, rgb: [53, 73, 102], tol: 4 },
    { x: 0.8, y: 0.15, rgb: [55, 76, 105], tol: 4 },
  ];
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'Upper clouds thin on the first frame after a large coverage change' };
}

function cloudLayerHeightCut(baked) {
  const id = `oracle-sky-${baked ? 'baked' : 'live'}-layer-height-cut`;
  const { doc } = bakedUpperCloudAnchor();
  doc.name = id;
  const sky = doc.entities[1].components[1].data.effects[0];
  sky.uniforms.u_bakedClouds = baked ? 1 : 0;
  const edit = { entity: doc.entities[1].id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  const setField = [
    { ...edit, value: { ...sky.uniforms }, steps: 24 },
    { ...edit, value: { ...sky.uniforms, u_cloud2Base: 12 }, steps: 1 },
  ];
  // Reference colours from the realtime march at 12 km with temporal reuse disabled.
  const colours = [[140, 139, 141], [87, 96, 114], [139, 138, 141], [167, 164, 163]];
  const expect = [0.2, 0.4, 0.65, 0.8].map((x, i) => ({ x, y: 0.15, rgb: colours[i], tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'A cloud layer moves to its new height on the first frame' };
}

function cloudOvercastCut(baked) {
  const id = `oracle-sky-${baked ? 'baked' : 'live'}-overcast-cut`;
  const { doc } = bakedUpperCloudAnchor();
  doc.name = id;
  const sky = doc.entities[1].components[1].data.effects[0];
  // Keep the lower layer's effective coverage at one and put the whole slab below the eye.
  Object.assign(sky.uniforms, {
    u_bakedClouds: baked ? 1 : 0, u_clouds: 1, u_cloudBase: 0.2, u_cloudThickness: 0.2, u_altitude: 0.5,
  });
  const edit = { entity: doc.entities[1].id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  const setField = [
    { ...edit, value: { ...sky.uniforms }, steps: 24 },
    { ...edit, value: { ...sky.uniforms, u_overcast: 1 }, steps: 1 },
  ];
  // Reference from the realtime march at full overcast with no temporal reuse.
  const colours = [[131, 130, 132], [66, 71, 81], [70, 75, 84], [86, 89, 97]];
  const expect = [0.2, 0.4, 0.65, 0.8].map((x, i) => ({ x, y: 0.15, rgb: colours[i], tol: 4 }));
  return { id, doc, colorSpace: 'linear', expect, setField, about: 'A jump in overcast updates cloud opacity at fixed coverage' };
}
/**
 * A custom sky is the user's own radiance function of the view direction, laid under the scene the way the built-in dome is. The host's
 * `oracleSky` is a gradient by height plus the sun's light in a lobe round the sun, so a pixel is that sum exactly. An orthographic camera's
 * rays are parallel, so all of its pixels look along one direction and must be one colour.
 */
function customSky({ id, ortho, pitch, yaw, sunPitch, sunYaw, farPlane = 2000, intensity = 0.9, colorSpace = 'linear' }) {
  const aim = sunAim(sunPitch, sunYaw), sunColour = [1, 0.5, 0.25], sunI = 1;
  const doc = scene(id, () => [
    camera(ortho ? {} : { projectionType: 0, fov: FOV, nearPlane: 1, farPlane }),
    sun(aim, sunI, sunColour),
    volume([{ type: 'oracleSky', enabled: true, uniforms: { u_intensity: intensity } }]),
  ]);
  const cam = doc.entities.find((e) => e.name === 'Camera');
  cam.components[0].data.position = { x: 0, y: 0, z: 0 };
  cam.components[0].data.rotation = cameraQuat(pitch, yaw);
  const sunLinear = sunColour.map(srgbDecode).map((c) => c * sunI);
  const radiance = (dir) => {
    const t = clamp01(dir[1] * 0.5 + 0.5), g = Math.pow(Math.max(dot(dir, aim.toLight), 0), 64) * 0.5;
    return [0.6, 0.3, 0.1].map((h, k) => ([0.1, 0.3, 0.8][k] - h) * t + h + sunLinear[k] * g).map((v) => v * intensity);
  };
  const expect = [];
  const grid = 6;
  for (let a = 0; a < grid; a++) {
    for (let b = 0; b < grid; b++) {
      const i = Math.round(((a + 0.5) / grid) * (SIZE - 1)), j = Math.round(((b + 0.5) / grid) * (SIZE - 1));
      const dir = ortho ? pixelDirOrtho(pitch, yaw) : pixelDir(i, j, pitch, yaw);
      expect.push({ x: i / (SIZE - 1), y: j / (SIZE - 1), rgb: encodeLinear8(radiance(dir).map(clamp01)), tol: 4 });
    }
  }
  // Every pixel one colour is the point of the orthographic case, and the harness wants that said: the colour, and all of the frame's pixels.
  const uniform = ortho ? { uniform: true, count: [{ rgb: expect[0].rgb, tol: 4, atLeast: SIZE * SIZE }] } : {};
  return { id, doc, colorSpace, expect, ...uniform, about: `Custom sky: gradient + sun lobe, ${ortho ? 'orthographic (one direction, one colour)' : 'perspective'}` };
}
/** The one direction every ray of an orthographic camera looks along. */
const pixelDirOrtho = (pitch, yaw) => norm(rotate(axisAngle([0, 1, 0], yaw), rotate(axisAngle([1, 0, 0], pitch), [0, 0, -1])));

function customSkyWideDepthRange() {
  const id = 'oracle-custom-sky-wide-depth-range';
  const nearColor = [0.8, 0.2, 0.03], farColor = [0.06, 0.55, 0.2];
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 60, nearPlane: 0.001, farPlane: 1e9, clearFlags: 3 }),
    mesh('Far ridge', 'cube', [0, 0, -100150], [700, 240, 1], farColor, { lit: false }),
    mesh('Near ridge', 'cube', [-17500, 0, -100050], [350, 240, 1], nearColor, { lit: false }),
    volume([{ type: 'verifySky', enabled: true, uniforms: {} }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: cameraQuat(0, 0),
  });
  return {
    id, doc, colorSpace: 'linear', counters: { 'render.depth.logarithmic': 1 },
    expect: [
      { x: 0.5, y: 0.25, rgb: encodeLinear8([0.1, 0.2, 0.9]), tol: 3 },
      { x: 0.33, y: 0.5, rgb: encodeLinear8(nearColor), tol: 3 },
      { x: 0.67, y: 0.5, rgb: encodeLinear8(farColor), tol: 3 },
    ],
    about: 'A custom sky remains visible behind both distant ridges and the overlapping ridge in front keeps its colour',
  };
}

function rebasedPlanetHorizon() {
  const id = 'oracle-rebased-planet-horizon';
  const at = 100_000_000;
  const pitch = 4;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov: 30, nearPlane: 0.1, farPlane: 150, clearFlags: 3 });
    view.components[0] = transform([0, 0, at], cameraQuat(pitch, 0));
    const anchor = entity('World anchor', [transform([0, 0, at])]);
    const ridge = mesh('Horizon silhouette', 'cube', [0, -5, -24], [0.16, 0.035, 0.03], [0.05, 0.07, 0.1], { lit: false });
    ridge.parent = anchor.id;
    anchor.children = [ridge.id];
    return [view, anchor, ridge, volume([{ type: 'skyAtmosphere', enabled: true, uniforms: {
      // The eye stands on the ground (its height over a planet is the sky's altitude), under air as thin for this planet as the
      // Earth's for the Earth: the Earth's sky, with the planet's up 7.8 degrees from the world's.
      u_planetRadius: 24, u_planetY: -Math.sqrt(24 * 24 - 3.25 * 3.25), u_planetZ: at - 3.25,
      u_unitsPerKm: 24 / 6.36, u_airScale: 0.001,
      u_altitude: 0, u_sunElevation: pitch, u_sunAzimuth: 180, u_sunSize: 5, u_sunBrightness: 150,
      u_intensity: 0.8, u_clouds: 0, u_moon: 0, u_stars: 0, u_followSun: 0, u_temporal: 0,
    } }])];
  });
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true, steps: 12, msaa: 1,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: [
      // These samples match the same scene near zero, including the opaque silhouette.
      { x: 0.5, y: 0.5, rgb: [20, 8, 14], tol: 4 },
      { x: 0.5, y: 0.18, rgb: [46, 33, 29], tol: 4 },
      { x: 0.5, y: 0.82, rgb: [11, 6, 14], tol: 4 },
      { x: 0.5, y: 0.94, rgb: [63, 75, 89], tol: 4 },
    ], about: 'A sub-float planetary centre offset keeps the sun below the actual local horizon' };
}

export const SKY_SCENES = [
  rebasedPlanetHorizon(),
  customSkyWideDepthRange(),
  skyDome({ id: 'oracle-sky-noon', elevation: 65, azimuth: 40, pitch: 35, yaw: 200 }),
  // A very distant far plane can round to infinity. The same directions still see the same sky.
  skyDome({ id: 'oracle-sky-distant-far-plane', elevation: 65, azimuth: 40, pitch: 35, yaw: 200, farPlane: 1e9 }),
  skyDome({ id: 'oracle-sky-distant-near-plane', elevation: 65, azimuth: 40, pitch: 35, yaw: 200, nearPlane: 1250000, farPlane: 2e7 }),
  customSky({ id: 'oracle-custom-sky-distant-far-plane', ortho: false, pitch: 12, yaw: 10, sunPitch: 20, sunYaw: 180, farPlane: 1e9 }),
  // The sky is light, whatever frame it is drawn into: a gamma project shows the codes a linear one does.
  skyDome({ id: 'oracle-sky-noon-gamma', colorSpace: 'gamma', elevation: 65, azimuth: 40, pitch: 35, yaw: 200 }),
  skyDome({ id: 'oracle-sky-low-sun-gamma', colorSpace: 'gamma', elevation: 8, azimuth: 40, pitch: 25, yaw: 215 }),
  skyDome({ id: 'oracle-sky-afternoon', elevation: 35, azimuth: 40, pitch: 30, yaw: 140 }),
  skyDome({ id: 'oracle-sky-low-sun', elevation: 8, azimuth: 40, pitch: 25, yaw: 215 }),
  // Near the horizon and outside the sun glow, a long light ray must count the dense air near its start.
  skyDome({ id: 'oracle-sky-horizon-low-sun', elevation: 4, azimuth: 40, pitch: 1.5, yaw: 180, haze: 2, grid: 7, minElevation: 0, maxElevation: 10, tol: 15 }),
  skyBelowAtmosphereGround(),
  orbitAtmosphere(),
  orbitAtmosphere(true),
  orbitAtmosphereReflection(),
  // Dense haze needs an accurate sunlight path even within the broad glow, where the sun disc is disabled.
  skyDome({ id: 'oracle-sky-dense-haze-low-sun', elevation: 2, azimuth: 180, pitch: 2, yaw: 0,
    haze: 8, intensity: 1.05, sunBrightness: 0, glow: true, disc: false, twilight: true,
    fov: 12, grid: 9, minElevation: 0, maxElevation: 7, tol: 14 }),
  // With only eight view samples, thick steps still integrate the full transmitted light through the haze.
  skyDome({ id: 'oracle-sky-dense-horizon-low-quality', elevation: 45, azimuth: 180, pitch: 0, yaw: 0,
    haze: 8, intensity: 1.05, sunBrightness: 0, fov: 30, grid: 9, minElevation: -10, maxElevation: 10, tol: 7,
    quality: { mode: 'low', asyncShaderCompile: false } }),
  // From 20 km, visible sky extends below horizontal to a tangent at about -4.5 degrees.
  skyDome({ id: 'oracle-sky-altitude-horizon-dome', elevation: 12, azimuth: 40, pitch: -3, yaw: 180, altitude: 20,
    haze: 0.8, fov: 10, minElevation: -8, maxElevation: 3, tol: 12 }),
  // With the sun below the horizon, only the portions of the view ray that can still see it receive scattered sunlight.
  skyDome({ id: 'oracle-sky-horizon-twilight', elevation: -5, azimuth: 40, pitch: 6, yaw: 180, grid: 7, minElevation: 0, maxElevation: 19, tol: 12, twilight: true }),
  lowQualityTwilightRidges(),
  sunAtHorizon({ id: 'oracle-sky-sea-level-sunset', altitude: 0, elevation: -0.5, size: 1, rows: [128], uniform: true }),
  stillLight(),
  stillLight(true),
  stillPalette(),
  stillRegion(),
  stillSun(),
  sunGlowAtHorizon(),
  sunGlowAtHorizon(55),
  sunAtHorizon({ id: 'oracle-sky-submeter-sunrise', altitude: 0.0002, elevation: 0, size: 0.2, fov: 1,
    rows: [124, 127, 128, 129, 130, 131, 132, 135], discTolerance: 8,
    about: 'A camera twenty centimetres above sea level still sees direct sunlight below the horizontal' }),
  sunAtHorizon({ id: 'oracle-sky-partial-sunset', altitude: 0, elevation: -0.5, size: 8, rows: [125, 126, 128, 130] }),
  sunAtHorizon({ id: 'oracle-sky-partial-sunrise', altitude: 0, elevation: 0.5, size: 8, rows: [125, 128, 129, 131] }),
  sunAtHorizon({ id: 'oracle-sky-altitude-sunset', altitude: 20, elevation: -2.5, size: 8, rows: [124, 128, 131, 136] }),
  sunAtHorizon({ id: 'oracle-sky-altitude-ozone', altitude: 20, elevation: -1.5, size: 5, rows: [126, 128, 130],
    brightness: 0.65, discTolerance: 4, about: 'Sunset light at altitude absorbs ozone on both sides of its closest approach' }),
  subpixelSun(true),
  subpixelSun(false),
  subpixelSun(true, true),
  subpixelSun(false, true),
  integratedSunAtHorizon(),
  integratedSunAtHorizon(true),
  polarClockSun(),
  moonHaloAtHorizon(0),
  moonHaloAtHorizon(20),
  smallMoon(false),
  smallMoon(true),
  translatedSunHistory('taa'),
  translatedSunHistory('tsr'),
  revealedSkyHistory('taa'),
  revealedSkyHistory('tsr'),
  moonlessStars(),
  moonlessStars(true),
  starfieldNoStars(false),
  starfieldNoStars(true),
  starfieldSubpixelSun(false),
  starfieldSubpixelSun(true),
  starfieldRolledFootprint(),
  starsAtAltitude(true),
  starsAtAltitude(false),
  overcastNightSky(),
  orthographicCloudSlab(),
  distantCloudHeight(false),
  distantCloudHeight(true),
  twilightCloudLight({ upper: false }),
  twilightCloudLight({ upper: true }),
  twilightCloudLight({ upper: true, baked: true }),
  twilightCloudLight({ upper: true, elevation: 8 }),
  backlitCloud(false),
  backlitCloud(true),
  thinAirTwilight(),
  evenUpperCloudSampling(),
  cloudSamplingProfile(false),
  cloudSamplingProfile(true),
  backlitUpperDetail(false),
  backlitUpperDetail(true),
  backlitUpperDetail(true, true),
  skyDome({ id: 'oracle-sky-sun-glow', elevation: 35, azimuth: 40, pitch: 35, yaw: 220, intensity: 0.08, sunBrightness: 1, glow: true }),
  // The glow round a low sun, without the pixel on the disc itself: the disc is a third of a degree across and its edge a pixel wide here,
  // and a software rasterizer reads the middle pixel on that edge (97 where a GPU reads 244). The disc is oracle-sky-sun-glow's to hold.
  skyDome({ id: 'oracle-sky-sun-glow-low', elevation: 14, azimuth: 40, pitch: 14, yaw: 220, intensity: 0.06, sunBrightness: 1, glow: true, disc: false }),
  backlitRidge(),
  overcastRidge(1),
  overcastRidge(0.5),
  overcastRidge(1, 0.25),
  backlitRidge('fog'),
  upscaledFogRidge(),
  upscaledFogRidge('froxel'),
  upscaledFogRidge('auto'),
  upscaledFogRidge('local'),
  backlitRidge('shoulder'),
  perspectiveBacklitRidge(),
  perspectiveBacklitRidge({ nearPlane: 0.01, suffix: '-wide' }),
  perspectiveBacklitRidge({ nearPlane: 0.01, suffix: '-shoulder', shoulder: true }),
  perspectiveRidgeWithExposure(),
  perspectiveRidgeWithExposure(true),
  perspectiveBacklitRidge({ nearPlane: 0.03, distantDepth: 180000, suffix: '-far-silhouette' }),
  perspectiveBacklitRidge({ nearPlane: 0.03, distantDepth: 180000, suffix: '-far-sprite', farComponent: 'sprite' }),
  perspectiveBacklitRidge({ nearPlane: 0.03, distantDepth: 180000, suffix: '-far-particle', farComponent: 'particle' }),
  perspectiveRidgeWithoutEffects(),
  perspectiveRidgeDepthPrecision(),
  perspectiveRidgeDepthPrecision(true),
  perspectiveRidgesInSplitViews(),
  perspectiveRidgeInCameraPreview(),
  perspectiveRidgeWithScreenGuide(),
  perspectiveRidgeWithScreenEffect(),
  perspectiveRidgeWithUnderlay(),
  fogAgainstSky(true),
  fogAgainstSky(false),
  fogAgainstSky(true, true),
  fogAgainstSky(false, true),
  backlitSubsurface(),
  distanceFogSkyEdge(true),
  distanceFogSkyEdge(false),
  distanceFogPerspectiveFragmentRange(),
  fxaaSkyCoverage(),
  fxaaSkyCoverage('neutral'),
  sharpenSkyCoverage(),
  distanceFogOnPartialDepth(),
  distanceFogOnPartialDepth(true),
  distanceFogWithScreenEffect(),
  heightFogOnSkyEdge(0),
  heightFogOnSkyEdge(0.5),
  heightFogOnSkyEdge(0.5, true),
  heightFogAuthoredSkyDistance(),
  heightFogSkyOverlayEdge(),
  heightFogSkyOverlayEdge(true),
  gammaCustomSkyRidge(false),
  gammaCustomSkyRidge(true),
  hdrCustomSkyRidge(false),
  hdrCustomSkyRidge(true),
  lensEffectBeforeSkyGrade(),
  lensEffectBeforeSkyGrade('lensFlare'),
  vignetteBeforeSkyGrade(),
  grayscaleBeforeSkyGrade(),
  tonemapSkyRidge(false),
  tonemapSkyRidge(true),
  outputSkyRidge('neutral'),
  outputSkyRidge('aces', 'scene'),
  outputSkyRidge('neutral', 'screen'),
  outputSkyRidge('neutral', 'screen', true),
  sharpenAfterSkyGrade(),
  sceneLutBeforeSkyGrade(),
  shaftsBeforeSkyGrade(),
  shaftsBeforeSkyGrade(true),
  heightFogThinRidge(),
  heightFogDiagonalSilhouette(),
  heightFogDiagonalSilhouette(true),
  heightFogThinRidge(true),
  heightFogThinRidge(true, true),
  subsurfaceBeforeSkyEdge(),
  subsurfaceBeforeDistanceFog(),
  froxelFogOnSkyEdge('froxel'),
  froxelFogOnSkyEdge('height-froxel'),
  froxelFogOnSkyEdge('froxel-height'),
  brightHeightFogBeforeFroxelAtSkyEdge(),
  brightFroxelFogAtSkyEdge(),
  brightFroxelFogAtSkyEdge('light'),
  brightFroxelFogAtSkyEdge('integral'),
  distanceFogBehindTransparency(),
  distanceFogWithAlphaCoverage(),
  skyBehindCutoutAndBackdrop(),
  skyBehindCutoutAndBackdrop('refraction'),
  skyBehindCutoutAndBackdrop('layered'),
  skyBehindCutoutAndBackdrop('screen'),
  skyBehindLayeredRefraction(),
  skyBehindLayeredRefraction(true),
  refractionCopyCoverage(),
  bakedUpperCloudAnchor(),
  bakedUpperCloudAnchor(true),
  bakedUpperCloudAnchor(true, false),
  planetCloudTangentCut(),
  liveCloudClipPlane(),
  liveCloudClipPlane(true),
  cloudShadowNearPlane(),
  mixedCloudViewports(),
  cloudWindViewports(),
  bakedCloudMaskRemoval(false),
  bakedCloudMaskRemoval(true),
  cloudSunCut(false),
  cloudSunCut(true),
  renderedSunCut(false),
  renderedSunCut(true),
  cloudLightingCut(false),
  cloudLightingCut(true),
  cloudLightingCut(false, true),
  cloudLightingCut(true, true),
  upperCloudCoverageCut(false),
  upperCloudCoverageCut(true),
  lowerCloudInShade(false),
  lowerCloudInShade(true),
  cloudLayerHeightCut(false),
  cloudLayerHeightCut(true),
  cloudOvercastCut(false),
  cloudOvercastCut(true),
  skyAmbient('flat'),
  skyAmbientAnchoredClouds(),
  skyAmbient('south'),
  skyAmbient('side'),
  skyAmbientSceneSun(false),
  skyAmbientSceneSun(true),
  movingPlanetCloudShadow(false),
  movingPlanetCloudShadow(true),
  skyDome({ id: 'oracle-sky-hazy', elevation: 35, azimuth: 40, pitch: 30, yaw: 140, haze: 3, intensity: 0.4 }),
  // Another world's air: one that scatters red most (Air Colour), and thicker than the Earth's (Air Density). The dome is red overhead.
  skyDome({ id: 'oracle-sky-alien-air', elevation: 35, azimuth: 40, pitch: 30, yaw: 140, air: { color: [1, 0.45, 0.2], density: 1.6 } }),
  skyDome({ id: 'oracle-sky-alien-air-low-sun', elevation: 8, azimuth: 40, pitch: 25, yaw: 215, air: { color: [1, 0.45, 0.2], density: 1.6 } }),
  southPoleSky(),
  // Slab 1.5 to 4.0 km. A floor at altitude 5 - 0.395 is above it, a floor at 1 - 0.395 is below its base.
  cloudShadow({ id: 'oracle-cloud-shadow-clear-ortho', ortho: true, altitude: 5, shadowed: false }),
  cloudShadow({ id: 'oracle-cloud-shadow-clear-perspective', ortho: false, altitude: 5, shadowed: false }),
  cloudShadow({ id: 'oracle-cloud-shadow-under-ortho', ortho: true, altitude: 2.2, shadowed: true }),
  uniformCloudShadow(1),
  uniformCloudShadow(3),
  cloudShadowProfile('lower'),
  cloudShadowProfile('upper'),
  cloudShadowProfile('upper', true),
  cloudShadowAcrossAltitudes(),
  cloudShadowAcrossAltitudes(true),
  rebasedPlanetCloudShadow(),
  cloudShadowCameraWeatherCut(),
  cloudShadowMapEdge(),
  cloudShadowMapEdge(true),
  cloudShadowGrid(),
  cloudShadowRebasedGrid(),
  cloudShadow({ id: 'oracle-cloud-shadow-under-perspective', ortho: false, altitude: 2.2, shadowed: true }),
  cloudShadow({ id: 'oracle-cloud-shadow-between-layers', ortho: false, altitude: 5, shadowed: true, upper: true }),
  independentSkySunShadow(),
  // The camera is above the upper deck, but the floor lies under it along the planet's local vertical.
  cloudShadow({ id: 'oracle-cloud-shadow-planet-side', ortho: true, altitude: 16.3, shadowed: true, upper: true,
    planetTurn: axisAngle([0, 0, 1], -90), height: 5500, azimuth: 0 }),
  cloudShadow({ id: 'oracle-cloud-shadow-planet-south', ortho: true, altitude: 5, shadowed: true, upper: true,
    planetTurn: axisAngle([1, 0, 0], 180) }),
  // Under the same slab, a floor nothing lights: a cloud dims the sun, not what a surface gives off.
  cloudShadow({ id: 'oracle-cloud-shadow-unlit-ortho', ortho: true, altitude: 2.2, shadowed: true, lit: false }),
  cloudShadow({ id: 'oracle-cloud-shadow-unlit-perspective', ortho: false, altitude: 2.2, shadowed: true, lit: false }),
  // The sun is 50 degrees up toward yaw 20; the camera looks 40 up toward it, so the lobe is on screen 10 degrees above the middle.
  customSky({ id: 'oracle-custom-sky-perspective', ortho: false, pitch: 40, yaw: 20, sunPitch: 50, sunYaw: 200 }),
  customSky({ id: 'oracle-custom-sky-perspective-gamma', ortho: false, pitch: 40, yaw: 20, sunPitch: 50, sunYaw: 200, colorSpace: 'gamma' }),
  customSky({ id: 'oracle-custom-sky-ortho', ortho: true, pitch: 40, yaw: 20, sunPitch: 50, sunYaw: 200 }),
];
