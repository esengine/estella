// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TimelineEvaluator.ts
 * @brief   Evaluates a TimelineAsset at an absolute time and applies its property tracks.
 *
 * One sample(time) serves playback and editor scrubbing alike. The world, component lookup and child resolution
 * are injected, so it is testable without WASM.
 */

import { TrackType, WrapMode, type TimelineAsset, type PropertyChannel } from './TimelineTypes';
import { sampleKeyframes } from '../math/keyframes';
import { setNestedPropertyParts, resolveChildEntity } from './TimelineRuntime';
import { getComponent, type AnyComponentDef } from '../ecs/component';
import type { Pose, PoseTrack, PoseWorld } from '../animation/pose';
import { writeProjection } from '../ecs/componentProjection';
import { q } from '../math/quat';
import type { Entity, Quat, Vec3 } from '../types';
import type { World } from '../ecs/world';

/** 180 / π, written out: `Math.PI` is a global read a bundler keeps in a package that never evaluates a timeline. */
const RAD2DEG = 57.29577951308232;

/** Evaluate a single property channel at `time` (seconds). Endpoints clamp. */
export function evaluateChannel(channel: PropertyChannel, time: number): number {
    return sampleKeyframes(channel.keyframes, time);
}

/** Map an absolute time through the clip's wrap mode (for forward playback). */
export function applyWrapMode(
    time: number, duration: number, mode: WrapMode,
): { time: number; stopped: boolean } {
    if (duration <= 0) return { time: 0, stopped: true };
    if (time < 0) return { time: 0, stopped: false };
    if (time < duration) return { time, stopped: false };

    switch (mode) {
        case WrapMode.Loop:
            return { time: time % duration, stopped: false };
        case WrapMode.PingPong: {
            const cycle = duration * 2;
            const t = time % cycle;
            return { time: t <= duration ? t : cycle - t, stopped: false };
        }
        case WrapMode.Once:
        default:
            return { time: duration, stopped: true };
    }
}

// ---------------------------------------------------------------------------
// Field application — the reflection writer table
// ---------------------------------------------------------------------------

type FieldWriter = (data: any, value: number) => void;

/**
 * Writers for paths whose JS shape differs from the dot-path, which `setNestedProperty` would corrupt.
 * `rotation.angle` is the Z turn in radians and composes with the other axes rather than flattening them.
 * Quaternion components are written raw and normalized in {@link finishQuaternions}.
 */
const WRITER_OVERRIDES: readonly [string, FieldWriter][] = [
    ['Transform.rotation.angle', (data, v) => {
        data.rotation = q.setAngleZ(data.rotation, v * RAD2DEG);
    }],
];

interface ChannelField {
    readonly property: string;
    readonly parts: readonly string[];
    readonly writersByComponent: ReadonlyMap<string, FieldWriter> | undefined;
}

function parseChannelField(property: string): ChannelField {
    let writersByComponent: Map<string, FieldWriter> | undefined;
    const suffix = '.' + property;
    // Component names can contain dots as well, so match the whole field suffix.
    for (const [qualifiedName, write] of WRITER_OVERRIDES) {
        if (!qualifiedName.endsWith(suffix)) continue;
        writersByComponent ??= new Map();
        writersByComponent.set(qualifiedName.slice(0, -suffix.length), write);
    }
    return { property, parts: property.split('.'), writersByComponent };
}

// Freshly decoded clips share these paths. A live channel can still use its own entry after eviction.
const SHARED_FIELD_LIMIT = 32;
const sharedFields = /* @__PURE__ */ new Map<string, ChannelField>();
const channelFields = /* @__PURE__ */ new WeakMap<PropertyChannel, ChannelField>();

function channelField(channel: PropertyChannel, property: string): ChannelField {
    const shared = sharedFields.get(property);
    if (shared) return shared;
    const cached = channelFields.get(channel);
    if (cached?.property === property) return cached;
    const field = parseChannelField(property);
    if (sharedFields.size === SHARED_FIELD_LIMIT) {
        sharedFields.delete(sharedFields.keys().next().value!);
    }
    sharedFields.set(property, field);
    channelFields.set(channel, field);
    return field;
}

/** Component fields written component-wise that must end up unit length. */
const QUATERNION_FIELDS: Record<string, readonly string[]> = {
    Transform: ['rotation'],
};

/**
 * Component-wise interpolation lands inside the unit sphere (about 0.92 halfway between rotations 90° apart),
 * which would scale the object. Normalized, it traces slerp's arc at a different angular speed.
 */
function finishQuaternions(data: any, component: string, touched: Set<string>): void {
    for (const field of QUATERNION_FIELDS[component] ?? []) {
        if (!touched.has(field)) continue;
        data[field] = q.normalize(data[field]);
    }
}

function applyField(
    data: Record<string, any>, component: string, channel: PropertyChannel,
    property: string, value: number, touched: Set<string>,
): void {
    const field = channelField(channel, property);
    const override = field.writersByComponent?.get(component);
    if (override) {
        override(data, value);
    } else if (!setNestedPropertyParts(data, field.parts, value)) {
        return;
    }
    // A destination setter can edit the channel during the write.
    const current = channel.property;
    touched.add(current === field.property ? field.parts[0]! : current.split('.')[0]!);
}

// ---------------------------------------------------------------------------
// The root track — where the clip says the ENTITY goes, not how it is posed
// ---------------------------------------------------------------------------

/**
 * Whether a channel places the entity the clip plays on (root motion) rather than posing a child. The sampler
 * that leaves these out of the pose and the extractor both read this, so they cannot disagree.
 */
export function isRootPlacementChannel(
    childPath: string, component: string, property: string,
): boolean {
    return childPath === '' && component === 'Transform'
        && (property.startsWith('position') || property.startsWith('rotation'));
}

/** Where a clip says its entity stands, over a base that states nothing. */
export interface RootPlacement {
    position: Vec3;
    rotation: Quat;
}

/** A placement holder to sample into; the base is neutral, see below. */
export function createRootPlacement(): RootPlacement {
    return { position: { x: 0, y: 0, z: 0 }, rotation: { w: 1, x: 0, y: 0, z: 0 } };
}

function resetRootPlacement(out: RootPlacement): void {
    out.position.x = 0; out.position.y = 0; out.position.z = 0;
    out.rotation = { w: 1, x: 0, y: 0, z: 0 };
}

/**
 * The root placement `asset` states at `time`, into `out`, over a neutral base: two of these are only ever
 * subtracted, so the entity's own values would cancel anyway. False when the clip has no root track.
 */
export function sampleRootPlacement(
    asset: TimelineAsset, time: number, out: RootPlacement,
): boolean {
    resetRootPlacement(out);
    let stated = false;
    for (const track of asset.tracks) {
        if (track.type !== TrackType.Property) continue;
        if (track.childPath !== '' || track.component !== 'Transform') continue;

        const touched = new Set<string>();
        for (const ch of track.channels) {
            if (!ch.keyframes || ch.keyframes.length === 0) continue;
            if (!isRootPlacementChannel(track.childPath, track.component, ch.property)) continue;
            const property = ch.property;
            const value = evaluateChannel(ch, time);
            applyField(out, 'Transform', ch, property, value, touched);
        }
        if (touched.size > 0) {
            finishQuaternions(out, 'Transform', touched);
            stated = true;
        }
    }
    return stated;
}

// ---------------------------------------------------------------------------
// Sampler
// ---------------------------------------------------------------------------

/** Minimal world surface the sampler needs (component get/set by definition). */
export interface SampleWorld extends PoseWorld {}

export interface SampleDeps {
    world: SampleWorld;
    getComponent: (name: string) => AnyComponentDef | undefined;
    resolveChild: (root: Entity, childPath: string) => Entity | null;
}

export interface SampleOptions {
    /** Return true to skip a channel — the editor uses this for muted tracks. */
    skipChannel?: (childPath: string, component: string, property: string) => boolean;
}

/** Where sampled values land: the world, or a {@link Pose} for blending, since written values cannot be weighed. */
export interface SampleSink {
    /** The component data to write into, or null to skip this track. */
    open(entity: Entity, def: AnyComponentDef): Record<string, unknown> | null;
    /** Finish a track whose `touched` top-level fields were written. */
    close(
        entity: Entity, def: AnyComponentDef,
        data: Record<string, unknown>, touched: ReadonlySet<string>,
    ): void;
}

/** The sink that writes the world directly. */
export function worldSink(world: SampleWorld): SampleSink {
    return {
        open: (entity, def) => (world.has(entity, def) ? world.get(entity, def) : null),
        close: (entity, def, data) => { writeProjection(world, entity, def, data); },
    };
}

/** The sink that records into a pose for later composition. */
export function poseSink(pose: Pose, world: PoseWorld): SampleSink {
    let current: PoseTrack | null = null;
    return {
        open: (entity, def) => {
            current = pose.track(world, entity, def);
            return current?.data ?? null;
        },
        close: (_entity, _def, _data, touched) => {
            if (!current) return;
            for (const field of touched) current.touched.add(field);
            current = null;
        },
    };
}

/**
 * Property tracks only: spine, audio, spriteAnim and activation carry side effects a sink cannot hold. Each
 * track opens its one component once and folds every channel into a single write.
 */
export function sampleTimelineInto(
    asset: TimelineAsset, time: number, rootEntity: Entity,
    deps: SampleDeps, sink: SampleSink, opts?: SampleOptions,
): boolean {
    let wrote = false;
    for (const track of asset.tracks) {
        if (track.type !== TrackType.Property) continue;

        const def = deps.getComponent(track.component);
        if (!def) continue;

        const entity = deps.resolveChild(rootEntity, track.childPath);
        if (entity == null) continue;

        const data = sink.open(entity, def);
        if (!data) continue;

        const touched = new Set<string>();
        for (const ch of track.channels) {
            if (!ch.keyframes || ch.keyframes.length === 0) continue;
            if (opts?.skipChannel?.(track.childPath, track.component, ch.property)) continue;
            const v = evaluateChannel(ch, time);
            applyField(data, track.component, ch, ch.property, v, touched);
        }
        if (touched.size > 0) {
            finishQuaternions(data, track.component, touched);
            sink.close(entity, def, data, touched);
            wrote = true;
        }
    }
    return wrote;
}

/** Evaluate property tracks at `time` and report whether any result was written to the world. */
export function sampleTimeline(
    asset: TimelineAsset, time: number, rootEntity: Entity, deps: SampleDeps, opts?: SampleOptions,
): boolean {
    return sampleTimelineInto(asset, time, rootEntity, deps, worldSink(deps.world), opts);
}

/** Evaluates every property track at `time` into `pose`, touching no component. */
export function sampleTimelineIntoPose(
    asset: TimelineAsset, time: number, rootEntity: Entity,
    deps: SampleDeps, pose: Pose, opts?: SampleOptions,
): void {
    sampleTimelineInto(asset, time, rootEntity, deps, poseSink(pose, deps.world), opts);
}

/** {@link sampleTimeline} bound to the real component registry and child resolver. */
export function sampleTimelineInWorld(
    asset: TimelineAsset, time: number, world: SampleWorld & Pick<World, 'tryGet'>, rootEntity: Entity, opts?: SampleOptions,
): void {
    sampleTimeline(asset, time, rootEntity, {
        world,
        getComponent,
        resolveChild: (root, childPath) => resolveChildEntity(world, root, childPath),
    }, opts);
}
