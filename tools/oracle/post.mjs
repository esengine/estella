// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  post.mjs — oracle scenes for the output stage: encoding, tone mapping, exposure, grade and fog.
 *
 * Eight flat unlit patches, each a known linear colour, so what reaches the screen is the chain under test and nothing else:
 * `unlit colour -> effects -> output transform -> sRGB encode`. Each expectation applies the published curve (or, for the
 * engine's own effects, the formula their shader source states) to the patch colour; no frame was read to write it.
 */
import { scene, camera, entity, transform, mesh, volume, ambient, probe, probeFrom, SIZE, HALF } from './scene.mjs';
import { encodeLinear8, encodeGamma8, clamp01, acesNarkowicz, pbrNeutral, srgbDecode, srgbEncode, scale, smoothstep, axisAngle, highlightCompression } from './formulas.mjs';

const SLOTS = [[-75, -50], [-25, -50], [25, -50], [75, -50], [-75, 50], [-25, 50], [25, 50], [75, 50]];

/** Greys across the range a tone mapper has to handle, the top three above 1 (HDR). */
const GREYS = [0.01, 0.05, 0.18, 0.5, 1, 2, 4, 8].map((v) => [v, v, v]);
/** Saturated and mixed colours, where a per-channel curve and a luma-based grade differ. */
const COLOURS = [[0.8, 0.1, 0.05], [0.05, 0.6, 0.1], [0.05, 0.1, 0.9], [0.9, 0.7, 0.1], [0.5, 0.5, 0.5], [0.2, 0.3, 0.4], [0.02, 0.4, 0.35], [1.5, 0.6, 0.2]];

function pixelPerfectSplitQualityScale() {
  const id = 'oracle-pixel-perfect-split-quality-scale';
  const width = 241, height = 120, colour = [0.16, 0.82, 0.9];
  const stripes = [-9, -7, -5, -3, -1, 1, 3, 5, 7, 9];
  const doc = scene(id, () => {
    const views = [0, 0.5].map((x, priority) => {
      const cam = camera({ orthoSize: 20, pixelPerfect: true, clearFlags: 3, priority,
        viewport: { x, y: 0, z: 0.5, w: 1 } });
      cam.components[0] = transform([0.2, 0, 0]);
      return cam;
    });
    return [...views, ...stripes.map(x => mesh(`Stripe ${x}`, 'cube', [x + 0.5, 0, -10], [0.01, 0.2, 0.01],
      colour, { lit: false, castShadows: false }))];
  });
  // Each view has three screen pixels per unit. Their odd/even widths cause
  // the snapped world origin to land at different offsets within the panes.
  const expect = [60, 180].flatMap(origin => {
    const row = [];
    for (let dx = -30; dx < 32; dx++) {
      const rgb = stripes.includes(Math.floor(dx / 3)) ? encodeGamma8(colour) : [0, 0, 0];
      row.push({ x: (origin + dx) / (width - 1), y: 60 / (height - 1), rgb, tol: 3 });
    }
    return row;
  });
  return { id, doc, width, height, colorSpace: 'gamma', msaa: 1, expect,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { renderScale: 0.5 } } },
    about: 'Both pixel-perfect panes keep every one-unit stripe three pixels wide under the low quality profile' };
}

/**
 * A full-resolution layer (`fullResolutionLayers`) under a half-size render: stripes one screen pixel wide, on that layer, are drawn
 * after the chain at the screen's size, so every other column stays white and the ones between stay black; drawn in the scene at
 * half size and scaled up they would be a grey wash. A red slab on the plain layer, nearer the camera, covers the stripes' far
 * half: the layer is depth-tested against the scene, so there it is red.
 */
function fullResolutionLayer(id = 'oracle-full-resolution-layer', stops = 0) {
  const white = [1, 1, 1], red = [0.9, 0.05, 0.05];
  // A grade's exposure scales the scene, and the layer takes it too: both come out at 2^stops.
  const gain = 2 ** stops;
  const pixel = (2 * HALF) / SIZE;
  const columns = [];
  for (let c = 100; c < 156; c += 2) columns.push(c);
  const centreOf = (c) => ((c + 0.5) / SIZE - 0.5) * 2 * HALF;
  const doc = scene(id, () => [
    camera(),
    ...columns.map(c => mesh(`Stripe ${c}`, 'cube', [centreOf(c), 0, 0], [pixel / 100, 0.01, 0.8], white,
      { lit: false, castShadows: false, layer: 1 })),
    mesh('Slab', 'cube', [0, 20, 30], [0.6, 0.01, 0.2], red, { lit: false, castShadows: false, layer: 0 }),
    ...(stops !== 0 ? [volume([fx('colorGrade', { u_exposure: stops })])] : []),
  ]);
  const expect = [];
  for (let c = 100; c < 156; c++) {
    const x = centreOf(c);
    expect.push({ ...probe(x, -20), rgb: encodeGamma8(columns.includes(c) ? white.map(v => v * gain) : [0, 0, 0]), tol: 6 });
    expect.push({ ...probe(x, 30), rgb: encodeGamma8(red.map(v => v * gain)), tol: 6 });
  }
  return { id, doc, colorSpace: 'gamma', msaa: 1, expect, fullResolutionLayers: 1 << 1,
    quality: { mode: 'low', asyncShaderCompile: false, profiles: { low: { renderScale: 0.5, msaaSamples: 1 } } },
    about: stops === 0
      ? 'Layer 1 drawn at full resolution after a half-size scene: one-pixel stripes stay black and white, and the nearer red slab on the scene hides them'
      : 'A grade\'s exposure scales the full-resolution layer as it does the scene: the stripes and the slab both at half' };
}

function sharpenAfterUpscaling() {
  const id = 'oracle-sharpen-after-upscaling';
  const red = [0.65, 0.1, 0], green = [0.05, 0.75, 0.1];
  // The design rounds to 2 by 32 pixels on this narrow view. The horizontal
  // upscale ratio cannot also recover its height of 241 pixels.
  const doc = scene(id, () => [
    camera({ orthoSize: 16 }),
    mesh('Upper band', 'cube', [0, 10, -100], [0.1, 0.2, 0.02], red, { lit: false, castShadows: false }),
    mesh('Lower band', 'cube', [0, -10, -100], [0.1, 0.2, 0.02], green, { lit: false, castShadows: false }),
    volume([fx('tsr', { u_blend: 1, u_objectMotion: 0 }), fx('sharpen', { u_intensity: 1, u_limit: 0 })]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const expect = [0.02, 0.12, 0.25, 0.4, 0.6, 0.75, 0.88, 0.98].map(y => ({
    x: 0.5, y, rgb: encodeLinear8(y < 0.5 ? red : green), tol: 3,
  }));
  return { id, doc, width: 17, height: 241, colorSpace: 'linear', renderResolution: 1, expect,
    about: 'Sharpen keeps the temporal upscaler’s exact portrait dimensions on both backend paths' };
}

function sharpenHDRSilhouette() {
  const id = 'oracle-sharpen-hdr-silhouette';
  const colour = [48000, 22000, 12000], strength = 4, exposure = -2;
  const doc = scene(id, () => [
    camera({ orthoSize: SIZE / 2, clearFlags: 3 }),
    mesh('Bright panel', 'cube', [0, 0, 0], [1, 0.02, 1.2], colour, { lit: false }),
    volume([
      fx('sharpen', { u_intensity: 1, u_limit: 1 }),
      // Keep the shoulder separate from the sharpen pass on the fragment backend as well.
      fx('lensDistortion', { u_strength: 0, u_zoom: 1 }),
      fx('highlightCompression', { u_threshold: 0, u_intensity: strength }),
      fx('colorGrade', { u_exposure: exposure }),
    ]),
  ]);
  const first = SIZE / 2 - 50, last = SIZE / 2 + 49;
  const edge = scale(colour, 65504 / colour[0]);
  const graded = rgb => encodeLinear8(scale(highlightCompression(rgb, strength, 0), 2 ** exposure));
  const expect = [[first - 1, [0, 0, 0]], [first, edge], [first + 1, colour], [last, edge], [last + 1, [0, 0, 0]]]
    .map(([x, rgb]) => ({ x: x / (SIZE - 1), y: (SIZE / 2) / (SIZE - 1), rgb: graded(rgb), tol: 3 }));
  return { id, doc, colorSpace: 'linear', msaa: 1, warm: true, steps: 8, expect,
    about: 'Compute and fragment sharpening preserve the hue of HDR edges before a later highlight shoulder' };
}

/**
 * @param tops  patch heights above the floor line; the camera looks down at each patch's top face
 * @param out   (linear rgb, slot index) -> linear rgb the frame should end as, before the sRGB encode
 */
function patches({ id, colorSpace = 'linear', colours, tops, effects, outputTransform, out, tol = 3, about, perspective = false, ambientIntensity = 0, uniform = false }) {
  const doc = scene(id, () => [
    camera(perspective ? { projectionType: 0, fov: 40 } : {}),
    ...colours.map((c, i) => {
      const top = tops?.[i] ?? 10;
      return mesh(`Patch${i}`, 'cube', [SLOTS[i][0], top / 2, SLOTS[i][1]], [0.4, top / 100, 0.4], c, { lit: false });
    }),
    ...(effects ? [volume(effects)] : []),
    ...(ambientIntensity > 0 ? [ambient(ambientIntensity)] : []),
  ]);
  const expect = colours.map((c, i) => {
    const p = perspective ? probeFrom(...SLOTS[i], 400 - (tops?.[i] ?? 10), 40) : probe(...SLOTS[i]);
    // A gamma frame holds codes, none over 1: a colour brighter than that is white before any effect sees it.
    return { x: p.x, y: p.y, rgb: colorSpace === 'linear' ? encodeLinear8(out(c, i, SLOTS[i])) : encodeGamma8(out(c.map(clamp01), i, SLOTS[i])), tol };
  });
  // A grade that sends every input to one value fills the frame with it: declared, or the frame reads as a bare clear.
  const oneColour = uniform ? { uniform: true, count: [{ rgb: expect[0].rgb, tol, atLeast: SIZE * SIZE }] } : {};
  return { id, doc, colorSpace, outputTransform, expect, ...oneColour, about };
}

const SIGNED_HDR = [[-0.2, -0.1, -0.05], [-0.2, 0.03, 0.18], [1.5, 0.6, 0.2]];

function gradeHDR(fused) {
  const contrast = 2, strength = 4;
  const gradeEffects = [
    fx('colorGrade', { u_contrast: contrast }),
    ...(fused ? [fx('vignette', { u_intensity: 0.05, u_softness: 1 })] : []),
  ];
  return patches({
    id: `oracle-grade-hdr-${fused ? 'fused' : 'single'}`,
    colours: [[240, 127, 64], [64, 240, 127], [127, 64, 240], [0.4, 0.35, 0.25]],
    effects: [
      ...gradeEffects,
      // Force a render target between the grade and the highlight shoulder.
      fx('chromaticAberration', { u_intensity: 0 }),
      fx('highlightCompression', { u_threshold: 0, u_intensity: strength }),
    ],
    out: (rgb, _index, [x, z]) => {
      const radius = Math.hypot(x / 100, z / 100);
      const vignette = fused ? 1 - 0.05 * smoothstep(0, 1, radius) : 1;
      const graded = grade(rgb, { contrast }).map(v => v * vignette);
      const limit = Math.min(1, 65504 / Math.max(...graded));
      return highlightCompression(scale(graded, limit), strength, 0);
    },
    about: 'Bright linear grades keep their channel ratios through a half-float pass before highlight compression',
  });
}

// For grey inputs the fitted ACES colour transforms preserve the scalar.
const acesFitGrey = v => clamp01((v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081));

function signedToneMap(outputTransform, fitted = false) {
  const manual = outputTransform === 'none';
  const curve = outputTransform === 'neutral' ? pbrNeutral : perChannel(fitted ? acesFitGrey : acesNarkowicz);
  return patches({
    id: manual ? `oracle-tonemap${fitted ? '-fitted' : ''}-signed-hdr` : `oracle-output-${outputTransform}-signed-hdr`,
    colours: fitted ? [-0.2, 0.18, 2].map(v => [v, v, v]) : SIGNED_HDR,
    outputTransform, ...(manual ? { effects: [fx('tonemap', { u_curve: fitted ? 1 : 0 })] } : {}),
    out: c => curve(c.map(channel => Math.max(0, channel))),
    about: 'Tone mapping keeps below-black HDR channels from adding light to dark pixels',
  });
}

function gammaToneMap(mode) {
  const fitted = mode === 'fitted';
  const manual = fitted || mode === 'tonemap';
  const exposure = manual ? 0.75 : 0;
  const colours = fitted ? GREYS.slice(0, 4) : [GREYS[2], COLOURS[0], COLOURS[5], COLOURS[2]];
  const curve = mode === 'neutral' ? pbrNeutral : perChannel(fitted ? acesFitGrey : acesNarkowicz);
  return patches({
    id: `oracle-tonemap-gamma-${mode}`,
    colorSpace: 'gamma', colours: colours.map(c => c.map(srgbEncode)),
    ...(manual ? { effects: [fx('tonemap', { u_exposure: exposure, u_curve: fitted ? 1 : 0 })] } : { outputTransform: mode }),
    out: c => curve(scale(c.map(srgbDecode), 2 ** exposure)).map(srgbEncode),
    about: 'Tone mapping applies the linear-light curve and encodes the result in a gamma project',
  });
}

function sceneLut({ id, colorSpace = 'linear', bound = true }) {
  const linear = colorSpace === 'linear';
  const colours = linear ? [[0.08, 0.25, 0.6], [1.5, 0.1, 0.4], [5.5, 1.3, 3.5], [0.3, 2, 5]] : COLOURS.slice(0, 4);
  const lut = fx('lutGrade', { u_intensity: 1 });
  if (bound) lut.textures = { u_lut: '/scenes/lut-grade/lut.png' };
  return {
    ...patches({
      id, colorSpace, colours, outputTransform: linear ? 'neutral' : undefined, effects: [lut],
      out: c => {
        // The fixture table exchanges red and blue and leaves green alone.
        const graded = bound ? [c[2], c[1], c[0]] : c;
        return linear ? pbrNeutral(graded) : graded;
      },
      about: bound ? 'The scene LUT exchanges channels while retaining the exposure of HDR colours'
        : 'An unbound scene LUT leaves the picture alone',
    }),
    play: true, warm: true, steps: 12,
  };
}

function displayLutOnly() {
  const lut = { ...fx('displayLut', { u_intensity: 1 }), textures: { u_lut: '/scenes/lut-grade/lut.png' } };
  return {
    ...patches({
      id: 'oracle-display-lut-only', colorSpace: 'linear', colours: COLOURS.slice(0, 4), effects: [lut],
      out: ([red, green, blue]) => [blue, green, red],
      about: 'A camera with only a display LUT exchanges red and blue after encoding',
    }),
    play: true, warm: true, steps: 12,
  };
}

function sceneLutHdrRamp() {
  const id = 'oracle-scene-lut-hdr-ramp';
  const material = `${id}.esmaterial`;
  const doc = scene(id, () => [
    camera(),
    mesh('HDR ramp', 'cube', [0, 0, 0], [4, 0.1, 4], [1, 1, 1], { lit: false, material: `/scenes/${material}` }),
    volume([{ ...fx('lutGrade', { u_intensity: 1 }), textures: { u_lut: '/scenes/lut-grade/lut.png' } }]),
  ]);
  const expect = Array.from({ length: SIZE / 2 }, (_, i) => {
    const x = i + SIZE / 4;
    const blue = 1.6 * (x + 0.5) / SIZE;
    // The LUT exchanges red and blue. Constant HDR red lands on the last column
    // of each slice, so sampling across a slice edge makes an otherwise smooth ramp jump.
    return { x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8(pbrNeutral([blue, 0.24, 1.6])), tol: 3 };
  });
  return { id, doc, colorSpace: 'linear', outputTransform: 'neutral', play: true, warm: true, steps: 12, expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'scene-lut-hdr-ramp.esshader', blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: {} } },
    about: 'A graded HDR ramp stays continuous as its blue component crosses LUT slices' };
}

function linearAtlasData() {
  const id = 'oracle-linear-atlas-data';
  const material = `${id}.esmaterial`;
  const doc = scene(id, () => [
    camera(),
    mesh('Data atlas', 'cube', [0, 0, 0], [4, 0.1, 4], [1, 1, 1], { lit: false, material: `/scenes/${material}` }),
  ]);
  // Take each tile's last texel on either side of the screen-space UV jump.
  // The unmipped fixture stores blue slice number in red and the red coordinate in blue.
  const expect = [4, 8, 10, 12, 15, 21, 23, 26].flatMap(slice => {
    const edge = Math.ceil(slice * SIZE / 31 - 0.5);
    return [edge - 1, edge].map(x => ({
      x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8([Math.floor((x + 0.5) * 31 / SIZE) / 31, 0.24, 1]), tol: 3,
    }));
  });
  return { id, doc, colorSpace: 'linear', runtimeTextures: true, play: true, warm: true, steps: 12, expect,
    files: { [material]: { version: '1.0', type: 'material', shader: 'linear-atlas-data.esshader', blendMode: 0,
      depthTest: true, depthWrite: true, cull: 0, properties: { u_atlas: '/scenes/lut-grade/lut.png' } } },
    about: 'A linear-filtered data atlas without mipmaps keeps its edge texels when UVs jump between tiles' };
}

const fx = (type, uniforms, colors) => ({ type, enabled: true, uniforms, ...(colors ? { colors } : {}) });
const perChannel = (f) => (c) => c.map(f);
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

function parentedLocalVolume() {
  const id = 'oracle-parented-post-process-volume';
  const gray = [0.18, 0.18, 0.18];
  const doc = scene(id, () => {
    const parent = entity('Moving frame', [transform([100, 0, 0])]);
    const local = volume([fx('colorGrade', { u_exposure: 1 })]);
    local.components[0] = transform([5, 0, 0]);
    Object.assign(local.components[1].data, { isGlobal: false, shape: 'box', size: { x: 10, y: 10, z: 10 } });
    local.parent = parent.id;
    parent.children.push(local.id);
    const views = [105, 5].flatMap((x, i) => {
      const view = camera({ projectionType: 0, fov: 60, clearFlags: 3, priority: i,
        viewport: { x: i * 0.5, y: 0, z: 0.5, w: 1 } });
      view.name = i === 0 ? 'World position' : 'Local position';
      view.components[0] = transform([x, 0, 0], { x: 0, y: 0, z: 0, w: 1 });
      return [view, mesh(`Panel ${i}`, 'cube', [x, 0, -100], [0.5, 0.6, 0.02], gray, { lit: false })];
    });
    return [parent, local, ...views];
  });
  return { id, doc, colorSpace: 'linear', expect: [
    { x: 0.25, y: 0.5, rgb: encodeLinear8(scale(gray, 2)), tol: 3 },
    { x: 0.75, y: 0.5, rgb: encodeLinear8(gray), tol: 3 },
  ], about: 'The local volume grades the view at its parent-composed world position' };
}

function rebasedLocalVolume(moved) {
  const id = `oracle-rebased-local-volume${moved ? '-moved' : ''}`;
  const colors = [[0.09, 0.16, 0.24], [0.23, 0.11, 0.05], [0.06, 0.22, 0.12]];
  let view;
  const doc = scene(id, () => {
    const root = entity('World anchor', [transform([100000000, 0, 0])]);
    view = camera({ orthoSize: 6, clearFlags: 3 });
    view.components[0] = transform([1.5, 0, 10]);
    const look = volume([fx('colorGrade', { u_exposure: 1.5 })]);
    look.components[0] = transform([1.5, 0, 10]);
    Object.assign(look.components[1].data, {
      isGlobal: false, shape: 'box', size: { x: 1, y: 2, z: 2 }, blendDistance: 0,
    });
    const panels = colors.map((color, i) => mesh(`Surface ${i + 1}`, 'cube', [0, 4 - i * 4, 0],
      [0.185 - i * 0.014, 0.035, 0.012], color, { lit: false, castShadows: false }));
    const children = [view, look, ...panels];
    root.children = children.map(child => child.id);
    for (const child of children) child.parent = root.id;
    return [view, root, look, ...panels];
  });
  return { id, doc, colorSpace: 'linear', originStep: 2, warm: true,
    ...(moved ? { setField: { entity: view.id, component: 'Transform', key: 'position.x', value: -1.5, steps: 3 } } : {}),
    expect: colors.map((color, i) => ({ x: 0.5, y: (1 + i * 2) / 6,
      rgb: encodeLinear8(scale(color, moved ? 1 : 2 ** 1.5)), tol: 5 })),
    about: moved ? 'Leaving a local look switches it off as the camera changes render origin'
      : 'A local post-process volume retains its parent-relative position after rebasing',
  };
}

function localGradeDefaults() {
  const id = 'oracle-local-grade-defaults';
  const exposure = -0.25, contrast = 0.5, saturation = 0.3;
  // The eye is 80 units outside the box, at 20% of the local effect's influence.
  const factor = 0.2;
  const oracle = patches({ id, colours: COLOURS, effects: [fx('colorGrade', { u_exposure: exposure })],
    out: c => grade(c, { exposure, contrast: 1 + (contrast - 1) * factor, saturation: 1 + (saturation - 1) * factor }),
    about: 'A local grade fades from the active global grade’s implicit contrast and saturation defaults' });
  const next = oracle.doc.entities.length;
  oracle.doc.entities.push({ id: next, name: 'Local grade', parent: null, children: [], visible: true, components: [
    transform([100, 400, 0]),
    { type: 'PostProcessVolume', data: { isGlobal: false, priority: 1, weight: 1, shape: 'box', size: { x: 20, y: 20, z: 20 },
      blendDistance: 100, effects: [fx('colorGrade', { u_contrast: contrast, u_saturation: saturation })] } },
  ] });
  return oracle;
}

const HIGHLIGHT_PATCHES = [[0.03, 0.05, 0.08], [0.18, 0.18, 0.18], [0.39, 0.25, 0.2], [0.4, 0.4, 0.4],
  [0.7, 0.35, 0.2], [0.95, 0.95, 0.95], [1.5, 0.9, 0.2], [4, 0.8, 0.15]];

/** The shader's colour grade, step by step, for a linear-light frame (see PP Color Grade in postprocess/sources/basic.ts). */
function grade(c, { exposure = 0, contrast = 1, saturation = 1, temperature = 0, tint = 0 }, colorSpace = 'linear') {
  let v = scale(c, 2 ** exposure);
  v = [v[0] * (1 + temperature * 0.2), v[1] * (1 + tint * 0.2), v[2] * (1 - temperature * 0.2)];
  // Mid-grey is 0.18 of linear light and 0.5 of a gamma-encoded picture, which gets a straight line through it.
  const linearContrast = (x) => contrast === 0 ? 0.18 : 0.18 * Math.pow(Math.max(x, 0) / 0.18, contrast);
  v = v.map((x) => (colorSpace === 'linear' ? linearContrast(x) : (x - 0.5) * contrast + 0.5));
  const l = lum(v);
  v = v.map((x) => l + (x - l) * saturation);
  // A linear frame's highlights go on past 1 to the later passes and the output transform (the shader keeps max(c, 0)); a gamma frame's
  // codes stop at 1.
  return v.map(colorSpace === 'linear' ? (x) => Math.max(x, 0) : clamp01);
}

// Distance fog: the distance from the eye. An orthographic camera's eye is the plane it stands in (y = 400), so the distance to a patch is
// the vertical drop to its top face. (Before the fog measured from the projection's far-behind plane it had every patch fully fogged.)
const FOG_TOPS = [5, 45, 85, 125, 165, 205, 245, 285];
const FOG = { near: 100, far: 400, intensity: 0.9, colour: [0.6, 0.7, 0.8] };
/** A colour an effect is given is authored as sRGB: a linear-light frame decodes it, a gamma frame uses it as it is. */
const authored = (colorSpace, c) => (colorSpace === 'linear' ? c.map(srgbDecode) : c);
const fogMix = (c, top, colorSpace = 'linear') => {
  const t = clamp01((400 - top - FOG.near) / (FOG.far - FOG.near)) * FOG.intensity;
  const fog = authored(colorSpace, FOG.colour);
  return c.map((x, k) => x + (fog[k] - x) * t);
};


// Height fog: an exponential-density slab, rho(y) = density * exp(-falloff * (y - base)), integrated along the view ray. The camera looks
// straight down, so the ray runs from the eye plane (y = 400) to the patch top and the optical depth is closed form:
// tau = density / falloff * (exp(-falloff * (top - base)) - exp(-falloff * (400 - base))), and the fog covers 1 - exp(-tau).
// The fall-off is slow on purpose: the part of the ray between the camera plane and a start far behind it is thin air only when the
// density has died away by then, and this one has not, so a ray that begins too far back shows as too much fog.
const HEIGHT_FOG = { density: 0.004, falloff: 0.002, base: 0, colour: [0.55, 0.65, 0.8] };
const heightFogMix = (c, top, colorSpace = 'linear', fogSettings = HEIGHT_FOG, eye = 400) => {
  const { density, falloff, base, colour } = fogSettings;
  const tau = (density / falloff) * (Math.exp(-falloff * (top - base)) - Math.exp(-falloff * (eye - base)));
  const amount = 1 - Math.exp(-tau);
  const fog = authored(colorSpace, colour);
  return c.map((x, k) => x + (fog[k] - x) * amount);
};

function highAltitudeFog() {
  const eye = 1000;
  const settings = { ...HEIGHT_FOG, density: 0.05, falloff: 0.1 };
  const tops = [1, 4, 8, 12, 20, 30, 45, 60];
  const oracle = patches({
    id: 'oracle-height-fog-high-altitude', colours: tops.map(() => [0.1, 0.1, 0.1]), tops, tol: 3,
    effects: [fx('heightFog', { u_density: settings.density, u_heightFalloff: settings.falloff, u_baseHeight: settings.base, u_inscatter: 0 },
      { u_fogColor: { r: settings.colour[0], g: settings.colour[1], b: settings.colour[2], a: 1 } })],
    out: (c, i) => heightFogMix(c, tops[i], 'linear', settings, eye),
    about: 'Height fog looking down from thin air: transmission depends on the patch altitude',
  });
  oracle.doc.entities[0].components[0].data.position.y = eye;
  return oracle;
}


/**
 * The same fog under a perspective camera 400 units up. The ray starts at the eye
 * and follows the same exponential density integral as the orthographic ray.
 */
function heightFogPerspective(c, top, [x, z]) {
  const eye = [0, 400, 0], p = [x, top, z], toP = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
  const len = Math.hypot(...toP), dirY = toP[1] / len;
  const dens = HEIGHT_FOG.density * Math.exp(-HEIGHT_FOG.falloff * (eye[1] - HEIGHT_FOG.base));
  const kd = HEIGHT_FOG.falloff * dirY * len;
  const tau = dens * len * (Math.abs(kd) < 1e-4 ? 1 : (1 - Math.exp(-kd)) / kd);
  const amount = 1 - Math.exp(-tau), fog = HEIGHT_FOG.colour.map(srgbDecode);
  return c.map((v, k) => v + (fog[k] - v) * amount);
}


// With no sun or environment map the only incident light comes from the optional white ambient light.
// Beer–Lambert transmission and the complementary scattered fraction are evaluated per colour channel.
function underwater(id, ambientIntensity) {
  const absorption = [0.45, 0.09, 0.05], scatter = [0.45, 0.65, 0.85], density = 0.003;
  return patches({
    id, ambientIntensity, colours: GREYS.map((g) => g.map((v) => Math.min(v, 1) * 0.8 + 0.1)), tops: FOG_TOPS, tol: 4,
    effects: [fx('underwater', { u_density: density, u_planeNx: 0, u_planeNy: 1, u_planeNz: 0, u_planeD: 450, u_cameraDepth: 0, u_range: 4000 },
      { u_absorption: { r: absorption[0], g: absorption[1], b: absorption[2], a: 1 }, u_scatterColor: { r: scatter[0], g: scatter[1], b: scatter[2], a: 1 } })],
    // The camera looks straight down. What the water along the ray gives back is summed along it: each place scatters sigma of the
    // light there, which came down through the water above it on a slant of 0.8 (so it dims by sigma / 0.8 a unit of depth), and
    // loses exp(-sigma s) on the way back up. With the depth going as the distance, the sum is (1 - exp(-2.25 sigma L)) / 2.25.
    // What lies under the water was lit through the water over it (Bed Shade, 1): dimmed by exp(-sigma d), d its depth under the surface.
    out: (c, i) => c.map((v, k) => {
      const sigma = absorption[k] * density, length = 400 - FOG_TOPS[i];
      const transmit = Math.exp(-sigma * length) * Math.exp(-sigma * (450 - FOG_TOPS[i]));
      return v * transmit + ambientIntensity * srgbDecode(scatter[k]) * -Math.expm1(-2.25 * sigma * length) / 2.25;
    }),
    about: ambientIntensity ? 'Ambient light scattered through water at eight depths' : 'Underwater transmission with no incident light',
  });
}

const LOOK = { exposure: -0.5, contrast: 1.2, saturation: 0.8 };
const VIGNETTE = { intensity: 0.8, softness: 0.6 };
const vignetteAt = (slot) => {
  const p = probe(...slot);
  const r = Math.hypot(((Math.round(p.x * (SIZE - 1)) + 0.5) / SIZE) * 2 - 1, ((Math.round(p.y * (SIZE - 1)) + 0.5) / SIZE) * 2 - 1);
  return 1 - smoothstep(1 - VIGNETTE.softness, 1, r) * VIGNETTE.intensity;
};

function preciseFarDepth(axial = false, far = 1e9) {
  const depth = axial ? 'view-depth' : 'depth';
  const id = `oracle-precise-far-${depth}${far === 1e9 ? '' : '-finite'}`;
  const near = 0.37;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 50, nearPlane: near, farPlane: far }),
    volume([{ type: 'oracleUnproject', enabled: true, uniforms: { u_nearRef: near, u_farRef: far, ...(axial ? { u_axialDepth: 1 } : {}) } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 13, y: 230, z: 280 }, rotation: axisAngle([1, 0, 0], -35),
  });
  // The true reciprocal distance blends the two clip endpoint reciprocals.
  // A matching reconstruction reads 0.5 in all three channels.
  const rgb = encodeLinear8([0.5, 0.5, 0.5]);
  return { id, doc, colorSpace: 'linear', uniform: true,
    expect: [{ x: 0.5, y: 0.5, rgb, tol: 2 }], count: [{ rgb, tol: 2, atLeast: SIZE * SIZE }] };
}

function logarithmicDepth(id, near, far, distance) {
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 55, nearPlane: near, farPlane: far }),
    volume([{ type: 'oracleLogDepth', enabled: true, uniforms: { u_logDistance: distance } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, {
    position: { x: 13, y: 230, z: 280 }, rotation: axisAngle([1, 0, 0], -35),
  });
  // Red is the encoded depth. The other channels stay at 0.5 when decoding
  // reproduces both the view depth and the off-axis position of the sample.
  const rgb = encodeLinear8([Math.log2(distance / near) / Math.log2(far / near), 0.5, 0.5]);
  return { id, doc, colorSpace: 'linear', uniform: true,
    expect: [{ x: 0.5, y: 0.5, rgb, tol: 2 }], count: [{ rgb, tol: 2, atLeast: SIZE * SIZE }] };
}

function authoredClipEndpoints() {
  const id = 'oracle-authored-clip-endpoints';
  const near = 0.01, far = 1e9;
  const doc = scene(id, () => [
    camera({ projectionType: 0, fov: 52, nearPlane: near, farPlane: far }),
    volume([{ type: 'oracleClipEndpoints', enabled: true, uniforms: { u_clipNearRef: near, u_clipFarRef: far } }]),
  ]);
  Object.assign(doc.entities[0].components[0].data, { position: { x: 13, y: 230, z: 280 }, rotation: axisAngle([1, 0, 0], -35) });
  const rgb = encodeLinear8([0.5, 0.5, 0.5]);
  return { id, doc, colorSpace: 'linear', uniform: true, warm: true, expect: [{ x: 0.5, y: 0.5, rgb, tol: 2 }], count: [{ rgb, tol: 2, atLeast: SIZE * SIZE }],
    about: 'The scene depth helpers recover finite authored endpoints when the projection no longer carries the far distance' };
}

function logarithmicRasterDepth() {
  const id = 'oracle-log-raster-depth';
  const doc = scene(id, () => [
    camera({ projectionType: 0, nearPlane: 0.01, farPlane: 16777216 }),
    volume([{ type: 'oracleLogRasterDepth', enabled: true, uniforms: {} }]),
  ]);
  const rgb = encodeLinear8([0.5, 0.5, 0.5]);
  return { id, doc, colorSpace: 'linear', warm: true, uniform: true,
    expect: [{ x: 0.5, y: 0.5, rgb, tol: 2 }], count: [{ rgb, tol: 2, atLeast: SIZE * SIZE }],
    about: 'A fragment just inside the clip range stays distinct from clear depth and a prepass stores depth behind its colour draw' };
}

function logarithmicDepthSplitView() {
  const id = 'oracle-log-depth-split-view';
  const distance = 1e6;
  const views = [{ x: 0, near: 0.01, far: 1e9 }, { x: 0.5, near: 10000, far: 1e9 }];
  const doc = scene(id, () => [
    ...views.map(({ x, near, far }) => camera({ projectionType: 0, fov: 55, nearPlane: near, farPlane: far,
      viewport: { x, y: 0, z: 0.5, w: 1 } })),
    volume([{ type: 'oracleLogDepth', enabled: true, uniforms: { u_logDistance: distance } }]),
  ]);
  const expect = views.map(({ x, near, far }) => ({
    x: x + 0.25, y: 0.5, rgb: encodeLinear8([Math.log2(distance / near) / Math.log2(far / near), 0.5, 0.5]), tol: 2,
  }));
  return { id, doc, colorSpace: 'linear', width: 512, height: SIZE, warm: true, expect,
    about: 'Each viewport encodes the same view depth using the clip range of its own camera' };
}

function boundedSplitView() {
  const id = 'oracle-bounded-split-view';
  const outside = [0.63, 0.04, 0.28], ground = [0.04, 0.32, 0.27], right = [0.04, 0.12, 0.52];
  const floor = (name, x, width, rgb) => mesh(name, 'cube', [x, 0, 0], [width / 100, 0.02, 2.4], rgb, { lit: false });
  const doc = scene(id, () => {
    const leftView = camera({ clearFlags: 3, viewport: { x: 0, y: 0, z: 0.5, w: 1 } });
    leftView.components[0].data.position.x = -1050;
    leftView.components.push({ type: 'CameraBounds', data: { minX: -1000, maxX: -600 } });
    const rightView = camera({ clearFlags: 3, priority: 1, viewport: { x: 0.5, y: 0, z: 0.5, w: 1 } });
    rightView.components[0].data.position.x = 400;
    return [leftView, rightView, floor('Outside the level', -1100, 200, outside), floor('Level', -800, 400, ground),
      floor('Other camera', 400, 240, right),
      mesh('Left landmark', 'cube', [-900, 15, 0], [0.45, 0.3, 0.45], [0.85, 0.42, 0.06], { lit: false }),
      mesh('Right landmark', 'cube', [400, 15, 0], [0.45, 0.3, 0.45], [0.64, 0.72, 0.92], { lit: false }),
    ];
  });
  const expect = [[0.05, ground], [0.45, ground], [0.55, right], [0.95, right]].map(([x, rgb]) => ({
    x, y: 0.35, rgb: encodeLinear8(rgb), tol: 3,
  }));
  return { id, doc, width: 512, height: SIZE, play: true, colorSpace: 'linear', expect,
    about: 'Camera bounds use the projection’s viewport aspect when every camera is split-screen' };
}

function boundedFittedView() {
  const id = 'oracle-bounded-fitted-view';
  const ground = [0.04, 0.32, 0.27], outside = [0.63, 0.04, 0.28];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    view.components[0].data.position.x = -1100;
    view.components.push({ type: 'CameraBounds', data: { minX: -1000, maxX: -400 } });
    return [view,
      entity('Wide design, fixed width', [transform([0, 0, 0]), { type: 'Canvas', data: { designResolution: { x: 400, y: 200 }, scaleMode: 0 } }]),
      mesh('Level', 'cube', [-700, 0, 0], [6, 0.02, 5], ground, { lit: false }),
      mesh('Outside the level', 'cube', [-1200, 0, 0], [4, 0.02, 5], outside, { lit: false }),
      mesh('Gate', 'cube', [-800, 10, 0], [0.85, 0.2, 0.6], [0.85, 0.42, 0.06], { lit: false }),
    ];
  });
  return { id, doc, play: true, colorSpace: 'linear', expect: [0.05, 0.95].map(x => ({
    x, y: 0.35, rgb: encodeLinear8(ground), tol: 3,
  })), about: 'A square display preserves the wide design’s orthographic framing and keeps the level edge in bounds' };
}

function localExposureThinHighlights(odd = false) {
  const id = `oracle-local-exposure-thin-highlights${odd ? '-odd-size' : ''}`;
  const width = odd ? SIZE + 1 : SIZE, height = odd ? SIZE - 1 : SIZE;
  const dark = 0.01, bright = 8, contrast = 0.25;
  const grey = value => [value, value, value];
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: height / 2 }),
    mesh('Dark background', 'cube', [0, 0, 0], [width / 100, 0.01, height / 100], grey(dark), { lit: false }),
    ...Array.from({ length: SIZE / 16 }, (_, i) => mesh('One-pixel highlight', 'cube',
      [8 * i + 0.5 - width / 2, 2, 0], [0.01, 0.01, height / 100], grey(bright), { lit: false })),
    volume([fx('localExposure', { u_highlightContrast: contrast, u_shadowContrast: contrast })]),
  ]);
  const base = 2 ** ((7 * Math.log2(dark) + Math.log2(bright)) / 8);
  const exposed = background => encodeLinear8(grey(dark * (0.18 / background) ** (1 - contrast)));
  // At odd sizes, a footprint a little over eight pixels wide changes the exposed dark by less than one output code.
  return { id, doc, width, height, colorSpace: 'linear', warm: true, expect: [
    { x: 51 / (width - 1), y: 0.5, rgb: exposed(base), tol: 2 },
    { x: 207 / (width - 1), y: 0.5, rgb: exposed(dark), tol: 2 },
    { x: 48 / (width - 1), y: 0.5, rgb: encodeLinear8(grey(bright * (0.18 / bright) ** (1 - contrast))), tol: 2 },
  ], about: 'Local exposure meters narrow HDR highlights by their pixel area in log luminance' };
}

function localExposureCoverage(mode) {
  const id = `oracle-local-exposure-${mode}`;
  const transparent = mode !== 'opaque-black', halfCovered = mode === 'msaa-edge';
  const light = 0.04, contrast = 0.25;
  const grey = value => [value, value, value];
  const effects = [fx('localExposure', {
    u_highlightContrast: contrast, u_shadowContrast: contrast, ...(transparent ? {} : { u_edge: 2 }),
  })];
  // Compose black sky after the exposure pass, so the meter sees transparent space while the final image has a black background.
  if (transparent) effects.push(fx('skyAtmosphere', { u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_stars: 0 }));
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: SIZE / 2 }),
    mesh(halfCovered ? 'Half-pixel edge' : 'Narrow dim panel', 'cube',
      [halfCovered ? 0.25 : 0, 0, 0], [halfCovered ? 0.005 : 0.04, 0.01, 1.2], grey(light), { lit: false }),
    mesh(halfCovered ? 'Full-pixel line' : 'Wide dim panel', 'cube',
      [halfCovered ? 64.5 : 72, 0, 0], [halfCovered ? 0.01 : 0.52, 0.01, 1.2], grey(light), { lit: false }),
    volume(effects),
  ]);
  const exposed = light * (0.18 / light) ** (1 - contrast);
  const narrow = transparent ? encodeLinear8(grey(exposed * (halfCovered ? 0.5 : 1))) : [255, 255, 255];
  return { id, doc, colorSpace: 'linear', warm: true, ...(halfCovered ? { msaa: 4 } : {}), expect: [
    { x: 128 / (SIZE - 1), y: 0.5, rgb: narrow, tol: 2 },
    { x: (halfCovered ? 192 : 200) / (SIZE - 1), y: 0.5, rgb: encodeLinear8(grey(exposed)), tol: 2 },
    { x: 40 / (SIZE - 1), y: 0.5, rgb: [0, 0, 0], tol: 2 },
  ], about: halfCovered ? 'Local exposure of a half-covered edge uses the surface luminance while retaining half the coverage'
    : transparent ? 'Transparent space does not brighten a narrow object in local exposure'
      : 'Visible black still counts as a shadow in local exposure' };
}

function localExposureSkyEdge(global = false) {
  const id = global ? 'oracle-local-exposure-after-auto-sky-edge' : 'oracle-local-exposure-sky-edge';
  const shade = [0.018, 0.018, 0.018], sky = [0.1, 0.2, 0.9], contrast = 0.25;
  const edge = 64.5;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: SIZE / 2 });
    view.components[0] = transform([0, 0, 0]);
    const left = edge - SIZE / 2, right = SIZE / 2;
    return [view, mesh('Shaded ridge', 'cube', [(left + right) / 2, 0, -100], [(right - left) / 100, SIZE / 100, 0.02],
      shade, { lit: false }), volume([
      fx('verifySky', {}),
      ...(global ? [fx('autoExposure', {})] : []),
      fx('localExposure', { u_highlightContrast: contrast, u_shadowContrast: contrast, u_edge: 0.1 }),
    ])];
  });
  const luminance = rgb => rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const fraction = edge / SIZE;
  const gain = global ? 0.18 / (luminance(sky) ** fraction * luminance(shade) ** (1 - fraction)) : 1;
  const expose = rgb => rgb.map(c => c * gain * (0.18 / (luminance(rgb) * gain)) ** (1 - contrast));
  const exposedShade = expose(shade), exposedSky = expose(sky);
  const mix = exposedShade.map((c, i) => (c + exposedSky[i]) * 0.5);
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true,
    expect: [[42, exposedSky], [63, exposedSky], [64, mix], [65, exposedShade], [85, exposedShade]]
      .map(([x, rgb]) => ({ x: x / (SIZE - 1), y: 0.5, rgb: encodeLinear8(rgb), tol: 5 })),
    about: 'A half-covered ridge retains its own local exposure beside the sky, including after automatic exposure' };
}

function localExposureSkySilhouette() {
  const id = 'oracle-local-exposure-sky-silhouette';
  const contrast = 0.35;
  const shade = [0.014, 0.020, 0.028];
  const sky = [0.1, 0.2, 0.9];
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3, orthoSize: SIZE / 2 });
    view.components[0] = transform([0, 0, 0]);
    return [
      view,
      mesh('Wide shaded rock', 'cube', [66, 0, -100], [0.92, 1.72, 0.02], shade, { lit: false }),
      ...[59, 72, 87].map((x, i) => mesh(`Thin ridge ${i + 1}`, 'cube',
        [x - SIZE / 2, 0, -100], [0.02, 1.44 - i * 0.24, 0.02], shade, { lit: false })),
      volume([fx('verifySky', {}), fx('localExposure', {
        u_highlightContrast: contrast, u_shadowContrast: contrast, u_edge: 0.35,
      })]),
    ];
  });
  const exposed = rgb => {
    const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    return encodeLinear8(rgb.map(value => value * (0.18 / luminance) ** (1 - contrast)));
  };
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, expect: [
    ...[58, 71, 86, 194].map(x => ({ x: x / (SIZE - 1), y: 0.5, rgb: exposed(shade), tol: 4 })),
    { x: 104 / (SIZE - 1), y: 0.5, rgb: exposed(sky), tol: 4 },
  ], about: 'Local exposure keeps thin shaded ridges readable when the surrounding guide contains only bright sky' };
}

function gradeSkyCoverage(fused) {
  const id = `oracle-grade-sky-coverage${fused ? '-fused' : ''}`;
  const color = [0.10, 0.24, 0.05], contrast = 1.4, offset = 0.12;
  const grade = fx('colorGrade', { u_contrast: contrast, u_offset: offset });
  const sky = fx('skyAtmosphere', { u_intensity: 0, u_sunBrightness: 0, u_clouds: 0, u_stars: 0 });
  const doc = scene(id, () => [
    camera({ clearFlags: 3, orthoSize: SIZE / 2 }),
    mesh('Half-covered edge', 'cube', [0.5, 2, 0], [1.28, 0.01, 1.8], color, { lit: false }),
    volume(fused ? [grade, fx('vignette', { u_intensity: 1, u_radius: 2, u_softness: 0.2 }), sky] : [grade, sky]),
  ]);
  const surface = color.map(value => 0.18 * (value / 0.18) ** contrast + offset);
  return { id, doc, colorSpace: 'linear', msaa: 4, warm: true, expect: [
    { x: 40 / 255, y: 0.5, rgb: [0, 0, 0], tol: 2 },
    { x: 64 / 255, y: 0.5, rgb: encodeLinear8(scale(surface, 0.5)), tol: 2 },
    { x: 128 / 255, y: 0.5, rgb: encodeLinear8(surface), tol: 2 },
  ], about: 'A colour grade before the sky retains the original coverage of the scene' };
}

function spriteSwayFootprint() {
  const id = 'oracle-sprite-sway-footprint', material = `${id}.esmaterial`;
  const texture = `/scenes/${id}.png`;
  const doc = scene(id, () => {
    const view = camera({ clearFlags: 3 });
    view.components[0] = transform([0, 0, 10], { x: 0, y: 0, z: 0, w: 1 });
    return [view, ambient(1), entity('Striped banner', [transform([0, 0, 0]), { type: 'Sprite', data: {
      texture, material: `/scenes/${material}`, size: { x: 180, y: 160 }, lit: true,
    } }])];
  });
  doc.textureImporterSettings = { [texture]: { filterMode: 'linear', wrapMode: 'clamp', sRGB: true, mipmaps: true } };
  const gold = [241, 186, 71], blue = [20, 52, 98];
  // Where the bend squeezes the stripes, the footprint covers both colours. At a wider stripe it can still resolve gold.
  const mean = encodeLinear8(gold.map((c, i) => (srgbDecode(c / 255) + srgbDecode(blue[i] / 255)) * 0.5));
  return { id, doc, colorSpace: 'linear', runtimeTextures: true, steps: 15,
    files: { [material]: { version: '1.0', type: 'material', shader: 'builtin:sprite-sway', blendMode: 1,
      properties: { u_swaySpeed: 0, u_swayStrength: 0.5, u_swayScale: 20, u_wakeBend: 0 } } },
    expect: [
      ...[[85, 43], [87, 45], [157, 57]].map(([x, y]) => ({ x: x / 255, y: y / 255, rgb: mean, tol: 22 })),
      // A GPU that picks the next mip a little sooner lets in a twelfth of the blue: 8 codes, where the squeezed stripes' mean is 60 away.
      { x: 161 / 255, y: 128 / 255, rgb: gold, tol: 10 },
    ],
    about: 'A bent sprite filters compressed stripes without blurring its wider stripes' };
}

export const POST_SCENES = [
  spriteSwayFootprint(),
  localExposureThinHighlights(),
  localExposureThinHighlights(true),
  localExposureCoverage('transparent-padding'),
  localExposureCoverage('opaque-black'),
  localExposureCoverage('msaa-edge'),
  localExposureSkyEdge(),
  localExposureSkyEdge(true),
  localExposureSkySilhouette(),
  gradeSkyCoverage(false),
  gradeSkyCoverage(true),
  parentedLocalVolume(),
  rebasedLocalVolume(false), rebasedLocalVolume(true),
  localGradeDefaults(),
  boundedSplitView(),
  boundedFittedView(),
  preciseFarDepth(),
  preciseFarDepth(true),
  preciseFarDepth(false, 3700000),
  preciseFarDepth(true, 3700000),
  authoredClipEndpoints(),
  logarithmicDepth('oracle-log-depth-wide-clip-range', 0.01, 1e9, 1e6),
  logarithmicDepth('oracle-log-depth-shifted-clip-range', 24, 4.3e7, 133337),
  logarithmicRasterDepth(),
  logarithmicDepthSplitView(),
  patches({ id: 'oracle-encode-linear', colours: GREYS, out: perChannel(clamp01), about: 'No tone map: the linear value is sRGB-encoded as it is, clamped at 1' }),
  patches({ id: 'oracle-output-aces', colours: GREYS, outputTransform: 'aces', out: perChannel(acesNarkowicz), about: 'Output transform ACES: Narkowicz fit, then the sRGB encode' }),
  patches({ id: 'oracle-output-aces-colour', colours: COLOURS, outputTransform: 'aces', out: perChannel(acesNarkowicz), about: 'ACES acts per channel: saturated colours shift hue' }),
  patches({ id: 'oracle-output-neutral', colours: GREYS, outputTransform: 'neutral', out: (c) => pbrNeutral(c).map(clamp01), about: 'Output transform Khronos PBR Neutral' }),
  patches({ id: 'oracle-output-neutral-colour', colours: COLOURS, outputTransform: 'neutral', out: (c) => pbrNeutral(c).map(clamp01), about: 'Khronos Neutral keeps hue and saturation below the knee' }),
  signedToneMap('aces'),
  signedToneMap('neutral'),
  signedToneMap('none'),
  signedToneMap('none', true),
  ...['aces', 'neutral', 'tonemap', 'fitted'].map(gammaToneMap),
  sceneLut({ id: 'oracle-scene-lut-hdr' }),
  displayLutOnly(),
  sceneLutHdrRamp(),
  linearAtlasData(),
  sceneLut({ id: 'oracle-scene-lut-gamma', colorSpace: 'gamma' }),
  sceneLut({ id: 'oracle-scene-lut-unbound', bound: false }),
  patches({ id: 'oracle-highlight-compression', colours: HIGHLIGHT_PATCHES, outputTransform: 'neutral',
    effects: [fx('highlightCompression', { u_intensity: 1.8, u_threshold: 0.4 })],
    out: (c) => pbrNeutral(highlightCompression(c, 1.8, 0.4)), tol: 3,
    about: 'Highlight compression preserves shadow values and bright-pixel RGB ratios before Neutral output' }),
  patches({ id: 'oracle-highlight-compression-reinhard',
    colours: [...HIGHLIGHT_PATCHES.slice(0, 3), [0.75, 0.5, 0.25], [1, 0.5, 0.25], [2, 2, 2], [4, 0.8, 0.15], [400, 300, 200]],
    effects: [fx('highlightCompression', { u_intensity: 4, u_threshold: 0.75, u_reinhard: 1 })],
    out: c => {
      const peak = Math.max(...c);
      // With the knee at 3/4, the remaining headroom is 1/4 at the knee and tends to zero.
      return peak <= 0.75 ? c : scale(c, (1 - 0.25 / (1 + 4 * (peak - 0.75))) / peak);
    }, tol: 2,
    about: 'A bounded shoulder keeps HDR ratios up to solar intensities without grading the ground' }),
  patches({ id: 'oracle-highlight-compression-gamma', colorSpace: 'gamma', colours: HIGHLIGHT_PATCHES,
    effects: [fx('highlightCompression', { u_intensity: 1.8, u_threshold: 0.4 })], out: (c) => c,
    about: 'Scene-linear highlight compression leaves gamma output alone' }),
  patches({ id: 'oracle-tonemap-ev-up', colours: GREYS, effects: [fx('tonemap', { u_exposure: 1 })], out: perChannel((v) => acesNarkowicz(v * 2)), about: 'Tonemap effect, +1 EV: ACES of 2 x colour' }),
  patches({ id: 'oracle-tonemap-ev-down', colours: GREYS, effects: [fx('tonemap', { u_exposure: -1.5 })], out: perChannel((v) => acesNarkowicz(v * 2 ** -1.5)), about: 'Tonemap effect, -1.5 EV' }),
  patches({ id: 'oracle-grade-exposure', colours: GREYS, effects: [fx('colorGrade', { u_exposure: -2 })], out: (c) => grade(c, { exposure: -2 }), about: 'Colour grade exposure: colour x 2^EV (0.25 at -2 EV)' }),
  patches({ id: 'oracle-grade-contrast', colours: COLOURS, effects: [fx('colorGrade', { u_contrast: 1.4 })], out: (c) => grade(c, { contrast: 1.4 }), about: 'Linear-light contrast: a power curve about 0.18' }),
  gradeHDR(false),
  gradeHDR(true),
  patches({ id: 'oracle-grade-contrast-black', colours: [[0, 0, 0], [0, 0.006, 0.02], [0.001, 0.001, 0.001], [0.18, 0.18, 0.18]],
    effects: [fx('colorGrade', { u_contrast: 0.2 })],
    out: perChannel(v => 0.18 * (v / 0.18) ** 0.2),
    about: 'Reducing linear contrast preserves black channels and separates deep shadow values' }),
  patches({ id: 'oracle-grade-contrast-zero', colours: [[0, 0, 0], [0, 0.006, 0.02], [0.18, 0.18, 0.18], [2, 1, 0.2]],
    effects: [fx('colorGrade', { u_contrast: 0 })], out: () => [0.18, 0.18, 0.18], uniform: true,
    about: 'Zero linear contrast flattens all input values to middle grey' }),
  patches({ id: 'oracle-grade-saturation', colours: COLOURS, effects: [fx('colorGrade', { u_saturation: 0.4 })], out: (c) => grade(c, { saturation: 0.4 }), about: 'Saturation about Rec.709 luma' }),
  patches({ id: 'oracle-grade-balance', colours: COLOURS, effects: [fx('colorGrade', { u_temperature: 0.6, u_tint: -0.5 })], out: (c) => grade(c, { temperature: 0.6, tint: -0.5 }), about: 'White balance: R and B by temperature, G by tint' }),
  patches({
    id: 'oracle-distance-fog', colours: GREYS.map((g) => g.map((v) => Math.min(v, 1) * 0.8 + 0.1)), tops: FOG_TOPS, tol: 4,
    effects: [fx('distanceFog', { u_fogNear: FOG.near, u_fogFar: FOG.far, u_intensity: FOG.intensity }, { u_fogColor: { r: FOG.colour[0], g: FOG.colour[1], b: FOG.colour[2], a: 1 } })],
    out: (c, i) => fogMix(c, FOG_TOPS[i]).map(clamp01),
    about: 'Distance fog: mix(colour, fog, clamp((distance - near) / (far - near)) x intensity)',
  }),
  patches({
    id: 'oracle-height-fog', colours: GREYS.map((g) => g.map((v) => Math.min(v, 1) * 0.8 + 0.1)), tops: FOG_TOPS, tol: 4,
    effects: [fx('heightFog', { u_density: HEIGHT_FOG.density, u_heightFalloff: HEIGHT_FOG.falloff, u_baseHeight: HEIGHT_FOG.base, u_inscatter: 0, u_skyFog: 0.8 }, { u_fogColor: { r: HEIGHT_FOG.colour[0], g: HEIGHT_FOG.colour[1], b: HEIGHT_FOG.colour[2], a: 1 } })],
    out: (c, i) => heightFogMix(c, FOG_TOPS[i]).map(clamp01),
    about: 'Height fog: coverage 1 - exp(-tau), tau the exponential density integrated from the eye plane to the surface',
  }),
  highAltitudeFog(),
  // The same chain in a gamma frame: nothing is decoded and nothing encoded, so a patch, a fog colour and a grade all act on the codes.
  patches({ id: 'oracle-encode-gamma', colorSpace: 'gamma', colours: GREYS, out: perChannel(clamp01), about: 'Gamma frame: the colour is the code, clamped at 1' }),
  patches({ id: 'oracle-encode-gamma-colour', colorSpace: 'gamma', colours: COLOURS, out: perChannel(clamp01), about: 'Gamma frame: no channel is touched' }),
  patches({ id: 'oracle-grade-exposure-gamma', colorSpace: 'gamma', colours: GREYS, effects: [fx('colorGrade', { u_exposure: -2 })], out: (c) => grade(c, { exposure: -2 }, 'gamma'), about: 'Colour grade exposure in a gamma frame: code x 2^EV' }),
  patches({ id: 'oracle-grade-contrast-gamma', colorSpace: 'gamma', colours: COLOURS, effects: [fx('colorGrade', { u_contrast: 1.4 })], out: (c) => grade(c, { contrast: 1.4 }, 'gamma'), about: 'Gamma contrast: a straight line through 0.5' }),
  patches({ id: 'oracle-grade-saturation-gamma', colorSpace: 'gamma', colours: COLOURS, effects: [fx('colorGrade', { u_saturation: 0.4 })], out: (c) => grade(c, { saturation: 0.4 }, 'gamma'), about: 'Saturation about Rec.709 luma, of the codes' }),
  patches({
    id: 'oracle-distance-fog-gamma', colorSpace: 'gamma', colours: GREYS.map((g) => g.map((v) => Math.min(v, 1) * 0.8 + 0.1)), tops: FOG_TOPS, tol: 4,
    effects: [fx('distanceFog', { u_fogNear: FOG.near, u_fogFar: FOG.far, u_intensity: FOG.intensity }, { u_fogColor: { r: FOG.colour[0], g: FOG.colour[1], b: FOG.colour[2], a: 1 } })],
    out: (c, i) => fogMix(c, FOG_TOPS[i], 'gamma').map(clamp01),
    about: 'Distance fog in a gamma frame: the fog colour as authored',
  }),
  patches({
    id: 'oracle-height-fog-gamma', colorSpace: 'gamma', colours: GREYS.map((g) => g.map((v) => Math.min(v, 1) * 0.8 + 0.1)), tops: FOG_TOPS, tol: 4,
    effects: [fx('heightFog', { u_density: HEIGHT_FOG.density, u_heightFalloff: HEIGHT_FOG.falloff, u_baseHeight: HEIGHT_FOG.base, u_inscatter: 0, u_skyFog: 0.8 }, { u_fogColor: { r: HEIGHT_FOG.colour[0], g: HEIGHT_FOG.colour[1], b: HEIGHT_FOG.colour[2], a: 1 } })],
    out: (c, i) => heightFogMix(c, FOG_TOPS[i], 'gamma').map(clamp01),
    about: 'Height fog in a gamma frame: the fog colour as authored',
  }),
  patches({
    id: 'oracle-height-fog-perspective', perspective: true, colours: GREYS.map((g) => g.map((v) => Math.min(v, 1) * 0.8 + 0.1)), tops: FOG_TOPS, tol: 4,
    effects: [fx('heightFog', { u_density: HEIGHT_FOG.density, u_heightFalloff: HEIGHT_FOG.falloff, u_baseHeight: HEIGHT_FOG.base, u_inscatter: 0, u_skyFog: 0.8 }, { u_fogColor: { r: HEIGHT_FOG.colour[0], g: HEIGHT_FOG.colour[1], b: HEIGHT_FOG.colour[2], a: 1 } })],
    out: (c, i, slot) => heightFogPerspective(c, FOG_TOPS[i], slot).map(clamp01),
    about: 'Height fog under a perspective camera: the ray starts at the eye',
  }),
  underwater('oracle-underwater', 0),
  underwater('oracle-underwater-ambient', 0.75),
  pixelPerfectSplitQualityScale(),
  fullResolutionLayer(),
  fullResolutionLayer('oracle-full-resolution-layer-exposure', -1),
  sharpenAfterUpscaling(),
  sharpenHDRSilhouette(),
  patches({
    id: 'oracle-grade-sharpen-vignette', colours: COLOURS,
    effects: [
      fx('colorGrade', { u_exposure: LOOK.exposure, u_contrast: LOOK.contrast, u_saturation: LOOK.saturation }),
      fx('sharpen', { u_intensity: 0.5, u_limit: 0.25 }),
      fx('filmGrain', { u_intensity: 0 }),
      fx('vignette', { u_intensity: VIGNETTE.intensity, u_softness: VIGNETTE.softness }),
    ],
    out: (c, i, slot) => grade(c, LOOK).map((v) => v * vignetteAt(slot)),
    about: 'Colour grade, sharpen, film grain and vignette side by side, drawn as one pass: each patch graded, then darkened where the vignette lies over it',
  }),
];
