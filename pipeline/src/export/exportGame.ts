// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  exportGame.ts
 * @brief Game export: a self-contained build of the project for each platform.
 *
 * The web payload is shared by the web, desktop and native targets and boots the same runtime the editor's Play uses,
 * so the shipped game is what was played. Mini-games and playables have their own exporters, dispatched from here.
 */
import { minifiesScripts } from './scriptMinify';
import type { BuildOptions, Plugin } from 'esbuild';
import { loadEsbuild } from '../bundle/esbuildRuntime';
import { runtimeHostEntry } from '../bundle/runtimeHosts';
import { writeFile, readFile, mkdir, cp, lstat, readdir, rm } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { containsPath, isInsideRoot, realPathOf } from '../fs/pathSandbox';
import path from 'node:path';
import { cookAssets, type CookManifest, type Inclusion } from '../assets/cookAssets';
import { scanAssetDatabase } from '../assets/assetDb';
import { cookWorlds, streamedScenes } from '../world/cookWorld';
import { buildAddressableManifest } from '../assets/addressableManifest';
import { packAssets } from '../assets/assetPacks';
import { exportedAssetFiles, pruneExportedAssets } from './assetCleanup';
import type { DebugChannelConfig, PackagedGameConfig } from 'esengine';
import { packagedDebugChannel } from './debugChannel';
import { packagedHotUpdate } from './hotUpdateConfig';
import { isScenePath, normalizeScenePath, shippedSceneEntries, type ProjectSceneEntry } from '../project/sceneNames';
import { isContentDir, isContentFile, isExcludedByProject } from '../assets/contentPolicy';
import { readAssetExcludedFolders } from '../project/readProject';
import {
  DEFAULT_RUNTIME_CONFIG, forTargetModules, packagedRuntimeFields, withAudioLoadTypes, type RuntimeProjectConfig,
} from '../project/runtimeConfig';
import { engineImportMap, FULL_IMPORT_MAP, NO_IMPORT_MAP, LEAN_ENTRY_FILE, FULL_ENTRY_FILE, type EngineImportMap } from '../bundle/importMap';
import { engineInstalls, engineModuleRefusalMessage, forcedSideModules, moduleChoices, type EngineInstallPlan } from '../bundle/engineInstalls';
import { exportMiniGame } from './exportMiniGame';
import { wechatExportProfile, douyinExportProfile, kuaishouExportProfile, bilibiliExportProfile, quickgameExportProfile, alipayExportProfile, huaweiExportProfile } from './miniGameExportProfile';
import type { MiniGameExportProfile } from './miniGameExportProfile';

/** The mini-game vendors the editor ships, by platform id. */
const BUILTIN_MINIGAME_PROFILES: Readonly<Record<string, MiniGameExportProfile>> = {
  wechat: wechatExportProfile,
  douyin: douyinExportProfile,
  kuaishou: kuaishouExportProfile,
  bilibili: bilibiliExportProfile,
  quickgame: quickgameExportProfile,
  alipay: alipayExportProfile,
  huawei: huaweiExportProfile,
};
import type { PlayableCheckReport } from './playableCheck';
import { exportPlayable } from './exportPlayable';
import { genericPlayableProfile, type PlayableAdProfile } from './playableAdProfile';
import type { OnExportProgress } from './exportProgress';
import { ESENGINE_EXTERNAL, ESENGINE_SUBPATHS, esengineAlias } from '../bundle/esengineResolve';
import { officialPackagesPlugin } from '../bundle/officialPackages';
import { drawsOnlyThroughGL, glOnlyShadersPlugin } from '../bundle/glOnlyShaders';
import type { RpkSigningKey } from './rpk';
import { buildCompiledSystems, compilesUnmarkedSystems, LINKED_AOT_MODULE, type BuildCompiledResult, type BuildMode } from '../bundle/buildCompiledSystems';
import { projectSourcesPlugin } from '../bundle/projectSourcesPlugin';
import { stageCompiledSystems } from './stageCompiledSystems';
import { resolveEmcc } from '../bundle/emccPath';
import { findHostCC } from '../../../compiler/src/index';
import { explainBundleErrors, type BundleMessage } from '../bundle/bundleDiagnostics';
import { cspConnectSource, cspConnectSources } from './cspConnect';
import { serverUrlOf } from '../project/serverConfig';
import { orientationCss, orientationOverlayHtml, orientationLockScript, orientationLockCspHash, type ScreenOrientation } from './orientationHtml';
import { createHash } from 'node:crypto';
import { PAGE_BACKGROUND, splashCss, splashHtml, splashScript, type SplashLook } from './splash';
import { readBootScript, webBootScript } from './bootScript';
import { emitIosXcodeProject, type IosProjectSources } from '../../../build-tools/utils/iosProject.js';
import { emitAndroidGradleProject } from '../../../build-tools/utils/gradleProject.js';
import { androidPhysXLibs, androidSpineLibs, androidTemplateSources, packageAbis } from '../../../build-tools/utils/nativeTemplate.js';
import { assembleApk, apkFileName } from '../../../build-tools/utils/apk.js';
import { ANDROID_AOT_LIBRARY, androidAotCompilers } from './androidAot';
import { assembleAab, aabFileName } from '../../../build-tools/utils/aab.js';
import { assembleDesktopApp } from '../../../build-tools/utils/desktopApp.js';
import { emitSteamBuild, defaultDepotId } from '../../../build-tools/utils/steamChannel.js';
import { debugSigningKey, type SigningKey } from '../../../build-tools/utils/androidKeystore.js';
import { BUILTIN_PLATFORMS, compileTargetFor, isNativePlatform, desktopTemplateFor, type DesktopOs, type ExportPlatform } from '../project/platforms';
import type { DesktopPackaging, PlayableReady, ProjectFeatures, ProjectPackaging, SteamPackaging, WebpImages } from '../project/format';
import type { SizeBudget } from '../project/sizeBudget';
import { measureBuild, type BuildSizeReport } from './sizeReport';
import { checkYouTubeBundle } from './youtubeBundle';
import { sizeSettingsOf } from './sizeHistory';
import { loadProjectModules, sideModuleDeclarations, stageProjectModules } from './projectModules';
import { subsystemGapWarnings, targetGaps } from '../project/targetSupport';
import { scriptsMentionSkeletal } from './liteEngine';
import { planSideModules, spineRefusalMessage, type SpineRuntimeDecision, sideModuleFiles, shipsSideModule, textureDecoderBytes } from '../bundle/sideModuleScan';
import { nativeSpineMismatch } from './nativeTemplates';
import { MODULES, NATIVE_MODULE_REGISTRY } from '../../../tools/nativeScriptModules.js';


export type { ExportPlatform };

/** Android refuses plain http from an app that has not asked for it, and only a development build asks. */
export function cleartextWarning(platform: string, shipping: boolean, remoteRoot?: string): string | null {
  if (platform !== 'android' || !shipping || !remoteRoot?.startsWith('http://')) return null;
  return `The CDN ${remoteRoot} is plain http://, which Android refuses in a shipping build: `
    + 'remote assets and hot updates will not load. Serve it over https.';
}

/**
 * `app.config.json`: what the native packagers need to build an application around the content. Every field is a
 * property the OS owns and the engine cannot change from inside; it becomes AndroidManifest and Info.plist keys.
 */
export interface NativeAppConfig {
  /** Reverse-DNS: the Android manifest package and the iOS bundle identifier. */
  id: string;
  /** Android's usesCleartextTraffic: a development build reaches a LAN server; a shipping one is held to https. */
  allowHttp?: boolean;
  name: string;
  /** Version as a store displays it (`versionName` / `CFBundleShortVersionString`). */
  version: string;
  /** Android's integer build ordinal (`versionCode`). */
  versionCode: number;
  orientation: ScreenOrientation;
}

export type ExportScene = ProjectSceneEntry;

/**
 * The boot scene is always first and is included even if excluded. Other scenes
 * under `scenesDir` follow the project content policy and `excludeScenes`.
 * Names resolve before exclusions, so toggling a scene's shipping status keeps other names stable.
 */
export async function discoverProjectScenes(
  root: string, entryScene: string, scenesDir?: string, excludeScenes?: string[], previewScene?: string,
): Promise<[ExportScene, ...ExportScene[]]> {
  const excluded = new Set((excludeScenes ?? []).map(normalizeScenePath));
  const boot = normalizeScenePath(previewScene ?? entryScene);
  const startup = normalizeScenePath(entryScene) || boot;
  const dir = normalizeScenePath(scenesDir ?? path.posix.dirname(startup));
  const paths = [boot];
  const excludedFolders = await readAssetExcludedFolders(root);
  // Preview may boot a draft. Keep the configured startup scene in the registry
  // when it exists, including when it lives outside the scenes directory.
  if (startup !== boot && !isExcludedByProject(startup, excludedFolders) && existsSync(path.join(root, startup))) paths.push(startup);
  const absDir = path.join(root, dir);
  if (!isExcludedByProject(dir, excludedFolders) && existsSync(absDir)) {
    const walk = async (folder: string): Promise<void> => {
      for (const entry of await readdir(path.join(root, folder), { withFileTypes: true })) {
        const rel = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (isContentDir(entry.name, folder) && !isExcludedByProject(rel, excludedFolders)) await walk(rel);
        } else if (isContentFile(entry.name) && isScenePath(entry.name)) {
          paths.push(rel);
        }
      }
    };
    await walk(dir);
  }
  const [first, ...rest] = shippedSceneEntries(paths, { scenesDir: dir, startup, keep: [boot], excludeScenes: [...excluded] });
  return [first!, ...rest];
}

/** The SDK build's record of which chunks each entry reaches (sdk/rolldown.config.js). */
const CHUNK_MANIFEST = 'chunks.json';
const MODEL_BAKE_WORKER_FILE = 'model-bake.js';

/**
 * The files a browser package needs out of sdk/dist: the entries its import map names plus the chunks those reach.
 * Derived, never enumerated: a listed set goes stale when an entry is added.
 */
function browserPayload(sdkDist: string, entries: readonly string[]): Set<string> {
  const manifest = path.join(sdkDist, CHUNK_MANIFEST);
  if (!existsSync(manifest)) {
    // Loud, because the quiet alternative is shipping every target's runtime.
    throw new Error(`${manifest} not found — rebuild the SDK (pnpm --filter ./sdk build).`);
  }
  const reach = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, readonly string[]>;
  const want = new Set<string>();
  for (const entry of entries) {
    want.add(entry);
    for (const chunk of reach[entry] ?? []) want.add(chunk);
  }
  return want;
}

/** Whether a file under sdk/dist belongs in a browser package. Declarations never ship. */
export function shipsToBrowser(
  sourceMaps: boolean,
  sdkDist?: string,
  entries: readonly string[] = FULL_IMPORT_MAP.entries,
): (src: string) => boolean {
  const want = sdkDist ? browserPayload(sdkDist, entries) : undefined;
  const root = sdkDist ? path.resolve(sdkDist) : undefined;
  return (src: string) => {
    const base = path.basename(src);
    if (base.endsWith('.d.ts')) return false;
    if (!sourceMaps && base.endsWith('.map')) return false;
    if (!want || !root) return true;
    const rel = path.relative(root, src).split(path.sep).join('/');
    if (rel === '') return true;
    // A directory passes when something wanted is inside it; `cp` prunes the whole tree otherwise.
    if (statSync(src, { throwIfNoEntry: false })?.isDirectory()) return [...want].some((f) => f.startsWith(`${rel}/`));
    if (rel === CHUNK_MANIFEST) return false;
    return want.has(rel.replace(/\.map$/, ''));
  };
}

/** A package built without maps must not name one: the browser asks for it as soon as devtools opens. */
async function dropSourceMapRefs(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { await dropSourceMapRefs(full); continue; }
    if (!/\.(js|mjs|cjs)$/.test(entry.name)) continue;
    const text = await readFile(full, 'utf8');
    const stripped = text.replace(/\r?\n?[ \t]*\/\/# sourceMappingURL=.*/g, '');
    if (stripped !== text) await writeFile(full, stripped);
  }
}

/** Replace an exporter-owned runtime tree without removing its input files. */
async function resetRuntimeTree(output: string, name: 'sdk' | 'wasm', sources: readonly string[]): Promise<string> {
  const target = path.resolve(output, name);
  if (!isInsideRoot(output, target)
    || sources.some((source) => containsPath(realPathOf(target), realPathOf(source)))) {
    throw new Error(`runtime output ${target} overlaps an input or escapes the build output`);
  }
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  return target;
}

export interface ExportGameResult {
  ok: boolean;
  platform: ExportPlatform;
  outDir: string;
  /** The physical remote tree to upload under remote/ on the CDN. */
  remoteDir?: string;
  /** Count of assets reachable from the entry scene. */
  included: number;
  /** @internal Why each asset is in the build. The size report consumes and drops it, so the asset graph never crosses to the editor. */
  inclusion?: Record<string, Inclusion>;
  /** @internal Subpackage roots, for the size report to keep off the main package's cap. Consumed and dropped. */
  subPackageRoots?: string[];
  /** @internal Staged path to its size before the export packed it. Consumed by the size report and dropped. */
  packedFrom?: Record<string, number>;
  warnings: string[];
  errors: string[];
  /** Each Spine runtime, whether this package carries it, and why. */
  spineRuntimes?: readonly SpineRuntimeDecision[];
  /** A native target's bundle id. */
  appId?: string;
  /** A development build's debug channel: `host:port` of each address it dials, best first. */
  debugHosts?: string[];
  /** Android: the generated Gradle project, when the export asked for one and a template was installed. */
  androidProject?: string;
  /** iOS: the generated `.xcodeproj`. Absent when no iOS runtime template is installed. */
  xcodeProject?: string;
  /** Android: the signed APK. Absent when no Android runtime template is installed. */
  apkFile?: string;
  /** Android: the signed App Bundle for Play, when the project asked for one; it is not installable. */
  aabFile?: string;
  /** Desktop: one assembled app per desktop OS a runtime template is installed for. */
  appBundles?: { os: DesktopOs; dir: string }[];
  /** Steam channel: depot ids, launch string and cloud paths, the settings only the partner backend holds. */
  steamChecklist?: string;
  /** Playable, zip-delivery networks: the archive the network takes an upload of. */
  zipFile?: string;
  /** A mini-game vendor's single-file package (a quick game's signed `.rpk`). */
  packageFile?: string;
  /** Playable: see ExportPlayableResult. */
  inlineParts?: { path: string; bytes: number }[];
  /** Playable: index.html on its own, the upload's size unless a zip was written. */
  htmlBytes?: number;
  playableCheck?: PlayableCheckReport;
  /** The start screen written into the host page, logo included. */
  splashBytes?: number;
  /** Absent when the export failed, or measuring did. */
  size?: BuildSizeReport;
}

/**
 * The bare `esengine/*` specifiers a bundle left for the import map. Scripts may reach a subsystem no scene mentions,
 * such as a socket opened in code or a tilemap built by hand.
 */
function externalEngineImports(metafile: { outputs: Record<string, { imports?: { path: string; external?: boolean }[] }> } | undefined): string[] {
  if (!metafile) return [];
  const found = new Set<string>();
  for (const out of Object.values(metafile.outputs)) {
    for (const imp of out.imports ?? []) {
      if (imp.external && imp.path.startsWith('esengine/')) found.add(imp.path);
    }
  }
  return [...found];
}

/** A LAN preview may connect as freely as the editor's Play; a shipping export lists only the project's `web.connect`. */
const PREVIEW_CONNECT = ['http:', 'https:', 'ws:', 'wss:'];

export const splashScriptCspHash = (): string => `sha256-${createHash('sha256').update(splashScript()).digest('base64')}`;

function indexHtml(
  title: string, map: EngineImportMap, look: SplashLook, orientation?: ScreenOrientation,
  debugChannel?: DebugChannelConfig, webChannel?: 'poki' | 'crazygames' | 'youtube', webConnect?: readonly string[],
  serverUrl?: string, rotateHint = false, rotateHintText?: string,
): string {
  const server = serverUrl ? serverUrlOf(serverUrl) : undefined;
  // Beyond 'self': the editor a development build dials, and the origins the project says its game connects to.
  const editor = debugChannel ? [debugChannel.url, ...(debugChannel.urls ?? [])].map((u) => new URL(u).origin) : [];
  const connect = [...new Set([...editor, ...cspConnectSources(webConnect),
    ...(server ? [cspConnectSource(`${new URL(server).protocol}//${new URL(server).host}`)] : [])])]
    .map((origin) => ` ${origin}`).join('');
  // Every inline script on this page needs its hash listed, or the browser blocks it.
  const inlineScripts = [map.cspHash, ...(look.engineMark !== false ? [splashScriptCspHash()] : []), ...(orientation ? [orientationLockCspHash(orientation)] : [])]
    .map((h) => `'${h}'`)
    .join(' ');
  // Channel SDKs own third-party ad frames, scripts and requests; their policy is
  // incompatible with the standalone page's same-origin resource restriction.
  const channelPolicy = webChannel === 'poki' || webChannel === 'crazygames' || webChannel === 'youtube'
    ? `default-src 'self' data: blob: https:; script-src 'self' 'unsafe-eval' blob: https: ${inlineScripts}; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; connect-src 'self' data: blob: https:${connect}; frame-src https:; media-src 'self' data: blob: https:; worker-src 'self' blob:;`
    // media-src: a long clip streams through an <audio> element over a blob: URL, which `default-src 'self'` refuses.
    // font-src: a data: URL @font-face is refused by `default-src 'self'` too.
    : `default-src 'self'; script-src 'self' 'unsafe-eval' blob: ${inlineScripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:${connect}; worker-src 'self' blob:;`;
  return `<!doctype html>
<html lang="en" data-web-channel="${webChannel === 'poki' ? 'poki' : webChannel === 'crazygames' ? 'crazygames' : webChannel === 'youtube' ? 'youtube' : 'standalone'}">
  <head>
    <meta charset="UTF-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="${channelPolicy}"
    />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no" />
    ${server ? `<meta name="estella-server" content="${server.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" />\n    ` : ''}<title>${title}</title>
    ${webChannel === 'poki' ? '<script src="https://game-cdn.poki.com/scripts/v2/poki-sdk.js"></script>' : webChannel === 'crazygames' ? '<script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script>' : webChannel === 'youtube' ? '<script src="https://www.youtube.com/game_api/v1"></script>' : ''}
    <script type="importmap">${map.json}</script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 100%; height: 100%; overflow: hidden; background: ${PAGE_BACKGROUND}; }
      #canvas { display: block; width: 100%; height: 100%; touch-action: none; }
      ${look.shown === false ? '' : splashCss(look.background ?? PAGE_BACKGROUND, look.engineMark !== false, look)}
      ${orientation && rotateHint ? orientationCss(orientation) : ''}
    </style>
  </head>
  <body>
    <canvas id="canvas"></canvas>
    ${splashHtml(title, look)}
    ${orientation && rotateHint ? orientationOverlayHtml(orientation, rotateHintText) : ''}
    ${orientation ? orientationLockScript(orientation) : ''}
    <script type="module" src="./game.js"></script>
  </body>
</html>
`;
}

/** Closed list: a format the page cannot decode is a broken image over the whole first screen. */
const SPLASH_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.gif': 'image/gif',
};

/**
 * The start screen the page carries, with the logo inlined: a logo that needs its own request arrives with the
 * engine, when there is nothing left to cover.
 */
async function splashLook(
  root: string, splash: ProjectPackaging['splash'], warnings: string[],
): Promise<SplashLook> {
  const look: SplashLook = { minMs: splash?.minMs, background: splash?.background, identMs: splash?.identMs, fadeMs: splash?.fadeMs,
    textColor: splash?.textColor, loadingText: splash?.loadingText };
  if (!splash?.logo) return look;
  const file = path.join(root, splash.logo);
  const mime = SPLASH_MIME[path.extname(splash.logo).toLowerCase()];
  if (!mime) {
    warnings.push(`The splash logo ${splash.logo} is not an image the page can inline — shown as the game's title instead.`);
    return look;
  }
  if (!existsSync(file)) {
    warnings.push(`The splash logo ${splash.logo} does not exist — shown as the game's title instead.`);
    return look;
  }
  const bytes = await readFile(file);
  look.logo = `data:${mime};base64,${bytes.toString('base64')}`;
  // Said out loud because a size report files an inlined logo as page, not art, at a third more than on disk.
  warnings.push(`The start screen's logo ${splash.logo} is inlined into the page:`
    + ` ${bytes.length} bytes of image, ${look.logo.length} in the page.`);
  return look;
}

/**
 * Binds every `esengine` import to what the native host already evaluated: there is no module loader, and a second
 * copy would put a game's tokens in a rival registry. Each specifier is looked up in tools/nativeScriptModules.js,
 * never pattern-matched, so a subpath can never mean the bare name.
 */
function esengineGlobalPlugin(): Plugin {
  return {
    name: 'esengine-global',
    setup(build) {
      build.onResolve({ filter: /^esengine(\/.*)?$/ }, (args) => {
        const m = MODULES[args.path];
        if (!m) {
          return { errors: [{ text:
            `"${args.path}" is not a module the SDK publishes. Importing it from a game `
            + `script would resolve to nothing on a native build. Declare it in `
            + `tools/nativeScriptModules.js if it is meant to exist.` }] };
        }
        if (m.disposition === 'forbidden-native-script') {
          return { errors: [{ text:
            `"${args.path}" cannot be imported by a game script in a native package: `
            + `${m.why ?? 'no reason recorded'}.` }] };
        }
        return { path: args.path, namespace: 'esengine-global' };
      });
      build.onLoad({ filter: /.*/, namespace: 'esengine-global' }, (args) => ({
        // A subpath is its own namespace from the same running graph, so a resource token has one author.
        contents: MODULES[args.path]?.disposition === 'native-subpath'
          ? `module.exports = globalThis.${NATIVE_MODULE_REGISTRY}[${JSON.stringify(args.path)}];`
          : 'module.exports = globalThis.ESEngine;',
        loader: 'js',
      }));
    },
  };
}

/** The engine built as plain JavaScript (wasm2js), beside the wasm one in the runtime dir. */
export const ENGINE_JS_FILE = 'esengine.asm.js';

export interface ExportGameOptions {
  /** Editor LAN preview only; shipping exports leave the preview client out. */
  developmentPreview?: boolean;
  root: string;
  /** The project-relative startup scene for shipping. */
  entryScene: string;
  /** A scene to boot in the device preview, preserving the shipping scene names. */
  previewScene?: string;
  /** Project-relative scenes dir, default the entry's dir. Every `.esscene` under it ships as a switchable scene. */
  scenesDir?: string;
  /** A playable inlines its entry scene alone unless this says `all`. */
  playableScenes?: 'entry' | 'all';
  /** The entry scene always ships. */
  excludeScenes?: string[];
  /** `pipeline/src/runtime`, or the tree an editor prebuilt from it, since a packaged app ships no sources. */
  hostsDir: string;
  /** The official `estella-plugin-*` packages the editor ships; a project's scripts resolve them from here. */
  packagesDir: string;
  /** Project-relative startup entry (e.g. src/main.ts), bundled to scripts.mjs. */
  scriptsEntry?: string;
  /** Browser distribution channel; absent keeps the standalone page policy. */
  webChannel?: 'poki' | 'crazygames' | 'youtube';
  /** Origins the web page's policy lets the game connect to. */
  webConnect?: string[];
  /**
   * Web and desktop: the game server's address (project: server.url, or --server-url), written into the page as
   * `<meta name="estella-server">` for `serverAddress` to read, its origin added to the page's connect policy.
   */
  serverUrl?: string;
  /** Web: carry the plain-JavaScript engine for browsers without WebAssembly. */
  webEngineJs?: boolean;
  webRotateHint?: boolean;
  /**
   * Web: bundle SDK, host and project scripts into one tree-shaken, code-split graph instead of copying the SDK's
   * chunks for an import map. Absent means true.
   */
  bundleEngine?: boolean;
  leaderboardEncryptionKey?: string;
  sdkDistDir: string;
  wasmDir: string;
  miniGameEngineWarning?: (engineBinary: string) => string | null;
  outDir: string;
  /** WeChat only: the directory that receives the remote/ tree, outside the game package. */
  cdnOutDir?: string;
  /**
   * Content-addressed asset filenames. Default on for web, desktop and native; the mini-game route keeps logical
   * paths, as it has no CDN cache to earn an immutable name and the vendor's packer whitelists by suffix.
   */
  contentAddressed?: boolean;
  /** Encode raster textures to KTX2 at cook time. Default off: lossy and slow to encode. */
  compressTextures?: boolean;
  compressAudio?: boolean;
  atlasTextures?: boolean;
  /** A playable's PNGs as WebP at this encoding. Default off: they ship as PNG. */
  webpImages?: WebpImages;
  /** Compress the engine binary to `.wasm.br` where the target's loader takes one. Default off. */
  compressWasm?: boolean;
  /** Put the engine core and its optional binaries into separate subpackages where the target has them. Default off. */
  engineSubpackage?: boolean;
  title?: string;
  platform?: ExportPlatform;
  /** Resolved by the caller, since a project can define its own network. Absent means generic. */
  playableAdProfile?: PlayableAdProfile;
  playableReady?: PlayableReady;

  /** Absent: every module is `auto`. */
  features?: ProjectFeatures;
  modulesByPlatform?: ProjectPackaging['modulesByPlatform'];
  /** Default: the project title. */
  desktopProductName?: string;
  /**
   * The id on this export's mini-game vendor console. One option, not one per vendor: a WeChat appid in a Douyin
   * package is refused at upload.
   */
  miniGameAppid?: string;
  /** The build ordinal a mini-game host compares packages by. Absent means 1. */
  miniGameVersionCode?: number;
  /** For a vendor that takes a signed file (a quick game's `.rpk`). Absent: the public debug key. */
  miniGameReleaseKey?: RpkSigningKey;
  /** Reverse-DNS application id for a native target, written into app.config.json. */
  appId?: string;
  appVersion?: string;
  /** Absent means 1. */
  androidVersionCode?: number;
  /** Android: also write the Google Play upload format (.aab) beside the .apk. */
  androidAppBundle?: boolean;
  /** Android: also carry the emulator's x86_64 libraries. */
  androidEmulatorAbi?: boolean;
  /** Android: deflate the .apk's native libraries (extracted at install). Absent means true. */
  androidCompressNativeLibs?: boolean;
  /** Absent or 'auto': the host chooses. */
  androidGraphics?: 'auto' | 'gles' | 'vulkan';
  /**
   * A project-supplied mini-game profile (`.esengine/platforms/<id>.mjs`). When present the mini-game pipeline runs
   * with it, whatever `platform` says. Loaded by the main process, where its emit hooks can be called.
   */
  miniGameProfile?: MiniGameExportProfile;
  /** Read by every target. Default landscape, the engine's 1920×1080 Canvas aspect. */
  orientation?: ScreenOrientation;
  onProgress?: OnExportProgress;
  /** Where emcc is, for `@compiled` systems. Absent: found from the environment or the repo's submodule. */
  emcc?: string | null;
  /**
   * Default `release`: `@compiled` systems compile, and a promise the subset cannot keep fails the build. `dev`
   * skips the step, so one project can be packaged both ways to prove the two frames agree.
   */
  aotMode?: BuildMode;
  /** Compile every system the subset takes, not only `@compiled` ones (default on). */
  compileAllSystems?: boolean;
  minify?: boolean;
  minifyScripts?: boolean;
  sourcemap?: boolean;
  /** Where the editor listens for this development build; with `minify` the export fails. */
  debugChannel?: DebugChannelConfig | null;
  /** Every packaged build writes the same slice of these (`packagedRuntimeFields`). */
  runtime?: RuntimeProjectConfig;
  /** Baked into game.config.json: the CDN root `remote`-group assets resolve against, and the update storage key. */
  hotUpdate?: { remoteRoot?: string; persistUpdateKey?: string };
  /** Recorded in the build's size history. */
  profile?: string;
  /** WeChat: ship the EmscriptenGLX engine. */
  miniGameGlx?: boolean;
  /** Web: pack small local assets into a few files (default on). */
  packAssets?: boolean;
  /** Signing key files the project names, checked against its repository. */
  secretFiles?: readonly string[];
  /** iOS: the prebuilt engine and app shell for the Xcode project. Absent exports content only. */
  iosSources?: IosProjectSources | null;
  /** Android: the installed runtime template, carrying every architecture it ships. Absent exports content only. */
  androidTemplate?: string | null;
  /**
   * Desktop: one app is assembled per installed template. Not filtered to the building machine's OS: assembly is
   * pure Node, and a Steam upload wants all of them.
   */
  desktopTemplates?: { os: DesktopOs; dir: string }[];
  /** Absent: standalone, which writes the app and nothing else. */
  desktopChannel?: DesktopPackaging['channel'];
  steam?: SteamPackaging;
  /**
   * 'package' assembles the APK (and the App Bundle when asked); 'project' writes an Android Studio project instead,
   * the only route for a game that adds an SDK of its own.
   */
  androidOutput?: 'package' | 'project';
  /**
   * The release identity a shipping build (`minify`) is signed with; otherwise the development key, which stores
   * refuse. Read only when needed, so a development build asks for no passphrase.
   */
  androidKey?: SigningKey | (() => SigningKey);
  /** Project-relative. Absent: the template's default. */
  appIcon?: string;
  /** The project's own package-size ceiling, replacing whatever limit the target declares. */
  sizeBudgetBytes?: number;
  splash?: ProjectPackaging['splash'];
}

/**
 * Exports the project for `platform` (default web). Every package is weighed here, the one point all targets pass
 * through, so the accounting cannot drift between pipelines and project-defined platforms get one too.
 */
export async function exportGame(opts: ExportGameOptions): Promise<ExportGameResult> {
  if (opts.cdnOutDir) await cdnDestination(opts, opts.cdnOutDir);
  let result = await attachSizeReport(await produceExport(opts), opts);
  if (opts.cdnOutDir && result.ok && (result.size?.remoteBytes ?? 0) > 0) {
    const target = await cdnDestination(opts, opts.cdnOutDir);
    await moveRemoteAssets(result.outDir, target);
    result = { ...result, remoteDir: target };
  }
  if (result.ok && result.platform === 'web' && opts.webChannel === 'youtube') {
    try {
      const checked = await checkYouTubeBundle(result.outDir, result.size?.initialBytes ?? 0);
      result = { ...result, ok: checked.errors.length === 0,
        errors: [...result.errors, ...checked.errors], warnings: [...result.warnings, ...checked.warnings] };
    } catch (error) {
      result = { ...result, ok: false, errors: [...result.errors, `YouTube bundle validation failed: ${String(error)}`] };
    }
  }
  const exposed = committableSecrets(opts.root, opts.secretFiles ?? []);
  return exposed.length > 0 ? { ...result, warnings: [...result.warnings, ...exposed] } : result;
}

async function cdnDestination(opts: ExportGameOptions, cdnOutDir: string): Promise<string> {
  if (opts.platform !== 'wechat') throw new Error('--cdn-out requires a WeChat export');
  const root = opts.hotUpdate?.remoteRoot ?? '';
  if (!URL.canParse(root) || !['http:', 'https:'].includes(new URL(root).protocol)) {
    throw new Error('--cdn-out requires an HTTP(S) packaging.remoteRoot');
  }
  const pack = realPathOf(path.resolve(opts.root, opts.outDir));
  const cdn = realPathOf(path.resolve(opts.root, cdnOutDir));
  const target = path.join(cdn, 'remote');
  if (containsPath(pack, cdn) || containsPath(target, pack)) {
    throw new Error('--cdn-out must keep its remote files outside the game package');
  }
  const existing = await lstat(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing) throw new Error(`--cdn-out target already exists: ${target}`);
  return target;
}

async function moveRemoteAssets(packageDir: string, target: string): Promise<void> {
  const source = path.join(realPathOf(packageDir), 'remote');
  if (!(await lstat(source)).isDirectory()) throw new Error(`Expected a remote assets directory at ${source}`);
  await mkdir(path.dirname(target), { recursive: true });
  await mkdir(target);
  try {
    for (const name of await readdir(source)) {
      await cp(path.join(source, name), path.join(target, name), { recursive: true, force: false, errorOnExist: true });
    }
  } catch (error) {
    await rm(target, { recursive: true, maxRetries: 10, retryDelay: 50 });
    throw error;
  }
  await rm(source, { recursive: true, maxRetries: 10, retryDelay: 50 });
}

/** Signing keys a commit of the project would publish: inside it, and tracked or not ignored. */
export function committableSecrets(root: string, files: readonly string[]): string[] {
  const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (files.length === 0 || git('rev-parse', '--is-inside-work-tree').stdout.trim() !== 'true') return [];
  const out: string[] = [];
  for (const file of files) {
    const abs = path.resolve(root, file);
    if (!isInsideRoot(root, abs) || !existsSync(abs)) continue;
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (git('ls-files', '--error-unmatch', '--', rel).status === 0) {
      out.push(`The signing key ${rel} is committed to the project's repository: anyone with the repository can sign as you. Move it out of the project and remove it from git history.`);
    } else if (git('check-ignore', '-q', '--', rel).status !== 0) {
      out.push(`The signing key ${rel} is in the project and not ignored, so the next commit of everything would publish it. Move it out of the project, or add it to .gitignore.`);
    }
  }
  return out;
}

/**
 * An ad network's cap as a `SizeBudget`. Project network profiles are written against `maxBytes` + `limitNote`, so
 * those names stay the network's contract and are translated here.
 */
function playableBudgets(profile: PlayableAdProfile | undefined): readonly SizeBudget[] {
  // The same fallback the playable pipeline picks, so the reported limit and the enforced one cannot drift apart.
  const resolved = profile ?? genericPlayableProfile;
  return [{ scope: 'deliverable', maxBytes: resolved.maxBytes, note: resolved.limitNote }];
}

/**
 * Weighs the payload against the limits in force. A failed export is not measured: a number next to an error reads
 * as if the build were fine.
 */
async function attachSizeReport(result: ExportGameResult, opts: ExportGameOptions): Promise<ExportGameResult> {
  if (!result.ok) return result;
  // Packages repackage content that is also there loose; the one a store or network takes is what the limit applies to.
  const desktopApps = result.appBundles ?? [];
  const packages = [result.apkFile, result.aabFile, result.zipFile, result.packageFile, ...desktopApps.map((a) => a.dir)]
    .filter((p): p is string => !!p);
  // Desktop makes one package per OS; the limit is judged on the one this machine could run, else the first.
  const desktopApp = desktopApps.find((a) => a.os === desktopTemplateFor(process.platform))
    ?? desktopApps[0];
  const deliverable = result.platform === 'playable'
    ? result.zipFile ?? path.join(result.outDir, 'index.html')
    : result.packageFile ?? result.apkFile ?? result.aabFile ?? desktopApp?.dir;
  try {
    const size = await measureBuild({
      root: result.outDir,
      platform: result.platform,
      profileBudgets: opts.miniGameProfile?.sizeBudgets
        ?? (result.platform === 'playable' ? playableBudgets(opts.playableAdProfile) : undefined),
      projectMaxBytes: opts.sizeBudgetBytes,
      deliverable,
      packages,
      subPackageRoots: result.subPackageRoots,
      separateCdn: Boolean(opts.cdnOutDir),
      inlineOf: result.inlineParts ? { file: 'index.html', parts: result.inlineParts } : undefined,
      splashBytes: result.splashBytes,
      inclusion: result.inclusion,
      packedFrom: result.packedFrom,
      // History lives with the project; the settings ride along so a compression change is not read as growth.
      history: {
        projectRoot: opts.root,
        settings: sizeSettingsOf({
          ...opts,
          ...(result.platform === 'wechat' ? { separateCdn: Boolean(opts.cdnOutDir) } : {}),
          compileAllSystems: compileTargetFor(result.platform) !== null
            ? compilesUnmarkedSystems(opts.aotMode, opts.compileAllSystems) : undefined,
        }),
      },
    });
    return { ...result, size, inclusion: undefined };
  } catch {
    return { ...result, inclusion: undefined };  // Measuring is reporting, never a reason to fail a build.
  }
}

async function produceExport(opts: ExportGameOptions): Promise<ExportGameResult> {
  const platform = opts.platform ?? 'web';
  const title = opts.title ?? 'Game';
  const orientation: ScreenOrientation = opts.orientation ?? 'landscape';
  const runtime = opts.runtime ?? DEFAULT_RUNTIME_CONFIG;
  const progress = opts.onProgress ?? (() => {});
  const debugChannel = packagedDebugChannel(opts);
  const scenes = await discoverProjectScenes(opts.root, opts.entryScene, opts.scenesDir, opts.excludeScenes, opts.previewScene);
  const entryScene = scenes[0].path;

  // These targets return before the common cook, so check their selected scenes before staging.
  const requireUnstreamedScenes = async (target: string, selected: typeof scenes): Promise<void> => {
    const streamed = await streamedScenes(opts.root, selected);
    if (streamed.length === 0) return;
    throw new Error(
      `${streamed.join(', ')} declares a streamed world, and ${target} cannot ship one: `
      + 'world cells are cooked for web, desktop, android and ios. Export one of those, '
      + 'or remove StreamedWorld to ship this target with the world loaded whole.',
    );
  };

  if (opts.miniGameProfile) {
    await requireUnstreamedScenes('a mini-game package', scenes);
    return await exportMiniGame(opts.miniGameProfile, {
      root: opts.root,
      entryScene,
      scenes,
      scriptsEntry: opts.scriptsEntry,
      sdkDir: opts.sdkDistDir,
      wasmDir: opts.wasmDir,
      engineWarning: opts.miniGameEngineWarning,
      engineGlx: opts.miniGameGlx,
      ident: opts.splash?.ident !== false,
      identMs: opts.splash?.identMs,
      loadingText: opts.splash?.loadingText,
      bootScript: await readBootScript(opts.root, opts.splash?.script),
      outDir: opts.outDir,
      hostsDir: opts.hostsDir,
      packagesDir: opts.packagesDir,
      title,
      appid: opts.miniGameAppid,
      appVersion: opts.appVersion,
      versionCode: opts.miniGameVersionCode,
      appIcon: opts.appIcon,
      releaseKey: opts.miniGameReleaseKey,
      features: opts.features,
      modulesByPlatform: opts.modulesByPlatform,
      orientation,
      runtime,
      minify: opts.minify,
      minifyScripts: opts.minifyScripts,
      compileAllSystems: opts.compileAllSystems,
      debugChannel: opts.debugChannel,
      hotUpdate: opts.hotUpdate,
      emcc: opts.emcc,
      aotMode: opts.aotMode,
      contentAddressed: opts.contentAddressed,
      compressTextures: opts.compressTextures,
      compressAudio: opts.compressAudio,
      atlasTextures: opts.atlasTextures,
      compressWasm: opts.compressWasm,
      engineSubpackage: opts.engineSubpackage,
      onProgress: opts.onProgress,
    });
  }

  // Mini-games have no import maps and their own module and asset model, so they take their own pipeline.
  const builtinMiniGame = BUILTIN_MINIGAME_PROFILES[platform];
  if (builtinMiniGame) {
    await requireUnstreamedScenes(`the ${builtinMiniGame.id} package`, scenes);
    return await exportMiniGame(builtinMiniGame, {
      root: opts.root,
      entryScene,
      scenes,
      scriptsEntry: opts.scriptsEntry,
      sdkDir: opts.sdkDistDir,
      wasmDir: opts.wasmDir,
      engineWarning: opts.miniGameEngineWarning,
      engineGlx: opts.miniGameGlx,
      ident: opts.splash?.ident !== false,
      identMs: opts.splash?.identMs,
      loadingText: opts.splash?.loadingText,
      bootScript: await readBootScript(opts.root, opts.splash?.script),
      outDir: opts.outDir,
      hostsDir: opts.hostsDir,
      packagesDir: opts.packagesDir,
      title,
      appid: opts.miniGameAppid,
      appVersion: opts.appVersion,
      versionCode: opts.miniGameVersionCode,
      appIcon: opts.appIcon,
      releaseKey: opts.miniGameReleaseKey,
      features: opts.features,
      modulesByPlatform: opts.modulesByPlatform,
      orientation,
      runtime,
      minify: opts.minify,
      minifyScripts: opts.minifyScripts,
      compileAllSystems: opts.compileAllSystems,
      debugChannel: opts.debugChannel,
      hotUpdate: opts.hotUpdate,
      emcc: opts.emcc,
      aotMode: opts.aotMode,
      contentAddressed: opts.contentAddressed,
      compressTextures: opts.compressTextures,
      compressAudio: opts.compressAudio,
      atlasTextures: opts.atlasTextures,
      compressWasm: opts.compressWasm,
      engineSubpackage: opts.engineSubpackage,
      onProgress: opts.onProgress,
    });
  }

  if (platform === 'playable') {
    const playableScenes: typeof scenes = opts.playableScenes === 'all' ? scenes : [scenes[0]];
    await requireUnstreamedScenes('a playable ad (one inlined file)', playableScenes);
    return await exportPlayable({
      root: opts.root,
      scenes: playableScenes,
      scriptsEntry: opts.scriptsEntry,
      hostsDir: opts.hostsDir,
      packagesDir: opts.packagesDir,
      sdkDir: opts.sdkDistDir,
      wasmDir: opts.wasmDir,
      outDir: opts.outDir,
      title,
      orientation,
      minify: opts.minify,
      minifyScripts: opts.minifyScripts,
      resizeTextures: opts.compressTextures,
      compressAudio: opts.compressAudio,
      atlasTextures: opts.atlasTextures,
      webpImages: opts.webpImages,
      sizeBudgetBytes: opts.sizeBudgetBytes,
      features: opts.features,
      modulesByPlatform: opts.modulesByPlatform,
      runtime,
      adProfile: opts.playableAdProfile,
      ready: opts.playableReady,
      ident: opts.splash?.ident !== false,
      identMs: opts.splash?.identMs,
      fadeMs: opts.splash?.fadeMs,
      textColor: opts.splash?.textColor,
      loadingText: opts.splash?.loadingText,
      bootScript: await readBootScript(opts.root, opts.splash?.script),
      onProgress: opts.onProgress,
    });
  }

  // Past here is the web, desktop and native pipeline. Any other id without a profile is a typo or an unloaded
  // project platform, and packaging it as a web game would hand back the wrong package.
  if (!(BUILTIN_PLATFORMS as readonly string[]).includes(platform)) {
    throw new Error(
      `"${platform}" is not a platform this export knows: the built-ins are ${BUILTIN_PLATFORMS.join(', ')},`
      + ' and a project platform arrives with its profile (loadProjectPlatform).',
    );
  }

  // path.resolve, not isAbsolute-or-join: on Windows `/Users/me/out` is absolute but names no drive, and fs and
  // esbuild each anchored it somewhere else, splitting the package silently. resolve() gives every consumer one
  // fully-qualified path and anchors a relative one at the project.
  const absOut = path.resolve(opts.root, opts.outDir);
  const payloadDir = absOut;
  // A native app carries the runtime in its binary, so its export is content only: no host page, no SDK/wasm tree,
  // and project scripts as a plain script the host evals. iOS and Android write the same payload.
  const nativeContent = isNativePlatform(platform);
  const warnings: string[] = [];
  const errors: string[] = [];
  let xcodeProject: string | undefined;
  let appId: string | undefined;
  let androidProject: string | undefined;
  let apkFile: string | undefined;
  let spineRuntimes: readonly SpineRuntimeDecision[] | undefined;
  let aabFile: string | undefined;
  let appBundles: { os: DesktopOs; dir: string }[] = [];
  let steamChecklist: string | undefined;
  await mkdir(payloadDir, { recursive: true });
  const previousAssets = await exportedAssetFiles(payloadDir);
  // One answer for the whole package: the bundles esbuild writes and the SDK tree copied beside them.
  const sourceMaps = opts.sourcemap ?? false;
  if (!sourceMaps) {
    for (const name of ['game.js.map', 'scripts.js.map', 'scripts.mjs.map']) {
      await rm(path.join(payloadDir, name), { force: true });
    }
  }
  // Scripts bundle before systems compile, so a build that may compile appends the module-state accessors whatever
  // it ends up compiling. The trig rewrite is every build's, so a game computes alike in every package.
  const sharesModuleState = compileTargetFor(platform) !== null && (opts.aotMode ?? 'release') !== 'dev';
  const stateful = [projectSourcesPlugin(opts.root, { moduleState: sharesModuleState })];
  const common: BuildOptions = {
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2020',
    external: ESENGINE_EXTERNAL,
    plugins: [...stateful, officialPackagesPlugin(opts.packagesDir)],
    minify: minifiesScripts(opts),
    sourcemap: sourceMaps,
    write: true,
    logLevel: 'silent',
    // Says which bare specifiers were left external: a package installs the subpaths its scripts import.
    metafile: true,
  };

  progress({ phase: 'Cooking assets' });
  // Native and WeChat play video only through the pl_mpeg path, so they need MPEG-1 `.esv`; browser targets
  // decode the source container directly.
  const transcodeVideo = isNativePlatform(platform) || platform === 'wechat';
  // Project-supplied modules (.esengine/modules/<id>/): their ids ride game.config.json, so the runtime acquires
  // them like the engine's own.
  const projectModules = await loadProjectModules(opts.root, platform);
  const { index: assetIndex } = await scanAssetDatabase(opts.root, { write: false, adopt: false });
  const cook = await cookAssets(opts.root, { assetIndex, entryScenes: scenes.map((s) => s.path), outDir: payloadDir, contentAddressed: opts.contentAddressed ?? true, compressTextures: opts.compressTextures, compressAudio: opts.compressAudio, atlasTextures: opts.atlasTextures, transcodeVideo, platform, modelRecipes: platform === 'web', textureDecoderBytes: textureDecoderBytes(opts.wasmDir),
    analyzeContent: !nativeContent || targetGaps(platform).length > 0,
    // A web game fetches each file as it is needed, so a texture streamed small need not be downloaded whole until it grows.
    streamTails: platform === 'web' });
  warnings.push(...cook.warnings);
  // An error, not a warning: the scene still references the asset and the runtime 404s at boot.
  for (const f of cook.failed) errors.push(`asset not packaged — ${f}`);
  warnings.push(...subsystemGapWarnings(platform, cook.subsystemUsage));
  progress({ phase: 'Cooking assets', detail: `${cook.included.length} reachable` });

  // Read before the flat manifest is dropped: a texture compressed to KTX2 or a video transcoded to .esv is only
  // nameable here, and the side-module scan needs them.
  let cookEntries: CookManifest['entries'] = [];
  try {
    cookEntries = (JSON.parse(
      await readFile(path.join(payloadDir, 'assets.manifest.json'), 'utf8'),
    ) as CookManifest).entries;
  } catch (err) {
    errors.push(`cook manifest: ${err instanceof Error ? err.message : String(err)}`);
  }

  /** Web: the SDK is bundled with the host and the scripts, not copied beside them. */
  const bundleEngine = platform === 'web' && opts.bundleEngine !== false
    && process.env.ESTELLA_WEB_BUNDLE_ENGINE !== '0'
    && existsSync(path.join(opts.sdkDistDir, FULL_ENTRY_FILE));
  /** Null when this build has no project code. */
  let scriptsFile: string | null = null;
  const scriptImports = new Set<string>();

  const hotUpdate = await packagedHotUpdate(opts.root, opts.hotUpdate);
  // A web build pays a request per asset. An updatable one keeps its files: Assets.applyUpdate refuses packed ones.
  if (platform === 'web' && !hotUpdate && opts.packAssets !== false) {
    const packed = await packAssets(payloadDir);
    if (packed.assets > 0) {
      progress({ phase: 'Packing assets', detail: `${packed.assets} in ${packed.packs} pack(s)` });
    }
  }
  await writeFile(path.join(payloadDir, 'asset-manifest.json'), await buildAddressableManifest(payloadDir));
  if (cook.failed.length === 0) await pruneExportedAssets(payloadDir, opts.root, previousAssets);
  // A streamed scene is cut once its assets are staged and its references resolvable. The entry scene left behind
  // is the persistent world; the places arrive by residency.
  progress({ phase: 'Cutting worlds' });
  const world = await cookWorlds(opts.root, payloadDir, scenes, { sdkDir: opts.sdkDistDir, packagesDir: opts.packagesDir, assetIndex });
  warnings.push(...world.warnings);
  for (const far of world.farProxies) {
    progress({ phase: 'Cutting worlds', detail: `${far.scene}: far proxies for ${far.cells} cell(s), `
      + `${far.trianglesBefore} -> ${far.trianglesAfter} triangles` });
  }
  // The flat manifest is a build-time intermediate; every runtime reads only the addressable one.
  await rm(path.join(payloadDir, 'assets.manifest.json'), { force: true });

  // Decided once for every target: the web's side modules and Android's Spine libraries, with the project's
  // per-module choices applied. An exclusion the content contradicts fails the export.
  const choices = moduleChoices(opts.features, opts.modulesByPlatform?.[platform]);
  const sidePlan = await planSideModules({
    physicsUsage: cook.physicsUsage, cookEntries,
    stagedDir: payloadDir,
    forced: forcedSideModules(choices),
    physics3dBackend: opts.features?.physics?.backend3d,
    choices,
  });
  for (const r of sidePlan.spine.refused) errors.push(spineRefusalMessage(r));
  spineRuntimes = sidePlan.spine.decisions;
  /** The Spine runtimes a native package carries, with the skeletons each reads; Android packs one library per entry. */
  const nativeSpine = new Map(sidePlan.spine.versions.map((v) => [v, sidePlan.skeletons.get(v) ?? []]));
  const sideModuleIds = !nativeContent && existsSync(opts.wasmDir) ? sidePlan.ids : [];
  /** Set on the browser path once the project's own imports are known. */
  let plan: EngineInstallPlan = { lean: false, subpaths: [], refused: [] };
  try {
    const { build } = await loadEsbuild();
    // Project scripts bundle before the host: what they import is evidence for the install plan.
    const scriptsAbs = opts.scriptsEntry ? path.join(opts.root, opts.scriptsEntry) : null;
    if (scriptsAbs && existsSync(scriptsAbs)) {
      scriptsFile = nativeContent ? 'scripts.js' : 'scripts.mjs';
      progress({ phase: 'Bundling project scripts' });
      const proj = nativeContent
        ? await build({
          ...common, format: 'iife', external: [],
          plugins: [...stateful, esengineGlobalPlugin(), officialPackagesPlugin(opts.packagesDir)],
          entryPoints: [scriptsAbs], outfile: path.join(payloadDir, 'scripts.js'),
        })
        // Bundling the engine in rebuilds this below, once the plan is known; this pass is only evidence.
        : await build({ ...common, entryPoints: [scriptsAbs], outfile: path.join(payloadDir, 'scripts.mjs'), write: !bundleEngine });
      errors.push(...explainBundleErrors(proj.errors));
      for (const spec of externalEngineImports(proj.metafile)) scriptImports.add(spec);
    }
    if (!nativeContent) {
      const usedSubsystems = cook.subsystemUsage;
      // A script can add an Animator to a world no scene mentioned, and the name is exported from `esengine` itself.
      const needsSkeletal = !usedSubsystems.has('skeletalAnimation') && await scriptsMentionSkeletal(opts.root, opts.scriptsEntry);
      plan = engineInstalls({
        subsystems: needsSkeletal ? [...usedSubsystems.keys(), 'skeletalAnimation'] : usedSubsystems.keys(),
        assetPaths: cook.includedPaths,
        sideModuleIds,
        scriptImports,
        choices,
        debugChannel: !!debugChannel,
      });
      errors.push(...plan.refused.map(engineModuleRefusalMessage));
      progress({ phase: 'Bundling game host' });
      // A subsystem is installed by something importing it, and on a lean entry nothing else does.
      const hostEntry = runtimeHostEntry(opts.hostsDir, 'gameHost');
      const hostContents = plan.subpaths.map((m) => `import ${JSON.stringify(m)};\n`).join('')
        + `import ${JSON.stringify(hostEntry)};\n`;
      const define = { ...common.define, __ESTELLA_LAN_PREVIEW__: opts.developmentPreview ? 'true' : 'false' };
      if (bundleEngine) {
        // One graph: host and scripts share one SDK instance, and what neither reaches is not shipped.
        const entryId = 'estella:game-entry';
        const leanEntry = plan.lean && existsSync(path.join(opts.sdkDistDir, LEAN_ENTRY_FILE));
        await rm(path.join(payloadDir, 'chunks'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        await rm(path.join(payloadDir, 'scripts.mjs'), { force: true });
        const bundled = await build({
          ...common,
          define,
          external: [],
          alias: esengineAlias(opts.sdkDistDir, leanEntry ? LEAN_ENTRY_FILE : FULL_ENTRY_FILE),
          splitting: true,
          outdir: payloadDir,
          entryNames: '[name]',
          chunkNames: 'chunks/[name]-[hash]',
          entryPoints: [{ in: entryId, out: 'game' }, ...(scriptsFile && scriptsAbs ? [{ in: scriptsAbs, out: 'scripts' }] : [])],
          // A build that did not ask for WebGPU never draws through it, so its shaders go without their WGSL twins.
          plugins: [
            ...(drawsOnlyThroughGL('web', opts.features?.rendering?.backend) ? [glOnlyShadersPlugin(opts.sdkDistDir)] : []),
            ...(common.plugins ?? []), {
            name: 'estella-game-entry',
            setup(b) {
              b.onResolve({ filter: /^estella:game-entry$/ }, () => ({ path: entryId, namespace: 'estella-entry' }));
              b.onLoad({ filter: /.*/, namespace: 'estella-entry' }, () => ({
                contents: hostContents, resolveDir: path.dirname(hostEntry), loader: 'js',
              }));
            },
          }],
        });
        errors.push(...explainBundleErrors(bundled.errors));
        if (scriptsFile) scriptsFile = 'scripts.js';
      } else {
        const host = await build({
          ...common,
          define,
          stdin: {
            contents: hostContents,
            resolveDir: path.dirname(hostEntry),
            loader: 'js',
            sourcefile: 'game-entry.js',
          },
          outfile: path.join(payloadDir, 'game.js'),
        });
        errors.push(...explainBundleErrors(host.errors));
      }
    }

  } catch (err) {
    const e = err as { errors?: BundleMessage[]; message?: string };
    errors.push(...(e.errors ? explainBundleErrors(e.errors) : [String(e.message ?? err)]));
    return { ok: false, platform, outDir: absOut, included: cook.included.length, warnings, errors };
  }

  /** The desktop OSes this export assembles that this machine cannot compile a module for. */
  function foreignDesktopOses(templates: { os: DesktopOs }[] | undefined): DesktopOs[] {
    const here = desktopTemplateFor(process.platform);
    return (templates ?? []).map((t) => t.os).filter((os) => os !== here);
  }

  // The target comes from `compileTargetFor`, which the build dialog also asks before an export starts.
  let contentSystems: BuildCompiledResult | undefined;
  let androidAot: PackagedGameConfig['aot'];
  /** iOS: the C the Xcode project compiles into the app. */
  let linkedSystems: { files: Record<string, string>; flags: readonly string[] } | undefined;
  let linkedAot: PackagedGameConfig['aot'];
  /** Android: each packaged ABI's build of the compiled systems, for lib/<abi>/ of the package. */
  let androidAotLibs: Record<string, string[]> | undefined;
  const aotTarget = compileTargetFor(platform);
  const threadedWeb = platform === 'web' && runtime.threadedRendering === true;
  const foreignOs = aotTarget === 'native' && platform === 'desktop' ? foreignDesktopOses(opts.desktopTemplates) : [];
  // Cross-compiled once per ABI the template carries; with no template there is nothing to package them into.
  const androidCompilers = platform === 'android' && opts.androidTemplate
    ? androidAotCompilers(packageAbis(opts.androidTemplate, { emulator: opts.androidEmulatorAbi === true }))
    : null;
  if (androidCompilers && androidCompilers.skipped.length > 0) {
    warnings.push(`Compiled systems run interpreted on ${androidCompilers.skipped.join(', ')}: a compiled module is `
      + 'built for 64-bit ABIs, whose address width the engine handshake checks.');
  }
  if (aotTarget !== null && foreignOs.length > 0) {
    // A package compiled for only some of its apps is worse than a uniform one, so nothing is compiled.
    warnings.push('Compiled systems were left out: this build also assembles '
      + `${foreignOs.join(' and ')}, and a compiled system is machine code for one machine. `
      + `Export on the machine you are targeting, or install only its runtime template.`);
  } else if (aotTarget !== null) {
    // Unlike the editor's preview, a `@compiled` promise the subset cannot keep fails the build rather than
    // falling back to the interpreter.
    const built = await buildCompiledSystems(opts.root, {
      mode: opts.aotMode ?? 'release',
      compileAll: opts.compileAllSystems,
      target: aotTarget,
      includeSharedMemory: threadedWeb,
      cc: aotTarget === 'native' ? (platform === 'android' ? null : findHostCC())
        : aotTarget === 'linked' ? null : resolveEmcc(opts.emcc),
      ...(platform === 'android' ? {
        outputs: (androidCompilers?.compilers ?? []).map((c) => ({ id: c.abi, cc: c.cc, flags: c.flags, module: ANDROID_AOT_LIBRARY })),
        missing: androidCompilers?.missing
          ?? 'there is no Android NDK — install one (Android Studio, SDK Manager) or set ANDROID_NDK_HOME',
      } : {}),
    });
    if (!built.ok) {
      errors.push(...built.errors);
      return { ok: false, platform, outDir: absOut, included: cook.included.length, warnings, errors };
    }
    warnings.push(...built.warnings ?? []);
    if (platform === 'android' && built.modules && built.manifest) {
      progress({ phase: 'Compiling systems', detail: `${built.manifest.systems.length} system(s) for ${Object.keys(built.modules).join(', ')}` });
      // Not content: each ABI's library goes in lib/<abi>/, where the system linker finds it by its bare name.
      androidAotLibs = Object.fromEntries(Object.entries(built.modules).map(([abi, file]) => [abi, [file]]));
      androidAot = { module: ANDROID_AOT_LIBRARY, manifest: built.manifest };
    } else if (aotTarget === 'linked' && built.sources && built.manifest) {
      // Only with a project to compile them into: an app without the linked module would refuse it at every launch.
      if (opts.iosSources) {
        progress({ phase: 'Compiling systems', detail: `${built.manifest.systems.length} system(s), compiled by Xcode` });
        linkedSystems = built.sources;
        linkedAot = { module: LINKED_AOT_MODULE, manifest: built.manifest };
      }
    } else if (built.modulePath && built.manifest) {
      progress({ phase: 'Compiling systems', detail: `${built.manifest.systems.length} system(s)` });
      contentSystems = built;
    }
  }
  const contentAot = await stageCompiledSystems(payloadDir, contentSystems);
  const aot = androidAot ?? linkedAot ?? contentAot;

  // What ships is derived from this package's import map; a missing tree fails the export rather than degrading it.
  let engineMap = FULL_IMPORT_MAP;
  if (!nativeContent) {
    // A dist without the lean entry (older build, test fixture) falls back to the whole entry.
    const hasLean = existsSync(path.join(opts.sdkDistDir, LEAN_ENTRY_FILE));
    engineMap = plan.lean && hasLean
      ? engineImportMap(LEAN_ENTRY_FILE, plan.subpaths)
      : engineImportMap(FULL_ENTRY_FILE, Object.keys(ESENGINE_SUBPATHS));

    progress({ phase: 'Copying SDK + runtime' });
    if (bundleEngine) {
      // The SDK is inside game.js and its chunks; a tree left by an earlier export is dead weight.
      engineMap = NO_IMPORT_MAP;
      await rm(path.join(payloadDir, 'sdk'), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } else if (existsSync(opts.sdkDistDir)) {
      const sdkOut = await resetRuntimeTree(payloadDir, 'sdk', [opts.sdkDistDir, opts.wasmDir]);
      await cp(opts.sdkDistDir, sdkOut, {
        recursive: true, filter: shipsToBrowser(sourceMaps, opts.sdkDistDir, engineMap.entries),
      });
      if (!sourceMaps) await dropSourceMapRefs(path.join(payloadDir, 'sdk'));
    } else errors.push(`sdk dist not found: ${opts.sdkDistDir}`);
    if (existsSync(opts.wasmDir)) {
      const { files, unknown } = sideModuleFiles(sideModuleIds);
      for (const id of unknown) errors.push(`internal: no artifact mapping for side module "${id}"`);
      for (const { id, file } of files) {
        if (!existsSync(path.join(opts.wasmDir, `${file}.js`))) {
          errors.push(`content needs "${id}" but ${file}.js is not in ${opts.wasmDir} — build the target that produces it (build-tools/build.config.js maps artifacts to targets) and re-export.`);
        }
      }
      const wasmOut = await resetRuntimeTree(payloadDir, 'wasm', [opts.sdkDistDir, opts.wasmDir]);
      const ships = shipsSideModule(files.map((f) => f.file));
      if (threadedWeb && ['js', 'wasm'].some(ext => !existsSync(path.join(opts.wasmDir, `esengine-threaded.${ext}`)))) {
        errors.push('Threaded rendering needs the web-threaded runtime. Build it with node build-tools/cli.js build -t web-threaded.');
      }
      await cp(opts.wasmDir, wasmOut, {
        recursive: true, filter: src => ships(src) && (threadedWeb || !path.basename(src).startsWith('esengine-threaded.')),
      });
      // The plain-JavaScript engine is only for a web page in a browser without WebAssembly.
      if (platform !== 'web' || opts.webEngineJs !== true) {
        await rm(path.join(wasmOut, ENGINE_JS_FILE), { force: true });
      }
    } else errors.push(`wasm runtime dir not found: ${opts.wasmDir}`);
  }

  // Outside the branch above because a native target must still be told its modules cannot ship there.
  warnings.push(...await stageProjectModules(projectModules, path.join(payloadDir, 'wasm'), platform));

  let splashBytes: number | undefined;
  if (!nativeContent) {
    progress({ phase: 'Writing host page' });
    // A development preview is reloaded on every save and carries no start screen; a shipped page carries its own.
    const authored = await splashLook(opts.root, opts.splash, warnings);
    const script = opts.developmentPreview ? undefined : await readBootScript(opts.root, opts.splash?.script);
    const boot = script === undefined ? undefined : webBootScript(script);
    if (boot !== undefined) await writeFile(path.join(payloadDir, 'boot.js'), boot);
    const look: SplashLook = opts.developmentPreview
      ? { shown: false, engineMark: false }
      : boot !== undefined
        ? { shown: false, engineMark: false, own: '<script src="./boot.js"></script>' }
        : { ...authored, engineMark: opts.splash?.ident !== false };
    splashBytes = boot !== undefined ? Buffer.byteLength(boot)
      : look.shown === false ? 0 : Buffer.byteLength(splashCss(look.background ?? PAGE_BACKGROUND, look.engineMark !== false, look) + splashHtml(title, look));
    await writeFile(
      path.join(payloadDir, 'index.html'),
      indexHtml(title, engineMap, look, platform === 'web' ? orientation : undefined, debugChannel, platform === 'web' ? opts.webChannel : undefined, platform === 'web' ? (opts.developmentPreview ? [...PREVIEW_CONNECT, ...(opts.webConnect ?? [])] : opts.webConnect) : undefined, opts.serverUrl, platform === 'web' && opts.webRotateHint === true),
    );
  }
  let modelBakes: PackagedGameConfig['modelBakes'];
  if (cook.modelBakes && platform === 'web') {
    progress({ phase: 'Bundling the model baker' });
    await (await loadEsbuild()).build({
      ...common,
      entryPoints: [runtimeHostEntry(opts.hostsDir, 'modelBakeWorker')],
      format: 'iife',
      external: ['manifold-3d/manifold'],
      plugins: [...(common.plugins ?? []), {
        name: 'engine-unused',
        setup(b) { b.onResolve({ filter: /^esengine$/ }, () => ({ path: path.join(opts.sdkDistDir, FULL_ENTRY_FILE), sideEffects: false })); },
      }],
      outfile: path.join(payloadDir, MODEL_BAKE_WORKER_FILE),
      minify: true,
      sourcemap: false,
      metafile: false,
    });
    modelBakes = { recipes: cook.modelBakes, worker: MODEL_BAKE_WORKER_FILE };
  }
  const gameConfig: PackagedGameConfig = {
    entryScene, scenes,
    ...(platform === 'web' && opts.webChannel ? { webChannel: opts.webChannel } : {}),
    ...(platform === 'web' && opts.webChannel === 'crazygames' && opts.leaderboardEncryptionKey
      ? { leaderboardEncryptionKey: opts.leaderboardEncryptionKey } : {}),
    ...(scriptsFile ? { scripts: scriptsFile } : {}),
    // Read by the native host before any script runs, so it rides the packaged config rather than a script option.
    ...(platform === 'android' && (opts.androidGraphics === 'gles' || opts.androidGraphics === 'vulkan')
      ? { nativeGraphics: opts.androidGraphics === 'gles' ? 'gles' as const : 'webgpu' as const } : {}),
    ...packagedRuntimeFields(withAudioLoadTypes(forTargetModules(runtime, choices), cook.audioLoadTypes, cook.audioEncoded), platform),
    ...(hotUpdate ? { hotUpdate } : {}),
    ...(sideModuleDeclarations(projectModules, platform).length > 0
      ? { sideModules: sideModuleDeclarations(projectModules, platform) } : {}),
    ...(aot ? { aot } : {}),
    ...(world.worlds.length > 0 ? { worlds: world.worlds } : {}),
    ...(debugChannel ? { debugChannel } : {}),
    ...(modelBakes ? { modelBakes } : {}),
    ...(existsSync(path.join(payloadDir, 'wasm', 'esengine.wasm'))
      ? { engineBytes: statSync(path.join(payloadDir, 'wasm', 'esengine.wasm')).size } : {}),
    ...(existsSync(path.join(payloadDir, 'wasm', ENGINE_JS_FILE)) ? { engineJs: true } : {}),
  };
  await writeFile(path.join(payloadDir, 'game.config.json'), JSON.stringify(gameConfig, null, 2) + '\n');

  // The app's identity is deliberately not in game.config.json: the runtime never reads it.
  if (nativeContent) {
    const appConfig: NativeAppConfig = {
      id: opts.appId ?? 'com.estella.game',
      name: (platform === 'desktop' && opts.desktopProductName) || title,
      version: opts.appVersion ?? '1.0',
      versionCode: opts.androidVersionCode ?? 1,
      orientation,
      allowHttp: !opts.minify,
    };
    await writeFile(path.join(payloadDir, 'app.config.json'), JSON.stringify(appConfig, null, 2) + '\n');
    appId = appConfig.id;
    const http = cleartextWarning(platform, !!opts.minify, hotUpdate?.remoteRoot);
    if (http) warnings.push(http);

    // A missing icon file is a warning: the package is still correct, with the default mark.
    let icon: Buffer | undefined;
    if (opts.appIcon) {
      const file = path.join(opts.root, opts.appIcon);
      if (existsSync(file)) icon = await readFile(file);
      else warnings.push(`The app icon ${opts.appIcon} does not exist — packaged with Estella's default.`);
    }

    // Apps are assembled here from the installed runtime template; without one the content still exports, and says so.
    if (platform === 'ios') {
      progress({ phase: 'Writing Xcode project' });
      const sources = opts.iosSources ?? null;
      const spineProblem = sources ? nativeSpineMismatch(nativeSpine, path.dirname(sources.xcframework), 'ios') : null;
      if (spineProblem) warnings.push(spineProblem);
      if (sources) {
        const projectDir = await emitIosXcodeProject(absOut, appConfig, sources, undefined, icon, linkedSystems);
        xcodeProject = projectDir;
      } else {
        warnings.push('No iOS runtime template is installed for this editor version, so no Xcode '
          + 'project was written — the content is here. Install one from the iOS row in Package '
          + 'Project, then export again.');
      }
    }

    if (platform === 'desktop') {
      // One app per installed template, whatever OS builds: the assembler is pure Node, so a Steam upload can carry
      // every OS from one machine.
      const templates = opts.desktopTemplates ?? [];
      let steamLibrary = false;
      if (templates.length === 0) {
        warnings.push('No desktop runtime template is installed for this editor version, so no app '
          + 'was assembled — the content is here. Install one from the Desktop row in Package '
          + 'Project, then export again.');
      }
      for (const { os, dir } of templates) {
        const spineProblem = nativeSpineMismatch(nativeSpine, dir, os);
        if (spineProblem) warnings.push(spineProblem);
        progress({ phase: `Assembling the ${os} app` });
        const built = await assembleDesktopApp({
          platform: os, templateDir: dir, contentDir: absOut, outDir: absOut, app: appConfig,
          iconPng: opts.appIcon ? path.join(opts.root, opts.appIcon) : undefined,
          steamSdkDir: opts.steam?.sdkPath,
          warn: (m: string) => warnings.push(m),
        });
        appBundles.push({ os, dir: built.dir });
        steamLibrary ||= built.steamLibrary !== null;
        // Without the library the game runs and every unlock silently reaches nobody.
        if (opts.desktopChannel === 'steam' && !built.steamLibrary) {
          warnings.push(`The ${os} build carries no Steam library, so it reaches no store: `
            + 'achievements are recorded locally and nothing else. Point Project Settings → '
            + 'Packaging → Steamworks SDK at your own SDK download.');
        }
      }
      if (opts.desktopChannel === 'steam' && appBundles.length > 0) {
        const appId = opts.steam?.appId;
        if (!appId) {
          warnings.push('The Steam channel is selected but no App ID is set (Project Settings → '
            + 'Packaging → Desktop), so no depot scripts were written — scripts built around a '
            + 'guessed id would name someone else\'s game.');
        } else {
          progress({ phase: 'Writing the Steam build scripts' });
          // Only assembled apps get a depot: an OS whose app is absent would upload an empty depot and report success.
          const emitted = await emitSteamBuild({
            outDir: absOut,
            appId,
            appName: appConfig.name,
            description: opts.steam?.description,
            achievements: opts.runtime?.achievements,
            steamLibrary,
            depots: appBundles.map(({ os }) => ({
              os, depotId: opts.steam?.depots?.[os] ?? defaultDepotId(appId, os),
            })),
          });
          steamChecklist = emitted.checklist;
        }
      }
    }

    if (platform === 'android') {
      const template = opts.androidTemplate ?? null;
      const wantsProject = opts.androidOutput === 'project';
      // Optional host libraries (PhysX when picked, one per Spine release the skeletons use) go beside the compiled
      // systems in lib/<abi>/, where the host dlopens them.
      let extraLibs = androidAotLibs;
      if (template && nativeSpine.size > 0) {
        const spine = androidSpineLibs(template, packageAbis(template, { emulator: opts.androidEmulatorAbi === true }),
          nativeSpine.keys());
        extraLibs = { ...(extraLibs ?? {}) };
        for (const [abi, files] of Object.entries(spine)) extraLibs[abi] = [...(extraLibs[abi] ?? []), ...files];
      }
      if (template && opts.features?.physics?.backend3d === 'physx') {
        const physx = androidPhysXLibs(template, packageAbis(template, { emulator: opts.androidEmulatorAbi === true }));
        if (physx) {
          extraLibs = { ...(extraLibs ?? {}) };
          for (const [abi, files] of Object.entries(physx)) extraLibs[abi] = [...(extraLibs[abi] ?? []), ...files];
        } else {
          warnings.push('This project’s 3D solver is PhysX, and the installed Android runtime template carries no '
            + 'PhysX library: the app runs on Jolt. Install a template built with PhysX, then export again.');
        }
      }
      const spineProblem = template ? nativeSpineMismatch(nativeSpine, template, 'android') : null;
      if (spineProblem) warnings.push(spineProblem);
      if (!template) {
        warnings.push(`No Android runtime template is installed for this editor version, so no ${
          wantsProject ? 'project was written' : 'APK was assembled'} — the content is here. `
          + 'Install one from the Android row in Package Project, then export again.');
      } else if (wantsProject) {
        progress({ phase: 'Writing Android Studio project' });
        androidProject = await emitAndroidGradleProject(
          absOut, appConfig, { ...androidTemplateSources(template), ...(extraLibs ? { extraLibs } : {}) }, icon);
      } else {
        progress({ phase: 'Assembling the APK' });
        const release = opts.minify && opts.androidKey
          ? (typeof opts.androidKey === 'function' ? opts.androidKey() : opts.androidKey) : null;
        const key = release ?? debugSigningKey();
        if (opts.minify && !opts.androidKey) {
          warnings.push('This shipping APK is signed with the development key, which Google Play refuses: '
            + 'set a release key under Project Settings → Android → Signing.');
        }
        const assembly = {
          templateDir: template, contentDir: absOut, app: appConfig, key, icon,
          emulatorAbi: opts.androidEmulatorAbi === true,
          compressNativeLibs: opts.androidCompressNativeLibs !== false,
          ...(extraLibs ? { extraLibs } : {}),
        };
        apkFile = path.join(absOut, apkFileName(appConfig.id));
        await writeFile(apkFile, assembleApk(assembly));
        if (opts.androidAppBundle) {
          progress({ phase: 'Assembling the App Bundle' });
          aabFile = path.join(absOut, aabFileName(appConfig.id));
          await writeFile(aabFile, assembleAab(assembly));
        }
      }
    }
  }

  return {
    ok: errors.length === 0, platform, outDir: absOut, included: cook.included.length,
    inclusion: cook.inclusion,
    warnings, errors, ...(appId ? { appId } : {}), ...(xcodeProject ? { xcodeProject } : {}), ...(androidProject ? { androidProject } : {}),
    ...(apkFile ? { apkFile } : {}), ...(aabFile ? { aabFile } : {}),
    ...(appBundles.length > 0 ? { appBundles } : {}),
    ...(steamChecklist ? { steamChecklist } : {}),
    ...(splashBytes !== undefined ? { splashBytes } : {}),
    ...(spineRuntimes ? { spineRuntimes } : {}),
  };
}
