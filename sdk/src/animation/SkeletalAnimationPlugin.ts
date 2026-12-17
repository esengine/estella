// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SkeletalAnimationPlugin.ts
 * @brief   The animator graph (states, blends, IK, avatars, root motion) and grip poses.
 *
 * Split from AnimationPlugin so a game with no skeleton does not carry ~65KB of it;
 * installed where content uses it (`skeletalAnimationSupport.ts`). Builds right
 * after `animation` because spine, 3D physics, the timeline and gameplay look for
 * its AnimatorController resource.
 */

import type { App, Plugin } from '../app/app';
import { PluginInstallations } from '../app/pluginInstallations';
import { defineSystem, Schedule } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import { EventWriter, type EventWriterInstance } from '../ecs/event';
import { AnimatorEvent, type AnimatorEventPayload } from './animatorEvent';
import type { Entity } from '../types';
import { AnimatorController, AnimatorControllerAPI, type AnimatorControllerDef } from './Animator';
import type { AnimatorAvatar } from './animatorAvatar';
import { appRegistryAsset } from '../asset/registryLookup';
import { playModeOnly } from '../ecs/env';
import { SystemLabel } from '../ecs/systemLabels';
import { installGripPose } from './gripPose';
import { installGripHold } from './gripHold';

export class SkeletalAnimationPlugin implements Plugin {
    name = 'skeletalAnimation';
    private readonly despawnCleanups_ = new PluginInstallations<() => void>();

    build(app: App): void {
        this.cleanup(app);
        const animator = new AnimatorControllerAPI();
        app.insertResource(AnimatorController, animator);
        const world = app.world;

        const offDespawn = world.onDespawn((entity: Entity) => {
            animator.removeEntity(entity);
        });
        this.despawnCleanups_.set(app, offDespawn);

        // From this app's realm, whose slots answer to the authored ref and the resolved path.
        animator.useAssetAvatars((ref, entity) => appRegistryAsset<AnimatorAvatar>(app, 'avatar', ref, entity));
        animator.useAssetControllers(
            (ref, entity) => appRegistryAsset<AnimatorControllerDef>(app, 'animatorcontroller', ref, entity),
        );

        // The state machine runs before the sprite animator so a transition's
        // clip switch applies the same frame it fires.
        app.addSystemToSchedule(Schedule.Update, defineSystem(
            [Res(Time), Res(AnimatorController), EventWriter(AnimatorEvent)],
            (
                time: TimeData, ctrl: AnimatorControllerAPI,
                events: EventWriterInstance<AnimatorEventPayload>,
            ) => {
                ctrl.update(world, time.delta, events);
            },
            { name: 'AnimatorSystem' }
        ), { runAfter: [SystemLabel.Tween], runIf: playModeOnly });

        // The hold first: it hands fingers it does not pose to the grip-pose system.
        installGripHold(app);
        installGripPose(app);
    }

    cleanup(app?: App): void {
        this.despawnCleanups_.take(app)?.();
    }
}

export const skeletalAnimationPlugin = new SkeletalAnimationPlugin();
