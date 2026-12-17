// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TimelineDrive.ts
 * @brief   Per-frame timeline runtime: advances each entity's clock, samples property tracks, fires events.
 *
 * Events use the same playhead runs as animator motions; a folded sample time alone loses the direction at
 * loop seams and ping-pong turns.
 */

import { sampleAnimationTracks } from './timelineAnimation';
import { applyWrapMode, sampleTimeline, type SampleDeps, type SampleOptions } from './TimelineEvaluator';
import { applyTimelineEvent, TimelineEventType } from './TimelineRuntime';
import { TrackType, WrapMode, type TimelineAsset } from './TimelineTypes';
import { forEachParticleEvent, playheadRuns, runCrosses, collectSignals, type PlayheadRun, type TimelineSignal } from './timelineEvents';
import { collectSequencePlayback, resolveActiveShot, type ActiveShot, type SequenceLayer, type SequenceLookup } from './timelineSequences';
import type { ParticleAPI } from '../particle/ParticleAPI';
import type { AudioAPI } from '../audio/Audio';
import type { Entity } from '../types';

/** Per-entity playback state. */
export interface TimelineState {
    time: number;
    prevTime: number;
    /** Unfolded playback time within the range. Optional so callers can build a state record without it. */
    phase?: number;
    /** Whether the entry instant has already been dispatched. */
    started?: boolean;
    /** A playhead seek that has yet to be sampled. */
    seekPending?: boolean;
    playing: boolean;
    speed: number;
    wrapMode: WrapMode;
    /** Per spine event-track (keyed by track index in asset.tracks): current clip, or -1. */
    spineClipIndices: Record<number, number>;
    /** The timelines playing inside this one, by `SequenceLayer.key`: where each was last step, for edge detection. */
    nested: Record<string, { time: number; phase?: number; spineClipIndices: Record<number, number> }>;
    /** The playback range; a `rangeEnd` of 0 is the timeline's own end. Absent, the whole timeline. */
    rangeStart?: number;
    rangeEnd?: number;
    /** How many times a looping or ping-pong timeline has come round, counted as it plays. */
    laps?: number;
}

export function createTimelineState(wrapMode: WrapMode = WrapMode.Once, speed = 1): TimelineState {
    return { time: 0, prevTime: 0, phase: 0, started: false, playing: false, speed, wrapMode, spineClipIndices: {}, nested: {} };
}

export interface FiredEvent {
    kind: number; // TimelineEventType
    entity: Entity;
    intParam: number; // loop / active
    floatParam: number; // clip speed / volume
    str: string; // animation / clip path
}

/** Edge-detects event-track triggers over playback runs. Mutates `state.spineClipIndices`. */
export function detectTimelineEvents(
    asset: TimelineAsset, state: TimelineState,
    resolveChild: (root: Entity, childPath: string) => Entity | null, root: Entity,
    // Tuples are forward-only intervals; runs also carry a ping-pong return and the entry instant.
    // Level tracks (Spine, Activation) read `state.time` directly and ignore this.
    segments: ReadonlyArray<readonly [number, number] | PlayheadRun> = [[state.prevTime, state.time]],
    // A clip crossed between samples contributes only its instantaneous cues.
    sampleLevels = true,
): FiredEvent[] {
    const out: FiredEvent[] = [];
    const { time } = state;
    const runs = segments.map(segment => 'from' in segment ? segment : {
        from: segment[0], to: Math.max(segment[0], segment[1]),
        inclusiveStart: segment[0] === 0 && segment[1] > segment[0],
    });

    for (let i = 0; i < asset.tracks.length; i++) {
        const track = asset.tracks[i];
        if (track.type === TrackType.Property || track.type === TrackType.AnimFrames) continue;
        if (!sampleLevels && (track.type === TrackType.Spine || track.type === TrackType.Activation)) continue;

        const target = resolveChild(root, track.childPath);
        if (target == null) continue;

        switch (track.type) {
            case TrackType.Particle: {
                forEachParticleEvent(track, runs, action => {
                    out.push({ kind: TimelineEventType.ParticleAction, entity: target, intParam: 0, floatParam: 0, str: action });
                });
                break;
            }
            case TrackType.Spine: {
                let currentClip = -1;
                for (let ci = track.clips.length - 1; ci >= 0; ci--) {
                    const c = track.clips[ci];
                    if (time >= c.start && time < c.start + c.duration) { currentClip = ci; break; }
                }
                const prevClip = state.spineClipIndices[i] ?? -1;
                if (currentClip !== prevClip) {
                    state.spineClipIndices[i] = currentClip;
                    if (currentClip === -1) {
                        if (prevClip >= 0) out.push({ kind: TimelineEventType.SpineStop, entity: target, intParam: 0, floatParam: 0, str: '' });
                    } else {
                        const c = track.clips[currentClip];
                        out.push({ kind: TimelineEventType.SpinePlay, entity: target, intParam: c.loop ? 1 : 0, floatParam: c.speed, str: c.animation });
                    }
                }
                break;
            }
            case TrackType.CameraShake: {
                for (const run of runs) {
                    for (const s of track.shakes) {
                        if (runCrosses(run, s.time)) out.push({ kind: TimelineEventType.CameraShake, entity: target, intParam: 0, floatParam: s.force, str: '' });
                    }
                }
                break;
            }
            case TrackType.SpriteAnim: {
                for (const run of runs) {
                    if (runCrosses(run, track.startTime)) {
                        out.push({ kind: TimelineEventType.SpriteAnimPlay, entity: target, intParam: 0, floatParam: 0, str: track.clip });
                        break; // fire at most once across the seam segments
                    }
                }
                break;
            }
            case TrackType.Audio: {
                for (const run of runs) {
                    for (const e of track.events) {
                        // A clip is a voice kept while the playhead is inside it (timelineAudio.ts), not a one-shot.
                        if ((e.duration ?? 0) > 0) continue;
                        if (runCrosses(run, e.time)) {
                            out.push({ kind: TimelineEventType.AudioPlay, entity: target, intParam: 0, floatParam: e.volume, str: e.clip });
                        }
                    }
                }
                break;
            }
            case TrackType.Activation: {
                let active = false;
                for (const r of track.ranges) {
                    if (time >= r.start && time < r.end) { active = true; break; }
                }
                out.push({ kind: TimelineEventType.ActivationSet, entity: target, intParam: active ? 1 : 0, floatParam: 0, str: '' });
                break;
            }
        }
    }
    return out;
}

export interface AdvanceContext {
    deps: SampleDeps;
    /** Reconcile spawn clips at the new playhead before tracks resolve their targets. Null means stopped. */
    syncSpawns?: (time: number | null) => void;
    audio?: AudioAPI | null;
    particle?: Pick<ParticleAPI, 'play' | 'stop' | 'reset'> | null;
    /** Skip-channel filter (editor mute); forwarded to the sampler. */
    sampleOpts?: SampleOptions;
    /** Side-effect hook after a property field is applied (e.g. UINode anim flags). */
    onPropertyApplied?: (entity: Entity, asset: TimelineAsset) => void;
    /** Report a property sample that wrote to the world, including nested clips and paused seeks. */
    onPropertiesWritten?: () => void;
    /** How a sequence clip finds the timeline it plays; without it nested clips are not played. */
    lookup?: SequenceLookup;
    /** Whether the owner still holds this player state. */
    isCurrent?: () => boolean;
    /** Reuse the layers sampled this step. Undefined means callbacks may have changed them. */
    onSequenceLayers?: (layers: readonly SequenceLayer[] | undefined) => void;
    /** The view this step asks for (null: none), for the camera director. */
    onShot?: (shot: ActiveShot | null) => void;
    /** Events and markers relative to `root`. Check `isCurrent` between callbacks that can move the playhead. */
    onSignals?: (signals: TimelineSignal[], root: Entity, isCurrent?: () => boolean) => void;
    /** A camera shake the playhead crossed: from `entity`, at `force` (TimelinePlugin fires it). */
    onShake?: (entity: Entity, force: number) => void;
}

/** Applies one detected event: a camera shake to the context's handler, the rest as the runtime applies them. */
function applyEvent(ctx: AdvanceContext, e: FiredEvent): void {
    if (e.kind === TimelineEventType.CameraShake) { ctx.onShake?.(e.entity, e.floatParam); return; }
    applyTimelineEvent(ctx.deps.world, ctx.audio ?? null, e.kind, e.entity, e.intParam, e.floatParam, e.str, ctx.particle);
}

function dispatchSignals(
    ctx: AdvanceContext, asset: TimelineAsset, root: Entity, runs: readonly PlayheadRun[], isCurrent: () => boolean,
): boolean {
    if (!ctx.onSignals) return false;
    const signals: TimelineSignal[] = [];
    collectSignals(asset, runs, signals);
    if (!signals.length) return false;
    ctx.onSignals(signals, root, isCurrent);
    return true;
}

function dispatchStepCues(
    ctx: AdvanceContext, asset: TimelineAsset, state: TimelineState, root: Entity,
    runs: readonly PlayheadRun[], isCurrent: () => boolean, sampleLevels = true,
): boolean {
    const events = detectTimelineEvents(asset, state, ctx.deps.resolveChild, root, runs, sampleLevels);
    for (const event of events) {
        if (!isCurrent()) return false;
        applyEvent(ctx, event);
    }
    return isCurrent() && (dispatchSignals(ctx, asset, root, runs, isCurrent) || events.length > 0);
}

function currentSample(state: TimelineState, ctx: AdvanceContext): () => boolean {
    const { time, phase, started, nested } = state;
    return () => !state.seekPending && state.time === time && state.phase === phase
        && state.started === started && state.nested === nested && ctx.isCurrent?.() !== false;
}

// ---------------------------------------------------------------------------
// TimelinePlayer flag contract
// ---------------------------------------------------------------------------

/**
 * The `TimelinePlayer` flags, structurally typed to avoid importing the plugin. They are the single playback
 * channel for the editor, game code and AI actions; the two functions below reconcile them with {@link TimelineState}.
 */
export interface TimelinePlayerFlags {
    playing: boolean;
    finished: boolean;
}

/**
 * Pre-advance, component to state. Raising `playing` while `finished` is latched replays the clip from the top,
 * the only way a completed Once clip runs again. True when `finished` was cleared and needs a write-back.
 */
export function applyPlayerFlags(flags: TimelinePlayerFlags, state: TimelineState): boolean {
    let changed = false;
    if (flags.playing && flags.finished) {
        state.time = 0;
        state.prevTime = 0;
        state.phase = 0;
        state.started = false;
        state.spineClipIndices = {};
        state.nested = {};
        flags.finished = false;
        changed = true;
    }
    state.playing = flags.playing;
    return changed;
}

/**
 * Post-advance, state to component. A clip that just hit its Once end clears `playing` and latches `finished`
 * (read by the `timeline.finished` AI condition); any other stop only clears `playing`. True when it needs a write-back.
 */
export function latchPlayerFinish(
    flags: TimelinePlayerFlags, state: TimelineState, justFinished: boolean,
): boolean {
    if (!state.playing && flags.playing) {
        flags.playing = false;
        if (justFinished) flags.finished = true;
        return true;
    }
    return false;
}

/** Advances one entity's timeline by `dt`. True when a Once clip just reached its end, so the caller can flip `playing`. */
export function advanceTimelineTS(
    asset: TimelineAsset, root: Entity, state: TimelineState, dt: number, ctx: AdvanceContext,
): boolean {
    const seeking = state.seekPending;
    if (seeking) state.seekPending = false;
    if (!state.playing) {
        const isCurrent = currentSample(state, ctx);
        ctx.syncSpawns?.(!state.started && state.time === 0 ? null : state.time);
        if (seeking && state.started && isCurrent()) {
            sampleLayer(asset, state.time, root, ctx);
            if (!isCurrent()) return false;
            const layers = ctx.lookup ? advanceNested(asset, root, state, ctx, ctx.lookup, isCurrent) : [];
            if (!isCurrent()) return false;
            ctx.onSequenceLayers?.(layers);
            if (isCurrent()) ctx.onShot?.(resolveActiveShot(asset, state.time, root, ctx.deps.resolveChild, ctx.lookup ?? NO_TIMELINES, layers));
        }
        return false;
    }

    // The range played: [from, to] of the timeline, the whole of it by default. The clock runs in the range's own
    // time (`phase`), and `state.time` is where that is in the timeline.
    const from = Math.min(Math.max(0, state.rangeStart ?? 0), asset.duration);
    const to = (state.rangeEnd ?? 0) > from ? Math.min(state.rangeEnd!, asset.duration) : asset.duration;
    const span = Math.max(0, to - from);
    let phase = state.phase ?? state.time - from;
    // Callers may seek by writing `state.time` rather than through TimelineAPI.setTime; a time outside the
    // range starts it from its top.
    if (state.time < from - 1e-9 || state.time > to + 1e-9) phase = 0;
    else if (from + applyWrapMode(phase, span, state.wrapMode).time !== state.time) phase = state.time - from;
    state.prevTime = state.time;
    const advanced = phase + dt * state.speed;
    const wrapped = applyWrapMode(advanced, span, state.wrapMode);
    state.time = from + wrapped.time;
    state.phase = advanced;
    if (state.wrapMode !== WrapMode.Once && span > 0) {
        const laps = Math.floor(advanced / span) - Math.floor(Math.max(0, phase) / span);
        if (laps > 0) state.laps = (state.laps ?? 0) + laps;
    }

    const stillSampling = currentSample(state, ctx);
    ctx.syncSpawns?.(state.time);
    if (!stillSampling()) return false;
    sampleLayer(asset, state.time, root, ctx);
    if (!stillSampling()) return false;

    // The stretches the playhead covered, in the timeline's own time.
    const segments = from === 0 ? playheadRuns(phase, advanced, span, state.wrapMode, !state.started)
        : playheadRuns(phase, advanced, span, state.wrapMode, !state.started).map((r) => ({ ...r, from: r.from + from, to: r.to + from }));
    state.started = true;
    const isCurrent = currentSample(state, ctx);
    dispatchStepCues(ctx, asset, state, root, segments, isCurrent);
    if (!isCurrent()) return false;

    const lookup = ctx.lookup ?? NO_TIMELINES;
    const layers = ctx.lookup ? advanceNested(asset, root, state, ctx, ctx.lookup, isCurrent, segments) : [];
    if (!isCurrent()) return false;
    ctx.onSequenceLayers?.(layers);
    if (!isCurrent()) return false;
    ctx.onShot?.(resolveActiveShot(asset, state.time, root, ctx.deps.resolveChild, lookup, layers));
    if (!isCurrent()) return false;

    if (wrapped.stopped) state.playing = false;
    return wrapped.stopped;
}

const NO_TIMELINES: SequenceLookup = () => undefined;

function sampleLayer(asset: TimelineAsset, time: number, root: Entity, ctx: AdvanceContext): void {
    if (sampleTimeline(asset, time, root, ctx.deps, ctx.sampleOpts)) ctx.onPropertiesWritten?.();
    if (ctx.lookup) sampleAnimationTracks(asset, time, root, ctx.deps, ctx.lookup);
    ctx.onPropertyApplied?.(root, asset);
}

/**
 * Sample the nested layers active at the current time and dispatch cues from every traversed layer.
 * Each layer uses the intervals of its own clock and resolves targets relative to its own root.
 */
function advanceNested(
    asset: TimelineAsset, root: Entity, state: TimelineState, ctx: AdvanceContext, lookup: SequenceLookup,
    isCurrent: () => boolean, runs?: readonly PlayheadRun[],
): SequenceLayer[] | undefined {
    const time = state.time;
    const playback = collectSequencePlayback(asset, time, runs, root, ctx.deps.resolveChild, lookup);
    const layers: SequenceLayer[] = [];
    let refresh = false;
    const live = new Set<string>();
    for (const { layer, sampled, traversal } of playback) {
        if (!isCurrent()) return undefined;
        if (sampled) {
            layers.push(layer);
            live.add(layer.key);
            sampleLayer(layer.asset, layer.time, layer.root, ctx);
            if (!isCurrent()) return undefined;
            refresh ||= !!ctx.onPropertyApplied;
        }
        const before = state.nested[layer.key];
        const spineClipIndices = before?.spineClipIndices ?? {};
        if (traversal) {
            const child = createTimelineState(WrapMode.Once, 1);
            child.time = layer.time;
            child.spineClipIndices = spineClipIndices;
            refresh = dispatchStepCues(ctx, layer.asset, child, layer.root, traversal, isCurrent, sampled) || refresh;
            if (!isCurrent()) return undefined;
        }
        if (sampled) {
            state.nested[layer.key] = { time: layer.time, phase: layer.phase, spineClipIndices };
        }
    }
    for (const key of Object.keys(state.nested)) if (!live.has(key)) delete state.nested[key];
    // Script callbacks can seek or rebind before the shot resolves.
    return refresh || time !== state.time ? undefined : layers;
}
