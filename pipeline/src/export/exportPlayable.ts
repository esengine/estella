// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  exportPlayable.ts
 * @brief Playable-ad export: one self-contained `index.html` with no fetches, as ad networks require.
 *
 * The page inlines the shipped web engine (glue and wasm), the assets as data URLs, the scenes, and one deflated
 * IIFE of host + esengine + project scripts, and boots the same runtime as every other target.
 */
import type { ModelBakesFile } from '../modeling/loadBakeFile';
import type { ProjectSceneEntry } from '../project/sceneNames';
import { minifiesScripts } from './scriptMinify';
import { loadEsbuild } from '../bundle/esbuildRuntime';
import { runtimeHostEntry } from '../bundle/runtimeHosts';
import {
  DEFAULT_RUNTIME_CONFIG, forTargetModules, packagedRuntimeFields, withAudioLoadTypes, type RuntimeProjectConfig,
} from '../project/runtimeConfig';
import { writeFile, mkdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';
import { cookAssets, type CookManifest, type PhysicsUsage } from '../assets/cookAssets';
import { addressableKeys, addressableRecord } from '../assets/addressableRecord';
import { scanAssetDatabase } from '../assets/assetDb';
import { optimizePlayableAssets, playableAssetsJsonBytes, type PlayableOptimizationAsset, type PlayablePayload } from './playableOptimization';
import type { OnExportProgress } from './exportProgress';
import { esengineAlias, excludedEngineImportsPlugin } from '../bundle/esengineResolve';
import { officialPackagesPlugin } from '../bundle/officialPackages';
import { glOnlyShadersPlugin } from '../bundle/glOnlyShaders';
import { explainBundleErrors, type BundleMessage } from '../bundle/bundleDiagnostics';
import type { ScreenOrientation } from './orientationHtml';
import { genericPlayableProfile, playableAdInjection, isPlayableZipFileName, type PlayableAdProfile } from './playableAdProfile';
import { checkPlayable, type PlayableCheckReport } from './playableCheck';
import { makeZip } from '../../../build-tools/utils/zip.js';
import { planSideModules, spineRefusalMessage, sideModuleFiles } from '../bundle/sideModuleScan';
import type { Physics3DBackend } from 'esengine';
import { engineInstalls, engineModuleRefusalMessage, forcedSideModules, moduleChoices } from '../bundle/engineInstalls';
import { LEAN_ENTRY_FILE, FULL_ENTRY_FILE } from '../bundle/importMap';
import { scriptsMentionSkeletal } from './liteEngine';
import type { AddressableManifest } from '../../../sdk/src/asset/AddressableManifest';
import { atlasCatalogFields, type CatalogData, type CatalogEntry } from '../../../sdk/src/asset/Catalog';
import type { ModuleChoice, PlayableReady, ProjectFeatures, ProjectPackaging, WebpImages } from '../project/format';
import { PAGE_BACKGROUND, splashCss, splashHtml, splashScript } from './splash';
import { webBootScript } from './bootScript';

export interface ExportPlayableResult {
  ok: boolean;
  platform: 'playable';
  outDir: string;
  included: number;
  /** Size of the uploaded file, which the network's limit applies to: the zip for a zip-delivery network, else index.html. */
  bytes: number;
  htmlBytes: number;
  /** Absolute path of the archive written for a zip-delivery network. */
  zipFile?: string;
  /**
   * The spans the single file is made of, each under the path those bytes would carry if shipped loose, so the size
   * report can break down a build that is otherwise one `index.html`. Sums to {@link htmlBytes}.
   */
  inlineParts: { path: string; bytes: number }[];
  playableCheck?: PlayableCheckReport;
  warnings: string[];
  errors: string[];
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', ktx2: 'image/ktx2', json: 'application/json', esscene: 'application/json',
  fnt: 'text/plain', txt: 'text/plain', ogg: 'audio/ogg', mp3: 'audio/mpeg', wav: 'audio/wav',
  m4a: 'audio/mp4', aac: 'audio/aac', ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};
const mimeOf = (p: string): string => MIME[path.extname(p).slice(1).toLowerCase()] ?? 'application/octet-stream';

/** Escape `</script` so inlined content can't close the host <script> early. */
const inlineSafe = (s: string): string => s.replace(/<\/script/gi, '<\\/script');

/**
 * A binary payload on its way into an HTML file: raw-deflated, then base64 in `z`. Deflating first beats any denser
 * encoding (the engine module is 2.056MB encoded raw, 0.597MB this way). `n` is the length before deflating, so the
 * decoder allocates once and catches a short stream.
 */
interface PackedBytes {
  z: string;
  n: number;
}

const PACK_FROM_BYTES = 1024;

function pack(bytes: Uint8Array | Buffer): PackedBytes {
  return { z: deflateRawSync(bytes, { level: 9 }).toString('base64'), n: bytes.length };
}

/**
 * The playable page, without the web export's rotate-to-fit overlay: in an ad SDK `@media (orientation)` reports the
 * container, not the device, so the overlay could hide the canvas for good. `network` adds `<head>` markup and the
 * bridge behind `playableCta()`, which runs before the game bundle so a boot-time CTA resolves.
 */
function indexHtml(
  title: string,
  globals: string,
  loader: string,
  network: { head: string; body: string; bridge: string },
  ident: boolean,
  timing: { identMs?: number; fadeMs?: number; textColor?: string; loadingText?: string },
  bootScript?: string,
): string {
  const own = bootScript === undefined ? undefined : `<script>${inlineSafe(webBootScript(bootScript))}</script>`;
  if (own !== undefined) ident = false;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no" />
    <title>${title}</title>${network.head ? `\n    ${network.head}` : ''}
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 100%; height: 100%; overflow: hidden; background: ${PAGE_BACKGROUND}; }
      #canvas { display: block; width: 100%; height: 100%; touch-action: none; }
      ${own === undefined ? splashCss(PAGE_BACKGROUND, ident, timing) : ''}
    </style>
  </head>
  <body>
    <canvas id="canvas"></canvas>
    ${splashHtml(title, { engineMark: ident, ...timing, scriptElsewhere: true, own })}${network.body ? `\n    ${network.body}` : ''}${network.bridge ? `\n    <script>${inlineSafe(network.bridge)}</script>` : ''}${ident ? `\n    <script>${inlineSafe(splashScript())}</script>` : ''}
    <script>${inlineSafe(globals)}</script>
    <script>${inlineSafe(loader)}</script>
  </body>
</html>
`;
}

/**
 * Inlines the glue and wasm of exactly the side modules the shipped content can ask for. A needed module absent from
 * `wasmDir` is an error: the playable would otherwise ship silently broken.
 */
async function collectSideModules(
  physicsUsage: PhysicsUsage,
  manifestEntries: CookManifest['entries'],
  cookDir: string,
  wasmDir: string,
  errors: string[],
  forced: readonly string[],
  physics3dBackend: Physics3DBackend | undefined,
  choices: Readonly<Record<string, ModuleChoice>>,
): Promise<Record<string, { glue: PackedBytes; wasm: PackedBytes }>> {
  const { ids, spine } = await planSideModules({
    physicsUsage, cookEntries: manifestEntries, stagedDir: cookDir, forced, physics3dBackend, choices,
  });
  for (const r of spine.refused) errors.push(spineRefusalMessage(r));
  const { files, unknown } = sideModuleFiles(ids);
  for (const id of unknown) errors.push(`internal: no artifact mapping for side module "${id}"`);

  const registry: Record<string, { glue: PackedBytes; wasm: PackedBytes }> = {};
  for (const { id, file } of files) {
    const gluePath = path.join(wasmDir, `${file}.js`);
    const wasmPath = path.join(wasmDir, `${file}.wasm`);
    if (!existsSync(gluePath) || !existsSync(wasmPath)) {
      errors.push(`scene needs "${id}" but ${file}.js/${file}.wasm are missing from the wasm dir — build the module and re-export.`);
      continue;
    }
    registry[id] = {
      glue: pack(await readFile(gluePath)),
      wasm: pack(await readFile(wasmPath)),
    };
  }
  return registry;
}

/** The packaged fields minus what a playable's host cannot serve. */
function playableRuntimeFields(rc: Parameters<typeof packagedRuntimeFields>[0]) {
    const { renderBackend: _glOnly, ...rest } = packagedRuntimeFields(rc, 'playable');
    return rest;
}

/** Exports the project as a single-file playable ad, inlining the shipped web engine rather than a separate single-file build. */
export async function exportPlayable(opts: {
  root: string;
  /** Scene list in runtime order, with the selected entry first. */
  scenes: readonly [ProjectSceneEntry, ...ProjectSceneEntry[]];
  scriptsEntry?: string;
  hostsDir: string;
  /** The official `estella-plugin-*` packages the editor ships; a project's scripts resolve them from here. */
  packagesDir: string;
  /** Web SDK dist dir: `esengine` is inlined (no import map) and the project root has none to resolve. */
  sdkDir: string;
  /** Web wasm dir holding esengine.js and esengine.wasm. */
  wasmDir: string;
  outDir: string;
  title?: string;
  /** Only reaches the ad-network profile, which may declare it; the page fits whatever container the SDK gives it. */
  orientation?: ScreenOrientation;
  /**
   * Defaults to on, unlike every other target: a playable has a hard byte cap and no dev build, and unminified
   * scripts spent 0.31MB of a 5MB budget on whitespace. Draws identically to the pixel. An explicit `false` is honoured.
   */
  minify?: boolean;
  minifyScripts?: boolean;
  /** Honors authored PNG Max Size; playables ship images rather than KTX2. */
  resizeTextures?: boolean;
  /** WAV to MP3 at the authored bitrate, honoring each clip's compression opt-out. */
  compressAudio?: boolean;
  /** Packs each `<name>.atlas/` folder into pages, each inlined once. */
  atlasTextures?: boolean;
  /** The PNGs as WebP at this encoding; absent, they ship as PNG. */
  webpImages?: WebpImages;
  /** Project delivery budget, constrained by the network limit and a 3 MiB target. Reported against, never acted on. */
  sizeBudgetBytes?: number;
  features?: ProjectFeatures;
  modulesByPlatform?: ProjectPackaging['modulesByPlatform'];
  /** The page carries the packaged slice of these as one global the host reads. */
  runtime?: RuntimeProjectConfig;
  /** The target ad network: its size cap, `<head>` markup and click-through API. Absent means generic. */
  adProfile?: PlayableAdProfile;
  ident?: boolean;
  identMs?: number;
  fadeMs?: number;
  textColor?: string;
  /** The project's own start screen, run before the engine with `boot`. */
  bootScript?: string;
  loadingText?: string;
  ready?: PlayableReady;
  onProgress?: OnExportProgress;
}): Promise<ExportPlayableResult> {
  const title = opts.title ?? 'Game';
  const orientation: ScreenOrientation = opts.orientation ?? 'landscape';
  const absOut = path.isAbsolute(opts.outDir) ? opts.outDir : path.join(opts.root, opts.outDir);
  const progress = opts.onProgress ?? (() => {});
  const warnings: string[] = [];
  const errors: string[] = [];
  await mkdir(absOut, { recursive: true });
  const cookDir = path.join(absOut, '.playable-cook');
  // Filled where the bytes are joined; reading the finished HTML back would drift.
  const spans: { path: string; bytes: number }[] = [];

  const sceneList = opts.scenes;
  const sceneName = sceneList[0].name;
  // The cook dir is temporary: everything ends up inlined.
  progress({ phase: 'Cooking assets' });
  const cook = await cookAssets(opts.root, {
    entryScenes: sceneList.map((scene) => scene.path), outDir: cookDir, platform: 'playable',
    resizeTextures: opts.resizeTextures, compressAudio: opts.compressAudio, atlasTextures: opts.atlasTextures, modelRecipes: true, analyzeContent: true,
  });
  let modelBakes: ModelBakesFile | null = null;
  const baked = new Map<string, { model: number; role: string }>();
  if (cook.modelBakes) {
    modelBakes = JSON.parse(await readFile(path.join(cookDir, cook.modelBakes), 'utf8')) as ModelBakesFile;
    modelBakes.models.forEach((model, index) => {
      for (const [role, at] of Object.entries(model.products)) baked.set([at].flat()[0]!, { model: index, role });
    });
  }
  warnings.push(...cook.warnings);
  errors.push(...cook.failed.map(failure => `assets: ${failure}`));

  // Assets are keyed by `@uuid:`; the path map lets path-style refs alias the same
  // inlined data in memory, so the payload carries each data URL exactly once.
  progress({ phase: 'Encoding assets' });
  const pathMap: Record<string, string> = {};
  const optimizationAssets: PlayableOptimizationAsset[] = [];
  let manifestEntries: CookManifest['entries'] = [];
  // Bytes are embedded, so even a source subpackage is already local. Keep its name for group selection.
  const embeddedGroups: AddressableManifest['groups'] = Object.create(null);
  // Atlas frames by every spelling a load uses. A page is inlined once, under its first frame's key; its other
  // frames point there through the path map, so a page of twenty sprites costs one image.
  const atlasEntries: Record<string, CatalogEntry> = {};
  const pageKeys = new Map<string, string>();
  try {
    const manifest = JSON.parse(await readFile(path.join(cookDir, 'assets.manifest.json'), 'utf8')) as CookManifest;
    manifestEntries = manifest.entries;
    const keys = addressableKeys(manifest.entries);
    for (const e of manifest.entries) {
      const key = `@uuid:${e.uuid}`;
      const logical = e.sourcePath ?? e.path;
      // Entry scenes already travel in the scene table. Only duplicate their raw document when a label addresses it.
      if (e.type === 'scene' && !e.labels?.length && sceneList.some(scene => scene.path === logical)) continue;
      const group = embeddedGroups[e.group ?? 'main'] ??= { bundleMode: 'local', labels: [], assets: {} };
      const atlas = e.atlas;
      const record = addressableRecord({ ...e, path: atlas ? e.path : logical }, 0, keys);
      group.assets[e.uuid.toLowerCase()] = record;
      const left = baked.get(e.path);
      if (left && modelBakes) {
        (modelBakes.models[left.model]!.products as Record<string, string[]>)[left.role] = [key, logical];
        continue;
      }
      if (atlas) {
        record.metadata = { atlasPage: atlas.page, atlasFrame: atlas.frame, atlasPageWidth: atlas.pageWidth, atlasPageHeight: atlas.pageHeight, ...(atlas.trim ? { atlasTrim: atlas.trim } : {}) };
        const frame: CatalogEntry = { type: 'texture', buildPath: e.path, ...atlasCatalogFields(atlas, e.path) };
        for (const spelling of [key, logical, `/${logical}`]) atlasEntries[spelling] = frame;
        const page = pageKeys.get(e.path);
        if (page) {
          pathMap[logical] = page;
          pathMap[key] = page;
          continue;
        }
        pageKeys.set(e.path, key);
        pathMap[e.path] = key;
      }
      const buf = await readFile(path.join(cookDir, e.path));
      const dataUrl = `data:${mimeOf(e.path)};base64,${buf.toString('base64')}`;
      pathMap[e.sourcePath ?? e.path] = key;
      // The data URL, not the file: base64 is what the asset costs the package.
      spans.push({ path: e.path, bytes: dataUrl.length });
      optimizationAssets.push({ key, path: e.sourcePath ?? e.path, data: buf, mime: mimeOf(e.path) });
    }
  } catch (err) {
    errors.push(`assets: ${err instanceof Error ? err.message : String(err)}`);
  }

  let scenes: Array<{ name: string; data: unknown }> = [];
  try {
    for (const scene of sceneList) scenes.push({ name: scene.name, data: JSON.parse(await readFile(path.join(cookDir, scene.path), 'utf8')) });
  } catch (err) {
    errors.push(`scene: ${err instanceof Error ? err.message : String(err)}`);
  }

  progress({ phase: 'Bundling game' });
  const scriptsAbs = opts.scriptsEntry ? path.join(opts.root, opts.scriptsEntry) : null;
  // Installs follow what the content uses, not only imports: a texture recipe is drawn by esengine/image, which
  // nothing imports unless an asset is one.
  const usedSubsystems = cook.subsystemUsage;
  const playableChoices = moduleChoices(opts.features, opts.modulesByPlatform?.playable);
  const needsSkeletal = !usedSubsystems.has('skeletalAnimation') && await scriptsMentionSkeletal(opts.root, opts.scriptsEntry);
  const installs = engineInstalls({
    subsystems: needsSkeletal ? [...usedSubsystems.keys(), 'skeletalAnimation'] : usedSubsystems.keys(),
    assetPaths: cook.includedPaths,
    choices: playableChoices,
  });
  errors.push(...installs.refused.map(engineModuleRefusalMessage));
  const leanEntry = installs.lean && existsSync(path.join(opts.sdkDir, LEAN_ENTRY_FILE));
  const entrySrc =
    installs.subpaths.map((m) => `import ${JSON.stringify(m)};\n`).join('') +
    (scriptsAbs && existsSync(scriptsAbs) ? `import ${JSON.stringify(scriptsAbs)};\n` : '') +
    `import ${JSON.stringify(runtimeHostEntry(opts.hostsDir, 'playableHost'))};\n`;
  let bundle = '';
  let loader = '';
  let bakeWorker = '';
  try {
    const { build } = await loadEsbuild();
    const res = await build({
      stdin: { contents: entrySrc, resolveDir: opts.root, loader: 'js', sourcefile: 'playable-entry.js' },
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2020',
      alias: esengineAlias(opts.sdkDir, leanEntry ? LEAN_ENTRY_FILE : FULL_ENTRY_FILE),
      // A playable draws through WebGL only, so its shaders go without their WGSL twins.
      plugins: [excludedEngineImportsPlugin(playableChoices), glOnlyShadersPlugin(opts.sdkDir), officialPackagesPlugin(opts.packagesDir)],
      minify: minifiesScripts(opts),
      write: false,
      outfile: 'game-bundle.js',
      logLevel: 'silent',
    });
    errors.push(...explainBundleErrors(res.errors));
    bundle = res.outputFiles?.[0]?.text ?? '';
    if (modelBakes) {
      const worker = await build({
        entryPoints: [runtimeHostEntry(opts.hostsDir, 'modelBakeWorker')],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'es2020',
        external: ['manifold-3d/manifold'],
        plugins: [{ name: 'engine-unused', setup(b) { b.onResolve({ filter: /^esengine$/ }, () => ({ path: path.join(opts.sdkDir, 'index.js'), sideEffects: false })); } }],
        minify: true,
        write: false,
        outfile: 'model-bake.js',
        logLevel: 'silent',
      });
      errors.push(...explainBundleErrors(worker.errors));
      bakeWorker = worker.outputFiles?.[0]?.text ?? '';
    }
    // Built apart from the game: a loader inside the payload it inflates could never start it.
    const loaded = await build({
      entryPoints: [runtimeHostEntry(opts.hostsDir, 'playableLoader')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2020',
      minify: minifiesScripts(opts),
      write: false,
      outfile: 'game-loader.js',
      logLevel: 'silent',
    });
    errors.push(...explainBundleErrors(loaded.errors));
    loader = loaded.outputFiles?.[0]?.text ?? '';
  } catch (err) {
    const e = err as { errors?: BundleMessage[]; message?: string };
    errors.push(...(e.errors ? explainBundleErrors(e.errors) : [String(e.message ?? err)]));
  }

  // The host runs the glue as a blob module and feeds the wasm through instantiateWasm.
  progress({ phase: 'Inlining engine' });
  let glue: PackedBytes = { z: '', n: 0 };
  let wasm: PackedBytes = { z: '', n: 0 };
  const gluePath = path.join(opts.wasmDir, 'esengine.js');
  const wasmPath = path.join(opts.wasmDir, 'esengine.wasm');
  if (existsSync(gluePath) && existsSync(wasmPath)) {
    glue = pack(await readFile(gluePath));
    wasm = pack(await readFile(wasmPath));
  } else {
    errors.push(`engine runtime not found in ${opts.wasmDir} (need esengine.js + esengine.wasm)`);
  }

  progress({ phase: 'Embedding modules' });
  const sideModules = await collectSideModules(
    cook.physicsUsage, manifestEntries, cookDir, opts.wasmDir, errors,
    forcedSideModules(playableChoices),
    opts.features?.physics?.backend3d,
    playableChoices,
  );

  // The page is assembled once per measured candidate; the engine and script spans stay fixed.
  progress({ phase: 'Assembling HTML' });
  const span = (p: string, text: string): string => {
    spans.push({ path: p, bytes: Buffer.byteLength(text, 'utf8') });
    return text;
  };
  const beforeAssets =
    span('wasm/esengine.js', `window.__ENGINE_GLUE__=${JSON.stringify(glue)};`) +
    span('wasm/esengine.wasm', `window.__ENGINE_WASM__=${JSON.stringify(wasm)};`) +
    span('wasm/side-modules', `window.__SIDE_MODULES__=${JSON.stringify(sideModules)};`);
  const afterAssets =
    `window.__GAME_PATHMAP__=${JSON.stringify(pathMap)};` +
    (Object.keys(embeddedGroups).length > 0
      ? `window.__GAME_MANIFEST__=${inlineSafe(JSON.stringify({ version: '2.0', groups: embeddedGroups }))};`
      : '') +
    (Object.keys(atlasEntries).length > 0
      ? `window.__GAME_CATALOG__=${JSON.stringify({ version: 1, entries: atlasEntries } satisfies CatalogData)};`
      : '') +
    span(`scenes/${sceneName}.json`, `window.__GAME_SCENES__=${JSON.stringify(pack(Buffer.from(JSON.stringify(scenes), 'utf8')))};`) +
    `window.__GAME_FIRST__=${JSON.stringify(sceneName)};` +
    (opts.ready === 'after-ident' ? 'window.__GAME_READY__="after-ident";' : '') +
    `window.__GAME_RUNTIME__=${JSON.stringify(playableRuntimeFields(withAudioLoadTypes(forTargetModules(opts.runtime ?? DEFAULT_RUNTIME_CONFIG, playableChoices), cook.audioLoadTypes, cook.audioEncoded)))};` +
    (modelBakes && bakeWorker ? span('model-bakes', `window.__GAME_MODEL_BAKES__=${JSON.stringify(pack(Buffer.from(JSON.stringify(modelBakes), 'utf8')))};window.__GAME_BAKE_WORKER__=${JSON.stringify(pack(Buffer.from(bakeWorker, 'utf8')))};`) : '') +
    span('game-bundle.js', `window.__GAME_BUNDLE__=${JSON.stringify(pack(Buffer.from(bundle, 'utf8')))};`);
  const adProfile = opts.adProfile ?? genericPlayableProfile;
  const network = playableAdInjection(adProfile, { title, orientation });
  const outFile = path.join(absOut, 'index.html');
  span('game-loader.js', loader);
  let zipFile: string | undefined;
  const archiveFiles: { name: string; content: string }[] = [];
  if (adProfile.delivery === 'zip') {
    const zipName = adProfile.zipFileName ?? 'playable.zip';
    if (!isPlayableZipFileName(zipName)) errors.push('Playable ZIP filename must be a portable name ending in .zip, without directories.');
    else {
      zipFile = path.join(absOut, zipName);
      const names = new Set(['index.html']);
      for (const file of adProfile.emitZipFiles?.({ title, orientation }) ?? []) {
        const name = typeof file?.name === 'string' ? file.name.toLowerCase() : '';
        if (!name || !/^[a-z0-9_]+\.[a-z0-9]+$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./.test(name) || names.has(name) || typeof file.content !== 'string') {
          errors.push('Playable ZIP extra files need unique portable root filenames and text content.');
          continue;
        }
        names.add(name);
        archiveFiles.push({ name: file.name, content: file.content });
      }
    }
  }
  const assemble = (payloads: ReadonlyMap<string, PlayablePayload>) => {
    const urls: Record<string, string | (PackedBytes & { m: string })> = {};
    for (const [key, value] of payloads) {
      const packed = /^(image|audio|video)\//.test(value.mime) || value.data.byteLength < PACK_FROM_BYTES ? null : pack(value.data);
      urls[key] = packed && packed.z.length < value.data.byteLength * 1.2
        ? { ...packed, m: value.mime }
        : `data:${value.mime};base64,${Buffer.from(value.data).toString('base64')}`;
    }
    const html = Buffer.from(indexHtml(title, beforeAssets + `window.__GAME_ASSETS__=${JSON.stringify(urls)};` + afterAssets, loader, network, opts.ident === true, { identMs: opts.identMs, fadeMs: opts.fadeMs, textColor: opts.textColor, loadingText: opts.loadingText }, opts.bootScript));
    const delivery = zipFile ? makeZip([{ name: 'index.html', data: html },
      ...archiveFiles.map(file => ({ name: file.name, data: Buffer.from(file.content) }))]) : html;
    return { html, delivery, htmlBytes: html.byteLength, deliveryBytes: delivery.byteLength };
  };
  const emptyHtmlBytes = assemble(new Map()).htmlBytes;
  const targetDeliveryBytes = Math.min(adProfile.maxBytes, opts.sizeBudgetBytes ?? Infinity, 3 * 1024 * 1024);
  if (errors.length === 0 && opts.webpImages !== undefined) {
    progress({ phase: 'Encoding images as WebP' });
    // Which images must keep every sample: their import settings, and whether a font draws from them.
    const { index } = await scanAssetDatabase(opts.root, { write: false, adopt: false });
    const byUuid = new Map(index.entries.map(entry => [entry.uuid, entry]));
    const fontPages = new Set(index.entries.filter(entry => entry.path.toLowerCase().endsWith('.fnt'))
      .flatMap(entry => index.deps[entry.uuid] ?? []));
    for (const asset of optimizationAssets) {
      const uuid = asset.key.slice('@uuid:'.length);
      asset.importer = byUuid.get(uuid)?.importer;
      asset.losslessOnly = fontPages.has(uuid);
    }
  }
  const optimized = await optimizePlayableAssets({ root: opts.root, assets: optimizationAssets,
    webp: errors.length === 0 ? opts.webpImages : undefined,
    targetDeliveryBytes, maxHtmlBytes: adProfile.maxHtmlBytes,
    // A single-file page measures by arithmetic (its size is a fixed part plus the assets' JSON); a zip has to be built to be weighed.
    measure: payloads => zipFile ? assemble(payloads) : (() => { const htmlBytes = emptyHtmlBytes - 2 + playableAssetsJsonBytes(payloads); return { htmlBytes, deliveryBytes: htmlBytes }; })(),
    onStage: (stage, assets) => progress({ phase: 'Encoding images as WebP', detail: `${stage} — ${assets} images` }), warnings });
  const final = assemble(optimized.payloads);
  await writeFile(outFile, final.html);
  if (zipFile) await writeFile(zipFile, final.delivery);
  await rm(cookDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  const htmlBytes = final.htmlBytes, bytes = final.deliveryBytes;
  for (let i = 0; i < optimizationAssets.length; i++) {
    const payload = optimized.payloads.get(optimizationAssets[i].key)!;
    spans[i].bytes = `data:${payload.mime};base64,${Buffer.from(payload.data).toString('base64')}`.length;
  }
  if (!optimized.report.meetsTarget) warnings.push(`Playable is over its size budget: delivery ${bytes}/${targetDeliveryBytes} bytes, HTML ${htmlBytes}/${adProfile.maxHtmlBytes ?? 'unlimited'} bytes. Nothing is compressed unless chosen in the Build dialog: Max Size, WebP images and MP3 audio there, or fewer assets or engine modules.`);
  if (adProfile.maxHtmlBytes !== undefined && htmlBytes > adProfile.maxHtmlBytes) {
    // The file is written and its size is on the screen: whether to slim it or ship it anyway is the developer's call, not a failed build.
    warnings.push(`${adProfile.label}: index.html is ${htmlBytes} bytes, exceeding the uncompressed HTML limit of ${adProfile.maxHtmlBytes} bytes. ${adProfile.limitNote}`);
  }
  const inlined = spans.reduce((n, s) => n + s.bytes, 0);
  spans.push({ path: 'index.html', bytes: Math.max(0, htmlBytes - inlined) });

  // The over-the-cap verdict is not a warning here: `exportGame` weighs every target against its limits and reports
  // it structurally, so the build dialog words it once, in the editor's language.
  if (adProfile.deliveryNote) warnings.push(adProfile.deliveryNote);

  const playableCheck = checkPlayable({ profile: adProfile, html: await readFile(outFile), delivery: await readFile(zipFile ?? outFile), archiveFiles });
  playableCheck.optimization = optimized.report;
  return {
    playableCheck,
    ok: errors.length === 0, platform: 'playable', outDir: absOut,
    included: cook.included.length, bytes, htmlBytes, zipFile, inlineParts: spans, warnings, errors,
  };
}
