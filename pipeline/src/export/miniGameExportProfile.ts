// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    miniGameExportProfile.ts
 * @brief   Per-vendor mini-game export profiles: data plus config/entry emitters for the shared pipeline.
 */
import { QUICKGAME_MODULE_BUILD_TARGET } from '../bundle/sideModuleScan';
import { hasMiniGameFeature } from '../project/miniGameFeatures';
import type { RuntimeHost } from '../bundle/runtimeHosts';
import type { SizeBudget } from '../project/sizeBudget';
import { packRpk, type RpkSigningKey } from './rpk';
import { RPK_DEBUG_KEY } from './rpkDebugKey';
import { QUICKGAME_DEFAULT_ICON } from './quickgameDefaultIcon';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Open on purpose: the pipeline never branches on the id, so a vendor the editor
 * does not ship exports through its own profile. Mirrors the SDK's `MiniGameVendor`
 * (sdk/src/platform/minigame/api.ts).
 */
export type MiniGameVendor = 'wechat' | 'douyin' | 'kuaishou' | 'bilibili' | 'quickgame' | 'alipay' | 'huawei' | 'openpaas' | (string & {});

/** Vendor-neutral facts handed to the config emitter. */
export interface MiniGameConfigContext {
    title: string;
    appid: string;
    version: string;
    /** The build ordinal a host compares to tell a newer package from an older one. */
    versionCode: number;
    /** packaging.icon, or null when the project has none. */
    icon: Uint8Array | null;
    orientation: 'portrait' | 'landscape';
    /** Lazy groups present in the cook, as vendor subpackage roots. */
    subPackages: ReadonlyArray<{ name: string; root: string }>;
    /** Custom suffixes the cook staged that need an explicit packer include rule. */
    includeSuffixes: string[];
    /** Declaring an open data context that was not bundled fails the host's compile. */
    hasOpenData: boolean;
    /** Handed in so a project-authored profile names the directory the pipeline wrote. */
    openDataRoot: string;
    /** A development build that dials the editor, so the host must allow a socket to an unlisted address. */
    debugChannel?: boolean;
    /** Where the job workers' file was written, for a host whose config names it; absent when none. */
    workersDir?: string;
}

/**
 * A family constant: hosts with an open data context let the game pick the name.
 * It is the same in the project and in the package.
 */
export { OPEN_DATA_DIR } from '../bundle/buildOpenData';

/**
 * The CommonJS engine build every mini-game host takes (these runtimes load JS
 * through `require`), and the `build -t` that makes it. The glue names no vendor
 * API despite the filename, so `wx` and `tt` run the same bytes.
 */
export const MINIGAME_ENGINE_GLUE: readonly string[] = ['esengine.wxgame.js', 'esengine.js'];
export const MINIGAME_ENGINE_BUILD = 'wechat';

/**
 * Whether this glue is the ES module build, which no mini-game host can load. Read
 * off the artifact, not the filename: Emscripten emits `export default` only in ESM.
 */
export function isEsModule(glue: string): boolean {
    return /\bexport\s+default\b/.test(glue);
}

/** What a vendor that ships a single file is handed to make it. */
export interface MiniGamePackContext {
    outDir: string;
    /** The vendor's id for the game (for a quick game, its package name). */
    appid: string;
    /** Absent: the build is signed with the debug key. */
    releaseKey?: RpkSigningKey;
}

/** Vendor-neutral facts handed to the entry emitter. */
export interface MiniGameEntryContext {
    /** Optional modules the shipped scenes need (physics/spine/basis/videodec). */
    sideModules: ReadonlyArray<{ id: string; file: string }>;
    engineGlueFile: string;
    /** Package-relative directory the runtime artifacts landed in. */
    runtimeDir: string;
    /** Null when the vendor did not say, in which case nothing is subpackaged. */
    hostGlobal: string | null;
    /** The 分包 holding the engine binary, which the entry loads before booting; null when it is in the main package. */
    engineSubpackage: string | null;
    /** Package-relative; absent means beside the entry. Inside the engine's 分包, that 分包's
     *  entry has left it under GAME_BUNDLE_GLOBAL by the time the load succeeds. */
    bundlePath?: string;
    /** Shown by the host's loading indicator from the entry's first notice. */
    loadingText?: string;
    /** The project's own start screen (`miniGameBootScript`); the entry then shows no notice of its own. */
    bootScript?: string;
}

/** The global a 分包's entry leaves the script bundle under, for the game's entry to boot. */
export const GAME_BUNDLE_GLOBAL = '__estellaGameBundle';

/** The generated entry: load the engine glue and each side module, then boot the bundle. */
export function defaultMiniGameEntry(ctx: MiniGameEntryContext, load = 'require'): string {
    const requires = ctx.sideModules
        .map((m) => `  ${JSON.stringify(m.id)}: asFactory(${load}('./${ctx.runtimeDir}/${m.file}.js')),`)
        .join('\n');
    const own = ctx.bootScript ?? '';
    const hideNotice = ctx.hostGlobal && !own
        ? `  try { ${ctx.hostGlobal}.hideLoading && ${ctx.hostGlobal}.hideLoading(); } catch (e) {}\n`
        : '';
    const bundlePath = ctx.bundlePath ?? 'game-bundle.js';
    // A bundle in a 分包 was run by that 分包's entry; a host that skips the entry is asked for the file.
    const bundleAt = bundlePath === 'game-bundle.js'
        ? `${load}('./game-bundle.js')`
        : `(typeof GameGlobal !== 'undefined' ? GameGlobal : globalThis).${GAME_BUNDLE_GLOBAL} || ${load}('./${bundlePath}')`;
    const boot = `const asFactory = (m) => (typeof m === 'function' ? m : (m && m.default) || m);
const engineFactory = asFactory(${load}('./${ctx.runtimeDir}/${ctx.engineGlueFile}'));
const sideModuleFactories = {
${requires}
};
const bundle = ${bundleAt};
Promise.resolve(bundle.boot(engineFactory, sideModuleFactories)).catch(function (e) {
${hideNotice}  console.error('[estella] the game did not start: ' + ((e && (e.stack || e.message)) || e));
});`;
    if (!ctx.engineSubpackage) {
        // Shown before the bundle loads, since the runtime's indicator cannot cover
        // that wait; guarded so an indicator never takes a boot down.
        const notice = own ? own : ctx.hostGlobal
            ? `try { ${ctx.hostGlobal}.showLoading && ${ctx.hostGlobal}.showLoading({ title: ${JSON.stringify(`${ctx.loadingText ? `${ctx.loadingText} ` : ''}0%`)}, mask: true }); } catch (e) {}\n`
            : '';
        return `'use strict';
// Generated by Estella exportGame (MiniGame entry).
${notice}${boot}
`;
    }
    return `'use strict';
// Generated by Estella exportGame (MiniGame entry, engine in a subpackage).
var __g = ${ctx.hostGlobal};
var __done = false;
${own}var __say = function (t) { ${own ? '' : 'try { __g.showLoading && __g.showLoading({ title: t, mask: true }); } catch (e) {} '}};
var __hide = function () { ${own ? '' : 'try { __g.hideLoading && __g.hideLoading(); } catch (e) {} '}};
var __percent = function (p) {
  var v = p && p.progress;
  if (!(typeof v === 'number' && isFinite(v) && v >= 0 && v <= 100)) {
    var w = p && p.totalBytesWritten, t = p && p.totalBytesExpectedToWrite;
    v = typeof w === 'number' && typeof t === 'number' && t > 0 && w >= 0 ? Math.min(100, (w / t) * 100) : NaN;
  }
  return isFinite(v) ? v : NaN;
};
var __line = ${JSON.stringify(ctx.loadingText ? `${ctx.loadingText} ` : '')};
__say(__line + '0%');
var __task = __g.loadSubpackage({
  name: ${JSON.stringify(ctx.engineSubpackage)},
  success() {
    __done = true;
    try {
${boot.split('\n').map((l) => (l ? `      ${l}` : l)).join('\n')}
    } catch (e) {
      __hide();
      console.error('[estella] the game did not start: ' + ((e && (e.stack || e.message)) || e));
    }
  },
  fail(err) {
    __done = true;
    __hide();
    var __why = ''; try { __why = JSON.stringify(err); } catch (e) { __why = String(err); }
    console.error('[estella] the engine subpackage ${ctx.engineSubpackage} did not load — the game cannot start: ' + __why);
  },
});
if (__task && __task.onProgressUpdate) {
  __task.onProgressUpdate(function (p) {
    var v = __percent(p);
    if (__done || !isFinite(v)) return;
    ${own ? '__boot.fetch(v / 100);' : "__say(__line + Math.round(v) + '%');"}
  });
}

`;
}

/**
 * For script loaders that run JS without promising CommonJS return values (SUD
 * resolves paths from the game entry): exports are captured explicitly, and a
 * genuine CommonJS loader can still return its own.
 */
export function scriptMiniGameEntry(ctx: MiniGameEntryContext): string {
    return `(function () {
const __load = function (file) {
  const hadModule = Object.prototype.hasOwnProperty.call(globalThis, 'module');
  const hadExports = Object.prototype.hasOwnProperty.call(globalThis, 'exports');
  const previousModule = globalThis.module;
  const previousExports = globalThis.exports;
  const initial = {};
  const current = { exports: initial };
  globalThis.module = current;
  globalThis.exports = initial;
  try {
    const returned = require(file);
    return current.exports !== initial || Object.keys(initial).length ? current.exports : returned;
  } finally {
    if (hadModule) globalThis.module = previousModule; else delete globalThis.module;
    if (hadExports) globalThis.exports = previousExports; else delete globalThis.exports;
  }
};
${defaultMiniGameEntry(ctx, '__load')}
})();
`;
}

export interface MiniGameExportProfile {
    readonly id: MiniGameVendor;
    /** Root script the vendor runs; most hosts use game.js, OpenPaaS uses main.js. */
    readonly entryFile?: string;
    /** SDK dist entry the bundle aliases `esengine` to. */
    readonly sdkEntryFile: string;
    /**
     * The same entry with no optional subsystems. An export that knows which
     * subsystems its content uses imports those back. Absent: always the whole entry.
     */
    readonly sdkLeanEntryFile?: string;
    /** Runtime bootstrap function imported from 'esengine' in the generated boot. */
    readonly runtimeInit: string;
    /**
     * An SDK export the entry calls before `runtimeInit` to install the platform.
     * Installing it as a module side effect does not survive a bundler.
     */
    readonly platformInit?: string;
    /** In preference order. */
    readonly engineGlueCandidates: readonly string[];
    /** esbuild target for the game bundle and glue (the real-device syntax floor). */
    readonly esTarget: 'es2016' | 'es2017' | 'es2019' | 'es2020';
    /** Build target named in "runtime not found" errors (`build -t <hint>`). */
    readonly wasmBuildHint: string;
    /** Build target for each optional module in this profile's runtime directory. */
    readonly sideModuleBuildTargets: Readonly<Record<string, string>>;
    /** Extensions the packer handles natively (no packOptions.include needed). */
    readonly nativeSuffixes: ReadonlySet<string>;
    /**
     * Every extension the host's packer uploads; anything else ships as
     * `<name>.<ext>.bin` (`unwrapRestagedPath` reads through that). Null: no
     * published list, so the package is staged as cooked.
     */
    readonly packerSuffixes: ReadonlySet<string> | null;
    /** The host's API global (`wx`, `tt`); null means nothing can be subpackaged. */
    readonly hostGlobal: string | null;
    /**
     * Whether the vendor's loader takes a `.wasm.br` path. A capability; whether to
     * spend the build time is `packaging.compressWasm`.
     */
    readonly wasmBrotli: boolean;
    /**
     * Whether the package carries the engine's job workers as a file
     * (sdk/src/platform/minigame/workers.ts) in the directory the config names. Absent:
     * jobs run on the main thread within the frame budget.
     */
    readonly workers?: boolean;
    /** Whether this host runs WeChat's EmscriptenGLX engine build (`platforms.wechat.emscriptenGLX`). */
    readonly emscriptenGLX?: boolean;
    /** Files stage under `<subpackageDir>/<name>/`. */
    readonly subpackageDir: string;
    /** The entry script a subpackage root must carry; absent when the vendor asks for none. */
    readonly subpackageEntry?: string;

    /**
     * Limits a vendor the editor does not ship declares. Built-in vendors leave it
     * absent; their limits live in `src/project/sizeBudget.ts` for the settings UI.
     */
    readonly sizeBudgets?: readonly SizeBudget[];

    /**
     * Absolute path of a module whose default export is the runtime `MiniGameProfile`.
     * `esengine/minigame` installs no platform until the game names a host, so the
     * generated entry installs this one first. Absent: the game installs a platform itself.
     */
    readonly runtimeProfileModule?: string;

    /**
     * The same for a built-in vendor: a RUNTIME_HOSTS name resolved against the
     * export's hostsDir, since a packaged editor bundles those sources elsewhere.
     */
    readonly runtimeProfileHost?: RuntimeHost;

    emitConfigFiles(ctx: MiniGameConfigContext): Array<{ file: string; content: string | Uint8Array }>;
    /** Turns the finished directory into the one file the vendor takes (a quick game's signed `.rpk`). */
    pack?(ctx: MiniGamePackContext): Promise<{ file: string; warnings: string[] }>;
    emitEntry(ctx: MiniGameEntryContext): string;
}

/**
 * SUD's third-party-generated directory, which PinK builds into the .sp. Game ID,
 * version and orientation are set at package time in PinK or package-openpaas.
 */
export const openpaasExportProfile: MiniGameExportProfile = {
    id: 'openpaas',
    entryFile: 'main.js',
    sdkEntryFile: 'index.minigame.js',
    sdkLeanEntryFile: 'index.minigame.lean.js',
    runtimeInit: 'initMiniGameRuntime',
    runtimeProfileHost: 'openpaasPlatformProfile',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // An assumed conservative floor, not a certified SUD version: its docs require
    // cross-runtime down-leveling. Device acceptance is pending.
    esTarget: 'es2016',
    wasmBuildHint: 'quickgame',
    hostGlobal: 'sud',
    sideModuleBuildTargets: {},
    // Official web2sp emits JS + JSON; no include-suffix config is documented.
    nativeSuffixes: new Set(['.js', '.json']),
    // No published upload whitelist, so staged names are kept; PinK takes the directory, and upload acceptance is unverified.
    packerSuffixes: null,
    // The documented instantiateFromFile path names .wasm, not .wasm.br.
    wasmBrotli: false,
    // PinK's subpackage manifest format is undocumented, so assets stay in the main package.
    subpackageDir: '',
    emitConfigFiles(ctx) {
        if (ctx.subPackages.length || ctx.hasOpenData) {
            throw new Error('OpenPaaS third-party export does not yet support subpackages or an open-data context');
        }
        // Official web2sp 1.0.0 emits an empty manifest; the package builder fills it.
        return [{ file: 'manifest.json', content: '{}\n' }, { file: 'OPENPAAS.txt', content:
            `Estella / SUD OpenPaaS development package\n`
            + `Project: ${ctx.title}\nOrientation: ${ctx.orientation}\n`
            + 'CLI: estella.mjs package-openpaas <directory> --config <local.json> --out <game.sp>.\n'
            + 'Or in PinK select Project > Third-party generated and choose this directory.\n'
            + 'Select your platform game ID and configure orientation and version in PinK.\n'
            + 'Build and upload, then scan the development version QR code using Hello PinK.\n'
            + 'Android and iOS device acceptance is pending; export success is not platform acceptance.\n' }];
    },
    emitEntry: scriptMiniGameEntry,
};

// =============================================================================
// WeChat profile
// =============================================================================

/** WeChat's published code-package suffix whitelist (the "文件类型" table). */
const WECHAT_PACKER_SUFFIXES: ReadonlySet<string> = new Set(`png jpg jpeg gif svg js json cer obj dae fbx mtl stl 3ds mp3 pvr wav plist ttf fnt gz ccz m4a
    mp4 bmp atlas swf ani part proto bin sk mipmaps txt zip tt map ogg silk dbbin dbmv etc lmat lm
    ls lh lani lav lsani ltc aac astc br csv cur dat dds glb gltf ico ktx lmani lml pkm prefab
    scene wasm xml`.split(/\s+/).filter(Boolean));

export const wechatExportProfile: MiniGameExportProfile = {
    id: 'wechat',
    sdkEntryFile: 'index.wechat.js',
    sdkLeanEntryFile: 'index.wechat.lean.js',
    runtimeInit: 'initWeChatRuntime',
    platformInit: 'initWeChatPlatform',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // Real-device WeChat rejects es2020 syntax (`??`, `?.`) even though devtools
    // accepts it; es2017 down-levels those while keeping async/await.
    esTarget: 'es2017',
    // The engine without wasm SIMD (engineBuildFor): the phones' wasm interpreter
    // fails the first call into a function with a SIMD opcode.
    wasmBuildHint: 'quickgame',
    hostGlobal: 'wx',
    sideModuleBuildTargets: QUICKGAME_MODULE_BUILD_TARGET,
    // Every other staged custom extension needs a packOptions.include rule, or fs reads are denied.
    nativeSuffixes: new Set(['.js', '.json']),
    // developers.weixin.qq.com/minigame/dev/guide/base-ability/code-package.html, "文件类型".
    packerSuffixes: WECHAT_PACKER_SUFFIXES,
    // developers.weixin.qq.com/minigame/dev/framework/performance/wasm.html:
    // `WXWebAssembly.instantiate(path)` takes 「.wasm 和 .wasm.br」 from base library 2.14.0.
    wasmBrotli: hasMiniGameFeature('wechat', 'compressWasm'),
    // developers.weixin.qq.com/minigame/dev/api/worker/wx.createWorker.html: one worker, started by
    // path from the directory game.json's `workers` names; any message data from base library 2.20.2.
    workers: hasMiniGameFeature('wechat', 'workers'),
    emscriptenGLX: hasMiniGameFeature('wechat', 'emscriptenGLX'),
    subpackageDir: 'subpackages',
    subpackageEntry: 'game.js',

    emitConfigFiles(ctx) {
        const gameCfg: Record<string, unknown> = {
            deviceOrientation: ctx.orientation,
            showStatusBar: false,
        };
        if (ctx.hasOpenData) {
            gameCfg.openDataContext = ctx.openDataRoot;
        }
        if (ctx.workersDir) {
            gameCfg.workers = ctx.workersDir;
        }
        // Assets.loadGroup(name) calls wx.loadSubpackage at runtime.
        if (ctx.subPackages.length > 0) {
            gameCfg.subPackages = ctx.subPackages.map((s) => ({ name: s.name, root: s.root }));
        }

        const projectCfg: Record<string, unknown> = {
            miniprogramRoot: './',
            projectname: ctx.title,
            appid: ctx.appid,
            // bigPackageSizeSupport lets devtools preview a >4MB main package; upload still enforces the limit.
            setting: {
                es6: false, minified: false, bigPackageSizeSupport: true,
                // DevTools refuses a socket to an unlisted address, and the editor is a LAN IP.
                ...(ctx.debugChannel ? { urlCheck: false } : {}),
            },
            compileType: 'game',
            ...(ctx.includeSuffixes.length > 0
                ? { packOptions: { include: ctx.includeSuffixes.map((value) => ({ type: 'suffix', value })) } }
                : {}),
        };

        return [
            { file: 'game.json', content: JSON.stringify(gameCfg, null, 2) + '\n' },
            { file: 'project.config.json', content: JSON.stringify(projectCfg, null, 2) + '\n' },
        ];
    },

    emitEntry: defaultMiniGameEntry,
};

// =============================================================================
// Douyin profile
// =============================================================================

/**
 * The "文件类型" table of
 * developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/dev-guide/bytedance-mini-game
 * (「只能上传以下列表中的文件」), plus the script the tool compiles itself.
 */
const DOUYIN_PACKER_SUFFIXES: ReadonlySet<string> = new Set(`js png jpg jpeg gif svg json cer mp3 aac m4a mp4 wav flac ape ogg wma
    midi ogv webm mkv ttc ttf woff otf obj dae fbx mtl stl 3ds pvr plist fnt gz ccz bmp atlas swf ani part proto bin sk mipmaps
    txt zip tt map silk dbbin dbmv etc lmat lm ls lh lani lav lsani ltc xml pkm scene csv prefab mesh astc wasm br heic ico cur
    dat dds glb gltf ktx lmani lml skel`.split(/\s+/).filter(Boolean));

/** Douyin (抖音) has no SDK entry of its own; it boots through `runtimeProfileHost`, as a project vendor does. */
export const douyinExportProfile: MiniGameExportProfile = {
    id: 'douyin',
    sdkEntryFile: 'index.minigame.js',
    sdkLeanEntryFile: 'index.minigame.lean.js',
    runtimeInit: 'initMiniGameRuntime',
    runtimeProfileHost: 'douyinPlatformProfile',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // WeChat's floor until a device says otherwise: a syntax error on a phone costs a release.
    esTarget: 'es2017',
    // The engine without wasm SIMD (engineBuildFor): Douyin's iOS host refuses a
    // SIMD opcode, and one package runs on both phones.
    wasmBuildHint: 'quickgame',
    hostGlobal: 'tt',
    sideModuleBuildTargets: QUICKGAME_MODULE_BUILD_TARGET,
    // Assumed to match WeChat, not read from a Douyin doc.
    nativeSuffixes: new Set(['.js', '.json']),
    // The developer tool silently leaves out unlisted suffixes (`.esprefab` read back
    // as "File not found" in a preview).
    packerSuffixes: DOUYIN_PACKER_SUFFIXES,
    // TTWebAssembly takes the `.wasm.br` path; the runtime's Douyin profile instantiates through it.
    wasmBrotli: hasMiniGameFeature('douyin', 'compressWasm'),
    workers: hasMiniGameFeature('douyin', 'workers'),
    subpackageDir: 'subpackages',
    subpackageEntry: 'game.js',

    emitConfigFiles(ctx) {
        const gameCfg: Record<string, unknown> = {
            deviceOrientation: ctx.orientation,
            showStatusBar: false,
        };
        if (ctx.subPackages.length > 0) {
            gameCfg.subPackages = ctx.subPackages.map((s) => ({ name: s.name, root: s.root }));
        }
        const projectCfg: Record<string, unknown> = {
            miniprogramRoot: './',
            projectname: ctx.title,
            appid: ctx.appid,
            compileType: 'game',
        };
        // tt-minigame-ide-cli and the adaptation doc name `project.config.json`;
        // nothing published names `project.tt.json`.
        return [
            { file: 'game.json', content: JSON.stringify(gameCfg, null, 2) + '\n' },
            { file: 'project.config.json', content: JSON.stringify(projectCfg, null, 2) + '\n' },
        ];
    },

    emitEntry: defaultMiniGameEntry,
};

// =============================================================================
// Kuaishou profile
// =============================================================================

/**
 * Kuaishou (快手), from open.kuaishou.com/miniGameDocs: `game.js` + `game.json`
 * and nothing else (the appid is entered in the developer tool), and `game.json`
 * spells `subpackages` lower-case. The host has no open data context.
 */
export const kuaishouExportProfile: MiniGameExportProfile = {
    id: 'kuaishou',
    sdkEntryFile: 'index.minigame.js',
    sdkLeanEntryFile: 'index.minigame.lean.js',
    runtimeInit: 'initMiniGameRuntime',
    runtimeProfileHost: 'kuaishouPlatformProfile',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // WeChat's floor, unconfirmed here.
    esTarget: 'es2017',
    wasmBuildHint: MINIGAME_ENGINE_BUILD,
    hostGlobal: 'ks',
    sideModuleBuildTargets: {},
    // Assumed to match WeChat and Douyin, not read from a Kuaishou doc.
    nativeSuffixes: new Set(['.js', '.json']),
    // No published upload whitelist, so nothing is restaged.
    packerSuffixes: null,
    // The docs show `.wasm.br` only as another engine's converter output; not claimed
    // for an engine that loads its own binary.
    wasmBrotli: hasMiniGameFeature('kuaishou', 'compressWasm'),
    workers: hasMiniGameFeature('kuaishou', 'workers'),
    subpackageDir: 'subpackages',
    // 「ks.loadSubpackage … 会自动 require 分包目录下的 game.js」
    subpackageEntry: 'game.js',

    emitConfigFiles(ctx) {
        const gameCfg: Record<string, unknown> = { deviceOrientation: ctx.orientation };
        if (ctx.subPackages.length > 0) {
            gameCfg.subpackages = ctx.subPackages.map((s) => ({ name: s.name, root: s.root }));
        }
        return [{ file: 'game.json', content: JSON.stringify(gameCfg, null, 2) + '\n' }];
    },

    emitEntry: defaultMiniGameEntry,
};

// =============================================================================
// Bilibili profile
// =============================================================================

/** From the `whiteList` array of miniapp.bilibili.com/small-game-doc/framework/structure. */
const BILIBILI_PACKER_SUFFIXES: ReadonlySet<string> = new Set(`png jpg jpeg gif svg js json cer obj dae fbx mtl stl 3ds mp3 pvr wav plist ttf fnt gz ccz m4a
    mp4 bmp atlas swf ani part proto bin sk mipmaps txt zip ogg silk dbbin dbmv etc lmat lm ls lh
    lani lav lsani ltc csv scene prefab lml lmani ktx dds xml wasm exml xtt fui webp`.split(/\s+/).filter(Boolean));

/**
 * Bilibili (B 站), from miniapp.bilibili.com/small-game-doc: `game.json` carries the
 * appid and version and spells `subpackages` lower-case. WebGL2 exists only in
 * high-performance mode (「仅在高性能模式下，支持运行 WebGL2.0 小游戏」), so all
 * four switches are always on — the engine renders on nothing less.
 */
export const bilibiliExportProfile: MiniGameExportProfile = {
    id: 'bilibili',
    sdkEntryFile: 'index.minigame.js',
    sdkLeanEntryFile: 'index.minigame.lean.js',
    runtimeInit: 'initMiniGameRuntime',
    runtimeProfileHost: 'bilibiliPlatformProfile',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // 「如果开发使用了 ES7 语法，特别是 async/await 的写法，必须在 game.js 开头引入
    // [regenerator]」: async/await is lowered to generators rather than trusted.
    esTarget: 'es2016',
    wasmBuildHint: MINIGAME_ENGINE_BUILD,
    hostGlobal: 'bl',
    sideModuleBuildTargets: {},
    // 「*.json、game.json 会经过编译」 — and `require` takes no .json at all.
    nativeSuffixes: new Set(['.js', '.json']),
    // 「只有后缀名在白名单内的文件可以被上传」.
    packerSuffixes: BILIBILI_PACKER_SUFFIXES,
    // 「平台暂不支持Wasm Brotli压缩」 (the Cocos build note).
    wasmBrotli: hasMiniGameFeature('bilibili', 'compressWasm'),
    workers: hasMiniGameFeature('bilibili', 'workers'),
    subpackageDir: 'subpackages',
    // WeChat's rule, assumed here: the docs name loadSubpackage but not what a
    // root must hold, and a root without game.js is refused on WeChat.
    subpackageEntry: 'game.js',

    emitConfigFiles(ctx) {
        const gameCfg: Record<string, unknown> = {
            version: ctx.version,
            appId: ctx.appid,
            deviceOrientation: ctx.orientation,
            showStatusBar: false,
            iOSHighPerformance: true,
            'iOSHighPerformance+': true,
            androidHighPerformance: true,
            'androidHighPerformance+': true,
        };
        if (ctx.hasOpenData) gameCfg.openDataContext = ctx.openDataRoot;
        if (ctx.subPackages.length > 0) {
            gameCfg.subpackages = ctx.subPackages.map((s) => ({ name: s.name, root: s.root }));
        }
        return [{ file: 'game.json', content: JSON.stringify(gameCfg, null, 2) + '\n' }];
    },

    emitEntry: defaultMiniGameEntry,
};

// =============================================================================
// Quick-game profile (快游戏联盟: vivo / OPPO / Xiaomi / Honor)
// =============================================================================

const QUICKGAME_ICON = 'icon.png';

/** The host evaluates a required file at global scope with no CommonJS wrapper, so
 *  each load gets a fresh module/exports on the global and returns module.exports. */
const COMMONJS_SHIM = 'var __load = function (p) { var m = { exports: {} }; globalThis.module = m; '
    + 'globalThis.exports = m.exports; require(p); return m.exports; };\n';

/**
 * The alliance's unified package (gamedoc.quickapp.cn, 1300): `manifest.json` +
 * `game.js` + an icon, signed into `<package>.rpk`. The name must end in `.minigame`.
 */
export const quickgameExportProfile: MiniGameExportProfile = {
    id: 'quickgame',
    sdkEntryFile: 'index.minigame.js',
    sdkLeanEntryFile: 'index.minigame.lean.js',
    runtimeInit: 'initMiniGameRuntime',
    runtimeProfileHost: 'quickgamePlatformProfile',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // WeChat's floor; the host's V8 is 8.3, which takes es2017.
    esTarget: 'es2017',
    wasmBuildHint: 'quickgame',
    hostGlobal: 'qg',
    sideModuleBuildTargets: {},
    // Assumed to match the other vendors, not read from a quick-game doc.
    nativeSuffixes: new Set(['.js', '.json']),
    // No upload whitelist is published for the rpk; nothing is restaged.
    packerSuffixes: null,
    // No doc names a `.wasm.br` loader for this host.
    wasmBrotli: hasMiniGameFeature('quickgame', 'compressWasm'),
    workers: hasMiniGameFeature('quickgame', 'workers'),
    subpackageDir: 'subpackages',
    // 「主包和分包都可以是main.js 或 game.js」.
    subpackageEntry: 'game.js',

    emitConfigFiles(ctx) {
        if (!ctx.appid.endsWith('.minigame')) {
            throw new Error(`the quick-game package name is "${ctx.appid}", and the host takes only one that ends in `
                + '".minigame" — set it in Project Settings → Packaging → Quick game');
        }
        const manifest: Record<string, unknown> = {
            package: ctx.appid,
            name: ctx.title,
            icon: `/${QUICKGAME_ICON}`,
            versionName: ctx.version,
            versionCode: ctx.versionCode,
            // 「1160(此字段是取各家兼容最低版本支持)」; vivo's 1203 engine took it.
            minPlatformVersion: 1160,
            allianceVersion: 1300,
            type: 'game',
            orientation: ctx.orientation,
            deviceOrientation: ctx.orientation,
            config: { logLevel: 'log' },
        };
        if (ctx.subPackages.length > 0) {
            manifest.subpackages = ctx.subPackages.map((s) => ({ name: s.name, root: s.root }));
        }
        return [
            { file: 'manifest.json', content: JSON.stringify(manifest, null, 2) + '\n' },
            { file: QUICKGAME_ICON, content: ctx.icon ?? QUICKGAME_DEFAULT_ICON },
        ];
    },

    emitEntry: globalEvalEntry,
    pack: (ctx) => packSignedRpk(ctx, 'Quick game'),
};

/** For a host whose `require` gives a file no CommonJS wrapper. */
function globalEvalEntry(ctx: MiniGameEntryContext): string {
    return defaultMiniGameEntry(ctx, '__load').replace("'use strict';\n", `'use strict';\n${COMMONJS_SHIM}`);
}

/** Signs with the project's key, or with the public debug key and a warning. */
async function packSignedRpk(ctx: MiniGamePackContext, settingsPage: string): Promise<{ file: string; warnings: string[] }> {
    const warnings: string[] = [];
    const key = ctx.releaseKey ?? RPK_DEBUG_KEY;
    if (!ctx.releaseKey) {
        warnings.push('Signed with the public debug key, which a device debugger installs and a store refuses —'
            + ` set a release key in Project Settings → Packaging → ${settingsPage} to publish.`);
    }
    const file = path.join(ctx.outDir, `${ctx.appid}.rpk`);
    const entries = [];
    for (const name of await listFiles(ctx.outDir)) {
        if (name.endsWith('.rpk')) continue;
        entries.push({ name, data: await readFile(path.join(ctx.outDir, name)) });
    }
    await writeFile(file, packRpk(entries, QUICKGAME_ICON, key));
    return { file, warnings };
}

// =============================================================================
// Alipay profile
// =============================================================================

/**
 * Alipay (支付宝), from opendocs.alipay.com/mini-game: `subpackages` lower-case,
 * the appid passed to the tools (`minidev -a`) rather than packaged, and the
 * review build's own transpile and minify — on by default — turned off in
 * `project.config.json`, since this bundle is already down-levelled.
 */
export const alipayExportProfile: MiniGameExportProfile = {
    id: 'alipay',
    sdkEntryFile: 'index.minigame.js',
    sdkLeanEntryFile: 'index.minigame.lean.js',
    runtimeInit: 'initMiniGameRuntime',
    runtimeProfileHost: 'alipayPlatformProfile',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // WeChat's floor, unconfirmed here.
    esTarget: 'es2017',
    wasmBuildHint: 'quickgame',
    hostGlobal: 'my',
    sideModuleBuildTargets: {},
    // Assumed to match the other vendors, not read from an Alipay doc.
    nativeSuffixes: new Set(['.js', '.json']),
    // No upload whitelist is published; nothing is restaged.
    packerSuffixes: null,
    // MYWebAssembly documents a `.wasm` path only.
    wasmBrotli: hasMiniGameFeature('alipay', 'compressWasm'),
    workers: hasMiniGameFeature('alipay', 'workers'),
    subpackageDir: 'subpackages',
    // 「目录根目录下的 game.js 会作为入口文件」.
    subpackageEntry: 'game.js',

    emitConfigFiles(ctx) {
        const gameCfg: Record<string, unknown> = {
            deviceOrientation: ctx.orientation,
            showStatusBar: false,
            // MYWebAssembly runs on iOS only in high-performance mode; 10.8.6+ goes on
            // to 高性能+ by default, and this keeps an older client off 普通模式.
            iOSHighPerformance: true,
        };
        if (ctx.subPackages.length > 0) {
            gameCfg.subpackages = ctx.subPackages.map((s) => ({ name: s.name, root: s.root }));
        }
        return [
            { file: 'game.json', content: JSON.stringify(gameCfg, null, 2) + '\n' },
            { file: 'project.config.json', content: JSON.stringify({ setting: { transpile: false, minify: false } }, null, 2) + '\n' },
        ];
    },

    emitEntry: defaultMiniGameEntry,
};

// =============================================================================
// Huawei quick-game profile
// =============================================================================

/**
 * Huawei (developer.huawei.com, quickApp-Guides): the same signed `.rpk` as the
 * alliance — Huawei's signtool writes the same block — with Huawei's manifest
 * (`appType: "fastgame"`, orientation under `display`). Subpackages are
 * separate unsigned `<name>.rpk` files in Huawei's tool, not yet written here.
 */
export const huaweiExportProfile: MiniGameExportProfile = {
    id: 'huawei',
    sdkEntryFile: 'index.minigame.js',
    sdkLeanEntryFile: 'index.minigame.lean.js',
    runtimeInit: 'initMiniGameRuntime',
    runtimeProfileHost: 'huaweiPlatformProfile',
    engineGlueCandidates: MINIGAME_ENGINE_GLUE,
    // WeChat's floor, unconfirmed here.
    esTarget: 'es2017',
    wasmBuildHint: 'quickgame',
    hostGlobal: 'qg',
    sideModuleBuildTargets: {},
    // Assumed to match the other vendors, not read from a Huawei doc.
    nativeSuffixes: new Set(['.js', '.json']),
    // No upload whitelist is published for the rpk; nothing is restaged.
    packerSuffixes: null,
    // `.br` needs minPlatformVersion 1126 and Huawei's own tool to write it.
    wasmBrotli: hasMiniGameFeature('huawei', 'compressWasm'),
    workers: hasMiniGameFeature('huawei', 'workers'),
    subpackageDir: 'subpackages',
    // 「分包入口文件只能命名为 game.js」.
    subpackageEntry: 'game.js',

    emitConfigFiles(ctx) {
        if (!ctx.appid) {
            throw new Error('the Huawei quick game has no package name — set it in Project Settings → Packaging → Huawei quick game');
        }
        if (ctx.subPackages.length > 0) {
            throw new Error('Huawei packs each subpackage as its own .rpk, which this export does not write yet —'
                + ' ship the lazy groups in the main package, or as remote content');
        }
        const manifest = {
            package: ctx.appid,
            name: ctx.title,
            appType: 'fastgame',
            icon: `/${QUICKGAME_ICON}`,
            versionName: ctx.version,
            versionCode: ctx.versionCode,
            // 「设定值建议不小于 1103」.
            minPlatformVersion: 1103,
            config: { logLevel: 'log' },
            display: { orientation: ctx.orientation, fullScreen: true },
        };
        return [
            { file: 'manifest.json', content: JSON.stringify(manifest, null, 2) + '\n' },
            { file: QUICKGAME_ICON, content: ctx.icon ?? QUICKGAME_DEFAULT_ICON },
        ];
    },

    emitEntry: globalEvalEntry,
    pack: (ctx) => packSignedRpk(ctx, 'Huawei quick game'),
};

async function listFiles(root: string, prefix = ''): Promise<string[]> {
    const out: string[] = [];
    for (const e of await readdir(path.join(root, prefix), { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) out.push(...await listFiles(root, rel));
        else if (e.isFile()) out.push(rel);
    }
    return out;
}
