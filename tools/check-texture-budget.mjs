// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  check-texture-budget.mjs — how many textures each built-in shader's fragment stage reads, against what every device has.
 *
 * WebGL2 promises a fragment stage 16 textures (MAX_TEXTURE_IMAGE_UNITS) and WebGPU's default is 16 sampled textures a stage; many
 * phones have exactly that. A program over it does not fall back: it fails to link, and what it draws is gone on those devices
 * alone. Every lit program carries the engine's own frame textures (the shadow atlas, the reflection, the probe atlas, the 2D
 * masks, the water's sun field) beside its material's, so a texture added to the engine's header spends one in every lit shader at
 * once, and the heaviest ones (water, terrain) had one left.
 *
 * This assembles each built-in shader as the engine does (esshader_cookInfo), in the variants a 3D surface is drawn with and every
 * combination of the shader's own switches, and counts what its fragment stage declares on each backend: the GLSL samplers its
 * preprocessor keeps (an array counts each element), and the group-1 textures of its WGSL, written by hand or derived as the SDK
 * derives it (withWgslTwin). The two differ: the WGSL header declares textures of its own. It prints every shader's worst case and
 * fails when one is over the limit on either.
 *
 * Needs the built engine (build/wasm/web), as gen-shader-twins does.
 *
 *   node tools/check-texture-budget.mjs           the table, and the verdict
 *   node tools/check-texture-budget.mjs --names   with the names each worst case declares
 */
import { loadTwinModule, liveAt } from './gen-shader-twins.mjs';
import { importSdkSource } from './lib/sdkSource.mjs';

/** What every device a project ships to gives one fragment stage. */
const LIMIT = 16;

/** The engine features a 3D surface is assembled with (MeshPlugin::meshProgram, MaterialStore::meshProgram), richest first. */
const SURFACE = ['MESH', 'MESH_NORMALS', 'LIT', 'NORMAL_MAP', 'MESH_TANGENTS', 'ES_RECEIVE_SHADOW', 'ES_ENV_MAP', 'ES_SURFACE_3D', 'ES_LINEAR', 'ES_GBUFFER'];
/** A bake in place of the probe atlas, and a skinned draw: the variants that declare something the first does not. */
const READINGS = [SURFACE, [...SURFACE, 'MESH_LIGHTMAP'], [...SURFACE, 'SKINNED'], ['MESH', 'LIT']];
/** Past this many switches of its own a shader is read with all of them on and with none, not every combination. */
const MAX_ENUMERATED = 8;

const names = process.argv.includes('--names');
const mod = await loadTwinModule();
const { withWgslTwin } = await importSdkSource('shaders/wgsl/twin.ts');

const sources = [];
const add = (list) => { for (const t of list) sources.push([t.id, t.source]); };
add((await importSdkSource('render/builtinShaders.ts')).BUILTIN_SHADER_TEMPLATES);
const terrain = await importSdkSource('terrain/terrainShader.ts');
add([terrain.TERRAIN_SHADER_TEMPLATE, terrain.TERRAIN_LAYERS_SHADER_TEMPLATE]);
add([(await importSdkSource('water/waterShader.ts')).WATER_SHADER_TEMPLATE]);
add([(await importSdkSource('water/waterfallShader.ts')).WATERFALL_SHADER_TEMPLATE]);
add((await importSdkSource('character/characterShaders.ts')).CHARACTER_SHADER_TEMPLATES);
add([(await importSdkSource('foliage/foliageShader.ts')).FOLIAGE_SHADER_TEMPLATE]);
add([(await importSdkSource('groom/groomShader.ts')).STRANDS_SHADER_TEMPLATE]);

/** The samplers a stage declares where the preprocessor keeps them, by name, each with how many units it takes. */
function samplers(glsl, defined) {
  const live = liveAt(glsl, new Set(defined));
  const found = new Map();
  let offset = 0;
  for (const line of glsl.split('\n')) {
    if (live(offset)) {
      const m = /^\s*uniform\s+(?:\w+\s+)?[iu]?sampler\w*\s+(\w+)\s*(?:\[\s*(\d+)\s*\])?/.exec(line);
      if (m) found.set(m[1], m[2] ? Number(m[2]) : 1);
    }
    offset += line.length + 1;
  }
  return found;
}

/** The textures a WGSL stage declares in group 1, by name (the engine's assembly has already applied the variant's features). */
function wgslTextures(wgsl) {
  const found = new Map();
  for (const m of wgsl.matchAll(/@group\(1\)\s*@binding\(\d+\)\s*var\s+(\w+)\s*:\s*texture_/g)) found.set(m[1], 1);
  return found;
}

const rows = [];
for (const [rawId, raw] of sources) for (const backend of ['webgl2', 'webgpu']) {
  const id = `${rawId} (${backend})`;
  const source = backend === 'webgpu' ? withWgslTwin(raw) : raw;
  const probe = mod.esshader_cookInfo(source, '');
  if (!probe.valid) {
    rows.push({ id, units: Infinity, names: [], note: `does not parse: ${probe.error}` });
    continue;
  }
  const own = [...Array.from(probe.switches), ...Array.from(probe.features)];
  const choices = own.length <= MAX_ENUMERATED
    ? Array.from({ length: 1 << own.length }, (_, mask) => own.filter((_, k) => mask & (1 << k)))
    : [[], own];
  let worst = { units: 0, names: [], with: [] };
  for (const reading of READINGS) {
    for (const chosen of choices) {
      const features = [...reading, ...chosen];
      const info = mod.esshader_cookInfo(source, features.join(','));
      if (backend === 'webgpu' && info.fragWgsl === undefined) continue;
      const found = backend === 'webgpu' ? wgslTextures(info.fragWgsl) : samplers(info.fragGlsl, features);
      const units = [...found.values()].reduce((a, b) => a + b, 0);
      if (units > worst.units) worst = { units, names: [...found.keys()], with: chosen };
    }
  }
  rows.push({ id, ...worst });
}

rows.sort((a, b) => b.units - a.units || a.id.localeCompare(b.id));
for (const r of rows) {
  const flag = r.units > LIMIT ? '  OVER' : '';
  const extra = r.note ?? (names ? `${r.names.join(' ')}${r.with.length ? `  [${r.with.join(',')}]` : ''}` : '');
  console.log(`${String(r.units).padStart(3)}/${LIMIT}  ${r.id.padEnd(22)}${flag}  ${extra}`);
}
const over = rows.filter((r) => r.units > LIMIT);
if (over.length) {
  console.error(`check-texture-budget: ${over.map((r) => r.id).join(', ')} read more textures in one fragment stage than the ${LIMIT} every device has — `
    + 'such a program fails to link where the limit is 16. Pack textures into an array, or move what the engine adds into the frame array.');
  process.exit(1);
}
const top = rows[0];
console.log(`check-texture-budget: every built-in shader fits; the heaviest (${top.id}) reads ${top.units} of ${LIMIT}.`);
