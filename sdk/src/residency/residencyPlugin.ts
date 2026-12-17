// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    residencyPlugin.ts
 * @brief   Runs residency after everything that moves a source, from composed world positions.
 */

import type { App, Plugin } from '../app/app';
import { setAppHostPaused } from '../app/hostPause';
import { bakesOf } from '../runtime/bakes';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { SceneManager } from '../scene/sceneManager';
import { WorldStreaming, WorldStreamer } from './WorldStreamer';
import { WorldMemory, WorldMemoryRes } from './worldMemory';
import { manifestPlane, planeSecond, type ResidencySource } from './cells';
import { WorldStreamingSource, type WorldStreamingSourceData } from './components';
import { defineSystem, Schedule, GetWorld } from '../ecs/system';
import { Res } from '../ecs/resource';
import { SceneOwner, Transform, type TransformData } from '../ecs/component';
import { playModeOnly } from '../ecs/env';
import type { World } from '../ecs/world';

/** Samples every enabled source and hands the list to the streamer, which unions their demand. */
export const worldResidencySystem = defineSystem(
    [Res(WorldStreaming), GetWorld()],
    (streamer: WorldStreamer, world: World) => {
        if (streamer.manifest === null) return;
        // Keep running through the streamer's own hold, or it could never release it; wait through the game's pause.
        if (streamer.pausedWithoutHold()) return;
        // A source parented to a rig needs its composed position (a no-op unless invalidated).
        world.ensureTransformsComposed();
        const plane = manifestPlane(streamer.manifest);
        const sources: ResidencySource[] = [];
        for (const entity of world.getEntitiesWithComponents([WorldStreamingSource, Transform])) {
            const source = world.get(entity, WorldStreamingSource) as WorldStreamingSourceData;
            if (!source.enabled) continue;
            if (streamer.sourceSceneAllowed) {
                const owner = world.tryGet(entity, SceneOwner)?.scene;
                if (owner && !streamer.sourceSceneAllowed(owner)) continue;
            }
            const transform = world.get(entity, Transform) as TransformData;
            const at = renderWorldPosition(world, entity, transform);
            sources.push({
                x: at.x,
                z: planeSecond(at, plane),
                loadRadius: source.loadRadius,
                unloadRadius: source.unloadRadius,
                prefetchRadius: source.prefetchRadius,
            });
        }
        streamer.update(sources);
    },
    {
        name: 'WorldResidencySystem',
        runWhenPaused: true,
        touches: { reads: ['Transform', 'WorldStreamingSource'] },
    },
);

/**
 * Runs in `PostUpdate`: reading sources before movement would ask for last frame's world, which at a boundary is
 * the wrong side of it.
 */
export const worldResidencyPlugin: Plugin = {
    name: 'worldResidency',
    profileDomain: 'scene',
    // Declared so a wrong wiring order fails at build rather than handing the streamer an undefined host.
    dependencies: [SceneManager],
    build(app: App): void {
        const streamer = new WorldStreamer(app.getResource(SceneManager), app.world);
        app.insertResource(WorldStreaming, streamer);
        // Slow streaming pauses the game while the player's cell arrives; the loading work keeps stepping.
        streamer.setHoldHandler((held) => {
            setAppHostPaused(app, streamer, held);
            bakesOf(app).hold(streamer, held);
        }, () => app.isPaused());
        app.addSystemToSchedule(Schedule.PostUpdate, worldResidencySystem, { runIf: playModeOnly });
        // Restores RememberState entities' state, and destroyed ones, when their cell returns.
        const memory = new WorldMemory(app, () => app.getResource(WorldStreaming).manifest);
        app.insertResource(WorldMemoryRes, memory);
        app.world.onDespawn((entity) => memory.despawned(entity));
    },
};
