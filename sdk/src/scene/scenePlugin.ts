// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    scenePlugin.ts
 * @brief   Plugin that provides scene management capabilities
 */

import type { App, Plugin } from '../app/app';
import { SceneManager, SceneManagerState } from './sceneManager';
import { SceneStreaming, SceneStreamingController } from './sceneStreaming';
import { worldResidencyPlugin } from '../residency/residencyPlugin';
import { defineSystem, Schedule, GetWorld } from '../ecs/system';
import { Res, ResMut, Time } from '../ecs/resource';
import { Transform, type TransformData } from '../ecs/component';
import { playModeOnly } from '../ecs/env';
import { renderWorldPosition } from '../render/renderWorldPosition';
import type { SystemDef } from '../ecs/system';
import type { World } from '../ecs/world';
import { log } from '../util/logger';
import { ensureSceneAiRegistrations } from './ai-builtins';

const sceneTransitionSystem = defineSystem(
    [ResMut(SceneManager), Res(Time)],
    (scenesRes, time) => {
        const mgr = scenesRes.get();
        mgr.updateTransition(time.delta);
    },
    { name: 'SceneTransitionSystem' }
);

// Sample the follow entity in world space after movement, like manifest residency.
export const sceneStreamingSystem = defineSystem(
    [Res(SceneStreaming), GetWorld()],
    (streaming: SceneStreamingController, world: World) => {
        const focus = streaming.getFocusEntity();
        if (focus != null && world.valid(focus) && world.has(focus, Transform)) {
            world.ensureTransformsComposed();
            const t = world.get(focus, Transform) as TransformData;
            const at = renderWorldPosition(world, focus, t);
            streaming.setFocus(at.x, at.y, at.z);
        }
        streaming.update();
    },
    // The focus entity is chosen at runtime, so it is read through the World rather than queried.
    { name: 'SceneStreamingSystem', touches: { reads: ['Transform'] } }
);

export const sceneManagerPlugin: Plugin = {
    name: 'sceneManager',
    profileDomain: 'scene',
    cleanup(app: App): void {
        if (app.hasResource(SceneManager)) app.getResource(SceneManager).reset();
    },
    build(app: App): void {
        ensureSceneAiRegistrations();
        const state = new SceneManagerState(app);
        app.insertResource(SceneManager, state);
        app.insertResource(SceneStreaming, new SceneStreamingController(state, undefined, app.world));
        // A cell is an additive scene, so residency rides with scenes rather than
        // being wired separately into each app assembly.
        app.addPlugin(worldResidencyPlugin);

        const initSystem: SystemDef = {
            _id: Symbol('SceneInitSystem'),
            _name: 'SceneInitSystem',
            _params: [],
            _fn: () => {
                const manager = app.getResource(SceneManager);
                const initial = manager.getInitial();
                if (initial) {
                    manager.load(initial).catch(err => {
                        log.error('scene', 'Failed to load initial scene', err);
                    });
                }
            },
        };

        app.addSystemToSchedule(Schedule.Startup, initSystem);
        app.addSystemToSchedule(Schedule.Last, sceneTransitionSystem);
        app.addSystemToSchedule(Schedule.PostUpdate, sceneStreamingSystem, { runIf: playModeOnly });
    },
};
