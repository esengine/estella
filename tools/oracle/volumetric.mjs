// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  volumetric.mjs — oracle scenes for the sun's light through height fog (Height Fog with Volumetric above 0).
 *
 * The camera looks along -Z at six flat patches standing at different distances, through a fog of constant density. For a ray of
 * length L the fog covers 1 - exp(-density x L) of the patch, and with the sun's light scattered toward the eye by the air that it
 * reaches, the frame adds  tint x lit x phase x inscatter x volumetric x strength , where
 *   lit      = the integral over the ray of  visible(p) x density x exp(-density x s) ds   (visible: 1 where the sun reaches the air),
 *   phase    = Henyey-Greenstein, g = 0.55, of the angle between the ray and the sun,
 *   strength = the light's intensity / 2.
 * With no shadow in the scene `visible` is 1 and lit = 1 - exp(-tau): the whole of what the fog scatters. With a ceiling that casts a
 * shadow over part of the ray, `visible` is a ray from the air toward the sun that meets a box or does not.
 */
import { scene, camera, mesh, ambient, sun, lamp, volume, entity, transform, turnPlanetScene, SIZE, HALF } from './scene.mjs';
import { axisAngle, mulQ, rotate, sunAim, dot, norm, sub, encodeLinear8, clamp01, srgbDecode, smoothstep, highlightCompression } from './formulas.mjs';

const DENSITY = 0.0033, INSCATTER = 1.0, VOLUMETRIC = 0.8, SUN_EXPONENT = 8, FOV = 40, NEAR = 1;
const FOG = [0.5, 0.6, 0.8];
const LIGHT_COLOUR = [1, 0.9, 0.8], LIGHT_INTENSITY = 2;
const PATCH = 0.5;
const DISTANCES = [100, 200, 300, 400, 500, 600];

const slab = (origin, dir, box) => {
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(dir[a]) < 1e-9) { if (origin[a] < box.min[a] || origin[a] > box.max[a]) return false; continue; }
    let ta = (box.min[a] - origin[a]) / dir[a], tb = (box.max[a] - origin[a]) / dir[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
};
const phaseHG = (c) => { const g = 0.55; return ((1 - g * g) / Math.pow(Math.max(1 + g * g - 2 * g * c, 1e-3), 1.5)) * 0.25; };

function volumetricFog({ id, ortho, shadows, density = DENSITY }) {
  const aim = sunAim(45, 180); // the sun is ahead of the camera and 45 degrees up: toLight = (0, 0.707, -0.707)
  const tanHalf = Math.tan((FOV * Math.PI) / 360);
  // Where each patch stands: a column of the frame, at its own distance. A perspective camera sees a patch of width w at distance d as
  // w / (2 d tan(fov/2)) of the frame, so the columns and widths scale with d to keep the same shares.
  const columns = [0.14, 0.26, 0.38, 0.5, 0.62, 0.74];
  const patches = DISTANCES.map((d, i) => {
    const half = ortho ? HALF : d * tanHalf;
    const cx = (columns[i] - 0.5) * 2 * half, w = 0.09 * 2 * half;
    return { d, x: cx, box: { min: [cx - w / 2, -20, -d - 2], max: [cx + w / 2, 20, -d] } };
  });
  const ceiling = { min: [-200, 50, -300], max: [200, 55, -150] };
  const boxes = [...patches.map((p) => p.box), ...(shadows ? [ceiling] : [])];
  const doc = scene(id, () => [
    camera(ortho ? {} : { projectionType: 0, fov: FOV, nearPlane: NEAR, farPlane: 2000 }),
    ...patches.map((p, i) => mesh(`Patch${i}`, 'cube', [p.x, 0, -p.d - 1], [(p.box.max[0] - p.box.min[0]) / 100, 0.4, 0.02], [PATCH, PATCH, PATCH], { lit: false })),
    ...(shadows ? [mesh('Ceiling', 'cube', [0, 52.5, -225], [4, 0.05, 1.5], [0.3, 0.3, 0.3], { lit: false })] : []),
    sun(aim, LIGHT_INTENSITY, LIGHT_COLOUR, { meshShadows: shadows, shadowExtent: shadows ? 700 : 0 }),
    volume([{ type: 'heightFog', enabled: true, uniforms: { u_density: density, u_heightFalloff: 0, u_baseHeight: 0, u_inscatter: INSCATTER, u_volumetric: VOLUMETRIC, u_sunExponent: SUN_EXPONENT, u_followSun: 1, u_volumeRange: 3000 },
      colors: { u_fogColor: { r: FOG[0], g: FOG[1], b: FOG[2], a: 1 } } }]),
  ]);
  const cam = doc.entities.find((e) => e.name === 'Camera');
  cam.components[0].data.position = { x: 0, y: 0, z: 0 };
  cam.components[0].data.rotation = { x: 0, y: 0, z: 0, w: 1 };

  const lightLinear = LIGHT_COLOUR.map(srgbDecode), top = Math.max(...lightLinear);
  const tint = lightLinear.map((c) => c / top), fog = FOG.map(srgbDecode);
  const strength = Math.min(Math.max(LIGHT_INTENSITY, 0), 8) * 0.5;
  const visible = (p) => (shadows ? !boxes.some((b) => slab(p, aim.toLight, b)) : true);

  const expect = patches.map((patch, i) => {
    const target = [patch.x, 0, -patch.d], eye = [0, 0, 0];
    let dir, entry, len;
    if (ortho) { dir = [0, 0, -1]; entry = [patch.x, 0, 0]; len = patch.d; }
    else {
      const toP = sub(target, eye);
      len = Math.hypot(...toP); dir = toP.map((v) => v / len); entry = eye;
    }
    const tau = density * len, amount = 1 - Math.exp(-tau);
    const glow = Math.pow(Math.max(dot(dir, aim.toLight), 0), SUN_EXPONENT);
    const k = clamp01(glow * INSCATTER * top * strength) * (1 - VOLUMETRIC);
    const colour = fog.map((f, c) => f + (tint[c] - f) * k);
    const base = colour.map((c) => PATCH + (c - PATCH) * clamp01(amount));
    // The scattered sun: the air's density x the light that reaches it, summed along the ray with the fog already in front of it.
    const N = 1500, ds = len / N;
    let lit = amount;
    if (shadows) {
      lit = 0;
      for (let n = 0; n < N; n++) {
        const sdist = (n + 0.5) * ds, p = [entry[0] + dir[0] * sdist, entry[1] + dir[1] * sdist, entry[2] + dir[2] * sdist];
        if (visible(p)) lit += density * Math.exp(-density * sdist) * ds;
      }
    }
    const add = tint.map((t) => t * lit * phaseHG(dot(dir, aim.toLight)) * INSCATTER * VOLUMETRIC * strength);
    const rgb = base.map((b, c) => b + add[c]);
    // The patch's column, at its middle row; a perspective patch is seen at its own scale.
    const half = ortho ? HALF : patch.d * tanHalf;
    const fx = Math.min(SIZE - 1, Math.floor((patch.x / (2 * half) + 0.5) * SIZE));
    return { x: fx / (SIZE - 1), y: 0.5, rgb: encodeLinear8(rgb.map(clamp01)), tol: shadows ? 8 : 5 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: `Volumetric height fog, ${ortho ? 'orthographic' : 'perspective'}${shadows ? ', a ceiling shadowing part of the ray' : ''}: the sun scattered by the air, closed form` };
}

function volumetricFogBlendAtLowSun(skyAltitude, panorama = 0, authoredFallback = false, skyFollowsSun = true) {
  const suffix = authoredFallback ? (skyFollowsSun ? '-fallback' : '-fallback-authored-sky')
    : skyFollowsSun ? '' : '-authored-sky';
  const id = skyAltitude === undefined ? 'oracle-volumetric-blend-low-sun'
    : `oracle-height-fog-sun-horizon-${panorama ? 'panorama-blend' : skyAltitude}${suffix}`;
  const fov = 12, far = 100000, density = -Math.log(0.82) / far;
  const share = 0.5, intensity = 4, elevation = skyAltitude === undefined ? 6 : -3;
  const aim = sunAim(elevation, 180);
  const fallbackSun = authoredFallback ? { u_followSun: 1, u_sunAzimuth: 180, u_sunElevation: elevation } : {};
  const tanHalf = Math.tan(fov * Math.PI / 360);
  const slopes = [
    { x: 0.2, depth: 1000, value: 0.16 },
    { x: 0.4, depth: far, value: 0.04 },
    { x: 0.6, depth: far, value: 0.16 },
  ];
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, nearPlane: 100, farPlane: 200000 }),
    ...slopes.map(({ x, depth, value }) => {
      const width = depth * tanHalf;
      return mesh(`Slope ${x}`, 'cube', [(2 * x - 1) * width, 0, -depth - 1],
        [0.26 * width / 100, 0.36 * width / 100, 0.02], [value, value, value], { lit: false });
    }),
    ...(authoredFallback ? [] : [sun(aim, intensity, undefined, { meshShadows: false })]),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: share,
      u_volumeRange: 200000, u_temporal: 0,
      ...fallbackSun,
    }, colors: {
      u_fogColor: { r: 0, g: 0, b: 0, a: 1 },
      ...(authoredFallback ? { u_sunColor: { r: 1, g: 1, b: 1, a: 1 } } : {}),
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  if (skyAltitude !== undefined) {
    doc.entities.at(-1).components[1].data.effects.unshift({ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_altitude: skyAltitude, u_followSun: 1, u_clouds: 0, u_moon: 0, u_stars: 0,
      ...(panorama ? { u_panorama: panorama } : {}),
      ...fallbackSun,
      ...(!skyFollowsSun && !authoredFallback ? { u_sunAzimuth: 180, u_sunElevation: elevation } : {}),
      u_followSun: Number(skyFollowsSun),
    } });
  }
  const expect = slopes.map(({ x, depth, value }) => {
    const ray = [(2 * x - 1) * tanHalf, 0, -1];
    const amount = -Math.expm1(-density * depth * Math.hypot(...ray));
    const alignment = dot(norm(ray), aim.toLight);
    const analytic = clamp01(alignment ** SUN_EXPONENT * intensity * 0.5);
    const marched = phaseHG(alignment) * intensity * 0.5;
    // At sea level the sun is fully behind the planet. At 20 km the horizon is about -4.5 degrees.
    const visibility = skyAltitude === 0 ? panorama : 1;
    const direct = ((1 - share) * analytic + share * marched) * visibility;
    const ambient = value * (1 - amount);
    // With no directional light the fog uses its authored sun tint and no marched sunlight.
    const result = ambient + amount * (authoredFallback ? alignment ** SUN_EXPONENT * visibility : direct);
    return { x, y: 0.5, rgb: encodeLinear8([result, result, result]), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect, warm: true,
    about: skyAltitude === undefined ? 'The volumetric share blends the resolved analytic glow and marched sunlight on backlit slopes'
      : authoredFallback ? 'The authored fog sun obeys the sky horizon when there is no directional light'
        : panorama ? 'Height fog fades the horizon obstruction as more of the background is kept'
          : 'The procedural sky horizon determines whether scene sunlight reaches the height fog' };
}

function volumetricFogHorizon(opacity = 1) {
  const id = opacity === 1 ? 'oracle-volumetric-horizon' : 'oracle-volumetric-horizon-opacity';
  // Match the sky ray's length so that weighting by distance alone cannot separate the two.
  const distance = 100000, density = 0.00003, intensity = 0.35;
  const pixelWidth = 2 * HALF / SIZE;
  const pixelCentre = (x) => (x + 0.5 - SIZE / 2) * pixelWidth;
  const black = [0, 0, 0];
  const foregroundDistance = 1000;
  const doc = scene(id, () => [
    camera({ farPlane: 200000 }),
    mesh('Hills', 'cube', [-HALF / 2, 0, -distance - 1], [HALF / 100, 0.8, 0.02], black, { lit: false }),
    ...[190, 195].map((x) => mesh(`Ridge ${x}`, 'cube', [pixelCentre(x), 0, -distance - 1],
      [pixelWidth * 0.8 / 100, 0.8, 0.02], black, { lit: false })),
    mesh('Distant slope', 'cube', [(pixelCentre(200) + pixelCentre(219)) * 0.5, 0, -distance - 1],
      [pixelWidth * 20 / 100, 0.8, 0.02], black, { lit: false }),
    // The half-resolution pass samples odd columns and misses the foreground entirely here.
    mesh('Foreground ridge', 'cube', [pixelCentre(210), 0, -foregroundDistance - 1],
      [pixelWidth * 0.8 / 100, 0.8, 0.02], black, { lit: false }),
    sun(sunAim(0, 180), intensity, undefined, { meshShadows: false }),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1,
        ...(opacity < 1 ? { u_maxOpacity: opacity } : {}),
        u_volumetric: 1, u_followSun: 1, u_volumeRange: distance },
      colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const lit = (1 - Math.exp(-density * distance)) * phaseHG(1) * intensity * 0.5 * opacity;
  const foregroundLit = (1 - Math.exp(-density * foregroundDistance)) * phaseHG(1) * intensity * 0.5 * opacity;
  const expect = [
    ...[100, 127, 190, 195, 209, 211].map((x) => ({ x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8([lit, lit, lit]), tol: 3 })),
    { x: 210 / (SIZE - 1), y: 0.5, rgb: encodeLinear8([foregroundLit, foregroundLit, foregroundLit]), tol: 3 },
    ...[128, 189, 194, 220].map((x) => ({ x: x / (SIZE - 1), y: 0.5, rgb: black, tol: 2 })),
  ];
  return {
    id, doc, colorSpace: 'linear', expect,
    about: opacity === 1 ? 'Volumetric fog preserves pixel-wide ridges against sky and distant surfaces'
      : 'Maximum fog opacity scales volumetric sunlight on distant ridges and the foreground fallback ray',
  };
}

function volumetricLowRoof(underwater = false, shadowStrength = 1) {
  const id = underwater ? `oracle-underwater-low-roof${shadowStrength < 1 ? '-partial' : ''}` : 'oracle-volumetric-low-roof';
  const black = [0, 0, 0];
  const density = 0.004, start = 150, distance = 600;
  const aim = sunAim(20, 180);
  const effect = underwater ? {
    type: 'underwater', enabled: true,
    uniforms: { u_planeD: 10, u_density: 0.002, u_shaftStrength: 1, u_shaftRange: distance,
      u_causticStrength: 0, u_causticSpeed: 0 },
    colors: { u_scatterColor: { r: 0, g: 0, b: 0, a: 1 } },
  } : {
    type: 'heightFog', enabled: true,
    uniforms: { u_density: density, u_heightFalloff: 0, u_startDistance: start,
      u_skyFog: 0, u_inscatter: 1, u_volumetric: 1, u_temporal: 0, u_volumeRange: distance },
    colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
  };
  const doc = scene(id, () => [
    camera(),
    mesh('Backdrop', 'cube', [0, 0, -distance - 1], [2, 0.8, 0.02],
      black, { lit: false, castShadows: false }),
    mesh('Low roof', 'cube', [-50, 2.5, underwater ? -350 : -435],
      [1, 0.01, underwater ? 7.3 : 6.5], black, { lit: false }),
    sun(aim, 1, undefined, { meshShadows: true, shadowExtent: 1800, ...(shadowStrength < 1 ? { shadowStrength } : {}) }),
    volume([effect]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const exposed = -Math.expm1(-density * (distance - start)) * phaseHG(dot([0, 0, -1], aim.toLight)) * 0.5;
  // The exposed underwater sample includes the procedural wave pattern. Its
  // reference is the open ray from before the shadow fix with the waves static.
  const exposedRgb = underwater ? [98, 109, 110] : encodeLinear8([exposed, exposed, exposed]);
  // With the roof taken out of the scene the covered probe itself reads this, a
  // different phase of the static caustic pattern from the opposite side.
  const uncovered = [100, 110, 112];
  const coveredRgb = shadowStrength < 1 ? encodeLinear8(uncovered.map((code) => srgbDecode(code / 255) * (1 - shadowStrength))) : black;
  return { id, doc, colorSpace: 'linear', expect: [
    { x: 0.25, y: 0.5, rgb: coveredRgb, tol: shadowStrength < 1 ? 4 : 2 },
    { x: 0.75, y: 0.5, rgb: exposedRgb, tol: 3 },
  ], about: shadowStrength < 1 ? 'A low roof with partial shadow strength leaves the expected share of the underwater shaft'
    : underwater ? 'A low roof blocks underwater shafts when the light uses a large shadow map extent'
    : 'A low roof still blocks sunlight in fog when the light uses a large shadow map extent' };
}

function underwaterPartialCaustic() {
  const id = 'oracle-underwater-caustic-partial-shadow';
  const floor = 0.12, strength = 0.25;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 30 }),
    mesh('Floor', 'cube', [0, 0, 0], [3, 0.1, 3], [floor, floor, floor], { lit: false, castShadows: false }),
    mesh('Roof', 'cube', [-50, 500, 0], [0.8, 0.02, 1.4], [0, 0, 0], { lit: false }),
    sun(sunAim(90, 180), 2, undefined, { meshShadows: true, shadowExtent: 1600, shadowStrength: strength }),
    volume([{ type: 'underwater', enabled: true, uniforms: {
      u_planeD: 410, u_density: 0, u_shaftStrength: 0, u_causticStrength: 4, u_causticSpeed: 0, u_causticScale: 200000,
    } }]),
  ]);
  // At this scale the pattern is effectively constant across the floor. The numerical
  // reference is the open ray's caustic increment above the floor's unlit colour.
  const open = srgbDecode(202 / 255);
  const shade = floor + (open - floor) * (1 - strength);
  return { id, doc, colorSpace: 'linear', expect: [
    { x: 0.25, y: 0.5, rgb: encodeLinear8([shade, shade, shade]), tol: 4 },
    { x: 0.75, y: 0.5, rgb: [202, 202, 202], tol: 4 },
  ], about: 'A partly shadowed underwater receiver retains the corresponding share of its direct caustic' };
}

const FOG_CUT_DISTANCE = 600, FOG_CUT_DENSITY = 0.004;
const FOG_CUT_SUN = sunAim(0, 180);

function fogCutScene(id) {
  const doc = scene(id, () => [
    camera(),
    mesh('Black backdrop', 'cube', [0, 0, -FOG_CUT_DISTANCE - 1], [2.1, 2.1, 0.02], [0, 0, 0], { lit: false, castShadows: false }),
    sun(FOG_CUT_SUN, 1, undefined, { meshShadows: true, shadowExtent: 1000 }),
    // Keep the shadowed volume path active without occluding any sampled ray.
    mesh('Off-axis shadow caster', 'cube', [0, 140, -200], [0.1, 0.1, 0.1], [0, 0, 0], { lit: false }),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: FOG_CUT_DENSITY, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: 1, u_followSun: 1,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  return doc;
}

function heightFogHemisphere() {
  const id = 'oracle-height-fog-hemisphere';
  const distances = [50, 200, 600], density = 0.004;
  const doc = scene(id, () => [
    camera({ orthoSize: 120 }),
    ...distances.map((distance, i) => mesh('Ridge ' + distance, 'cube', [(i - 1) * 80, 0, -distance - 1],
      [0.8, 2.4, 0.02], [0, 0, 0], { lit: false })),
    ambient(1, [1, 0, 0], { hemisphere: true, groundColor: { r: 0, g: 0, b: 1, a: 1 } }),
    ambient(0.25, [0, 1, 0]),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyLit: 1, u_inscatter: 0, u_volumetric: 0,
    }, colors: { u_fogColor: { r: 1, g: 1, b: 1, a: 1 } } }]),
  ]);
  doc.entities[0].components[0] = transform([0, 0, 0]);
  // Isotropic scattering sees the mean of both poles and all of the flat light.
  const expect = distances.map((distance, i) => ({
    x: (i + 0.5) / 3, y: 0.5, tol: 3,
    rgb: encodeLinear8([0.5, 0.25, 0.5].map(c => c * (1 - Math.exp(-density * distance)))),
  }));
  return { id, doc, colorSpace: 'linear', expect,
    about: 'Sky-lit fog averages the two poles of hemisphere lighting and retains flat ambient light' };
}

function heightFogBeyondVolume() {
  const id = 'oracle-height-fog-beyond-volume';
  const distances = [75, 100, 250, 600];
  const start = 99, range = 100, density = 0.004;
  const doc = scene(id, () => [
    camera(),
    ...distances.map((distance, i) => mesh(`Ridge ${distance}`, 'cube', [-75 + 50 * i, 0, -distance - 1],
      [0.49, 1.6, 0.02], [0, 0, 0], { lit: false, castShadows: false })),
    sun(FOG_CUT_SUN, 1, [1, 0.65, 0.35], { meshShadows: false }),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: 1,
      u_startDistance: start, u_volumeRange: range, u_temporal: 0,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const opacity = distance => -Math.expm1(-density * Math.max(distance - start, 0));
  const expect = distances.map((distance, i) => {
    const marched = opacity(Math.min(distance, range));
    const analytic = opacity(distance) - marched;
    const light = (analytic + marched * phaseHG(1)) * 0.5;
    const rgb = encodeLinear8([1, 0.65, 0.35].map(c => srgbDecode(c) * light));
    return { x: (i + 0.5) / distances.length, y: 0.5, rgb, tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: 'A short volumetric range replaces the analytic sunlight only in the air it marches' };
}

function volumetricFogSunCut(change = 'direction', volumetric = true) {
  const prefix = volumetric ? 'oracle-volumetric-sun' : 'oracle-height-fog-sun';
  const id = change === 'direction' ? `${prefix}-cut` : `${prefix}-${change}-cut`;
  const doc = fogCutScene(id);
  const intensity = change === 'intensity' ? 0.2 : 1;
  const colour = change === 'colour' ? [1, 0.5, 0.25] : change === 'dim-colour' ? [0.4, 0.3, 0.2] : [1, 1, 1];
  if (!volumetric) doc.entities.at(-1).components[1].data.effects[0].uniforms.u_volumetric = 0;
  const phase = volumetric ? phaseHG(change === 'direction' ? -1 : 1) : 1;
  const lit = -Math.expm1(-FOG_CUT_DENSITY * FOG_CUT_DISTANCE) * phase * intensity * 0.5;
  const rgb = encodeLinear8(colour.map(c => srgbDecode(c) * lit));
  const expect = [0.3, 0.5, 0.7].map(x => ({ x, y: 0.5, rgb, tol: 3 }));
  const entity = doc.entities[2].id;
  const warm = { entity, component: 'Transform', key: 'rotation', value: FOG_CUT_SUN.rotation, steps: 16 };
  const edit = change === 'direction' ? { ...warm, value: sunAim(0, 0).rotation }
    : change === 'intensity' ? { entity, component: 'Light', key: 'intensity', value: intensity }
      : { entity, component: 'Light', key: 'color', value: { r: colour[0], g: colour[1], b: colour[2], a: 1 } };
  const setField = [warm, { ...edit, steps: 1 }];
  return { id, doc, colorSpace: 'linear', expect, setField, uniform: true, count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    about: `${volumetric ? 'Volumetric' : 'Analytic'} fog uses the submitted sun ${change} on the first frame` };
}

function volumetricFogShadowToggle(enabled) {
  const id = enabled ? 'oracle-volumetric-sun-shadow-enable' : 'oracle-volumetric-sun-shadow-disable';
  const doc = fogCutScene(id);
  const [view, , light, caster, look] = doc.entities;
  Object.assign(view.components[1].data, { projectionType: 0, fov: 8, farPlane: 2000 });
  light.components[1].data.meshShadows = !enabled;
  const aim = sunAim(enabled ? 0 : 5, 180);
  light.components[0].data.rotation = aim.rotation;
  Object.assign(caster.components[0].data, {
    position: { x: -100, y: 0, z: -700 },
    scale: { x: 2, y: 2, z: 0.1 },
  });
  const effects = look.components[1].data.effects;
  const start = 150;
  effects[0].uniforms.u_startDistance = start;
  if (!enabled) {
    // Clouds keep temporal scattering active even after the surface shadow map is disabled.
    effects[0].uniforms.u_cloudShade = 0.01;
    effects.unshift({ type: 'skyAtmosphere', enabled: true, uniforms: {
      u_clouds: 0, u_cloudShadow: 1, u_cloud2Coverage: 1, u_windSpeed: 0, u_cloudChange: 0,
    } });
  }
  const edit = { entity: light.id, component: 'Light', key: 'meshShadows' };
  const lit = -Math.expm1(-FOG_CUT_DENSITY * (FOG_CUT_DISTANCE - start)) * phaseHG(dot([0, 0, -1], aim.toLight)) * 0.5;
  const clear = encodeLinear8([lit, lit, lit]);
  return { id, doc, colorSpace: 'linear', setField: [
    { ...edit, value: !enabled, steps: 24 }, { ...edit, value: enabled, steps: 1 },
  ], expect: [
    { x: 0.25, y: 0.5, rgb: enabled ? [0, 0, 0] : clear, tol: 3 },
    { x: 0.75, y: 0.5, rgb: clear, tol: 3 },
  ], about: enabled ? 'Enabling sun shadows immediately shadows the fog on the sheltered side of a ridge'
    : 'Disabling sun shadows restores scattered light on the first frame while clouds still shade the fog' };
}

function volumetricFogShadowStrength(before, after) {
  const id = `oracle-volumetric-sun-shadow-strength-${after * 100}`;
  const doc = fogCutScene(id);
  const [view, , light, caster, look] = doc.entities;
  Object.assign(view.components[1].data, { projectionType: 0, fov: 8, farPlane: 2000 });
  light.components[1].data.shadowStrength = before;
  Object.assign(caster.components[0].data, {
    position: { x: -100, y: 0, z: -700 },
    scale: { x: 2, y: 2, z: 0.1 },
  });
  const start = 150;
  look.components[1].data.effects[0].uniforms.u_startDistance = start;
  const edit = { entity: light.id, component: 'Light', key: 'shadowStrength' };
  const lit = -Math.expm1(-FOG_CUT_DENSITY * (FOG_CUT_DISTANCE - start)) * phaseHG(1) * 0.5;
  const probeAt = (x, value) => ({ x, y: 0.5, rgb: encodeLinear8([value, value, value]), tol: 3 });
  return { id, doc, colorSpace: 'linear', setField: [
    { ...edit, value: before, steps: 24 }, { ...edit, value: after, steps: 1 },
  ], expect: [probeAt(0.25, lit * (1 - after)), probeAt(0.75, lit)],
  about: 'A strength change updates fog under the sun shadow on the first frame' };
}

function volumetricFogCameraCut({ enterShadow = false, advance = false, surface = false, ortho = false, moveCaster = false } = {}) {
  const view = surface ? 'surface' : 'sky';
  const motion = advance ? (ortho ? 'ortho-advance' : 'advance') : (enterShadow ? 'enter-shadow' : 'leave-shadow');
  const id = `oracle-volumetric-${view}-${moveCaster ? 'caster' : 'camera'}-${motion}`;
  const density = 0.003, range = 300, intensity = 0.8, elevation = 25;
  const before = enterShadow ? 100 : -100;
  const doc = scene(id, () => [
    camera({ ...(ortho ? {} : { projectionType: 0, fov: 4 }), farPlane: surface ? 20000 : 1000 }),
    sun(sunAim(elevation, 180), intensity, undefined, { meshShadows: true, shadowExtent: 1000 }),
    mesh('Overhanging ridge', 'cube', [moveCaster && enterShadow ? 100 : -100, 35, -240], [2, 0.025, 5], [0, 0, 0], { lit: false }),
    ...(advance || moveCaster ? [mesh('Off-axis shadow caster', 'cube', [260, 150, -600], [0.1, 0.1, 0.1], [0, 0, 0], { lit: false })] : []),
    ...(surface ? [mesh('Distant slope', 'cube', [0, 0, -10000.5], [16, 16, 0.01], [0, 0, 0],
      { lit: false, castShadows: false })] : []),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: surface ? 0 : 1, u_inscatter: 1, u_volumetric: 1,
      u_volumeRange: range, u_temporal: 1,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
  ]);
  const cameraEntity = doc.entities[0];
  const start = { x: moveCaster ? -100 : before, y: 0, z: 0 };
  const end = advance ? { ...start, z: -520 } : { ...start, x: -before };
  Object.assign(cameraEntity.components[0].data, { position: start, rotation: { x: 0, y: 0, z: 0, w: 1 } });
  const caster = doc.entities[2];
  const casterStart = caster.components[0].data.position;
  const edit = { entity: moveCaster ? caster.id : cameraEntity.id, component: 'Transform', key: 'position' };
  const alignment = Math.cos(elevation * Math.PI / 180);
  const marched = -Math.expm1(-density * range);
  const full = -Math.expm1(-density * (surface ? 10000 : 100000));
  const analytic = (full - marched) * alignment ** SUN_EXPONENT;
  const direct = enterShadow ? 0 : marched * phaseHG(alignment);
  const lit = (analytic + direct) * intensity * 0.5;
  const rgb = encodeLinear8([lit, lit, lit]);
  return { id, doc, colorSpace: 'linear', warm: true, uniform: enterShadow,
    setField: [
      { ...edit, value: moveCaster ? casterStart : start, steps: 24 },
      { ...edit, value: moveCaster ? { ...casterStart, x: -casterStart.x } : end, steps: 1 },
    ],
    expect: [0.35, 0.5, 0.65].map(x => ({ x, y: 0.5, rgb, tol: 3 })),
    // The distant glow still varies with view-ray angle across the perspective frame.
    ...(enterShadow ? { count: [{ rgb, tol: 7, atLeast: SIZE * SIZE }] } : {}),
    about: moveCaster ? 'Moving a shadow caster updates the fog while the camera and scene depth stay fixed'
      : surface ? 'Fog in front of a distant slope follows the changed path through nearby shadows'
      : 'Sky fog measures the current shadowed path when the camera moves without turning' };
}

function volumetricFogPartialShadowReveal() {
  const id = 'oracle-volumetric-partial-shadow-reveal';
  const density = 0.003, range = 300, intensity = 1.8, elevation = 25;
  const casterY = 25, casterZ = -130, halfHeight = 1, halfDepth = 47.5;
  const black = [0, 0, 0];
  const doc = scene(id, () => [
    camera({ orthoSize: 20, farPlane: 1000 }),
    sun(sunAim(elevation, 180), intensity, undefined, { meshShadows: true, shadowExtent: 1000 }),
    mesh('Overhanging ridge', 'cube', [-100, casterY, casterZ], [2, halfHeight / 50, halfDepth / 50], black, { lit: false }),
    mesh('Off-axis shadow caster', 'cube', [260, 150, -600], [0.1, 0.1, 0.1], black, { lit: false }),
    mesh('Distant slope', 'cube', [0, 0, -500.5], [4, 4, 0.01], black, { lit: false, castShadows: false }),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: 1,
      u_volumeRange: range, u_temporal: 1,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const caster = doc.entities[2];
  const start = caster.components[0].data.position;
  const edit = { entity: caster.id, component: 'Transform', key: 'position' };
  const elevationRad = elevation * Math.PI / 180;
  const alignment = Math.cos(elevationRad);
  const shadowStart = -casterZ - halfDepth - (casterY + halfHeight) / Math.tan(elevationRad);
  const shadowEnd = -casterZ + halfDepth - (casterY - halfHeight) / Math.tan(elevationRad);
  const shadow = Math.exp(-density * shadowStart) - Math.exp(-density * shadowEnd);
  const marched = -Math.expm1(-density * range);
  const tail = (Math.exp(-density * range) - Math.exp(-density * 500)) * alignment ** SUN_EXPONENT;
  const fog = (shadowed) => intensity * 0.5 * (tail + (marched - shadowed) * phaseHG(alignment));
  const probe = (x, light, tol) => ({ x, y: 0.5, rgb: encodeLinear8([light, light, light]), tol });
  return { id, doc, colorSpace: 'linear', quality: { mode: 'off', asyncShaderCompile: false }, warm: true,
    setField: [{ ...edit, value: start, steps: 24 }, { ...edit, value: { ...start, x: 100 }, steps: 1 }],
    expect: [probe(0.25, fog(0), 3), probe(0.75, fog(shadow), 6)],
    about: 'Fog follows a moving partial shadow on the first frame' };
}

function volumetricFogGrazingSunChange() {
  const id = 'oracle-volumetric-grazing-sun-change';
  const density = 0.004, range = 320, intensity = 0.75;
  const before = sunAim(11, 180), after = sunAim(7, 180);
  const doc = scene(id, () => [
    camera({ orthoSize: 50, farPlane: 1000 }),
    sun(before, intensity, [1, 0.85, 0.65], { meshShadows: true, shadowExtent: 800 }),
    mesh('Overhanging ridge', 'cube', [-55, 20, -218], [1.1, 0.012, 0.85], [0.02, 0.04, 0.09], { lit: false }),
    mesh('Distant slope', 'cube', [0, 0, -450.5], [2, 0.8, 0.01], [0.04, 0.09, 0.16],
      { lit: false, castShadows: false }),
    mesh('Distant crest', 'cube', [-26, 26, -440.5], [0.53, 0.2, 0.01], [0.06, 0.12, 0.2],
      { lit: false, castShadows: false }),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: 1,
      u_volumeRange: range, u_temporal: 1,
    }, colors: { u_fogColor: { r: 0.08, g: 0.1, b: 0.14, a: 1 } } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const edit = { entity: doc.entities[1].id, component: 'Transform', key: 'rotation' };
  return { id, doc, colorSpace: 'linear', quality: { mode: 'off', asyncShaderCompile: false }, warm: true,
    setField: [{ ...edit, value: before.rotation, steps: 32 }, { ...edit, value: after.rotation, steps: 1 }],
    expect: [
      // The shorter lit segment darkens the new shadow, while the old shadow
      // farther down the ridge clears on the same frame.
      { x: 64 / 255, y: 128 / 255, rgb: [150, 131, 109], tol: 5 },
      { x: 64 / 255, y: 155 / 255, rgb: [185, 160, 129], tol: 5 },
      { x: 192 / 255, y: 128 / 255, rgb: [194, 167, 135], tol: 3 },
    ], about: 'A low sun changes the fog shadow on distant geometry on the first frame' };
}

function volumetricFogMediumCut(change) {
  const id = `oracle-volumetric-medium-${change}-cut`;
  const doc = fogCutScene(id);
  const entity = doc.entities.find(e => e.components.some(c => c.type === 'PostProcessVolume'));
  const original = entity.components.find(c => c.type === 'PostProcessVolume').data.effects[0].uniforms;
  const density = change === 'density' ? 0.0008 : FOG_CUT_DENSITY;
  const start = change === 'start' ? 450 : 0;
  const updated = { ...original, u_density: density, u_startDistance: start };
  const write = { entity: entity.id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  const setField = [{ ...write, value: original, steps: 16 }, { ...write, value: updated, steps: 1 }];
  const lit = -Math.expm1(-density * (FOG_CUT_DISTANCE - start)) * phaseHG(1) * 0.5;
  const rgb = encodeLinear8([lit, lit, lit]);
  const expect = [0.3, 0.5, 0.7].map(x => ({ x, y: 0.5, rgb, tol: 3 }));
  return { id, doc, colorSpace: 'linear', expect, setField, uniform: true, count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    about: `Volumetric fog uses its updated medium ${change} on the first frame` };
}

function orthographicSkyFogHistory() {
  const id = 'oracle-volumetric-orthographic-sky-history';
  const density = 0.003, range = 600, elevation = 25, intensity = 1.8;
  const sunlight = [1, 0.9, 0.75];
  const doc = scene(id, () => [
    camera({ orthoSize: 20 }),
    sun(sunAim(elevation, 180), intensity, sunlight, { meshShadows: true, shadowExtent: 1000 }),
    mesh('Overhanging ridge', 'cube', [-100, 28, -85], [2, 0.04, 0.49], [0.06, 0.09, 0.12], { lit: false }),
    mesh('Distant slope', 'cube', [0, -25, -260], [0.4, 0.27, 0.03], [0.04, 0.13, 0.18], { lit: false, castShadows: false }),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: 1, u_inscatter: 1, u_volumetric: 1,
      u_volumeRange: range, u_fogSkyDistance: range, u_fogSteps: 8, u_temporal: 1,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const full = -Math.expm1(-density * range);
  const sunAngle = elevation * Math.PI / 180;
  const shadow = (y) => {
    const height = (0.5 - y) * 40;
    const before = Math.max(0, 60.5 - (30 - height) / Math.tan(sunAngle));
    const after = Math.max(0, 109.5 - (26 - height) / Math.tan(sunAngle));
    return Math.exp(-density * before) - Math.exp(-density * after);
  };
  const probe = (x, y, blocked) => {
    const alignment = Math.cos(sunAngle);
    const tail = Math.exp(-density * range) - Math.exp(-density * 100000);
    const lit = (full - (blocked ? shadow(y) : 0)) * phaseHG(alignment);
    const light = (lit + tail * alignment ** SUN_EXPONENT) * intensity * 0.5;
    return { x, y, rgb: encodeLinear8(sunlight.map(tint => light * srgbDecode(tint))), tol: 8 };
  };
  return { id, doc, colorSpace: 'linear', warm: true, steps: 72,
    quality: { mode: 'off', asyncShaderCompile: false },
    expect: [0.16, 0.25, 0.34, 0.44].flatMap(y => [0.12, 0.25, 0.38, 0.72].map(x => probe(x, y, x < 0.5))),
    // Across one row the rays spend the same distance in shadow. Residual noise should stay below this tolerance.
    twins: { pairs: [0.16, 0.25, 0.34, 0.44].map(y => [0.12, y, 0.25, y]), tol: 5 },
    about: 'Orthographic sky haze converges around a partially shadowed ray without blurring into the lit half of the view' };
}

function volumetricFogRidgeDepth(shadows = false) {
  const id = shadows ? 'oracle-volumetric-shadow-ridge-depth' : 'oracle-volumetric-ridge-depth';
  const near = 750, far = 900, density = 0.001, intensity = 0.8;
  const pixelWidth = 2 * HALF / SIZE;
  const pixelCentre = (x) => (x + 0.5 - SIZE / 2) * pixelWidth;
  const black = [0, 0, 0];
  const surface = shadows ? { lit: false, castShadows: false } : { lit: false };
  const doc = scene(id, () => [
    camera(),
    mesh('Distant slope', 'cube', [0, 0, -far - 1], [2.1, 1, 0.02], black, surface),
    mesh('Thin ridge', 'cube', [pixelCentre(128), 0, -near - 1], [0.8 * pixelWidth / 100, 1, 0.02], black, surface),
    mesh('Wide ridge', 'cube', [pixelCentre(191), 0, -near - 1], [12 * pixelWidth / 100, 1, 0.02], black, surface),
    sun(sunAim(0, 180), intensity, undefined, shadows ? { meshShadows: true, shadowExtent: 1000 } : { meshShadows: false }),
    // Shadow the left edge of the slope while the two ridge probes remain in direct light.
    ...(shadows ? [mesh('Caster', 'cube', [-70, 0, -950], [0.5, 1, 0.2], black, { lit: false })] : []),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: 1, u_followSun: 1,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const expect = [[127, far], [128, near], [129, far], [191, near]].map(([x, distance]) => {
    const lit = -Math.expm1(-density * distance) * phaseHG(1) * intensity * 0.5;
    return { x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8([lit, lit, lit]), tol: 2 };
  });
  if (shadows) expect.push({ x: 32 / (SIZE - 1), y: 0.5, rgb: black, tol: 3 });
  return { id, doc, colorSpace: 'linear', expect, about: shadows
    ? 'A narrow ridge retains its depth against a nearby slope when the shadow atlas is active'
    : 'A thin and a wide ridge at the same depth receive the same unoccluded fog light' };
}

function volumetricFogBeyondRidge() {
  const id = 'oracle-volumetric-shared-horizon-rays';
  const half = 20, near = 4, far = 500, range = 140, density = 0.035, elevation = 25, intensity = 1.8;
  const pixelWidth = 2 * half / SIZE;
  const ridge = (name, x, distance) => mesh(name, 'cube',
    [(x + 0.5 - SIZE / 2) * pixelWidth, 0, -distance - 0.5],
    [0.8 * pixelWidth / 100, 0.4, 0.01], [0, 0, 0], { lit: false, castShadows: false });
  const doc = scene(id, () => [
    camera({ orthoSize: half }),
    ridge('Distant one-pixel ridge', 128, far),
    ridge('Nearby one-pixel ridge', 176, near),
    sun(sunAim(elevation, 180), intensity, undefined, { meshShadows: true, shadowExtent: 200 }),
    mesh('Narrow overhanging caster', 'cube', [0, 24.5, -66],
      [1, 0.006, 0.08], [0, 0, 0], { lit: false }),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_density: density, u_heightFalloff: 0, u_skyFog: 1, u_inscatter: 1, u_volumetric: 1,
      u_volumeRange: range, u_temporal: 1,
    }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
  ]);
  doc.entities[0].components[0] = transform([0, 0, 0], { x: 0, y: 0, z: 0, w: 1 });
  const alignment = Math.cos(elevation * Math.PI / 180);
  const nearFog = -Math.expm1(-near * density) * phaseHG(alignment) * intensity * 0.5;
  const x = pixel => pixel / (SIZE - 1);
  return { id, doc, colorSpace: 'linear', steps: 72, quality: { mode: 'off', asyncShaderCompile: false },
    expect: [0.48, 0.5, 0.52].map(y => ({ x: x(176), y, rgb: encodeLinear8([nearFog, nearFog, nearFog]), tol: 4 })),
    twins: { pairs: [0.43, 0.48, 0.5, 0.52, 0.57].map(y => [x(128), y, x(127), y]), tol: 5 },
    about: 'A ridge beyond the marched fog volume shares the sky rays while nearby terrain stops its own rays' };
}

function volumetricFogStartEdge() {
  const id = 'oracle-volumetric-start-edge';
  const near = 490, far = 550, start = 500, density = 0.02, intensity = 0.35;
  const pixelWidth = 2 * HALF / SIZE;
  const center = x => (x + 0.5 - SIZE / 2) * pixelWidth;
  const black = [0, 0, 0];
  const patch = (name, first, last, distance) => mesh(name, 'cube',
    [(center(first) + center(last)) * 0.5, 0, -distance - 1],
    [(last - first + 1) * pixelWidth / 100, 0.8, 0.02], black, { lit: false, castShadows: false });
  const doc = scene(id, () => [
    camera(),
    patch('Distant slope', 60, 239, far),
    patch('Left foreground', 190, 209, near),
    patch('Right foreground', 211, 239, near),
    sun(sunAim(0, 180), intensity, undefined, { meshShadows: true, shadowExtent: 1000 }),
    mesh('Off-axis shadow caster', 'cube', [0, 140, -200], [0.1, 0.1, 0.1], black, { lit: false }),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_startDistance: start, u_skyFog: 0, u_inscatter: 1,
        u_volumetric: 1, u_followSun: 1, u_volumeRange: 1000, u_temporal: 0 },
      colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const lit = -Math.expm1(-density * (far - start)) * phaseHG(1) * intensity * 0.5;
  const rgb = encodeLinear8([lit, lit, lit]);
  // The reduced-resolution pass sees the foreground on either side of column 210, but misses the column itself.
  const expect = [
    ...[100, 210].map(x => ({ x: x / (SIZE - 1), y: 0.5, rgb, tol: 3 })),
    ...[209, 211].map(x => ({ x: x / (SIZE - 1), y: 0.5, rgb: black, tol: 2 })),
  ];
  return { id, doc, colorSpace: 'linear', expect, about: 'Foreground before the fog starts cannot hide fog on a distant slope in a one-pixel gap' };
}

function volumetricFogQuantizedFarEdge() {
  const id = 'oracle-volumetric-quantized-far-edge';
  const near = 40, far = 400, density = 0.002, brightness = 0.35;
  const pixelScale = 2 * Math.tan(FOV * Math.PI / 360) / SIZE;
  const black = [0, 0, 0];
  const panel = (name, first, last, distance) => {
    const pixelWidth = pixelScale * distance;
    const x = ((first + last + 1 - SIZE) * pixelWidth) / 2;
    return mesh(name, 'cube', [x, 0, -distance - 0.5],
      [(last - first + 1) * pixelWidth / 100, 8, 0.01], black, { lit: false, castShadows: false });
  };
  const doc = scene(id, () => [
    camera({ projectionType: 0, nearPlane: 0.00005, farPlane: 1e6, fov: FOV }),
    panel('Distant slope', 25, 220, far),
    panel('Left foreground', 115, 127, near),
    panel('Right foreground', 129, 140, near),
    sun(sunAim(0, 180), brightness, undefined, { meshShadows: true, shadowExtent: 2000 }),
    mesh('Off-axis shadow caster', 'cube', [0, 140, -200], [0.1, 0.1, 0.1], black, { lit: false }),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_volumetric: 1, u_inscatter: 1,
        u_skyFog: 0, u_temporal: 0 },
      colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const nearLight = -Math.expm1(-density * near) * phaseHG(1) * brightness * 0.5;
  const x = i => i / (SIZE - 1);
  // Raw depth quantization can move the reconstructed slope. Compare the gap
  // with the same surface in the open, where half-resolution taps see it.
  return {
    id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 8,
    expect: [
      { x: x(127), y: 0.5, rgb: encodeLinear8([nearLight, nearLight, nearLight]), tol: 4 },
      { x: x(151), y: 0.5, rgb: [115, 115, 115], tol: 32 },
    ],
    twins: { pairs: [[x(128), 0.5, x(151), 0.5]], tol: 3 },
  };
}

function volumetricFogStartHistory({ closeSurfaces = false, perspective = false } = {}) {
  const id = closeSurfaces ? `oracle-volumetric-close-surface-history${perspective ? '-perspective' : ''}` : 'oracle-volumetric-start-history';
  const near = 490, far = 530, start = closeSurfaces ? 450 : 500, density = 0.02, intensity = 0.35;
  const fov = 15, nearPlane = 1;
  const black = [0, 0, 0];
  const doc = scene(id, () => [
    camera(perspective ? { projectionType: 0, fov, nearPlane } : {}),
    mesh('Distant slope', 'cube', [0, 0, -far - 1], [2, 2, 0.02], black, { lit: false, castShadows: false }),
    mesh('Moving foreground', 'cube', [0, 0, -near - 1], [0.8, 2, 0.02], black, { lit: false, castShadows: false }),
    sun(sunAim(0, 180), intensity, undefined, { meshShadows: true, shadowExtent: 1000 }),
    mesh('Off-axis shadow caster', 'cube', [0, 140, -200], [0.1, 0.1, 0.1], black, { lit: false }),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_startDistance: start, u_skyFog: 0, u_inscatter: 1,
        u_volumetric: 1, u_followSun: 1, u_volumeRange: 1000, u_temporal: 1 },
      colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const outer = perspective ? 0.1 : 0.2;
  const expect = [outer, 0.45, 0.5, 0.55, 1 - outer].map(x => {
    const slope = perspective ? (2 * x - 1) * Math.tan(fov * Math.PI / 360) : 0;
    const rayScale = Math.hypot(1, slope);
    const len = far * rayScale;
    const lit = -Math.expm1(-density * (len - start)) * phaseHG(1 / rayScale) * intensity * 0.5;
    return { x, y: 0.5, rgb: encodeLinear8([lit, lit, lit]), tol: 3 };
  });
  const setField = { entity: doc.entities[2].id, component: 'Transform', key: 'position.x', value: 300, steps: 1 };
  // After the move, parallel orthographic rays see only the uniform distant slope. A perspective view sees it too, its longer
  // corner rays a few levels from the centre: a frame that close to one colour is declared, not left to read as a bare clear.
  const uniformFrame = { uniform: true, count: [{ rgb: expect[2].rgb, tol: perspective ? 7 : 3, atLeast: SIZE * SIZE }] };
  return { id, doc, colorSpace: 'linear', expect, setField, ...uniformFrame, about: closeSurfaces
    ? 'Nearby foreground and background surfaces keep separate fog history'
    : 'An uncovered distant surface receives fog on the first frame after a foreground object moves away' };
}

function planetFogNearSurface(inward = false) {
  const id = `oracle-height-fog-planet-near-surface${inward ? '-inward' : ''}`;
  const radius = 100000000, distance = 4, density = 0.05, falloff = 0.1;
  const altitude = inward ? 16 : 0, start = inward ? 1 : 0;
  const doc = scene(id, () => [
    camera({ orthoSize: 1, farPlane: 30 }),
    mesh('Nearby black surface', 'cube', [0, 0, -distance - 1], [0.04, 0.04, 0.02], [0, 0, 0], { lit: false }),
    volume([{ type: 'heightFog', enabled: true, uniforms: {
      u_planetRadius: radius, u_planetZ: inward ? -(radius + altitude) : radius,
      u_startDistance: start, u_density: density, u_heightFalloff: falloff, u_skyFog: 0, u_inscatter: 0,
    }, colors: { u_fogColor: { r: 1, g: 1, b: 1, a: 1 } } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  // All sampled rays are almost exactly radial, so altitude changes at the rate of one unit per unit travelled.
  const lowerAltitude = inward ? altitude - distance : altitude + start;
  const tau = density * Math.exp(-falloff * lowerAltitude) * -Math.expm1(-falloff * (distance - start)) / falloff;
  const grey = -Math.expm1(-tau);
  const rgb = encodeLinear8([grey, grey, grey]);
  const expect = [0.25, 0.5, 0.75].map(x => ({ x, y: 0.5, rgb, tol: 2 }));
  return { id, doc, colorSpace: 'linear', expect, uniform: true, count: [{ rgb, tol: 2, atLeast: SIZE * SIZE }],
    about: 'A short ray above a large planet still integrates the nearby haze' };
}

function planetFogTangentHeight(volumetric, { yaw = 0, translated = false, rebaseAxis, oblique = false, cameraRig = false } = {}) {
  const suffix = cameraRig ? '-camera-rig' : oblique ? '-oblique' : rebaseAxis ? `-rebase-${rebaseAxis}` : yaw ? '-turned' : translated ? '-translated' : '';
  const id = `oracle-${volumetric ? 'volumetric' : 'height'}-fog-planet-tangent-height${suffix}`;
  const radius = translated ? 99999971.25 : 100000000;
  const centerY = translated ? -99999975.5 : 0;
  const obliqueAnchor = 70710680;
  const altitude = cameraRig ? 11.25 : 8;
  const eyeY = centerY + radius + altitude, distance = 64, skyDistance = 90;
  const halfHeight = 6, density = 0.012, falloff = 0.095, intensity = 0.35, skyHaze = 0.8;
  const fog = volumetric ? 0 : 1;
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: halfHeight, nearPlane: 0.1, farPlane: 150, clearFlags: 3 });
    eye.components[0] = transform([0, eyeY, 0]);
    const ancestors = [];
    if (cameraRig) {
      // Both translations fit in their respective local floats. Their composed sum does not.
      const turn = axisAngle([0, 0, 1], 180);
      const rig = entity('Remote camera rig', [transform([0, radius + 8, 0], turn, [1, 0.5, 1])]);
      const folder = entity('Camera group', []);
      rig.children = [folder.id];
      folder.parent = rig.id;
      folder.children = [eye.id];
      eye.parent = folder.id;
      eye.components[0] = transform([0, -6.5, 0], turn);
      ancestors.push(rig, folder);
    }
    return [eye,
      ...ancestors,
      mesh('Distant ridge', 'cube', [-3, eyeY, -distance - 1], [0.06, cameraRig ? 0.35 : 0.13, 0.02], [0, 0, 0], { lit: false }),
      ...(volumetric ? [sun(sunAim(0, 180), intensity, undefined, { meshShadows: false })] : []),
      volume([{ type: 'heightFog', enabled: true, uniforms: {
        u_planetRadius: radius, ...(translated ? { u_planetY: centerY } : {}),
        ...(oblique ? { u_planetX: -obliqueAnchor, u_planetY: -obliqueAnchor } : {}),
        u_density: density, u_heightFalloff: falloff, u_skyFog: skyHaze, u_skyFogDistance: skyDistance,
        u_followSun: 1, u_inscatter: volumetric ? 1 : 0, u_volumetric: volumetric ? 1 : 0,
        u_volumeRange: 100, u_temporal: 0,
      }, colors: { u_fogColor: { r: fog, g: fog, b: fog, a: 1 } } }]),
    ];
  });
  if (yaw || rebaseAxis || oblique) {
    const turn = oblique ? axisAngle([0, 0, 1], -45)
      : rebaseAxis === 'x' ? axisAngle([0, 0, 1], -90)
      : rebaseAxis === 'z' ? axisAngle([1, 0, 0], 90) : axisAngle([0, 1, 0], yaw);
    for (const item of doc.entities) {
      const t = item.components.find(c => c.type === 'Transform').data;
      const [x, y, z] = rotate(turn, [t.position.x, t.position.y, t.position.z]);
      // Keep the local camera near zero while placing the planet on an oblique anchor.
      t.position = oblique ? { x: x - obliqueAnchor, y: y - obliqueAnchor, z } : { x, y, z };
      t.rotation = mulQ(turn, t.rotation ?? { x: 0, y: 0, z: 0, w: 1 });
    }
  }
  const expect = [24, 64, 104, 152, 192, 232].flatMap(y => {
    // Over this short tangent, curvature changes height by less than 0.0001 units.
    const height = altitude + halfHeight * (1 - (2 * y + 1) / SIZE);
    return [[0.25, distance, 1], [0.75, skyDistance, skyHaze]].map(([x, len, weight]) => {
      const tau = density * Math.exp(-falloff * height) * len;
      const shade = -Math.expm1(-tau) * weight * (volumetric ? phaseHG(1) * intensity * 0.5 : 1);
      return { x, y: y / (SIZE - 1), rgb: encodeLinear8([shade, shade, shade]), tol: 3 };
    });
  });
  // In the single-axis rebase tests the grid coordinate rounds three units away.
  return { id, doc, colorSpace: 'linear', originStep: rebaseAxis ? radius + 5 : 128, warm: true, expect,
    about: 'Fog on both sides of a planetary skyline preserves smooth altitude changes smaller than one radius-scale float step' };
}

function planetFogTangent({ volumetric = false, steep = false, shadowed = false } = {}) {
  const id = 'oracle-volumetric-planet-tangent' + (shadowed ? '-steep-shadow' : steep ? '-steep-light' : volumetric ? '-light' : '');
  const radius = 2000, closest = 1000, distance = steep ? 30000 : 2000, altitude = 2;
  const density = 0.00065, falloff = steep ? 0.1 : 0.035, half = 8, skyFog = 0.6, intensity = steep ? 0.6 : 0.35;
  const doc = scene(id, () => [
    camera({ orthoSize: half, farPlane: steep ? 36000 : 6000 }),
    mesh('Far slope', 'cube', [-4.5, altitude, -distance - 1], [0.07, 0.2, 0.02], [0, 0, 0], { lit: false }),
    ...(volumetric ? [sun(sunAim(shadowed ? 15 : 0, 180), intensity, undefined,
      { meshShadows: false })] : []),
    volume([...(shadowed ? [{
      type: 'skyAtmosphere', enabled: true, uniforms: { u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_cloudShadow: 1, u_cloud2Coverage: 1,
        u_cloud2Base: 6, u_cloud2Thickness: 8, u_cloud2Scale: 0.1, u_windSpeed: 0, u_cloudChange: 0 },
    }] : []), {
      type: 'heightFog', enabled: true,
      uniforms: { u_planetRadius: radius, u_planetY: -radius, u_planetZ: -closest, u_density: density,
        u_heightFalloff: falloff, u_skyFog: skyFog, u_inscatter: volumetric ? 1 : 0, u_volumetric: volumetric ? 1 : 0,
        ...(volumetric ? { u_volumeRange: distance, u_temporal: 0 } : {}), ...(shadowed ? { u_cloudShade: 1 } : {}) },
      colors: { u_fogColor: { r: 1, g: 1, b: 1, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: altitude, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const pixelCenter = value => ((Math.round(value * (SIZE - 1)) + 0.5) / SIZE * 2 - 1) * half;
  const expect = [[0.25, distance, 1], [0.75, 100000, skyFog]].flatMap(([x, len, opacity]) => [0.15, 0.5, 0.85].map(y => {
    const across = pixelCenter(x), height = radius + altitude - pixelCenter(y);
    const count = 100000, step = len / count;
    let tau = 0;
    let litOpacity = 0;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) * step;
      const h = Math.hypot(across, height, closest - t) - radius;
      const segment = density * Math.exp(Math.max(-60, -Math.max(h, 0) * falloff)) * step;
      tau += segment;
      // The horizontal sun shines along the view ray. On a ray passing inside the sphere's outline,
      // only air past the centre plane receives sunlight.
      if (volumetric && (i + 1) * step <= distance && (t >= closest || Math.hypot(across, height) >= radius)) {
        litOpacity += Math.exp(-tau + segment) * -Math.expm1(-segment);
      }
    }
    // In the shadowed case the thick upper cloud blocks sunlight through the dense part of the ray.
    const scatter = volumetric && !shadowed ? litOpacity * phaseHG(1) * intensity * 0.5 : 0;
    const light = (-Math.expm1(-tau) + scatter) * opacity;
    return { x, y, rgb: encodeLinear8([light, light, light]), tol: 3 };
  }));
  return { id, doc, colorSpace: 'linear', expect, about: 'A ray skimming a small planet crosses its dense fog before reaching a distant slope or the sky' };
}

function planetFogSunShadow(volumetric) {
  const id = `oracle-${volumetric ? 'volumetric' : 'height'}-fog-planet-sun-shadow`;
  const radius = 1000, centerZ = -1600, half = 80, cameraY = -18, distance = 1000;
  const density = 0.0014, aim = sunAim(0, 165), peak = 1.6;
  const value = [0.036, 0.07, 0.1];
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: half, farPlane: 5000 });
    Object.assign(eye.components[0].data, {
      position: { x: 0, y: cameraY, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
    });
    return [eye, sun(aim, peak * 2, [1, 0.85, 0.62], { meshShadows: false }),
      mesh('Distant slope', 'cube', [0, cameraY, -distance - 1], [1.8, 1.8, 0.02], value, { lit: false }),
      mesh('Near ridge', 'sphere', [-62, -88, -350], [0.9, 0.7, 0.12], [0.085, 0.14, 0.11], { lit: false }),
      mesh('Middle ridge', 'sphere', [-52, -89, -650], [0.62, 0.88, 0.12], [0.17, 0.21, 0.24], { lit: false }),
      mesh('Far ridge', 'sphere', [69, -98, -880], [0.24, 0.57, 0.1], [0.12, 0.2, 0.21], { lit: false }),
      volume([{ type: 'heightFog', enabled: true, uniforms: {
        u_planetRadius: radius, u_planetY: -radius, u_planetZ: centerZ, u_density: density, u_heightFalloff: 0,
        u_skyFog: 0, u_inscatter: 1, u_volumetric: volumetric ? 0.7 : 0,
        u_volumeRange: 780, u_temporal: 0,
      }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }])];
  });
  const lit = len => -Math.expm1(-density * len);
  const H = dot(aim.toLight, [0, 0, -1]);
  const expect = [[128, 55], [128, 133], [128, 178], [128, 230], [209, 200]].map(([x, y]) => {
    const xy = pixel => ((pixel + 0.5) / SIZE * 2 - 1) * half;
    const height = radius + cameraY - xy(y);
    const chord = Math.sqrt(Math.max(0, radius ** 2 - height ** 2));
    // The parallel view ray enters the sun's shadow cylinder before any possible exit.
    const sunlit = height >= radius ? distance : Math.max(0, Math.min(distance,
      -centerZ + (xy(x) * H - chord) / aim.toLight[0]));
    const marched = volumetric ? 0.7 * lit(Math.min(780, sunlit)) : 0;
    const light = (lit(sunlit) - marched) * clamp01(peak * H ** SUN_EXPONENT) + marched * peak * phaseHG(H);
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), tol: 4,
      rgb: encodeLinear8(value.map((v, i) => v * Math.exp(-density * distance) + light * srgbDecode([1, 0.85, 0.62][i]))) };
  });
  return { id, doc, colorSpace: 'linear', expect, warm: true,
    about: 'Planet shadows limit direct fog light to the sunlit air in front of a distant slope' };
}

function planetFogSunShadowGrazing(volumetric) {
  const id = `oracle-${volumetric ? 'volumetric' : 'height'}-fog-planet-grazing-shadow`;
  const radius = 100000000, eyeZ = 40000, distance = 10000, half = 4;
  const density = 0.000065, peak = 0.7, volumeLight = volumetric ? 0.7 : 0;
  const tint = [0.06, 0.11, 0.16];
  const aim = sunAim(-0.003, 165);
  const [sx, sy, sz] = aim.toLight;
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: half, nearPlane: 0.1, farPlane: 25000, clearFlags: 3 });
    eye.components[0] = transform([0, radius, eyeZ]);
    return [eye,
      mesh('Distant slope', 'cube', [0, radius, eyeZ - distance - 1], [0.12, 0.12, 0.02], tint, { lit: false }),
      sun(aim, peak * 2, undefined, { meshShadows: false }),
      volume([{ type: 'heightFog', enabled: true, uniforms: {
        u_planetRadius: radius, u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1,
        u_volumetric: volumeLight, u_volumeRange: distance, u_temporal: 0,
      }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
    ];
  });
  const speed = Math.hypot(sx, sy);
  const transmission = Math.exp(-density * distance);
  const screen = pixel => ((pixel + 0.5) / SIZE * 2 - 1) * half;
  const expect = [40, 62, 75, 84, 97, 127, 174, 215].map(y => {
    const x = 127, height = radius - screen(y), across = screen(x);
    const offset = Math.abs((across * sy - height * sx) / speed);
    let lit = 1 - transmission;
    if (offset < radius) {
      const chord = Math.sqrt((radius - offset) * (radius + offset));
      const along = ((height * sy + across * sx) * sz - eyeZ * speed ** 2) / speed;
      const start = Math.max(0, (-chord - along) / speed);
      const end = Math.min(distance, (chord - along) / speed, -(across * sx + height * sy + eyeZ * sz) / -sz);
      if (end > start) lit -= Math.exp(-density * start) - Math.exp(-density * end);
    }
    const light = lit * ((1 - volumeLight) * peak * (-sz) ** SUN_EXPONENT + volumeLight * peak * phaseHG(-sz));
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), tol: 4,
      rgb: encodeLinear8(tint.map(c => c * transmission + light)) };
  });
  // The render origin sits on the high Y axis while the eye can stay
  // tens of thousands of units behind the cylinder's closest approach.
  return { id, doc, colorSpace: 'linear', originStep: 100000, warm: true, expect,
    about: 'The shadow of a grazing sun keeps its sub-radius shape in front of a far slope' };
}

function planetFogShadowStep() {
  const id = 'oracle-volumetric-planet-shadow-step';
  const radius = 2000, closest = 400, distance = 850, half = 8;
  const density = 0.0017, falloff = 0.09, intensity = 0.9;
  const aim = sunAim(0, 175);
  const black = [0, 0, 0];
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: half, farPlane: 1600 });
    eye.components[0] = transform([0, 0, 0]);
    return [
      eye,
      mesh('Distant dark slope', 'cube', [0, 0, -distance - 1], [0.2, 0.2, 0.02], black,
        { lit: false, castShadows: false }),
      // Seen from the sun, the wall covers the part of each lower ray behind the
      // planet shadow, but leaves the eye end and the upper rays uncovered.
      mesh('Shadow wall', 'cube', [32, -25, -1000], [0.64, 0.5, 0.02], black, { lit: false }),
      sun(aim, intensity, undefined, { meshShadows: true, shadowExtent: 1400 }),
      volume([{ type: 'heightFog', enabled: true, uniforms: {
        u_planetRadius: radius, u_planetY: -radius, u_planetZ: -closest,
        u_density: density, u_heightFalloff: falloff, u_skyFog: 0,
        u_inscatter: 1, u_volumetric: 1, u_volumeRange: distance, u_temporal: 0,
      }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } }]),
    ];
  });
  const x = 127, litRow = 56;
  const at = (pixel) => ((pixel + 0.5) / SIZE * 2 - 1) * half;
  // The upper ray misses both shadows. Integrate its transmission independently.
  let tau = 0;
  const span = distance / 4096;
  for (let i = 0; i < 4096; ++i) {
    const height = Math.hypot(at(x), radius - at(litRow), closest - (i + 0.5) * span) - radius;
    tau += density * Math.exp(-falloff * height) * span;
  }
  const light = -Math.expm1(-tau) * phaseHG(-aim.toLight[2]) * intensity * 0.5;
  const expect = [{ x: x / (SIZE - 1), y: litRow / (SIZE - 1), rgb: encodeLinear8([light, light, light]), tol: 5 }];
  for (const row of [176, 180, 184, 188, 192, 196, 200]) {
    expect.push({ x: x / (SIZE - 1), y: row / (SIZE - 1), rgb: black, tol: 5 });
  }
  return { id, doc, colorSpace: 'linear', expect, warm: true,
    quality: { mode: 'high', asyncShaderCompile: false, profiles: { high: { fogVolumeSteps: 1 } } },
    about: 'A coarse fog step reads local shadows only in the part lit by the planet sun' };
}

function heightFogThinExtinction() {
  const id = 'oracle-height-fog-thin-extinction';
  const density = 2e-10, hdrWhite = 16, ev = 10;
  const distances = [100, 200, 300, 400];
  const doc = scene(id, () => [
    camera({ farPlane: 600 }),
    ...distances.map((distance, i) => mesh(`Dark slope ${i + 1}`, 'cube', [-75 + 50 * i, 0, -distance - 1],
      [0.5, 2.1, 0.02], [0, 0, 0], { lit: false })),
    volume([
      { type: 'heightFog', enabled: true, uniforms: { u_density: density, u_heightFalloff: 0, u_inscatter: 0, u_skyFog: 0 },
        colors: { u_fogColor: { r: hdrWhite, g: hdrWhite, b: hdrWhite, a: 1 } } },
      { type: 'autoExposure', enabled: true, uniforms: { u_minEV: ev, u_maxEV: ev } },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  // Amplify the very small analytical opacity so cancellation is visible in an 8-bit screenshot.
  const expect = distances.map((distance, i) => {
    const light = -Math.expm1(-density * distance) * srgbDecode(hdrWhite) * 2 ** ev;
    return { x: (i + 0.5) / distances.length, y: 0.5, rgb: encodeLinear8([light, light, light]), tol: 2 };
  });
  return { id, doc, colorSpace: 'linear', warm: true, expect,
    about: 'Thin height fog preserves Beer–Lambert opacity when the exponential rounds close to one' };
}

// No floating origin. A float can represent the eye itself here, but not the
// small camera-plane offsets, the fog base's fractional part or a short ray.
function distantCameraFog(kind) {
  const id = `oracle-height-fog-distant-camera-${kind}`;
  const ortho = kind === 'ortho', wall = kind === 'wall';
  const eye = wall ? [2 ** 29, 0, 0] : [0, 2 ** 27, 0];
  const height = wall ? 0 : 3.25, half = 24, fov = 50;
  const start = wall ? 54 : 128, end = wall ? 64 : 240;
  const density = wall ? 0.04 : 0.005, falloff = wall ? 0 : 0.09;
  const fog = [0.86, 0.91, 1];
  const doc = scene(id, () => {
    const view = camera({ projectionType: ortho ? 1 : 0, orthoSize: half, nearPlane: 1, farPlane: 1000, fov, clearFlags: 3 });
    view.components[0] = transform(eye, { x: 0, y: 0, z: 0, w: 1 });
    return [
      view,
      ...(wall ? [mesh('Flat wall', 'cube', [eye[0], 0, -end - 1], [4, 4, 0.02], [0, 0, 0], { lit: false })] : []),
      volume([{ type: 'heightFog', enabled: true,
        uniforms: { u_density: density, u_heightFalloff: falloff, u_baseHeight: eye[1] - height,
          u_startDistance: start, u_skyFogDistance: end, u_skyFog: wall ? 0 : 1, u_inscatter: 0 },
        colors: { u_fogColor: { r: fog[0], g: fog[1], b: fog[2], a: 1 } },
      }]),
    ];
  });
  const slope = Math.tan(fov * Math.PI / 360);
  const expect = [12, 68, 127, 196, 243].flatMap(x => [30, 64, 94, 108, 124, 143, 171, 217].map(y => {
    const u = (2 * x + 1) / SIZE - 1, v = 1 - (2 * y + 1) / SIZE;
    const scale = Math.hypot(u * slope, v * slope, 1);
    const rise = ortho ? 0 : v * slope / scale;
    const atStart = height + (ortho ? v * half : rise * start);
    const length = (wall ? end * scale : end) - start;
    const k = falloff * rise;
    const tau = density * Math.exp(-falloff * atStart) * (k ? -Math.expm1(-k * length) / k : length);
    const opacity = -Math.expm1(-tau);
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8(fog.map(c => srgbDecode(c) * opacity)), tol: 3 };
  }));
  return { id, doc, colorSpace: 'linear', expect,
    about: wall ? 'A distant camera preserves the slant length through fog to a nearby surface'
      : `A high ${ortho ? 'orthographic' : 'perspective'} camera preserves the height gradient above a fractional fog base` };
}

function distantCameraDistanceFog() {
  const id = 'oracle-distance-fog-distant-camera';
  const eyeX = 2 ** 29, distance = 64, fov = 50, near = 63, far = 78;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, nearPlane: 1, farPlane: 1000, clearFlags: 3 });
    view.components[0] = transform([eyeX, 0, 0], { x: 0, y: 0, z: 0, w: 1 });
    return [
      view,
      mesh('Flat wall', 'cube', [eyeX, 0, -distance - 1], [4, 4, 0.02], [0, 0, 0], { lit: false }),
      volume([{ type: 'distanceFog', enabled: true, uniforms: { u_fogNear: near, u_fogFar: far },
        colors: { u_fogColor: { r: 1, g: 1, b: 1, a: 1 } } }]),
    ];
  });
  // At this X a float cannot retain the wall hit's lateral offset from the eye.
  // A plane facing the camera must still give concentric rings of equal fog.
  const slope = Math.tan(fov * Math.PI / 360);
  const expect = [12, 68, 127, 196, 243].flatMap(x => [12, 127, 243].map(y => {
    const ray = Math.hypot(1, slope * ((2 * x + 1) / SIZE - 1), slope * ((2 * y + 1) / SIZE - 1));
    const opacity = (distance * ray - near) / (far - near);
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8([opacity, opacity, opacity]), tol: 3 };
  }));
  return { id, doc, colorSpace: 'linear', msaa: 1, expect,
    about: 'Distance fog keeps the full off-axis path to a nearby wall far from the world origin' };
}

function rebasedHeightFog(volumetric, subunit = false) {
  const stem = volumetric ? 'oracle-volumetric-rebased-height' : 'oracle-height-fog-rebased-height';
  const id = subunit ? `${stem}-fractional-base` : stem;
  const cameraHeight = 2 ** 28, baseHeight = cameraHeight - (subunit ? 7.25 : 0);
  const halfHeight = 8, distance = 64, start = 4;
  const density = 0.012, falloff = 0.09;
  const scatter = volumetric ? 1 : 0;
  const fog = volumetric ? 0 : 1;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: halfHeight, farPlane: 150, clearFlags: 3 });
    view.components[0] = transform([0, cameraHeight, 0]);
    return [
      view,
      mesh('Distant wall', 'cube', [0, cameraHeight, -distance - 1], [0.25, 0.25, 0.02], [0, 0, 0], { lit: false }),
      ...(volumetric ? [sun(sunAim(0, 180), 1, undefined, { meshShadows: false })] : []),
      volume([{
        type: 'heightFog', enabled: true,
        uniforms: { u_density: density, u_heightFalloff: falloff, u_baseHeight: baseHeight, u_startDistance: start,
          u_skyFog: 0, u_inscatter: scatter, u_volumetric: scatter, u_volumeRange: distance },
        colors: { u_fogColor: { r: fog, g: fog, b: fog, a: 1 } },
      }]),
    ];
  });
  const expect = [24, 64, 104, 152, 192, 232].map(y => {
    const height = cameraHeight - baseHeight + halfHeight * (1 - (2 * y + 1) / SIZE);
    const tau = density * Math.exp(-falloff * height) * (distance - start);
    const light = -Math.expm1(-tau) * (volumetric ? phaseHG(1) * 0.5 : 1);
    return { x: 0.5, y: y / (SIZE - 1), rgb: encodeLinear8([light, light, light]), tol: 3 };
  });
  // A 500-unit rebase step lands the origin between adjacent GPU floats.
  return { id, doc, colorSpace: 'linear', originStep: subunit ? 500 : 512, warm: true, expect,
    about: subunit ? 'Both the rebased origin and the authored fog base retain their altitude below one GPU float step'
      : 'Fog retains its vertical extinction and sunlight gradient on a distant wall at a rebased altitude' };
}

function scriptBoundHeightFog() {
  const reference = rebasedHeightFog(false, true);
  const id = 'oracle-height-fog-script-bound-fractional-base';
  const doc = structuredClone(reference.doc);
  doc.name = id;
  const volume = doc.entities.pop().components.find(c => c.type === 'PostProcessVolume');
  const { uniforms, colors } = volume.data.effects[0];
  return { ...reference, id, doc, cameraPass: { camera: doc.entities[0].id, effect: 'heightFog', pass: 'fog_composite', uniforms, colors },
    about: 'A script-bound camera pass retains the same subunit fog base as an authored height-fog volume' };
}

function volumetricFogSteepGradient() {
  const id = 'oracle-volumetric-steep-gradient';
  const angle = 15 * Math.PI / 180, distance = 1500, start = 12;
  const density = 0.025, falloff = 0.09;
  const rise = Math.sin(angle);
  const black = [0, 0, 0];
  const doc = scene(id, () => [
    camera({ orthoSize: 1, farPlane: 3000 }),
    mesh('Distant silhouette', 'cube', [0, distance * rise, -distance * Math.cos(angle) - 1],
      [0.04, 0.04, 0.02], black, { lit: false }),
    sun(sunAim(15, 180), 1, undefined, { meshShadows: false }),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: falloff, u_startDistance: start, u_skyFog: 0,
        u_inscatter: 1, u_volumetric: 1, u_followSun: 1, u_volumeRange: distance, u_temporal: 0 },
      colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: Math.sin(angle / 2), y: 0, z: 0, w: Math.cos(angle / 2) },
  });
  const k = falloff * rise;
  const tau = density * Math.exp(-k * start) * -Math.expm1(-k * (distance - start)) / k;
  const scattered = -Math.expm1(-tau) * phaseHG(1) * 0.5;
  const rgb = encodeLinear8([scattered, scattered, scattered]);
  const expect = [36, 53, 86, 112, 129, 152, 184, 219].map((x) => ({ x: x / (SIZE - 1), y: 0.5, rgb, tol: 3 }));
  return { id, doc, colorSpace: 'linear', expect, about: 'A distant silhouette through thin, steeply layered fog has stable sunlight across neighboring rays' };
}

function volumetricFogVerticalUpsampling() {
  const id = 'oracle-volumetric-vertical-upsampling';
  const size = 128, half = 4800, range = 3000, density = 0.004, falloff = 0.03;
  const intensity = 0.65, black = [0, 0, 0];
  const ridges = [[-2050, 2000], [2050, 4200]];
  const doc = scene(id, () => [
    camera({ orthoSize: half, farPlane: 12000 }),
    ...ridges.map(([x, distance]) => mesh(`Ridge at ${distance} units`, 'cube',
      [x, 0, -distance - 1], [37, 45, 0.02], black, { lit: false, castShadows: false })),
    sun(sunAim(0, 180), intensity, [1, 0.8, 0.55], { meshShadows: true, shadowExtent: 10000 }),
    mesh('Off-axis shadow caster', 'cube', [0, 3000, -900], [1, 1, 1], black, { lit: false }),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: falloff, u_skyFog: 0,
        u_inscatter: 1, u_volumetric: 1, u_followSun: 1, u_volumeRange: range, u_temporal: 0 },
      colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const expect = ridges.flatMap(([x, distance]) => [60, 61, 62, 63, 64, 65].map(row => {
    const height = (0.5 - (row + 0.5) / size) * 2 * half;
    const rayDensity = density * Math.exp(-falloff * height);
    const opacity = -Math.expm1(-rayDensity * distance);
    const marched = -Math.expm1(-rayDensity * Math.min(distance, range));
    const scatter = (opacity - marched + marched * phaseHG(1)) * intensity * 0.5;
    return { x: 0.5 + x / (2 * half), y: row / (size - 1), rgb: encodeLinear8([1, 0.8, 0.55].map(channel => srgbDecode(channel) * scatter)), tol: 4 };
  }));
  return { id, doc, size, colorSpace: 'linear', expect,
    about: 'Volumetric fog respects the local density gradient when reconstructing light on a distant ridge' };
}

function volumetricFogWithoutSceneSun() {
  const id = 'oracle-volumetric-no-scene-sun';
  const distance = 100, density = 0.01;
  const doc = scene(id, () => [
    camera(),
    mesh('Silhouette', 'cube', [0, 0, -distance - 1], [2, 2, 0.02], [0, 0, 0], { lit: false }),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_skyFog: 0,
        u_followSun: 1, u_sunAzimuth: 180, u_sunElevation: 0, u_inscatter: 1, u_volumetric: 1 },
      colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 }, u_sunColor: { r: 1, g: 1, b: 1, a: 1 } },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const amount = -Math.expm1(-density * distance);
  const rgb = encodeLinear8([amount, amount, amount]);
  // The silhouette fills the view, so the whole frame is that one colour: declared, or a uniform frame reads as a bare clear.
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 3 }],
    uniform: true, count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    about: 'The authored sun still lights height fog when a scene has no directional light to march' };
}

function fogWithClockSun(mode) {
  const id = 'oracle-height-fog-clock-' + mode;
  const authored = mode === 'authored-sun', refused = mode === 'sun-refused';
  const density = 0.001;
  const slopes = [{ x: -50, distance: 600, light: 0.04 }, { x: 50, distance: 600, light: 0.16 }];
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const doc = scene(id, () => [
    camera(),
    ...slopes.map(({ x, distance, light }) =>
      mesh(`Slope ${x}`, 'cube', [x, 0, -distance - 1], [1, 2, 0.02], [light, light, light], { lit: false })),
    ...(refused ? [sun(sunAim(0, 180), 1, undefined, { followEnvironmentSun: true, meshShadows: false })] : []),
    entity('Low morning sun', [{ type: 'TimeOfDay', data: { hour: 6.5, latitude: 0, declination: 0, north: 90, drive: 5 } }]),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_followSun: authored ? 0 : 1,
        u_sunAzimuth: authored ? 0 : 180, u_sunElevation: 0, u_inscatter: 1, u_volumetric: 1 },
      colors: { u_fogColor: black, u_sunColor: white },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  // An environment follower is refused without an environment sun. A scene with no light to aim can use the clock's glow.
  const elevation = 7.5 * Math.PI / 180;
  const sine = Math.sin(elevation);
  const daylight = smoothstep(-0.12, 0.28, sine);
  const dusk = Math.exp(-sine * sine * 60) * 0.5;
  const brightness = 0.035 + (1 - 0.035) * daylight;
  const fog = [0.95, 0.55, 0.35].map((c, i) => srgbDecode(c * dusk * brightness * (1 - [0.3, 0.15, 0][i] * (1 - daylight))));
  const glow = refused || authored ? 0 : Math.cos(elevation) ** SUN_EXPONENT * smoothstep(-0.05, 0.2, sine);
  const expect = slopes.map(({ x, distance, light }) => {
    const transmission = Math.exp(-density * distance);
    const values = fog.map(c => light * transmission + (c + (1 - c) * glow) * (1 - transmission));
    return { x: x / (2 * HALF) + 0.5, y: 0.5, rgb: encodeLinear8(values), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect, play: true, steps: 12, warm: true,
    about: authored ? 'The clock leaves a manually aimed fog glow facing away from the two distant slopes'
      : refused ? 'Clock-driven fog has no direct glow when the renderer rejects its sun'
        : 'A clock with no scene sun gives fog an analytic glow at the low morning sun angle' };
}

function volumetricFogUnderUpperCloud(elevation = 15, planet, cloudShadow = 1) {
  const casts = cloudShadow > 0.001;
  const id = casts ? 'oracle-volumetric-upper-cloud' + (planet ? '-planet-' + planet : elevation === 15 ? '' : '-sun-' + elevation)
    : 'oracle-volumetric-cloud-shadow-cutoff';
  const distance = 600, density = 0.004, intensity = 1, cloudShade = 0.75;
  const aim = sunAim(elevation, 180);
  const doc = scene(id, () => [
    camera(),
    mesh('Silhouette', 'cube', [0, 0, -distance - 1], [2, 2, 0.02], [0, 0, 0], { lit: false }),
    sun(aim, intensity, undefined, { meshShadows: false }),
    volume([
      { type: 'skyAtmosphere', enabled: true, uniforms: {
        u_clouds: 0, u_cloudShadow: cloudShadow, u_cloud2Coverage: 1, u_cloud2Base: 6, u_cloud2Thickness: 8,
        u_cloud2Scale: 0.1, u_windSpeed: 0, u_cloudChange: 0,
      } },
      { type: 'heightFog', enabled: true, uniforms: {
        u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: 1,
        u_cloudShade: cloudShade, u_temporal: 0,
      }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  if (planet === 'south') turnPlanetScene(doc, axisAngle([1, 0, 0], 180));
  if (planet === 'side') turnPlanetScene(doc, axisAngle([0, 0, 1], -90));
  // At these adjacent rays, the thick slab's optical depth is high enough to approach the authored shade limit.
  const sunHeight = aim.toLight[1];
  const t = clamp01((sunHeight - 0.02) / (0.14 - 0.02));
  const fade = t * t * (3 - 2 * t);
  const transmission = casts ? 1 - cloudShade * fade : 1;
  const lit = -Math.expm1(-density * distance) * phaseHG(dot([0, 0, -1], aim.toLight)) * intensity * 0.5 * transmission;
  const rgb = encodeLinear8([lit, lit, lit]);
  const expect = [55, 97, 128, 159, 201].map(x => ({ x: x / (SIZE - 1), y: 0.5, rgb, tol: 4 }));
  const about = planet ? `Upper clouds shade the air along the local horizon on the planet's ${planet} face`
    : `Volumetric light under an upper cloud layer with the sun at ${elevation}° elevation`;
  // The lit air fills the whole view: declared one colour, or a uniform frame reads as a bare clear.
  return { id, doc, colorSpace: 'linear', expect, uniform: true, count: [{ rgb, tol: 4, atLeast: SIZE * SIZE }],
    about: casts ? about : 'A cloud deck at the shadow cutoff leaves the fog in full sunlight' };
}

function volumetricFogBetweenOvercastLayers(inside = false) {
  const id = `oracle-volumetric-upper-overcast-transmission${inside ? '-inside-slab' : ''}`;
  const distance = 600, density = 0.004, intensity = 4, thickness = inside ? 4 : 0.35;
  const altitude = inside ? 6 + thickness * 0.8 : 5;
  const aim = sunAim(30, 180);
  const doc = scene(id, () => [
    camera(),
    mesh('Black wall', 'cube', [0, 0, -distance - 1], [2, 2, 0.02], [0, 0, 0], { lit: false }),
    sun(aim, intensity, undefined, { meshShadows: false }),
    volume([
      { type: 'skyAtmosphere', enabled: true, uniforms: {
        u_altitude: altitude, u_unitsPerKm: 1000, u_overcast: 1, u_cloudShadow: 1,
        u_cloud2Coverage: 1, u_cloud2Base: 6, u_cloud2Thickness: thickness, u_cloud2Scale: 0.1,
        u_windSpeed: 0, u_cloudChange: 0,
      } },
      { type: 'heightFog', enabled: true, uniforms: {
        u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1, u_volumetric: 1,
        u_cloudShade: 1, u_temporal: 0,
      }, colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } } },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  // The centre view ray is at constant altitude above the lower deck. Below
  // the upper deck the integrated profile is 0.6. At h=0.8 only the top fade
  // remains, with integral 0.5 * (0.4³ - 0.5 * 0.4⁴) = 0.0256.
  const transmission = Math.exp(-2.6 * thickness * (inside ? 0.0256 : 0.6) / aim.toLight[1]);
  const lit = -Math.expm1(-density * distance) * phaseHG(dot([0, 0, -1], aim.toLight)) * intensity * 0.5 * transmission;
  const rgb = encodeLinear8([lit, lit, lit]);
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 4 }],
    ...(inside ? {} : { uniform: true, count: [{ rgb, tol: 4, atLeast: SIZE * SIZE }] }),
    about: inside ? 'Height fog inside the upper deck sees the integrated column remaining above it'
      : 'Height fog between the layers sees the integral of the upper cloud density profile' };
}

function volumetricFogCloudCut(change = 'coverage') {
  const id = `oracle-volumetric-cloud-${change}-cut`;
  const { doc } = volumetricFogUnderUpperCloud();
  doc.name = id;
  doc.entities[1].components[1].data.castShadows = false;
  Object.assign(doc.entities[2].components[1].data, { meshShadows: true, shadowExtent: 1000 });
  const look = doc.entities[3];
  const [sky, fog] = look.components[1].data.effects;
  const authoredShade = fog.uniforms.u_cloudShade;
  if (change === 'altitude') sky.uniforms.u_altitude = 15;
  fog.uniforms.u_temporal = 1;
  // The off-axis caster keeps the shadowed volume path active when there are no clouds.
  const caster = mesh('Off-axis shadow caster', 'cube', [0, 220, -200], [0.1, 0.1, 0.1], [0, 0, 0], { lit: false });
  doc.entities.push({ ...caster, id: doc.entities.length });
  const strength = change === 'strength';
  const stopCasting = change === 'casting';
  const edit = { entity: look.id, component: 'PostProcessVolume', key: `effects.${strength ? 1 : 0}.uniforms` };
  const after = strength ? { ...fog.uniforms } : {
    ...sky.uniforms, ...(change === 'altitude' ? { u_altitude: 0.1 }
      : stopCasting ? { u_castCloudShadows: 0 } : { u_cloud2Coverage: 0 }),
  };
  if (strength) fog.uniforms.u_cloudShade = 0.25;
  const before = strength ? fog.uniforms : sky.uniforms;
  const setField = [{ ...edit, value: before, steps: 24 }, { ...edit, value: after, steps: 1 }];
  // The thick slab removes nearly all of the authored share of the sunlight.
  const shade = change === 'coverage' || stopCasting ? 1 : 1 - authoredShade;
  const lit = -Math.expm1(-fog.uniforms.u_density * 600) * phaseHG(Math.cos(15 * Math.PI / 180)) * 0.5 * shade;
  const rgb = encodeLinear8([lit, lit, lit]);
  const expect = [0.25, 0.5, 0.75].map(x => ({ x, y: 0.5, rgb, tol: 3 }));
  return { id, doc, colorSpace: 'linear', expect, setField, uniform: true, count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    about: `Fog responds to a cloud ${change} change on the first frame` };
}

function volumetricFogSunriseCut(before, planet) {
  const id = `oracle-volumetric-cloud-sunrise-${before}${planet ? '-planet' : ''}-cut`;
  const after = 5;
  const oracle = volumetricFogUnderUpperCloud(after, planet);
  const { doc } = oracle;
  doc.name = id;
  const light = doc.entities[2];
  const transform = light.components.find(c => c.type === 'Transform').data;
  const to = transform.rotation;
  const localFrom = sunAim(before, 180).rotation;
  const from = planet ? mulQ(axisAngle([0, 0, 1], -90), localFrom) : localFrom;
  transform.rotation = from;
  const fog = doc.entities[3].components[1].data.effects[1];
  fog.uniforms.u_temporal = 1;
  const edit = { entity: light.id, component: 'Transform', key: 'rotation' };
  const setField = [{ ...edit, value: from, steps: 24 }, { ...edit, value: to, steps: 1 }];
  return { ...oracle, id, setField, about: 'Volumetric fog uses the current local horizon fade on the first frame' };
}

function volumetricFogCloudPlane() {
  const id = 'oracle-volumetric-cloud-plane-ortho';
  const { doc } = volumetricFogUnderUpperCloud();
  doc.name = id;
  doc.entities[0].components[1].data.orthoSize = 10000;
  doc.entities[1].components[0].data.scale = { x: 220, y: 220, z: 0.02 };
  const [sky, fog] = doc.entities[3].components[1].data.effects;
  Object.assign(sky.uniforms, { u_altitude: 14, u_unitsPerKm: 1000 });

  // Horizontal rays above the slab are unshaded. Low rays cross most of the thick slab toward the sun.
  const lit = -Math.expm1(-fog.uniforms.u_density * 600) * phaseHG(Math.cos(15 * Math.PI / 180)) * 0.5;
  const expect = [0.2, 0.8].flatMap(y => {
    const light = y < 0.5 ? lit : lit * (1 - fog.uniforms.u_cloudShade);
    const rgb = encodeLinear8([light, light, light]);
    return [0.25, 0.5, 0.75].map(x => ({ x, y, rgb, tol: 4 }));
  });
  return { id, doc, colorSpace: 'linear', expect, about: 'Orthographic fog rays see one cloud slab at a fixed altitude' };
}

function volumetricFogOvercastCut() {
  const id = 'oracle-volumetric-cloud-overcast-cut';
  const sunElevation = 15;
  const { doc } = volumetricFogUnderUpperCloud(sunElevation);
  doc.name = id;
  const look = doc.entities[3];
  const [sky, fog] = look.components[1].data.effects;
  const upperThickness = 0.6;
  Object.assign(sky.uniforms, {
    u_clouds: 1, u_cloudBase: 0.2, u_cloudThickness: 0.2, u_altitude: 0.5,
    u_cloud2Thickness: upperThickness, u_overcast: 0,
  });
  fog.uniforms.u_temporal = 1;
  const edit = { entity: look.id, component: 'PostProcessVolume', key: 'effects.0.uniforms' };
  // Keep the same uniform set so this exercises history reuse in an existing pass.
  const setField = [
    { ...edit, value: { ...sky.uniforms }, steps: 24 },
    { ...edit, value: { ...sky.uniforms, u_overcast: 1 }, steps: 1 },
  ];
  // Above the lower deck, the rays through this saturated upper deck see its full
  // profile: half the base and top fade widths, plus the constant-density middle.
  const elevation = sunElevation * Math.PI / 180;
  const column = upperThickness * (0.3 / 2 + 0.2 + 0.5 / 2);
  const overcastTransmission = Math.exp(-2.6 * column / Math.sin(elevation));
  const shaded = 1 - fog.uniforms.u_cloudShade * (1 - overcastTransmission);
  const lit = -Math.expm1(-fog.uniforms.u_density * 600) * phaseHG(Math.cos(elevation)) * 0.5 * shaded;
  const rgb = encodeLinear8([lit, lit, lit]);
  const expect = [0.25, 0.5, 0.75].map(x => ({ x, y: 0.5, rgb, tol: 3 }));
  // The lit air fills the whole view: declared one colour, or a uniform frame reads as a bare clear.
  return { id, doc, colorSpace: 'linear', expect, setField, uniform: true, count: [{ rgb, tol: 3, atLeast: SIZE * SIZE }],
    about: 'A jump in overcast updates fog lighting at fixed cloud coverage' };
}

function froxelTransmission(lit, nearPlane = 1) {
  const name = lit ? 'oracle-froxel-scatter-inside-slice' : 'oracle-froxel-transmission-inside-slice';
  const wide = nearPlane < 1;
  const id = wide ? name + '-wide-depth-range' : name;
  const density = 0.006, fov = 40, background = lit ? 0.04 : 0.8;
  const span = Math.tan(fov * Math.PI / 360);
  const patches = [60, 160, 280, 620].map((depth, i) => {
    const x = (i + 0.5) / 4;
    const pixel = Math.round(x * (SIZE - 1));
    const directionX = ((pixel + 0.5) / SIZE * 2 - 1) * span;
    return { x, depth, center: (x * 2 - 1) * depth * span, distance: Math.hypot(depth, depth * directionX) };
  });
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, nearPlane, farPlane: 5000 }),
    ...patches.map(({ x, depth, center }) => mesh(`Slope ${x}`, 'cube', [center, 0, -depth - 1],
      [depth * span * 0.004, depth * span * 0.02, 0.02], [background, background, background], { lit: false, castShadows: false })),
    // The lamp's constant inner radius encloses each entire sampled slice.
    ...(lit ? [lamp([0, 0, 0], 0.28, [1, 1, 1], { radius: 5000, innerRadius: 4000 })] : []),
    volume([{ type: 'froxelFog', enabled: true, uniforms: {
      u_density: density, u_near: 400, u_far: 2000, u_blend: 1, u_anisotropy: 0,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const expect = patches.map(({ x, distance }) => {
    const transmission = Math.exp(-density * distance);
    const value = background * transmission + (lit ? 0.28 * (1 - transmission) : 0);
    return { x, y: 0.5, rgb: encodeLinear8([value, value, value]), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect, warm: true,
    ...(wide ? { counters: { 'render.depth.logarithmic': 1 } } : {}),
    about: 'Froxel fog integrates extinction and constant scattered light at surface depths inside a slice' };
}

function froxelDistantCamera() {
  const id = 'oracle-froxel-distant-camera';
  const eyeX = 2 ** 29, depth = 64, fov = 85, density = 0.02;
  const doc = scene(id, () => {
    const view = camera({ projectionType: 0, fov, nearPlane: 1, farPlane: 1000, clearFlags: 3 });
    view.components[0] = transform([eyeX, 0, 0], { x: 0, y: 0, z: 0, w: 1 });
    return [
      view,
      mesh('Red wall', 'cube', [eyeX, 0, -depth - 1], [4, 4, 0.02], [1, 0, 0], { lit: false, castShadows: false }),
      lamp([eyeX, 0, 0], 1 / 12, [0, 0, 1], { radius: 1000, innerRadius: 800 }),
      volume([{ type: 'froxelFog', enabled: true, uniforms: {
        u_density: density, u_near: 32, u_far: 256, u_blend: 1, u_anisotropy: -0.5,
      } }]),
    ];
  });
  // The lamp is at the eye, so the direction to it is opposite every ray.
  // At g = -0.5 the phase factor is 6, giving blue radiance 6 / 12.
  // Red tests the path length alone, blue also tests the light direction.
  const slope = Math.tan(fov * Math.PI / 360);
  const expect = [12, 68, 127, 196, 243].flatMap(x => [12, 127, 243].map(y => {
    const ray = Math.hypot(1, slope * ((2 * x + 1) / SIZE - 1), slope * ((2 * y + 1) / SIZE - 1));
    const through = Math.exp(-density * depth * ray);
    return { x: x / (SIZE - 1), y: y / (SIZE - 1), rgb: encodeLinear8([through, 0, 0.5 * (1 - through)]), tol: 3 };
  }));
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, expect,
    about: 'Froxel fog preserves slant range for both extinction and scattered light far from the world origin' };
}

function froxelDistantOrthographic(mode = '') {
  const history = mode === 'history', tiled = mode === 'tiled';
  const id = 'oracle-froxel-distant-orthographic' + (mode ? `-${mode}` : '');
  // One representable step past the power of two exposes rounding in the inverse translation.
  const eyeX = 2 ** 29 + (tiled ? 64 : 0), depth = 8, density = 0.02;
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 48, nearPlane: -1000, farPlane: 1000 });
    view.components[0] = transform([eyeX, 0, 0], { x: 0, y: 0, z: 0, w: 1 });
    return [
      view,
      mesh('Wall', 'cube', [eyeX, 0, -depth - 1], [4, 4, 0.02], [0, 0, 0], { lit: false }),
      lamp([eyeX, 0, 0], 1, [0, 0, 1], { radius: 20, innerRadius: 16 }),
      // Higher intensity fills the loop slots. Black contributes no scattered light.
      ...Array.from({ length: tiled ? 16 : 0 }, () => lamp([eyeX, 0, 0], 2, [0, 0, 0], { radius: 20 })),
      volume([{ type: 'froxelFog', enabled: true, uniforms: {
        u_density: density, u_near: 1, u_far: 128, u_blend: history ? 0.1 : 1, u_anisotropy: 0,
      } }]),
    ];
  });
  // The central ray stays in the constant light. Parallel rays 27 units
  // to either side miss the lamp entirely, even though eyeX + 27 rounds to eyeX.
  const blue = -Math.expm1(-density * depth);
  const expect = [-27, 0, 27].map(x => ({
    x: 0.5 + x / 96, y: 0.5, rgb: encodeLinear8([0, 0, x === 0 ? blue : 0]), tol: 3,
  }));
  if (history) {
    // The light stops at radius 20. Even with bilinear filtering, the rays at
    // +/-24 should stay dark. Rounding the history position to eyeX smears the core here.
    for (const x of [-24, 24]) expect.push({ x: 0.5 + x / 96, y: 0.5, rgb: [0, 0, 0], tol: 10 });
    // Move one unit on the final frame so the resolve must reproject as well.
    const move = { entity: doc.entities[0].id, component: 'Transform', key: 'position' };
    const setField = [{ ...move, value: { x: eyeX, y: 1, z: 0 }, steps: 31 },
      { ...move, value: { x: eyeX, y: 0, z: 0 }, steps: 1 }];
    return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, setField, expect,
      about: 'Temporal fog keeps the local light footprint intact far from the world origin' };
  }
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, expect,
    about: 'Orthographic froxels retain their lateral offsets from a local lamp far from the world origin' };
}

function froxelOrthographicPlane() {
  const id = 'oracle-froxel-orthographic-plane';
  const density = 0.01, depth = 100, strength = 0.6, background = 0.25;
  const grey = [background, background, background];
  const doc = scene(id, () => [
    camera(),
    // Each panel fills half the view. The two surfaces straddle the camera plane.
    mesh('Behind the camera plane', 'cube', [-50, 0, depth - 1], [1, 1, 0.02], grey, { lit: false }),
    mesh('In front of the camera plane', 'cube', [50, 0, -depth - 1], [1, 1, 0.02], grey, { lit: false }),
    lamp([50, 0, -50], strength, [1, 0, 0], { radius: 240, innerRadius: 200 }),
    volume([{ type: 'froxelFog', enabled: true, uniforms: {
      u_density: density, u_near: 30, u_far: 250, u_anisotropy: 0, u_blend: 1,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const through = Math.exp(-density * depth);
  const forward = background * through;
  return { id, doc, colorSpace: 'linear', warm: true, expect: [
    { x: 0.25, y: 0.5, rgb: encodeLinear8(grey), tol: 3 },
    { x: 0.75, y: 0.5, rgb: encodeLinear8([forward + strength * (1 - through), forward, forward]), tol: 3 },
  ], about: 'Local-light fog integrates along parallel rays from an orthographic camera plane' };
}

function froxelGridCut() {
  const id = 'oracle-froxel-grid-cut';
  const uniforms = { u_density: 0.004, u_near: 20, u_far: 650, u_blend: 0.02, u_anisotropy: 0 };
  const effect = { type: 'froxelFog', enabled: true, uniforms };
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 45, nearPlane: 1, farPlane: 2000 }),
    entity('Spot through fog', [
      { type: 'Transform', data: { position: { x: 0, y: 50, z: -150 }, rotation: axisAngle([1, 0, 0], -90) } },
      { type: 'Light', data: { type: 3, intensity: 45, radius: 300, innerAngle: 20, outerAngle: 30, meshShadows: false } },
    ]),
    volume([effect]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const edit = { entity: doc.entities.at(-1).id, component: 'PostProcessVolume', key: 'effects.0' };
  const setField = [{ ...edit, value: effect, steps: 48 },
    { ...edit, value: { ...effect, uniforms: { ...uniforms, u_near: 250 } }, steps: 1 }];
  // Count the bright part of the beam without pinning the exact pixels picked by temporal jitter.
  const count = [{ rgb: [255, 255, 255], tol: 25, atLeast: 500 }];
  const expect = [{ x: 0.1, y: 0.2, rgb: [0, 0, 0], tol: 2 }];
  return { id, doc, colorSpace: 'linear', count, expect, setField, warm: true, play: true,
    about: 'Changing a froxel depth grid evaluates the new light field without reusing samples from the old grid' };
}

function froxelAfterUpscaling() {
  const id = 'oracle-froxel-after-upscaling';
  const fov = 40, far = 600, density = 0.002, reach = 100, strength = 2;
  const light = [70, 0, -350];
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov, farPlane: 2000 }),
    mesh('Dark backdrop', 'cube', [0, 0, -601], [5, 5, 0.02], [0, 0, 0], { lit: false, castShadows: false }),
    lamp(light, strength, [1, 0, 0], { radius: reach, falloff: 1 }),
    volume([
      { type: 'tsr', enabled: true, uniforms: { u_blend: 1, u_objectMotion: 0 } },
      { type: 'froxelFog', enabled: true, uniforms: { u_density: density, u_far: far, u_anisotropy: 0, u_blend: 1 } },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const x = 0.775, dir = norm([(2 * x - 1) * Math.tan(fov * Math.PI / 360), 0, -1]);
  let red = 0;
  for (let d = 0.5; d < far; d++) {
    const dist = Math.hypot(...sub(light, dir.map(c => c * d)));
    red += strength * Math.max(1 - dist / reach, 0) * density * Math.exp(-density * d);
  }
  const expect = [
    { x, y: 0.5, rgb: encodeLinear8([red, 0, 0]), tol: 8 },
    { x: 1 - x, y: 0.5, rgb: [0, 0, 0], tol: 2 },
  ];
  const quality = { mode: 'high', asyncShaderCompile: false, profiles: { high: { renderScale: 0.5, minRenderScale: 0.5 } } };
  return { id, doc, colorSpace: 'linear', expect, quality, steps: 12, warm: true,
    about: 'Temporal upscaling keeps the fog history atlas aligned with the lit fog grid on both sides of the screen' };
}

function froxelCrossedSpotCone() {
  const id = 'oracle-froxel-spot-crossed-cone';
  const density = 0.002, far = 600, strength = 0.4;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 40, farPlane: 2000 }),
    lamp([0, 0, 0], strength, [1, 1, 1], { type: 3, radius: 4000, innerRadius: 3000, innerAngle: 60, outerAngle: 20 }),
    volume([{ type: 'froxelFog', enabled: true, uniforms: {
      u_density: density, u_far: far, u_anisotropy: 0, u_blend: 1,
    } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const inside = strength * (1 - Math.exp(-density * far));
  return { id, doc, colorSpace: 'linear', warm: true, expect: [
    { x: 0.5, y: 0.5, rgb: encodeLinear8([inside, inside, inside]), tol: 3 },
    { x: 0.85, y: 0.5, rgb: [0, 0, 0], tol: 2 },
  ], about: 'Spot fog remains inside the authored outer cone when the inner angle is wider' };
}

function froxelDepthHistory({ rebased = false, orthographic = false } = {}) {
  const id = orthographic ? 'oracle-froxel-orthographic-depth-history'
    : rebased ? 'oracle-froxel-rebased-depth-history' : 'oracle-froxel-depth-history';
  const region = rebased ? 2 ** 20 : 0;
  const doc = scene(id, () => [
    camera(orthographic ? { projectionType: 1, orthoSize: 300, farPlane: 3000 }
      : { projectionType: 0, fov: 40, farPlane: 3000 }),
    lamp([0, 0, region - 415], 0.8, [1, 0, 0], { radius: 155, falloff: 1 }),
    volume([{ type: 'froxelFog', enabled: true, uniforms: {
      u_density: 0.002, u_near: 400, u_far: 2000, u_anisotropy: 0, u_blend: 0.1,
    } }]),
  ]);
  const view = doc.entities[0];
  const before = { x: 0, y: 0, z: region };
  Object.assign(view.components[0].data, { position: before, rotation: { x: 0, y: 0, z: 0, w: 1 } });
  // The move places the first slice's centre near the previous first boundary.
  const edit = { entity: view.id, component: 'Transform', key: 'position' };
  const setField = [{ ...edit, value: before, steps: 120 }, { ...edit, value: { ...before, z: region - 205 }, steps: 1 }];
  // Count the bright interior, allowing the exact boundary to move with the jitter.
  const count = orthographic ? [{ rgb: [147, 0, 0], tol: 27, atLeast: 2300 }]
    : [{ rgb: [165, 0, 0], tol: 15, atLeast: 6000 }];
  return { id, doc, colorSpace: 'linear', warm: true, setField, count, ...(rebased ? { originStep: 128 } : {}),
    about: 'Reprojected local fog looks up light between the previous depth slice centres' };
}

function heightFogHdrRange() {
  const id = 'oracle-height-fog-hdr-range';
  const cast = [200, 95, 55], density = 0.001, compression = 4;
  const stops = -2;
  const slopes = [[-60, 8], [0, 160], [60, 800]];
  const doc = scene(id, () => [
    camera(),
    ...slopes.map(([x, distance]) => mesh(`Slope at ${distance} units`, 'cube',
      [x, 399 - distance, 0], [0.56, 0.02, 1.45], [0, 0, 0], { lit: false })),
    volume([
      { type: 'heightFog', enabled: true, uniforms: { u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0 },
        colors: { u_fogColor: { r: cast[0], g: cast[1], b: cast[2], a: 1 } } },
      { type: 'highlightCompression', enabled: true, uniforms: { u_threshold: 0, u_intensity: compression } },
      { type: 'colorGrade', enabled: true, uniforms: { u_exposure: stops } },
    ]),
  ]);
  const expect = slopes.map(([x, distance]) => {
    const hazed = cast.map(channel => srgbDecode(channel) * -Math.expm1(-density * distance));
    const hdrScale = Math.min(1, 65504 / Math.max(...hazed));
    const display = highlightCompression(hazed.map(channel => channel * hdrScale), compression, 0);
    return { x: x / (2 * HALF) + 0.5, y: 0.5, rgb: encodeLinear8(display.map(channel => channel * 2 ** stops)), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', expect,
    about: 'Height fog preserves the hue of bright haze through highlight compression on a half-float render target' };
}

export const VOLUMETRIC_SCENES = [
  heightFogHdrRange(),
  volumetricFogVerticalUpsampling(),
  froxelTransmission(false),
  froxelTransmission(true),
  froxelTransmission(false, 0.00003),
  froxelTransmission(true, 0.00003),
  froxelDistantCamera(),
  froxelDistantOrthographic(),
  froxelDistantOrthographic('history'),
  froxelDistantOrthographic('tiled'),
  froxelOrthographicPlane(),
  froxelGridCut(),
  froxelAfterUpscaling(),
  froxelCrossedSpotCone(),
  froxelDepthHistory(),
  froxelDepthHistory({ rebased: true }),
  froxelDepthHistory({ orthographic: true }),
  fogPureSky(),
  fogPureSky(true),
  fogPerspectiveNearPlane(false),
  fogPerspectiveNearPlane(true),
  fogCameraPlane(true),
  fogCameraPlane(false),
  distanceFogAfterUpscaling(),
  volumetricFogWithoutSceneSun(),
  fogWithClockSun('sun-refused'),
  fogWithClockSun('no-sun'),
  fogWithClockSun('authored-sun'),
  volumetricFogUnderUpperCloud(),
  volumetricFogUnderUpperCloud(15, undefined, 0.001),
  volumetricFogBetweenOvercastLayers(),
  volumetricFogBetweenOvercastLayers(true),
  volumetricFogUnderUpperCloud(2),
  volumetricFogUnderUpperCloud(1),
  volumetricFogUnderUpperCloud(15, 'south'),
  volumetricFogUnderUpperCloud(15, 'side'),
  volumetricFogCloudCut(),
  volumetricFogCloudCut('casting'),
  volumetricFogCloudCut('altitude'),
  volumetricFogCloudCut('strength'),
  volumetricFogSunriseCut(1),
  volumetricFogSunriseCut(2),
  volumetricFogSunriseCut(1, 'side'),
  volumetricFogCloudPlane(),
  volumetricFogOvercastCut(),
  volumetricFogSteepGradient(),
  heightFogThinExtinction(),
  heightFogHemisphere(),
  heightFogBeyondVolume(),
  distantCameraFog('perspective'),
  distantCameraFog('ortho'),
  distantCameraFog('wall'),
  distantCameraDistanceFog(),
  rebasedHeightFog(false),
  rebasedHeightFog(true),
  rebasedHeightFog(false, true),
  rebasedHeightFog(true, true),
  scriptBoundHeightFog(),
  volumetricFogBlendAtLowSun(),
  volumetricFogBlendAtLowSun(0),
  volumetricFogBlendAtLowSun(0, 0, false, false),
  volumetricFogBlendAtLowSun(20),
  volumetricFogBlendAtLowSun(0, 0.25),
  volumetricFogBlendAtLowSun(0, 0, true),
  volumetricFogBlendAtLowSun(0, 0, true, false),
  volumetricFogBlendAtLowSun(20, 0, true),
  volumetricFog({ id: 'oracle-volumetric-ortho', ortho: true, shadows: false }),
  volumetricFog({ id: 'oracle-volumetric-perspective', ortho: false, shadows: false }),
  volumetricFog({ id: 'oracle-volumetric-dense', ortho: false, shadows: false, density: 0.05 }),
  volumetricFogHorizon(),
  volumetricFogHorizon(0.25),
  volumetricLowRoof(),
  volumetricLowRoof(true),
  volumetricLowRoof(true, 0.25),
  underwaterPartialCaustic(),
  volumetricFogSunCut(),
  volumetricFogShadowToggle(true),
  volumetricFogShadowToggle(false),
  volumetricFogShadowStrength(1, 0.25),
  volumetricFogShadowStrength(0.25, 0.5),
  volumetricFogCameraCut(),
  volumetricFogCameraCut({ enterShadow: true }),
  volumetricFogCameraCut({ advance: true }),
  volumetricFogCameraCut({ surface: true }),
  volumetricFogCameraCut({ surface: true, advance: true }),
  volumetricFogCameraCut({ surface: true, advance: true, ortho: true }),
  volumetricFogCameraCut({ advance: true, ortho: true }),
  orthographicSkyFogHistory(),
  volumetricFogCameraCut({ moveCaster: true, enterShadow: true }),
  volumetricFogCameraCut({ moveCaster: true, surface: true }),
  volumetricFogPartialShadowReveal(),
  volumetricFogGrazingSunChange(),
  volumetricFogSunCut('intensity'),
  volumetricFogSunCut('colour'),
  volumetricFogSunCut('dim-colour'),
  volumetricFogSunCut('intensity', false),
  volumetricFogMediumCut('density'),
  volumetricFogMediumCut('start'),
  volumetricFogRidgeDepth(),
  volumetricFogRidgeDepth(true),
  volumetricFogBeyondRidge(),
  volumetricFogStartEdge(),
  volumetricFogQuantizedFarEdge(),
  volumetricFogStartHistory(),
  volumetricFogStartHistory({ closeSurfaces: true }),
  volumetricFogStartHistory({ closeSurfaces: true, perspective: true }),
  planetFogNearSurface(),
  planetFogNearSurface(true),
  planetFogTangentHeight(false),
  planetFogTangentHeight(true),
  planetFogTangentHeight(false, { yaw: 30 }),
  planetFogTangentHeight(false, { translated: true }),
  planetFogTangentHeight(true, { translated: true }),
  planetFogTangentHeight(false, { rebaseAxis: 'x' }),
  planetFogTangentHeight(true, { rebaseAxis: 'z' }),
  planetFogTangentHeight(false, { oblique: true }),
  planetFogTangentHeight(true, { oblique: true }),
  planetFogTangentHeight(false, { cameraRig: true }),
  planetFogTangentHeight(true, { cameraRig: true }),
  planetFogTangent(),
  planetFogTangent({ volumetric: true }),
  planetFogTangent({ volumetric: true, steep: true }),
  planetFogTangent({ volumetric: true, steep: true, shadowed: true }),
  planetFogSunShadow(false),
  planetFogSunShadow(true),
  planetFogSunShadowGrazing(false),
  planetFogSunShadowGrazing(true),
  planetFogShadowStep(),
  volumetricFog({ id: 'oracle-volumetric-shadow-ortho', ortho: true, shadows: true }),
  volumetricFog({ id: 'oracle-volumetric-shadow-perspective', ortho: false, shadows: true }),
];

function fogPureSky(distantFarPlane = false) {
  const id = distantFarPlane ? 'oracle-height-fog-distant-far-plane' : 'oracle-height-fog-no-depth';
  const fog = 0.5;
  const doc = scene(id, () => [
    camera(distantFarPlane ? { projectionType: 0, fov: FOV, nearPlane: 1, farPlane: 1e9 } : {}),
    volume([{
      type: 'heightFog', enabled: true,
      uniforms: { u_density: Math.log(2) / 100000, u_heightFalloff: 0, u_skyFog: 1, u_inscatter: 0, u_volumetric: 0 },
      colors: { u_fogColor: { r: fog, g: fog, b: fog, a: 1 } },
    }]),
  ]);
  // Black camera clear, 50% transmittance at the fixed sky distance.
  const light = srgbDecode(fog) * 0.5;
  const rgb = encodeLinear8([light, light, light]);
  const tol = 3;
  return { id, doc, colorSpace: 'linear', uniform: true, expect: [{ x: 0.5, y: 0.5, rgb, tol }],
    count: [{ rgb, tol, atLeast: SIZE * SIZE }], about: 'Sky haze still draws after the renderer drops the unused depth attachment' };
}

function fogPerspectiveNearPlane(volumetric) {
  const id = volumetric ? 'oracle-volumetric-perspective-near-plane' : 'oracle-distance-fog-perspective-near-plane';
  const distance = 600, start = 300, density = 0.004, intensity = 0.35;
  const black = [0, 0, 0], fog = { r: 0.4, g: 0.4, b: 0.4, a: 1 };
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 40, nearPlane: 400, farPlane: 2000 }),
    mesh('Distant ridge', 'cube', [0, 0, -distance - 1], [3, 3, 0.02], black, { lit: false, castShadows: false }),
    sun(sunAim(0, 180), intensity, undefined, { meshShadows: volumetric, shadowExtent: 1000 }),
    volume([volumetric ? {
      type: 'heightFog', enabled: true,
      uniforms: { u_startDistance: start, u_density: density, u_heightFalloff: 0, u_skyFog: 0,
        u_inscatter: 1, u_volumetric: 1, u_followSun: 1 },
      colors: { u_fogColor: fog },
    } : {
      type: 'distanceFog', enabled: true,
      uniforms: { u_fogNear: start, u_fogFar: 500 },
      colors: { u_fogColor: fog },
    }]),
    // Keep the reduced-resolution shadowed volume pass active with a caster
    // that sits above the camera and sample rays.
    ...(volumetric ? [mesh('Off-axis shadow caster', 'cube', [0, 190, -450], [0.1, 0.1, 0.1], black, { lit: false })] : []),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  // At the ridge's centre the camera ray has 300 units of fog. Measuring
  // from the near clip instead would leave less than the start distance.
  const light = volumetric
    ? -Math.expm1(-density * (distance - start)) * (srgbDecode(fog.r) + phaseHG(1) * intensity * 0.5)
    : srgbDecode(fog.r);
  const rgb = encodeLinear8([light, light, light]);
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 3 }],
    about: 'Perspective fog measures from the eye even when the near clip plane is beyond the fog start' };
}

function distanceFogAfterUpscaling() {
  const id = 'oracle-distance-fog-after-upscaling';
  // Render a 128-pixel design on the 256-pixel surface. The authored TSR pass
  // expands colour before distance fog reads the scene's 128-pixel depth.
  const fog = 0.68;
  const black = [0, 0, 0];
  const doc = scene(id, () => [
    camera({ orthoSize: 64 }),
    mesh('Distant face', 'cube', [0, 0, -201], [1.4, 1, 0.02], black, { lit: false, castShadows: false }),
    mesh('Near face', 'cube', [-32, 0, -101], [0.64, 1, 0.02], black, { lit: false, castShadows: false }),
    volume([
      { type: 'tsr', enabled: true, uniforms: { u_blend: 1, u_objectMotion: 0 } },
      { type: 'distanceFog', enabled: true, uniforms: { u_fogNear: 0, u_fogFar: 200 },
        colors: { u_fogColor: { r: fog, g: fog, b: fog, a: 1 } } },
    ]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const near = srgbDecode(fog) * 0.5;
  const nearRGB = encodeLinear8([near, near, near]);
  const farRGB = encodeLinear8([srgbDecode(fog), srgbDecode(fog), srgbDecode(fog)]);
  const expect = [0.35, 0.65].flatMap(y => [
    { x: 0.25, y, rgb: nearRGB, tol: 3 },
    { x: 0.75, y, rgb: farRGB, tol: 3 },
  ]);
  expect.push({ x: 0.75, y: 0.05, rgb: black, tol: 2 });
  return { id, doc, colorSpace: 'linear', renderResolution: 1, expect,
    about: 'Distance fog reads the corresponding scene depth after temporal upscaling' };
}

function fogCameraPlane(volumetric) {
  const id = volumetric ? 'oracle-volumetric-camera-plane' : 'oracle-distance-fog-camera-plane';
  const distance = 100, density = 0.01, intensity = 0.35;
  const black = [0, 0, 0];
  const fog = { r: 0.4, g: 0.4, b: 0.4, a: 1 };
  const doc = scene(id, () => [
    camera(),
    mesh('Behind the camera plane', 'cube', [-50, 0, distance - 1], [1, 0.8, 0.02], black, { lit: false }),
    mesh('In front of the camera plane', 'cube', [50, 0, -distance - 1], [1, 0.8, 0.02], black, { lit: false }),
    sun(sunAim(0, 180), intensity, undefined, { meshShadows: false }),
    volume([volumetric ? {
      type: 'heightFog', enabled: true,
      uniforms: { u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 1,
        u_volumetric: 1, u_followSun: 1, u_temporal: 0 },
      colors: { u_fogColor: fog },
    } : {
      type: 'distanceFog', enabled: true, uniforms: { u_fogNear: 0, u_fogFar: 200 }, colors: { u_fogColor: fog },
    }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const forward = volumetric
    ? -Math.expm1(-density * distance) * (srgbDecode(fog.r) + phaseHG(1) * intensity * 0.5)
    : srgbDecode(fog.r) * 0.5;
  const expect = [
    { x: 0.25, y: 0.5, rgb: black, tol: 2 },
    { x: 128 / (SIZE - 1), y: 0.5, rgb: encodeLinear8([forward, forward, forward]), tol: 3 },
    { x: 0.75, y: 0.5, rgb: encodeLinear8([forward, forward, forward]), tol: 3 },
  ];
  return { id, doc, colorSpace: 'linear', expect, about: 'Fog starts at the orthographic camera plane' };
}
