// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    platformCatalog.ts
 * @brief   The platforms a project can package for, and whether each is ready on this machine.
 *
 * Project platforms (`.esengine/platforms/<id>.mjs`) export functions that cannot cross
 * IPC, so they are loaded here, in the process that runs the export; the renderer gets metadata.
 */
import { existsSync } from 'node:fs';
import { readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultMiniGameEntry, openpaasExportProfile } from './miniGameExportProfile';
import {
  BUILTIN_PLAYABLE_PROFILES, builtinPlayableProfile, genericPlayableProfile, isPlayableZipFileName,
  type PlayableAdProfile,
} from './playableAdProfile';
import { BUILTIN_PLATFORMS, DESKTOP_OSES, compileTargetFor, desktopTemplateFor, type PlatformPrereq } from '../project/platforms';
import type { SizeBudget } from '../project/sizeBudget';
import { promisesCompilation } from '../bundle/buildCompiledSystems';
import { resolveNativeTemplate } from './nativeTemplates';
import { templateId } from '../../../build-tools/utils/nativeTemplate.js';
import { MINIGAME_ENGINE_BUILD, MINIGAME_ENGINE_GLUE, type MiniGameExportProfile, type MiniGameConfigContext } from './miniGameExportProfile';

export const PROJECT_PLATFORM_DIR = path.join('.esengine', 'platforms');

/** Engine runtime dirs the probes look in (resolved by main.ts). */
export interface PlatformRuntimeDirs {
  /** Web/playable engine runtime (esengine.js + esengine.wasm). */
  web: string;
  /** The directory is what makes a package's engine CommonJS; the glue filename in it
   *  is only a name (see MINIGAME_ENGINE_GLUE). */
  minigame: string;
  /** The mini-game engine without SIMD and BigInt i64, for the quick-game hosts. */
  quickgame: string;
}

/** One platform row for the renderer; serializable. */
export interface PlatformStatus {
  id: string;
  /** 'builtin' rows get label/icon/blurb from the editor's i18n; 'project' rows carry their own. */
  source: 'builtin' | 'project';
  ready: boolean;
  /** Present when `ready` is false. */
  prereq?: PlatformPrereq;
  /** Project platforms only, lifted from the profile. */
  label?: string;
  blurb?: string;
  defaultOut?: string;
  /** Project platforms only: why the module failed to load. The row still appears. */
  error?: string;
  /** Project platforms only: the profile is not approved, so it was not imported. */
  needsTrust?: boolean;
  /** Project platforms only. A built-in target's caps live in sizeBudget.ts. */
  sizeBudgets?: readonly SizeBudget[];
}

// =============================================================================
// Built-in readiness
// =============================================================================

/** Display paths, shown to a human, use forward slashes. */
const posix = (p: string): string => p.split(path.sep).join('/');

function builtinReadiness(
  id: string, dirs: PlatformRuntimeDirs, engineVersion: string,
): { ready: boolean; prereq?: PlatformPrereq } {
  const has = (dir: string, file: string) => existsSync(path.join(dir, file));

  switch (id) {
    case 'web':
      return has(dirs.web, 'esengine.js')
        ? { ready: true }
        : { ready: false, prereq: { kind: 'runtime-missing', dir: posix(dirs.web), looked: ['esengine.js'], command: 'node build-tools/cli.js build -t web' } };

    case 'desktop': {
      // The app is assembled in pure Node, so any OS's desktop template makes the
      // target usable; the one offered is this machine's, which a developer can run.
      const installed = DESKTOP_OSES.filter((os) => resolveNativeTemplate(os, engineVersion));
      if (installed.length > 0) return { ready: true };
      const mine = desktopTemplateFor(process.platform);
      return { ready: false, prereq: { kind: 'template-missing', id: templateId(mine), version: engineVersion } };
    }

    case 'playable':
      // Playable inlines the web runtime; there is no separate playable build.
      return has(dirs.web, 'esengine.js')
        ? { ready: true }
        : { ready: false, prereq: { kind: 'runtime-missing', dir: posix(dirs.web), looked: ['esengine.js'], command: 'node build-tools/cli.js build -t web' } };

    case 'kuaishou':
    case 'bilibili':
      // One probe for the family: they run the same engine build.
      return MINIGAME_ENGINE_GLUE.some((g) => has(dirs.minigame, g))
        ? { ready: true }
        : { ready: false, prereq: { kind: 'runtime-missing', dir: posix(dirs.minigame), looked: [...MINIGAME_ENGINE_GLUE], command: `node build-tools/cli.js build -t ${MINIGAME_ENGINE_BUILD}` } };

    // These export the engine without wasm SIMD (engineBuildFor).
    case 'wechat':
    case 'douyin':
    case 'quickgame':
    case 'alipay':
    case 'huawei':
      return MINIGAME_ENGINE_GLUE.some((g) => has(dirs.quickgame, g))
        ? { ready: true }
        : { ready: false, prereq: { kind: 'runtime-missing', dir: posix(dirs.quickgame), looked: [...MINIGAME_ENGINE_GLUE], command: 'node build-tools/cli.js build -t quickgame' } };

    case 'android':
      // The APK is assembled and signed here, on any OS, without the Android SDK.
      return resolveNativeTemplate('android', engineVersion)
        ? { ready: true }
        : { ready: false, prereq: { kind: 'template-missing', id: templateId('android'), version: engineVersion } };

    case 'ios': {
      // The template is the harder blocker: without it no Xcode project is written.
      // With it, any OS writes a complete project to carry to a Mac.
      if (!resolveNativeTemplate('ios', engineVersion)) {
        return { ready: false, prereq: { kind: 'template-missing', id: templateId('ios'), version: engineVersion } };
      }
      if (process.platform !== 'darwin') return { ready: false, prereq: { kind: 'toolchain-missing', tool: 'macos' } };
      return existsSync('/Applications/Xcode.app')
        ? { ready: true }
        : { ready: false, prereq: { kind: 'toolchain-missing', tool: 'xcode' } };
    }

    default:
      return { ready: true };
  }
}

// =============================================================================
// Project platform profiles
// =============================================================================

/**
 * Defaults for a standard mini-game host; a project platform that matches them
 * supplies only `id`, `label` and `emitConfigFiles`.
 */
export const MINIGAME_PROFILE_DEFAULTS = {
  sdkEntryFile: 'index.minigame.js',
  sdkLeanEntryFile: 'index.minigame.lean.js',
  runtimeInit: 'initMiniGameRuntime',
  engineGlueCandidates: MINIGAME_ENGINE_GLUE,
  esTarget: 'es2017' as const,
  wasmBuildHint: MINIGAME_ENGINE_BUILD,
  sideModuleBuildTargets: {} as Readonly<Record<string, string>>,
  nativeSuffixes: new Set(['.js', '.json']) as ReadonlySet<string>,
  // A project's own vendor publishes neither a whitelist nor an API global, so
  // its package is staged as cooked and its engine stays in the main package.
  packerSuffixes: null as ReadonlySet<string> | null,
  hostGlobal: null as string | null,
  wasmBrotli: false,
  subpackageDir: 'subpackages',
  // Vendors that want an entry script in a subpackage say so (WeChat: game.js).
  subpackageEntry: undefined as string | undefined,
  emitEntry: defaultMiniGameEntry,
};

/**
 * A mini-game vendor is a whole platform (host, packaging, runtime); a playable ad
 * network is a variant of the built-in `playable` target. Absent means mini-game.
 */
export type ProjectPlatformKind = 'minigame' | 'playable';

/** The default export of `.esengine/platforms/<id>.mjs`. */
export interface ProjectPlatformModule extends Partial<MiniGameExportProfile>, Partial<PlayableAdProfile> {
  id: string;
  /** A packaging/runtime profile the editor ships. */
  preset?: 'openpaas';
  /** Family engine variant to use unless wasmDir overrides it. */
  engineBuild?: 'minigame' | 'quickgame';
  label: string;
  kind?: ProjectPlatformKind;
  blurb?: string;
  defaultOut?: string;
  /** Relative to the project root. Absent: the family runtime the editor ships. */
  wasmDir?: string;
  /**
   * Project-relative module whose default export is the runtime `MiniGameProfile`
   * (`{ id, hostLabel, global }` plus any capability the vendor replaces). The
   * generated entry installs it before booting.
   */
  runtimeProfile?: string;
  /** Mini-game kind only. */
  emitConfigFiles?(ctx: MiniGameConfigContext): Array<{ file: string; content: string }>;
}

export interface ProjectPlatform {
  profile: MiniGameExportProfile;
  /** Absolute; from the module's `wasmDir`, else the minigame or quickgame runtime dir. */
  wasmDir: string;
  defaultOut: string;
}

function platformDir(root: string): string {
  return path.join(root, PROJECT_PLATFORM_DIR);
}

// =============================================================================
// Scaffolding
// =============================================================================

const runtimeHalfPath = (scriptsDir: string, id: string): string =>
  path.join(scriptsDir, 'platforms', `${id}.runtime.ts`);

function packagingTemplate(id: string, label: string, runtimeRel: string): string {
  return `// Packaging profile for "${label}" — how Estella builds the package.
//
// The other half of the platform (${runtimeRel}) describes the host at runtime
// and is where you replace a capability (video, audio, socket, wasm loader).
// Anything not set here defaults to a standard mini-game host.
export default {
  id: '${id}',
  label: '${label}',
  blurb: '${label} package.',
  defaultOut: 'dist-${id}',

  // Joins the two halves: the generated entry installs this profile before boot.
  runtimeProfile: '${runtimeRel.split(path.sep).join('/')}',

  // TODO: emit the config files your host's packer expects. The context carries
  // the vendor-neutral facts the pipeline computed.
  emitConfigFiles(ctx) {
    return [
      {
        file: 'game.json',
        content: JSON.stringify(
          {
            appName: ctx.title,
            orientation: ctx.orientation,
            // Lazy asset groups become the host's subpackage roots.
            ...(ctx.subPackages.length > 0 ? { subPackages: ctx.subPackages } : {}),
          },
          null,
          2,
        ) + '\\n',
      },
    ];
  },

  // Uncomment if your host needs its own engine build; the default is the
  // family's mini-game runtime.
  // wasmDir: 'build/wasm/${id}',
};
`;
}

function playableTemplate(id: string, label: string): string {
  return `// Ad-network profile for "${label}" — how Estella packages a playable for it.
//
// Selected in Package Project → Playable → Ad network. The editor's own networks are
// written against this same contract, so anything they can do, this can.
export default {
  id: '${id}',
  kind: 'playable',
  label: '${label}',

  // The size this network accepts for the delivered index.html, and where that
  // number comes from — the export quotes the note in its size warning, so keep it
  // pointing at the network's docs rather than at a guess.
  maxBytes: 5 * 1024 * 1024,
  limitNote: 'TODO: cite this network\\'s published limit',

  // Optional. Markup for <head> — an orientation meta tag, this network's SDK
  // script. Note that some networks forbid ANY external request in a playable.
  // emitHead: (ctx) => \`<meta name="ad.orientation" content="\${ctx.orientation}">\`,

  // Optional. Installs the bridge the SDK's playableCta() dispatches through, so
  // game code never names this network. Runs before the game bundle.
  emitBridge: () => \`window.__ESTELLA_PLAYABLE__={cta:function(){
    // TODO: call this network's click-through API.
  }};\`,
};
`;
}

function runtimeTemplate(id: string, label: string): string {
  return `// Runtime profile for "${label}" — what the host is, at run time.
//
// Three facts are all that is required. Everything a mini-game host shares —
// filesystem, fetch, canvas, image decode, touch/key input, storage,
// subpackages, audio, sockets, video — comes from the global below.
import type { MiniGameProfile } from 'esengine/minigame';

// TODO: point this at your host's global API object (the wx-shaped one).
declare const HOST_GLOBAL: unknown;

const profile: MiniGameProfile = {
  id: '${id}',
  hostLabel: '${label}',

  // Read through a getter: the host global only exists at run time, so importing
  // this file in a bundler or a test must not touch it.
  get global() {
    if (typeof HOST_GLOBAL === 'undefined') {
      throw new Error('[${id}] set \`global\` in this file to your host API object');
    }
    return HOST_GLOBAL as MiniGameProfile['global'];
  },

  // ---------------------------------------------------------------------------
  // Optional overrides. Write one ONLY where your host genuinely differs, or
  // where you want a different implementation than the engine's.
  // ---------------------------------------------------------------------------

  // Your host does not use the standard \`WebAssembly\` (WeChat, for one, routes
  // through WXWebAssembly and takes a package path rather than bytes):
  // instantiateWasm(pathOrBuffer, imports) { … },

  // Your own video decoding, instead of the engine's wasm MPEG-1 decoder:
  // createVideoBackend(ctx) { return new MySoftwareDecoder(ctx); },

  // Your own audio or socket transport instead of the family defaults:
  // createAudioBackend() { return new MyAudioBackend(); },
  // createSocket(options) { return new MySocket(options); },
};

export default profile;
`;
}

export interface CreatePlatformResult {
  ok: boolean;
  error?: string;
  /** Project-relative. */
  packagingFile?: string;
  runtimeFile?: string;
}

/** Scaffolds a project platform: a mini-game gets both halves, joined by `runtimeProfile`. */
export async function createProjectPlatform(
  root: string,
  id: string,
  label: string,
  scriptsDir: string,
  kind: ProjectPlatformKind = 'minigame',
): Promise<CreatePlatformResult> {
  const bad = kind === 'playable' ? playableIdProblem(id) : idProblem(id);
  if (bad) return { ok: false, error: bad };
  if (!label.trim()) return { ok: false, error: 'platform needs a label' };

  // A playable network has no runtime half: the host is the browser, unchanged.
  if (kind === 'playable') {
    const rel = path.join(PROJECT_PLATFORM_DIR, `${id}.mjs`);
    const abs = path.join(root, rel);
    if (existsSync(abs)) return { ok: false, error: `${rel} already exists` };
    try {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, playableTemplate(id, label), 'utf8');
      return { ok: true, packagingFile: posix(rel) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  const packagingRel = path.join(PROJECT_PLATFORM_DIR, `${id}.mjs`);
  const runtimeRel = runtimeHalfPath(scriptsDir, id);
  const packagingAbs = path.join(root, packagingRel);
  const runtimeAbs = path.join(root, runtimeRel);

  if (existsSync(packagingAbs)) return { ok: false, error: `${packagingRel} already exists` };

  try {
    await mkdir(path.dirname(packagingAbs), { recursive: true });
    await mkdir(path.dirname(runtimeAbs), { recursive: true });
    await writeFile(packagingAbs, packagingTemplate(id, label, runtimeRel), 'utf8');
    // Never clobber a runtime half the developer already wrote.
    if (!existsSync(runtimeAbs)) await writeFile(runtimeAbs, runtimeTemplate(id, label), 'utf8');
    return { ok: true, packagingFile: posix(packagingRel), runtimeFile: posix(runtimeRel) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function idProblem(id: unknown): string | null {
  if (typeof id !== 'string' || id.length === 0) return 'profile has no string `id`';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return `id "${id}" must be lowercase letters, digits and dashes`;
  if ((BUILTIN_PLATFORMS as readonly string[]).includes(id)) return `id "${id}" is a built-in platform`;
  return null;
}

/** A playable network's id competes with the built-in networks, not the platform list. */
function playableIdProblem(id: unknown): string | null {
  if (typeof id !== 'string' || id.length === 0) return 'profile has no string `id`';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return `id "${id}" must be lowercase letters, digits and dashes`;
  if (builtinPlayableProfile(id)) return `id "${id}" is a built-in ad network`;
  return null;
}

/**
 * Whether the user has approved a project platform profile, injected by the editor.
 * Unset means not gated, for the pure-Node tests and callers with no user to ask.
 */
let trustGate: ((id: string, file: string) => boolean) | null = null;

export function setPlatformTrustGate(fn: ((id: string, file: string) => boolean) | null): void {
  trustGate = fn;
}

/** The id a profile file is approved under; shared with the Plugins panel. */
export const platformTrustId = (file: string): string => `platform.${path.basename(file, '.mjs')}`;

/**
 * Never throws, so a broken profile does not block packaging for other targets.
 * The trust check comes first: the import runs project code in the main process
 * with full Node, more privileged than a renderer plugin, which is also gated.
 */
async function importPlatformModule(
  file: string,
): Promise<{ mod?: ProjectPlatformModule; error?: string; untrusted?: boolean }> {
  if (trustGate && !trustGate(platformTrustId(file), file)) return { untrusted: true };
  try {
    // Cache-busted so an edited profile loads without restarting the editor.
    const url = `${pathToFileURL(file).href}?t=${Date.now()}`;
    const ns = (await import(/* @vite-ignore */ url)) as { default?: unknown };
    const mod = ns.default;
    if (!mod || typeof mod !== 'object') return { error: 'module has no default export object' };
    const candidate = mod as ProjectPlatformModule;
    const bad = candidate.kind === 'playable' ? playableIdProblem(candidate.id) : idProblem(candidate.id);
    if (bad) return { error: bad };
    if (typeof candidate.label !== 'string' || !candidate.label) return { error: 'profile has no `label`' };
    if (candidate.kind === 'playable') {
      if (typeof candidate.maxBytes !== 'number' || !(candidate.maxBytes > 0)) {
        return { error: 'playable profile needs a positive `maxBytes` (the size this network accepts)' };
      }
      if (candidate.maxHtmlBytes !== undefined && (!Number.isFinite(candidate.maxHtmlBytes) || candidate.maxHtmlBytes <= 0)) {
        return { error: 'playable profile needs a positive finite `maxHtmlBytes`' };
      }
      if (typeof candidate.limitNote !== 'string' || !candidate.limitNote) {
        return { error: 'playable profile needs a `limitNote` saying where `maxBytes` comes from' };
      }
      if (candidate.delivery !== undefined && candidate.delivery !== 'single-html' && candidate.delivery !== 'zip') {
        return { error: `\`delivery\` must be 'single-html' or 'zip' (got ${JSON.stringify(candidate.delivery)})` };
      }
      if (candidate.zipFileName !== undefined && !isPlayableZipFileName(candidate.zipFileName)) {
        return { error: '`zipFileName` must be a portable alphanumeric/underscore ZIP filename' };
      }
      if (candidate.allowedExternalScripts !== undefined && (!Array.isArray(candidate.allowedExternalScripts) || !candidate.allowedExternalScripts.every(url => typeof url === 'string' && /^https:\/\//.test(url)))) {
        return { error: 'allowedExternalScripts must list exact HTTPS host SDK URLs' };
      }
      if (candidate.requiredSdk !== undefined && (!candidate.requiredSdk || typeof candidate.requiredSdk.url !== 'string' || !/^https:\/\//.test(candidate.requiredSdk.url) || !['head', 'body-before-game'].includes(candidate.requiredSdk.placement))) {
        return { error: 'requiredSdk needs an HTTPS URL and head/body-before-game placement' };
      }
      if (candidate.configOrientationField !== undefined && (typeof candidate.configOrientationField !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(candidate.configOrientationField))) {
        return { error: 'configOrientationField must name a JSON field' };
      }
      for (const hook of ['emitHead', 'emitBody', 'emitBridge', 'emitZipFiles'] as const) {
        if (candidate[hook] !== undefined && typeof candidate[hook] !== 'function') {
          return { error: `playable profile hook ${hook} must be a function` };
        }
      }
      return { mod: candidate };
    }
    if (candidate.preset !== undefined && candidate.preset !== 'openpaas') return { error: 'unknown mini-game profile preset' };
    if (candidate.engineBuild !== undefined && !['minigame', 'quickgame'].includes(candidate.engineBuild)) {
      return { error: 'engineBuild must be minigame or quickgame' };
    }
    if (candidate.entryFile !== undefined && (typeof candidate.entryFile !== 'string'
        || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.js$/.test(candidate.entryFile))) {
      return { error: 'entryFile must be a root-level JavaScript filename' };
    }
    if (!candidate.preset && typeof candidate.emitConfigFiles !== 'function') return { error: 'profile has no `emitConfigFiles(ctx)`' };
    return { mod: candidate };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Sorted for a stable list. */
async function projectPlatformFiles(root: string): Promise<string[]> {
  const dir = platformDir(root);
  if (!existsSync(dir)) return [];
  try {
    const names = await readdir(dir);
    return names.filter((n) => n.endsWith('.mjs')).sort().map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

/** The project platform with this id, merged over the family defaults; null when absent. */
export async function loadProjectPlatform(root: string, id: string, dirs: PlatformRuntimeDirs): Promise<ProjectPlatform | null> {
  for (const file of await projectPlatformFiles(root)) {
    const { mod } = await importPlatformModule(file);
    if (!mod || mod.id !== id || mod.kind === 'playable') continue;
    // Absolute, so the specifier is unambiguous whatever the profile wrote.
    const runtimeProfileModule = mod.runtimeProfile
      ? (path.isAbsolute(mod.runtimeProfile) ? mod.runtimeProfile : path.join(root, mod.runtimeProfile))
      : undefined;
    const preset = mod.preset === 'openpaas' ? openpaasExportProfile : {};
    const profile = { ...MINIGAME_PROFILE_DEFAULTS, ...preset, ...mod, runtimeProfileModule,
      ...(runtimeProfileModule ? { runtimeProfileHost: undefined } : {}),
    } as MiniGameExportProfile;
    const wasmDir = mod.wasmDir
      ? (path.isAbsolute(mod.wasmDir) ? mod.wasmDir : path.join(root, mod.wasmDir))
      : dirs[mod.engineBuild ?? (mod.preset === 'openpaas' ? 'quickgame' : 'minigame')];
    return { profile, wasmDir, defaultOut: mod.defaultOut ?? `dist-${id}` };
  }
  return null;
}

// =============================================================================
// Playable ad networks
// =============================================================================

/** One row of the network picker; crosses IPC. */
export interface PlayableNetworkOption {
  id: string;
  label: string;
  source: 'builtin' | 'project';
  /** Project networks only: the defining profile, project-relative, so the dialog can point at it. */
  file?: string;
  /** Why a project profile failed to load or is not yet approved; the row still appears. */
  error?: string;
}

/** The built-in networks, then the project's own on equal terms. */
export async function listPlayableNetworks(root: string | null): Promise<PlayableNetworkOption[]> {
  const out: PlayableNetworkOption[] = BUILTIN_PLAYABLE_PROFILES
    .map((p) => ({ id: p.id, label: p.label, source: 'builtin' as const }));
  if (!root) return out;
  for (const file of await projectPlatformFiles(root)) {
    const { mod, error, untrusted } = await importPlatformModule(file);
    // A broken or unapproved profile is named rather than dropped.
    const rel = posix(path.relative(root, file));
    if (untrusted) {
      const id = path.basename(file, '.mjs');
      if (!out.some((p) => p.id === id)) {
        out.push({ id, label: path.basename(file), source: 'project', file: rel, error: 'awaiting approval in the Plugins panel' });
      }
      continue;
    }
    if (error) {
      const id = path.basename(file, '.mjs');
      if (!out.some((p) => p.id === id)) out.push({ id, label: path.basename(file), source: 'project', file: rel, error });
      continue;
    }
    if (!mod || mod.kind !== 'playable') continue;
    out.push({ id: mod.id, label: mod.label, source: 'project', file: rel });
  }
  return out;
}

/**
 * Built-ins first, then the project's. No id gives the generic profile; an id that
 * resolves to nothing gives null, and the caller decides how to report it.
 */
export async function loadPlayableProfile(root: string | null, id: string | undefined): Promise<PlayableAdProfile | null> {
  if (!id) return genericPlayableProfile;
  const builtin = builtinPlayableProfile(id);
  if (builtin) return builtin;
  if (!root) return null;
  for (const file of await projectPlatformFiles(root)) {
    const { mod } = await importPlatformModule(file);
    if (!mod || mod.kind !== 'playable' || mod.id !== id) continue;
    // Field by field so stray keys or mini-game fields never reach the export.
    return {
      id: mod.id,
      label: mod.label,
      maxBytes: mod.maxBytes as number,
      limitNote: mod.limitNote as string,
      maxHtmlBytes: mod.maxHtmlBytes,
      delivery: mod.delivery,
      zipFileName: mod.zipFileName,
      allowedExternalScripts: mod.allowedExternalScripts,
      requiredSdk: mod.requiredSdk,
      configOrientationField: mod.configOrientationField,
      deliveryNote: mod.deliveryNote,
      emitHead: mod.emitHead,
      emitBody: mod.emitBody,
      emitZipFiles: mod.emitZipFiles,
      emitBridge: mod.emitBridge,
    };
  }
  return null;
}

// =============================================================================
// The catalog
// =============================================================================

/** Built-ins first, then the project's own, each with its readiness probed. */
export async function listPlatforms(
  root: string | null, dirs: PlatformRuntimeDirs, engineVersion: string,
  /** Passed in rather than probed so the export gets the same answers as the dialog. */
  toolchains: AotToolchains,
): Promise<PlatformStatus[]> {
  const out: PlatformStatus[] = BUILTIN_PLATFORMS.map((id) => ({
    id,
    source: 'builtin' as const,
    ...builtinReadiness(id, dirs, engineVersion),
  }));

  if (!root) return out;

  for (const file of await projectPlatformFiles(root)) {
    const { mod, error, untrusted } = await importPlatformModule(file);
    if (untrusted) {
      out.push({
        id: path.basename(file, '.mjs'),
        source: 'project',
        ready: false,
        label: path.basename(file),
        needsTrust: true,
      });
      continue;
    }
    if (error || !mod) {
      out.push({
        id: path.basename(file, '.mjs'),
        source: 'project',
        ready: false,
        label: path.basename(file),
        error,
      });
      continue;
    }
    // A playable network is chosen inside the built-in `playable` target, not as a row.
    if (mod.kind === 'playable') continue;
    const wasmDir = mod.wasmDir
      ? (path.isAbsolute(mod.wasmDir) ? mod.wasmDir : path.join(root, mod.wasmDir))
      : dirs[mod.engineBuild ?? (mod.preset === 'openpaas' ? 'quickgame' : 'minigame')];
    // Caught here: the export would bundle fine and then fail to resolve the import.
    if (mod.runtimeProfile) {
      const abs = path.isAbsolute(mod.runtimeProfile) ? mod.runtimeProfile : path.join(root, mod.runtimeProfile);
      if (![abs, `${abs}.ts`, `${abs}.js`, `${abs}.mjs`].some(existsSync)) {
        out.push({
          id: mod.id,
          source: 'project',
          ready: false,
          label: mod.label,
          error: `runtimeProfile "${mod.runtimeProfile}" does not exist`,
        });
        continue;
      }
    }
    const glues = mod.engineGlueCandidates ?? MINIGAME_PROFILE_DEFAULTS.engineGlueCandidates;
    const ready = glues.some((g) => existsSync(path.join(wasmDir, g)));
    out.push({
      id: mod.id,
      source: 'project',
      ready,
      label: mod.label,
      blurb: mod.blurb,
      defaultOut: mod.defaultOut ?? `dist-${mod.id}`,
      sizeBudgets: mod.sizeBudgets,
      prereq: ready
        ? undefined
        // No command: the editor does not know how this project builds its runtime.
        : { kind: 'runtime-missing', dir: posix(path.relative(root, wasmDir) || wasmDir), looked: [...glues] },
    });
  }

  return withAotPrereq(out, root, toolchains);
}

export interface AotToolchains {
  /** For a module that shares the engine's memory. */
  emcc: string | null;
  /** The host's own C compiler, for a library a native host loads. */
  cc: string | null;
  /** Whether the Android NDK is present. Absent: not probed. */
  ndk?: boolean;
}

/**
 * Marks targets whose export would compile systems this machine cannot build; the
 * module ships inside the package. A row already blocked keeps its harder answer.
 */
function withAotPrereq(
  rows: PlatformStatus[], root: string, toolchains: AotToolchains,
): PlatformStatus[] {
  if (!promisesCompilation(root)) return rows;
  for (const row of rows) {
    if (!row.ready) continue;
    const target = compileTargetFor(row.id);
    // `linked` is compiled by Xcode, with the app.
    if (target === null || target === 'linked') continue;
    // Each target checks only its own compiler; Android's is the NDK, not cc.
    const android = row.id === 'android';
    if (target === 'wasm' ? toolchains.emcc : android ? toolchains.ndk !== false : toolchains.cc) continue;
    row.ready = false;
    row.prereq = { kind: 'toolchain-missing', tool: target === 'wasm' ? 'emsdk' : android ? 'ndk' : 'hostcc' };
  }
  return rows;
}
