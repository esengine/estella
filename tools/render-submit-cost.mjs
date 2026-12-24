// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  render-submit-cost.mjs — what the renderer's CPU costs a frame to collect and submit draws, measured headless.
 *
 * The CPU side of drawing - walking the scene into a draw list, sorting and merging it, and issuing it to the device -
 * is where an engine built on an ECS should be cheapest. This plays a scene in a headless Chromium (no window, no
 * editor), steps it by the game's own clock until it has settled, and reads the engine's own CPU scopes for the
 * frames that follow: `render.collect`, `render.submit` and the rest, with the draw counts beside them.
 *
 *   node tools/render-submit-cost.mjs                                   # the synthetic scene, every material spread
 *   node tools/render-submit-cost.mjs --scene bistro                    # the Bistro example
 *   node tools/render-submit-cost.mjs --scene sprites2d                 # a 2D scene: sprites, a tilemap, 2D lights, shadows, GI
 *   node tools/render-submit-cost.mjs --scene placements --count 60000 --orbit   # placed instances under a turning camera
 *   node tools/render-submit-cost.mjs --scene placements --shadows --orbit   # the same, casting a sun's shadows on the ground
 *   node tools/render-submit-cost.mjs --scene base --count 20000 --orbit --backend webgpu   # a built base, seen from a room in its middle
 *   node tools/render-submit-cost.mjs --scene lamps --count 400 --orbit --gpu --backend webgpu   # a street at night, --count lamps
 *   node tools/render-submit-cost.mjs --scene lamps2d --count 400 --gpu   # a lit map from above, --count lamps
 *   node tools/render-submit-cost.mjs --scene base --above --orbit --backend webgpu   # the base without its ceilings, looked down on
 *   node tools/render-submit-cost.mjs --scene belts --count 20000 --backend webgpu   # that many items on their way along belts
 *   node tools/render-submit-cost.mjs --scene belts --entities --backend webgpu   # the same, each an entity its script moves
 *   node tools/render-submit-cost.mjs --scene base --quality '{"gpuPlacementInstances":0}' ...   # the same with quality settings of its own
 *   node tools/render-submit-cost.mjs --only unique --count 8192        # one spread, more entities
 *   node tools/render-submit-cost.mjs --backend webgpu ...              # through WebGPU instead of WebGL2
 *   node tools/render-submit-cost.mjs --profile --top 40                # also sample the CPU, by function
 *   node tools/render-submit-cost.mjs --no-export --dir <package>       # an already exported package (A/B builds)
 *   node tools/render-submit-cost.mjs --pending ...                     # also list the shader programs still compiling once it settled
 *
 * The synthetic scene is `--count` static entities in a grid, all in view, cycling the six closed built-in meshes, in
 * one of three material spreads: `shared` (one material, what an engine should merge), `mats64` (64 materials, a game),
 * `unique` (a material each, the worst case). The 2D scene is `--count` sprites over a 512 x 512 tilemap seen from above, in three
 * spreads: `plain` (unlit, what a simple 2D game draws), `lit` (lit sprites and tiles, eight shadowed lamps, a wall in every
 * sixteenth sprite) and `gi` (lit, with 2D global illumination). The placements scene is `--count` instances of four meshes, each
 * with a cheaper far mesh, in 40-unit cells around the camera. The base scene is `--count` entities, each its own piece as a player
 * places them: rooms of floors, ceilings, walls with a doorway, and what stands in them, in eight materials under a sun that casts
 * shadows, so nearly all of it is in the frustum's way and behind a wall. The belts scene is --count items on squares of four belts,
 * all in view, each going from the end of one belt to the start of the next, with every eighth square stopped and full. The lamps scenes hold what is lit still and make --count the
 * point lights, each reaching a few metres of a 240 m square (in 2D, 90 units of a map twice the view
 * across). --orbit turns the camera half a degree a frame, or slides the one of a 2D scene, because a selection under a still camera is
 * kept from the frame before and costs nothing. A function-level profile names wasm functions only from a names build
 * (see the wasm-size notes: ESTELLA_WASM_NAMES=1 with --profiling-funcs).
 */
import { settleRender } from './lib/renderSettle.mjs';
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { writeFile, mkdir, rm } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { serveHost } from './lib/staticServer.mjs';
import { toolArgs } from './lib/toolArgs.mjs';
import { ROOT } from './lib/repo.mjs';
import { cpuSlowdown, slowCpu, slowdownLabel } from './lib/phoneCpu.mjs';
import { gpuPassTotals } from './lib/gpuPassTotals.mjs';

const ARGS = toolArgs({ pending: false, quality: '', orbit: false, above: false, entities: false, shadows: false, backend: ['webgl2', 'webgpu'], scene: 'synthetic', count: '4096', frames: '30', samples: '5', slow: null, w: '1920', h: '1080', top: '30', incl: '', callers: '', systems: '6', avg: '0', only: '', shot: '', out: null, wait: '180000', dir: null, profile: false, glcalls: false, wall: false, audit: false, 'no-export': false, gpu: false, 'gpu-detail': false, logs: false });
const SCENE = ARGS.scene;
const WEBGPU = ARGS.backend === 'webgpu';
const ORBIT = ARGS.orbit;
/** Something moves in every frame, so frames are stepped and read one at a time, the browser taking its turn between them. */
const EACH = ORBIT || SCENE === 'belts';
/** The placements scene's sun casts, its instances are casters, and it has a ground for them to fall on. Written into the package. */
const SHADOWS = ARGS.shadows;
/** How many times slower than this machine the page's CPU runs: a phone's 5 unless --slow says otherwise (lib/phoneCpu.mjs). */
const SLOW = cpuSlowdown(ARGS.slow);
const COUNT = Number(ARGS.count);
const FRAMES = Number(ARGS.frames);
const SAMPLES = Number(ARGS.samples);
const W = Number(ARGS.w);
const H = Number(ARGS.h);
const TOP = Number(ARGS.top);
/** Function names (substrings, comma separated) whose INCLUSIVE time a profile also reports: every sample with one on its stack. */
const INCL = ARGS.incl ? ARGS.incl.split(',') : [];
/** Function names (substrings, comma separated) whose callers a profile also lists: who is paying for a helper every stack ends in. */
const CALLERS = ARGS.callers ? ARGS.callers.split(',') : [];
const PROFILE = ARGS.profile;
/** Count every WebGL call per frame: the CPU work a frame hands the browser, which no GPU stall can hide. */
const GLCALLS = ARGS.glcalls;
/** Time frames with the engine's profiler left off: what a frame costs a player, not a profiled one. No scopes are read. */
const WALL = ARGS.wall;
// --audit: after the scene settles, turn on the engine's change audit, play two seconds, and list the component types written
// without a change stamp (World.setChangeAudit) - the census of what a consumer of changes would not see.
const AUDIT = ARGS.audit;
const NO_EXPORT = ARGS['no-export'];
/**
 * --gpu: the GPU time of each render-graph pass, the mean over 30 frames the device answered for. The loop is paused and frames
 * stepped one at a time; the engine's timer reads back the frames it can (render.gpuTimer.read). A pass a frame did not run (a
 * shadow map it kept) cost that frame nothing, so the mean is over every frame read.
 */
const GPU = ARGS.gpu || ARGS['gpu-detail'];
/** --gpu-detail: the scene pass split by shader as well (pass/scene/<shader>), which costs a query per shader change. */
const GPU_DETAIL = ARGS['gpu-detail'];
const ONLY = ARGS.only ? new Set(ARGS.only.split(',')) : null;
/** A png of the scene once measured, from where --orbit starts, to compare two builds' pictures. */
const SHOT = ARGS.shot;
const OUT = ARGS.out ?? path.join(ROOT, 'output', 'perf', `render-submit-${SCENE}.json`);
const MESHES = ['cube', 'sphere', 'capsule', 'cylinder', 'cone', 'plane'];
const SPREADS = SCENE === 'synthetic' ? ['shared', 'mats64', 'unique'] : SCENE === 'sprites2d' ? ['plain', 'lit', 'gi'] : ['scene'];
/** A scene seen from above has nothing to turn round to: --orbit slides its camera instead, two units a frame. */
const FLAT = SCENE === 'sprites2d' || SCENE === 'lamps2d';
/** Where the camera that --orbit moves stands, and how far it looks down, in radians. */
const EYE = SCENE === 'sprites2d' ? [4096, 4096, 10] : SCENE === 'lamps2d' ? [2048, 2048, 10] : SCENE === 'base' ? [3, ARGS.above ? 60 : 1.7, 3] : SCENE === 'lamps' ? [0, 5, 0] : SCENE === 'belts' ? [0, 90, 150] : [0, 14, 0];
const TILT = SCENE === 'base' && ARGS.above ? 0.7 : SCENE === 'belts' ? 0.6 : 0;

/** What the exporter cooks an asset by: a uuid and its type, beside it. */
const meta = (file, type) => writeFile(`${file}.meta`, JSON.stringify({ uuid: randomUUID(), version: '2.0', type, importer: {} }));

/** The synthetic project: a camera over a grid of static meshes, a sun and a sky, in one material spread. */
async function writeSynthetic(dir, spread) {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await mkdir(path.join(dir, 'assets/scenes'), { recursive: true });
  await mkdir(path.join(dir, 'assets/materials'), { recursive: true });
  await writeFile(path.join(dir, 'project.esproject'), JSON.stringify({ name: 'RenderSubmitCost', version: '1.0', defaultScene: 'assets/scenes/main.esscene' }));
  const materials = spread === 'shared' ? 1 : spread === 'mats64' ? 64 : COUNT;
  for (let m = 0; m < materials; m++) {
    await writeFile(path.join(dir, `assets/materials/m${m}.esmaterial`), JSON.stringify({
      version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_metallic: (m % 7) / 7, u_roughness: 0.2 + (m % 11) / 14 },
    }));
    await meta(path.join(dir, `assets/materials/m${m}.esmaterial`), 'material');
  }
  const side = Math.ceil(Math.sqrt(COUNT));
  const spacing = 140;
  const entities = [
    { id: 0, name: 'Camera', parent: null, children: [], visible: true, components: [
      { type: 'Transform', data: { position: { x: 0, y: side * spacing * 0.75, z: side * spacing * 0.75 }, rotation: { x: -0.3826834, y: 0, z: 0, w: 0.9238795 } } },
      { type: 'Camera', data: { projectionType: 0, fov: 65, nearPlane: 10, farPlane: 100000, isActive: true } }] },
    { id: 1, name: 'Sun', parent: null, children: [], visible: true, components: [
      { type: 'Transform', data: { rotation: { x: -0.42, y: 0.38, z: 0, w: 0.82 } } },
      { type: 'Light', data: { type: 1, intensity: 0.8, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 } } }] },
    { id: 2, name: 'Sky', parent: null, children: [], visible: true, components: [
      { type: 'Transform', data: {} }, { type: 'Light', data: { type: 2, intensity: 0.4, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 } } }] },
  ];
  for (let i = 0; i < COUNT; i++) {
    const x = (i % side) - side / 2, z = Math.floor(i / side) - side / 2;
    const turn = (i * 0.6180339) % 1 * Math.PI;
    entities.push({ id: 10 + i, name: `E${i}`, parent: null, children: [], visible: true, components: [
      { type: 'Transform', data: { position: { x: x * spacing, y: 0, z: z * spacing }, rotation: { x: 0, y: Math.sin(turn / 2), z: 0, w: Math.cos(turn / 2) } } },
      { type: 'MeshRenderer', data: { mesh: `builtin:${MESHES[i % MESHES.length]}`, material: `assets/materials/m${i % materials}.esmaterial`, lit: true, opaque: true, cullBackfaces: true, color: { r: 1, g: 1, b: 1, a: 1 } } },
    ] });
  }
  await writeFile(path.join(dir, 'assets/scenes/main.esscene'), JSON.stringify({ version: '1.0', name: 'Main', entities }));
  await meta(path.join(dir, 'assets/scenes/main.esscene'), 'scene');
}

/** An RGBA picture as a PNG file's bytes: rows unfiltered, deflated. */
function png(width, height, pixel) {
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
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A tilemap's chunks blob (TMAP, version 2: chunk size, id mask and flip H, V, D bits as the engine's constants have them) filled by @p tileAt. */
function tilemapBlob(cells, tileAt) {
  const chunkSize = 16, chunks = cells / chunkSize;
  const out = Buffer.alloc(20 + chunks * chunks * (8 + chunkSize * chunkSize * 2));
  out.writeUInt32LE(0x50414d54, 0);
  [chunkSize, 0x1fff, 0x2000, 0x4000, 0x8000, 0].forEach((v, i) => out.writeUInt16LE(v, 4 + i * 2));
  out.writeUInt32LE(chunks * chunks, 16);
  let at = 20;
  for (let cy = 0; cy < chunks; cy++) {
    for (let cx = 0; cx < chunks; cx++) {
      out.writeInt32LE(cx, at); out.writeInt32LE(cy, at + 4); at += 8;
      for (let ty = 0; ty < chunkSize; ty++) for (let tx = 0; tx < chunkSize; tx++, at += 2) out.writeUInt16LE(tileAt(cx * chunkSize + tx, cy * chunkSize + ty), at);
    }
  }
  return out.toString('base64url');
}

/**
 * The 2D project: an orthographic camera over a 512 x 512 tilemap of 16-unit cells and `--count` 24-unit sprites spread over
 * the view (two atlases, four frames each), in one spread: `plain`, `lit` (lit sprites and tiles, eight shadowed point lights,
 * a ShadowCaster2D on every sixteenth sprite) or `gi` (lit, and a GlobalIllumination2D with eight emitters).
 */
async function writeSprites2D(dir, spread) {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  for (const sub of ['assets/scenes', 'assets/textures']) await mkdir(path.join(dir, sub), { recursive: true });
  await writeFile(path.join(dir, 'project.esproject'), JSON.stringify({ name: 'RenderSubmitCost2D', version: '1.0', defaultScene: 'assets/scenes/main.esscene' }));
  const texture = async (name, size, pixel) => {
    const file = path.join(dir, `assets/textures/${name}.png`);
    await writeFile(file, png(size, size, pixel));
    await meta(file, 'texture');
    return `assets/textures/${name}.png`;
  };
  // Two sprite atlases of four 32-pixel frames, and a tileset of four 16-pixel tiles.
  const atlases = [];
  for (let a = 0; a < 2; a++) {
    atlases.push(await texture(`atlas${a}`, 64, (x, y) => {
      const frame = (x >> 5) + 2 * (y >> 5), dx = (x & 31) - 15.5, dy = (y & 31) - 15.5;
      return dx * dx + dy * dy < 196 ? [80 + 40 * frame, 200 - 60 * a, 120 + 30 * frame, 255] : [0, 0, 0, 0];
    }));
  }
  const tileset = await texture('tiles', 32, (x, y) => {
    const tile = (x >> 4) + 2 * (y >> 4);
    return [60 + 30 * tile, 110 + 20 * tile, 70, 255];
  });
  const lit = spread !== 'plain';
  const W = Number(ARGS.w), H = Number(ARGS.h);
  const entities = [
    { id: 0, name: 'Camera', parent: null, children: [], visible: true, components: [
      { type: 'Transform', data: { position: { x: 4096, y: 4096, z: 10 } } },
      { type: 'Camera', data: { projectionType: 1, orthoSize: H / 2, isActive: true } }] },
    // A tilemap's rows go down from where it stands.
    { id: 1, name: 'Ground', parent: null, children: [], visible: true, components: [
      { type: 'Transform', data: { position: { x: 0, y: 8192, z: 0 } } },
      { type: 'TilemapLayer', data: { cellSize: { x: 16, y: 16 }, tileset, tilesetColumns: 2, visible: true, lit,
        chunks: tilemapBlob(512, (x, y) => 1 + ((x * 7 + y * 13) % 4)) } }] },
    { id: 2, name: 'Ambient', parent: null, children: [], visible: true, components: [
      { type: 'Transform', data: {} }, { type: 'Light', data: { type: 2, intensity: lit ? 0.25 : 1, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 } } }] },
  ];
  let id = 10;
  if (lit) {
    for (let l = 0; l < 8; l++) {
      const x = 4096 - W / 2 + W * ((l % 4) + 0.5) / 4, y = 4096 - H / 2 + H * (Math.floor(l / 4) + 0.5) / 2;
      entities.push({ id: id++, name: `Lamp${l}`, parent: null, children: [], visible: true, components: [
        { type: 'Transform', data: { position: { x, y, z: 0 } } },
        { type: 'Light', data: { type: 0, intensity: 1.2, radius: Math.min(W, H) / 2, enabled: true, color: { r: 1, g: 0.9, b: 0.8, a: 1 } } }] });
      if (spread === 'gi') {
        entities.push({ id: id++, name: `Glow${l}`, parent: null, children: [], visible: true, components: [
          { type: 'Transform', data: { position: { x, y, z: 0 } } },
          { type: 'Emitter2D', data: { color: { r: 1, g: 0.7, b: 0.4, a: 1 }, intensity: 4, size: { x: 24, y: 24 }, enabled: true } }] });
      }
    }
    if (spread === 'gi') {
      entities.push({ id: id++, name: 'GI', parent: null, children: [], visible: true, components: [
        { type: 'GlobalIllumination2D', data: { intensity: 1, resolution: 0.5, bounce: 0.5, enabled: true } }] });
    }
  }
  const side = Math.ceil(Math.sqrt(COUNT * W / H));
  for (let i = 0; i < COUNT; i++) {
    const gx = i % side, gy = Math.floor(i / side), rows = Math.ceil(COUNT / side);
    const frame = i % 4;
    const components = [
      { type: 'Transform', data: { position: { x: 4096 - W / 2 + W * (gx + 0.5) / side, y: 4096 - H / 2 + H * (gy + 0.5) / rows, z: 0 } } },
      { type: 'Sprite', data: { texture: atlases[i % 2], size: { x: 24, y: 24 }, uvOffset: { x: (frame & 1) * 0.5, y: (frame >> 1) * 0.5 },
        uvScale: { x: 0.5, y: 0.5 }, color: { r: 1, g: 1, b: 1, a: 1 }, order: 1, lit } },
    ];
    if (lit && i % 16 === 0) components.push({ type: 'ShadowCaster2D', data: { size: { x: 16, y: 16 }, enabled: true } });
    entities.push({ id: id++, name: `S${i}`, parent: null, children: [], visible: true, components });
  }
  await writeFile(path.join(dir, 'assets/scenes/main.esscene'), JSON.stringify({ version: '1.0', name: 'Main', entities }));
  await meta(path.join(dir, 'assets/scenes/main.esscene'), 'scene');
}

/** The placements project: `--count` instances of four meshes with a far mesh each, on a square field around the camera. */
async function writePlacements(dir) {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await mkdir(path.join(dir, 'assets/scenes'), { recursive: true });
  // Asked for in the project so the package keeps its WGSL; `?headless` alone still draws the same package through WebGL2.
  await writeFile(path.join(dir, 'project.esproject'), JSON.stringify({ name: 'RenderSubmitCostPlacements', version: '1.0', defaultScene: 'assets/scenes/main.esscene',
    features: { rendering: { backend: 'webgpu' } } }));
  const size = 800, side = Math.ceil(Math.sqrt(COUNT)), step = size / side;
  const kinds = ['sphere', 'capsule', 'cylinder', 'cone'].map((mesh, k) => ({
    parts: [{ mesh: `builtin:${mesh}`, lod1Mesh: 'builtin:cube', material: '', texture: '', tint: [0.2 + 0.15 * k, 0.6 - 0.1 * k, 0.2, 1], opaque: true, castShadows: SHADOWS }],
    lodDistance: 90, drawDistance: 380 }));
  const records = [];
  // A golden-ratio scatter inside each square: the same field every run.
  for (let i = 0; i < COUNT; i++) {
    const jx = (i * 0.754877666) % 1, jz = (i * 0.569840291) % 1;
    records.push(i % 4, +(((i % side) + jx) * step - size / 2).toFixed(3), 0, +((Math.floor(i / side) + jz) * step - size / 2).toFixed(3), +((i * 2.399963) % 6.283).toFixed(3), +(0.012 + 0.012 * jx).toFixed(4));
  }
  const entity = (id, name, components) => ({ id, name, parent: null, children: [], visible: true, components });
  const entities = [
    entity(0, 'Camera', [
      { type: 'Transform', data: { position: { x: EYE[0], y: EYE[1], z: EYE[2] } } },
      { type: 'Camera', data: { projectionType: 0, fov: 60, nearPlane: 0.5, farPlane: 1000, isActive: true } }]),
    entity(1, 'Sun', [{ type: 'Transform', data: { rotation: { x: -0.42, y: 0.38, z: 0, w: 0.82 } } },
      { type: 'Light', data: { type: 1, intensity: 0.8, enabled: true, meshShadows: SHADOWS, color: { r: 1, g: 1, b: 1, a: 1 } } }]),
    entity(2, 'Sky', [{ type: 'Transform', data: {} }, { type: 'Light', data: { type: 2, intensity: 0.4, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 } } }]),
    entity(3, 'Field', [{ type: 'Transform', data: {} }, { type: 'PlacedFoliage', data: { sizeX: size, sizeZ: size, cellSize: 40, kinds, records } }]),
  ];
  if (SHADOWS) {
    entities.push(entity(4, 'Ground', [{ type: 'Transform', data: { position: { x: 0, y: -0.5, z: 0 }, scale: { x: size / 100, y: 0.01, z: size / 100 } } },
      { type: 'MeshRenderer', data: { mesh: 'builtin:cube', material: '', lit: true, opaque: true, castShadows: false, color: { r: 0.5, g: 0.5, b: 0.45, a: 1 } } }]));
  }
  await writeFile(path.join(dir, 'assets/scenes/main.esscene'), JSON.stringify({ version: '1.0', name: 'Main', entities }));
  await meta(path.join(dir, 'assets/scenes/main.esscene'), 'scene');
}

/** The base project: square rooms of 6 m, 16 pieces each, `--count` pieces in all, around the one the camera stands in. */
async function writeBase(dir) {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await mkdir(path.join(dir, 'assets/scenes'), { recursive: true });
  await mkdir(path.join(dir, 'assets/materials'), { recursive: true });
  await writeFile(path.join(dir, 'project.esproject'), JSON.stringify({ name: 'RenderSubmitCostBase', version: '1.0', defaultScene: 'assets/scenes/main.esscene',
    features: { rendering: { backend: 'webgpu', quality: { mode: 'high', profiles: { high: ARGS.quality ? JSON.parse(ARGS.quality) : {} } } } } }));
  const FLOOR = 0, CEILING = 1, WALL = 2, PROP = 3;
  for (let m = 0; m < 8; m++) {
    await writeFile(path.join(dir, `assets/materials/m${m}.esmaterial`), JSON.stringify({
      version: '1.0', type: 'material', shader: 'builtin:model', blendMode: 0, depthTest: true, depthWrite: true, cull: 0,
      properties: { u_metallic: (m % 3) / 3, u_roughness: 0.3 + m / 14 },
    }));
    await meta(path.join(dir, `assets/materials/m${m}.esmaterial`), 'material');
  }
  const entity = (id, name, components) => ({ id, name, parent: null, children: [], visible: true, components });
  const entities = [
    entity(0, 'Camera', [
      { type: 'Transform', data: { position: { x: EYE[0], y: EYE[1], z: EYE[2] } } },
      { type: 'Camera', data: { projectionType: 0, fov: 70, nearPlane: 0.1, farPlane: 1000, isActive: true } },
      // With an effect the scene is drawn into a picture whose depth can be read, which is what hides a piece behind a wall.
      { type: 'PostProcessVolume', data: { isGlobal: true, priority: 0, weight: 1, effects: [{ type: 'fxaa', enabled: true, uniforms: {} }] } }]),
    entity(1, 'Sun', [{ type: 'Transform', data: { rotation: { x: -0.42, y: 0.38, z: 0, w: 0.82 } } },
      { type: 'Light', data: { type: 1, intensity: 0.8, enabled: true, meshShadows: true, color: { r: 1, g: 1, b: 1, a: 1 } } }]),
    entity(2, 'Sky', [{ type: 'Transform', data: {} }, { type: 'Light', data: { type: 2, intensity: 0.4, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 } } }]),
  ];
  // The built-in meshes are 100 units across.
  const piece = (mesh, material, at, size, tint = 1) => {
    if (entities.length - 3 >= COUNT) return;
    entities.push(entity(10 + entities.length, `P${entities.length}`, [
      { type: 'Transform', data: { position: { x: at[0], y: at[1], z: at[2] }, scale: { x: size[0] / 100, y: size[1] / 100, z: size[2] / 100 } } },
      { type: 'MeshRenderer', data: { mesh: `builtin:${mesh}`, material: `assets/materials/m${material}.esmaterial`, lit: true, opaque: true, cullBackfaces: true,
        castShadows: true, color: { r: tint, g: tint, b: tint, a: 1 } } }]));
  };
  const ROOM = 6, HEIGHT = 3, side = Math.ceil(Math.sqrt(COUNT / (ARGS.above ? 12 : 16))), first = -Math.floor(side / 2);
  for (let i = 0; i < side * side; i++) {
    const gx = first + (i % side), gz = first + Math.floor(i / side), x = gx * ROOM, z = gz * ROOM;
    const dice = (k) => (Math.abs(gx * 73856093 ^ gz * 19349663 ^ k * 83492791) % 997) / 997;
    for (const [dx, dz] of [[1.5, 1.5], [4.5, 1.5], [1.5, 4.5], [4.5, 4.5]]) {
      piece('cube', FLOOR, [x + dx, -0.05, z + dz], [3, 0.1, 3], 0.7 + 0.3 * dice(dx + 7 * dz));
      if (!ARGS.above) piece('cube', CEILING, [x + dx, HEIGHT + 0.05, z + dz], [3, 0.1, 3]);
    }
    // Two walls a room, the others being its neighbours'; one of the four panels is the doorway.
    const door = Math.floor(dice(1) * 4);
    [[1.5, 0], [4.5, 0], [0, 1.5], [0, 4.5]].forEach(([dx, dz], k) => {
      if (k !== door) piece('cube', WALL, [x + dx, HEIGHT / 2, z + dz], dz === 0 ? [3, HEIGHT, 0.2] : [0.2, HEIGHT, 3], 0.8 + 0.2 * dice(k + 11));
    });
    ['sphere', 'capsule', 'cylinder', 'cone', 'sphere'].forEach((mesh, k) => {
      const size = 0.5 + 0.7 * dice(k + 21);
      // Clear of the room's middle, where the camera stands.
      const angle = ((k + 0.5 + dice(k + 31) * 0.5) / 5) * Math.PI * 2;
      piece(mesh, PROP + k, [x + 3 + Math.cos(angle) * 2.1, size / 2, z + 3 + Math.sin(angle) * 2.1], [size, size, size]);
    });
  }
  await writeFile(path.join(dir, 'assets/scenes/main.esscene'), JSON.stringify({ version: '1.0', name: 'Main', entities }));
  await meta(path.join(dir, 'assets/scenes/main.esscene'), 'scene');
}

/**
 * The belts project: squares of four belts 16 m long, `--count` items on them, half a metre apart where they queue. Nothing of it runs
 * for each item: the script puts one on the next belt when it comes to the end of its own.
 */
async function writeBelts(dir) {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  for (const sub of ['assets/scenes', 'src']) await mkdir(path.join(dir, sub), { recursive: true });
  await writeFile(path.join(dir, 'project.esproject'), JSON.stringify({ name: 'RenderSubmitCostBelts', version: '1.0', defaultScene: 'assets/scenes/main.esscene',
    features: { rendering: { backend: 'webgpu', quality: { mode: 'high', profiles: { high: ARGS.quality ? JSON.parse(ARGS.quality) : {} } } } } }));
  const entity = (id, name, components) => ({ id, name, parent: null, children: [], visible: true, components });
  const turn = [Math.sin(-TILT / 2), Math.cos(TILT / 2)];
  const box = (id, name, at, size, tone) => entity(id, name, [
    { type: 'Transform', data: { position: { x: at[0], y: at[1], z: at[2] }, scale: { x: size[0] / 100, y: size[1] / 100, z: size[2] / 100 } } },
    { type: 'MeshRenderer', data: { mesh: 'builtin:cube', lit: true, opaque: true, cullBackfaces: true, castShadows: true, color: { r: tone, g: tone, b: tone, a: 1 } } }]);
  const LENGTH = 16, PITCH = 18, EACH = 20, squares = Math.ceil(COUNT / (4 * EACH)), side = Math.ceil(Math.sqrt(squares));
  const entities = [
    entity(0, 'Camera', [
      { type: 'Transform', data: { position: { x: EYE[0], y: EYE[1], z: EYE[2] }, rotation: { x: turn[0], y: 0, z: 0, w: turn[1] } } },
      { type: 'Camera', data: { projectionType: 0, fov: 60, nearPlane: 0.5, farPlane: 1000, isActive: true } },
      { type: 'PostProcessVolume', data: { isGlobal: true, priority: 0, weight: 1, effects: [{ type: 'fxaa', enabled: true, uniforms: {} }] } }]),
    entity(1, 'Sun', [{ type: 'Transform', data: { rotation: { x: -0.42, y: 0.38, z: 0, w: 0.82 } } },
      { type: 'Light', data: { type: 1, intensity: 0.8, enabled: true, meshShadows: true, color: { r: 1, g: 1, b: 1, a: 1 } } }]),
    entity(2, 'Sky', [{ type: 'Transform', data: {} }, { type: 'Light', data: { type: 2, intensity: 0.4, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 } } }]),
    box(3, 'Ground', [0, -0.55, 0], [side * PITCH + 20, 0.1, side * PITCH + 20], 0.4),
  ];
  ['cube', 'cylinder', 'cone', 'capsule'].forEach((mesh, k) => entities.push(entity(4 + k, `Item ${mesh}`, [{ type: 'Transform', data: {} },
    { type: 'MeshRenderer', data: { mesh: `builtin:${mesh}`, lit: true, opaque: true, cullBackfaces: true, castShadows: true, enabled: false } }])));
  const corners = [];
  for (let i = 0; i < squares; i++) {
    const x = ((i % side) - side / 2) * PITCH, z = (Math.floor(i / side) - side / 2) * PITCH, h = LENGTH / 2;
    corners.push([x, z]);
    [[0, -h, LENGTH, 0.8], [h, 0, 0.8, LENGTH], [0, h, LENGTH, 0.8], [-h, 0, 0.8, LENGTH]].forEach(([dx, dz, sx, sz], k) =>
      entities.push(box(10 + i * 4 + k, `Belt ${i} ${k}`, [x + dx, -0.25, z + dz], [sx, 0.4, sz], 0.25)));
  }
  await writeFile(path.join(dir, 'assets/scenes/main.esscene'), JSON.stringify({ version: '1.0', name: 'Main', entities }));
  await meta(path.join(dir, 'assets/scenes/main.esscene'), 'scene');
  await writeFile(path.join(dir, 'src/main.ts'), `
import { addSystemToSchedule, defineSystem, Schedule, Time, Res, GetWorld, MeshRenderer, Name, Transform, type Entity, type World, type TimeData } from 'esengine';
import { PathTraffic, type PathTrafficAPI } from 'esengine/gameplay';

const CORNERS: [number, number][] = ${JSON.stringify(corners)};
const COUNT = ${COUNT}, H = ${LENGTH / 2}, EACH = ${EACH};
const ENTITIES = ${ARGS.entities};
/** --entities: what the same picture takes without paths, an entity for each item and a script that moves them all. */
let moved: { entity: Entity; square: number; at: number; speed: number }[] = [];

function move(world: World, delta: number): void {
  for (const item of moved) {
    if (item.speed === 0) continue;
    item.at = (item.at + item.speed * delta) % (8 * H);
    const transform = world.get(item.entity, Transform);
    place(transform.position, item.square, item.at);
    world.set(item.entity, Transform, transform);
  }
}
function place(p: { x: number; y: number; z: number }, square: number, at: number): void {
  const k = Math.floor(at / (2 * H)), on = at - k * 2 * H - H, [x, z] = CORNERS[square]!;
  p.x = x + (k === 0 ? on : k === 1 ? H : k === 2 ? -on : -H);
  p.y = 0.17;
  p.z = z + (k === 0 ? -H : k === 1 ? on : k === 2 ? H : -on);
}

let belts: number[] = [], kinds: number[] = [], lookOf: Map<number, [number, { r: number; g: number; b: number }]>, due: Float64Array;

function build(world: World, traffic: PathTrafficAPI): void {
  const looks = world.getEntitiesWithComponents([Name, MeshRenderer]).filter((e) => world.get(e, Name).value.startsWith('Item '));
  if (looks.length < 4) return;
  traffic.regionSize = 64;
  kinds = looks.map((e, k) => traffic.addKind({
    look: { ...world.get(e, MeshRenderer), enabled: true }, position: { x: 0, y: 0.17, z: 0 }, scale: { x: 0.0034, y: 0.0034 - 0.0004 * k, z: 0.0034 } }));
  lookOf = new Map();
  let left = COUNT;
  CORNERS.forEach(([x, z], i) => {
    const at = [[-H, -H], [H, -H], [H, H], [-H, H]].map(([dx, dz]) => ({ x: x + dx!, y: 0, z: z + dz! }));
    for (let k = 0; k < 4; k++) {
      const belt = traffic.addPath({ along: [at[k]!, at[(k + 1) % 4]!], speed: i % 8 === 7 ? 0 : 2, spacing: 0.5 });
      belts.push(belt);
      for (let n = 0; n < EACH && left > 0; n++, left--) {
        const kind = kinds[(i * 7 + k + n) % 4]!, t = ((i * 31 + n * 17) % 16) / 15;
        const colour = { r: 0.4 + 0.6 * t, g: 0.9 - 0.4 * t, b: 0.5 };
        if (ENTITIES) {
          const look = (i * 7 + k + n) % 4, entity = world.spawn(), item = { entity, square: i, at: k * 2 * H + 15.5 - n * 0.75, speed: i % 8 === 7 ? 0 : 2 };
          const position = { x: 0, y: 0, z: 0 };
          place(position, i, item.at);
          world.insert(entity, Transform, { position, scale: { x: 0.0034, y: 0.0034 - 0.0004 * look, z: 0.0034 } });
          world.insert(entity, MeshRenderer, { ...world.get(looks[look]!, MeshRenderer), enabled: true, color: { ...colour, a: 1 } });
          moved.push(item);
          continue;
        }
        lookOf.set(traffic.enter(belt, kind, 15.5 - n * 0.75, colour), [kind, colour]);
      }
    }
  });
  due = Float64Array.from(belts, (belt) => traffic.arrival(belt));
}

addSystemToSchedule(Schedule.Update, defineSystem([Res(Time), Res(PathTraffic), GetWorld()], (time: TimeData, traffic: PathTrafficAPI, world: World) => {
  if (belts.length === 0) { build(world, traffic); return; }
  if (ENTITIES) { move(world, time.delta); return; }
  for (let i = 0; i < belts.length; i++) {
    if (due[i]! > time.elapsed) continue;
    const item = traffic.front(belts[i]!), look = lookOf.get(item)!, square = i & ~3;
    const next = traffic.enter(belts[square + ((i + 1) & 3)]!, look[0], 0, look[1]);
    if (next === 0) continue;
    traffic.leave(item);
    lookOf.delete(item);
    lookOf.set(next, look);
    due[i] = traffic.arrival(belts[i]!);
    const on = square + ((i + 1) & 3);
    if (due[on] === Infinity) due[on] = traffic.arrival(belts[on]!);
  }
}, { name: 'BeltSystem' }));
`);
}

/**
 * The lamps projects: 1200 lit pieces on a ground (3D), or a lit tilemap under lit sprites (2D), under `--count` point lights that
 * reach a small part of the picture each, as street lamps, torches and muzzle flashes do. None casts a shadow.
 */
async function writeLamps(dir, flat) {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  for (const sub of ['assets/scenes', 'assets/textures']) await mkdir(path.join(dir, sub), { recursive: true });
  await writeFile(path.join(dir, 'project.esproject'), JSON.stringify({ name: 'RenderSubmitCostLamps', version: '1.0', defaultScene: 'assets/scenes/main.esscene',
    features: { rendering: { backend: 'webgpu', quality: { mode: 'high' } } } }));
  const entity = (id, name, components) => ({ id, name, parent: null, children: [], visible: true, components });
  // A golden-ratio scatter: the same field every run, and nested, so more lamps are the fewer ones and others.
  const scatter = (i, salt) => [((i + salt) * 0.754877666) % 1, ((i + salt) * 0.569840291) % 1];
  const entities = [];
  const lamp = (i, at, radius) => entities.push(entity(entities.length, `Lamp${i}`, [{ type: 'Transform', data: { position: { x: at[0], y: at[1], z: at[2] } } },
    { type: 'Light', data: { type: 0, intensity: 1.5 + 0.0001 * (i % 97), radius, enabled: true,
      color: { r: 0.6 + 0.4 * ((i * 0.31) % 1), g: 0.6 + 0.4 * ((i * 0.57) % 1), b: 0.6 + 0.4 * ((i * 0.83) % 1), a: 1 } } }]));
  if (flat) {
    const tiles = path.join(dir, 'assets/textures/tiles.png');
    await writeFile(tiles, png(32, 32, (x, y) => { const tile = (x >> 4) + 2 * (y >> 4); return [130 + 30 * tile, 150 + 20 * tile, 140, 255]; }));
    await meta(tiles, 'texture');
    entities.push(
      entity(0, 'Camera', [{ type: 'Transform', data: { position: { x: 2048, y: 2048, z: 10 } } }, { type: 'Camera', data: { projectionType: 1, orthoSize: H / 2, isActive: true } }]),
      // A tilemap's rows go down from where it stands.
      entity(1, 'Ground', [{ type: 'Transform', data: { position: { x: 0, y: 4096, z: 0 } } }, { type: 'TilemapLayer', data: { cellSize: { x: 16, y: 16 }, tileset: 'assets/textures/tiles.png', tilesetColumns: 2,
        visible: true, lit: true, chunks: tilemapBlob(256, (x, y) => 1 + ((x * 7 + y * 13) % 4)) } }]),
      entity(2, 'Ambient', [{ type: 'Transform', data: {} }, { type: 'Light', data: { type: 2, intensity: 0.15, enabled: true, color: { r: 1, g: 1, b: 1, a: 1 } } }]));
    for (let i = 0; i < 1200; i++) {
      const [u, v] = scatter(i, 5000);
      entities.push(entity(entities.length, `S${i}`, [{ type: 'Transform', data: { position: { x: 2048 + (u - 0.5) * W * 2, y: 2048 + (v - 0.5) * H * 2, z: 0 } } },
        { type: 'Sprite', data: { texture: 'assets/textures/tiles.png', size: { x: 40, y: 40 }, color: { r: 1, g: 0.8, b: 0.7, a: 1 }, order: 1, lit: true } }]));
    }
    for (let i = 0; i < COUNT; i++) { const [u, v] = scatter(i, 0); lamp(i, [2048 + (u - 0.5) * W * 2, 2048 + (v - 0.5) * H * 2, 0], 90); }
  } else {
    const SIZE = 240;
    // The built-in meshes are 100 units across.
    const piece = (mesh, at, size, tint) => entities.push(entity(entities.length, `P${entities.length}`, [
      { type: 'Transform', data: { position: { x: at[0], y: at[1], z: at[2] }, scale: { x: size[0] / 100, y: size[1] / 100, z: size[2] / 100 } } },
      { type: 'MeshRenderer', data: { mesh: `builtin:${mesh}`, material: '', lit: true, opaque: true, castShadows: false, color: { r: tint, g: tint, b: tint, a: 1 } } }]));
    entities.push(
      entity(0, 'Camera', [{ type: 'Transform', data: { position: { x: EYE[0], y: EYE[1], z: EYE[2] } } },
        { type: 'Camera', data: { projectionType: 0, fov: 60, nearPlane: 0.2, farPlane: 1000, isActive: true } }]),
      entity(1, 'Sky', [{ type: 'Transform', data: {} }, { type: 'Light', data: { type: 2, intensity: 0.08, enabled: true, color: { r: 0.6, g: 0.7, b: 1, a: 1 } } }]));
    piece('cube', [0, -0.5, 0], [SIZE, 1, SIZE], 0.6);
    for (let i = 0; i < 1200; i++) {
      const [u, v] = scatter(i, 5000), size = 1 + 2.5 * ((i * 0.37) % 1), x = (u - 0.5) * SIZE, z = (v - 0.5) * SIZE;
      if (Math.hypot(x, z) > 6) piece(MESHES[i % 5], [x, size / 2, z], [size, size, size], 0.5 + 0.4 * ((i * 0.71) % 1));
    }
    for (let i = 0; i < COUNT; i++) { const [u, v] = scatter(i, 0); lamp(i, [(u - 0.5) * SIZE, 2.5, (v - 0.5) * SIZE], 7); }
  }
  await writeFile(path.join(dir, 'assets/scenes/main.esscene'), JSON.stringify({ version: '1.0', name: 'Main', entities }));
  await meta(path.join(dir, 'assets/scenes/main.esscene'), 'scene');
}

function exportProject(project, out) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'pipeline/bin/estella.mjs'), 'export', project, '--out', out, '--platform', 'web'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`export of ${project} failed`);
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

async function measure(browser, dir) {
  const server = await serveHost(dir);
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await slowCpu(page, SLOW);
  await page.addInitScript(({ eye, tilt, flat }) => {
    window.__orbit = (c, frame) => {
      const half = (frame * Math.PI) / 720;
      const seen = flat ? c.setPose('Camera', [eye[0] + 2 * (frame % 240), eye[1], eye[2]], [0, 0, 0, 1])
        : c.setPose('Camera', eye, [-Math.cos(half) * Math.sin(tilt / 2), Math.sin(half) * Math.cos(tilt / 2), Math.sin(half) * Math.sin(tilt / 2), Math.cos(half) * Math.cos(tilt / 2)]);
      if (!seen) throw new Error('--orbit needs an entity named Camera');
    };
  }, { eye: EYE, tilt: TILT, flat: FLAT });
  if (WEBGPU) {
    // The device the engine draws with, kept so a sample can wait for the work it submitted.
    await page.addInitScript(() => {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...a) { return (window.__gpuDevice = await request.apply(this, a)); };
    });
  }
  if (GLCALLS) {
    await page.addInitScript(() => {
      const counts = (window.__glCalls = {});
      for (const proto of [WebGL2RenderingContext.prototype]) {
        for (const name of Object.getOwnPropertyNames(proto)) {
          const d = Object.getOwnPropertyDescriptor(proto, name);
          if (!d || typeof d.value !== 'function' || name === 'constructor') continue;
          const f = d.value;
          proto[name] = function (...a) { counts[name] = (counts[name] ?? 0) + 1; return f.apply(this, a); };
        }
      }
    });
  }
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  const audit = [];
  if (AUDIT) page.on('console', (m) => { if (m.text().includes('change audit:')) audit.push(m.text().replace(/^.*change audit: /, '')); });
  if (ARGS.logs) {
    page.on('console', (m) => { if (['warning', 'error'].includes(m.type())) console.log(`  [${m.type()}] ${m.text().slice(0, 300)}`); });
    page.on('pageerror', (e) => console.log(`  [pageerror] ${String(e).slice(0, 300)}`));
    page.on('response', (r) => { if (r.status() >= 400) console.log(`  [http ${r.status()}] ${r.url()}`); });
  }
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless${WEBGPU ? '&webgpu' : ''}`, { waitUntil: 'load', timeout: 180000 });
    await page.waitForFunction(() => window.__estellaCooked?.booted, null, { timeout: Number(ARGS.wait) });
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    const settled = await page.evaluate(settleRender);
    // --pending: the shader programs still compiling once the scene settled (a compile that never ends holds back what waits for the queue).
    if (ARGS.pending) {
      const pending = await page.evaluate(() => window.__estellaCooked.pendingPrograms?.() ?? '(this package has no pendingPrograms)');
      const lines = pending.trim() ? pending.trim().split(String.fromCharCode(10)) : [];
      console.log(`         pending programs: ${lines.length ? lines.length : 'none'}`);
      for (const line of lines) console.log(`           ${line}`);
    }
    let auditTotal = null;
    if (AUDIT) {
      auditTotal = await page.evaluate(async () => {
        const c = window.__estellaCooked;
        if (!c.changeAudit) throw new Error('this package has no change audit (no changeAudit()): re-export it');
        c.changeAudit(true);
        for (let i = 0; i < 12; i++) { await c.step(10, 1 / 60); await new Promise((r) => setTimeout(r, 10)); }
        const total = c.changeAuditTotal();
        c.changeAudit(false);
        return total;
      });
    }
    let cdp = null;
    if (PROFILE) {
      cdp = await context.newCDPSession(page);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
    }
    const result = await page.evaluate(async ({ frames, samples, profile, wall, orbit, each }) => {
      const c = window.__estellaCooked;
      const sync = () => (window.__gpuDevice ? window.__gpuDevice.queue.onSubmittedWorkDone() : c.capture().rgba[0]);
      let turn = 0;
      // Turned from outside the timed scopes: the renderer's own are what the two paths are compared by. Paused, the page still draws
      // when the browser asks, a frame that stands still and would be the one read, so only these steps may draw. What is read is the
      // mean over the frames, a page's clock being too coarse for one.
      if (each) c.setPaused(true, { manualFrames: true });
      let turned = {};
      let waited = 0;
      const run = async (n) => {
        waited = 0;
        if (!each) return c.step(n, 1 / 60);
        turned = {};
        for (let i = 0; i < n; i++) {
          if (orbit) window.__orbit(c, turn++);
          await c.step(1, 1 / 60);
          if (!wall) for (const [k, v] of Object.entries(c.costs().native)) turned[k] = (turned[k] ?? 0) + v / n;
          // A page hands the browser its turn between two frames, and that is when what the GPU wrote for the CPU arrives.
          const rest = performance.now();
          await new Promise((r) => setTimeout(r, 0));
          waited += performance.now() - rest;
        }
      };
      if (!wall) { c.render(); c.costs(); } else if (!c.quiet) throw new Error('this package cannot turn its profiler off (no quiet()): re-export it'); else c.quiet();
      await run(frames); await sync();
      const ms = [];
      const scopes = [];
      if (profile) await new Promise((r) => setTimeout(r, 0));
      for (let s = 0; s < samples; s++) {
        const t0 = performance.now();
        await run(frames);
        await sync();
        ms.push((performance.now() - t0 - waited) / frames);
        if (!wall) {
          const counters = c.render();
          if (counters['render.mesh.previewing'] || counters['render.draws.waitingForProgram']) {
            throw new Error('Material compilation resumed during the timed samples');
          }
        }
        scopes.push(wall ? {} : each ? turned : c.costs().native);
      }
      let gl = null;
      if (window.__glCalls) {
        for (const k of Object.keys(window.__glCalls)) delete window.__glCalls[k];
        await c.step(frames, 1 / 60);
        gl = Object.fromEntries(Object.entries(window.__glCalls).map(([k, v]) => [k, v / frames]));
      }
      const costs = wall ? { systems: [] } : c.costs();
      return { ms, scopes, counters: wall ? {} : c.render(), systems: costs.systems, gl };
    }, { frames: FRAMES, samples: SAMPLES, profile: PROFILE, wall: WALL, orbit: ORBIT, each: EACH });
    // --avg N: each system's and scope's time as the mean over N frames stepped one at a time. A page's clock ticks in
    // tenths of a millisecond, so one frame's reading of a system that takes microseconds is 0 or 0.1; the mean is not.
    if (Number(ARGS.avg) > 0 && !WALL) {
      const mean = await page.evaluate(async (n) => {
        const c = window.__estellaCooked;
        const sys = new Map(), scopes = new Map();
        for (let i = 0; i < n; i++) {
          await c.step(1, 1 / 60);
          const k = c.costs();
          for (const s of k.systems ?? []) sys.set(s.name, (sys.get(s.name) ?? 0) + s.ms);
          for (const s of k.scopes ?? []) scopes.set(s.name, (scopes.get(s.name) ?? 0) + s.ms);
        }
        const rows = (m) => [...m].map(([name, ms]) => ({ name, ms: ms / n }));
        return { systems: rows(sys), scopes: rows(scopes) };
      }, Number(ARGS.avg));
      result.systems = mean.systems;
      result.meanScopes = mean.scopes;
    }
    let gpu = null;
    if (GPU) {
      const frames = await page.evaluate(async ({ detail, orbit, each }) => {
        const c = window.__estellaCooked;
        if (!c.gpu) throw new Error('this package cannot read GPU times (no gpu()): re-export it');
        // Turning, a frame the page drew by itself between two steps would stand still, and be the one read.
        c.setPaused?.(true, { manualFrames: each });
        c.gpu();
        const out = [];
        let read = -1;
        for (let i = 0; i < 1500 && out.length < 30; i++) {
          if (orbit) window.__orbit(c, i);
          await c.step(1, 1 / 60);
          await new Promise((r) => setTimeout(r, 30));
          const times = c.gpu(detail);
          const now = c.render()['render.gpuTimer.read'] ?? 0;
          // A frame the device has answered for since the last look; the first answers carry the warm-up and are passed over.
          if (now !== read && now > 3 && Object.keys(times).some((k) => k.startsWith('pass/'))) out.push(times);
          read = now;
        }
        c.setPaused?.(false);
        return out;
      }, { detail: GPU_DETAIL, orbit: ORBIT, each: EACH });
      const meanScopes = (samples) => {
        const names = [...new Set(samples.flatMap((f) => Object.keys(f)))];
        return Object.fromEntries(names.map((k) => [k,
          samples.reduce((sum, frame) => sum + (frame[k] ?? 0), 0) / samples.length]));
      };
      // The median too: another program on the GPU stretches the frames it takes a turn in, and a mean cannot tell those from a slow pass.
      const passes = frames.map(gpuPassTotals);
      const passMedian = Object.fromEntries([...new Set(passes.flatMap((f) => Object.keys(f)))].map((k) => [k, median(passes.map((f) => f[k] ?? 0))]));
      gpu = { frames: frames.length, mean: meanScopes(frames), passMean: meanScopes(passes), passMedian };
    }
    let profile = null;
    if (cdp) {
      await cdp.send('Profiler.start');
      await page.evaluate(async ({ frames }) => { const c = window.__estellaCooked; for (let i = 0; i < 4; i++) await c.step(frames, 1 / 60); }, { frames: FRAMES });
      profile = (await cdp.send('Profiler.stop')).profile;
      await nameByText(page, profile);
    }
    if (SHOT) {
      // Where a moving camera had got to depends on how many frames the device answered for: the picture is of one place.
      if (ORBIT) {
        await page.evaluate(async () => {
          const c = window.__estellaCooked;
          c.setPaused(true, { manualFrames: true });
          window.__orbit(c, 0);
          await c.step(4, 1 / 60);
        });
      }
      await mkdir(path.dirname(path.resolve(SHOT)), { recursive: true });
      await page.locator('canvas').first().screenshot({ path: path.resolve(SHOT) });
    }
    const keys = new Set(result.scopes.flatMap((s) => Object.keys(s ?? {})));
    const native = {};
    for (const k of keys) native[k] = median(result.scopes.map((s) => s?.[k] ?? 0));
    return { ms: median(result.ms), native, counters: result.counters, systems: result.systems, meanScopes: result.meanScopes, settled, errors, profile, gl: result.gl,
             audit: AUDIT ? { total: auditTotal, lines: audit } : null, gpu };
  } finally {
    await context.close();
    await new Promise((r) => server.close(r));
  }
}

/**
 * An exported package is mangled, so a function's name says little: beside it goes the source text it starts at, which can be found in
 * the SDK. Fetched while the page's server still answers.
 */
async function nameByText(page, profile) {
  const urls = [...new Set(profile.nodes.map((n) => n.callFrame.url).filter((u) => /^http.*\.js(\?|$)/.test(u)))];
  const text = new Map();
  for (const url of urls) {
    const body = await page.evaluate((u) => fetch(u).then((r) => (r.ok ? r.text() : '')).catch(() => ''), url);
    text.set(url, body.split('\n'));
  }
  for (const { callFrame: f } of profile.nodes) {
    const line = text.get(f.url)?.[f.lineNumber];
    if (line) f.functionName = `${f.functionName || '(anonymous)'} «${line.slice(Math.max(0, f.columnNumber - 20), f.columnNumber + 60).trim()}»`;
  }
}

/** Self time by function, from a CDP profile: what the CPU was doing, not who asked. */
function bySelf(profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const dt = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) {
    const n = byId.get(profile.samples[i]);
    const cf = n.callFrame;
    const key = `${cf.functionName || '(anonymous)'}  ${cf.url ? path.basename(cf.url) : ''}`;
    self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
  }
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const inclusive = {};
  for (const name of INCL) inclusive[name] = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const hit = new Set();
    for (let id = profile.samples[i]; id !== undefined; id = parent.get(id)) {
      const fn = byId.get(id).callFrame.functionName;
      for (const name of INCL) if (fn.includes(name)) hit.add(name);
    }
    for (const name of hit) inclusive[name] += (dt[i] ?? 0) / 1000;
  }
  // Who calls each --callers function: its self time, by the three frames above it.
  const callers = {};
  for (const name of CALLERS) callers[name] = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const leaf = byId.get(profile.samples[i]).callFrame.functionName;
    for (const name of CALLERS) {
      if (!leaf.includes(name)) continue;
      const chain = [];
      for (let id = parent.get(profile.samples[i]); id !== undefined && chain.length < 3; id = parent.get(id)) chain.push(byId.get(id).callFrame.functionName || '(anonymous)');
      const key = chain.join(' < ');
      callers[name].set(key, (callers[name].get(key) ?? 0) + (dt[i] ?? 0) / 1000);
    }
  }
  return { total, rows: [...self.entries()].sort((a, b) => b[1] - a[1]), inclusive, callers };
}

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-unsafe-swiftshader',
    ...(WEBGPU ? ['--enable-unsafe-webgpu', '--disable-dawn-features=use_dxc'] : [])],
});
const table = {};
try {
  for (const spread of SPREADS) {
    if (ONLY && !ONLY.has(spread)) continue;
    const dir = path.resolve(ARGS.dir ?? path.join(ROOT, 'output', 'perf', `submit-${SCENE}-${spread}`));
    if (!NO_EXPORT) {
      const write = { synthetic: writeSynthetic, sprites2d: writeSprites2D, placements: writePlacements, base: writeBase, belts: writeBelts,
        lamps: (d) => writeLamps(d, false), lamps2d: (d) => writeLamps(d, true) }[SCENE];
      if (write) {
        const project = path.join(ROOT, 'output', 'perf', `submit-project-${SCENE}-${spread}`);
        await write(project, spread);
        exportProject(project, dir);
      } else {
        exportProject(path.join(ROOT, 'examples', SCENE), dir);
      }
    }
    const r = await measure(browser, dir);
    const n = r.native, c = r.counters;
    const renderCpu = (n['render.collect'] ?? 0) + (n['render.finalize'] ?? 0) + (n['render.submit'] ?? 0) + (n['render.graph'] ?? 0);
    table[spread] = { ms: r.ms, renderCpu, native: n, counters: c, settled: r.settled, errors: r.errors, gl: r.gl, audit: r.audit, gpu: r.gpu };
    if (r.gpu) {
      console.log(`         gpu over ${r.gpu.frames} frames (mean ms; a pass a frame did not run counts 0):`);
      const summary = [...Object.entries(r.gpu.mean).filter(([k]) => !k.startsWith('pass/')),
        ...Object.entries(r.gpu.passMean)];
      for (const [k, v] of summary.sort((a, b) => b[1] - a[1])) {
        if (v >= 0.05) console.log(`           ${k.padEnd(36)} ${v.toFixed(2)}`);
      }
      if (GPU_DETAIL) {
        const segments = Object.entries(r.gpu.mean).filter(([k]) => k.startsWith('pass/') && k.indexOf('/', 5) >= 0)
          .sort((a, b) => b[1] - a[1]);
        for (const [k, v] of segments) if (v >= 0.05) console.log(`             ${k.padEnd(36)} ${v.toFixed(2)}`);
      }
    }
    console.log(`${spread.padEnd(8)} frame ${r.ms.toFixed(2)} ms   collect ${(n['render.collect'] ?? 0).toFixed(2)}  finalize ${(n['render.finalize'] ?? 0).toFixed(2)}  submit ${(n['render.submit'] ?? 0).toFixed(2)}  graph ${(n['render.graph'] ?? 0).toFixed(2)}  -> render CPU ${renderCpu.toFixed(2)} ms   draws ${c['batch.draws'] ?? '?'} (gpu ${c['render.gpu.draws'] ?? '?'}, merged ${c['batch.merged'] ?? '?'}, shadow ${c['render.shadow.draws'] ?? '?'})  tris ${((c['render.triangles'] ?? 0) / 1e6).toFixed(2)}M  settled ${r.settled}${r.errors.length ? '  ERRORS ' + r.errors[0] : ''}`);
    const breaks = Object.entries(c).filter(([k]) => k.startsWith('batch.break.')).map(([k, v]) => `${k.slice(12)}=${v}`).join(' ');
    if (breaks) console.log(`         merge breaks: ${breaks}`);
    const sys = (r.systems ?? []).slice().sort((a, b) => b.ms - a.ms).slice(0, Number(ARGS.systems)).map((s) => `${s.name} ${s.ms.toFixed(3)}`).join(', ');
    // Reading the clock round every system and scope is itself most of what a small one shows: for a cost, use --wall or --profile.
    if (sys) console.log(`         top systems (each with its own timing cost, so not a share of the frame): ${sys}`);
    if (r.meanScopes?.length) console.log(`         scopes: ${r.meanScopes.sort((a, b) => b.ms - a.ms).slice(0, Number(ARGS.systems)).map((x) => `${x.name} ${x.ms.toFixed(3)}`).join(', ')}`);
    if (r.audit) {
      console.log(`         change audit: ${r.audit.total} unstamped write(s) in 120 frames`);
      for (const line of r.audit.lines) console.log(`           ${line}`);
    }
    if (r.gl) {
      const rows = Object.entries(r.gl).sort((a, b) => b[1] - a[1]);
      const total = rows.reduce((t, [, v]) => t + v, 0);
      console.log(`         GL calls a frame: ${total.toFixed(0)}  -  ` + rows.slice(0, 14).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', '));
    }
    if (r.profile) {
      const p = bySelf(r.profile);
      console.log(`         profile: ${p.total.toFixed(0)} ms sampled`);
      for (const [name, ms] of Object.entries(p.inclusive)) console.log(`         inclusive ${name}: ${ms.toFixed(1)} ms (${(100 * ms / p.total).toFixed(1)}%)`);
      for (const [name, by] of Object.entries(p.callers)) {
        console.log(`         callers of ${name}:`);
        for (const [k, v] of [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`           ${v.toFixed(1).padStart(8)} ms  ${k}`);
      }
      for (const [k, v] of p.rows.slice(0, TOP)) console.log(`           ${v.toFixed(1).padStart(8)} ms  ${(100 * v / p.total).toFixed(1).padStart(5)}%  ${k}`);
      table[spread].profile = p.rows.slice(0, 200);
    }
  }
} finally {
  await browser.close();
}
await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ scene: SCENE, cpuSlowdown: SLOW, count: COUNT, size: [W, H], frames: FRAMES, samples: SAMPLES, table }, null, 1));
console.log(`\n${slowdownLabel(SLOW)}`);
console.log(`written ${path.relative(ROOT, OUT)}`);
