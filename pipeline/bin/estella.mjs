// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// Package a project without the editor. `--help` states the options.
import path from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { installedTemplateDir, iosTemplateSources } from '../../build-tools/utils/nativeTemplate.js';
import { staleEngineBuild } from '../../tools/lib/engineBuild.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PIPELINE = path.join(HERE, '..');
const REPO = path.join(PIPELINE, '..');

const USAGE = `usage: node pipeline/bin/estella.mjs create <template> <dir> [--name <project name>]
       node pipeline/bin/estella.mjs templates
       node pipeline/bin/estella.mjs tools status [--json]
       node pipeline/bin/estella.mjs tools install <tool> [--yes] [--base <dir|url>]
       node pipeline/bin/estella.mjs tools remove <tool>
       node pipeline/bin/estella.mjs luban gen|check <projectDir>
       node pipeline/bin/estella.mjs proto gen|check <projectDir>
       node pipeline/bin/estella.mjs export <projectDir> [options]
       node pipeline/bin/estella.mjs adopt <projectDir>
       node pipeline/bin/estella.mjs import-source <model|panorama|.escube|.psd|.psb|.aseprite|.ase|sheet.json|.plist|.tpsheet> [outDir] [--project <dir>]
       node pipeline/bin/estella.mjs import-model <file.gltf|file.glb|file.fbx> [outDir]
                                     [--project <dir>] [--scale <n>]
                                     [--specular-map color|orm] [--lightmap-uv] [--lods <0-3>]
       node pipeline/bin/estella.mjs import-hdr <file.hdr|file.exr|file.escube> [outDir] [--face-size <n>] [--sky-width <n>]
       node pipeline/bin/estella.mjs bake-scene <scene.esscene> [--check]
       node pipeline/bin/estella.mjs bake-model <file.esmodel> [--sheet <file.png>] [--jobs <n>] [--no-cache]
       node pipeline/bin/estella.mjs compare-model <file.esmodel> --reference <drawing.png> --out <overlay.png>
                                     --origin <frontX,floorY,sideX,backX> --units-per-pixel <n>
       node pipeline/bin/estella.mjs draw-image <file.esimage> <out.png> [--project <dir>]
                                     [--on <#colour>] [--zoom <x,y,w,h>]
       node pipeline/bin/estella.mjs package-openpaas <exportDir> --config <local.json> --out <game.sp>

  --platform <id>     a built-in (web, desktop, wechat, douyin, kuaishou, bilibili, playable, android, ios)
                      or a platform the project defines in .esengine/platforms/ (default web);
                      server: the project's game server (its \`server\` block) as one file Node runs,
                      the web export in web/, and Docker, Caddy and systemd files to deploy both
  --no-web            server: leave out the web export
  --server-url <url>  web, desktop, server: the game server's address the page dials
                      (wss://host/path), over the project's server.url; without either a web
                      page dials server.path on its own host
  --profile <name>    one of the project's export profiles (packaging.profiles): its
                      target, development or shipping, and the settings it overrides
                      A shipping Android build is signed with the project's release
                      key (platforms.android.releaseKey); its passphrase comes from
                      ESTELLA_ANDROID_KEY_PASSPHRASE
  --out <dir>         output dir (default <projectDir>/dist-<platform>)
  --cdn-out <dir>     wechat: put remote assets under <dir>/remote for CDN upload
  --wasm <dir>        engine runtime to ship (default: the build tree, else the editor's copy)
  --scene <path>      entry scene, project-relative (default: the project's own)
  --title <name>      app title (default: the project's name)
  --scripts <path>    scripts entry, project-relative (default: the project's scripts.main)
  --template <dir>    android/ios/desktop: the runtime template to wrap, else the installed one
  --output project    android: emit a Gradle project instead of an apk
  --emulator-abi      android: also carry the emulator's x86_64 libraries (about half of an empty
                      package; phones do not run them, so the default leaves them out)
  --json <file>       also write the result here, for a caller that reads it back
  --enforce-budget    fail (exit 1) when the package is over a size limit
  --minify            minify the bundled scripts, as a shipping build (or profile) does
  --debug-channel <url>  a development build dials this editor address
                      (ws://host:port/?token=…) so its frames can be captured;
                      refused together with --minify
  --all-scenes        playable: inline every scene of the scenes folder, where a
                      playable carries its entry scene alone
  --no-aot            package without compiling any system, marked or not, so
                      the same project runs both ways and the frames are compared
  --steam-sdk <dir>   desktop: a Steamworks SDK whose redistributable ships in the app
  --steam-appid <id>  desktop: also write the Steam depot scripts for this app id

The result is printed as JSON: errors, warnings, and what the package weighs
against the limits in force. The size report rides the result rather than being a
second file — \`result.size\` carries the verdicts the build dialog draws, so CI
and the editor cannot disagree about whether a build fits.

bake-model writes the mesh and supporting assets beside its source. For a rig or
blend shapes, place the reported .esprefab in a scene to keep the bindings. The
prefab plays the first clip unless the source supplies an animation controller.
For these models --sheet shows the front, right-facing profile, back and
three-quarter views at one scale, with silhouettes below them.

compare-model draws the rest mesh over a turnaround in a separate PNG. Give
the three horizontal origins and their common floor in pixels from the top
left, in the order frontX,floorY,sideX,backX. The side faces right (+Z).
For a front and back pair, omit the profile with --origin 335,1233,-,918.
All three views use one scale. The JSON gives projected bounds before clipping
and visible pixel counts. Reference pixels never determine the geometry.

import-source uses the editor's converters and the source's saved import settings.
It writes an Aseprite sheet and animation clips, a layered PSD's sprites and prefab,
a packed sprite sheet's sprites and clips (TexturePacker's JSON, cocos2d .plist or
.tpsheet text, into <sheet>.atlas/),
a model's geometry and prefab, or a panorama's environment. Explicit flags override
the matching setting for this invocation. Scene exports read the generated assets.

import-model writes one \`.esmesh\` per triangle primitive next to the source (or
into outDir), the images the file carries inline, and one \`.esprefab\` placing
each piece where the source's node tree puts it, with its image and tint. A model
holds many primitives, so it is a source that PRODUCES assets rather than one the
engine loads — the products are what a scene references. Asset refs are
project-relative, so the project is found above the source unless --project says
otherwise. --scale overrides the source's saved scale. A source without a scale uses one world unit per metre.
--specular-map orm reads an FBX's specular map as packed occlusion/roughness/
metalness (Falcor-era scenes such as Bistro); the source's own \`.meta\` setting
is used when the flag is absent. DDS images are converted to PNG on the way in.
--lightmap-uv gives every mesh a lightmap UV set (Generate Lightmap UVs in the
editor), unwrapping one where the source's second set is too sparse to bake into.
--lods <n> writes n cheaper levels of every mesh (about 50%, 20% and 7% of its
triangles) as <mesh>_lod<n>.esmesh and a LODGroup that swaps them in (Generate
LODs in the editor); skinned and morphing meshes keep one level.

import-hdr bakes an equirectangular panorama into the two things a renderer asks
an environment for: nine irradiance coefficients (in the \`.esenv\`) and one
prefiltered octahedral atlas beside it, which the document names as a sibling.
The panorama itself is not shipped — a light references the \`.esenv\`.`;

const SOURCE_COMMANDS = new Set(['import-source', 'import-model', 'import-gltf', 'import-hdr']);

/** Options take a value; these do not — without the distinction a trailing flag
 *  swallows nothing, ends the loop, and a CI job silently gets no gate. */
const FLAGS = new Set(['enforce-budget', 'minify', 'no-aot', 'emulator-abi', 'all-scenes', 'no-web']);

function parseArgs(argv) {
  const [command, projectDir, ...rest] = argv;
  if (command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    process.exit(0);
  }
  if (command === 'templates') return { command };
  // Optional third-party tools (a project switches them on in project.esproject `tools`; nothing here
  // fetches one the project did not ask for, and `install` shows what it would download and asks first).
  if (command === 'tools') {
    const sub = projectDir;
    const flags = rest.filter((a) => a.startsWith('--'));
    const base = rest.indexOf('--base');
    const id = rest.find((a, i) => !a.startsWith('--') && !(base >= 0 && i === base + 1));
    if (!['status', 'install', 'remove'].includes(sub) || (sub !== 'status' && !id)) {
      console.error('usage: tools status [--json] | tools install <tool> [--yes] [--base <dir|url>] | tools remove <tool>');
      process.exit(2);
    }
    return { command, sub, id, yes: flags.includes('--yes'), json: flags.includes('--json'), base: base >= 0 ? rest[base + 1] : undefined };
  }
  if (command === 'luban' || command === 'proto') {
    if (!['gen', 'check'].includes(projectDir) || !rest[0]) {
      console.error(`usage: ${command} gen|check <projectDir>`);
      process.exit(2);
    }
    return { command, sub: projectDir, projectDir: path.resolve(rest[0]) };
  }
  if (command === 'create') {
    const named = rest.indexOf('--name');
    if (!projectDir || !rest[0] || rest[0].startsWith('--')) {
      console.error('create requires a template and a folder: node pipeline/bin/estella.mjs create <template> <dir> [--name <project name>]');
      process.exit(2);
    }
    return { command, template: projectDir, dest: path.resolve(rest[0]), name: named >= 0 ? rest[named + 1] : undefined };
  }
  if (command === 'bake-scene') {
    if (!projectDir) {
      console.error(USAGE);
      process.exit(2);
    }
    return { command, source: path.resolve(projectDir), check: rest.includes('--check') };
  }
  if (command === 'bake-model') {
    if (!projectDir) {
      console.error(USAGE);
      process.exit(2);
    }
    const sheet = rest.indexOf('--sheet'), jobs = rest.indexOf('--jobs');
    const asked = jobs >= 0 ? Number(rest[jobs + 1]) : NaN;
    if (jobs >= 0 && !(Number.isInteger(asked) && asked >= 1)) {
      console.error('--jobs takes a whole number, 1 or more');
      process.exit(2);
    }
    return {
      command, source: path.resolve(projectDir), sheet: sheet >= 0 && rest[sheet + 1] ? path.resolve(rest[sheet + 1]) : null,
      jobs: jobs >= 0 ? asked : availableParallelism(), cache: !rest.includes('--no-cache'),
    };
  }
  if (command === 'compare-model') {
    const flags = ['--reference', '--out', '--origin', '--units-per-pixel'];
    const args = new Map();
    for (let i = 0; i < rest.length; i += 2) {
      if (!flags.includes(rest[i]) || !rest[i + 1] || rest[i + 1].startsWith('--')) break;
      args.set(rest[i], rest[i + 1]);
    }
    const origin = args.get('--origin')?.split(',').map((v, i) =>
      i === 2 && v.trim() === '-' ? null : v.trim() ? Number(v) : NaN);
    const unitsPerPixel = Number(args.get('--units-per-pixel'));
    if (!projectDir || projectDir.startsWith('--') || args.size !== flags.length || rest.length !== flags.length * 2 ||
        origin?.length !== 4 || !origin.every(v => v === null || Number.isFinite(v)) || !Number.isFinite(unitsPerPixel) || unitsPerPixel <= 0) {
      console.error('usage: compare-model <file.esmodel> --reference <drawing.png> --out <overlay.png> --origin <frontX,floorY,sideX,backX> --units-per-pixel <positive number>');
      process.exit(2);
    }
    return {
      command, source: path.resolve(projectDir), reference: path.resolve(args.get('--reference')),
      out: path.resolve(args.get('--out')), origin, unitsPerPixel,
    };
  }
  if (command === 'adopt') {
    if (!projectDir) {
      console.error(USAGE);
      process.exit(2);
    }
    return { command, projectDir: path.resolve(projectDir) };
  }
  if (command === 'draw-image') {
    const option = (name) => { const at = rest.indexOf(name); return at >= 0 ? rest[at + 1] : undefined; };
    const zoom = option('--zoom')?.split(',').map(Number);
    if (!projectDir || !rest[0] || rest[0].startsWith('--') || (zoom && !(zoom.length === 4 && zoom.every(Number.isFinite)))) {
      console.error('draw-image requires a picture source and where to write it: node pipeline/bin/estella.mjs draw-image <file.esimage> <out.png> [--project <dir>] [--on <#colour>] [--zoom <x,y,w,h>]');
      process.exit(2);
    }
    const project = option('--project');
    return {
      command, source: path.resolve(projectDir), out: path.resolve(rest[0]), project: project ? path.resolve(project) : null, on: option('--on'),
      zoom: zoom ? { x: zoom[0], y: zoom[1], w: zoom[2], h: zoom[3] } : undefined,
    };
  }
  if (command === 'package-openpaas') {
    const config = rest.indexOf('--config'), out = rest.indexOf('--out');
    if (!projectDir || config < 0 || !rest[config + 1] || out < 0 || !rest[out + 1]) {
      console.error('package-openpaas requires an exported directory, --config <local.json> and --out <game.sp>');
      process.exit(2);
    }
    return { command, source: path.resolve(projectDir), config: path.resolve(rest[config + 1]), out: path.resolve(rest[out + 1]) };
  }
  if (SOURCE_COMMANDS.has(command)) {
    if (!projectDir) {
      console.error(USAGE);
      process.exit(2);
    }
    const flag = rest.indexOf('--project');
    const scale = rest.indexOf('--scale');
    const faceSize = rest.indexOf('--face-size');
    const skyWidth = rest.indexOf('--sky-width');
    const specular = rest.indexOf('--specular-map');
    const lightmapUV = rest.includes('--lightmap-uv');
    const lods = rest.indexOf('--lods');
    const out = rest[0] && !rest[0].startsWith('--') ? path.resolve(rest[0]) : null;
    return {
      command, out, source: path.resolve(projectDir),
      project: flag >= 0 && rest[flag + 1] ? path.resolve(rest[flag + 1]) : null,
      scale: scale >= 0 ? Number(rest[scale + 1]) || 1 : undefined,
      faceSize: faceSize >= 0 ? Number(rest[faceSize + 1]) || undefined : undefined,
      skyWidth: skyWidth >= 0 ? Number(rest[skyWidth + 1]) : undefined,
      specularMap: specular >= 0 ? rest[specular + 1] : undefined,
      lightmapUV,
      lodLevels: lods >= 0 ? Number(rest[lods + 1]) : undefined,
    };
  }
  if (command !== 'export' || !projectDir) {
    console.error(USAGE);
    process.exit(2);
  }
  const opts = { projectDir: path.resolve(projectDir) };
  for (let i = 0; i < rest.length;) {
    const key = rest[i]?.replace(/^--/, '');
    if (!key) break;
    if (FLAGS.has(key)) { opts[key] = true; i += 1; continue; }
    const value = rest[i + 1];
    if (key === 'cdn-out' && (!value || value.startsWith('--'))) {
      console.error('--cdn-out requires a directory');
      process.exit(2);
    }
    if (value === undefined) break;
    opts[key] = value;
    i += 2;
  }
  return opts;
}

const firstExisting = (candidates) => candidates.find((c) => c && existsSync(c));
const fileUrl = (p) => `file:///${p.replace(/\\/g, '/')}`;

/** Which desktop template this machine can also RUN, for --template. */
const HOST_DESKTOP_OS = process.platform === 'darwin' ? 'macos'
  : process.platform === 'win32' ? 'windows' : 'linux';

/**
 * Bundle a pipeline entry to a temp module and import it. ESM, because the cook
 * reads `import.meta.url` (the basis encoder locates its binary that way) — and
 * with a `require` shim, because some dependencies are CommonJS (pngjs). esbuild
 * itself stays external and resolves at runtime.
 */
const BAKE_IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };
const BAKE_ONE = { x: 1, y: 1, z: 1 };
const BAKE_ZERO = { x: 0, y: 0, z: 0 };

const bakeComponent = (entity, type) => entity.components?.find((c) => c.type === type);

/** The project a scene belongs to: the nearest ancestor holding a `.esproject`.
 *  An asset ref is PROJECT-relative, which is what the editor resolves against. */
function bakeProjectRoot(sceneFile) {
  let dir = path.dirname(sceneFile);
  for (;;) {
    if (existsSync(path.join(dir, 'project.esproject'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** uuid -> project-relative path, out of the `.meta` beside each asset. A scene
 *  the editor saved names its assets by uuid and one a person wrote names them
 *  by path; both have to reach the same file. */
function bakeAssetIndex(root) {
  const index = new Map();
  if (!root) return index;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name[0] !== '.') walk(at); continue; }
      if (!entry.name.endsWith('.meta')) continue;
      try {
        const uuid = JSON.parse(readFileSync(at, 'utf8')).uuid;
        if (typeof uuid === 'string') {
          index.set(uuid, path.relative(root, at.slice(0, -'.meta'.length)).split(path.sep).join('/'));
        }
      } catch { /* a half-written .meta names nothing */ }
    }
  };
  walk(root);
  return index;
}
const bakeVec = (v, fallback) => ({ ...fallback, ...(v ?? {}) });
// Match the Transform component's float32 fields before composing a world pose.
const bakeWorldVec = (v, fallback) => Object.fromEntries(
  Object.entries(bakeVec(v, fallback)).map(([key, value]) => [key, Math.fround(value)]));

/** Column-major 4x4 from a document's Transform, through the SDK's own compose.
 *  Flat scenes only — see bakeScene. */
function bakeTransformOf(baker, entity) {
  const tf = bakeComponent(entity, 'Transform')?.data ?? {};
  return baker.composeTRS(bakeWorldVec(tf.position, BAKE_ZERO),
                          bakeWorldVec(tf.rotation, BAKE_IDENTITY_Q),
                          bakeWorldVec(tf.scale, BAKE_ONE));
}

/**
 * Bakes a shipped scene, or checks that what is committed IS a bake of it.
 *
 * Reads the DOCUMENT rather than a world, which is why a scene with a hierarchy
 * is refused: resolving one is the editor's job, and an atlas lit for a place
 * nothing is at looks like a bake that is wrong rather than one never run.
 */
async function bakeScene(baker, meta, sceneFile, check) {
  const sceneDir = path.dirname(sceneFile);
  const rel = path.relative(REPO, sceneFile);
  const scene = JSON.parse(readFileSync(sceneFile, 'utf8'));

  const parented = (scene.entities ?? []).filter((e) => e.parent != null);
  if (parented.length > 0) {
    console.error(`bake-scene: ${rel} has ${parented.length} parented entit(ies), whose world`
      + ' transforms only the editor resolves — bake it there instead.');
    return 1;
  }
  const instances = (scene.entities ?? []).filter((e) => typeof e.prefab === 'string');
  if (instances.length > 0) {
    console.error(`bake-scene: ${rel} has ${instances.length} prefab instance(s), whose contents`
      + ' only the editor expands — bake it there instead.');
    return 1;
  }

  // The scene's own knobs, where it states them. Absent leaves the bake at its
  // defaults, which is what every scene got before the component existed.
  const declared = (scene.entities ?? [])
    .map((e) => bakeComponent(e, 'BakedLighting')).find(Boolean)?.data ?? {};
  const options = {
    atlasSize: declared.atlasSize, texelsPerUnit: declared.texelsPerUnit,
    bounces: declared.bounces, samples: declared.samples,
    probeSamples: declared.probeSamples, probeLevels: declared.probeLevels,
  };
  for (const k of Object.keys(options)) if (typeof options[k] !== 'number') delete options[k];
  if (declared.skyOcclusion === true) options.skyOcclusion = true;

  // Where an asset ref resolves to. Not relative to the SCENE: a ref is what the
  // project's asset browser shows, and the editor resolves it against the root.
  const projectRoot = bakeProjectRoot(sceneFile);
  // The frame lights with the colour linearized in a linear project; so must the bake.
  let linearColor = false;
  try {
    const manifest = JSON.parse(readFileSync(path.join(projectRoot, 'project.esproject'), 'utf8'));
    linearColor = manifest.features?.rendering?.colorSpace === 'linear';
  } catch { /* no project: the gamma pipeline, as the runtime defaults to */ }
  const byUuid = bakeAssetIndex(projectRoot);
  const resolveRef = (ref) => {
    if (typeof ref !== 'string' || ref === '') return '';
    const relative = ref.startsWith('@uuid:') ? byUuid.get(ref.slice(6)) : ref;
    if (!relative) return '';
    return projectRoot ? path.resolve(projectRoot, relative) : path.resolve(sceneDir, relative);
  };

  const surfaces = [];
  const lights = [];
  const volumes = [];
  const reflectionProbes = [];
  const ambient = [0, 0, 0];
  // The sky a capture sees and the format its atlas adopts: the frame's environment,
  // which `sceneEnvironment` answers for every door that needs it (see below).
  let environment = null;
  const readEnvironment = (ref) => {
    const file = resolveRef(ref);
    if (!file || !existsSync(file)) return null;
    try {
      const document = JSON.parse(readFileSync(file, 'utf8'));
      // A sibling of the document, which is how an import names it — or a ref,
      // which is how one survives a package renaming files to their hash.
      const spec = typeof document.specular === 'string' ? document.specular : '';
      const atlas = spec.startsWith('@uuid:') ? resolveRef(spec)
                                              : path.resolve(path.dirname(file), spec);
      return { document, atlasPng: atlas && existsSync(atlas)
        ? new Uint8Array(readFileSync(atlas)) : new Uint8Array() };
    } catch { return null; }
  };
  // The REF as the document spells it, not the path it resolves to: the editor's
  // collector fingerprints the same string, and an absolute path would differ
  // between two checkouts of one project.
  const fingerprintSurfaces = [];
  // What the document states that a bake cannot honour, reported before it runs.
  const inputWarnings = [];
  // The lights whose direct light the atlas keeps, which the scene is told of (Light.bakedDirect).
  const keptLights = new Set();
  for (const entity of scene.entities ?? []) {
    const tf = bakeComponent(entity, 'Transform')?.data ?? {};
    const mesh = bakeComponent(entity, 'MeshRenderer');
    const light = bakeComponent(entity, 'Light');
    const volume = bakeComponent(entity, 'LightProbeVolume');
    if (volume && volume.data?.enabled !== false) {
      const p = bakeWorldVec(tf.position, BAKE_ZERO);
      const h = bakeVec(volume.data?.halfExtents, { x: 100, y: 100, z: 100 });
      volumes.push({
        entity: entity.id, label: entity.name ?? String(entity.id),
        center: [p.x, p.y, p.z], halfExtents: [h.x, h.y, h.z],
        spacing: volume.data?.spacing ?? 100,
      });
    }
    // A decal is not a lightmap receiver: what it prints on was baked already,
    // and baking the overlay too would light the same surface twice.
    const isDecal = !!bakeComponent(entity, 'DecalProjector');
    if (mesh && mesh.data?.enabled !== false && !isDecal) {
      const ref = typeof mesh.data?.mesh === 'string' ? mesh.data.mesh : '';
      const builtin = ref.startsWith('builtin:') ? ref : undefined;
      const file = builtin ? '' : resolveRef(ref);
      if (builtin || (ref && existsSync(file))) {
        const c = mesh.data?.color;
        // Whether it moves, whether the frame adds lamps to it, both faces: the one reading the editor's collector takes.
        const { holdsStill, realtimeDirect, twoSided } = baker.bakeReceiverOf(entity.components ?? []);
        const textureRef = typeof mesh.data?.texture === 'string' ? mesh.data.texture : '';
        const textureFile = resolveRef(textureRef);
        const materialRef = typeof mesh.data?.material === 'string' ? mesh.data.material : '';
        const materialFile = resolveRef(materialRef);
        const transform = bakeTransformOf(baker, entity);
        const albedo = c ? [c.r ?? 1, c.g ?? 1, c.b ?? 1] : undefined;
        surfaces.push({
          entity: entity.id, label: entity.name ?? String(entity.id),
          meshFile: file, builtinRef: builtin, transform,
          baseColor: albedo, holdsStill, realtimeDirect, twoSided,
          material: materialFile && existsSync(materialFile) ? materialFile : undefined,
          baseColorTexture: textureFile && existsSync(textureFile) ? textureFile : undefined,
        });
        fingerprintSurfaces.push({ mesh: ref, transform, albedo, texture: textureRef, holdsStill,
                                   realtimeDirect, twoSided, material: materialRef || undefined });
      }
    }
    const reflection = bakeComponent(entity, 'ReflectionProbe');
    if (reflection && reflection.data?.enabled !== false) {
      const p = bakeWorldVec(tf.position, BAKE_ZERO);
      reflectionProbes.push({ entity: entity.id, label: entity.name ?? String(entity.id),
                              center: [p.x, p.y, p.z] });
    }
    if (light) {
      const problem = baker.bakeLightProblem(light.data);
      if (problem) inputWarnings.push(`${entity.name ?? entity.id}: ${baker.bakeLightProblemText(problem)}`);
      const p = bakeWorldVec(tf.position, BAKE_ZERO);
      const made = baker.bakeLightOf(light.data, [p.x, p.y, p.z],
                                     bakeWorldVec(tf.rotation, BAKE_IDENTITY_Q), linearColor);
      if (made?.lamp) {
        lights.push(made.lamp);
        if (baker.bakeKeepsDirect(made.lamp)) keptLights.add(entity.id);
      } else if (made?.ambient) {
        ambient[0] += made.ambient[0];
        ambient[1] += made.ambient[1];
        ambient[2] += made.ambient[2];
      }
    }
  }

  // The same rule the frame and the editor's collector apply, read once from the
  // document rather than re-derived per light.
  const chosen = baker.sceneEnvironment(baker.sceneAmbientLights(scene.entities ?? [], (ref) => {
    const file = resolveRef(ref);
    return !!file && existsSync(file);
  })).effective;
  if (chosen?.environment) {
    environment = readEnvironment(chosen.environment);
    if (environment) environment.rotation = chosen.rotation;
  }

  const sceneFingerprint = baker.bakeFingerprint({
    surfaces: fingerprintSurfaces, lights,
    volumes: volumes.map((v) => ({ center: v.center, halfExtents: v.halfExtents,
                                   spacing: v.spacing })),
    // A reflection is captured from a POINT, so where it stands is the whole of
    // what it contributes — a moved probe is a stale bake.
    reflections: reflectionProbes.map((p) => p.center),
    ambient, options,
  });
  const materialProject = {
    root: projectRoot ?? sceneDir,
    assets: projectRoot ? Array.from(byUuid, ([uuid, path]) => ({ uuid, path })) : undefined,
  };
  const fingerprint = await baker.bakeTextureFingerprint(sceneFingerprint, { surfaces, materialProject });
  for (const w of inputWarnings) console.warn(`  ! ${w}`);
  const kernel = await baker.BakeKernelExecutor.load();
  let result;
  try {
    result = await baker.bakeSceneLightmapParallel({
      surfaces, lights, probeVolumes: volumes, reflectionProbes, environment,
      materialProject,
      options: { ...options, ambient },
    }, kernel);
  } finally {
    await kernel.close();
  }
  for (const w of result.warnings) console.warn(`  ! ${w}`);

  const stem = path.basename(sceneFile).replace(/\.esscene$/i, '');
  const atlasName = `${stem}_lightmap.png`;
  const atlasFile = path.join(sceneDir, atlasName);

  // The REF and not the file name: a package addresses assets by uuid and renames
  // files to their content hash. Read from the product's own `.meta`, since `byUuid`
  // was built before this bake wrote anything.
  const refTo = (absFile) => {
    try {
      const meta = JSON.parse(readFileSync(`${absFile}.meta`, 'utf8'));
      return typeof meta.uuid === 'string' ? `@uuid:${meta.uuid}` : '';
    } catch { return ''; }
  };
  const atlasRef = refTo(atlasFile);

  // One file per volume, named for the entity that holds it: adding a second
  // volume must not rename the first one's grid.
  const grids = new Map();
  result.probes.forEach((doc, i) => {
    if (!doc) return;
    const name = `${stem}_probes_${volumes[i].entity}.esprobes`;
    grids.set(volumes[i].entity, {
      name, bytes: baker.probeDocumentBytes(doc), ref: refTo(path.join(sceneDir, name)),
    });
  });

  // The scene's reflections: one atlas and one document beside the lightmap, and
  // a column number written onto each probe. Named for the scene rather than for
  // a probe — there is one of these however many probes stand in it.
  const reflectionName = `${stem}_reflections.png`;
  const reflectionDocName = `${stem}_reflections.esenv`;
  const reflectionFile = path.join(sceneDir, reflectionName);
  const reflectionDocFile = path.join(sceneDir, reflectionDocName);
  let reflectionText = null;
  if (result.reflection) {
    result.reflection.document.specular = reflectionName;
    reflectionText = `${JSON.stringify(result.reflection.document, null, 2)}\n`;
  }
  const reflectionRef = reflectionText ? (refTo(reflectionDocFile) || reflectionDocName) : '';

  const placed = new Map();
  result.scaleOffset.forEach((rect, i) => { if (rect) placed.set(surfaces[i].entity, rect); });
  for (const entity of scene.entities ?? []) {
    const rect = placed.get(entity.id);
    const at = entity.components.findIndex((c) => c.type === 'MeshLightmap');
    if (!rect) {
      if (at >= 0) entity.components.splice(at, 1);
      continue;
    }
    const data = { lightmap: atlasRef || atlasName,
                   scaleOffset: { x: rect[0], y: rect[1], z: rect[2], w: rect[3] } };
    if (at >= 0) entity.components[at] = { type: 'MeshLightmap', data };
    else entity.components.push({ type: 'MeshLightmap', data });
  }
  // What the atlas holds of each light, so the frame leaves that light out of surfaces drawing it - and only that: a light
  // set Static since the last bake keeps lighting them until the next.
  for (const entity of scene.entities ?? []) {
    const light = entity.components.find((c) => c.type === 'Light');
    if (!light) continue;
    const { bakedDirect: _, ...rest } = light.data ?? {};
    light.data = keptLights.has(entity.id) ? { ...rest, bakedDirect: true } : rest;
  }
  for (const entity of scene.entities ?? []) {
    const at = entity.components.findIndex((c) => c.type === 'BakedLighting');
    if (at < 0) continue;
    const data = entity.components[at].data;
    // A legacy scene can still be checked byte-for-byte without requiring a migration write.
    const bakedFrom = check && data.bakedFrom === sceneFingerprint ? sceneFingerprint : fingerprint;
    entity.components[at] = {
      type: 'BakedLighting',
      data: { ...data, bakedFrom },
    };
  }
  for (const entity of scene.entities ?? []) {
    const at = entity.components.findIndex((c) => c.type === 'ReflectionProbe');
    if (at < 0) continue;
    // Column 0 is the sky, so the first probe is column 1. A probe the bake did
    // not take keeps neither ref nor column: a stale one would reflect whatever
    // room happens to be baked at that number.
    const column = reflectionProbes.findIndex((p) => p.entity === entity.id);
    entity.components[at] = {
      type: 'ReflectionProbe',
      data: { ...entity.components[at].data,
              reflection: column >= 0 ? reflectionRef : '',
              slot: column >= 0 ? column + 1 : 0 },
    };
  }
  for (const entity of scene.entities ?? []) {
    const at = entity.components.findIndex((c) => c.type === 'LightProbeVolume');
    if (at < 0) continue;
    // A refused volume loses its ref rather than keeping the last grid: a box
    // the author has since resized is not described by what fitted the old one.
    const grid = grids.get(entity.id);
    entity.components[at] = {
      type: 'LightProbeVolume',
      data: { ...entity.components[at].data, probes: grid ? (grid.ref || grid.name) : '' },
    };
  }
  const document = `${JSON.stringify(scene, null, 2)}\n`;

  // A product with no `.meta` has no identity, so the cook carries neither it nor
  // the light in it. Checked here rather than written: a uuid is the stable name
  // refs resolve through, and minting one is the importer's to do.
  const products = [atlasFile, ...[...grids.values()].map((g) => path.join(sceneDir, g.name)),
                    ...(reflectionText ? [reflectionFile, reflectionDocFile] : [])];
  const unnamed = products.filter((f) => existsSync(f) && !existsSync(`${f}.meta`));
  if (check && unnamed.length > 0) {
    for (const f of unnamed) console.error(`bake-scene: ${path.relative(REPO, f)} has no .meta`);
    console.error('A package carries what has an identity. Give them one:'
      + `  node tools/asset-meta.js ${path.relative(REPO, sceneDir)}`);
    return 1;
  }

  if (check) {
    const staleAtlas = !existsSync(atlasFile)
      || Buffer.compare(readFileSync(atlasFile), Buffer.from(result.atlasBytes)) !== 0;
    // The atlas's import settings are the bake's too: an atlas decoded as sRGB, or
    // block-compressed, draws other light than the one that was baked.
    let staleSettings = false;
    if (existsSync(`${atlasFile}.meta`)) {
      const importer = JSON.parse(readFileSync(`${atlasFile}.meta`, 'utf8')).importer ?? {};
      staleSettings = JSON.stringify(baker.claimedLightmapImporter(importer, result.size)) !== JSON.stringify(importer);
    }
    const readText = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const staleScene = readText(sceneFile) !== document;
    const staleGrids = [...grids.values()].some((g) => {
      const file = path.join(sceneDir, g.name);
      return !existsSync(file) || !Buffer.from(g.bytes).equals(readFileSync(file));
    });
    const staleReflections = reflectionText != null && (
      !existsSync(reflectionFile)
      || Buffer.compare(readFileSync(reflectionFile),
                        Buffer.from(result.reflection.atlasBytes)) !== 0
      || !existsSync(reflectionDocFile)
      || readText(reflectionDocFile) !== reflectionText);
    if (staleAtlas || staleSettings || staleScene || staleGrids || staleReflections) {
      const what = [staleAtlas && 'the atlas', staleSettings && "the atlas's import settings", staleScene && 'the scene',
                    staleGrids && 'a probe grid',
                    staleReflections && 'the reflections'].filter(Boolean).join(' and ');
      console.error(`bake-scene: ${rel} is not what a bake of it produces (${what} differ).`);
      console.error(`Rebake: node pipeline/bin/estella.mjs bake-scene ${rel}`);
      return 1;
    }
    console.log(`bake-scene: ${rel} matches a fresh bake`
      + ` (${result.lumels} lumel(s) over ${placed.size} object(s)`
      + `${grids.size ? `, ${grids.size} probe grid(s)` : ''}`
      + `${result.reflection ? `, ${result.reflection.columns} reflection column(s)` : ''}).`);
    return 0;
  }

  writeFileSync(atlasFile, result.atlasBytes);
  await baker.claimLightmapImage(atlasFile, result.size);
  for (const g of grids.values()) writeFileSync(path.join(sceneDir, g.name), g.bytes);
  if (reflectionText) {
    writeFileSync(reflectionFile, result.reflection.atlasBytes);
    writeFileSync(reflectionDocFile, reflectionText);
    // An RGBM encoding of radiance, the three settings an HDR import gives its own
    // atlas. Adopted here because this bake IS this file's importer, and a default
    // meta would linearize the multiplier and then compress it.
    await meta.adoptOrphan(reflectionFile, { sRGB: false, compress: 'off', wrapMode: 'clamp' });
    await meta.adoptOrphan(reflectionDocFile);
  }
  writeFileSync(sceneFile, document);

  // A product written for the first time has no `.meta` yet, so the scene had to
  // name it by file name — which an export cannot resolve. Said here rather than
  // left to --check, since this is the run that produced it.
  const nameless = [atlasRef ? '' : atlasName,
                    ...[...grids.values()].filter((g) => !g.ref).map((g) => g.name)].filter(Boolean);
  if (nameless.length > 0) {
    console.warn(`bake-scene: ${nameless.join(', ')} — no .meta, so the scene names it by file`
      + ' name and a package cannot carry it. Mint one and bake again:'
      + `  node tools/asset-meta.js ${path.relative(REPO, sceneDir)}`);
  }
  console.log(`bake-scene: ${result.lumels} lumel(s) over ${placed.size} object(s)`
    + `${grids.size ? `, ${grids.size} probe grid(s)` : ''}`
    + ` -> ${path.relative(REPO, atlasFile)}`);
  return 0;
}

/** An hour: longer than any run, so this can only be a dir nothing owns. */
const STALE_MS = 60 * 60 * 1000;

/**
 * Remove build dirs a previous run could not: `process.on('exit')` covers a
 * normal end, and Ctrl-C is not one. 277 of them had collected, 219MB of half
 * the toolchain sitting where every source-scanning gate reads.
 */
function sweepStaleBuildDirs(srcDir) {
  const now = Date.now();
  for (const name of readdirSync(srcDir)) {
    if (!name.startsWith('.build-')) continue;
    const dir = path.join(srcDir, name);
    try {
      if (now - statSync(dir).mtimeMs < STALE_MS) continue;
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch { /* a concurrent run may be removing it; either way it is gone. */ }
  }
}

function projectRootOf(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, 'project.esproject'))) return at;
    if (path.dirname(at) === at) return null;
  }
}

async function loadPipeline(entry, outName) {
  const { outfile, cleanup } = await bundlePipeline(entry, outName);
  try {
    return { mod: await import(fileUrl(outfile)), cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/** A pipeline module bundled to a runnable file, for a worker thread to start from. */
async function bundlePipeline(entry, outName) {
  const require = createRequire(path.join(PIPELINE, 'package.json'));
  const esbuild = require('esbuild');
  // As deep in the package as the cook is: the Basis encoder is kept external so
  // it finds its own .cjs/.wasm, which means its relative specifier has to
  // resolve from the temp dir the same way it does from the cook.
  sweepStaleBuildDirs(path.join(PIPELINE, 'src'));
  const dir = mkdtempSync(path.join(PIPELINE, 'src', '.build-'));
  const outfile = path.join(dir, outName);
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    // 'typescript' (the AOT step parses a project with it) reads `__filename` at
    // load, which an ESM bundle has none of: inlined, the bundle dies before it
    // exports anything.
    external: ['esbuild', 'electron', 'sharp', 'draco3dgltf', 'typescript',
      '../../../build-tools/basis/encoder.mjs', '../../../build-tools/ufbx/reader.mjs',
      '../../../build-tools/lightmap/kernel.mjs'],
    logLevel: 'error',
    banner: {
      js: "import { createRequire as __esCreateRequire } from 'node:module';\n"
        + `const require = __esCreateRequire('${fileUrl(path.join(PIPELINE, 'package.json'))}');\n`,
    },
  });
  let gone = false;
  const cleanup = () => {
    if (gone) return;
    gone = true;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  // The dir lives inside `pipeline/src`, so one left behind is half the toolchain
  // sitting where every source-scanning gate reads. A caller's own cleanup is a
  // path that can be missed — 277 had been — so the exit is what guarantees it.
  process.on('exit', cleanup);
  return { outfile, cleanup };
}

const PROJECT_FILES = ['project.esproject', 'project.esproj', 'project.json'];

/** The project directory a path sits in, walking up; null when it is outside one. */
function findProjectRoot(from) {
  for (let dir = from, prev = ''; dir !== prev; prev = dir, dir = path.dirname(dir)) {
    if (PROJECT_FILES.some((name) => existsSync(path.join(dir, name)))) return dir;
  }
  return null;
}

/**
 * The engine runtime for this target. The build tree is preferred over the copy
 * synced into the editor's public/, so a machine that built the engine and never
 * built the editor can still package. A mini-game takes a different build of the
 * same engine — handing it the web one is a syntax error at the first `require`.
 */
function engineRuntimeDir(platform) {
  const build = fmt.engineBuildFor(platform);
  const dirs = build === 'quickgame'
    ? [path.join(REPO, 'build', 'wasm', 'quickgame'), path.join(REPO, 'desktop', 'public', 'wasm-quickgame')]
    : build === 'minigame'
      ? [path.join(REPO, 'build', 'wasm', 'wechat'), path.join(REPO, 'desktop', 'public', 'wasm-wechat')]
      : [path.join(REPO, 'build', 'wasm', 'web'), path.join(REPO, 'desktop', 'public', 'wasm')];
  return firstExisting(dirs) ?? dirs[dirs.length - 1];
}

const opts = parseArgs(process.argv.slice(2));

// The editor's New Project gallery and these two are one implementation (src/project/scaffold.ts): the same templates, the same files.
if (opts.command === 'templates' || opts.command === 'create') {
  const { mod, cleanup } = await loadPipeline(path.join(PIPELINE, 'src/project/scaffold.ts'), 'scaffold.mjs');
  try {
    const roots = [{ root: path.join(REPO, 'templates'), kind: 'starter' }, { root: path.join(REPO, 'examples'), kind: 'example' }];
    const found = await mod.listTemplates(roots);
    if (opts.command === 'templates') {
      const width = Math.max(...found.map((t) => path.basename(t.dir).length));
      for (const t of found) console.log(`${path.basename(t.dir).padEnd(width)}  ${t.kind.padEnd(7)}  ${t.description ?? t.name}`);
    } else {
      const template = found.find((t) => path.basename(t.dir) === opts.template);
      if (!template) throw new Error(`no template "${opts.template}"; \`templates\` lists them`);
      const root = await mod.createFromTemplate(template.dir, path.dirname(opts.dest), path.basename(opts.dest), opts.name ?? path.basename(opts.dest));
      console.log(`created ${path.relative(process.cwd(), root) || root} from ${opts.template}`);
      console.log('Open it in the Estella editor once (it stages the SDK types the project\'s tsconfig points at), or export it with:');
      console.log(`  node pipeline/bin/estella.mjs export ${path.relative(process.cwd(), root) || root}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { cleanup(); }
  process.exit(process.exitCode ?? 0);
}

if (opts.command === 'tools' || opts.command === 'luban' || opts.command === 'proto') {
  const { mod, cleanup } = await loadPipeline(path.join(PIPELINE, 'src', 'tools', 'toolsCli.ts'), 'toolsCli.mjs');
  let code = 1;
  try {
    if (opts.command === 'luban') code = await mod.lubanCommand(opts.sub, opts.projectDir);
    else if (opts.command === 'proto') code = await mod.protoCommand(opts.sub, opts.projectDir);
    else if (opts.sub === 'status') code = mod.toolsStatus({ json: opts.json });
    else if (opts.sub === 'install') code = await mod.toolsInstall(opts.id, { yes: opts.yes, base: opts.base });
    else code = mod.toolsRemove(opts.id);
  } catch (error) {
    console.error(error.message);
  } finally { cleanup(); }
  process.exit(code);
}

if (opts.command === 'package-openpaas') {
  const { mod, cleanup } = await loadPipeline(path.join(PIPELINE, 'src/export/openpaasPackage.ts'), 'openpaasPackage.mjs');
  try {
    console.log(JSON.stringify(await mod.packageOpenPaaS(opts.source, opts.out, opts.config), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { cleanup(); }
  // No export, login or upload follows packaging.
  process.exit(process.exitCode ?? 0);
}

if (SOURCE_COMMANDS.has(opts.command)) {
  if (opts.specularMap && !['color', 'orm'].includes(opts.specularMap)) {
    console.error(`--specular-map must be color or orm, not "${opts.specularMap}"`);
    process.exit(2);
  }
  const { mod, cleanup } = await loadPipeline(path.join(PIPELINE, 'src/assets/importSourceFile.ts'), 'importSourceFile.mjs');
  try {
    // A packed sprite sheet is a .json or a .plist by its name; what it says makes it a source.
    const type = mod.sourceTypeFor(opts.source) ?? (await mod.isPackedSheetFile(opts.source) ? 'sheet' : undefined);
    const modelCommand = opts.command === 'import-model' || opts.command === 'import-gltf';
    if (!type || (modelCommand && type !== 'model') || (opts.command === 'import-hdr' && type !== 'panorama')) {
      throw new Error(`${opts.command} cannot import ${path.basename(opts.source)}`);
    }
    const sourceDir = path.dirname(opts.source);
    const dir = opts.out ?? sourceDir;
    const project = opts.project ?? findProjectRoot(dir) ?? findProjectRoot(sourceDir);
    const location = mod.sourceImportLocation(opts.source, dir, project);
    if (type === 'model' && !project) console.warn('  ! no project found above the source or output — refs are relative to the output (pass --project <dir>)');
    else if (project && project !== location.root) console.warn('  ! the output is outside the project — refs are relative to the output');
    const report = (file, detail) => console.log(`${path.relative(process.cwd(), path.resolve(location.root, file))}: ${detail}`);
    const result = await mod.importSourceFile({
      ...location,
      model: {
        ...(opts.scale !== undefined && { scale: opts.scale }),
        ...(opts.specularMap && { specularMap: opts.specularMap }),
        ...(opts.lightmapUV && { lightmapUV: true }),
        ...(Number.isFinite(opts.lodLevels) && { lodLevels: Math.min(3, Math.max(0, Math.floor(opts.lodLevels))) }),
      },
      environment: {
        ...(opts.faceSize !== undefined && { faceSize: opts.faceSize }),
        ...(Number.isFinite(opts.skyWidth) && opts.skyWidth >= 0 && { skyWidth: opts.skyWidth }),
      },
      onProduct: report,
    });
    for (const warning of result.warnings) console.warn(`  ! ${warning}`);
    if (type !== 'model') {
      for (const file of result.products) {
        let detail = 'imported';
        if (result.report) {
          if (file.endsWith('.esenv')) detail = `irradiance + ${result.report.faceSize}px reflection`;
          else if (file.endsWith('_sky.png')) detail = "the sky, at the panorama's resolution";
          else detail = `${result.report.mipCount} prefiltered mips`;
        }
        report(file, detail);
      }
    }
    if (type === 'model' && !result.products.some(file => file.endsWith('.esprefab'))) process.exitCode = 1;
  } catch (error) {
    console.error(`${opts.command}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally { cleanup(); }
  process.exit(process.exitCode ?? 0);
}

if (opts.command === 'adopt') {
  const { mod: db, cleanup } = await loadPipeline(
    path.join(PIPELINE, 'src', 'assets', 'assetDb.ts'), 'assetDb.mjs');
  let ok = false;
  try {
    const scan = await db.scanAssetDatabase(opts.projectDir, { write: false });
    for (const file of scan.adopted) console.log(`${file}: registered`);
    for (const w of scan.warnings) console.warn(`  ! ${w}`);
    console.log(`${scan.adopted.length} file${scan.adopted.length === 1 ? '' : 's'} registered, ${scan.index.entries.length} in the project`);
    ok = scan.ok;
  } catch (err) {
    console.error(`adopt: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    cleanup();
  }
  process.exit(ok ? 0 : 1);
}

if (opts.command === 'draw-image') {
  const { mod: files, cleanup } = await loadPipeline(
    path.join(PIPELINE, 'src', 'image', 'imageFiles.ts'), 'imageFiles.mjs');
  let ok = false;
  try {
    let root = opts.project;
    for (let dir = path.dirname(opts.source); !root; dir = path.dirname(dir)) {
      if (readdirSync(dir).some((name) => name.endsWith('.esproject'))) root = dir;
      else if (path.dirname(dir) === dir) root = path.dirname(opts.source);
    }
    const started = Date.now();
    const drawn = await files.drawImageFile(
      path.relative(root, opts.source).split(path.sep).join('/'),
      async (file) => new Uint8Array(readFileSync(path.join(root, file))),
      { on: opts.on, zoom: opts.zoom });
    writeFileSync(opts.out, drawn.png);
    for (const note of drawn.notes) console.warn(`  ! ${note}`);
    console.log(JSON.stringify({
      out: path.relative(process.cwd(), opts.out), seconds: (Date.now() - started) / 1000,
      width: drawn.width, height: drawn.height, bounds: drawn.bounds, covers: drawn.covers, layers: drawn.layerBounds,
    }, null, 2));
    ok = true;
  } catch (err) {
    console.error(`draw-image: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    cleanup();
  }
  process.exit(ok ? 0 : 1);
}

if (opts.command === 'compare-model') {
  const { mod: compare, cleanup } = await loadPipeline(
    path.join(PIPELINE, 'src', 'modeling', 'compareViews.ts'), 'compareViews.mjs');
  let ok = false;
  try {
    if (existsSync(opts.out)) {
      const dest = statSync(opts.out, { bigint: true });
      for (const input of [opts.source, opts.reference]) {
        const src = statSync(input, { bigint: true });
        if (src.dev === dest.dev && src.ino === dest.ino) throw new Error('--out must be separate from the model and reference');
      }
    }
    const require = createRequire(import.meta.url);
    const { PNG } = require('pngjs');
    const { width, height, data } = PNG.sync.read(readFileSync(opts.reference));
    const { rgba, ...report } = await compare.compareModelSource(
      JSON.parse(readFileSync(opts.source, 'utf8')), { width, height, rgba: data },
      { origin: opts.origin, unitsPerPixel: opts.unitsPerPixel }, require.resolve('manifold-3d/manifold.wasm'));
    writeFileSync(opts.out, PNG.sync.write({ width, height, data: Buffer.from(rgba) }));
    console.log(JSON.stringify({ out: path.relative(process.cwd(), opts.out), ...report }, null, 2));
    ok = true;
  } catch (err) {
    console.error(`compare-model: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    cleanup();
  }
  process.exit(ok ? 0 : 1);
}

if (opts.command === 'bake-model') {
  const { mod: files, cleanup } = await loadPipeline(
    path.join(PIPELINE, 'src', 'modeling', 'modelFiles.ts'), 'modelFiles.mjs');
  const { mod: meta, cleanup: cleanupMeta } = await loadPipeline(
    path.join(PIPELINE, 'src', 'assets', 'assetMeta.ts'), 'assetMeta.mjs');
  const { mod: hand, cleanup: cleanupHand } = await loadPipeline(
    path.join(PIPELINE, 'src', 'modeling', 'handProperties.ts'), 'handProperties.mjs');
  let ok = false;
  try {
    const dir = path.dirname(opts.source);
    const stem = path.basename(opts.source).replace(/\.esmodel$/i, '');
    const started = Date.now();
    const project = projectRootOf(dir), root = opts.cache ? project : null;
    const baked = await files.bakeModelFiles(JSON.parse(readFileSync(opts.source, 'utf8')), stem, {
      sheet: !!opts.sheet, jobs: opts.jobs, ...(root ? { cacheDir: path.join(root, '.esengine', 'cache', 'model-bake') } : {}),
      ...(project ? { assetDir: path.relative(project, path.resolve(dir)).split(path.sep).join('/') } : {}),
    });
    for (const file of baked.files) {
      const out = path.join(dir, file.name);
      // What was set on the material by hand and the bake does not write stays (handProperties.ts).
      if (file.name.endsWith('.esmaterial') && existsSync(out)) {
        const doc = hand.withHandProperties(JSON.parse(Buffer.from(file.bytes).toString('utf8')), readFileSync(out, 'utf8'));
        writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
      } else writeFileSync(out, file.bytes);
      if ((await meta.adoptOrphan(out, file.importer)) === 'has-meta' && file.importer?.maxSize) {
        const sidecar = `${out}.meta`;
        const kept = JSON.parse(readFileSync(sidecar, 'utf8'));
        if (kept.importer && kept.importer.maxSize > 0 && kept.importer.maxSize < file.importer.maxSize) {
          kept.importer.maxSize = file.importer.maxSize;
          writeFileSync(sidecar, `${JSON.stringify(kept, null, 2)}\n`);
        }
      }
      console.log(`${path.relative(process.cwd(), out)}: ${file.bytes.length} bytes`);
    }
    await meta.adoptOrphan(opts.source);
    if (baked.sheet) {
      writeFileSync(opts.sheet, baked.sheet);
      console.log(`${path.relative(process.cwd(), opts.sheet)}: contact sheet`);
    }
    const { report } = baked;
    for (const w of report.warnings) console.warn(`  ! ${w}`);
    console.log(JSON.stringify({ seconds: (Date.now() - started) / 1000, vertices: report.vertices, triangles: report.triangles, bounds: report.bounds.size, normalBake: report.normalBake, probes: baked.probes, renderer: baked.renderer, prefab: baked.prefab }, null, 2));
    ok = true;
  } catch (err) {
    console.error(`bake-model: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    cleanup();
    cleanupMeta();
    cleanupHand();
  }
  process.exit(ok ? 0 : 1);
}

if (opts.command === 'bake-scene') {
  const { mod: baker, cleanup } = await loadPipeline(
    path.join(PIPELINE, 'src', 'assets', 'lightmapBake.ts'), 'lightmapBake.mjs');
  const { mod: meta, cleanup: cleanupMeta } = await loadPipeline(
    path.join(PIPELINE, 'src', 'assets', 'assetMeta.ts'), 'assetMeta.mjs');
  try {
    process.exit(await bakeScene(baker, meta, opts.source, opts.check));
  } finally {
    cleanup();
    cleanupMeta();
  }
}

if (opts.platform === 'server') {
  // The game's server and the files that deploy it; then the web export beside it, as `export` writes it for the web.
  const outDir = path.resolve(opts.out ?? path.join(opts.projectDir, 'dist-server'));
  const { mod, cleanup } = await loadPipeline(path.join(PIPELINE, 'src', 'export', 'serverCli.ts'), 'serverCli.mjs');
  let result;
  try {
    result = await mod.serverExportCommand({
      projectDir: opts.projectDir, outDir, sdkDistDir: path.join(REPO, 'sdk', 'dist'),
      serverUrl: opts['server-url'],
      wasmDir: opts.wasm ? path.resolve(opts.wasm) : firstExisting([path.join(REPO, 'build', 'wasm', 'web'), path.join(REPO, 'desktop', 'public', 'wasm')]), minify: opts.minify === true, web: !opts['no-web'],
      nodePaths: [path.join(REPO, 'sdk', 'node_modules'), path.join(REPO, 'node_modules')],
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  } finally { cleanup(); }
  if (!opts['no-web']) {
    const { spawnSync } = await import('node:child_process');
    const args = [fileURLToPath(import.meta.url), 'export', opts.projectDir, '--platform', 'web', '--out', path.join(outDir, 'web')];
    for (const key of ['wasm', 'scene', 'title', 'scripts', 'server-url']) if (typeof opts[key] === 'string') args.push(`--${key}`, opts[key]);
    if (opts.minify) args.push('--minify');
    const web = spawnSync(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (web.status !== 0) {
      console.error(web.stdout);
      console.error(`the server is in ${outDir}, but the web export failed (exit ${web.status}); --no-web leaves it out`);
      process.exit(1);
    }
    result.files.push('web/');
  }
  if (opts.json) writeFileSync(path.resolve(opts.json), `${JSON.stringify(result, null, 2)}
`);
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

const { mod: fmt, cleanup: cleanupFmt } = await loadPipeline(
  path.join(PIPELINE, 'src', 'project', 'index.ts'), 'projectFormat.mjs');
const manifestFile = PROJECT_FILES.find((name) => existsSync(path.join(opts.projectDir, name))) ?? fmt.PROJECT_MANIFEST_FILE;
let manifest;
try {
  const project = await fmt.readManifestWithDiagnostics(opts.projectDir, manifestFile);
  manifest = project.manifest;
  for (const { key, under } of project.ignoredKeys) {
    console.warn(under
      ? `  ! ${manifestFile}: "${key}" belongs under "${under}" — ignored where it is`
      : `  ! ${manifestFile}: "${key}" is not a project setting — ignored`);
  }
} catch (error) {
  console.error(`Cannot read ${manifestFile}: ${error.message}`);
  cleanupFmt();
  process.exit(2);
}

// A profile names its target, so `--profile` alone is enough; the parser that
// applies it refuses one that disagrees with an explicit --platform.
const platform = opts.platform ? fmt.normalizePlatform(opts.platform)
  : manifest.packaging?.profiles?.[opts.profile]?.platform ?? 'web';

const entryScene = opts.scene ?? manifest.defaultScene ?? [
  path.posix.join(fmt.resolveLayout(manifest).scenes, 'main.esscene'),
  'assets/scenes/main.esscene',
  'scenes/main.esscene',
].find((file) => existsSync(path.join(opts.projectDir, file)));
if (!entryScene) {
  console.error(`No entry scene found in ${opts.projectDir} (pass --scene <project-relative path>).`);
  cleanupFmt();
  process.exit(2);
}

const outDir = path.resolve(opts.out ?? path.join(opts.projectDir, `dist-${platform}`));

// The editor's package.json is the version of the whole product, and the runtime
// templates are stored per version.
const engineVersion = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
const nativePlatform = platform === 'android' || platform === 'ios';
const templateDir = nativePlatform
  ? (opts.template ? path.resolve(opts.template) : firstExisting([installedTemplateDir(engineVersion, platform)]) ?? null)
  : null;
// Desktop takes a template PER OS and assembles one app for each it finds; the
// assembler is pure Node, so one machine produces the set the editor would.
// --template names one and then it is the only one.
const desktopTemplates = platform !== 'desktop' ? [] : (opts.template
  ? [{ os: HOST_DESKTOP_OS, dir: path.resolve(opts.template) }]
  : ['windows', 'macos', 'linux'].flatMap((os) => {
    const dir = firstExisting([installedTemplateDir(engineVersion, os)]);
    return dir ? [{ os, dir }] : [];
  }));

// A project that has Luban or Protobuf switched on is packaged from generated files that are up to date, or not at
// all. One that has them off is not touched, and nothing is looked for or downloaded.
if (manifest.tools?.luban?.enabled === true || manifest.tools?.protobuf?.enabled === true) {
  const { mod: toolsCli, cleanup: cleanupTools } = await loadPipeline(path.join(PIPELINE, 'src', 'tools', 'toolsCli.ts'), 'toolsCli.mjs');
  let stop;
  try {
    stop = await toolsCli.prepareProjectTools(opts.projectDir);
  } finally { cleanupTools(); }
  if (stop) {
    console.error(stop);
    cleanupFmt();
    process.exit(1);
  }
}

// A platform the project defines in .esengine/platforms/, loaded the way the
// build dialog loads it, so a headless package is the one the dialog makes.
let projectPlatform = null;
if (!fmt.BUILTIN_PLATFORMS.includes(platform)) {
  const { mod: catalog, cleanup: cleanupCatalog } = await loadPipeline(
    path.join(PIPELINE, 'src', 'export', 'platformCatalog.ts'), 'platformCatalog.mjs');
  try {
    projectPlatform = await catalog.loadProjectPlatform(opts.projectDir, platform,
      { web: engineRuntimeDir('web'), minigame: engineRuntimeDir('wechat'), quickgame: engineRuntimeDir('quickgame') });
  } finally {
    cleanupCatalog();
  }
  if (!projectPlatform) {
    console.error(`Unknown platform "${platform}": not a built-in (${fmt.BUILTIN_PLATFORMS.join(', ')}),`
      + ` and ${opts.projectDir} defines none by that id in .esengine/platforms/.`);
    cleanupFmt();
    process.exit(2);
  }
}

const { mod: exporter, cleanup: cleanupExport } = await loadPipeline(
  path.join(PIPELINE, 'src', 'export', 'exportGame.ts'), 'exportGame.mjs');
const { mod: projectOpts, cleanup: cleanupProjectOpts } = await loadPipeline(
  path.join(PIPELINE, 'src', 'export', 'projectExportOptions.ts'), 'projectExportOptions.mjs');

let code = 1;
try {
  const settings = await projectOpts.projectExportOptions(opts.projectDir, manifest, platform, opts.profile,
    { androidKeyPassphrase: process.env.ESTELLA_ANDROID_KEY_PASSPHRASE });
  const result = await exporter.exportGame({
    ...settings,
    entryScene,
    ...(opts.scripts ? { scriptsEntry: opts.scripts } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    hostsDir: path.join(PIPELINE, 'src', 'runtime'),
    packagesDir: path.join(REPO, 'plugins'),
    sdkDistDir: path.join(REPO, 'sdk', 'dist'),
    wasmDir: opts.wasm ? path.resolve(opts.wasm) : projectPlatform?.wasmDir ?? engineRuntimeDir(platform),
    miniGameEngineWarning: opts.wasm || projectPlatform ? undefined : (engineBinary) => {
      const dir = path.dirname(engineBinary);
      if (path.dirname(dir) !== path.join(REPO, 'build', 'wasm')) return null;
      return staleEngineBuild(REPO, dir, path.basename(dir), path.basename(engineBinary));
    },
    miniGameProfile: projectPlatform?.profile,
    outDir,
    ...(opts['cdn-out'] ? { cdnOutDir: path.resolve(opts['cdn-out']) } : {}),
    androidTemplate: platform === 'android' ? templateDir : null,
    desktopTemplates,
    ...(opts['steam-appid'] ? { desktopChannel: 'steam' } : {}),
    ...((opts['steam-appid'] || opts['steam-sdk']) ? {
      steam: {
        ...manifest.packaging?.platforms?.desktop?.steam,
        ...(opts['steam-appid'] ? { appId: Number(opts['steam-appid']) } : {}),
        ...(opts['steam-sdk'] ? { sdkPath: opts['steam-sdk'] } : {}),
      },
    } : {}),
    iosSources: platform === 'ios' && templateDir ? iosTemplateSources(templateDir) : null,
    ...(opts.output === 'project' ? { androidOutput: 'project' } : {}),
    ...(opts['emulator-abi'] ? { androidEmulatorAbi: true } : {}),
    ...(opts.minify ? { minify: true } : {}),
    ...(opts['debug-channel'] ? { debugChannel: { url: opts['debug-channel'] } } : {}),
    ...(opts['server-url'] ? { serverUrl: opts['server-url'] } : {}),
    // `dev` is what the AOT step calls "do not compile" — the editor's preview
    // mode, reused here so there is one word for it (docs/REARCH_AOT.md §9).
    ...(opts['no-aot'] ? { aotMode: 'dev' } : {}),
    ...(opts['all-scenes'] ? { playableScenes: 'all' } : {}),
  });
  const report = { ...result, outDir };
  console.log(JSON.stringify(report, null, 2));
  // stdout carries the cook's own progress too, so a caller that wants the result
  // mechanically cannot just redirect it.
  if (opts.json) writeFileSync(path.resolve(opts.json), `${JSON.stringify(report, null, 2)}\n`);
  code = result.ok ? 0 : 1;

  // The gate is opt-in. A package over its limit is still a package — whether that
  // blocks a release belongs to the caller. Said in prose on stderr as well as in
  // the exit code, because a CI log that only goes red tells nobody which limit.
  const over = (result.size?.verdicts ?? []).filter((v) => v.status === 'over');
  const mb = (n) => `${(n / 1024 / 1024).toFixed(2)}MB`;
  // What the engine weighs, when it is still in the package the limit counts.
  const engineBytes = (result.subPackageRoots ?? []).length > 0 ? 0
    : (result.size?.byKind ?? []).find((k) => k.kind === 'engine')?.bytes ?? 0;
  for (const v of over) {
    const root = v.budget.scope === 'eachSubpackage' ? result.size?.largestSubpackage?.root : undefined;
    const scope = root ? `subpackage ${root}` : v.budget.scope;
    console.error(`size budget: ${scope} is ${mb(v.measuredBytes)}, over the `
      + `${mb(v.budget.maxBytes)} limit (${v.budget.note}).`);
    for (const file of v.largestFiles ?? []) {
      console.error(`  ${mb(file.bytes)}  ${file.path}`);
    }
    // Naming the limit and stopping there leaves the reader to discover two
    // settings that exist: five of the corpus's projects, three over this limit,
    // and every one of them over it by less than the engine weighs.
    if (v.budget.scope === 'initial' && engineBytes > v.measuredBytes - v.budget.maxBytes) {
      console.error(`  the engine is ${mb(engineBytes)} of that, in the main package. `
        + '`packaging.engineSubpackage` moves it into a subpackage the host loads at '
        + 'startup; `packaging.compressWasm` ships it compressed.');
    }
  }
  if (over.length > 0 && opts['enforce-budget']) code = 1;
} catch (err) {
  if (!opts['cdn-out']) throw err;
  console.error(err instanceof Error ? err.message : String(err));
} finally {
  // Before the exit, not after: process.exit() in the try block would skip this
  // and leave the bundle dirs behind.
  cleanupExport();
  cleanupProjectOpts();
  cleanupFmt();
}
process.exit(code);
