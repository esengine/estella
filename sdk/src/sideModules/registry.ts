// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    registry.ts
 * @brief   The single source of truth mapping an optional native module to its
 *          shipped artifacts and emscripten glue convention, shared by every
 *          transport and exporter.
 */
import { log } from '../util/logger';

/** Spine skeleton format versions Estella ships a dedicated runtime for. */
export type SpineVersion = '2.1' | '3.8' | '4.1' | '4.2' | '4.3';

/** The modules the engine itself builds and ships. */
export type BuiltinSideModuleId =
    'physics' | 'physics3d' | 'physics3d:physx' | 'basis' | 'videodec' | 'dragonbones' | `spine:${SpineVersion}`;

/**
 * Identifies an optional native module. Open: a project module in
 * `.esengine/modules/<id>/` flows through acquisition, export and every
 * transport like a built-in, so third-party runtimes get mini-game staging and
 * playable inlining for free. Nothing branches on the value.
 */
export type SideModuleId = BuiltinSideModuleId | (string & {});

export interface SideModuleDescriptor {
    /** Artifact base name: the glue is `<file>.js`, the binary `<file>.wasm`. */
    file: string;
    /**
     * Global the glue assigns its factory to (`MODULARIZE` + `EXPORT_NAME`).
     * Absent: the glue is an ES6 module whose `default` is the factory.
     */
    globalName?: string;
}

export const SIDE_MODULES: Record<BuiltinSideModuleId, SideModuleDescriptor> = {
    physics: { file: 'physics' },
    // The 3D world (Jolt). A separate module from the 2D one on purpose: the two
    // never share a solver, and a 2D project should not carry a 3D one's weight.
    physics3d: { file: 'physics3d', globalName: 'ESPhysics3DModule' },
    // The same 3D surface over PhysX, the second 3D solver: same entry points,
    // same factory name. A project picks one backend and ships one.
    'physics3d:physx': { file: 'physics3d-physx', globalName: 'ESPhysics3DModule' },
    // Basis Universal KTX2 transcoder — compressed textures decode to a
    // GPU format on demand. MODULARIZE glue with a named EXPORT_NAME, like spine.
    basis: { file: 'basis', globalName: 'ESBasisModule' },
    // MPEG-1 software video decoder (pl_mpeg) — the engine-owned decode path
    // behind the wasm video backend on runtimes without a reliable native decoder.
    videodec: { file: 'videodec', globalName: 'ESVideoModule' },
    // One entry, not one per version: the DragonBones format is frozen, so there
    // is no second runtime for a version suffix to tell apart.
    dragonbones: { file: 'dragonbones', globalName: 'ESDragonBonesModule' },
    'spine:2.1': { file: 'spine21', globalName: 'ESSpineModule' },
    'spine:3.8': { file: 'spine38', globalName: 'ESSpineModule' },
    'spine:4.1': { file: 'spine41', globalName: 'ESSpineModule' },
    'spine:4.2': { file: 'spine42', globalName: 'ESSpineModule' },
    'spine:4.3': { file: 'spine43', globalName: 'ESSpineModule' },
};

/** The 3D physics backends a project can choose (Project Settings → Physics). */
export type Physics3DBackend = 'jolt' | 'physx';

/** The side module that implements the 3D world for `backend`; Jolt when unset. */
export function physics3dModuleId(backend?: Physics3DBackend): BuiltinSideModuleId {
    return backend === 'physx' ? 'physics3d:physx' : 'physics3d';
}

export const SPINE_VERSIONS: readonly SpineVersion[] = ['2.1', '3.8', '4.1', '4.2', '4.3'];

/** The {@link SideModuleId} carrying a given spine skeleton version. */
export function spineModuleId(version: SpineVersion): SideModuleId {
    return `spine:${version}`;
}

/** Modules a project supplied, keyed by id. Separate from the built-in table so
 *  a project can never redefine `physics` out from under the engine. */
const projectModules = new Map<string, SideModuleDescriptor>();

/**
 * Declare a module the engine did not build. The runtime calls it from the
 * packaged config; public for embedding hosts. Engine-owned ids are refused so
 * an id never means two binaries depending on load order.
 */
export function registerSideModule(id: string, descriptor: SideModuleDescriptor): void {
    if (id in SIDE_MODULES) {
        log.warn('sidemodule', `ignoring a project module named "${id}" — that id belongs to the engine`);
        return;
    }
    projectModules.set(id, descriptor);
}

/** How every transport and the exporters resolve an id. Built-ins win. */
export function sideModuleDescriptor(id: SideModuleId): SideModuleDescriptor | undefined {
    return SIDE_MODULES[id as BuiltinSideModuleId] ?? projectModules.get(id);
}

/** The ids a project declared — what an editor or a diagnostic lists. */
export function projectSideModuleIds(): string[] {
    return [...projectModules.keys()];
}

/** Drop every project-declared module. Realm teardown: a reloaded play session
 *  must not inherit the previous project's modules. */
export function clearProjectSideModules(): void {
    projectModules.clear();
}
