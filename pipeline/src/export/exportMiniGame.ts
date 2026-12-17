// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  exportMiniGame.ts
 * @brief Mini-game export shared by every vendor, in the shape `initWeChatRuntime` / `initMiniGameRuntime` consume.
 *
 * Writes asset-manifest.json, scenes/<name>.json, one CJS game-bundle.js (vendor SDK + project scripts + boot(), so
 * there is one esengine instance), the entry, wasm/ and the vendor config. Everything vendor-specific is a field or
 * hook on `MiniGameExportProfile`: a new vendor is one profile, not a fork of this file.
 */
import { minifiesScripts } from './scriptMinify';
import type { DebugChannelConfig, MiniGameSideModuleBinary } from 'esengine';
import { packagedDebugChannel } from './debugChannel';
import { packagedHotUpdate } from './hotUpdateConfig';
import { loadEsbuild } from '../bundle/esbuildRuntime';
import type { Metafile } from 'esbuild';
import { buildOpenDataContext, OPEN_DATA_DIR } from '../bundle/buildOpenData';
import { liteEngineAnswer, scriptsMentionOmitted, scriptsMentionSkeletal } from './liteEngine';
import type { ModuleChoice, ProjectFeatures, ProjectPackaging } from '../project/format';
import { normalizeScenePath } from '../project/sceneNames';
import {
  DEFAULT_RUNTIME_CONFIG, forTargetModules, packagedRuntimeFields, withAudioLoadTypes, type RuntimeProjectConfig,
} from '../project/runtimeConfig';
import { writeFile, mkdir, cp, readFile, rename, readdir, rm, rmdir, lstat } from 'node:fs/promises';
import { brotliCompress as brotliCompressCb, constants as zlibConstants } from 'node:zlib';
import { promisify } from 'node:util';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { cookAssets, type Inclusion, type PhysicsUsage } from '../assets/cookAssets';
import { buildAddressableManifest } from '../assets/addressableManifest';
import type { ExportScene } from './exportGame';
import type { OnExportProgress } from './exportProgress';
import { runtimeHostEntry } from '../bundle/runtimeHosts';
import { breakdownOf, type ModuleBytes } from './bundleBreakdown';
import { esengineAlias, excludedEngineImportsPlugin } from '../bundle/esengineResolve';
import { officialPackagesPlugin } from '../bundle/officialPackages';
import { projectSourcesPlugin } from '../bundle/projectSourcesPlugin';
import { MODULE_STATE_PREFIX } from '../../../compiler/src/index';
import { glOnlyShadersPlugin } from '../bundle/glOnlyShaders';
import { explainBundleErrors, type BundleMessage } from '../bundle/bundleDiagnostics';
import { planSideModules, spineRefusalMessage, sideModuleFiles, textureDecoderBytes, type SpineRuntimePlan } from '../bundle/sideModuleScan';
import { exportedAssetFiles, pruneExportedAssets } from './assetCleanup';
import { isInsideRoot } from '../fs/pathSandbox';
import { GAME_BUNDLE_GLOBAL, isEsModule } from './miniGameExportProfile';
import { miniGameBootScript } from './bootScript';
import { hasMiniGameFeature } from '../project/miniGameFeatures';
import type { RpkSigningKey } from './rpk';
import { loadProjectModules, sideModuleDeclarations, stageProjectModules } from './projectModules';
import { buildCompiledSystems, type BuildMode } from '../bundle/buildCompiledSystems';
import { resolveEmcc } from '../bundle/emccPath';
import { stageCompiledSystems } from './stageCompiledSystems';
import type { MiniGameExportProfile, MiniGameVendor } from './miniGameExportProfile';
import { MINIGAME_WORKER_DIR, miniGameWorkerKinds, writeMiniGameWorkers } from './miniGameWorkers';
import type { Physics3DBackend } from 'esengine';
import { engineInstalls, engineModuleRefusalMessage, forcedSideModules, moduleChoices } from '../bundle/engineInstalls';

function enginePairIn(dirs: readonly string[], glueNames: readonly string[]) {
  for (const dir of dirs) {
    for (const glue of glueNames) {
      const binary = glue.replace(/\.js$/, '.wasm');
      const glueFile = statSync(path.join(dir, glue), { throwIfNoEntry: false });
      const binaryFile = statSync(path.join(dir, binary), { throwIfNoEntry: false });
      if (glueFile?.isFile() && binaryFile?.isFile()) return { dir, glue, binary };
    }
  }
  return null;
}


/** A missing icon file is a warning: the package is still correct, with the vendor profile's default icon. */
async function readAppIcon(root: string, rel: string | undefined, warnings: string[]): Promise<Uint8Array | null> {
  if (!rel) return null;
  const file = path.join(root, rel);
  if (existsSync(file)) return new Uint8Array(await readFile(file));
  warnings.push(`The app icon ${rel} does not exist — packaged with the default.`);
  return null;
}

export interface ExportMiniGameResult {
  ok: boolean;
  platform: MiniGameVendor;
  outDir: string;
  included: number;
  warnings: string[];
  errors: string[];
  /** Each Spine runtime, whether this package carries it, and why. */
  spineRuntimes?: SpineRuntimePlan['decisions'];
  /** @internal Why each asset is in the build; the size report consumes and drops it. */
  inclusion?: Record<string, Inclusion>;
  /** What each subsystem costs inside `game-bundle.js`, largest first. */
  bundleModules?: ModuleBytes[];
  /** Project-relative subpackage roots, which are not on the main package's cap. */
  subPackageRoots?: string[];
  /** The single file the vendor takes, when it takes one (a quick game's `.rpk`). */
  packageFile?: string;
  /** Staged path to its size before this export packed it; limits are judged on packed bytes. */
  packedFrom?: Record<string, number>;
}

interface CookManifest {
  entries: {
    uuid: string; path: string; sourcePath?: string; type: string;
    contentHash?: string; size?: number; group?: string; groupMode?: string;
    atlas?: { page: number; frame: { x: number; y: number; width: number; height: number }; pageWidth: number; pageHeight: number; trim?: { x: number; y: number; sourceWidth: number; sourceHeight: number } };
  }[];
}

const brotliPack = promisify(brotliCompressCb);


/**
 * What this export stages, decided once and read by both the boot config and the copy loop, so what lands is what
 * the loader is told. All paths are package-relative.
 */
interface RuntimeLayout {
  readonly enginePath: string;
  /** Where the generated entry requires the runtime artifacts from. */
  readonly runtimeDir: string;
  /** Name in `wasmDir` to staged path, so a binary moving into a 分包 is the same list with another path. */
  readonly files: ReadonlyArray<{ src: string; staged: string; brotli?: boolean }>;
  readonly engineSubpackage: string | null;
  /** In the engine's 分包 where the host runs a 分包's entry, else at the root. */
  readonly bundlePath: string;
  readonly subpackages: Array<{ name: string; root: string }>;
  readonly sideModuleBinaries: Record<string, MiniGameSideModuleBinary>;
  /** Side modules compress with the engine; the runtime is told this suffix rather than spelling it. */
  readonly sideModuleSuffix: string;
}

const ENGINE_SUBPACKAGE = 'engine';
const GAME_BUNDLE_FILE = 'game-bundle.js';

/** The vendor's loader takes this path verbatim, so the package carries one binary per module, not two. */
const BROTLI_SUFFIX = '.wasm.br';

function planRuntimeLayout(
  engineGlueFile: string,
  sideModules: ReadonlyArray<{ id: string; file: string }>,
  opts: { brotli: boolean; subpackage: boolean; scripts?: boolean; subpackageDir: string; groupNames: string[] },
): RuntimeLayout {
  const subpackages: RuntimeLayout['subpackages'] = [];
  const usedNames = new Set(opts.groupNames);
  function reserveName(base: string): string {
    let name = base;
    for (let i = 2; usedNames.has(name); i++) name = `${base}-${i}`;
    usedNames.add(name);
    return name;
  }
  const engineSubpackage = opts.subpackage ? reserveName(ENGINE_SUBPACKAGE) : null;
  const engineBinary = engineGlueFile.replace(/\.js$/, '.wasm');
  const engineName = opts.brotli ? `${engineBinary}.br` : engineBinary;
  // The binary moves, and the script bundle with it where the host runs a 分包's entry. The glue stays beside
  // game.js: the entry `require`s it, and a 分包's files are not requirable before the host has loaded it.
  const engineDir = engineSubpackage ? `${opts.subpackageDir}/${engineSubpackage}` : 'wasm';
  const enginePath = `${engineDir}/${engineName}`;
  if (engineSubpackage) subpackages.push({ name: engineSubpackage, root: engineDir });
  const sideModuleSuffix = opts.brotli ? BROTLI_SUFFIX : '.wasm';
  const files = [
    { src: engineGlueFile, staged: `wasm/${engineGlueFile}` },
    { src: engineBinary, staged: enginePath, brotli: opts.brotli },
  ];
  const sideModuleBinaries: Record<string, MiniGameSideModuleBinary> = {};
  for (const { id, file } of sideModules) {
    // Each optional binary gets its own package and loads when first acquired. Under wasm/ it is also
    // pruned on a re-export that drops the module.
    const dir = opts.subpackage ? `wasm/${file}` : 'wasm';
    const staged = `${dir}/${file}${sideModuleSuffix}`;
    if (opts.subpackage) {
      const name = reserveName(`wasm-${file}`);
      subpackages.push({ name, root: dir });
      sideModuleBinaries[id] = { path: staged, subpackage: name };
    }
    files.push({ src: `${file}.js`, staged: `wasm/${file}.js` },
      { src: `${file}.wasm`, staged, brotli: opts.brotli });
  }
  const bundlePath = engineSubpackage && opts.scripts ? `${engineDir}/${GAME_BUNDLE_FILE}` : GAME_BUNDLE_FILE;
  return { enginePath, runtimeDir: 'wasm', engineSubpackage, bundlePath, subpackages, sideModuleSuffix, sideModuleBinaries, files };
}

function subpackageEntryHeader(name: string): string {
  return `// Entry for the "${name}" subpackage, which `;
}

/** Retire runtime files from an earlier split export, including roots the host no longer mounts. */
async function pruneEngineSubpackages(output: string, profile: MiniGameExportProfile, layout: RuntimeLayout,
                                     subpackages: RuntimeLayout['subpackages']): Promise<void> {
  const { subpackageDir, subpackageEntry } = profile;
  if (!subpackageDir || !subpackageEntry) return;
  const base = path.join(output, subpackageDir);
  if (!isInsideRoot(output, base) || !statSync(base, { throwIfNoEntry: false })?.isDirectory()) return;

  const current = await exportedAssetFiles(output);
  current.add(path.join(output, layout.bundlePath));
  for (const { staged } of layout.files) current.add(path.join(output, staged));
  for (const { root } of subpackages) current.add(path.join(output, root, subpackageEntry));
  const binaries = profile.engineGlueCandidates.flatMap(glue => {
    const wasm = glue.replace(/\.js$/, '.wasm');
    return [wasm, `${wasm}.br`];
  });

  for (const folder of await readdir(base, { withFileTypes: true })) {
    if (!folder.isDirectory() || !/^engine(?:-[0-9]+)?$/.test(folder.name)) continue;
    const dir = path.join(base, folder.name);
    const entry = path.join(dir, subpackageEntry);
    if (!isInsideRoot(output, entry) || !statSync(entry, { throwIfNoEntry: false })?.isFile()) continue;
    const source = await readFile(entry, 'utf8');
    if (!source.startsWith(subpackageEntryHeader(folder.name))) continue;
    const files = binaries.map(name => path.join(dir, name)).filter(file => !current.has(file) && existsSync(file));
    const carriesBundle = source.includes(`.${GAME_BUNDLE_GLOBAL} = require('./${GAME_BUNDLE_FILE}')`);
    if (!carriesBundle && files.length === 0) continue;
    if (carriesBundle) files.push(path.join(dir, GAME_BUNDLE_FILE));
    files.push(entry);
    for (const file of files) {
      if (!current.has(file) && isInsideRoot(output, file)) await rm(file, { force: true });
    }
    if (!current.has(entry)) {
      try { await rmdir(dir); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
      }
    }
  }
}

/**
 * The vendor subpackage roots this package carries, read off the staged paths: a declared root the package lacks
 * fails the whole game at load. Only lazy delivery is a 分包; a group's name outlives its delivery mode.
 */
function subPackagesOf(
  entries: CookManifest['entries'],
  subpackageDir: string,
): { subPackages: Array<{ name: string; root: string }>; strays: string[] } {
  const carried = new Set<string>();
  const strays: string[] = [];
  for (const e of entries) {
    if (!e.group || e.group === 'main' || e.groupMode !== 'lazy') continue;
    const root = `${subpackageDir}/${e.group}`;
    if (e.path === root || e.path.startsWith(`${root}/`)) carried.add(e.group);
    else strays.push(`${e.sourcePath} is in 分包 '${e.group}' but ships at ${e.path}, outside ${root}/`);
  }
  return {
    subPackages: [...carried].map((name) => ({ name, root: `${subpackageDir}/${name}` })),
    strays,
  };
}

/**
 * packOptions.include suffixes for every staged extension not in `nativeSuffixes`: mini-game packers deny fs reads
 * of unlisted custom types (.skel/.atlas/.ktx2).
 */
function packIncludeSuffixes(entries: CookManifest['entries'], nativeSuffixes: ReadonlySet<string>): string[] {
  const suffixes = new Set<string>();
  for (const e of entries) {
    const ext = path.extname(e.path).toLowerCase();
    if (ext && !nativeSuffixes.has(ext)) suffixes.add(ext);
  }
  return [...suffixes].sort();
}

/** A needed module absent from the vendor wasm dir is an error: the package would otherwise ship silently broken. */
async function scanSideModules(
  profile: MiniGameExportProfile,
  physicsUsage: PhysicsUsage,
  cookEntries: CookManifest['entries'],
  absOut: string,
  wasmDir: string,
  errors: string[],
  forced: readonly string[],
  physics3dBackend: Physics3DBackend | undefined,
  choices: Readonly<Record<string, ModuleChoice>>,
  onSpine: (plan: SpineRuntimePlan) => void,
): Promise<Array<{ id: string; file: string }>> {
  const { ids, spine } = await planSideModules({
    physicsUsage, cookEntries, stagedDir: absOut, forced, physics3dBackend, choices,
  });
  for (const r of spine.refused) errors.push(spineRefusalMessage(r));
  onSpine(spine);
  const { files, unknown } = sideModuleFiles(ids);
  for (const id of unknown) errors.push(`internal: no artifact mapping for side module "${id}"`);

  const present: Array<{ id: string; file: string }> = [];
  for (const { id, file } of files) {
    const glue = `${file}.js`;
    const missing = [glue, `${file}.wasm`].find((name) => !existsSync(path.join(wasmDir, name)));
    if (!missing && !isEsModule(await readFile(path.join(wasmDir, glue), 'utf8'))) {
      present.push({ id, file });
      continue;
    }
    const target = profile.sideModuleBuildTargets[id];
    const problem = missing
      ? `${missing} is missing from ${wasmDir}`
      : `${glue} is an ES module and cannot be loaded with require()`;
    const hint = target
      ? `build it with \`node build-tools/cli.js build -t ${target}${missing ? '' : ' --no-cache'}\` and re-export.`
      : `the module has no ${profile.id} build.`;
    errors.push(`content needs "${id}" but ${problem} — ${hint}`);
  }
  return present;
}

/**
 * Exports the project as a mini-game for `profile`'s vendor. `sdkDir` is the vendor SDK dist the bundle aliases
 * `esengine` to; `wasmDir` holds the vendor engine runtime.
 */
export async function exportMiniGame(profile: MiniGameExportProfile, opts: {
  root: string;
  entryScene: string;
  /** Every switchable scene to ship, entry included. Absent: the entry scene only. */
  scenes?: ExportScene[];
  scriptsEntry?: string;
  sdkDir: string;
  wasmDir: string;
  engineWarning?: (engineBinary: string) => string | null;
  /** WeChat: ship the EmscriptenGLX engine from the `-glx` runtime beside `wasmDir`; side modules still come from `wasmDir`. */
  engineGlx?: boolean;
  ident?: boolean;
  identMs?: number;
  loadingText?: string;
  /** The project's own start screen, run before the engine. */
  bootScript?: string;
  outDir: string;
  /** Runtime hosts: sources in dev, a prebuilt tree in a packaged editor. Built-in platform profiles resolve here. */
  hostsDir: string;
  /** The official `estella-plugin-*` packages the editor ships; a project's scripts resolve them from here. */
  packagesDir: string;
  title?: string;
  appid?: string;
  appVersion?: string;
  /** The build ordinal, for a host that compares packages by it. Absent means 1. */
  versionCode?: number;
  /** Project-relative. */
  appIcon?: string;
  /** For a vendor that takes a signed file. */
  releaseKey?: RpkSigningKey;
  orientation?: 'portrait' | 'landscape';
  /** The generated boot passes the packaged slice of these to the vendor runtime. */
  runtime?: RuntimeProjectConfig;
  minify?: boolean;
  minifyScripts?: boolean;
  /** Compile every system the subset takes, not only `@compiled` ones (default on). */
  compileAllSystems?: boolean;
  debugChannel?: DebugChannelConfig | null;
  /** Overrides the project's own CDN root / persistence key (see `packagedHotUpdate`). */
  hotUpdate?: { remoteRoot?: string; persistUpdateKey?: string };
  /** Where emcc is, for `@compiled` systems. Absent: found from the environment. */
  emcc?: string | null;
  aotMode?: BuildMode;
  /**
   * Content-addressed asset filenames, on unless turned off: a remote asset whose content changed needs a new URL,
   * or a hot update and the CDN serve the old bytes under it.
   */
  contentAddressed?: boolean;
  compressTextures?: boolean;
  compressAudio?: boolean;
  atlasTextures?: boolean;
  /** Honoured only where the vendor can load a `.wasm.br` (`profile.wasmBrotli`). */
  compressWasm?: boolean;
  /** Split runtime binaries into subpackages, with the core loaded at startup. */
  engineSubpackage?: boolean;
  features?: ProjectFeatures;
  modulesByPlatform?: ProjectPackaging['modulesByPlatform'];
  onProgress?: OnExportProgress;
}): Promise<ExportMiniGameResult> {
  const title = opts.title ?? 'Game';
  const absOut = path.isAbsolute(opts.outDir) ? opts.outDir : path.join(opts.root, opts.outDir);
  const progress = opts.onProgress ?? (() => {});
  const warnings: string[] = [];
  const errors: string[] = [];

  // The generated entry always requires the engine glue, so a missing runtime fails before cooking. The GLX engine
  // is WeChat's alone and keeps WeChat's name (`wasm-quickgame` → `wasm-wechat-glx`), unless the runtime dir has
  // its own `-glx` sibling.
  const wasmBase = opts.wasmDir.replace(/[\\/]+$/, '');
  const glx = opts.engineGlx === true && profile.emscriptenGLX === true;
  const runtimeDirs = glx ? [...new Set([`${wasmBase}-glx`, `${wasmBase.replace(/quickgame$/, 'wechat')}-glx`])] : [opts.wasmDir];
  const primaryEngine = enginePairIn(runtimeDirs, profile.engineGlueCandidates);
  if (glx && !primaryEngine) {
    errors.push(`this project renders through EmscriptenGLX, and there is no complete GLX engine in ${runtimeDirs.join(' or ')} — `
      + 'build it with `node build-tools/cli.js build -t wechat-glx`, or turn EmscriptenGLX off in Project Settings → WeChat');
    return { ok: false, platform: profile.id, outDir: absOut, included: 0, warnings, errors };
  }
  if (!primaryEngine) {
    const moduleTargets = [...new Set(Object.values(profile.sideModuleBuildTargets))];
    errors.push(
      `${profile.id} engine runtime pair not found in ${opts.wasmDir} — ` +
      `build it with \`node build-tools/cli.js build -t ${profile.wasmBuildHint}\`` +
      (moduleTargets.length > 0
        ? ` (optional modules build separately: ${moduleTargets.map((t) => `-t ${t}`).join(' / ')})`
        : ''),
    );
    return { ok: false, platform: profile.id, outDir: absOut, included: 0, warnings, errors };
  }

  // The browser artifact throws `Unexpected token 'export'` at the entry's first line: a package that exports
  // clean, installs, and never reaches a frame.
  const engineGlueFile = primaryEngine.glue;
  const gluePath = path.join(primaryEngine.dir, engineGlueFile);
  if (isEsModule(await readFile(gluePath, 'utf8'))) {
    errors.push(
      `${gluePath} is an ES module, and a ${profile.id} package requires its engine — `
      + `build the mini-game engine with \`node build-tools/cli.js build -t ${profile.wasmBuildHint} --no-cache\``,
    );
    return { ok: false, platform: profile.id, outDir: absOut, included: 0, warnings, errors };
  }

  const createdOutput = await mkdir(absOut, { recursive: true });
  const previousAssets = await exportedAssetFiles(absOut);

  const entryScene = normalizeScenePath(opts.entryScene);
  const scenes: ExportScene[] = opts.scenes?.map(scene => ({ ...scene, path: normalizeScenePath(scene.path) })) ?? [
    { name: path.posix.basename(entryScene).replace(/\.[^.]+$/, ''), path: entryScene },
  ];
  const sceneName = scenes.find(s => s.path === entryScene)?.name ?? scenes[0].name;

  // KTX2 is fine here: the side-module scan sees the staged .ktx2 files and ships the Basis transcoder with them.
  progress({ phase: 'Cooking assets' });
  const cook = await cookAssets(opts.root, { entryScenes: scenes.map((s) => s.path), outDir: absOut, contentAddressed: opts.contentAddressed ?? true, compressTextures: opts.compressTextures, compressAudio: opts.compressAudio, atlasTextures: opts.atlasTextures, transcodeVideo: true, platform: profile.id, textureDecoderBytes: textureDecoderBytes(opts.wasmDir), analyzeContent: true });
  warnings.push(...cook.warnings);
  for (const file of cook.failed) errors.push(`asset not packaged — ${file}`);

  // Anything the packer will not upload ships as `<name>.<ext>.bin`; scenes have their own transform.
  progress({ phase: 'Transforming scenes' });
  const needsRestage = (p: string): boolean => {
    if (!profile.packerSuffixes) return false;
    const ext = path.extname(p).slice(1).toLowerCase();
    return ext !== '' && !profile.packerSuffixes.has(ext);
  };
  const flatManifestPath = path.join(absOut, 'assets.manifest.json');
  let cookEntries: CookManifest['entries'] = [];
  let sceneFileArg = '';
  const sceneRawByName = new Map<string, unknown>();
  /** Where a staged file went, so a second entry naming it does not move it again. */
  const restaged = new Map<string, string>();
  try {
    const flat = JSON.parse(await readFile(flatManifestPath, 'utf8')) as CookManifest;
    const files = new Set<string>();
    const directories = new Set<string>();
    const packageKey = (file: string) => file.normalize('NFC').toLowerCase();
    const rememberFile = (file: string) => {
      files.add(file);
      for (let dir = path.posix.dirname(file); dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) {
        directories.add(dir);
      }
    };
    const canStage = async (file: string) => {
      const key = packageKey(file);
      if (files.has(key) || directories.has(key)) return false;
      for (let dir = path.posix.dirname(key); dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) {
        if (files.has(dir)) return false;
      }
      // Re-exporting can leave a directory at a newly chosen file path.
      const target = path.join(absOut, file);
      if (!createdOutput) {
        try {
          return (await lstat(target)).isFile();
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'ENOTDIR') return false;
          if (code !== 'ENOENT') throw err;
        }
      }
      // Some hosts report a missing file when an ancestor is a file.
      try {
        await mkdir(path.dirname(target), { recursive: true });
        return true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EEXIST' || code === 'ENOTDIR') return false;
        throw err;
      }
    };
    for (const entry of flat.entries) rememberFile(packageKey(entry.path));
    let fallbackIndex = 0;
    const scenesBySource = new Map<string, { name: string; path: string }>();
    for (const scene of scenes) {
      let file = `scenes/${scene.name}.json`;
      while (!await canStage(file)) file = `scene-${++fallbackIndex}.json`;
      rememberFile(packageKey(file));
      scenesBySource.set(scene.path, { name: scene.name, path: file });
    }
    if (fallbackIndex > 0) sceneFileArg = `, sceneFiles: ${JSON.stringify([...scenesBySource.values()])}`;
    for (const e of flat.entries) {
      // Scenes are not restaged: their transform leaves a `.json` the packer takes, and restaging would ship the
      // authored file beside it under a name nothing reads.
      const scene = scenesBySource.get(e.path);
      if (!scene && needsRestage(e.path)) {
        // Assets share an output (every sprite in an atlas names the same page), so the file moves once.
        let moved = restaged.get(e.path);
        if (moved === undefined) {
          moved = `${e.path}.bin`;
          await rename(path.join(absOut, e.path), path.join(absOut, moved));
          restaged.set(e.path, moved);
        }
        e.path = moved;
        continue;
      }
      if (scene) {
        const staged = path.join(absOut, e.path);
        const raw = JSON.parse(await readFile(staged, 'utf8'));
        sceneRawByName.set(scene.name, raw);
        const outPath = scene.path;
        await writeFile(path.join(absOut, outPath), JSON.stringify(raw) + '\n');
        await rm(staged, { force: true });
        e.path = outPath;
      }
    }
    await writeFile(flatManifestPath, JSON.stringify(flat, null, 2));
    cookEntries = flat.entries;
  } catch (err) {
    errors.push(`scene transform: ${err instanceof Error ? err.message : String(err)}`);
  }

  const moduleChoiceMap = moduleChoices(opts.features, opts.modulesByPlatform?.[profile.id]);
  let spineRuntimes: SpineRuntimePlan['decisions'] | undefined;
  const moduleErrors: string[] = [];
  const engineSideModules = await scanSideModules(
    profile, cook.physicsUsage, cookEntries, absOut, opts.wasmDir, moduleErrors,
    forcedSideModules(moduleChoiceMap),
    opts.features?.physics?.backend3d,
    moduleChoiceMap,
    (spine) => { spineRuntimes = spine.decisions; },
  );
  if (moduleErrors.length) {
    return { ok: false, platform: profile.id, outDir: absOut, included: cook.included.length,
      warnings, errors: [...errors, ...moduleErrors], inclusion: cook.inclusion, spineRuntimes };
  }
  // Project modules in `.esengine/modules/` are not scanned for: no scene component marks the need, and the
  // project put them there to use them. They stage and load through the same path as built-ins.
  const projectModules = await loadProjectModules(opts.root, profile.id);
  const sideModules = [
    ...engineSideModules,
    ...projectModules.filter((m) => m.buildDir).map((m) => ({ id: m.id, file: m.file })),
  ];
  const sceneRaw = sceneRawByName.get(sceneName) ?? null;
  if (!sceneRaw) errors.push(`entry scene "${opts.entryScene}" was not staged by the cook`);

  progress({ phase: 'Building manifest' });
  try {
    await writeFile(path.join(absOut, 'asset-manifest.json'), await buildAddressableManifest(absOut));
    if (cook.failed.length === 0) await pruneExportedAssets(absOut, opts.root, previousAssets);
    await rm(path.join(absOut, 'assets.manifest.json'), { force: true });
  } catch (err) {
    errors.push(`manifest: ${err instanceof Error ? err.message : String(err)}`);
  }

  const scriptsAbs = opts.scriptsEntry ? path.join(opts.root, opts.scriptsEntry) : null;
  const brotli = profile.wasmBrotli && (opts.compressWasm ?? false);
  const cooked = subPackagesOf(cookEntries, profile.subpackageDir);
  const runtimeLayout = planRuntimeLayout(engineGlueFile, engineSideModules, {
    brotli,
    // Without an API global nothing can load the 分包, so it stays in the main package.
    subpackage: profile.hostGlobal !== null && profile.subpackageDir !== '' && (opts.engineSubpackage ?? false),
    scripts: hasMiniGameFeature(profile.id, 'scriptSubpackage') && !!profile.subpackageEntry,
    subpackageDir: profile.subpackageDir,
    groupNames: cooked.subPackages.map(s => s.name),
  });
  if (brotli) {
    // Project-supplied binaries are copied as authored, even when engine files compress.
    for (const m of projectModules.filter(m => m.buildDir)) {
      runtimeLayout.sideModuleBinaries[m.id] = { path: `wasm/${m.file}.wasm` };
    }
  }
  const sideModuleArgs =
    (brotli ? `, sideModuleSuffix: ${JSON.stringify(runtimeLayout.sideModuleSuffix)}` : '') +
    (Object.keys(runtimeLayout.sideModuleBinaries).length
      ? `, sideModuleBinaries: ${JSON.stringify(runtimeLayout.sideModuleBinaries)}` : '');
  const engineWasmPath = runtimeLayout.enginePath;
  // Generated from packagedRuntimeFields rather than listed, so a new setting reaches this boot. Theme colours
  // become a parseThemeOverrides call. Every vendor gives only a GL context, so renderBackend is dropped.
  const runtime = opts.runtime ?? DEFAULT_RUNTIME_CONFIG;
  const { renderBackend: _webgpuNotHere, ...packaged } =
    packagedRuntimeFields(withAudioLoadTypes(forTargetModules(runtime, moduleChoiceMap), cook.audioLoadTypes, cook.audioEncoded), undefined, 'minigame');
  const themeColors = packaged.uiThemeColors;
  const runtimeArgs = Object.entries(packaged)
    .map(([k, v]) => (k === 'uiThemeColors'
      ? `, uiThemeOverrides: parseThemeOverrides(${JSON.stringify(v)})`
      : `, ${k}: ${JSON.stringify(v)}`))
    .join('');
  const debugChannel = packagedDebugChannel(opts);
  const debugArg = debugChannel ? `, debugChannel: ${JSON.stringify(debugChannel)}` : '';
  const hotUpdate = await packagedHotUpdate(opts.root, opts.hotUpdate);
  const hotUpdateArg = hotUpdate ? `, hotUpdate: ${JSON.stringify(hotUpdate)}` : '';
  // esengine/minigame installs no platform until boot() names one; without it the package builds and throws on
  // the device.
  const platformProfileModule = profile.runtimeProfileHost
    ? runtimeHostEntry(opts.hostsDir, profile.runtimeProfileHost)
    : profile.runtimeProfileModule;
  const installsPlatform = !!platformProfileModule;
  // A mini-game reads no game.config.json, so the boot call tells the runtime where each project module's binary sits.
  const projectDeclarations = sideModuleDeclarations(projectModules, profile.id);

  // Compiled systems are staged as a file and passed by path: WXWebAssembly cannot compile bytes.
  const built = await buildCompiledSystems(opts.root, {
    mode: opts.aotMode ?? 'release', compileAll: opts.compileAllSystems, cc: resolveEmcc(opts.emcc),
  });
  if (!built.ok) {
    errors.push(...built.errors);
    return { ok: false, platform: profile.id, outDir: absOut, included: cook.included.length, warnings, errors };
  }
  warnings.push(...built.warnings ?? []);
  if (built.modulePath && built.manifest) {
    progress({ phase: 'Compiling systems', detail: `${built.manifest.systems.length} system(s)` });
  }
  const aot = await stageCompiledSystems(absOut, built);
  const aotArg = aot ? `, aot: ${JSON.stringify(aot)}` : '';
  // Same evidence as the web export, so a subsystem cannot be installed on one target and missing on another.
  const usedSubsystems = cook.subsystemUsage;
  // The engine's job workers, for the kinds the content reaches, where this host starts workers from the package.
  const workerKinds = profile.workers ? miniGameWorkerKinds(usedSubsystems.keys(), cook.includedPaths) : [];
  if (workerKinds.length > 0) {
    await writeMiniGameWorkers(absOut, workerKinds, profile.esTarget, minifiesScripts(opts));
    progress({ phase: 'Writing workers', detail: workerKinds.join(', ') });
  }
  // A script can add an Animator to a world no scene mentioned, and the name is exported from `esengine` itself.
  const needsSkeletal = !usedSubsystems.has('skeletalAnimation') && await scriptsMentionSkeletal(opts.root, opts.scriptsEntry);
  const plan = engineInstalls({
    subsystems: needsSkeletal ? [...usedSubsystems.keys(), 'skeletalAnimation'] : usedSubsystems.keys(),
    assetPaths: cook.includedPaths,
    sideModuleIds: sideModules.map((m) => m.id),
    choices: moduleChoiceMap,
    debugChannel: !!debugChannel,
  });
  errors.push(...plan.refused.map(engineModuleRefusalMessage));
  // A dist without the lean entry (older build, test fixture) falls back to the whole entry.
  const leanEntry = profile.sdkLeanEntryFile
    && existsSync(path.join(opts.sdkDir, profile.sdkLeanEntryFile))
    ? profile.sdkLeanEntryFile : null;
  const lean = !!leanEntry && plan.lean;
  const installs = lean ? plan.subpaths : [];

  // The project can read its host at module scope, so it is imported only after the vendor adapter is installed.
  // esbuild keeps this literal import in the single CJS bundle; a repeat boot shares the project.
  const projectScript = scriptsAbs && existsSync(scriptsAbs) ? JSON.stringify(scriptsAbs) : null;
  const entrySrc =
    installs.map((m) => `import ${JSON.stringify(m)};\n`).join('') +
    `import { ${profile.runtimeInit}${profile.platformInit ? `, ${profile.platformInit}` : ''}${installsPlatform ? ', installMiniGamePlatform' : ''}${themeColors ? ', parseThemeOverrides' : ''}${projectScript ? ', captureProjectRegistrations' : ''}${workerKinds.length > 0 ? ', installMiniGameWorkers' : ''} } from 'esengine';\n` +
    (installsPlatform ? `import __platformProfile from ${JSON.stringify(platformProfileModule)};\n` : '') +
    `let projectReady;\n` +
    `async function prepareProject() {\n` +
    (profile.platformInit ? `  ${profile.platformInit}();\n` : '') +
    (installsPlatform ? `  installMiniGamePlatform(__platformProfile);\n` : '') +
    (workerKinds.length > 0
      ? `  installMiniGameWorkers(typeof ${profile.hostGlobal} !== 'undefined' ? ${profile.hostGlobal} : undefined, ${JSON.stringify(workerKinds)});\n`
      : '') +
    (projectScript ? `  await import(${projectScript});\n  return captureProjectRegistrations();\n` : '') +
    `}\n` +
    `export async function boot(engineFactory, sideModuleFactories) {\n` +
    `  const projectPlugin = await (projectReady ??= prepareProject());\n` +
    `  return ${profile.runtimeInit}({ projectPlugin, engineFactory, engineWasmPath: ${JSON.stringify(engineWasmPath)}${sideModuleArgs}, sideModuleFactories, sceneNames: ${JSON.stringify(scenes.map((s) => s.name))}${sceneFileArg}, firstScene: ${JSON.stringify(sceneName)}${opts.ident === true && !opts.bootScript && !(opts.engineGlx === true && profile.emscriptenGLX === true) ? `, ident: true${opts.identMs !== undefined ? `, identMs: ${opts.identMs}` : ''}` : ''}${opts.loadingText ? `, loadingText: ${JSON.stringify(opts.loadingText)}` : ''}${runtimeArgs}${projectDeclarations.length > 0 ? `, sideModules: ${JSON.stringify(projectDeclarations)}` : ''}${aotArg}${debugArg}${hotUpdateArg} });\n` +
    `}\n`;
  progress({ phase: 'Bundling game' });
  let bundleModules: ModuleBytes[] = [];
  let gameMetafile: Metafile | undefined;
  try {
    const { build } = await loadEsbuild();
    const res = await build({
      stdin: { contents: entrySrc, resolveDir: opts.root, loader: 'js', sourcefile: 'minigame-entry.js' },
      bundle: true,
      format: 'cjs',
      platform: 'browser',
      // Real-device WeChat rejects es2020 syntax (`??`, `?.`) that devtools accepts.
      target: profile.esTarget,
      alias: esengineAlias(opts.sdkDir, lean ? leanEntry! : profile.sdkEntryFile),
      // A mini-game draws through WebGL only, so its shaders go without their WGSL twins.
      plugins: [
        // Accessors only when the module the build made reads a module's own `let`s.
        projectSourcesPlugin(opts.root, {
          moduleState: built.manifest?.systems.some((s) => s.resources.some((r) => r.name.startsWith(MODULE_STATE_PREFIX))) ?? false,
        }),
        excludedEngineImportsPlugin(moduleChoiceMap), glOnlyShadersPlugin(opts.sdkDir), officialPackagesPlugin(opts.packagesDir),
      ],
      minify: minifiesScripts(opts),
      sourcemap: false,
      outfile: path.join(absOut, runtimeLayout.bundlePath),
      logLevel: 'silent',
      write: true,
      // The bundle is the main package's largest file once the engine binary moves out, and brotli does not
      // take `.js`; the metafile says which subsystem each byte came from.
      metafile: true,
    });
    errors.push(...explainBundleErrors(res.errors));
    gameMetafile = res.metafile;
    if (gameMetafile) bundleModules = breakdownOf(gameMetafile, GAME_BUNDLE_FILE, opts.sdkDir);
    if (runtimeLayout.bundlePath !== GAME_BUNDLE_FILE) await rm(path.join(absOut, GAME_BUNDLE_FILE), { force: true });
  } catch (err) {
    const e = err as { errors?: BundleMessage[]; message?: string };
    errors.push(...(e.errors ? explainBundleErrors(e.errors) : [String(e.message ?? err)]));
  }

  // The lite engine is chosen from the actual bundle, which sees dependencies the source scan does not. Linear output
  // and tone mapping need the full engine's output pass.
  const needsOutputPass = runtime.colorSpace === 'linear' || runtime.outputTransform !== 'none';
  const liteEngine = glx || needsOutputPass ? null : enginePairIn([`${wasmBase}-lite`], [engineGlueFile]);
  const useLite = liteEngine && gameMetafile && liteEngineAnswer({
    subsystems: usedSubsystems.keys(),
    plannedModules: plan.subpaths,
    bundle: gameMetafile,
    scriptsMention: await scriptsMentionOmitted(opts.root, opts.scriptsEntry),
  }) && !isEsModule(await readFile(path.join(liteEngine.dir, liteEngine.glue), 'utf8'));
  const engine = useLite ? liteEngine : primaryEngine;
  const engineWarning = opts.engineWarning?.(path.join(engine.dir, engine.binary));
  if (engineWarning) warnings.push(engineWarning);
  if (useLite) progress({ phase: 'Choosing engine', detail: 'lite (no particles, post-processing or tilemaps in use)' });

  const openData = await buildOpenDataContext(opts.root, {
    packagesDir: opts.packagesDir,
    export: { outDir: absOut, target: profile.esTarget, minify: minifiesScripts(opts) },
    onStart: () => progress({ phase: 'Bundling open data context' }),
  });
  errors.push(...openData.errors);
  warnings.push(...openData.warnings);

  warnings.push(...cooked.strays);
  const subPackages = [...cooked.subPackages, ...runtimeLayout.subpackages];
  await pruneEngineSubpackages(absOut, profile, runtimeLayout, subPackages);
  // Rematerialize the owned runtime directory before writing entries for its binary subpackages.
  const wasmOut = path.join(absOut, 'wasm');
  await rm(wasmOut, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await mkdir(wasmOut, { recursive: true });
  // A vendor that wants an entry in every subpackage root refuses the package without one.
  if (profile.subpackageEntry) {
    for (const sp of subPackages) {
      // The engine's root is made by the staging below, which has not run yet.
      await mkdir(path.join(absOut, sp.root), { recursive: true });
      const carriesBundle = sp.name === runtimeLayout.engineSubpackage && runtimeLayout.bundlePath !== GAME_BUNDLE_FILE;
      await writeFile(
        path.join(absOut, sp.root, profile.subpackageEntry),
        carriesBundle
          ? `${subpackageEntryHeader(sp.name)}${profile.id} runs once it has loaded it: the script bundle is\n`
            + '// here, and this hands it to the game\'s entry, which boots it.\n'
            + `(typeof GameGlobal !== 'undefined' ? GameGlobal : globalThis).${GAME_BUNDLE_GLOBAL} = require('./${GAME_BUNDLE_FILE}');\n`
          : `${subpackageEntryHeader(sp.name)}${profile.id} requires in every\n`
            + '// subpackage root. This one carries assets the runtime loads by path, so it\n'
            + '// has nothing to run.\n',
      );
    }
  }
  await writeFile(path.join(absOut, profile.entryFile ?? 'game.js'),
    profile.emitEntry({ sideModules, engineGlueFile, runtimeDir: runtimeLayout.runtimeDir,
      engineSubpackage: runtimeLayout.engineSubpackage, bundlePath: runtimeLayout.bundlePath, hostGlobal: profile.hostGlobal,
      loadingText: opts.loadingText,
      ...(opts.bootScript ? { bootScript: miniGameBootScript(opts.bootScript,
        opts.engineGlx === true && profile.emscriptenGLX === true ? null : profile.hostGlobal) } : {}) }));
  const configFiles = profile.emitConfigFiles({
    title,
    appid: opts.appid ?? '',
    version: opts.appVersion ?? '1.0.0',
    versionCode: opts.versionCode ?? 1,
    icon: await readAppIcon(opts.root, opts.appIcon, warnings),
    orientation: opts.orientation ?? 'portrait',
    subPackages,
    includeSuffixes: packIncludeSuffixes(cookEntries, profile.nativeSuffixes),
    // A failed build must not leave the config pointing at a directory with no index.js.
    hasOpenData: openData.outputPath !== null && errors.length === 0,
    openDataRoot: OPEN_DATA_DIR,
    debugChannel: !!debugChannel,
    ...(workerKinds.length > 0 ? { workersDir: MINIGAME_WORKER_DIR } : {}),
  });
  for (const { file, content } of configFiles) {
    await writeFile(path.join(absOut, file), content);
  }

  const packedFrom: Record<string, number> = {};
  progress({ phase: 'Copying runtime' });
  const { transform } = await loadEsbuild();
  for (const f of runtimeLayout.files) {
    const srcDir = f.src === engine.glue || f.src === engine.binary ? engine.dir : opts.wasmDir;
    const src = path.join(srcDir, f.src);
    if (!existsSync(src)) {
      errors.push(`${profile.id} runtime file missing: ${f.src} (in ${srcDir}) — rebuild with \`node build-tools/cli.js build -t ${profile.wasmBuildHint}\``);
      continue;
    }
    const dest = path.join(absOut, f.staged);
    await mkdir(path.dirname(dest), { recursive: true });
    if (f.src.endsWith('.js')) {
      // Emscripten glue can carry es2020 syntax that real-device WeChat rejects.
      const out = await transform(await readFile(src, 'utf8'), { target: profile.esTarget, loader: 'js' });
      await writeFile(dest, out.code);
    } else if (f.brotli) {
      // Maximum quality: it runs once per build, and the bytes count against the main-package limit.
      const raw = await readFile(src);
      const packed = await brotliPack(raw, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
        },
      });
      await writeFile(dest, packed);
      packedFrom[f.staged.split(path.sep).join('/')] = raw.byteLength;
      progress({
        phase: 'Copying runtime',
        detail: `${f.staged} ${(raw.byteLength / 1048576).toFixed(2)}MB → ${(packed.byteLength / 1048576).toFixed(2)}MB`,
      });
    } else {
      await cp(src, dest);
    }
  }
  warnings.push(...await stageProjectModules(projectModules, wasmOut, profile.id,
    async (code) => (await transform(code, { target: profile.esTarget, loader: 'js' })).code));

  // Last, over the finished directory: a signed package covers every byte in it.
  let packageFile: string | undefined;
  if (profile.pack && errors.length === 0) {
    const packed = await profile.pack({ outDir: absOut, appid: opts.appid ?? '', releaseKey: opts.releaseKey });
    packageFile = packed.file;
    warnings.push(...packed.warnings);
  }

  return {
    ok: errors.length === 0, platform: profile.id, outDir: absOut,
    ...(packageFile ? { packageFile } : {}),
    included: cook.included.length, warnings, errors, inclusion: cook.inclusion,
    bundleModules,
    subPackageRoots: subPackages.map((sp) => sp.root),
    ...(Object.keys(packedFrom).length > 0 ? { packedFrom } : {}),
    ...(spineRuntimes ? { spineRuntimes } : {}),
  };
}
