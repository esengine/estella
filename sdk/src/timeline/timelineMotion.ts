// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    timelineMotion.ts
 * @brief   The `timeline` motion kind: an animator state driving an `.estimeline`.
 *
 *
 * A skeletal clip is a timeline of joint Transform tracks, so this samples it with the same evaluator into a pose,
 * adding no second owner of a bone pose. It ignores TimelinePlayer: one clock cannot serve the two clips a
 * crossfade needs, so the animator keeps the time and hands it in.
 */

import type {
    MotionDriver, AnimatorClipMotion, MotionContext, MotionSpan, MotionEvent, MotionWindow, RootMotionDelta,
} from '../animation/motion';
import type { Pose } from '../animation/pose';
import { getComponent } from '../ecs/component';
import {
    applyWrapMode, sampleTimelineIntoPose, isRootPlacementChannel,
    sampleRootPlacement, createRootPlacement, type SampleDeps, type SampleOptions,
} from './TimelineEvaluator';
import { playheadRuns, collectCustomEvents, collectCustomWindows, forEachParticleEvent } from './timelineEvents';
import { applyTimelineEvent, resolveChildEntity, TimelineEventType } from './TimelineRuntime';
import { TrackType, WrapMode, type TimelineAsset } from './TimelineTypes';
import type { ParticleAPI } from '../particle/ParticleAPI';
import { q } from '../math/quat';
import type { TimelineAPI } from './TimelineControl';

export const TIMELINE_MOTION = 'timeline';

/** How the motion wants the clip wrapped; unstated leaves the clip's own. */
function wrapOf(motion: AnimatorClipMotion, asset: TimelineAsset): WrapMode {
    if (motion.loop === undefined) return asset.wrapMode;
    return motion.loop ? WrapMode.Loop : WrapMode.Once;
}

const speedOf = (motion: AnimatorClipMotion): number => Math.max(motion.speed ?? 1, 1e-4);

/**
 * Channels the pose leaves out while the animator takes the root track as displacement. The evaluator decides
 * which they are, and the extractor reads the same answer.
 */
const WITHOUT_ROOT: SampleOptions = { skipChannel: isRootPlacementChannel };

/** Built per App, over its own {@link TimelineAPI}, because which clip a name resolves to is per App. */
export interface TimelineMotionEffects {
    /** Resolve lazily: a module may be installed after the timeline plugin. Per App. */
    particle?: () => Pick<ParticleAPI, 'play' | 'stop' | 'reset'> | null;
}

export function createTimelineMotionDriver(timeline: TimelineAPI, effects: TimelineMotionEffects = {}): MotionDriver<AnimatorClipMotion> {
    // Reused: extraction runs per animated entity per frame.
    const before = createRootPlacement();
    const after = createRootPlacement();

    /** The span in the CLIP's own time, split where its wrap makes it discontinuous. */
    const runsOf = (asset: TimelineAsset, motion: AnimatorClipMotion, span: MotionSpan) => {
        const speed = speedOf(motion);
        return playheadRuns(
            span.from * speed, span.to * speed,
            asset.duration, wrapOf(motion, asset), span.inclusiveStart,
        );
    };

    // One deps record, re-aimed per call at the context's world.
    const deps: SampleDeps = {
        world: null!,
        getComponent,
        resolveChild: (root, childPath) => resolveChildEntity(deps.world as never, root, childPath),
    };

    return {
        sample(ctx: MotionContext, motion: AnimatorClipMotion, time: number, pose: Pose): boolean {
            const asset = timeline.getAsset(motion.clip, ctx.entity);
            if (!asset) return false;
            const local = applyWrapMode(time * speedOf(motion), asset.duration, wrapOf(motion, asset));
            deps.world = ctx.world;
            // Through the animator's resolver: a rig with an avatar names its joints its own way, and childPath
            // alone would drive the joints of whoever exported the clip.
            deps.resolveChild = ctx.resolveJoint;
            sampleTimelineIntoPose(
                asset, local.time, ctx.entity, deps, pose,
                ctx.extractRootMotion ? WITHOUT_ROOT : undefined,
            );
            return true;
        },

        events(
            ctx: MotionContext, motion: AnimatorClipMotion, span: MotionSpan, out: MotionEvent[],
        ): void {
            const asset = timeline.getAsset(motion.clip, ctx.entity);
            if (!asset) return;
            const runs = runsOf(asset, motion, span);
            collectCustomEvents(asset, runs, out);
            const particle = effects.particle?.();
            if (!particle) return;
            for (const track of asset.tracks) {
                if (track.type !== TrackType.Particle) continue;
                const target = ctx.resolveJoint(ctx.entity, track.childPath);
                if (target === null) continue;
                forEachParticleEvent(track, runs, action => {
                    applyTimelineEvent(ctx.world, null, TimelineEventType.ParticleAction, target, 0, 0, action, particle);
                });
            }
        },

        /** Custom events with a duration that the span reached, in the clip's own time. */
        windows(
            ctx: MotionContext, motion: AnimatorClipMotion, span: MotionSpan, out: MotionWindow[],
        ): void {
            const asset = timeline.getAsset(motion.clip, ctx.entity);
            if (!asset) return;
            collectCustomWindows(asset, runsOf(asset, motion, span), out);
        },

        /**
         * The clip's displacement over the span, summed run by run: a difference across a lap boundary would
         * teleport the character back to where the clip starts.
         */
        rootMotion(
            ctx: MotionContext, motion: AnimatorClipMotion,
            span: MotionSpan, out: RootMotionDelta,
        ): boolean {
            const asset = timeline.getAsset(motion.clip, ctx.entity);
            if (!asset || !sampleRootPlacement(asset, 0, before)) return false;

            out.position.x = 0; out.position.y = 0; out.position.z = 0;
            let turn = { w: 1, x: 0, y: 0, z: 0 };
            for (const run of runsOf(asset, motion, span)) {
                sampleRootPlacement(asset, run.from, before);
                sampleRootPlacement(asset, run.to, after);
                out.position.x += after.position.x - before.position.x;
                out.position.y += after.position.y - before.position.y;
                out.position.z += after.position.z - before.position.z;
                turn = q.mul(q.mul(after.rotation, q.conjugate(before.rotation)), turn);
            }
            out.rotation.w = turn.w; out.rotation.x = turn.x;
            out.rotation.y = turn.y; out.rotation.z = turn.z;
            return true;
        },

        /** In the animator's own seconds, which is why the speed divides out. */
        duration(ctx: MotionContext, motion: AnimatorClipMotion): number {
            return (timeline.getAsset(motion.clip, ctx.entity)?.duration ?? 0) / speedOf(motion);
        },

        loops(ctx: MotionContext, motion: AnimatorClipMotion): boolean {
            const asset = timeline.getAsset(motion.clip, ctx.entity);
            return asset ? wrapOf(motion, asset) !== WrapMode.Once : false;
        },
    };
}
