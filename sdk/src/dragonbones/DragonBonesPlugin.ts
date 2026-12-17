// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    dragonbones/DragonBonesPlugin.ts
 * @brief   Wires the DragonBones manager into an App: resource, tick, submit and teardown.
 *
 * The side module is fetched only when something asks for the manager, so a
 * project without DragonBones never pays the wasm instantiation.
 */
import type { App, Plugin } from '../app/app';
import { Schedule } from '../ecs/system';
import type { SystemDef } from '../ecs/system';
import type { Entity } from '../types';
import { defineResource, Time } from '../ecs/resource';
import { DragonBonesAnimation } from '../ecs/component';
import { SkeletalEnableMirror } from '../skeletal/enableSync';
import { DragonBonesManager } from './DragonBonesManager';
import { DragonBonesModuleController } from './DragonBonesController';
import { wrapDragonBonesModule, type DragonBonesWasmModule } from './DragonBonesModuleLoader';
import { log } from '../util/logger';
import { addSkeletalSubmit } from '../skeletal/submitDomains';

/** Reach the manager from a system or from gameplay code. Null until acquired. */
export const DragonBones = defineResource<DragonBonesManager | null>(null, 'DragonBones');

export class DragonBonesPlugin implements Plugin {
    name = 'dragonbones';
    private manager_: DragonBonesManager | null;
    private app_: App | null = null;
    private despawnUnsub_: (() => void) | null = null;
    private offDisconnect_: (() => void) | null = null;
    private acquiring_: Promise<DragonBonesManager | null> | null = null;
    private releaseSubmit_: (() => void) | null = null;
    /** Carries DragonBonesAnimation.enabled into the manager (skeletal/enableSync). */
    private readonly enableMirror_ = new SkeletalEnableMirror(DragonBonesAnimation);

    /** Pass a manager for headless use or tests; otherwise it is built on demand. */
    constructor(manager?: DragonBonesManager) {
        this.manager_ = manager ?? null;
    }

    get manager(): DragonBonesManager | null {
        return this.manager_;
    }

    /**
     * Load the side module and build the manager, once. Concurrent callers share
     * one in-flight promise so two wasm modules never compete for the skeletons.
     */
    acquire(): Promise<DragonBonesManager | null> {
        if (this.manager_) return Promise.resolve(this.manager_);
        if (this.acquiring_) return this.acquiring_;

        const app = this.app_;
        const host = app?.sideModules;
        if (!app || !host) return Promise.resolve(null);

        const pending = host.acquire('dragonbones')
            .then(module => {
                if (this.acquiring_ !== pending) return null;
                if (!module) {
                    log.warn('dragonbones', 'module unavailable in this realm');
                    return null;
                }
                const raw = module as unknown as DragonBonesWasmModule;
                const manager = new DragonBonesManager(
                    new DragonBonesModuleController(raw, wrapDragonBonesModule(raw)));
                this.manager_ = manager;
                app.insertResource(DragonBones, manager);
                return manager;
            })
            .catch((err: unknown) => {
                log.warn('dragonbones', `module failed to load: ${String(err)}`);
                return null;
            })
            .finally(() => {
                if (this.acquiring_ === pending) this.acquiring_ = null;
            });
        this.acquiring_ = pending;
        return pending;
    }

    build(app: App): void {
        this.app_ = app;
        const isActive = (e: Entity) => app.world.isEntityActive(e);
        app.insertResource(DragonBones, this.manager_);

        this.despawnUnsub_ = app.world.onDespawn((entity: Entity) => {
            this.enableMirror_.forget(entity);
            this.manager_?.removeEntity(entity);
        });
        this.offDisconnect_ = app.world.onCoreDisconnect(() => this.resetBindings_());

        // Reads this.manager_ live so a lazily acquired manager is picked up
        // without a second, double-submitting callback.
        this.releaseSubmit_ = addSkeletalSubmit(app, () => this.manager_, (core, registry, include) => {
            this.manager_?.submitMeshes(core, registry, (e) =>
                (app.world.tryGet(e, DragonBonesAnimation)?.material as number | undefined) ?? 0, include);
        });

        // Nothing else carries DragonBonesAnimation.enabled into the manager.
        const updateSystem: SystemDef = {
            _id: Symbol('DragonBonesUpdateSystem'),
            _name: 'DragonBonesUpdateSystem',
            _params: [],
            _fn: () => {
                const time = app.getResource(Time);
                const manager = this.manager_;
                if (!manager) return;
                this.enableMirror_.sync(app.world, manager, isActive);
                manager.updateAnimations(time?.delta ?? 0, isActive);
            },
        };
        // PreUpdate: poses must be current before anything reads a bone or bounds.
        app.addSystemToSchedule(Schedule.PreUpdate, updateSystem);
    }

    /**
     * Drop the despawn subscription and free every skeleton, so a re-init leaves
     * no listener on a dead manager and no unreachable armatures.
     */
    cleanup(): void {
        this.releaseSubmit_?.();
        this.releaseSubmit_ = null;
        this.app_ = null;
        this.despawnUnsub_?.();
        this.despawnUnsub_ = null;
        this.offDisconnect_?.();
        this.offDisconnect_ = null;
        this.resetBindings_();
        this.manager_ = null;
    }

    private resetBindings_(): void {
        this.acquiring_ = null;
        this.enableMirror_.clear();
        this.manager_?.dispose();
    }
}

export const dragonBonesPlugin = (): DragonBonesPlugin => new DragonBonesPlugin();
