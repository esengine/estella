// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    projectModules.ts
 * @brief   Optional wasm modules a project supplies: the third-party half of `sdk/src/sideModules/registry.ts`.
 *
 * Declared on disk, they are staged like the engine's own side modules:
 *
 *          .esengine/modules/<id>/
 *            module.json          { "file": "rive", "globalName": "RiveModule" }
 *            web/rive.js  rive.wasm      ← web, desktop, playable
 *            wechat/rive.js  rive.wasm   ← every mini-game vendor
 *
 * A mini-game needs its own emscripten build (WXWebAssembly glue, another es-target). A module with no build for
 * the target is a warning, not a failure. Staged ids go into game.config.json for the runtime.
 */
import { readFile, readdir, cp, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isNativePlatform, type ExportPlatform } from '../project/platforms';

export const PROJECT_MODULES_DIR = path.join('.esengine', 'modules');

export interface ProjectModule {
    /** Directory name = the `SideModuleId` a game passes to `acquire`. */
    id: string;
    /** Artifact base name: the glue is `<file>.js`, the binary `<file>.wasm`. */
    file: string;
    /** Global the emscripten glue assigns its factory to (`EXPORT_NAME`); absent when the glue is an ES module
     *  whose default export is the factory. */
    globalName?: string;
    /** Absolute directory of the build for the platform asked about, or null when there is none. */
    buildDir: string | null;
}

/**
 * Which build directories serve a target, in lookup order. `web` covers desktop and playable; mini-game vendors
 * share `wechat`, and a vendor whose runtime differs can have its own directory by id, checked first.
 */
function buildDirNames(platform: ExportPlatform): string[] {
    if (platform === 'web' || platform === 'desktop' || platform === 'playable') return ['web'];
    if (platform === 'wechat') return ['wechat'];
    // Never the web build: its glue expects WebAssembly, which a mini-game host does not have.
    return [platform, 'wechat'];
}

interface ModuleManifest {
    file?: string;
    globalName?: string;
}

/** Every module a project declares, with the build that serves `platform` resolved (or null). */
export async function loadProjectModules(root: string, platform: ExportPlatform): Promise<ProjectModule[]> {
    const dir = path.join(root, PROJECT_MODULES_DIR);
    if (!existsSync(dir)) return [];
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    const modules: ProjectModule[] = [];
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const moduleDir = path.join(dir, entry.name);
        let manifest: ModuleManifest = {};
        try {
            manifest = JSON.parse(await readFile(path.join(moduleDir, 'module.json'), 'utf8')) as ModuleManifest;
        } catch {
            // No manifest: the artifact base defaults to the directory name.
        }
        const file = typeof manifest.file === 'string' && manifest.file !== '' ? manifest.file : entry.name;
        const buildDir = buildDirNames(platform)
            .map((name) => path.join(moduleDir, name))
            .find((candidate) => existsSync(path.join(candidate, `${file}.js`))) ?? null;
        const module: ProjectModule = { id: entry.name, file, buildDir };
        if (typeof manifest.globalName === 'string' && manifest.globalName !== '') {
            module.globalName = manifest.globalName;
        }
        modules.push(module);
    }
    return modules;
}

/**
 * What goes into `game.config.json` so the runtime can resolve these ids. Only staged modules are declared, so
 * `acquire` reports an unsupported target rather than a missing artifact.
 */
export function sideModuleDeclarations(
    modules: readonly ProjectModule[],
    platform: ExportPlatform,
): Array<{ id: string; file: string; globalName?: string }> {
    if (isNativePlatform(platform)) return [];
    return modules
        .filter((m) => m.buildDir)
        .map((m) => (m.globalName ? { id: m.id, file: m.file, globalName: m.globalName } : { id: m.id, file: m.file }));
}

/**
 * Stage each module's glue and binary into the package's `wasm/` directory, beside the engine's own. Returns
 * warnings naming modules with no build for this target, which would otherwise fail on a device.
 */
export async function stageProjectModules(
    modules: readonly ProjectModule[],
    wasmOutDir: string,
    platform: ExportPlatform,
    /** Rewrites the glue on the way in; mini-game hosts reject syntax emscripten emits (`?.`, `??`). */
    transformJs?: (code: string) => Promise<string>,
): Promise<string[]> {
    const warnings: string[] = [];
    const staged = modules.filter((m) => m.buildDir);
    if (isNativePlatform(platform)) {
        if (modules.length > 0) {
            warnings.push(`Project modules (${modules.map((m) => m.id).join(', ')}) are not packaged for `
                + 'native targets — the native host links its modules into the app binary, so one shipped '
                + 'with the content has no way to load. Build it into your native host instead.');
        }
        return warnings;
    }
    if (staged.length > 0) await mkdir(wasmOutDir, { recursive: true });
    for (const m of modules) {
        if (!m.buildDir) {
            warnings.push(`The project module "${m.id}" has no build for ${platform} `
                + `(looked for ${buildDirNames(platform).map((d) => `${d}/${m.file}.js`).join(' or ')} under `
                + `${PROJECT_MODULES_DIR}/${m.id}/) — it was not packaged, and acquiring it will fail at runtime.`);
            continue;
        }
        for (const ext of ['.js', '.wasm']) {
            const from = path.join(m.buildDir, `${m.file}${ext}`);
            if (!existsSync(from)) {
                // A build may embed the binary in the glue, so a missing .wasm is not fatal.
                if (ext === '.wasm') continue;
                warnings.push(`The project module "${m.id}" is missing ${m.file}${ext} in ${m.buildDir}.`);
                continue;
            }
            const to = path.join(wasmOutDir, `${m.file}${ext}`);
            if (ext === '.js' && transformJs) await writeFile(to, await transformJs(await readFile(from, 'utf8')));
            else await cp(from, to);
        }
    }
    return warnings;
}
