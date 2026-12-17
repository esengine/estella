// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    motion.ts
 * @brief   What an animator state plays, and the seam that knows how to play it.
 *
 * A motion is data (`kind` plus its own fields); a {@link MotionDriver} is the
 * code for one kind, registered per App, so the graph never names an animation
 * technology. Modules like timeline and spine register their own drivers.
 */

import type { Entity, Quat, Vec3 } from '../types';
import type { World } from '../ecs/world';
import { Pose } from './pose';
import { poseStorageFor } from './poseStorage';
import { mixPoses, type WeightedPose } from './poseMix';
import { resolveChildEntity } from '../ecs/childPath';
import type { JointResolver } from './animatorAvatar';
import { accumulateQuat, leanQuat, normalizeQuat } from './quatMix';

export type MotionParams = Readonly<Record<string, number | boolean>>;

/** A single authored clip, played by whichever driver owns `kind`. */
export interface AnimatorClipMotion {
    kind: string;
    /** A registered clip name, or an asset ref the driver resolves. */
    clip: string;
    speed?: number;
    loop?: boolean;
}

/** One stop on a 1D blend: at or above `value`, play `motion`. */
export interface AnimatorBlendStop {
    value: number;
    motion: AnimatorMotion;
    /**
     * Where in its own cycle (0..1) this motion is when the blend's cycle starts.
     * Gaits blend cleanly only when the same foot is down at the same moment in
     * both; otherwise the mix crosses the legs. Default 0.
     */
    phase?: number;
}

/** A blend is itself a motion, so a stop may hold another blend or any other kind. */
export interface AnimatorBlend1DMotion {
    kind: 'blend1d';
    /** Float parameter. */
    parameter: string;
    thresholds: AnimatorBlendStop[];
}

/** One stop of a 2D blend, placed in the plane the two parameters span. */
export interface AnimatorBlendPoint {
    position: { x: number; y: number };
    motion: AnimatorMotion;
    /** As {@link AnimatorBlendStop.phase}. */
    phase?: number;
}

/**
 * A blend over two parameters, for locomotion that turns: stacking two 1D blends
 * would pick direction and speed independently and land between clips that
 * describe neither.
 */
export interface AnimatorBlend2DMotion {
    kind: 'blend2d';
    parameterX: string;
    parameterY: string;
    points: AnimatorBlendPoint[];
}

export type AnimatorMotion =
    | AnimatorClipMotion | AnimatorBlend1DMotion | AnimatorBlend2DMotion;

export function isBlend1D(m: AnimatorMotion): m is AnimatorBlend1DMotion {
    return m.kind === 'blend1d';
}

export function isBlend2D(m: AnimatorMotion): m is AnimatorBlend2DMotion {
    return m.kind === 'blend2d';
}

// =============================================================================
// What a motion says happened, and how far it asks to move
// =============================================================================

/**
 * A stretch of a motion's playback in animator seconds. Half-open, except on the
 * frame a state was entered, where it is closed so an event at time 0 fires.
 */
export interface MotionSpan {
    from: number;
    to: number;
    inclusiveStart: boolean;
}

export interface MotionEvent {
    name: string;
    /** 0 when it carries none. */
    value: number;
    /** Empty when it carries none. */
    text: string;
}

/**
 * Something a clip declares lasts (an attack's active frames, a combo's input
 * window). Gameplay asks whether it is open rather than waiting for an end that
 * an interrupted clip would never reach.
 */
export interface MotionWindow extends MotionEvent {
    /** In the clip's own time; tells two windows of one name apart. */
    start: number;
}

/**
 * How far a motion asks to move over a span, in the animated entity's own frame.
 * A request for the character controller; it never reaches a Transform.
 */
export interface RootMotionDelta {
    position: Vec3;
    rotation: Quat;
}

// =============================================================================
// Driver seam
// =============================================================================

/**
 * What a driver acts on. The nested-motion methods re-enter the registry, so a
 * blend delegates to its chosen child without caring what kind it is.
 */
export interface MotionContext {
    world: World;
    entity: Entity;
    params: MotionParams;
    /** `enter` restarts the motion from the top. */
    drive(motion: AnimatorMotion, enter: boolean): void;
    finished(motion: AnimatorMotion): boolean;
    /** False when the motion's kind cannot be sampled. */
    sample(motion: AnimatorMotion, time: number, pose: Pose): boolean;
    /** One pass in seconds; 0 when the motion does not say. */
    duration(motion: AnimatorMotion): number;
    loops(motion: AnimatorMotion): boolean;
    events(motion: AnimatorMotion, span: MotionSpan, out: MotionEvent[]): void;
    windows(motion: AnimatorMotion, span: MotionSpan, out: MotionWindow[]): void;
    /** False when the motion states no displacement. */
    rootDelta(motion: AnimatorMotion, span: MotionSpan, out: RootMotionDelta): boolean;
    /**
     * Pooled rather than owned by a driver, because a blend nested in a blend
     * samples while its parent's scratch is still live.
     */
    borrowPose(): Pose;
    releasePose(pose: Pose): void;
    /** Entries are reused, so a caller fills a prefix and passes the count on rather than truncating. */
    borrowMix(): WeightedPose[];
    releaseMix(mix: WeightedPose[]): void;
    borrowDelta(): RootMotionDelta;
    releaseDelta(delta: RootMotionDelta): void;
    /**
     * Drivers resolve joints through here, never a childPath directly: a rig with
     * an avatar spells its joints its own way, and a reader that skips the
     * translation drives half a skeleton.
     */
    resolveJoint: JointResolver;
    /**
     * Whether the animator takes this motion's root track as displacement. The
     * driver must then leave the root's position and rotation out of the sample,
     * or the character moves twice.
     */
    extractRootMotion: boolean;
}

/**
 * How one kind of motion is played: `sample` states values for something else to
 * compose and can be blended; `apply` is for a motion that can only be switched
 * to, such as a sprite sheet.
 */
export interface MotionDriver<M extends AnimatorMotion = AnimatorMotion> {
    /**
     * Called every frame the state is active, so it must be idempotent in steady
     * state; `enter` is true only on the entry frame and restarts the motion.
     */
    apply?(ctx: MotionContext, motion: M, enter: boolean): void;
    /** One player per entity. Only the highest contributing layer selects its clip. */
    readonly lastLayerOnly?: boolean;
    /**
     * Evaluate at `time` into `pose`, writing no component; wrapping belongs here.
     * A composite whose chosen child cannot be sampled must answer false, or the
     * caller takes silence for a pose.
     */
    sample?(ctx: MotionContext, motion: M, time: number, pose: Pose): boolean;
    /** One pass in seconds; absent or 0 means the motion does not say. */
    duration?(ctx: MotionContext, motion: M): number;
    /** A looping motion never finishes. */
    loops?(ctx: MotionContext, motion: M): boolean;
    /**
     * Append the events crossed over `span` in declared order; wrapping belongs
     * here, since a caller cannot tell a loop from a rewind. Also the active
     * motion's native-effect dispatch point, never run for a fading motion, so
     * sampling must stay free of those side effects.
     */
    events?(ctx: MotionContext, motion: M, span: MotionSpan, out: MotionEvent[]): void;
    /**
     * Append every window open at any point of `span`, so one shorter than a frame
     * is not missed. Half open: a frame ending exactly where it closes does not
     * count it. Absent, the motion declares none.
     */
    windows?(ctx: MotionContext, motion: M, span: MotionSpan, out: MotionWindow[]): void;
    /** False when the motion states no root motion at all, not merely none this frame. */
    rootMotion?(ctx: MotionContext, motion: M, span: MotionSpan, out: RootMotionDelta): boolean;
    /**
     * Gates `hasExitTime` for a motion whose end is no clock the animator keeps
     * (a sprite clip, a spine track); one with a `duration` is judged on the
     * animator's time. Absent answers false.
     */
    isFinished?(ctx: MotionContext, motion: M): boolean;
}

/**
 * Per App, not global: drivers reach live per-App state that a second App in the
 * same process must not share.
 */
export class MotionRegistry {
    private readonly drivers_ = new Map<string, MotionDriver<never>>();
    private layered_ = false;
    private readonly layerDrives_ = new Map<string, { motion: AnimatorMotion | null; enter: boolean }>();
    /** Pools, because nesting decides how many are live at once. */
    private readonly posePool_: Pose[] = [];
    private readonly mixPool_: WeightedPose[][] = [];
    private readonly deltaPool_: RootMotionDelta[] = [];

    register<M extends AnimatorMotion>(kind: M['kind'], driver: MotionDriver<M>): void {
        this.drivers_.set(kind, driver as MotionDriver<never>);
        if (driver.lastLayerOnly) this.layerDrives_.set(kind, { motion: null, enter: false });
        else this.layerDrives_.delete(kind);
    }

    unregister(kind: string): void {
        this.drivers_.delete(kind);
        this.layerDrives_.delete(kind);
    }

    has(kind: string): boolean {
        return this.drivers_.has(kind);
    }

    driverFor(motion: AnimatorMotion): MotionDriver | undefined {
        return this.drivers_.get(motion.kind) as MotionDriver | undefined;
    }

    /**
     * Reused across entities to avoid per-entity allocation; a driver must not
     * keep it past the call.
     */
    context(
        world: World, entity: Entity, params: MotionParams, resolveJoint?: JointResolver,
    ): MotionContext {
        this.layered_ = false;
        const ctx = this.ctx_;
        ctx.world = world;
        ctx.entity = entity;
        ctx.params = params;
        ctx.extractRootMotion = false;
        ctx.resolveJoint = resolveJoint ?? ((root, path) => resolveChildEntity(world, root, path));
        return ctx;
    }

    /** Collect requests for single-player motions across this entity's layers.
     *  @internal */
    beginLayerDrives(): void {
        for (const selection of this.layerDrives_.values()) selection.motion = null;
        this.layered_ = true;
    }

    /** Apply the winning requests once all layers have selected their motions.
     *  @internal */
    flushLayerDrives(): void {
        this.layered_ = false;
        for (const selection of this.layerDrives_.values()) {
            const motion = selection.motion;
            if (!motion) continue;
            selection.motion = null;
            this.driverFor(motion)?.apply?.(this.ctx_, motion, selection.enter);
        }
    }

    private readonly ctx_: MotionContext = {
        world: null!,
        entity: 0 as Entity,
        params: {},
        extractRootMotion: false,
        drive: (motion, enter) => {
            const selection = this.layered_ && this.layerDrives_.get(motion.kind);
            if (selection) {
                selection.motion = motion;
                selection.enter = enter;
            } else {
                this.driverFor(motion)?.apply?.(this.ctx_, motion, enter);
            }
        },
        finished: (motion) => this.driverFor(motion)?.isFinished?.(this.ctx_, motion) ?? false,
        sample: (motion, time, pose) =>
            this.driverFor(motion)?.sample?.(this.ctx_, motion, time, pose) ?? false,
        duration: (motion) => this.driverFor(motion)?.duration?.(this.ctx_, motion) ?? 0,
        loops: (motion) => this.driverFor(motion)?.loops?.(this.ctx_, motion) ?? false,
        events: (motion, span, out) => {
            this.driverFor(motion)?.events?.(this.ctx_, motion, span, out);
        },
        windows: (motion, span, out) => {
            this.driverFor(motion)?.windows?.(this.ctx_, motion, span, out);
        },
        rootDelta: (motion, span, out) =>
            this.driverFor(motion)?.rootMotion?.(this.ctx_, motion, span, out) ?? false,
        borrowPose: () => this.posePool_.pop() ?? new Pose(poseStorageFor(this.ctx_.world)),
        releasePose: (pose) => { pose.reset(); this.posePool_.push(pose); },
        borrowMix: () => this.mixPool_.pop() ?? [],
        releaseMix: (mix) => { this.mixPool_.push(mix); },
        borrowDelta: () => this.deltaPool_.pop() ?? {
            position: { x: 0, y: 0, z: 0 }, rotation: { w: 1, x: 0, y: 0, z: 0 },
        },
        releaseDelta: (delta) => { this.deltaPool_.push(delta); },
        resolveJoint: (root, path) => resolveChildEntity(this.ctx_.world, root, path),
    };
}

// =============================================================================
// 1D blend
// =============================================================================

/**
 * Where a parameter sits among a blend's stops; `upper` is null where one stop
 * answers alone. Reused: destructure it before anything re-enters this module.
 */
export interface Blend1DPair {
    lower: AnimatorBlendStop | null;
    upper: AnimatorBlendStop | null;
    /** 0 at `lower`, 1 at `upper`; 0 whenever `upper` is null. */
    t: number;
}

const PAIR: Blend1DPair = { lower: null, upper: null, t: 0 };

/** Under every threshold the lowest stop answers whole, so speed 0 plays idle. */
export function blend1DPair(
    blend: AnimatorBlend1DMotion, value: number,
): Readonly<Blend1DPair> {
    let lower: AnimatorBlendStop | null = null;
    let upper: AnimatorBlendStop | null = null;
    let lowest: AnimatorBlendStop | null = null;
    for (const stop of blend.thresholds) {
        if (lowest === null || stop.value < lowest.value) lowest = stop;
        if (stop.value <= value && (lower === null || stop.value > lower.value)) lower = stop;
        if (stop.value > value && (upper === null || stop.value < upper.value)) upper = stop;
    }
    if (lower === null) { lower = lowest; upper = null; }
    const span = lower !== null && upper !== null ? upper.value - lower.value : 0;
    PAIR.lower = lower;
    PAIR.upper = span > 0 ? upper : null;
    PAIR.t = span > 0 ? (value - lower!.value) / span : 0;
    return PAIR;
}

/**
 * The greatest threshold at or below `value`, else the lowest: what a motion that
 * can only be switched to gets instead of a mix.
 */
export function selectBlendStop(
    blend: AnimatorBlend1DMotion, value: number,
): AnimatorBlendStop | null {
    return blend1DPair(blend, value).lower;
}

function blendSelection(
    ctx: MotionContext, blend: AnimatorBlend1DMotion,
): AnimatorMotion | null {
    return selectBlendStop(blend, Number(ctx.params[blend.parameter] ?? 0))?.motion ?? null;
}

function blendValue(ctx: MotionContext, blend: AnimatorBlend1DMotion): number {
    return Number(ctx.params[blend.parameter] ?? 0);
}

function mixCapacity(mix: WeightedPose[], count: number): void {
    while (mix.length < count) mix.push({ pose: null!, weight: 0 });
}

/**
 * Mixes sampled stops (halfway between walk and run is half of each); `apply`
 * still picks one stop for motions that can only be switched to.
 */
export const blend1DMotionDriver: MotionDriver<AnimatorBlend1DMotion> = {
    apply(ctx, blend, enter) {
        const selected = blendSelection(ctx, blend);
        if (selected) ctx.drive(selected, enter);
    },
    /**
     * Stops are sampled at the same phase, not the same second, or the shorter
     * clip's feet slide.
     */
    sample(ctx, blend, time, pose) {
        const { lower, upper, t } = blend1DPair(blend, blendValue(ctx, blend));
        if (!lower) return false;
        // A lone stop still reads from its sync point, or reaching the end moves the legs.
        if (!upper) return ctx.sample(lower.motion, time + (lower.phase ?? 0) * ctx.duration(lower.motion), pose);

        const da = ctx.duration(lower.motion);
        const db = ctx.duration(upper.motion);
        const whole = da > 0 && db > 0 ? da + (db - da) * t : 0;
        const ta = whole > 0 ? (time / whole + (lower.phase ?? 0)) * da : time;
        const tb = whole > 0 ? (time / whole + (upper.phase ?? 0)) * db : time;

        const from = ctx.borrowPose();
        const to = ctx.borrowPose();
        const mix = ctx.borrowMix();
        try {
            from.reset();
            to.reset();
            const sampledFrom = ctx.sample(lower.motion, ta, from);
            const sampledTo = ctx.sample(upper.motion, tb, to);
            // One end that cannot be sampled leaves the other whole, not half
            // against the world's values.
            if (!sampledTo) return sampledFrom && ctx.sample(lower.motion, ta, pose);
            if (!sampledFrom) return ctx.sample(upper.motion, tb, pose);

            mixCapacity(mix, 2);
            mix[0]!.pose = from; mix[0]!.weight = 1 - t;
            mix[1]!.pose = to; mix[1]!.weight = t;
            mixPoses(mix, pose, ctx.world, 2);
            return true;
        } finally {
            ctx.releaseMix(mix);
            ctx.releasePose(to);
            ctx.releasePose(from);
        }
    },
    duration(ctx, blend) {
        const { lower, upper, t } = blend1DPair(blend, blendValue(ctx, blend));
        if (!lower) return 0;
        const da = ctx.duration(lower.motion);
        if (!upper) return da;
        const db = ctx.duration(upper.motion);
        // A stop without a stated length cannot be averaged, so the selected stop answers.
        return da > 0 && db > 0 ? da + (db - da) * t : da;
    },
    loops(ctx, blend) {
        const selected = blendSelection(ctx, blend);
        return selected ? ctx.loops(selected) : false;
    },
    isFinished(ctx, blend) {
        const selected = blendSelection(ctx, blend);
        return selected ? ctx.finished(selected) : false;
    },
    events(ctx, blend, span, out) {
        const selected = blendSelection(ctx, blend);
        if (selected) ctx.events(selected, span, out);
    },
    windows(ctx, blend, span, out) {
        const selected = blendSelection(ctx, blend);
        if (selected) ctx.windows(selected, span, out);
    },
    /**
     * Weighted like the pose, so crossing a threshold does not jump the speed. A
     * stop stating no displacement leaves the other end only its share.
     */
    rootMotion(ctx, blend, span, out) {
        const { lower, upper, t } = blend1DPair(blend, blendValue(ctx, blend));
        if (!lower) return false;
        if (!upper) return ctx.rootDelta(lower.motion, scaledSpan(span, 1, (lower.phase ?? 0) * ctx.duration(lower.motion)), out);

        // Over each clip's own seconds, by the same phase rule as the pose, or the
        // feet slide.
        const da = ctx.duration(lower.motion);
        const db = ctx.duration(upper.motion);
        const whole = da > 0 && db > 0 ? da + (db - da) * t : 0;
        const other = ctx.borrowDelta();
        try {
            const from = ctx.rootDelta(lower.motion, whole > 0 ? scaledSpan(span, da / whole, (lower.phase ?? 0) * da) : span, out);
            const to = ctx.rootDelta(upper.motion, whole > 0 ? scaledSpan(span, db / whole, (upper.phase ?? 0) * db) : span, other);
            if (from && to) { leanDelta(out, other, t); return true; }
            if (from) { scaleDelta(out, 1 - t); return true; }
            if (to) { copyDelta(out, other); scaleDelta(out, t); return true; }
            return false;
        } finally {
            ctx.releaseDelta(other);
        }
    },
};

/** `span` at `k` times the rate and shifted by `shift` seconds. */
function scaledSpan(span: MotionSpan, k: number, shift = 0): MotionSpan {
    return { from: span.from * k + shift, to: span.to * k + shift, inclusiveStart: span.inclusiveStart };
}

/** A share of a rotation is the identity leaned toward it, as in the layer stack. */
function scaleDelta(out: RootMotionDelta, weight: number): void {
    out.position.x *= weight; out.position.y *= weight; out.position.z *= weight;
    IDENTITY_TURN.w = 1; IDENTITY_TURN.x = 0; IDENTITY_TURN.y = 0; IDENTITY_TURN.z = 0;
    leanQuat(IDENTITY_TURN, out.rotation, weight);
    out.rotation.w = IDENTITY_TURN.w; out.rotation.x = IDENTITY_TURN.x;
    out.rotation.y = IDENTITY_TURN.y; out.rotation.z = IDENTITY_TURN.z;
}

function copyDelta(out: RootMotionDelta, src: RootMotionDelta): void {
    out.position.x = src.position.x; out.position.y = src.position.y; out.position.z = src.position.z;
    out.rotation.w = src.rotation.w; out.rotation.x = src.rotation.x;
    out.rotation.y = src.rotation.y; out.rotation.z = src.rotation.z;
}

function zeroDelta(out: RootMotionDelta): void {
    out.position.x = 0; out.position.y = 0; out.position.z = 0;
    out.rotation.w = 0; out.rotation.x = 0; out.rotation.y = 0; out.rotation.z = 0;
}

function leanDelta(out: RootMotionDelta, src: RootMotionDelta, weight: number): void {
    out.position.x += (src.position.x - out.position.x) * weight;
    out.position.y += (src.position.y - out.position.y) * weight;
    out.position.z += (src.position.z - out.position.z) * weight;
    leanQuat(out.rotation, src.rotation, weight);
}

/** Accumulate `src * weight` into a zeroed `out`; the caller normalizes at the end. */
function addDelta(out: RootMotionDelta, src: RootMotionDelta, weight: number): void {
    out.position.x += src.position.x * weight;
    out.position.y += src.position.y * weight;
    out.position.z += src.position.z * weight;
    accumulateQuat(out.rotation, HEMISPHERE, src.rotation, weight);
}

const IDENTITY_TURN = { w: 1, x: 0, y: 0, z: 0 };
/** Contributions align to the identity, so the hemisphere reference is never absent. */
const HEMISPHERE = { w: 1, x: 0, y: 0, z: 0 };

// =============================================================================
// 2D blend
// =============================================================================

/**
 * Gradient-band weights summing to one: a sample on a point is wholly that point,
 * one outside the hull is held by its nearest edge. Only `weight` is written.
 */
export function blend2DWeights(
    blend: AnimatorBlend2DMotion, x: number, y: number, out: { weight: number }[],
): void {
    const points = blend.points;
    let total = 0;
    for (let i = 0; i < points.length; i++) {
        const pi = points[i]!.position;
        let weight = 1;
        for (let j = 0; j < points.length && weight > 0; j++) {
            if (j === i) continue;
            const ijx = points[j]!.position.x - pi.x;
            const ijy = points[j]!.position.y - pi.y;
            const span = ijx * ijx + ijy * ijy;
            if (span <= 0) continue;
            const along = ((x - pi.x) * ijx + (y - pi.y) * ijy) / span;
            if (1 - along < weight) weight = 1 - along;
        }
        out[i]!.weight = weight > 0 ? weight : 0;
        total += out[i]!.weight;
    }
    // Degenerate layout: the first point answers rather than the pose collapsing.
    if (total <= 0) {
        if (points.length > 0) out[0]!.weight = 1;
        return;
    }
    for (let i = 0; i < points.length; i++) out[i]!.weight /= total;
}

/** Consumed before anything re-enters this module. */
const DOMINANT: { weight: number }[] = [];

/** What a switched motion gets, and what speaks for the blend's events and end. */
export function dominantBlendPoint(
    blend: AnimatorBlend2DMotion, x: number, y: number,
): AnimatorBlendPoint | null {
    const points = blend.points;
    if (points.length === 0) return null;
    while (DOMINANT.length < points.length) DOMINANT.push({ weight: 0 });
    blend2DWeights(blend, x, y, DOMINANT);
    let best = 0;
    for (let i = 1; i < points.length; i++) {
        if (DOMINANT[i]!.weight > DOMINANT[best]!.weight) best = i;
    }
    return points[best]!;
}

function blend2DAt(ctx: MotionContext, blend: AnimatorBlend2DMotion): { x: number; y: number } {
    AT.x = Number(ctx.params[blend.parameterX] ?? 0);
    AT.y = Number(ctx.params[blend.parameterY] ?? 0);
    return AT;
}

const AT = { x: 0, y: 0 };

function dominantOf(
    ctx: MotionContext, blend: AnimatorBlend2DMotion,
): AnimatorMotion | null {
    const { x, y } = blend2DAt(ctx, blend);
    return dominantBlendPoint(blend, x, y)?.motion ?? null;
}

/** The 1D blend's mixing and phase rule with weights from a plane. */
export const blend2DMotionDriver: MotionDriver<AnimatorBlend2DMotion> = {
    apply(ctx, blend, enter) {
        const dominant = dominantOf(ctx, blend);
        if (dominant) ctx.drive(dominant, enter);
    },
    sample(ctx, blend, time, pose) {
        const points = blend.points;
        if (points.length === 0) return false;
        if (points.length === 1) return ctx.sample(points[0]!.motion, time + (points[0]!.phase ?? 0) * ctx.duration(points[0]!.motion), pose);

        const mix = ctx.borrowMix();
        let sampled = 0;
        try {
            mixCapacity(mix, points.length);
            const { x, y } = blend2DAt(ctx, blend);
            blend2DWeights(blend, x, y, mix);

            // The blend's length is the weighted point lengths; each point reads at
            // its share of it so shorter clips do not race.
            let whole = 0;
            for (let i = 0; i < points.length; i++) {
                if (mix[i]!.weight <= 0) continue;
                const span = ctx.duration(points[i]!.motion);
                if (span <= 0) { whole = 0; break; }
                whole += mix[i]!.weight * span;
            }

            // Compacting into the prefix is safe because the entry being written
            // is never past the one being read.
            for (let i = 0; i < points.length; i++) {
                const weight = mix[i]!.weight;
                if (weight <= 0) continue;
                const motion = points[i]!.motion;
                const length = ctx.duration(motion);
                const at = whole > 0 ? (time / whole + (points[i]!.phase ?? 0)) * length : time;
                const scratch = ctx.borrowPose();
                scratch.reset();
                if (!ctx.sample(motion, at, scratch)) { ctx.releasePose(scratch); continue; }
                mix[sampled]!.pose = scratch;
                mix[sampled]!.weight = weight;
                sampled++;
            }

            if (sampled === 0) return false;
            if (sampled === 1) {
                mix[0]!.weight = 1;
            }
            mixPoses(mix, pose, ctx.world, sampled);
            return true;
        } finally {
            for (let i = 0; i < sampled; i++) ctx.releasePose(mix[i]!.pose);
            ctx.releaseMix(mix);
        }
    },
    duration(ctx, blend) {
        const points = blend.points;
        if (points.length === 0) return 0;
        const mix = ctx.borrowMix();
        try {
            mixCapacity(mix, points.length);
            const { x, y } = blend2DAt(ctx, blend);
            blend2DWeights(blend, x, y, mix);
            let whole = 0;
            for (let i = 0; i < points.length; i++) {
                if (mix[i]!.weight <= 0) continue;
                const span = ctx.duration(points[i]!.motion);
                // A point without a stated length cannot be averaged; the dominant one answers.
                if (span <= 0) return ctx.duration(dominantOf(ctx, blend) ?? points[0]!.motion);
                whole += mix[i]!.weight * span;
            }
            return whole;
        } finally {
            ctx.releaseMix(mix);
        }
    },
    loops(ctx, blend) {
        const dominant = dominantOf(ctx, blend);
        return dominant ? ctx.loops(dominant) : false;
    },
    isFinished(ctx, blend) {
        const dominant = dominantOf(ctx, blend);
        return dominant ? ctx.finished(dominant) : false;
    },
    events(ctx, blend, span, out) {
        const dominant = dominantOf(ctx, blend);
        if (dominant) ctx.events(dominant, span, out);
    },
    windows(ctx, blend, span, out) {
        const dominant = dominantOf(ctx, blend);
        if (dominant) ctx.windows(dominant, span, out);
    },
    rootMotion(ctx, blend, span, out) {
        const points = blend.points;
        if (points.length === 0) return false;
        const mix = ctx.borrowMix();
        const part = ctx.borrowDelta();
        try {
            mixCapacity(mix, points.length);
            const { x, y } = blend2DAt(ctx, blend);
            blend2DWeights(blend, x, y, mix);
            zeroDelta(out);
            let whole = 0;
            for (let i = 0; i < points.length; i++) {
                if (mix[i]!.weight <= 0) continue;
                const length = ctx.duration(points[i]!.motion);
                if (length <= 0) { whole = 0; break; }
                whole += mix[i]!.weight * length;
            }
            let stated = false;
            for (let i = 0; i < points.length; i++) {
                const weight = mix[i]!.weight;
                if (weight <= 0) continue;
                const motion = points[i]!.motion;
                const length = ctx.duration(motion);
                const own = whole > 0 ? scaledSpan(span, length / whole, (points[i]!.phase ?? 0) * length) : span;
                if (!ctx.rootDelta(motion, own, part)) continue;
                addDelta(out, part, weight);
                stated = true;
            }
            if (stated) normalizeQuat(out.rotation);
            return stated;
        } finally {
            ctx.releaseDelta(part);
            ctx.releaseMix(mix);
        }
    },
};
