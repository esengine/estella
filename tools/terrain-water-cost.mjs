// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  terrain-water-cost.mjs — what each part of the Terrain & Water example costs a frame, measured headless.
 *
 * Exports the real example as a web package, serves it, and plays it in a headless Chromium (no window, no editor)
 * once per variant. A variant is the scene with one thing taken away or turned down: an effect, the shadows, the
 * water, the plants, the multisampling. The frames are stepped by the game's own clock and the last one is read back,
 * so the time per frame is the GPU's (plus the engine's CPU, the same in every variant); the cost of a part is
 * the difference from the unchanged scene. The numbers belong to the machine and the camera they were taken on —
 * they say which parts are dear relative to each other, not what a part costs anywhere else.
 *
 *   node tools/terrain-water-cost.mjs                       # export, then measure every variant
 *   node tools/terrain-water-cost.mjs --only base,fog-off   # a few
 *   node tools/terrain-water-cost.mjs --dir <package> --view 2 --w 2560 --h 1440 --out cost.json
 *   node tools/terrain-water-cost.mjs --view sun --only base,sky-haze-original,sun-disc-off,fog-off --shots output/sun
 *
 * `--view` picks the camera. Use 0 for the scene camera, 1 to 4 for the example's viewpoints, 5 and 6 for views that are mostly sea, 7 and 8 for a low view and a step on from it, 9 for the ground at your feet, or `sun` for the backlit horizon.
 * The package's `?headless` hook uses WebGL2.
 */
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { serveHost } from './lib/staticServer.mjs';
import { toolArgs } from './lib/toolArgs.mjs';
import { ROOT } from './lib/repo.mjs';
import { cpuSlowdown, slowCpu, slowdownLabel } from './lib/phoneCpu.mjs';
import { gpuPassTotals } from './lib/gpuPassTotals.mjs';

const ARGS = toolArgs({ dir: null, w: '1920', h: '1080', frames: '12', samples: '7', slow: null, view: '0', only: '', out: null, 'passes-top': '24', shots: '', 'no-export': false, passes: false, detail: false, logs: false, systems: false, probe: false });
const DIR = path.resolve(ARGS.dir ?? path.join(ROOT, 'output', 'tw-export'));
const W = Number(ARGS.w);
const H = Number(ARGS.h);
const FRAMES = Number(ARGS.frames);
const SAMPLES = Number(ARGS.samples);
const VIEW = ARGS.view === 'sun' ? 'sun' : Number(ARGS.view);
const ONLY = ARGS.only ? new Set(ARGS.only.split(',')) : null;
const OUT = ARGS.out ?? path.join(ROOT, 'output', 'perf', 'terrain-water-cost.json');
const NO_EXPORT = ARGS['no-export'];
const PASSES = ARGS.passes || ARGS.detail;
const PASSES_TOP = Number(ARGS['passes-top']);
/** A folder to write each variant's last frame to, as `<id>-view<n>.png`. */
const SHOTS = ARGS.shots;

/** Where the example's other viewpoints are (the same poses as src/main.ts); null leaves the scene's camera. */
const VIEWS = [
  null,
  { pos: [-6300, 1175, 3000], yaw: -0.95, pitch: 0.1 },
  { pos: [-3350, 1070, -1000], yaw: -1.5, pitch: -0.2 },
  { pos: [4200, 2600, -2500], yaw: 1.9, pitch: -0.18 },
  { pos: [-3600, 3000, -6200], yaw: -0.15, pitch: -0.12 },
  // Mostly water, for what the sea costs: from out on it towards the island (near sea, the far shore), and out to the open horizon.
  { pos: [0, 400, 12500], yaw: 0, pitch: -0.08 },
  { pos: [0, 400, 12500], yaw: Math.PI, pitch: -0.08 },
  // Low over the ground and nearly level, then a step on: what changes between two frames of a walk is what shimmers.
  { pos: [-3350, 1070, -1000], yaw: -1.5, pitch: -0.08 },
  { pos: [-3355, 1070, -1000.35], yaw: -1.5, pitch: -0.08 },
  // Close over the ground: what a layer's own relief looks like at your feet.
  { pos: [-3350, 1070, -1000], yaw: -1.5, pitch: -0.55 },
];
const SUN_VIEW = { pos: [-6300, 1175, 3000], yaw: 4.818006534586112, pitch: 0.05600120029316738 };
if (VIEW !== 'sun' && !Object.hasOwn(VIEWS, VIEW)) throw new Error(`Unknown view: ${ARGS.view}`);
const quat = (yaw, pitch) => {
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  return { x: cy * sp, y: sy * cp, z: -sy * sp, w: cy * cp };
};

const comp = (doc, type) => doc.entities.flatMap((e) => (e.components ?? []).filter((c) => c.type === type));
const volume = (doc) => comp(doc, 'PostProcessVolume')[0].data;
const dropEffects = (...types) => (doc) => { volume(doc).effects = volume(doc).effects.filter((e) => !types.includes(e.type)); };
const effect = (doc, type) => volume(doc).effects.find((e) => e.type === type);
const dropEntities = (...names) => (doc) => { doc.entities = doc.entities.filter((e) => !names.includes(e.name)); };
const WATER = ['Water', 'Sea', 'Lake', 'River In', 'River Out', 'Crate 1', 'Crate 2', 'Crate 3', 'Crate 4', 'Crate 5', 'Crate 6', 'Crate 7', 'Crate 8', 'Crate 9'];
const PLANTS = ['Plants', 'Flower sea'];
const noLayer = (layer) => (w) => { for (const b of w.biomes) b.recipes = b.recipes.filter((r) => r.layer !== layer); };
const forParts = (fn) => (w) => { for (const p of Object.values(w.plants)) for (const part of [...p.parts, ...(p.far ?? [])]) fn(part); };
const TREES = ['oak', 'beech', 'birch', 'willow', 'pine-ridge', 'pine-lakeside'];
const trees = (fn) => (w) => { for (const k of TREES) fn(w.plants[k]); };
const sun = (fn) => (d) => { for (const l of comp(d, 'Light')) if (l.data.type === 1) fn(l.data); };
const quality = (level, profile) => (cfg) => { cfg.quality = { ...cfg.quality, mode: level, ...(profile ? { profiles: { [level]: profile } } : {}) }; };

/** Each variant: what to take away, relative to `base`. Edits to the scene, or to the package's quality config. */
const VARIANTS = [
  { id: 'base', label: 'the scene as authored (quality high)' },
  // Whole families
  { id: 'no-post', label: 'no post-process volume at all', scene: (d) => { volume(d).effects = []; } },
  { id: 'no-water', label: 'no water (zone, bodies, crates)', scene: dropEntities(...WATER) },
  // The water's surface drawn by nothing, its bodies and field left as they are: the plants read those, so they stay (a hidden or removed body takes them with it).
  { id: 'water-norings', label: 'the water surface has no mesh rings (bodies and field stay)', scene: (d) => { for (const z of comp(d, 'WaterZone')) z.data.rings = 0; } },
  { id: 'water-norings-msaa-1', label: 'no water surface, no multisampling', scene: (d) => { for (const z of comp(d, 'WaterZone')) z.data.rings = 0; }, config: quality('high', { msaaSamples: 1 }) },
  { id: 'no-plants', label: 'no plants (world generation)', scene: dropEntities(...PLANTS) },
  { id: 'no-terrain', label: 'no terrain (and no plants on it)', scene: dropEntities('Ground', ...PLANTS) },
  // The ground drawn from its virtual texture (baked surface pages): from level 1 (the default), from level 0, and with no plants over it.
  { id: 'terrain-detail-50', label: 'the ground split at half the distance (about a quarter of its triangles)', scene: (d) => { for (const t of comp(d, 'Terrain')) t.data.detail = (t.data.detail ?? 1) * 0.5; } },
  { id: 'terrain-detail-200', label: 'the ground split at twice the distance (about four times its triangles)', scene: (d) => { for (const t of comp(d, 'Terrain')) t.data.detail = (t.data.detail ?? 1) * 2; } },
  { id: 'ground-only', label: 'the ground alone: no water, no plants', scene: dropEntities(...WATER, ...PLANTS) },
  { id: 'ground-only-vt', label: 'the ground alone, virtual texture on', scene: (d) => { dropEntities(...WATER, ...PLANTS)(d); for (const t of comp(d, 'Terrain')) t.data.virtualTexture = true; } },
  { id: 'vt', label: 'terrain virtual texture on', scene: (d) => { for (const t of comp(d, 'Terrain')) t.data.virtualTexture = true; } },
  { id: 'vt-from0', label: 'terrain virtual texture on, the nearest level too', scene: (d) => { for (const t of comp(d, 'Terrain')) Object.assign(t.data, { virtualTexture: true, virtualTextureFrom: 0 }); } },
  // The scene written back unchanged: what a variant that edits the scene costs before its edit does anything.
  { id: 'rewritten', label: 'the scene parsed and written back, nothing changed', scene: () => {} },
  { id: 'vt-none', label: 'terrain virtual texture on, no level drawn from it (what having it costs)', scene: (d) => { for (const t of comp(d, 'Terrain')) Object.assign(t.data, { virtualTexture: true, virtualTextureFrom: 15 }); } },
  { id: 'vt-no-plants', label: 'terrain virtual texture on, no plants', scene: (d) => { dropEntities(...PLANTS)(d); for (const t of comp(d, 'Terrain')) t.data.virtualTexture = true; } },
  { id: 'no-shadows', label: 'the sun casts no shadow', scene: (d) => { for (const l of comp(d, 'Light')) l.data.meshShadows = false; } },
  // One effect at a time
  { id: 'sky-off', label: 'sky atmosphere off', scene: dropEffects('skyAtmosphere') },
  { id: 'gtao-off', label: 'ambient occlusion (gtao) off', scene: dropEffects('gtao') },
  { id: 'fog-off', label: 'height fog off', scene: dropEffects('heightFog') },
  // Where the sky's cost lands: the fog before the sky, the sky without its clouds, the sky without its night.
  { id: 'fog-first', label: 'height fog before the sky in the chain', scene: (d) => { const v = volume(d); const f = effect(d, 'heightFog'); v.effects = [f, ...v.effects.filter((e) => e !== f)]; } },
  { id: 'sun-disc-off', label: 'sun disc off, with atmospheric scattering and scene lighting retained', scene: (d) => { effect(d, 'skyAtmosphere').uniforms.u_sunBrightness = 0; } },
  { id: 'sky-haze-low', label: 'atmosphere haze set to 0.08, with height fog retained', scene: (d) => { effect(d, 'skyAtmosphere').uniforms.u_haze = 0.08; } },
  { id: 'sky-haze-original', label: 'original clear-sky haze 0.30, with height fog retained', scene: (d) => { effect(d, 'skyAtmosphere').uniforms.u_haze = 0.30; } },
  { id: 'clouds-0', label: 'sky without clouds', scene: (d) => { effect(d, 'skyAtmosphere').uniforms.u_clouds = 0; } },
  { id: 'stars-0', label: 'sky without stars and moon', scene: (d) => { const u = effect(d, 'skyAtmosphere').uniforms; u.u_stars = 0; u.u_moon = 0; } },
  { id: 'shade-0', label: 'fog on, cloud shafts 0', scene: (d) => { effect(d, 'heightFog').uniforms.u_cloudShade = 0; } },
  { id: 'vol-0-shade-0', label: 'fog without volumetric light or cloud shafts', scene: (d) => { const u = effect(d, 'heightFog').uniforms; u.u_volumetric = 0; u.u_cloudShade = 0; } },
  // The fog's shafts and the sky's clouds walking every step each frame, as they did before they reused the frames before.
  { id: 'temporal-off', label: 'fog shafts and clouds without reusing earlier frames', scene: (d) => { effect(d, 'heightFog').uniforms.u_temporal = 0; effect(d, 'skyAtmosphere').uniforms.u_temporal = 0; } },
  // Temporal anti-aliasing in place of multisampling: after the lighting effects and the fog, before exposure, bloom and grading.
  ...[[1, 0.1], [1, 0.2], [2, 0.1]].map(([samples, blend]) => ({
    id: `taa-msaa${samples}-b${String(blend).replace('.', '')}`,
    label: `${samples}x multisampling and temporal AA at blend ${blend}, no FXAA`,
    scene: (d) => {
      const v = volume(d);
      v.effects = v.effects.filter((e) => e.type !== 'fxaa');
      const at = v.effects.findIndex((e) => e.type === 'autoExposure');
      v.effects.splice(at < 0 ? v.effects.length : at, 0, { type: 'taa', enabled: true, uniforms: { u_blend: blend, u_objectMotion: 1 } });
    },
    config: quality('high', { msaaSamples: samples }),
  })),
  { id: 'async-shaders', label: 'quality.asyncShaderCompile on (draws wait for a program still compiling)', config: (cfg) => { cfg.quality = { ...cfg.quality, asyncShaderCompile: true }; } },
  { id: 'volumetric-off', label: 'fog on, volumetric light 0', scene: (d) => { effect(d, 'heightFog').uniforms.u_volumetric = 0; } },
  { id: 'autoexposure-off', label: 'auto exposure off', scene: dropEffects('autoExposure') },
  { id: 'bloom-off', label: 'bloom off', scene: dropEffects('bloom') },
  { id: 'lensflare-off', label: 'lens flare off', scene: dropEffects('lensFlare') },
  { id: 'grade-off', label: 'colour grade + display LUT off', scene: dropEffects('colorGrade', 'displayLut') },
  { id: 'fxaa-off', label: 'fxaa off', scene: dropEffects('fxaa') },
  // The plants, a layer at a time (what the world rules lay down), and with shadows taken off them
  { id: 'plants-noshadow', label: 'plants cast no shadow', world: forParts((part) => { part.castShadows = false; }) },
  ...['groves', 'banks', 'stones', 'cover', 'drifts', 'reeds', 'sea', 'shoals'].map((l) => ({ id: `layer-${l}-off`, label: `plant layer ${l} off`, world: noLayer(l) })),
  // One recipe at a time: what each kind of plant costs the scene (read with --detail).
  ...['shore-pines', 'willows', 'bank-grass', 'tufts', 'undergrowth', 'drift-amber', 'drift-blue', 'drift-ivory', 'grove-birch', 'grove-oak', 'lone-birch', 'lone-oak', 'pines', 'reed-strip', 'sea-amber', 'sea-blue', 'sea-ivory', 'sea-rose', 'sea-violet', 'pebble-field', 'shoal-flat', 'shoal-round', 'rocks-bank', 'rocks-crown', 'rocks-split']
    .map((r) => ({ id: `recipe-${r}-off`, label: `plant recipe ${r} off`, world: (w) => { for (const b of w.biomes) b.recipes = b.recipes.filter((x) => x.recipe !== r); } })),
  { id: 'trees-no-lod2', label: 'trees without their third mesh (what the example drew before it)', world: trees((p) => { p.lod2Distance = 0; }) },
  { id: 'trees-lod2-80', label: 'trees: lod1 from 60 m, lod2 from 80 m', world: trees((p) => { p.lod2Distance = 8000; }) },
  { id: 'trees-lod2-70', label: 'trees: lod1 from 60 m, lod2 from 70 m', world: trees((p) => { p.lod2Distance = 7000; }) },
  { id: 'trees-lod-tight', label: 'trees: lod1 from 30 m, lod2 from 60 m', world: trees((p) => { p.lodDistance = 3000; p.lod2Distance = 6000; }) },
  { id: 'trees-lod-mid', label: 'trees: lod1 from 40 m, lod2 from 80 m', world: trees((p) => { p.lodDistance = 4000; p.lod2Distance = 8000; }) },
  { id: 'trees-lod-quarter', label: 'trees change to their lod1 mesh at a quarter of the distance', world: trees((p) => { p.lodDistance *= 0.25; }) },
  { id: 'trees-draw-quarter', label: 'trees give way to cards at a quarter of the distance', world: trees((p) => { p.drawDistance *= 0.25; p.lodDistance = Math.min(p.lodDistance, p.drawDistance); p.lod2Distance = 0; }) },
  { id: 'trees-cards-only', label: 'trees are only ever cards', world: trees((p) => { p.drawDistance = 1; p.lodDistance = 0; p.lod2Distance = 0; }) },
  { id: 'trees-noshadow', label: 'trees cast no shadow', world: trees((p) => { for (const part of [...p.parts, ...(p.far ?? [])]) part.castShadows = false; }) },
  { id: 'trees-nofar', label: 'no far cards (trees fade out at their draw distance)', world: (w) => { for (const p of Object.values(w.plants)) p.farDistance = 0; } },
  // Quality knobs, one at a time from high
  { id: 'no-prepass', label: 'no depth prepass (what the example drew before it)', config: quality('high', { depthPrepass: false }) },
  { id: 'msaa-1', label: 'no multisampling', config: quality('high', { msaaSamples: 1 }) },
  { id: 'nopost-msaa-4', label: 'no post volume, msaa 4x', scene: (d) => { volume(d).effects = []; } },
  { id: 'nopost-msaa-1', label: 'no post volume, no multisampling', scene: (d) => { volume(d).effects = []; }, config: quality('high', { msaaSamples: 1 }) },
  { id: 'noshadow-msaa-4', label: 'no shadows, msaa 4x', scene: (d) => { for (const l of comp(d, 'Light')) l.data.meshShadows = false; } },
  { id: 'noshadow-msaa-1', label: 'no shadows, no multisampling', scene: (d) => { for (const l of comp(d, 'Light')) l.data.meshShadows = false; }, config: quality('high', { msaaSamples: 1 }) },
  { id: 'hard-shadow-msaa-4', label: 'a sun with no size (a hard edge, nine taps), msaa 4x', scene: (d) => { for (const l of comp(d, 'Light')) l.data.sourceAngle = 0; } },
  { id: 'hard-shadow-msaa-1', label: 'a sun with no size, no multisampling', scene: (d) => { for (const l of comp(d, 'Light')) l.data.sourceAngle = 0; }, config: quality('high', { msaaSamples: 1 }) },
  { id: 'msaa-1-nofxaa', label: 'no multisampling, no fxaa', config: quality('high', { msaaSamples: 1, skipEffects: ['fxaa'] }) },
  { id: 'msaa-2-nofxaa', label: 'msaa 2x, no fxaa', config: quality('high', { msaaSamples: 2, skipEffects: ['fxaa'] }) },
  { id: 'msaa-4-nofxaa', label: 'msaa 4x, no fxaa', config: quality('high', { skipEffects: ['fxaa'] }) },
  { id: 'msaa-2', label: 'msaa 2x', config: quality('high', { msaaSamples: 2 }) },
  // The sun's shadow: the example's sun has a fixed extent (one map of that size), which leaves the cascades and the distance unused; extent 0 gives
  // the sun cascades split over the view, `shadowCascades` of them out to `shadowDistance` (0: as far as the scene reaches).
  { id: 'ext-8000', label: 'one shadow map of half the extent', scene: sun((l) => { l.shadowExtent = 8000; }) },
  { id: 'ext-32000', label: 'one shadow map of twice the extent', scene: sun((l) => { l.shadowExtent = 32000; }) },
  { id: 'ext16-casc-1', label: 'authored extent, one cascade requested (unused)', config: quality('high', { shadowCascades: 1 }) },
  ...[1, 2, 3, 4].map((n) => ({ id: `casc-${n}`, label: `cascades: ${n}, as far as the scene reaches`, scene: sun((l) => { l.shadowExtent = 0; }), config: quality('high', { shadowCascades: n }) })),
  ...[10000, 20000, 40000].map((m) => ({ id: `casc-4-d${m / 100}`, label: `cascades: 4, out to ${m / 100} m`, scene: sun((l) => { l.shadowExtent = 0; }), config: quality('high', { shadowCascades: 4, shadowDistance: m }) })),
  ...[10000, 20000].map((m) => ({ id: `casc-2-d${m / 100}`, label: `cascades: 2, out to ${m / 100} m`, scene: sun((l) => { l.shadowExtent = 0; }), config: quality('high', { shadowCascades: 2, shadowDistance: m }) })),
  { id: 'cascades-2', label: 'two shadow cascades', config: quality('high', { shadowCascades: 2 }) },
  { id: 'atlas-2048', label: 'shadow atlas 2048', config: quality('high', { shadowAtlasSize: 2048, shadowCellSize: 512 }) },
  { id: 'scale-75', label: 'render scale 0.75', config: quality('high', { renderScale: 0.75 }) },
  { id: 'waves-2', label: 'two waves per water', config: quality('high', { waterWaves: 2 }) },
  // Raining, and only raining: the rain's ripple grid round the eye is stepped every frame, which a clear sky never asks for.
  { id: 'rain', label: "steady rain (the rain's ripple grid stepped every frame)", scene: (d) => { for (const w of comp(d, 'Weather')) { w.data.preset = 3; w.data.sequence = 'rain'; } } },
  { id: 'water-mirror-off', label: 'the water follows no reflected ray through the picture', config: quality('high', { waterMirror: false }) },
  { id: 'water-caustics-off', label: 'no caustics through the water', config: quality('high', { waterCaustics: false }) },
  { id: 'water-reflect-6', label: 'six steps along a reflected ray', config: quality('high', { waterReflectionSteps: 6 }) },
  { id: 'detail-50', label: 'plant detail scale 0.5', config: quality('high', { detailScale: 0.5 }) },
  // Levels as a project would ship them
  { id: 'medium', label: 'quality medium', config: quality('medium') },
  // The level smooths edges by itself: one sample, and the volume gets its temporal pass (and loses fxaa) without the scene listing it.
  { id: 'temporal-medium', label: 'quality medium with temporal anti-aliasing', config: quality('medium', { antialiasing: 'temporal' }) },
  { id: 'temporal-high', label: 'quality high with temporal anti-aliasing', config: quality('high', { antialiasing: 'temporal' }) },
  { id: 'low', label: 'quality low', config: quality('low') },
  { id: 'base-again', label: 'the scene again, to see the machine drift' },
];

if (ONLY) {
  const unknown = [...ONLY].filter((id) => !VARIANTS.some((variant) => variant.id === id));
  if (unknown.length) throw new Error(`Unknown Terrain & Water variant: ${unknown.join(', ')}`);
}

/** An RGBA picture as a PNG, its rows turned over: readPixels gives the bottom row first. */
function png(width, height, rgba) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, (height - 1 - y) * width * 4, (height - y) * width * 4);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

async function measure(server, original, variant, browser) {
  const doc = JSON.parse(original.scene);
  const cfg = JSON.parse(original.config);
  variant.scene?.(doc);
  variant.config?.(cfg);
  const worldDoc = JSON.parse(original.world);
  variant.world?.(worldDoc);
  await writeFile(worldFile, JSON.stringify(worldDoc));
  const view = VIEW === 'sun' ? SUN_VIEW : VIEWS[VIEW];
  if (view) {
    const cam = doc.entities.find((e) => e.name === 'Camera').components.find((c) => c.type === 'Transform');
    cam.data.position = { x: view.pos[0], y: view.pos[1], z: view.pos[2] };
    cam.data.rotation = quat(view.yaw, view.pitch);
  }
  await writeFile(path.join(DIR, 'assets/scenes/main.esscene'), JSON.stringify(doc));
  await writeFile(path.join(DIR, 'game.config.json'), JSON.stringify(cfg));

  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await slowCpu(page, cpuSlowdown(ARGS.slow));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  page.on('console', (m) => {
    const type = m.type();
    if (type !== 'warning' && type !== 'error') return;
    const message = m.text().slice(0, 200);
    if (type === 'error') errors.push(message);
    if (ARGS.logs) console.log(`  [${type}] ${message}`);
  });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__estellaCooked?.facts && window.__estellaCooked.bakes, null, { timeout: 120000 });
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    // The world lays itself out and the plants grow on worker threads; a frame measured before they are done is a different scene.
    const settled = await page.evaluate(async () => {
      const c = window.__estellaCooked;
      let quiet = 0;
      let pending = 0;
      let making = 0;
      let waitingDraws = 0;
      let previewMeshes = 0;
      for (let i = 0; i < 600; i++) {
        await c.step(2, 1 / 60);
        const counters = c.render();
        pending = counters['render.programs.pending'] ?? 0;
        making = c.bakes().length;
        waitingDraws = counters['render.draws.waitingForProgram'] ?? 0;
        previewMeshes = counters['render.mesh.previewing'] ?? 0;
        const ready = !pending && !making && !waitingDraws && !previewMeshes;
        quiet = ready && i > 20 ? quiet + 1 : 0;
        if (quiet === 3) return i;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`scene did not settle (${pending} pending shaders, ${making} scene holds, ${waitingDraws} waiting draws, ${previewMeshes} preview meshes)`);
    });
    const result = await page.evaluate(async ({ frames, samples, passSamples, detail }) => {
      const c = window.__estellaCooked;
      const px = new Uint8Array(4);
      const gl = document.querySelector('canvas').getContext('webgl2') ?? null;
      const sync = () => { const r = c.capture(); return r.rgba[0]; };
      c.render(); c.costs();  // engages the profilers: the counters and the CPU split are read after the samples
      await c.step(frames, 1 / 60); sync();
      const ms = [];
      const gpuRuns = [];
      // Material bakes drawn while the frames are timed: a virtual texture still filling is work no steady frame does.
      const bakesBefore = c.render()['render.bakes.drawn'] ?? 0;
      for (let s = 0; s < samples; s++) {
        const t0 = performance.now();
        await c.step(frames, 1 / 60);
        sync();
        ms.push((performance.now() - t0) / frames);
      }
      const timedCounters = c.render();
      if (timedCounters['render.programs.pending'] || timedCounters['render.draws.waitingForProgram'] || timedCounters['render.mesh.previewing']) {
        throw new Error('shader compilation resumed during measurement');
      }
      const bakesTimed = (timedCounters['render.bakes.drawn'] ?? 0) - bakesBefore;
      // After the wall-clock samples, so the pauses do not touch them: the browser delivers a timer query's answer
      // between tasks, not inside the burst that asked.
      if (passSamples > 0) c.gpu?.(detail);
      let lastGpuRead = c.render()['render.gpuTimer.read'] ?? 0;
      for (let attempt = 0; gpuRuns.length < passSamples && attempt < passSamples * 3; attempt++) {
        await c.step(frames, 1 / 60);
        sync();
        await new Promise((r) => setTimeout(r, 40));
        const gpuRead = c.render()['render.gpuTimer.read'] ?? 0;
        if (gpuRead > lastGpuRead) gpuRuns.push(c.gpu?.(detail) ?? {});
        lastGpuRead = gpuRead;
      }
      const costs = c.costs();
      const cpu = costs.systems.reduce((a, x) => a + x.ms, 0);
      return { ms, gpuRuns, bakesTimed, counters: c.render(), cpu, systems: costs.systems, native: costs.native, size: [document.querySelector('canvas').width, document.querySelector('canvas').height], gl: !!gl };
    }, { frames: FRAMES, samples: SAMPLES, passSamples: PASSES ? SAMPLES : 0, detail: ARGS.detail });
    // The engine's own frame, read back from the canvas: a page screenshot is the DOM, and a stepped game keeps its start screen over it.
    if (SHOTS) {
      await mkdir(SHOTS, { recursive: true });
      const shot = await page.evaluate(() => {
        const r = window.__estellaCooked.capture();
        let s = '';
        for (let i = 0; i < r.rgba.length; i += 0x8000) s += String.fromCharCode(...r.rgba.subarray(i, i + 0x8000));
        return { width: r.width, height: r.height, rgba: btoa(s) };
      });
      await writeFile(path.join(SHOTS, `${variant.id}-view${VIEW}.png`), png(shot.width, shot.height, Buffer.from(shot.rgba, 'base64')));
    }
    const gpu = gpuMedians(result.gpuRuns);
    // Sum each frame's segments before taking medians so scopes from different frames cannot inflate a pass.
    const gpuPasses = gpuMedians(result.gpuRuns.map(gpuPassTotals));
    return { ms: median(result.ms), gpu, gpuPasses, gpuSamples: result.gpuRuns.length, bakesTimed: result.bakesTimed, cpu: result.cpu, systems: result.systems, native: result.native, min: Math.min(...result.ms), max: Math.max(...result.ms), settled, counters: result.counters, size: result.size, errors };
  } finally {
    await context.close();
  }
}

// The device answers a few frames late and one frame at a time: the median over the samples is the number to read.
function gpuMedians(runs) {
  const keys = new Set(runs.flatMap((r) => Object.keys(r)));
  const out = {};
  for (const k of keys) {
    const v = runs.map((r) => r[k]).filter((x) => typeof x === 'number' && x >= 0);
    if (v.length) out[k] = median(v);
  }
  return out;
}

if (!NO_EXPORT) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'pipeline/bin/estella.mjs'), 'export', path.join(ROOT, 'examples/terrain-water'), '--out', DIR, '--platform', 'web'], { stdio: 'inherit' });
  if (r.status !== 0) { console.error('terrain-water-cost: the export failed'); process.exit(1); }
}
if (!existsSync(path.join(DIR, 'index.html'))) { console.error(`terrain-water-cost: no package at ${DIR}`); process.exit(2); }

const original = {
  scene: await readFile(path.join(DIR, 'assets/scenes/main.esscene'), 'utf8'),
  config: await readFile(path.join(DIR, 'game.config.json'), 'utf8'),
};
const worldFile = (await readdir(path.join(DIR, 'assets'))).filter((f) => f.endsWith('.esworld')).map((f) => path.join(DIR, 'assets', f))[0];
original.world = await readFile(worldFile, 'utf8');
const server = await serveHost(DIR);
// A browser of its own for every variant: one that has already played a variant ran the next about 6 ms a frame slower at 1080p
// (measured 2026-11-13: the same scene, written back unchanged, 18.6 ms first and 24.9 ms second), so whatever ran second read dearer.
const launch = () => chromium.launch({
  headless: true,
  args: ['--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-unsafe-swiftshader'],
});
const browser = await launch();
const table = {};
let adapter = '';
try {
  const probe = await browser.newPage();
  adapter = await probe.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  await probe.close();
  console.log(slowdownLabel(cpuSlowdown(ARGS.slow)));
  console.log(`adapter: ${adapter}   ${W}x${H}   view ${VIEW}   ${SAMPLES} samples of ${FRAMES} frames`);
  for (const v of VARIANTS) {
    if (ONLY && !ONLY.has(v.id)) continue;
    // A page can die under a variant (the GPU process, memory); say so and carry on with the rest, once retried.
    let r;
    for (let attempt = 0; attempt < 2 && !r; attempt++) {
      const fresh = await launch();
      try { r = await measure(server, original, v, fresh); } catch (e) { console.log(`${v.id.padEnd(17)} failed (${String(e.message).split(String.fromCharCode(10))[0]})${attempt === 0 ? ', retrying' : ''}`); }
      await fresh.close();
    }
    if (!r) { table[v.id] = { label: v.label, failed: true }; continue; }
    table[v.id] = { label: v.label, ...r };
    // The CPU systems that cost the most, per frame (`--systems`): what a part costs before the GPU sees it.
    if (ARGS.systems) for (const s of [...(r.systems ?? [])].sort((a, b) => b.ms - a.ms).slice(0, 10)) console.log(`    ${String(s.name).padEnd(34)} ${s.ms.toFixed(3).padStart(7)} ms`);
    if (ARGS.probe) console.log('  ' + Object.entries(r.counters).filter(([k]) => k.startsWith('probe.')).map(([k, x]) => `${k.replace('probe.', '')}=${x}`).join('  '));
    if (PASSES) {
      const rows = Object.entries(r.gpuPasses).sort((a, b) => b[1] - a[1]);
      const sum = rows.reduce((t, [, x]) => t + x, 0);
      console.log(`  gpu per pass (${v.id}): graph ${(r.gpu.graph ?? -1).toFixed(2)} ms, passes sum ${sum.toFixed(2)} ms, ${rows.length} passes, ${r.gpuSamples}/${SAMPLES} fresh samples`);
      for (const [k, x] of rows.slice(0, PASSES_TOP)) console.log(`    ${k.slice(5).padEnd(34)} ${x.toFixed(2).padStart(7)} ms  ${(100 * x / Math.max(sum, 1e-9)).toFixed(1).padStart(5)}%`);
      if (ARGS.detail) {
        const segments = Object.entries(r.gpu).filter(([k]) => k.startsWith('pass/') && k.indexOf('/', 5) >= 0)
          .sort((a, b) => b[1] - a[1]);
        for (const [k, x] of segments.slice(0, PASSES_TOP)) console.log(`      ${k.slice(5).padEnd(34)} ${x.toFixed(2).padStart(7)} ms`);
      }
    }
    console.log(`${v.id.padEnd(17)} ${r.ms.toFixed(2).padStart(7)} ms   [${r.min.toFixed(2)}..${r.max.toFixed(2)}]   cpu ${r.cpu.toFixed(2)}   draws ${r.counters['batch.draws'] ?? '?'}  shadow ${r.counters['render.shadow.draws'] ?? '?'}  tris ${((r.counters['render.triangles'] ?? 0) / 1e6).toFixed(2)}M  bakes timed ${r.bakesTimed ?? '?'}  prepass ${r.counters['render.prepass.draws'] ?? '?'} (meshes taken ${r.counters['render.prepass.taken'] ?? '?'}, cut-out ${r.counters['render.prepass.cutout'] ?? '?'}, bent ${r.counters['render.prepass.bent'] ?? '?'}, none ${r.counters['render.prepass.noProgram'] ?? '?'})   ${r.errors.length ? 'ERRORS ' + r.errors[0] : ''}`);
  }
} finally {
  await writeFile(path.join(DIR, 'assets/scenes/main.esscene'), original.scene);
  await writeFile(path.join(DIR, 'game.config.json'), original.config);
  await writeFile(worldFile, original.world);
  await browser.close();
  await new Promise((r) => server.close(r));
}

const base = table.base?.ms;
for (const [id, r] of Object.entries(table)) if (base !== undefined && !r.failed) r.vsBase = +(r.ms - base).toFixed(3);
await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ adapter, size: [W, H], view: VIEW, frames: FRAMES, samples: SAMPLES, table }, null, 1));
console.log(`\nwritten ${path.relative(ROOT, OUT)}`);
if (Object.values(table).some((row) => row.failed || row.errors?.length)) process.exitCode = 1;
