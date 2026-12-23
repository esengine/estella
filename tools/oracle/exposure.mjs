// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  exposure.mjs — oracle scenes for Auto Exposure, Bloom and Vignette.
 *
 * Each is looked at through a frame whose light is known: a flat unlit floor filling it (one colour everywhere), or that with a dark
 * patch in the middle. What the effect does to such a frame is closed form:
 *
 *   Vignette      colour x mix(1, 1 - smoothstep(1 - softness, 1, r), intensity), r the distance from the middle in [-1, 1] units.
 *   Bloom         a pyramid that keeps the mean (its weights sum to one), so a uniform frame comes back unchanged through it:
 *                 colour x (1 + intensity x contrib), contrib the soft-knee threshold over the colour's peak channel.
 *   Auto Exposure the exposure that takes the picture's mean log luminance to 18% grey, plus the compensation, held between the
 *                 minimum and maximum, applied as colour x 2^EV.
 */
import { scene, camera, entity, mesh, transform, volume, SIZE } from './scene.mjs';
import { axisAngle, encodeLinear8, encodeGamma8, clamp01, smoothstep, srgbDecode, highlightCompression } from './formulas.mjs';

const fx = (type, uniforms) => ({ type, enabled: true, uniforms });
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const floor = (c) => mesh('Floor', 'cube', [0, 0, 0], [4, 0.1, 4], c, { lit: false });
const frac = (i) => i / (SIZE - 1);

/** A frame that is one colour everywhere: the harness wants that said, and every pixel counted. */
function uniformFrame({ id, colorSpace = 'linear', colour, effects, expected, about, tol = 4 }) {
  const doc = scene(id, () => [camera(), floor(colour), volume(effects)]);
  const rgb = (colorSpace === 'linear' ? encodeLinear8 : encodeGamma8)(expected.map(clamp01));
  return { id, doc, colorSpace, expect: [{ x: 0.5, y: 0.5, rgb, tol }], uniform: true, count: [{ rgb, tol, atLeast: SIZE * SIZE }], about };
}

// ---- vignette --------------------------------------------------------------------------------------------------------------------

function vignette({ id, colorSpace = 'linear', colour, intensity, softness }) {
  const doc = scene(id, () => [camera(), floor(colour), volume([fx('vignette', { u_intensity: intensity, u_softness: softness })])]);
  const probes = [[128, 128], [160, 128], [200, 128], [230, 128], [253, 128], [128, 40], [190, 190], [240, 240], [30, 210]];
  const expect = probes.map(([i, j]) => {
    const u = (i + 0.5) / SIZE, v = (j + 0.5) / SIZE, r = Math.hypot(u * 2 - 1, v * 2 - 1);
    const vig = 1 - smoothstep(1 - softness, 1, r), k = 1 + (vig - 1) * intensity;
    return { x: frac(i), y: frac(j), rgb: (colorSpace === 'linear' ? encodeLinear8 : encodeGamma8)(colour.map((c) => c * k)), tol: 3 };
  });
  return { id, doc, colorSpace, expect, about: `Vignette: colour x mix(1, 1 - smoothstep(1 - ${softness}, 1, r), ${intensity})` };
}

// ---- bloom -----------------------------------------------------------------------------------------------------------------------

/**
 * The soft-knee threshold of the pyramid's prefilter: how much of a colour's light is over the threshold, as a share of it. The
 * brightness it thresholds is the colour's PEAK channel, not its luminance: a saturated colour blooms by its
 * strongest channel. (The effect's older one-pass extract shader thresholds luminance; the pyramid does not use it.)
 */
function bloomContrib(colour, threshold) {
  const b = Math.max(...colour), knee = Math.max(threshold * 0.5, 1e-4);
  let soft = Math.min(Math.max(b - threshold + knee, 0), 2 * knee);
  soft = (soft * soft) / (4 * knee + 0.00001);
  return Math.max(soft, b - threshold) / Math.max(b, 0.00001);
}
function bloomUniform({ id, colorSpace = 'linear', colour, threshold, intensity, radius }) {
  const k = 1 + intensity * bloomContrib(colour, threshold);
  return uniformFrame({
    id, colorSpace, colour, effects: [fx('bloom', { u_threshold: threshold, u_intensity: intensity, u_radius: radius })], expected: colour.map((c) => c * k),
    about: `Bloom over a uniform frame: colour x (1 + ${intensity} x contrib), contrib = ${bloomContrib(colour, threshold).toFixed(3)}`,
  });
}

function bloomHDRComposite() {
  const peak = 65504, threshold = 0.8, compression = 4;
  const ratios = [1, 0.125, 0.0625];
  // The pyramid is fifteen passes with nothing rewritten between them, so WebGPU is handed the whole frame once.
  return { webgpuCounters: { 'webgpu.submits': 1 }, ...uniformFrame({
    id: 'oracle-bloom-hdr-composite', colour: ratios.map(c => c * peak * 0.5),
    effects: [
      fx('bloom', { u_threshold: 0, u_intensity: 4 }),
      fx('highlightCompression', { u_threshold: threshold, u_intensity: compression }),
    ],
    expected: highlightCompression(ratios.map(c => c * peak), compression, threshold), tol: 2,
    about: 'Bloom keeps bright HDR colour representable so the highlight shoulder can preserve its hue',
  }) };
}

function lensEffectBeforeTranslucentSkyGrade(flare = false) {
  const id = flare ? 'oracle-lens-flare-before-sky-grade-pane' : 'oracle-bloom-before-sky-grade-pane';
  const skyGain = 3, threshold = 0.4, intensity = 0.8;
  const rock = [0.03, 0.14, 0.25], coverage = 0.5;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    const rotation = axisAngle([1, 0, 0], 12);
    view.components[0] = transform([0, 0, 0], rotation);
    const pane = mesh('Translucent pane', 'cube', [0, 0, -350], [5, 5, 0.02], rock,
      { lit: false, opaque: false, castShadows: false });
    pane.components[0].data.rotation = rotation;
    pane.components[1].data.color.a = coverage;
    return [view, pane, volume([
      fx('verifySky', { u_intensity: skyGain }),
      flare ? { ...fx('lensFlare', { u_threshold: threshold, u_intensity: intensity, u_ghosts: 1, u_haloWidth: 0, u_chromatic: 0 }),
        colors: { u_tint: { r: 1, g: 1, b: 1, a: 1 } } } : fx('bloom', { u_threshold: threshold, u_intensity: intensity }),
      fx('highlightCompression', { u_threshold: 0, u_intensity: 4 }),
    ])];
  });
  const sky = [0.1, 0.2, 0.9].map(v => v * skyGain);
  const input = sky.map((v, i) => v * (1 - coverage) + rock[i] * coverage);
  const contribution = flare ? lum(input.map(v => Math.max(0, v - threshold))) / lum(input) : bloomContrib(input, threshold);
  const samples = flare ? [[128, 128], [56, 92], [205, 157]] : [[128, 128]];
  const expect = samples.map(([x, y]) => {
    // A single ghost mirrors the uniform source and attenuates it by the cube
    // of the lens's centre weight. Half-resolution interpolation is within tolerance.
    const radial = Math.hypot((x + 0.5) / SIZE - 0.5, (y + 0.5) / SIZE - 0.5);
    const falloff = flare ? (1 - radial / Math.SQRT1_2) ** 3 : 1;
    const glow = input.map(v => v * intensity * contribution * falloff);
    const grade = layer => highlightCompression(layer.map((v, i) => v + glow[i]), 4, 0);
    const foreground = grade(rock), background = grade(sky);
    const rgb = encodeLinear8(background.map((v, i) => v * (1 - coverage) + foreground[i] * coverage));
    return { x: frac(x), y: frac(y), rgb, tol: 3 };
  });
  const uniform = flare ? {} : { uniform: true, count: [{ rgb: expect[0].rgb, tol: 3, atLeast: SIZE * SIZE }] };
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 8, expect, ...uniform,
    about: 'The lens glow is added behind and in front of a translucent pane before the highlight shoulder' };
}

// ---- auto exposure ---------------------------------------------------------------------------------------------------------------

/** The EV the picture settles on for a uniform frame of luminance `l`. */
const settledEv = (l, { bias = 0, minEV = -4, maxEV = 4 }) => Math.min(Math.max(Math.log2(0.18) - Math.log2(l) + bias, minEV), maxEV);
/**
 * The same in a gamma frame. The picture's light is what its codes decode to, so the meter reads that and the gain is of that:
 * a frame of code c comes out as the code of decode(c) x 2^EV, which is what a linear project shows for the same light.
 */
function exposureUniformGamma({ id, colour, params = {} }) {
  const light = colour.map(srgbDecode), ev = settledEv(lum(light), params);
  const shown = encodeLinear8(light.map((c) => clamp01(c * 2 ** ev))).map((code) => code / 255);
  return uniformFrame({
    id, colorSpace: 'gamma', colour, effects: [fx('autoExposure', { u_bias: params.bias ?? 0, u_minEV: params.minEV ?? -4, u_maxEV: params.maxEV ?? 4 })], expected: shown, tol: 5,
    about: `Auto exposure in a gamma frame: the light the codes stand for, taken to 18% grey (EV ${ev.toFixed(2)}), shown as code ${Math.round(shown[0] * 255)}`,
  });
}
function exposureUniform({ id, colour, params = {} }) {
  const ev = settledEv(lum(colour), params);
  return uniformFrame({
    id, colour, effects: [fx('autoExposure', { u_bias: params.bias ?? 0, u_minEV: params.minEV ?? -4, u_maxEV: params.maxEV ?? 4 })], expected: colour.map((c) => c * 2 ** ev), tol: 5,
    about: `Auto exposure on a uniform frame: EV = clamp(log2(0.18 / ${lum(colour).toFixed(3)}) + bias) = ${ev.toFixed(2)}, colour x 2^EV`,
  });
}

/** The same camera keeps its exposure history when moving between volumes. */
function exposureTransition({ id, darkenSpeed = 1, frames, limit }) {
  const dark = 0.04, bright = 0.16, distance = 600;
  const doc = scene(id, () => [
    camera(), floor([dark, dark, dark]),
    mesh('Bright floor', 'cube', [distance, 0, 0], [4, 0.1, 4], [bright, bright, bright], { lit: false }),
    volume([fx('autoExposure', { u_speedDown: darkenSpeed })]),
    ...(limit === undefined ? [] : [volume([fx('autoExposure', { u_maxEV: limit })])]),
  ]);
  if (limit !== undefined) {
    const [pose, post] = doc.entities.at(-1).components;
    pose.data.position = { x: distance, y: 400, z: 0 };
    Object.assign(post.data, { isGlobal: false, priority: 1, shape: 'sphere', size: { x: 100, y: 100, z: 100 }, blendDistance: 0 });
  }
  const target = settledEv(bright, { maxEV: limit });
  const ev = target + (settledEv(dark, {}) - target) * Math.exp(-darkenSpeed * frames / 60);
  const light = bright * 2 ** Math.min(ev, limit ?? 4);
  const rgb = encodeLinear8([light, light, light]);
  const tol = 4;
  const setField = { entity: 0, component: 'Transform', key: 'position.x', value: distance, steps: frames };
  return { id, doc, colorSpace: 'linear', setField, uniform: true, expect: [{ x: 0.5, y: 0.5, rgb, tol }],
    count: [{ rgb, tol, atLeast: SIZE * SIZE }], about: 'Moving from a dark scene into a bright scene with retained exposure history' };
}

function exposureSplitViews(unequal = false) {
  const id = unequal ? 'oracle-exposure-unequal-views' : 'oracle-exposure-split-views';
  const views = [{ x: 0, light: 0.04 }, { x: 600, light: 0.64 }];
  const split = unequal ? 0.625 : 0.5;
  const target = 0.16, frames = 30;
  const doc = scene(id, () => [
    ...views.flatMap(({ x, light }, i) => {
      const eye = camera({ priority: i, viewport: { x: i * split, y: 0, z: i === 0 ? split : 1 - split, w: 1 }, clearFlags: 3 });
      eye.name = i === 0 ? 'Dark view' : 'Bright view';
      eye.components[0].data.position.x = x;
      return [eye, mesh('Floor', 'cube', [x, 0, 0], [4, 0.1, 4], [light, light, light], { lit: false })];
    }),
    ...(unequal ? [mesh('Dimmer floor', 'cube', [1200, 0, 0], [4, 0.1, 4], [target, target, target], { lit: false })] : []),
    volume([fx('autoExposure', unequal ? { u_speedUp: 1 } : {})]),
  ]);
  const ev = settledEv(target, {}) + (settledEv(views[1].light, {}) - settledEv(target, {})) * Math.exp(-frames / 60);
  const brightness = unequal ? target * 2 ** ev : 0.18;
  const expect = [[split / 2, 0.18], [(1 + split) / 2, brightness]].map(([x, light]) =>
    ({ x, y: 0.5, rgb: encodeLinear8([light, light, light]), tol: 4 }));
  const setField = { entity: doc.entities.find(e => e.name === 'Bright view').id,
    component: 'Transform', key: 'position.x', value: 1200, steps: frames };
  const uniform = { uniform: true, count: [{ rgb: expect[0].rgb, tol: 4, atLeast: SIZE * SIZE }] };
  return { id, doc, colorSpace: 'linear', warm: true, steps: 12, expect, ...(unequal ? { setField } : uniform),
    about: unequal ? 'A view keeps its exposure adaptation when another camera renders at a different size'
      : 'Split-screen cameras meter their own scene and keep separate exposure histories' };
}

function exposureReturnToView() {
  const id = 'oracle-exposure-return-to-view';
  const doc = scene(id, () => [
    camera(), floor([0.64, 0.64, 0.64]),
    mesh('Dark floor', 'cube', [600, 0, 0], [4, 0.1, 4], [0.04, 0.04, 0.04], { lit: false }),
    volume([fx('autoExposure', {})]),
  ]);
  const edit = { entity: doc.entities[0].id, component: 'Camera', key: 'isActive' };
  const setField = [
    { ...edit, value: false, steps: 10 },
    { entity: edit.entity, component: 'Transform', key: 'position.x', value: 600, steps: 0 },
    { ...edit, value: true, steps: 1 },
  ];
  const rgb = encodeLinear8([0.18, 0.18, 0.18]);
  const expect = [{ x: 0.5, y: 0.5, rgb, tol: 4 }];
  const count = [{ rgb, tol: 4, atLeast: SIZE * SIZE }];
  return { id, doc, colorSpace: 'linear', warm: true, steps: 12, expect, count, uniform: true, setField,
    about: 'A reactivated camera measures the current scene on its first frame after a gap' };
}

function exposureBrightStripes() {
  const id = 'oracle-exposure-bright-stripes';
  const dark = 0.04, bright = 0.64;
  const size = 1024;
  const doc = scene(id, () => [
    camera(), floor([dark, dark, dark]),
    ...Array.from({ length: 8 }, (_, i) =>
      mesh(`Bright clearing ${i}`, 'cube', [-87.5 + i * 25, 6, 0], [0.125, 0.01, 2],
        [bright, bright, bright], { lit: false })),
    volume([fx('autoExposure', {})]),
  ]);
  // Equal areas make the log mean the geometric mean. The bright stripes lie on
  // the eight old reduction columns, where a sparse measurement missed the dark.
  const gain = 0.18 / Math.sqrt(bright * dark);
  const expect = [[0.125, dark], [0.1875, bright]].map(([x, value]) => ({
    x, y: 0.5, rgb: encodeLinear8([value * gain, value * gain, value * gain]), tol: 3,
  }));
  return { id, doc, colorSpace: 'linear', size, expect, about: 'Average exposure meters both halves of a high-contrast frame at high resolution' };
}

function exposureRepeatedHighlights(shifted) {
  const id = `oracle-exposure-repeated-highlights${shifted ? '-shifted' : ''}`;
  const width = 1024, height = 256, period = 200 / 64;
  const dark = 0.04, bright = 0.64;
  const grey = (v) => [v, v, v];
  const doc = scene(id, () => {
    const view = camera({ orthoSize: 25, clearFlags: 3 });
    if (shifted) view.components[0].data.position.x = period / 2;
    return [
      view, floor(grey(dark)),
      ...Array.from({ length: 65 }, (_, i) =>
        mesh(`Sunlit strip ${i}`, 'cube', [(i + 0.5) * period - 100, 6, 0],
          [period / 200, 0.01, 2], grey(bright), { lit: false })),
      volume([fx('autoExposure', {})]),
    ];
  });
  // A half-period shift moves the highlights without changing their share of the frame or the correct exposure.
  const gain = 0.18 / Math.sqrt(bright * dark);
  const brightX = shifted ? 20 : 20.5;
  const expect = [[brightX, bright], [brightX + 0.5, dark]].map(([x, value]) => ({
    x: x / 64, y: 0.5, rgb: encodeLinear8(grey(value * gain)), tol: 3,
  }));
  return { id, doc, colorSpace: 'linear', width, height, expect,
    about: 'Regular sunlit strips keep stable average exposure when their phase shifts across the metering grid' };
}

function exposureFineHighlights({ shifted = false, portrait = false } = {}) {
  const suffix = portrait ? '-portrait' : shifted ? '-shifted' : '';
  const id = `oracle-exposure-fine-highlights${suffix}`;
  const material = `${id}.esmaterial`;
  const width = portrait ? 256 : 2048, height = portrait ? 2048 : 256;
  const axis = Number(portrait), phase = Number(shifted);
  const doc = scene(id, () => [
    camera({ clearFlags: 3 }),
    mesh('Distant sunlit slats', 'cube', [0, 0, 0], [20, 0.1, 20], [1, 1, 1],
      { lit: false, material: `/scenes/${material}` }),
    volume([fx('autoExposure', {})]),
  ]);
  // One bright pixel every sixteen fills the same area at either phase.
  const gain = 2 ** settledEv(16 ** (1 / 16) * 0.04 ** (15 / 16), {});
  const rgb = encodeLinear8([0.04, 0.04, 0.04].map(value => value * gain));
  return { id, doc, colorSpace: 'linear', width, height,
    expect: [{ x: (width / 2 + 3) / (width - 1), y: (height / 2 + 3) / (height - 1), rgb, tol: 3 }], files: {
    [material]: {
      version: '1.0', type: 'material', shader: 'exposure-fine-highlights.esshader',
      blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_axis: axis, u_phase: phase },
    },
  }, about: 'One-pixel highlights retain the same share of average exposure at 2048 pixels, including after a one-pixel shift' };
}

function exposureHDRSky(striped = false) {
  const id = striped ? 'oracle-exposure-hdr-sky-striped' : 'oracle-exposure-hdr-sky';
  const shade = 0.5, sky = 4096, bias = 1;
  const grey = (v) => [v, v, v];
  // Both layouts have the same luminance distribution. Only the placement in the 16×16 meter changes.
  const highlights = striped
    ? Array.from({ length: 16 }, (_, i) => mesh(`Sky strip ${i}`, 'cube', [-100 + (i + 0.75) * 12.5, 1, 0],
      [0.0625, 0.1, 2], grey(sky), { lit: false }))
    : [mesh('Bright sky', 'cube', [50, 1, 0], [1, 0.1, 2], grey(sky), { lit: false })];
  const doc = scene(id, () => [
    camera(), floor(grey(shade)), ...highlights,
    volume([fx('autoExposure', { u_bias: bias, u_minEV: -10 })]),
  ]);
  const gain = 2 ** settledEv(Math.sqrt(shade * sky), { bias, minEV: -10 });
  const expect = [{ x: striped ? 0.265625 : 0.25, y: 0.5, rgb: encodeLinear8(grey(shade * gain)), tol: 2 }];
  return { id, doc, colorSpace: 'linear', expect, about: 'The exposure meter retains bright HDR sky when a shaded slope shares the frame' };
}

function exposureHDRGain() {
  const id = 'oracle-exposure-hdr-gain';
  const peak = 65504, threshold = 0.8, compression = 4;
  const ratios = [1, 0.125, 0.0625];
  // The dark frame drives the meter to its upper bound while the small bright
  // source still needs to survive that gain intact.
  const doc = scene(id, () => [
    camera(), floor([0.001, 0.001, 0.001]),
    mesh('HDR light', 'cube', [0, 6, 0], [0.2, 0.01, 0.2], ratios.map(c => c * peak * 0.5), { lit: false }),
    volume([
      fx('autoExposure', { u_maxEV: 2 }),
      fx('highlightCompression', { u_threshold: threshold, u_intensity: compression }),
    ]),
  ]);
  const rgb = encodeLinear8(highlightCompression(ratios.map(c => c * peak), compression, threshold));
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 2 }],
    about: 'Positive exposure keeps an HDR highlight representable without changing its channel ratios',
  };
}

function exposureBacklitShadows(black = false) {
  const id = black ? 'oracle-exposure-backlit-black-shadows' : 'oracle-exposure-backlit-shadows';
  const patches = [
    { name: 'Shaded rock', x: -75, light: black ? 0 : 0.001 },
    { name: 'Shaded slope', x: -25, light: 0.003 },
    { name: 'Hazy horizon', x: 25, light: 0.04 },
    { name: 'Bright sky', x: 75, light: 0.64 },
  ];
  const grey = (v) => [v, v, v];
  const doc = scene(id, () => [
    camera(),
    ...patches.map(({ name, x, light }) => mesh(name, 'cube', [x, 0, 0], [0.5, 0.1, 2], grey(light), { lit: false })),
    volume([fx('autoExposure', {})]),
  ]);
  const mean = Math.exp(patches.reduce((sum, { light }) => sum + Math.log(Math.max(light, 2 ** -12)), 0) / patches.length);
  const gain = 2 ** settledEv(mean, {});
  const expect = patches.map(({ x, light }) => ({
    x: (x + 100) / 200, y: 0.5, rgb: encodeLinear8(grey(clamp01(light * gain))), tol: 3,
  }));
  return { id, doc, colorSpace: 'linear', expect,
    about: black ? 'An opaque black shadow contributes at the same metering floor as a nearly black shadow'
      : 'A bright sky and low but nonzero luminance in shadowed terrain both contribute to average exposure' };
}

/**
 * A bright frame with a dark square in the middle. Average and centre metering reduce the full-frame grid of 16x16 blocks.
 * The spot fits entirely inside the dark square, so its expected luminance is simply dark.
 */
function exposureMetered({ id, metering, meterSize = 0.35, bright = 0.8, dark = 0.05, halfPatch = 60 }) {
  // Half-width of the dark square in pixels.
  const lumAt = (px, py) => (Math.abs(px + 0.5 - 128) <= halfPatch && Math.abs(py + 0.5 - 128) <= halfPatch ? dark : bright);
  const tap = (px, py) => (lumAt(px, py) + lumAt(px + 1, py) + lumAt(px, py + 1) + lumAt(px + 1, py + 1)) / 4; // a bilinear tap between four pixels
  const blocks = [];
  for (let ty = 0; ty < 16; ty++) {
    blocks.push([]);
    for (let tx = 0; tx < 16; tx++) {
      let sum = 0, counted = 0;
      for (const oy of [1, 5, 9, 13]) for (const ox of [1, 5, 9, 13]) {
        const l = tap(tx * 16 + ox, ty * 16 + oy);
        if (l > 0) { sum += Math.log2(Math.max(l, 2 ** -12)); counted++; }
      }
      blocks[ty].push({ code: counted ? clamp01((sum / counted + 12) / 20) : 0, share: counted / 16 });
    }
  }
  const bilinear = (u, v, key) => { // a texture read at (u, v) of the 16x16 blocks
    const x = u * 16 - 0.5, y = v * 16 - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx_ = x - x0, fy = y - y0;
    const at = (xx, yy) => blocks[Math.min(15, Math.max(0, yy))][Math.min(15, Math.max(0, xx))][key];
    return (at(x0, y0) * (1 - fx_) + at(x0 + 1, y0) * fx_) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx_) + at(x0 + 1, y0 + 1) * fx_) * fy;
  };
  const extent = metering < 0.5 ? 1 : Math.min(Math.max(meterSize * 2.4, 0.1), 1);
  const weight = (u, v) => {
    if (metering < 0.5) return 1;
    const r = Math.hypot(u - 0.5, v - 0.5) / Math.max(meterSize, 0.02);
    return metering < 1.5 ? Math.exp(-2 * r * r) + 0.04 : r < 1 ? 1 : 0;
  };
  let sum = 0, total = 0;
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const u = 0.5 + (((i + 0.5) / 8) - 0.5) * extent, v = 0.5 + (((j + 0.5) / 8) - 0.5) * extent, w = weight(u, v);
    sum += bilinear(u, v, 'code') * bilinear(u, v, 'share') * w; total += bilinear(u, v, 'share') * w;
  }
  const meanLog = total > 1e-3 ? (sum / total) * 20 - 12 : Math.log2(0.18);
  const ev = metering >= 1.5 ? settledEv(dark, {}) : settledEv(2 ** meanLog, {});
  const doc = scene(id, () => [
    camera(), floor([bright, bright, bright]),
    mesh('Patch', 'cube', [0, 0, 0], [(halfPatch * 2) / 1.28 / 100, 0.15, (halfPatch * 2) / 1.28 / 100], [dark, dark, dark], { lit: false }),
    volume([fx('autoExposure', { u_metering: metering, u_meterSize: meterSize })]),
  ]);
  const expect = [[20, 20], [235, 40], [128, 128], [110, 150]].map(([i, j]) => {
    const l = lumAt(i, j);
    return { x: frac(i), y: frac(j), rgb: encodeLinear8([l * 2 ** ev, l * 2 ** ev, l * 2 ** ev].map(clamp01)), tol: 6 };
  });
  return { id, doc, colorSpace: 'linear', expect, ev, about: `Auto exposure, metering ${metering}: EV ${ev.toFixed(2)} from the meter's mean log luminance` };
}

function exposureSpotDisc() {
  const id = 'oracle-exposure-spot-disc';
  const dark = 0.04, bright = 0.64, radius = 0.2;
  // The cross covers the whole circle. Its bright corners are inside the
  // measurement grid's bounding square but outside the circle.
  const armWidth = 0.58;
  const doc = scene(id, () => [
    camera(), floor([bright, bright, bright]),
    mesh('Horizontal arm', 'cube', [0, 0, 0], [4, 0.15, armWidth], [dark, dark, dark], { lit: false }),
    mesh('Vertical arm', 'cube', [0, 0, 0], [armWidth, 0.16, 4], [dark, dark, dark], { lit: false }),
    volume([fx('autoExposure', { u_metering: 2, u_meterSize: radius })]),
  ]);
  const rgb = encodeLinear8([0.18, 0.18, 0.18]);
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 3 }],
    about: 'Spot exposure meters a disk and excludes the bright corners of its measurement grid' };
}

function exposureBacklitViewport({ portrait = false, metering = 2 } = {}) {
  const mode = metering === 2 ? 'spot' : 'centre';
  const id = `oracle-exposure-${mode}-${portrait ? 'portrait' : 'wide'}`;
  const viewport = portrait ? { x: 0.25, y: 0, z: 0.5, w: 1 } : { x: 0, y: 0.25, z: 1, w: 0.5 };
  // Keep the shadow square tied to the short side of the orthographic view.
  const shadowSize = portrait ? 0.49 : 0.98;
  const doc = scene(id, () => [
    camera({ viewport }),
    floor([0.64, 0.64, 0.64]),
    mesh('Shaded ridge', 'cube', [0, 0, 0], [shadowSize, 0.15, shadowSize], [0.04, 0.04, 0.04], { lit: false }),
    volume([fx('autoExposure', { u_metering: metering, u_meterSize: 0.2 })]),
  ]);
  const rgb = encodeLinear8([0.18, 0.18, 0.18]);
  return { id, doc, colorSpace: 'linear', expect: [{ x: 0.5, y: 0.5, rgb, tol: 3 }],
    about: 'A non-square camera view keeps bright surroundings outside the local meter' };
}

function exposureCentreSmall() {
  const id = 'oracle-exposure-centre-small';
  const meterSize = 0.02, halfPatch = 0.03125;
  const dark = 0.04, bright = 0.64;
  // Integrate the soft meter over its 10% window. Its center is dark, with
  // bright surroundings inside the window contributing at lower weight.
  let sum = 0, total = 0;
  const steps = 256;
  for (let y = 0; y < steps; y++) for (let x = 0; x < steps; x++) {
    const dx = ((x + 0.5) / steps - 0.5) * 0.1;
    const dy = ((y + 0.5) / steps - 0.5) * 0.1;
    const w = Math.exp(-2 * (dx * dx + dy * dy) / meterSize ** 2) + 0.04;
    const inside = Math.abs(dx) < halfPatch && Math.abs(dy) < halfPatch;
    sum += Math.log2(inside ? dark : bright) * w;
    total += w;
  }
  const gain = 2 ** settledEv(2 ** (sum / total), {});
  const expected = dark * gain;
  const doc = scene(id, () => [
    camera(), floor([bright, bright, bright]),
    mesh('Shaded clearing', 'cube', [0, 0, 0], [halfPatch * 4, 0.15, halfPatch * 4],
      [dark, dark, dark], { lit: false }),
    volume([fx('autoExposure', { u_metering: 1, u_meterSize: meterSize })]),
  ]);
  return { id, doc, size: 512, colorSpace: 'linear',
    expect: [{ x: 0.5, y: 0.5, rgb: encodeLinear8([expected, expected, expected]), tol: 4 }],
    about: 'A narrow center-weighted meter preserves the soft falloff around a small shaded subject' };
}


/**
 * A bright square in the middle of a dark frame. The glow round it has no short closed form (it is five levels of a pyramid), but it has
 * to be the same whichever way it is read: mirrored left to right, top to bottom, and across the diagonal (the square is symmetric under
 * all three), so a half-texel that a level carries one way and not the other shows as a pair that differs. And it has to reach: bloom that
 * did nothing would pass every symmetry, so a share of the dark frame must not be pure black.
 */
function bloomSpot({ id, radius = 1 }) {
  const doc = scene(id, () => [camera(), mesh('Spot', 'cube', [0, 0, 0], [0.3125, 0.1, 0.3125], [3, 3, 3], { lit: false }), volume([fx('bloom', { u_threshold: 0.8, u_intensity: 1, u_radius: radius })])]);
  const pairs = [];
  for (const d of [8, 16, 32, 60]) {
    const i = 128 - 20 - d; // d pixels outside the square's edge, to the left; its mirror is on the right
    pairs.push([frac(i), 0.5, frac(SIZE - 1 - i), 0.5]);   // left / right
    pairs.push([0.5, frac(i), 0.5, frac(SIZE - 1 - i)]);   // top / bottom
    pairs.push([frac(i), 0.5, 0.5, frac(i)]);              // across the diagonal
  }
  const symmetry = { id, doc, colorSpace: 'linear', twins: { pairs, tol: 2 } };
  if (radius === 0.5) {
    return { ...symmetry, expect: [
      { x: frac(100), y: 0.5, rgb: [57, 57, 57], tol: 7 },
      { x: frac(48), y: 0.5, rgb: [1, 1, 1], tol: 3 },
    ], about: 'Minimum bloom radius preserves the glow near an HDR light while keeping the distant backdrop dark' };
  }
  const black = [{ rgb: [0, 0, 0], tol: 0, atMost: Math.floor(SIZE * SIZE * 0.88) }];
  return { ...symmetry, count: black, about: 'Bloom of a bright square: symmetric every way, and it spreads' };
}

function bloomThinHighlights(size = SIZE) {
  const id = `oracle-bloom-thin-highlights${size === SIZE ? '' : '-odd'}`;
  const backdrop = [0.005, 0.012, 0.025];
  const strip = (name, pixel, light) => mesh(name, 'cube', [pixel + 0.5 - size / 2, 10, 0],
    [0.01, 0.01, 0.7], [light, light, light], { lit: false });
  const doc = scene(id, () => [
    camera({ orthoSize: size / 2 }), floor(backdrop),
    strip('HDR light', 80, 1.75), strip('Low light', 176, 0.42),
    volume([fx('bloom', { u_threshold: 1.5, u_intensity: 3, u_radius: 1 })]),
  ]);
  return { id, doc, width: size, height: size, colorSpace: 'linear', expect: [
    { x: 81 / (size - 1), y: 128 / (size - 1), rgb: [65, 69, 76], tol: 9 },
    { x: 177 / (size - 1), y: 128 / (size - 1), rgb: encodeLinear8(backdrop), tol: 2 },
  ], about: 'A one-pixel HDR light blooms while a dimmer line, below the threshold, leaves its surroundings unchanged' };
}

function exposureAntialiasedCoverage() {
  const id = 'oracle-exposure-msaa-coverage';
  const dark = 0.04, bright = 0.64;
  const grey = value => [value, value, value];
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: SIZE / 2 }),
    mesh('Shaded surface', 'cube', [-SIZE / 4, 0, 0], [SIZE / 200, 0.01, SIZE / 100], grey(dark), { lit: false }),
    ...Array.from({ length: SIZE / 4 }, (_, i) => mesh('Half-covered bright line', 'cube',
      [2 * i + 0.25, 0, 0], [0.005, 0.01, SIZE / 100], grey(bright), { lit: false })),
    volume([fx('autoExposure', {}), fx('skyAtmosphere', { u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_stars: 0 })]),
  ]);
  // The opaque left half covers four times the area of the half-pixel strips on the right.
  const gain = 0.18 / (dark ** 0.8 * bright ** 0.2);
  return { id, doc, colorSpace: 'linear', warm: true, msaa: 4, expect: [
    { x: frac(64), y: 0.5, rgb: encodeLinear8(grey(dark * gain)), tol: 2 },
    { x: frac(192), y: 0.5, rgb: encodeLinear8(grey(bright * gain * 0.5)), tol: 2 },
    { x: frac(193), y: 0.5, rgb: [0, 0, 0], tol: 2 },
  ], about: 'Automatic exposure meters resolved bright edges in surface light, weighted by their actual coverage' };
}

function exposureSpriteBeforeSky() {
  const id = 'oracle-exposure-sprite-before-sky';
  const dark = 0.0625;
  const grey = value => [value, value, value];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: SIZE / 2 });
    view.components[0] = transform([0, 0, 0]);
    return [
      view, mesh('Shaded wall', 'cube', [-64, 0, -400], [1.28, 2.56, 0.01], grey(dark), { lit: false }),
      entity('Translucent card', [transform([32, 0, -100]), {
        type: 'Sprite', data: { size: { x: 64, y: SIZE }, pivot: { x: 0.5, y: 0.5 },
          color: { r: 1, g: 1, b: 1, a: 0.5 } },
      }]),
      volume([fx('autoExposure', { u_meterSkyWeight: 0 }),
        fx('skyAtmosphere', { u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_stars: 0, u_moon: 0 })]),
    ];
  });
  // The wall covers half the frame, the white card covers another eighth.
  const gain = 0.18 / dark ** 0.8;
  return { id, doc, colorSpace: 'linear', warm: true, expect: [
    { x: frac(64), y: 0.5, rgb: encodeLinear8(grey(dark * gain)), tol: 3 },
    { x: frac(160), y: 0.5, rgb: encodeLinear8(grey(0.5 * gain)), tol: 3 },
    { x: frac(224), y: 0.5, rgb: [0, 0, 0], tol: 2 },
  ], about: 'Ignoring sky still meters a translucent sprite that leaves depth clear before sky composition' };
}

function exposureSkyCoverage(fogged = false, skyWeight = 1) {
  const id = skyWeight < 1 ? 'oracle-exposure-weighted-sky-coverage'
    : fogged ? 'oracle-exposure-fogged-sky-coverage' : 'oracle-exposure-sky-coverage';
  const dark = 0.018, sky = [0.1, 0.2, 0.9], density = 0.004;
  const effects = [fx('verifySky', {})];
  if (fogged) effects.push({
    ...fx('heightFog', { u_density: density, u_heightFalloff: 0, u_skyFog: 0, u_inscatter: 0 }),
    colors: { u_fogColor: { r: 0, g: 0, b: 0, a: 1 } },
  });
  effects.push(fx('autoExposure', skyWeight < 1 ? { u_meterSkyWeight: skyWeight } : {}));
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: SIZE / 2 });
    view.components[0] = transform([0, 0, 0]);
    return [
      view, mesh('Shaded hillside', 'cube', [-SIZE / 4, 0, -400], [SIZE / 200, SIZE / 100, 0.01], [dark, dark, dark], { lit: false }),
      ...Array.from({ length: SIZE / 4 }, (_, i) => mesh('Half-pixel branch', 'cube',
        [2 * i + 0.25, 0, -400], [0.005, SIZE / 100, 0.01], [dark, dark, dark], { lit: false })),
      volume(effects),
    ];
  });
  // The left half is solid. Another eighth of the frame is covered by the
  // branches. A mixed pixel adds half a sample to each side of the meter.
  const ground = dark * Math.exp(fogged ? -density * 399.5 : 0);
  const skyArea = 0.375 * skyWeight;
  const skyShare = skyArea / (0.625 + skyArea);
  const gain = 2 ** settledEv(ground ** (1 - skyShare) * lum(sky) ** skyShare, {});
  return { id, doc, colorSpace: 'linear', warm: true, msaa: 4, expect: [
    { x: frac(64), y: 0.5, rgb: encodeLinear8(sky.map(() => ground * gain)), tol: 3 },
    { x: frac(192), y: 0.5, rgb: encodeLinear8(sky.map(c => (c + ground) * 0.5 * gain)), tol: 3 },
    { x: frac(193), y: 0.5, rgb: encodeLinear8(sky.map(c => c * gain)), tol: 3 },
  ], about: skyWeight < 1 ? 'The configured sky weight applies to both uncovered sky and the sky share of a mixed pixel'
    : 'Exposure gives partially covered sky and shaded surfaces separate weight in the log-luminance meter' };
}

function exposureSkyAfterColorPass() {
  const id = 'oracle-exposure-sky-weight-after-color';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    view.components[0] = transform([0, 0, 0]);
    return [
      view,
      mesh('Shaded ridge', 'cube', [-50, 0, -400], [1, 2, 0.02], [0.04, 0.04, 0.04], { lit: false }),
      volume([fx('verifySky', {}), fx('colorGrade', { u_saturation: 0.95 }),
        fx('autoExposure', { u_meterSkyWeight: 0 })]),
    ];
  });
  return { id, doc, colorSpace: 'linear', warm: true,
    expect: [{ x: 0.25, y: 0.5, rgb: encodeLinear8([0.18, 0.18, 0.18]), tol: 3 }],
    about: 'The meter excludes the sky background even after a colour pass no longer carries the separate sky layer' };
}

function exposureSkyBetweenThinBranches() {
  const id = 'oracle-exposure-sky-between-thin-branches';
  const dark = [0.04, 0.04, 0.04];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: SIZE / 2 });
    view.components[0] = transform([0, 0, 0]);
    return [
      view,
      mesh('Shaded hillside', 'cube', [-SIZE / 4 - 2, 0, -400], [(SIZE / 2 - 4) / 100, SIZE / 100, 0.01], dark, { lit: false }),
      ...[-2.5, 0.5, 3.5].map(x => mesh('Thin branch', 'cube',
        [x, 0, -400], [0.01, SIZE / 100, 0.01], dark, { lit: false })),
      // This pass keeps colour at zero intensity but does not carry separate sky layers.
      volume([fx('verifySky', {}), fx('chromaticAberration', { u_intensity: 0 }),
        fx('autoExposure', { u_meterSkyWeight: 0, u_metering: 2, u_meterSize: 0.02 })]),
    ];
  });
  const rgb = encodeLinear8([0.18, 0.18, 0.18]);
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true,
    expect: [64, 128].map(x => ({ x: frac(x), y: 0.5, rgb, tol: 3 })),
    about: 'Uncovered pixels between thin branches do not meter as terrain when single-sample depth is available' };
}

function exposureGradedSkyCoverage(fused = false) {
  const id = `oracle-exposure-graded-sky-coverage${fused ? '-fused' : ''}`;
  const shade = 0.036, rock = 0.084, contrast = 1.28, coverage = 0.5;
  const applyGrade = value => 0.18 * (value / 0.18) ** contrast;
  const shaded = applyGrade(shade), exposed = applyGrade(rock);
  // The test writes its premultiplied colour directly and supplies coverage in alpha.
  const veiled = applyGrade(shade / coverage);
  const sky = [0.1, 0.2, 0.9].map(applyGrade);
  const compressedSky = fused ? highlightCompression(sky, 1.2, 0.7) : sky;
  const grey = value => [value, value, value];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: SIZE / 2 });
    view.components[0] = transform([0, 0, 0]);
    const veil = mesh('Half-covered distant surface', 'cube', [32, 0, -400], [0.64, 2.56, 0.01], grey(shade), { lit: false });
    veil.components[1].data.color.a = coverage;
    return [view,
      mesh('Shaded slope', 'cube', [-64, 64, -400], [1.28, 1.28, 0.01], grey(shade), { lit: false }),
      mesh('Exposed slope', 'cube', [-64, -64, -400], [1.28, 1.28, 0.01], grey(rock), { lit: false }),
      veil,
      volume([fx('verifySky', {}), fx('colorGrade', { u_contrast: contrast }),
        ...(fused ? [fx('highlightCompression', { u_intensity: 1.2, u_threshold: 0.7 })] : []),
        fx('autoExposure', { u_meterSkyWeight: 0 })]),
    ];
  });
  // The uncovered sky has no meter weight. Of the three equally sized surfaces, the third gives only half its area to the meter.
  const gain = 2 ** settledEv((shaded * exposed * veiled ** coverage) ** (1 / (2 + coverage)), {});
  const mix = compressedSky.map(channel => channel * (1 - coverage) + veiled * coverage);
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 24,
    expect: [[64, 64, grey(shaded)], [64, 192, grey(exposed)], [160, 64, mix], [224, 64, compressedSky]]
      .map(([x, y, rgb]) => ({ x: frac(x), y: frac(y), rgb: encodeLinear8(rgb.map(channel => channel * gain)), tol: 4 })),
    about: 'Grading preserves separately covered sky so a bright background does not darken the terrain meter' };
}

function exposureWithoutSamples(mode) {
  const id = `oracle-exposure-no-samples-${mode}`;
  const bright = 0.42, dark = 0.04;
  const sky = [0.1, 0.2, 0.9];
  const empty = 600, shade = 1200;
  const startsEmpty = mode === 'acquire';
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    view.components[0] = transform([startsEmpty ? empty : 0, 0, 0]);
    return [
      view,
      mesh('Lit ground', 'cube', [0, 0, -400], [4, 4, 0.02], [bright, bright, bright], { lit: false }),
      mesh('Shaded ground', 'cube', [shade, 0, -400], [4, 4, 0.02], [dark, dark, dark], { lit: false }),
      volume([fx('verifySky', {}), fx('autoExposure', { u_meterSkyWeight: 0 })]),
      ...(mode === 'bounds' ? [volume([fx('autoExposure', { u_meterSkyWeight: 0, u_minEV: -0.5 })])] : []),
    ];
  });
  if (mode === 'bounds') {
    const [pose, post] = doc.entities.at(-1).components;
    pose.data.position.x = empty;
    Object.assign(post.data, { isGlobal: false, priority: 1, shape: 'sphere', size: { x: 100, y: 100, z: 100 }, blendDistance: 0 });
  }
  const move = { entity: 0, component: 'Transform', key: 'position.x' };
  const setField = startsEmpty ? [{ ...move, value: shade, steps: 1 }]
    : [{ ...move, value: empty, steps: 90 }];
  const heldEv = settledEv(bright, {});
  if (mode === 'resume') setField.push({ ...move, value: shade, steps: 1 });
  const target = settledEv(dark, {});
  const resumed = target + (heldEv - target) * Math.exp(-3 / 60);
  const rgb = encodeLinear8(mode === 'hold' || mode === 'bounds'
    ? sky.map(c => c * 2 ** (mode === 'bounds' ? Math.max(heldEv, -0.5) : heldEv))
    : [dark, dark, dark].map(c => c * 2 ** (startsEmpty ? target : resumed)));
  const tol = 3;
  return { id, doc, setField, colorSpace: 'linear', warm: true, uniform: true,
    expect: [{ x: 0.5, y: 0.5, rgb, tol }], count: [{ rgb, tol, atLeast: SIZE * SIZE }],
    about: startsEmpty ? 'An all-sky start takes its first actual exposure from the ground when it enters the view'
      : mode === 'resume' ? 'Exposure resumes adapting from the last measured view after a sky-only interval'
      : mode === 'bounds' ? 'A sky-only interval still respects new exposure bounds'
      : 'Exposure holds its last measured value while only excluded sky is visible' };
}

export const EXPOSURE_SCENES = [
  exposureAntialiasedCoverage(),
  exposureSpriteBeforeSky(),
  exposureSkyCoverage(),
  exposureSkyCoverage(true),
  exposureSkyCoverage(false, 0.25),
  exposureSkyAfterColorPass(),
  exposureSkyBetweenThinBranches(),
  exposureGradedSkyCoverage(),
  exposureGradedSkyCoverage(true),
  exposureWithoutSamples('hold'),
  exposureWithoutSamples('resume'),
  exposureWithoutSamples('acquire'),
  exposureWithoutSamples('bounds'),
  vignette({ id: 'oracle-vignette', colour: [0.5, 0.5, 0.5], intensity: 0.8, softness: 0.6 }),
  vignette({ id: 'oracle-vignette-hard', colour: [0.7, 0.4, 0.2], intensity: 1, softness: 0.2 }),
  bloomUniform({ id: 'oracle-bloom-knee', colour: [0.5, 0.5, 0.5], threshold: 0.4, intensity: 1.0, radius: 1 }),
  bloomUniform({ id: 'oracle-bloom-colour', colour: [0.6, 0.4, 0.2], threshold: 0.3, intensity: 1.2, radius: 1 }),
  bloomUniform({ id: 'oracle-bloom-radius', colour: [0.5, 0.5, 0.5], threshold: 0.4, intensity: 1.0, radius: 4 }),
  bloomUniform({ id: 'oracle-bloom-over', colour: [0.7, 0.7, 0.7], threshold: 0.2, intensity: 0.5, radius: 1 }),
  bloomUniform({ id: 'oracle-bloom-below', colour: [0.2, 0.2, 0.2], threshold: 0.6, intensity: 2, radius: 1 }),
  bloomHDRComposite(),
  lensEffectBeforeTranslucentSkyGrade(),
  lensEffectBeforeTranslucentSkyGrade(true),
  exposureUniform({ id: 'oracle-exposure-mid', colour: [0.5, 0.5, 0.5] }),
  exposureSplitViews(),
  exposureSplitViews(true),
  exposureReturnToView(),
  exposureUniform({ id: 'oracle-exposure-bias', colour: [0.5, 0.5, 0.5], params: { bias: 1 } }),
  exposureUniform({ id: 'oracle-exposure-dark-clamp', colour: [0.01, 0.01, 0.01], params: { maxEV: 2 } }),
  exposureUniform({ id: 'oracle-exposure-bright-clamp', colour: [4, 4, 4] }),
  exposureTransition({ id: 'oracle-exposure-darken', frames: 30 }),
  exposureTransition({ id: 'oracle-exposure-darken-fast', frames: 30, darkenSpeed: 3 }),
  exposureTransition({ id: 'oracle-exposure-volume-bound', frames: 1, limit: 0 }),
  exposureMetered({ id: 'oracle-exposure-average', metering: 0 }),
  exposureFineHighlights(),
  exposureFineHighlights({ shifted: true }),
  exposureFineHighlights({ portrait: true }),
  exposureBrightStripes(),
  exposureRepeatedHighlights(false),
  exposureRepeatedHighlights(true),
  exposureHDRSky(),
  exposureHDRSky(true),
  exposureHDRGain(),
  exposureBacklitShadows(),
  exposureBacklitShadows(true),
  exposureMetered({ id: 'oracle-exposure-centre', metering: 1, meterSize: 0.3 }),
  exposureCentreSmall(),
  exposureMetered({ id: 'oracle-exposure-spot', metering: 2, meterSize: 0.2 }),
  exposureMetered({ id: 'oracle-exposure-spot-small', metering: 2, meterSize: 0.02, halfPatch: 6, bright: 0.22, dark: 0.08 }),
  exposureSpotDisc(),
  exposureBacklitViewport(),
  exposureBacklitViewport({ portrait: true }),
  exposureBacklitViewport({ metering: 1 }),
  bloomSpot({ id: 'oracle-bloom-spot' }),
  bloomSpot({ id: 'oracle-bloom-spot-tight', radius: 0.5 }),
  bloomThinHighlights(),
  bloomThinHighlights(257),
  vignette({ id: 'oracle-vignette-gamma', colorSpace: 'gamma', colour: [0.5, 0.5, 0.5], intensity: 0.8, softness: 0.6 }),
  exposureUniformGamma({ id: 'oracle-exposure-mid-gamma', colour: [0.5, 0.5, 0.5] }),
  exposureUniformGamma({ id: 'oracle-exposure-dim-gamma', colour: [0.2, 0.2, 0.2] }),
  exposureUniformGamma({ id: 'oracle-exposure-bias-gamma', colour: [0.5, 0.5, 0.5], params: { bias: -1 } }),
  bloomUniform({ id: 'oracle-bloom-knee-gamma', colorSpace: 'gamma', colour: [0.5, 0.5, 0.5], threshold: 0.4, intensity: 1.0, radius: 1 }),
];
