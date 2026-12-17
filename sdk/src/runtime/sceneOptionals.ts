// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sceneOptionals.ts
 * @brief   The optional subsystems a scene load reaches, behind a seam so the loader does not import them.
 *
 * `runtimeLoader` is in every package, so anything it imports by value ships everywhere.
 * Signatures use `Parameters<typeof …>` so the seam cannot drift from the real functions.
 */
import type { App } from '../app/app';
import type { Backend } from '../asset/Backend';
import type { SpineManager } from '../spine/SpineManager';
import type { loadSpineAssets, applySpineEntities } from '../spine/loadSpineScene';
import type { DragonBonesManager } from '../dragonbones/DragonBonesManager';
import type {
    loadDragonBonesAssets, applyDragonBonesEntities,
} from '../dragonbones/loadDragonBonesScene';
import type { Physics2DPluginConfig } from '../physics/Physics2DPlugin';
import type { PhysicsWasmModule } from '../physics/PhysicsModuleLoader';
import type { Physics3DWasmModule } from '../physics3d/Physics3DModule';
import type { Physics3DConfig } from '../physics3d/Physics3DSystem';

/** What a scene load needs from Spine, when the build ships it. */
export interface SpineSupport {
    /** The realm's manager, owned by SpinePlugin — null when it is not installed. */
    manager(app: App): SpineManager | null;
    load(...args: Parameters<typeof loadSpineAssets>): ReturnType<typeof loadSpineAssets>;
    apply(...args: Parameters<typeof applySpineEntities>): ReturnType<typeof applySpineEntities>;
}

/** What a scene load needs from DragonBones, when the build ships it. */
export interface DragonBonesSupport {
    acquire(app: App): Promise<DragonBonesManager | null>;
    load(...args: Parameters<typeof loadDragonBonesAssets>): ReturnType<typeof loadDragonBonesAssets>;
    apply(...args: Parameters<typeof applyDragonBonesEntities>): ReturnType<typeof applyDragonBonesEntities>;
}

/** What a scene load needs from 2D physics, when the build ships it. */
export interface PhysicsSupport {
    installed(app: App): boolean;
    install(app: App, config: Physics2DPluginConfig, module: PhysicsWasmModule): void;
}

/** What a scene load needs from 3D physics, when the build ships it. */
export interface Physics3DSupport {
    installed(app: App): boolean;
    /** `config`: what the scene's PhysicsWorld3D asked for, already turned into plugin config. */
    install(app: App, module: Physics3DWasmModule, config?: Partial<Physics3DConfig>): void;
}

/** What a scene load needs from video, when the build ships it. */
export interface VideoSupport {
    /** False when the realm has no VideoPlayer resource to point at the staged file. */
    setRefResolver(app: App, resolve: (ref: string) => string, backend?: Backend): boolean;
}

let spine: SpineSupport | null = null;
let physics: PhysicsSupport | null = null;
let physics3d: Physics3DSupport | null = null;
let video: VideoSupport | null = null;
let dragonBones: DragonBonesSupport | null = null;

/** Called by each subsystem's `support.ts`, which an entry or a subpath calls. */
export function setSceneOptionals(support: {
    spine?: SpineSupport;
    dragonBones?: DragonBonesSupport;
    physics?: PhysicsSupport;
    physics3d?: Physics3DSupport;
    video?: VideoSupport;
}): void {
    if (support.spine) spine = support.spine;
    if (support.dragonBones) dragonBones = support.dragonBones;
    if (support.physics) physics = support.physics;
    if (support.physics3d) physics3d = support.physics3d;
    if (support.video) video = support.video;
}

/** Each getter is null in a build that does not ship the subsystem; a scene using it then loads without it. */
export const spineSupport = (): SpineSupport | null => spine;

export const dragonBonesSupport = (): DragonBonesSupport | null => dragonBones;

export const physicsSupport = (): PhysicsSupport | null => physics;

export const physics3dSupport = (): Physics3DSupport | null => physics3d;

export const videoSupport = (): VideoSupport | null => video;

/**
 * Which optional subsystems this build ships, for diagnostics. Exported so a test can
 * read the shipped bundle: the SDK suite imports `src` and cannot see a bundler dropping a registration.
 */
export function shippedOptionalSubsystems(): string[] {
    return [
        spine && 'spine',
        dragonBones && 'dragonBones',
        physics && 'physics',
        physics3d && 'physics3d',
        video && 'video',
    ].filter((s): s is string => typeof s === 'string');
}
