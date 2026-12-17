// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    engineInstalls.ts
 * @brief   Which engine modules a package installs; the one answer the web and mini-game exports share.
 *
 * A lean entry carries no optional subsystem; a package gets each back by importing its subpath. The evidence is
 * a component in a scene, an asset extension, a wasm side module, or an import in the game's scripts.
 */
import { SUBSYSTEM_INSTALL, type Subsystem } from '../project/targetSupport';
import type { ModuleChoice, ProjectFeatures } from '../project/format';
import { ESENGINE_SUBPATHS } from './engineSubpaths';

/** Subsystems a scene names by asset rather than by component, such as the `.esgraph` of a script graph. */
const ASSET_SUBPATH: Readonly<Record<string, string>> = {
    '.esgraph': 'esengine/logic',
    // A shipped picture source is drawn into a texture on the device (sdk asset/textureRecipe.ts).
    '.esimage': 'esengine/image',
    // A sound source is synthesized where it loads.
    '.essound': 'esengine/sound',
    '.esmusic': 'esengine/sound',
    '.esanimator': 'esengine/skeletal-animation',
    '.esavatar': 'esengine/skeletal-animation',
    '.estimeline': 'esengine/timeline',
    '.esfsm': 'esengine/ai',
    '.esbt': 'esengine/ai',
};

/** Subsystems whose evidence is the wasm side module they pull in. Spine is matched by prefix in engineInstalls. */
const SIDE_MODULE_SUBPATH: Readonly<Record<string, string>> = {
    physics: 'esengine/physics',
    physics3d: 'esengine/physics3d',
    dragonbones: 'esengine/dragonbones',
};

/**
 * Side-module ids a project forced in. A module reached only from a script leaves no trace for the wasm scan, and
 * shipping its JS without the binary fails at the first spawn.
 */
export function forcedSideModules(
    choices: Readonly<Record<string, ModuleChoice>>,
): readonly string[] {
    return Object.entries(SIDE_MODULE_SUBPATH)
        .filter(([, subpath]) => choices[subpath] === 'include')
        .map(([id]) => id);
}

/**
 * What a project says it wants, keyed by subpath, with `features.physics.enabled` read as an `include` of
 * `esengine/physics`.
 */
export function moduleChoices(
    features: ProjectFeatures | undefined,
    /** Per-target overrides laid over the project's own. Omit for the project-wide answer. */
    perPlatform?: Readonly<Record<string, ModuleChoice>>,
): Readonly<Record<string, ModuleChoice>> {
    const out: Record<string, ModuleChoice> = { ...(features?.modules ?? {}) };
    // Only where `modules` is silent: a project that sets both means the one it was last edited with.
    if (features?.physics?.enabled && out['esengine/physics'] === undefined) {
        out['esengine/physics'] = 'include';
    }
    return { ...out, ...(perPlatform ?? {}) };
}

/** A module the project refused that its own content uses. */
export interface ExcludedInUse {
    specifier: string;
    /** What said the project uses it, for a message someone can act on. */
    evidence: string;
}

export function engineModuleRefusalMessage({ specifier, evidence }: ExcludedInUse): string {
    return `${specifier} is excluded in Project Settings, and this build uses it — ${evidence}. Set it to Auto or Include, or remove the use.`;
}

/** What a project's content and code say it needs; an export passes the kinds of evidence it can see. */
export interface EngineInstallEvidence {
    /** Subsystems the cooked scenes and prefabs put in use. */
    subsystems?: Iterable<Subsystem>;
    /** Project-relative paths the cook included, read for their extensions. */
    assetPaths?: Iterable<string>;
    sideModuleIds?: Iterable<string>;
    /** Bare `esengine/*` specifiers the game's own bundles import. */
    scriptImports?: Iterable<string>;
    /** From {@link moduleChoices}. */
    choices?: Readonly<Record<string, ModuleChoice>>;
    /** A development build that names an editor to connect to. */
    debugChannel?: boolean;
}

export interface EngineInstallPlan {
    /** True when every subsystem in use has a subpath that installs it. */
    lean: boolean;
    /** Sorted. */
    subpaths: readonly string[];
    /** Modules the project excluded that its content uses anyway. An export with any of these must fail rather
     *  than ship a package missing part of a scene. */
    refused: readonly ExcludedInUse[];
}

function extensionOf(p: string): string {
    const slash = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    const dot = p.lastIndexOf('.');
    return dot > slash ? p.slice(dot).toLowerCase() : '';
}

/** The module this asset's extension installs, or null. The settings page reads it so both attribute alike. */
export function moduleForAsset(path: string): string | null {
    return ASSET_SUBPATH[extensionOf(path)] ?? null;
}

/**
 * The engine modules this package installs. `lean` is false when something in use has no subpath (video): that
 * project takes the whole entry, and the subpath list stops mattering.
 */
export function engineInstalls(evidence: EngineInstallEvidence): EngineInstallPlan {
    // Subpath -> the first evidence of use, so a refusal can name it.
    const why = new Map<string, string>();
    const saw = (subpath: string, evidenceOf: string): void => {
        if (!why.has(subpath)) why.set(subpath, evidenceOf);
    };
    let lean = true;
    for (const subsystem of evidence.subsystems ?? []) {
        const install = SUBSYSTEM_INSTALL[subsystem];
        if (install === 'base') continue;
        if (install === 'whole-entry') { lean = false; continue; }
        saw(install, `a ${subsystem} component in the content`);
    }
    for (const p of evidence.assetPaths ?? []) {
        const subpath = ASSET_SUBPATH[extensionOf(p)];
        if (subpath) saw(subpath, p);
    }
    for (const id of evidence.sideModuleIds ?? []) {
        // Spine's module id carries its runtime version.
        const subpath = id.startsWith('spine:') ? 'esengine/spine' : SIDE_MODULE_SUBPATH[id];
        if (subpath) saw(subpath, `the "${id}" side module`);
    }
    for (const specifier of evidence.scriptImports ?? []) {
        // A script may import a subpath no content mentions, such as a tilemap built in code.
        if (specifier in ESENGINE_SUBPATHS) saw(specifier, `a project script imports "${specifier}"`);
    }

    if (evidence.debugChannel) saw('esengine/debug-channel', 'a development build that names an editor');

    const choices = evidence.choices ?? {};
    const refused: ExcludedInUse[] = [];
    const subpaths = new Set<string>();
    for (const [specifier, evidenceOf] of why) {
        if (choices[specifier] === 'exclude') refused.push({ specifier, evidence: evidenceOf });
        else subpaths.add(specifier);
    }
    // `include` is for what no evidence reaches, such as a module loaded by a name no bundler resolves.
    // Only published subpaths count, so a typo stages nothing.
    for (const [specifier, choice] of Object.entries(choices)) {
        if (choice === 'include' && specifier in ESENGINE_SUBPATHS) subpaths.add(specifier);
    }
    return { lean, subpaths: [...subpaths].sort(), refused };
}
