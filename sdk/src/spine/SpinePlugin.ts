// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Plugin } from '../app/app';
import type { App } from '../app/app';
import { defineResource, Time } from '../ecs/resource';
import { Schedule } from '../ecs/system';
import type { SystemDef } from '../ecs/system';
import type { Entity } from '../types';
import { SpineManager, type SpineVersion } from './SpineManager';
import type { SpineModuleFactory, SpineWasmModule } from './SpineModuleLoader';
import { SPINE_VERSIONS, spineModuleId } from '../sideModules';
import { engineApi } from '../ecs/bridge/engineApi';
import { AnimatorController } from '../animation/Animator';
import { SpineAnimation } from '../ecs/component';
import { SkeletalEnableMirror } from '../skeletal/enableSync';
import { addSkeletalSubmit } from '../skeletal/submitDomains';

export type SpineEventType = 'start' | 'interrupt' | 'end' | 'complete' | 'event';

export interface SpineEvent {
    entity: Entity;
    type: SpineEventType;
    track: number;
    animationName: string;
    eventName?: string;
    floatValue?: number;
    intValue?: number;
    stringValue?: string;
}

export interface SpineEventsData {
    readonly events: readonly SpineEvent[];
}

export const SpineEvents = defineResource<SpineEventsData>({ events: [] }, 'SpineEvents');

/**
 * Spine playback, as `Res(Spine)` hands it over; present once the app has a
 * {@link SpineManager}. Reached through the `esengine/spine` entry, since the
 * runtime is a side module a project opts into.
 *
 * @beta
 */
export const Spine = defineResource<SpineManager>(null!, 'Spine');

const SPINE_TYPE_MAP: Record<number, SpineEventType | null> = {
    0: 'start',
    1: 'interrupt',
    2: 'end',
    3: 'complete',
    4: null,
    5: 'event',
};

export function spinePlugin(manager?: SpineManager): SpinePlugin {
    return new SpinePlugin(manager);
}

export class SpinePlugin implements Plugin {
    name = 'spine';
    private spineManager_: SpineManager | null;
    private managerFromHost_ = false;
    private app_: App | null = null;
    private despawnUnsub_: (() => void) | null = null;
    private offDisconnect_: (() => void) | null = null;
    private releaseSubmit_: (() => void) | null = null;
    private readonly enableMirror_ = new SkeletalEnableMirror(SpineAnimation);

    /** Pass a manager for headless runs and tests; otherwise {@link build} makes
     *  one from the app's {@link App.sideModules} host. */
    constructor(manager?: SpineManager) {
        this.spineManager_ = manager ?? null;
    }

    get spineManager(): SpineManager | null {
        return this.spineManager_;
    }

    setSpineManager(manager: SpineManager): void {
        if (manager !== this.spineManager_) {
            if (this.managerFromHost_) this.spineManager_?.dispose();
            this.enableMirror_.clear();
            this.managerFromHost_ = false;
        }
        this.spineManager_ = manager;
        if (this.app_) {
            const app = this.app_;
            app.insertResource(Spine, manager);
            this.wireSubmit_(app);
            this.wireAnimatorDriver_(app);
        }
    }

    // Registered once and reads this.spineManager_ live, so a manager swap does
    // not stack a second callback that double-submits.
    private wireSubmit_(app: App): void {
        if (this.releaseSubmit_) return;
        this.releaseSubmit_ = addSkeletalSubmit(app, () => this.spineManager_, (core, registry, include) => {
            this.spineManager_?.submitMeshes(registry, (e: Entity) =>
                (app.world.tryGet(e, SpineAnimation)?.material as number | undefined) ?? 0, include, core);
        });
    }

    build(app: App): void {
        this.app_ = app;
        const isActive = (e: Entity) => app.world.isEntityActive(e);
        const coreModule = engineApi(app);

        if (!this.spineManager_ && app.sideModules && coreModule) {
            const host = app.sideModules;
            const factories = new Map<SpineVersion, SpineModuleFactory>();
            for (const version of SPINE_VERSIONS) {
                factories.set(version, async () => {
                    const m = await host.acquire(spineModuleId(version));
                    if (!m) throw new Error(`spine ${version} module unavailable in this realm`);
                    return m as unknown as SpineWasmModule;
                });
            }
            this.spineManager_ = new SpineManager(coreModule, factories);
            this.managerFromHost_ = true;
        }

        app.insertResource(SpineEvents, { events: [] });

        if (this.spineManager_) {
            app.insertResource(Spine, this.spineManager_);
        }

        this.despawnUnsub_ = app.world.onDespawn((entity: Entity) => {
            this.enableMirror_.forget(entity);
            this.spineManager_?.removeEntity(entity);
        });
        this.offDisconnect_ = app.world.onCoreDisconnect(() => this.resetBindings_());

        const spineUpdateSystem: SystemDef = {
            _id: Symbol('SpineUpdateSystem'),
            _name: 'SpineUpdateSystem',
            _params: [],
            _fn: () => {
                const time = app.getResource(Time);
                const manager = this.spineManager_;
                if (manager) {
                    this.enableMirror_.sync(app.world, manager, isActive);
                    manager.updateAnimations(time.delta, isActive);
                }
                this.collectAndPublishEvents_(app, isActive);
            },
        };

        app.addSystemToSchedule(Schedule.PreUpdate, spineUpdateSystem);

        if (this.spineManager_) {
            this.wireSubmit_(app);
        }
    }

    /** Runs after every plugin has built, when AnimatorController exists if installed. */
    finish(app: App): void {
        this.wireAnimatorDriver_(app);
    }

    private wireAnimatorDriver_(app: App): void {
        if (this.spineManager_ && app.hasResource(AnimatorController)) {
            app.getResource(AnimatorController).setSpineDriver(this.spineManager_);
        }
    }

    /** Unsubscribes and disposes the native backends, so a re-init leaves no
     *  listener on a dead manager and leaks no wasm-side resources. */
    cleanup(): void {
        this.releaseSubmit_?.();
        this.releaseSubmit_ = null;
        this.despawnUnsub_?.();
        this.despawnUnsub_ = null;
        this.offDisconnect_?.();
        this.offDisconnect_ = null;
        this.resetBindings_();
        if (this.managerFromHost_) {
            this.spineManager_ = null;
            this.managerFromHost_ = false;
        }
        this.app_ = null;
    }

    private resetBindings_(): void {
        this.enableMirror_.clear();
        this.spineManager_?.dispose();
    }

    private collectAndPublishEvents_(app: App, isActive: (entity: Entity) => boolean): void {
        const events: SpineEvent[] = [];

        if (this.spineManager_) {
            for (const { entity, raw } of this.spineManager_.collectAllEvents(isActive)) {
                const type = SPINE_TYPE_MAP[raw.type];
                if (type === null || type === undefined) continue;
                const evt: SpineEvent = {
                    entity,
                    type,
                    track: raw.track,
                    animationName: raw.animationName,
                };
                if (type === 'event') {
                    evt.eventName = raw.eventName;
                    evt.floatValue = raw.floatValue;
                    evt.intValue = raw.intValue;
                    evt.stringValue = raw.stringValue;
                }
                events.push(evt);
            }
        }

        app.insertResource(SpineEvents, { events });
    }
}
