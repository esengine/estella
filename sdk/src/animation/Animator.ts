// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Animator.ts
 * @brief   Animation state machine (pure TypeScript) over motions of any kind.
 *
 * A state names a motion and the {@link MotionDriver} registered for its kind
 * plays it, so the graph is the same for a sprite sheet or a skinned model and a
 * new kind of animation is a registration, not another branch here.
 */

import { registeredAssetFields } from '../asset/registeredAssetFields';
import { defineComponent, namedFieldDiscovery, type ComponentDef } from '../ecs/component';
import { defineResource } from '../ecs/resource';
import type { Entity, Vec3 } from '../types';
import type { World } from '../ecs/world';
import {
    MotionRegistry, blend1DMotionDriver, blend2DMotionDriver,
    type AnimatorMotion, type AnimatorClipMotion, type AnimatorBlend1DMotion,
    type MotionContext, type MotionDriver, type MotionEvent, type MotionSpan, type MotionWindow,
    type RootMotionDelta,
} from './motion';
import { SPRITE_MOTION, spriteMotionDriver } from './spriteMotion';
import { Pose } from './pose';
import { poseStorageFor, type PoseStorage } from './poseStorage';
import { mixPoses, type WeightedPose } from './poseMix';
import { overlayPose, addPoseOver } from './layerStack';
import { MaskReach, type AnimatorMask } from './animatorMask';
import {
    avatarResolver, rebasePose, travelRatio, type AnimatorAvatar, type JointResolver,
} from './animatorAvatar';
import { solveAnimatorIK, type AnimatorIK, type GroundContext, type GroundProbe } from './animatorIK';
import { AnimatorRootMotion, type AnimatorRootMotionData } from './animatorRootMotion';
import { applyInertia, beginInertia, recordInertia, type InertiaState } from './inertialize';
import type { AnimatorEventSink } from './animatorEvent';
import { Parent, Transform, type TransformData } from '../ecs/component';
import { q } from '../math/quat';

// =============================================================================
// Controller definition (the graph data)
// =============================================================================

export type AnimatorParamType = 'float' | 'bool' | 'trigger';

export interface AnimatorParam {
    name: string;
    type: AnimatorParamType;
    /** Default value for float (number) / bool (boolean). Triggers default off. */
    default?: number | boolean;
    /**
     * A trigger's input buffer, in seconds of animator time: a set trigger no
     * transition uses within this long is dropped, so a press made long before a
     * combo window does not fire a late attack. Absent, a trigger waits until a
     * transition uses it.
     */
    buffer?: number;
}

/**
 * A transition condition. `trigger` passes when the trigger is set and consumes
 * it; `window` holds while the state being left has the window `param` names open
 * (a custom event with a duration on its clip, e.g. a combo's input window).
 * An empty name leaves the condition unbound and unable to pass.
 */
export type AnimatorCondition =
    | { param: string; op: 'gt' | 'lt' | 'eq' | 'neq'; value: number }
    | { param: string; op: 'true' | 'false' | 'trigger' | 'window' };

export interface AnimatorTransition {
    to: string;
    /** All must hold; empty is unconditional. */
    conditions: AnimatorCondition[];
    /**
     * Seconds to blend from the state being left into the one entered; absent or
     * 0 cuts. A sprite sheet is always switched, having no halfway pose.
     */
    duration?: number;
    /**
     * `crossfade` samples both motions and mixes them; `inertialize` plays the new
     * one at once and lets each joint's offset from the old one die away. Absent
     * takes the controller's `transitionBlend`.
     */
    blend?: AnimatorTransitionBlend;
    /**
     * Fire only once the current clip has finished, besides `conditions`. With no
     * conditions this auto-advances when the clip ends (e.g. attack to idle).
     */
    hasExitTime?: boolean;
}

/** How a transition carries the character from one motion to the next. */
export type AnimatorTransitionBlend = 'crossfade' | 'inertialize';

/** One stop on a 1D blend: at/above `value`, play `clip`. */
export interface AnimatorBlendThreshold {
    value: number;
    clip: string;
    speed?: number;
    loop?: boolean;
}

/**
 * 1D parameter-driven clip selection. The sprite channel plays one clip at a
 * time, so this selects by threshold rather than weighting poses. Thresholds may
 * be given in any order.
 */
export interface AnimatorBlend1D {
    /** Float parameter. */
    parameter: string;
    thresholds: AnimatorBlendThreshold[];
}

/** A state that drives a Spine skeletal animation instead of a sprite clip. */
export interface AnimatorSpineMotion {
    animation: string;
    loop?: boolean;
}

/**
 * Minimal channel the Animator uses to drive Spine, kept here so the animation
 * core does not depend on the optional spine module. `SpineManager` satisfies it
 * structurally; `SpinePlugin` injects it via `AnimatorController.setSpineDriver`.
 */
export interface SpineAnimationDriver {
    setAnimation(entity: Entity, animation: string, loop: boolean): void;
}

/**
 * A nested state machine. A state carrying one is a *container* (it plays no
 * motion of its own); on entry the machine descends to `initialState`, and the
 * container state's own `transitions` are the edges that exit the whole machine.
 */
export interface AnimatorSubMachine {
    states: AnimatorState[];
    initialState: string;
    /** Evaluated from every sub-state in this machine. */
    anyStateTransitions?: AnimatorTransition[];
}

export interface AnimatorState {
    name: string;
    /**
     * What this state plays, of any registered kind. Takes precedence over the
     * single-kind fields below, which are migrated to this.
     */
    motion?: AnimatorMotion;
    /** Mutually exclusive with `blend`/`spine`/`stateMachine`. */
    clip?: string;
    /** Mutually exclusive with `clip`/`spine`/`stateMachine`. */
    blend?: AnimatorBlend1D;
    spine?: AnimatorSpineMotion;
    /** Makes this a container state with no motion of its own. */
    stateMachine?: AnimatorSubMachine;
    /**
     * The root track leaves the pose and becomes a request on
     * {@link AnimatorRootMotion}. Per state, because a locomotion state is
     * stick-driven and a lunge is not, and the export cannot say which.
     */
    rootMotion?: boolean;
    speed?: number;
    /**
     * Float parameter scaling this state's clock (`dt * parameter`), whatever the
     * motion's kind; 0 holds the pose. A missing or negative parameter plays at
     * the normal rate or stops, never backwards.
     */
    speedParameter?: string;
    /**
     * Float parameter giving the world units left before the character stops: each
     * frame the state is put where its root track has that much travel left, so a
     * stop clip's feet rest where the character does. Once spent, plays on by time.
     * Never backwards. Needs a root track whose pace changes.
     */
    distanceParameter?: string;
    /** World units of travel left under which a state played by distance plays on by time instead. Default 2. */
    distanceFloor?: number;
    /** The most a state played by distance is run ahead of its own pace in one frame, as a multiple of it. Default 2.5. */
    distanceMaxPace?: number;
    loop?: boolean;
    transitions: AnimatorTransition[];
    /** Editor-only canvas position; the interpreter ignores it. */
    x?: number;
    y?: number;
}

/** How a layer's pose meets what the layers under it already said. */
export type AnimatorLayerBlend = 'override' | 'additive';

/**
 * A layer over the base one: a state machine of its own and how much of it
 * survives. The base layer has no `weight` or `blend`, there being nothing under it.
 */
export interface AnimatorLayer extends AnimatorScope {
    name: string;
    /** 0 leaves the layers below untouched, 1 states this layer whole. */
    weight?: number;
    blend?: AnimatorLayerBlend;
    /** Which part of the rig this layer may write; absent is all of it. */
    mask?: AnimatorMask;
}

/** What a `.esanimator` this build writes claims. */
export const ANIMATOR_FORMAT_VERSION = 2;

export interface AnimatorControllerDef {
    /**
     * Absent is 1, the shape before layers. A file claiming a version this build
     * does not know is refused rather than read for the parts it recognises,
     * which would drop a layer silently and animate the wrong character.
     */
    version?: number;
    parameters: AnimatorParam[];
    states: AnimatorState[];
    initialState: string;
    /** Evaluated from every state, before the current state's own. */
    anyStateTransitions?: AnimatorTransition[];
    /** Default for transitions that do not say; `crossfade` when absent. Inertialization applies to the base layer. */
    transitionBlend?: AnimatorTransitionBlend;
    /**
     * The `.esavatar` this controller's clips were authored against. With one on
     * the rig as well, a pose is restated from that rig's bind pose to this one;
     * a name map alone is only right between rigs that share a bind pose.
     */
    avatar?: string;
    /** Laid down in order over the base layer. */
    layers?: AnimatorLayer[];
    /**
     * Applied to the whole stack's answer, in order. Not per layer: a foot belongs
     * on the ground whichever layer decided how the leg swings.
     */
    ik?: AnimatorIK[];
}

/** Shared by the controller, every layer and every nested machine. */
export type AnimatorScope = Pick<AnimatorControllerDef, 'states' | 'initialState' | 'anyStateTransitions'>;

export function animatorLayerCount(def: AnimatorControllerDef): number {
    return 1 + (def.layers?.length ?? 0);
}

/**
 * Layer `index`'s active state, so each layer's state has one home: the base
 * layer's is `currentState`, which every single-layer reader expects.
 */
export function layerState(a: AnimatorData, index: number): string {
    return index === 0 ? a.currentState : (a.layerStates?.[index - 1] ?? '');
}

export function setLayerState(a: AnimatorData, index: number, path: string): void {
    if (index === 0) { a.currentState = path; return; }
    if (!a.layerStates) a.layerStates = [];
    while (a.layerStates.length < index) a.layerStates.push('');
    a.layerStates[index - 1] = path;
}

/** Layer `index`, the base one at 0. Null for an index the controller has not got. */
export function animatorLayer(def: AnimatorControllerDef, index: number): AnimatorScope | null {
    if (index === 0) return def;
    return def.layers?.[index - 1] ?? null;
}

/**
 * Every machine a controller runs, base layer first. Walk them through here: a
 * reader of `def.states` sees only the base layer and silently misses every
 * clip the other layers play.
 */
export function animatorScopes(def: AnimatorControllerDef): AnimatorScope[] {
    return [def, ...(def.layers ?? [])];
}

// =============================================================================
// Pure transition evaluator
// =============================================================================

export type AnimatorParamValues = Readonly<Record<string, number | boolean>>;

export interface AnimatorEvalResult {
    /** Null stays. */
    next: string | null;
    /** The caller resets them. */
    consumedTriggers: string[];
}

const NO_OPEN_WINDOWS: ReadonlySet<string> = new Set();
type OpenWindows = ReadonlySet<string> | (() => ReadonlySet<string>);

function conditionHolds(
    c: AnimatorCondition,
    params: AnimatorParamValues,
    triggers: ReadonlySet<string>,
    windows: OpenWindows,
): boolean {
    if (!c.param) return false;
    switch (c.op) {
        case 'gt': return Number(params[c.param] ?? 0) > c.value;
        case 'lt': return Number(params[c.param] ?? 0) < c.value;
        case 'eq': return Number(params[c.param] ?? 0) === c.value;
        case 'neq': return Number(params[c.param] ?? 0) !== c.value;
        case 'true': return params[c.param] === true;
        case 'false': return params[c.param] === false;
        case 'trigger': return triggers.has(c.param);
        case 'window': return (typeof windows === 'function' ? windows() : windows).has(c.param);
    }
}

interface ReadyTransition {
    targetPath: string[];
    usedTriggers: string[];
    fadeDuration: number;
    blend?: AnimatorTransitionBlend;
}

function firstReady(
    scope: AnimatorScope,
    list: readonly AnimatorTransition[] | undefined,
    params: AnimatorParamValues,
    triggers: ReadonlySet<string>,
    clipFinished: boolean,
    windows: OpenWindows,
): ReadyTransition | null {
    if (!list) return null;
    for (const t of list) {
        if (t.hasExitTime && !clipFinished) continue;
        let used: string[] | undefined;
        let ok = true;
        for (const c of t.conditions) {
            if (!conditionHolds(c, params, triggers, windows)) { ok = false; break; }
            if (c.op === 'trigger') (used ??= []).push(c.param);
        }
        if (!ok) continue;
        const entry = stateEntry(scope, t.to);
        if (entry.hasLeaf) return { targetPath: entry.path, usedTriggers: used ?? [], fadeDuration: t.duration ?? 0, blend: t.blend };
    }
    return null;
}

/**
 * One step of the state machine, without side effects. Any-state transitions are
 * checked before the current state's. `clipFinished` gates `hasExitTime`
 * transitions.
 */
export function evaluateAnimatorTransitions(
    def: AnimatorScope,
    currentState: string,
    params: AnimatorParamValues,
    triggers: ReadonlySet<string>,
    clipFinished: boolean = true,
    windows: ReadonlySet<string> = NO_OPEN_WINDOWS,
): AnimatorEvalResult {
    const fromAny = firstReady(def, def.anyStateTransitions, params, triggers, clipFinished, windows);
    const current = def.states.find((s) => s.name === currentState);
    const fired = fromAny ?? firstReady(def, current?.transitions, params, triggers, clipFinished, windows);
    return fired
        ? { next: fired.targetPath[0], consumedTriggers: fired.usedTriggers }
        : { next: null, consumedTriggers: [] };
}

// =============================================================================
// Nested state machines — path resolution + recursive evaluator (pure)
// =============================================================================

/** The active state is a `/`-separated path of state names (e.g. `Combat/Attack1`). */
export const STATE_PATH_SEP = '/';

/** Path from state `name` down through containers' initial states to a leaf. */
export function enterStatePath(scope: AnimatorScope, name: string): string[] {
    return stateEntry(scope, name).path;
}

function stateEntry(scope: AnimatorScope, name: string): { path: string[]; hasLeaf: boolean } {
    const path = [name];
    let state = scope.states.find(s => s.name === name);
    while (state?.stateMachine) {
        const machine = state.stateMachine;
        path.push(machine.initialState);
        state = machine.states.find(s => s.name === machine.initialState);
    }
    return { path, hasLeaf: state !== undefined };
}

interface ResolvedPath {
    segments: string[];
    /** The scope that contains `states[i]`. */
    scopes: AnimatorScope[];
    /** Outermost container down to the leaf. */
    states: AnimatorState[];
}

/** Null unless the path ends at a leaf. */
function resolveStatePath(top: AnimatorScope, path: string): ResolvedPath | null {
    if (!path) return null;
    const segments = path.split(STATE_PATH_SEP);
    const scopes: AnimatorScope[] = [];
    const states: AnimatorState[] = [];
    let scope: AnimatorScope = top;
    for (const seg of segments) {
        const st = scope.states.find((s) => s.name === seg);
        if (!st) return null;
        scopes.push(scope);
        states.push(st);
        if (!st.stateMachine) return states.length === segments.length ? { segments, scopes, states } : null;
        scope = st.stateMachine;
    }
    return null;
}

export interface AnimatorPathEvalResult {
    /** Null stays. */
    nextPath: string | null;
    consumedTriggers: string[];
    /** Seconds; 0 cuts. */
    fadeDuration: number;
    /** Absent takes the controller's. */
    blend?: AnimatorTransitionBlend;
}

/**
 * One step of a nested state machine over a path, without side effects. Order:
 * any-state edges from the outermost machine in, then the leaf's own, then
 * container exits from innermost out. A `to` resolves within the machine that
 * owns the transition.
 */
export function evaluateAnimatorPath(
    def: AnimatorScope,
    currentPath: string,
    params: AnimatorParamValues,
    triggers: ReadonlySet<string>,
    clipFinished: boolean = true,
    windows: ReadonlySet<string> = NO_OPEN_WINDOWS,
): AnimatorPathEvalResult {
    const resolved = resolveStatePath(def, currentPath);
    if (!resolved) return { nextPath: null, consumedTriggers: [], fadeDuration: 0 };
    return evaluateResolvedAnimatorPath(resolved, params, triggers, clipFinished, windows);
}

function evaluateResolvedAnimatorPath(
    resolved: ResolvedPath,
    params: AnimatorParamValues,
    triggers: ReadonlySet<string>,
    clipFinished: boolean,
    windows: OpenWindows,
): AnimatorPathEvalResult {
    const { segments, scopes, states } = resolved;
    for (let i = 0; i < scopes.length; i++) {
        const scope = scopes[i];
        const fired = firstReady(scope, scope.anyStateTransitions, params, triggers, clipFinished, windows);
        if (fired) return pathTransitionResult(segments, i, fired);
    }
    // The leaf runs before its containers, whose edges exit to their owning machine.
    for (let i = states.length - 1; i >= 0; i--) {
        const fired = firstReady(scopes[i], states[i].transitions, params, triggers, clipFinished, windows);
        if (fired) return pathTransitionResult(segments, i, fired);
    }
    return { nextPath: null, consumedTriggers: [], fadeDuration: 0 };
}

function pathTransitionResult(segments: string[], depth: number, fired: ReadyTransition): AnimatorPathEvalResult {
    const target = fired.targetPath.join(STATE_PATH_SEP);
    return {
        nextPath: depth === 0 ? target : segments.slice(0, depth).join(STATE_PATH_SEP) + STATE_PATH_SEP + target,
        consumedTriggers: fired.usedTriggers,
        fadeDuration: fired.fadeDuration,
        blend: fired.blend,
    };
}

export function leafStateOf(def: AnimatorScope, path: string): AnimatorState | null {
    const resolved = resolveStatePath(def, path);
    return resolved ? resolved.states[resolved.states.length - 1] : null;
}

/**
 * The threshold with the greatest `value` at or below `value`, the first stop
 * when below all, `{ clip: '' }` for an empty blend.
 */
export function selectBlendClip(blend: AnimatorBlend1D, value: number): AnimatorBlendThreshold {
    const sorted = [...blend.thresholds].sort((a, b) => a.value - b.value);
    if (sorted.length === 0) return { value: 0, clip: '' };
    let chosen = sorted[0];
    for (const t of sorted) {
        if (value >= t.value) chosen = t;
        else break;
    }
    return chosen;
}

/**
 * A stretch of the active motion's clip declared as lasting (a custom event with
 * a duration), reported while the playhead is inside it.
 *
 * @experimental
 */
export interface AnimatorWindow {
    /** The same while it stays open, new each time it opens. */
    id: number;
    layer: number;
    name: string;
    value: number;
    text: string;
    /** In the clip's own time. */
    start: number;
}

const NO_WINDOWS: readonly AnimatorWindow[] = [];

/** Motion kind for a Spine animation; the spine module registers its driver. */
export const SPINE_MOTION = 'spine';

/**
 * Motions migrated from the single-kind fields. States are stable objects, so
 * each converts once instead of allocating a shape every frame.
 */
const migratedMotions = new WeakMap<AnimatorState, AnimatorMotion | null>();

/** The speed parameter's value, or 1 for a state that names none. */
export function stateTimeScale(state: AnimatorState, params: Readonly<Record<string, number | boolean>>): number {
    if (!state.speedParameter) return 1;
    const value = params[state.speedParameter];
    return typeof value === 'number' && value > 0 ? value : typeof value === 'number' ? 0 : 1;
}

/** A legacy 1D sprite blend as a blend over motions; a stop's own speed/loop wins over the state's. */
function spriteBlendMotion(st: AnimatorState, blend: AnimatorBlend1D): AnimatorBlend1DMotion {
    return {
        kind: 'blend1d',
        parameter: blend.parameter,
        thresholds: blend.thresholds.map(t => ({
            value: t.value,
            motion: {
                kind: SPRITE_MOTION,
                clip: t.clip,
                speed: t.speed ?? st.speed,
                loop: t.loop ?? st.loop,
            } satisfies AnimatorClipMotion,
        })),
    };
}

/**
 * `clip`, `blend` or `spine` as a {@link AnimatorMotion}. The file migration and
 * the runtime cache share this one conversion so they cannot drift.
 */
export function legacyMotionOf(st: AnimatorState): AnimatorMotion | null {
    if (st.spine) return { kind: SPINE_MOTION, clip: st.spine.animation, loop: st.spine.loop };
    if (st.blend) return spriteBlendMotion(st, st.blend);
    if (st.clip) return { kind: SPRITE_MOTION, clip: st.clip, speed: st.speed, loop: st.loop };
    return null;
}

/**
 * What a state plays; null for a container. Files are normalized on load, so
 * this converts only a controller built in code with the older fields.
 */
export function motionOf(st: AnimatorState): AnimatorMotion | null {
    if (st.motion) return st.motion;
    const cached = migratedMotions.get(st);
    if (cached !== undefined) return cached;
    const motion = legacyMotionOf(st);

    migratedMotions.set(st, motion);
    return motion;
}

export function resolveParams(
    def: AnimatorControllerDef,
    overrides: ReadonlyMap<string, number | boolean>,
): Record<string, number | boolean> {
    const out: Record<string, number | boolean> = {};
    for (const p of def.parameters) {
        if (p.type === 'trigger') continue;
        out[p.name] = p.default ?? (p.type === 'bool' ? false : 0);
    }
    for (const [k, v] of overrides) out[k] = v;
    return out;
}

// =============================================================================
// Animator component
// =============================================================================

/** @beta */
export interface AnimatorData {
    controller: string;
    /** The base layer's active state; empty until the first update seeds it. */
    currentState: string;
    /** A `.esavatar` saying how this rig spells the joints the clips name; empty needs no translation. */
    avatar: string;
    /** Each layer above the base one, at its index minus one; the base layer's is {@link currentState}. */
    layerStates: string[];
    /**
     * The entity whose children the clips pose, when the model is a child of the
     * animator. Clip paths are found under it, and a root track is stated in its
     * axes and units. Empty poses the animator's own children.
     */
    rig?: Entity;
    enabled: boolean;
}

/** `v` in `entity`'s own axes and units, as its parent sees it. */
function inFrameOf(world: World, entity: Entity, v: Vec3): Vec3 {
    if (!world.has(entity, Transform)) return v;
    const t = world.get(entity, Transform) as TransformData;
    return q.rotate(t.rotation, { x: v.x * t.scale.x, y: v.y * t.scale.y, z: v.z * t.scale.z });
}

/**
 * A state machine over clips: gameplay sets parameters or fires triggers and the
 * controller picks what plays.
 *
 * @beta
 */
export const Animator: ComponentDef<AnimatorData> = defineComponent('Animator', {
    controller: '',
    avatar: '',
    currentState: '',
    layerStates: [] as string[],
    rig: 0 as Entity,
    enabled: true,
}, {
    entityFields: ['rig'],
    fields: {
        rig: { tooltip: 'The model this animator poses, when it is a child of this entity and not this entity itself. Empty poses the children of this one.' },
    },
    assetFields: [
        registeredAssetFields.Animator,
        { field: 'avatar', type: 'avatar' },
    ],
    // The avatar picker takes files only. Discovery also recognizes older scenes' short avatar paths.
    discoverAssets: namedFieldDiscovery([registeredAssetFields.Animator, { field: 'avatar', type: 'avatar', fileExtension: '.esavatar' }]),
});

/**
 * Controllers registered in code by path, process-wide. A loaded `.esanimator`
 * belongs to its realm instead, which {@link AnimatorControllerAPI.getController}
 * asks first.
 */
const animatorControllerStore = new Map<string, AnimatorControllerDef>();

export function registerAnimatorController(key: string, def: AnimatorControllerDef): void {
    animatorControllerStore.set(key, def);
}

export function getRegisteredAnimatorController(key: string): AnimatorControllerDef | undefined {
    return animatorControllerStore.get(key);
}

/** For tests and hot reload. */
export function clearAnimatorControllerStore(): void {
    animatorControllerStore.clear();
}

// =============================================================================
// AnimatorController — per-App registry + parameters + driving system
// =============================================================================

/**
 * One App's controller registry and per-entity parameters and triggers; runs each
 * Animator's state machine and plays its motions through the registered drivers.
 * Published as the {@link AnimatorController} resource.
 */
export class AnimatorControllerAPI {
    private assetControllers_: ((ref: string, entity?: Entity) => AnimatorControllerDef | undefined) | null = null;
    private assetAvatars_: ((ref: string, entity?: Entity) => AnimatorAvatar | undefined) | null = null;
    private readonly controllers = new Map<string, AnimatorControllerDef>();
    private readonly params = new Map<Entity, Map<string, number | boolean>>();
    private readonly triggers = new Map<Entity, Set<string>>();
    private readonly runtimes_ = new Map<Entity, AnimatorRuntime>();
    private readonly motions_ = new MotionRegistry();
    private groundProbe_: GroundProbe | null = null;

    constructor() {
        // Other kinds (timeline, spine) are registered by the module that owns them.
        this.motions_.register(SPRITE_MOTION, spriteMotionDriver);
        this.motions_.register('blend1d', blend1DMotionDriver);
        this.motions_.register('blend2d', blend2DMotionDriver);
    }

    /**
     * Called by the plugin that owns the kind. A state naming an unregistered kind
     * is inert rather than an error: a scene may use a module this build lacks.
     */
    registerMotionDriver<M extends AnimatorMotion>(
        kind: M['kind'], driver: MotionDriver<M>,
    ): void {
        this.motions_.register(kind, driver);
    }

    hasMotionDriver(kind: string): boolean {
        return this.motions_.has(kind);
    }

    /** Wired by a physics plugin; without one, foot-plant constraints leave the clip's feet alone. */
    setGroundProbe(probe: GroundProbe | null): void {
        this.groundProbe_ = probe;
    }

    /** Wired by SpinePlugin; without it, spine states are inert. */
    setSpineDriver(driver: SpineAnimationDriver | null): void {
        if (!driver) {
            this.motions_.unregister(SPINE_MOTION);
            return;
        }
        this.motions_.register<AnimatorClipMotion>(SPINE_MOTION, {
            // On entry only: re-setting the animation each frame would restart it.
            apply: (ctx: MotionContext, motion: AnimatorClipMotion, enter: boolean) => {
                if (enter) driver.setAnimation(ctx.entity, motion.clip, motion.loop ?? true);
            },
            // Completion lives in SpineManager, unread here; an exit-time transition
            // out of a spine state needs a condition.
            isFinished: () => false,
        });
    }

    // -- controller registry --------------------------------------------------

    registerController(name: string, def: AnimatorControllerDef): void {
        this.controllers.set(name, def);
    }

    unregisterController(name: string): void {
        this.controllers.delete(name);
    }

    /**
     * @internal Where a `.esanimator` comes from: this app's realm. Without one
     * only code registrations answer.
     */
    useAssetControllers(source: (ref: string, entity?: Entity) => AnimatorControllerDef | undefined): void {
        this.assetControllers_ = source;
    }

    /** Where a `.esavatar` comes from; without one, every path resolves as itself. */
    useAssetAvatars(source: (ref: string, entity?: Entity) => AnimatorAvatar | undefined): void {
        this.assetAvatars_ = source;
    }

    private avatarOf(ref: string | undefined, entity: Entity): AnimatorAvatar | null {
        return ref ? this.assetAvatars_?.(ref, entity) ?? null : null;
    }

    getController(name: string, entity?: Entity): AnimatorControllerDef | undefined {
        // Code registration, then this realm's asset, then the process-wide store.
        return this.controllers.get(name)
            ?? this.assetControllers_?.(name, entity)
            ?? getRegisteredAnimatorController(name);
    }

    clearControllers(): void {
        this.controllers.clear();
    }

    // -- parameters / triggers ------------------------------------------------

    setFloat(entity: Entity, name: string, value: number): void {
        this.paramStore(entity).set(name, value);
    }

    setBool(entity: Entity, name: string, value: boolean): void {
        this.paramStore(entity).set(name, value);
    }

    setTrigger(entity: Entity, name: string): void {
        this.triggerStore(entity).add(name);
        // A repeated press restarts the buffer.
        this.triggerAges_.get(entity)?.delete(name);
    }

    resetTrigger(entity: Entity, name: string): void {
        this.triggers.get(entity)?.delete(name);
        this.triggerAges_.get(entity)?.delete(name);
    }

    getFloat(entity: Entity, name: string): number {
        return Number(this.params.get(entity)?.get(name) ?? 0);
    }

    getBool(entity: Entity, name: string): boolean {
        return this.params.get(entity)?.get(name) === true;
    }

    /**
     * One animator's parameters and per-layer playback as of its last step, for an
     * editor's debugger; the active state is on the component. Null before the
     * first step.
     */
    debugView(entity: Entity): AnimatorDebugView | null {
        const rt = this.runtimes_.get(entity);
        if (!rt) return null;
        const params: Record<string, number | boolean> = {};
        for (const [k, v] of this.params.get(entity) ?? []) params[k] = v;
        const active = rt.inertia?.active;
        return {
            params,
            layers: rt.layers.map((l) => ({
                time: l.time,
                span: l.span,
                fade: l.fadeFrom ? { elapsed: l.fadeElapsed, duration: l.fadeDuration } : undefined,
            })),
            inertia: active ? { elapsed: active.elapsed, duration: active.duration } : undefined,
        };
    }

    /** Wire to world.onDespawn. */
    removeEntity(entity: Entity): void {
        this.params.delete(entity);
        this.triggers.delete(entity);
        this.triggerAges_.delete(entity);
        this.runtimes_.delete(entity);
    }

    private paramStore(entity: Entity): Map<string, number | boolean> {
        let m = this.params.get(entity);
        if (!m) { m = new Map(); this.params.set(entity, m); }
        return m;
    }

    private triggerStore(entity: Entity): Set<string> {
        let s = this.triggers.get(entity);
        if (!s) { s = new Set(); this.triggers.set(entity, s); }
        return s;
    }

    // -- per-frame system -----------------------------------------------------

    /**
     * `dt` advances the animator's own clock, which motions are sampled and
     * crossfades progress on. Clip events go to `events`; without one they are
     * dropped.
     */
    update(world: World, dt: number = 0, events?: AnimatorEventSink): void {
        // Last update's windows keep window ids stable; an entity not stepped this
        // update has none afterwards.
        const before = this.windowsBefore_;
        this.windowsBefore_ = this.windows_;
        this.windows_ = before;
        for (const list of this.windows_.values()) list.length = 0;
        this.windows_.clear();
        const entities = world.getEntitiesWithComponents([Animator]);
        if (entities.length === 0) return;
        const storage = poseStorageFor(world);
        const mark = storage.begin();
        try {
            this.updateEntities(world, entities, storage, dt, events);
        } finally {
            storage.end(mark);
        }
    }

    private updateEntities(
        world: World, entities: readonly Entity[], storage: PoseStorage, dt: number, events?: AnimatorEventSink,
    ): void {
        for (const entity of entities) {
            const a = world.get(entity, Animator) as AnimatorData;
            if (!a.enabled) continue;

            const def = this.getController(a.controller, entity);
            if (!def || animatorScopes(def).every((s) => s.states.length === 0)) continue;

            const actorKey = storage.keyFor(entity, world);
            if (!actorKey) continue;
            const count = animatorLayerCount(def);
            const params = resolveParams(def, this.params.get(entity) ?? EMPTY_PARAMS);
            const rig = this.avatarOf(a.avatar, entity);
            const clips = this.avatarOf(def.avatar, entity);
            const named = avatarResolver(world, rig);
            // A rig carried as a child: every path a clip names is under it, the root's own included.
            const rigRoot = this.rigRootOf(world, entity, a);
            const joints: JointResolver = rigRoot === entity
                ? named : (root, path) => named(root === entity ? rigRoot : root, path);
            const travel = travelRatio(clips, rig);
            const ctx = this.motions_.context(world, entity, params, joints);
            const rt = this.runtimeFor(entity, count, storage);
            rt.composed.reset();

            let wrote = false;
            this.spentTriggers_.length = 0;
            if (count > 1) this.motions_.beginLayerDrives();
            for (let index = 0; index < count; index++) {
                wrote = this.stepLayer(world, entity, a, def, index, ctx, rt, dt, events, travel)
                    || wrote;
            }
            if (count > 1) this.motions_.flushLayerDrives();
            // Consumed after every layer has been asked, so a trigger two layers
            // answer does not depend on which was stepped first.
            const triggers = this.triggers.get(entity);
            if (triggers) {
                for (const t of this.spentTriggers_) triggers.delete(t);
                if (triggers.size > 0) this.ageTriggers(entity, def, triggers, dt);
            }
            // Retargeting comes before the constraints, which measure where joints are.
            if (wrote && rig && clips) {
                rebasePose(rt.composed, entity, clips, rig, joints, world);
            }
            // Inertia carries the last frame's pose from before any constraint bent it;
            // the constraints then fit the carried pose like any other.
            if (wrote) {
                const inertia = rt.inertia ??= { lastDt: 0 };
                const starting = (rt.inertiaRequest ?? 0) > 0;
                if (starting) beginInertia(inertia, rt.composed, rt.inertiaRequest!);
                rt.inertiaRequest = 0;
                applyInertia(inertia, rt.composed, dt, starting);
                recordInertia(inertia, rt.composed, dt);
            }
            // Constraints bend this frame's composed pose, never the world's record of the last one.
            if (wrote && def.ik?.length) {
                const ground = this.groundFor(rt, dt);
                this.measureStride(world, entity, rt, ground, dt, strideEaseOf(def.ik));
                // Measured in the rig's own space: with the model carried as a child, that is the child's.
                solveAnimatorIK(world, rigRoot, rt.composed, def.ik, params, joints, ground);
            }
            // One write for the whole stack, not one per layer.
            if (wrote && storage.entities[entity] === actorKey) rt.composed.applyEvaluatedTo(world);
        }
    }

    /**
     * Run one layer's clock, transitions and pose over what the layers below put in
     * `rt.composed`. Answers whether it left a pose there; a sprite sheet writes
     * the entity directly instead.
     */
    private stepLayer(
        world: World, entity: Entity, a: AnimatorData, def: AnimatorControllerDef,
        index: number, ctx: MotionContext, rt: AnimatorRuntime, dt: number,
        events: AnimatorEventSink | undefined, travel: number,
    ): boolean {
        const scope = animatorLayer(def, index);
        if (!scope || scope.states.length === 0) return false;

        let fromPath = layerState(a, index);
        let resolved = resolveStatePath(scope, fromPath);
        if (!resolved) {
            fromPath = enterStatePath(scope, scope.initialState).join(STATE_PATH_SEP);
            resolved = resolveStatePath(scope, fromPath);
            if (!resolved) return false;
        }
        const leaf = resolved.states[resolved.states.length - 1];

        const params = ctx.params;
        const triggerSet = this.triggers.get(entity);
        const lrt = rt.layers[index]!;
        // Advance before asking whether the motion ran out, or every exit-time
        // transition fires one frame late.
        const leafMotion = motionOf(leaf);
        // A motion whose length changes while it plays (a blend whose weights shift)
        // keeps its phase: the clock is rescaled to the new length before it
        // advances, or the legs jump.
        const length = leafMotion !== null ? ctx.duration(leafMotion) : 0;
        if (lrt.span > 0 && length > 0 && length !== lrt.span) {
            const k = length / lrt.span;
            lrt.time *= k;
            lrt.prevTime *= k;
        }
        lrt.span = length;
        this.advance(lrt, dt * stateTimeScale(leaf, params));
        if (leaf.distanceParameter && leafMotion !== null && fromPath === layerState(a, index)) {
            const left = Number(params[leaf.distanceParameter] ?? 0);
            if (left > (leaf.distanceFloor ?? DISTANCE_MATCH_FLOOR)) {
                const at = this.timeWithTravelLeft(world, entity, ctx, leafMotion, left);
                if (at !== null) {
                    // The first frame jumps straight to its place. After that the pace is
                    // capped: near the end a nearly stopped root puts a sliver of distance
                    // far apart in time, and the feet would jump across it.
                    const first = lrt.prevTime <= 0;
                    const most = first ? Infinity : lrt.prevTime + dt * (leaf.distanceMaxPace ?? DISTANCE_MATCH_MAX_PACE);
                    lrt.time = Math.min(Math.max(lrt.prevTime, at), most);
                }
            }
        }
        // A newly seeded layer has yet to play its initial motion. A previous
        // controller or standalone player may have finished that very clip.
        const clipFinished = fromPath === layerState(a, index) && leafMotion !== null
            && this.motionEnded(ctx, leafMotion, lrt.time);

        // Windows over the whole stretch the clock just covered, so one shorter
        // than a frame is not lost.
        let sampled: Set<string> | undefined;
        const open = leafMotion ? () => {
            if (sampled) return sampled;
            const names = this.openNames_;
            names.clear();
            const held = this.windowScratch_;
            held.length = 0;
            ctx.windows(leafMotion, { from: lrt.prevTime, to: lrt.time, inclusiveStart: lrt.entered }, held);
            for (const w of held) names.add(w.name);
            sampled = names;
            return names;
        } : NO_OPEN_WINDOWS;
        const { nextPath, consumedTriggers, fadeDuration, blend } = evaluateResolvedAnimatorPath(
            resolved, params, triggerSet ?? EMPTY_TRIGGERS, clipFinished, open,
        );
        for (const t of consumedTriggers) this.spentTriggers_.push(t);

        const target = nextPath ?? fromPath;
        // Also true on the frame a layer is seeded.
        const stateChanged = target !== layerState(a, index);
        if (stateChanged) {
            setLayerState(a, index, target);
            world.insert(entity, Animator, a);
        }
        const targetLeaf = nextPath ? leafStateOf(scope, target) : leaf;
        if (!targetLeaf) return false;
        // Driven every frame: a blend's selection changes without a state change.
        // A driver is a no-op in steady state.
        const motion = targetLeaf === leaf ? leafMotion : motionOf(targetLeaf);

        if (stateChanged) {
            // Inertia applies to the base layer only: the state is cut to and the
            // composed pose carried into it. Upper layers crossfade.
            const byInertia = index === 0 && nextPath !== null && fadeDuration > 0
                && (blend ?? def.transitionBlend) === 'inertialize';
            this.beginState(lrt, leafMotion, leaf.rootMotion === true, motion, byInertia ? 0 : fadeDuration);
            if (byInertia) rt.inertiaRequest = fadeDuration;
        }
        // Only the base layer moves the character; two layers would give two answers.
        const drivesRoot = index === 0 && targetLeaf.rootMotion === true;
        // A layer at weight zero writes nothing, sprite sheets included, but its
        // machine still runs and posts events.
        const weight = index === 0 ? 1 : (def.layers![index - 1]!.weight ?? 1);
        const posed = motion !== null && weight > 0
            && this.poseLayer(world, ctx, lrt, motion, drivesRoot, stateChanged);

        if (posed) this.compose(world, ctx, def, index, rt, posed, motion!);

        // Closed on the frame the state is entered, so an event at time 0 fires.
        const span: MotionSpan = {
            from: lrt.prevTime, to: lrt.time, inclusiveStart: lrt.entered,
        };
        if (motion) {
            this.emitEvents(ctx, entity, motion, span, events);
            this.gatherWindows(ctx, entity, index, motion, span, stateChanged);
        }
        if (index === 0) {
            this.publishRootMotion(world, entity, ctx, motion, span, drivesRoot, travel);
            rt.motionSpeed = this.travelSpeed(world, entity, ctx, motion, span, dt, travel, rt);
        }
        return posed !== null;
    }

    /**
     * The base layer states `pose` outright; an upper layer overrides toward it or
     * adds its offset from its own rest. Neither commutes, unlike the crossfade
     * mixer.
     */
    private compose(
        world: World, ctx: MotionContext, def: AnimatorControllerDef, index: number,
        rt: AnimatorRuntime, pose: Pose, motion: AnimatorMotion,
    ): void {
        if (index === 0) {
            overlayPose(rt.composed, pose, 1, world, null);
            return;
        }
        const layer = def.layers![index - 1]!;
        const weight = layer.weight ?? 1;
        const reach = this.reachFor(world, ctx.entity, rt.layers[index]!, layer.mask, ctx.resolveJoint);
        if (layer.blend !== 'additive') {
            overlayPose(rt.composed, pose, weight, world, reach);
            return;
        }
        rt.rest.reset();
        ctx.extractRootMotion = false;
        // An additive clip's rest is its own first frame.
        if (ctx.sample(motion, 0, rt.rest)) {
            addPoseOver(rt.composed, pose, rt.rest, weight, world, reach);
        }
    }

    /**
     * Post the events the active motion crossed. A motion fading out posts none,
     * or an attack cancelled into a dodge would still land its hit.
     */
    private emitEvents(
        ctx: MotionContext, entity: Entity,
        motion: AnimatorMotion, span: MotionSpan, events?: AnimatorEventSink,
    ): void {
        const crossed = this.eventScratch_;
        crossed.length = 0;
        ctx.events(motion, span, crossed);
        for (const e of crossed) {
            events?.send({ entity, name: e.name, value: e.value, text: e.text });
        }
    }

    /**
     * Record the windows the active motion holds open; a fading motion holds none.
     * An id stays while a window stays open and is new each opening, a state
     * change included, so back-to-back attacks are two.
     */
    private gatherWindows(
        ctx: MotionContext, entity: Entity, layer: number,
        motion: AnimatorMotion, span: MotionSpan, entered: boolean,
    ): void {
        const found = this.windowScratch_;
        found.length = 0;
        ctx.windows(motion, span, found);
        if (found.length === 0) return;
        let list = this.windows_.get(entity);
        if (!list) {
            list = [];
            this.windows_.set(entity, list);
        }
        const earlier = entered ? undefined : this.windowsBefore_.get(entity);
        for (const w of found) {
            const kept = earlier?.find((o) => o.layer === layer && o.name === w.name && o.start === w.start);
            list.push({
                id: kept?.id ?? this.nextWindowId_++,
                layer, name: w.name, value: w.value, text: w.text, start: w.start,
            });
        }
    }

    /**
     * Every layer's open windows on `entity` as of the last update.
     *
     * @experimental
     */
    windowsOf(entity: Entity): readonly AnimatorWindow[] {
        return this.windows_.get(entity) ?? NO_WINDOWS;
    }

    /** @experimental */
    openWindow(entity: Entity, name: string): AnimatorWindow | null {
        const list = this.windows_.get(entity);
        if (!list) return null;
        for (const w of list) if (w.name === name) return w;
        return null;
    }

    /**
     * Publish the root-motion request in world space, paired with the seconds it
     * covers because the consumer usually steps on another clock.
     */
    private publishRootMotion(
        world: World, entity: Entity, ctx: MotionContext,
        motion: AnimatorMotion | null, span: MotionSpan, drivesRoot: boolean, travel: number,
    ): void {
        if (!world.has(entity, AnimatorRootMotion)) return;
        const out = this.rootScratch_;
        const active = drivesRoot
            && (world.get(entity, AnimatorRootMotion) as AnimatorRootMotionData).enabled;
        // A root-motion state whose clip has no root track asks to stand still.
        const stated = active && motion !== null && ctx.rootDelta(motion, span, out);
        const local = stated ? out.position : ZERO_VEC;
        const turn = stated ? out.rotation : IDENTITY_QUAT;
        // A root track is in the frame of the entity it is the root of, scale
        // included; with the rig carried as a child, the character's frame applies
        // after the child's.
        let moved: Vec3 = local;
        const rigRoot = this.rigRootOf(world, entity, world.get(entity, Animator) as AnimatorData);
        if (stated) {
            if (rigRoot !== entity) moved = inFrameOf(world, rigRoot, moved);
            moved = inFrameOf(world, entity, moved);
        }

        world.update(entity, AnimatorRootMotion, (data: AnimatorRootMotionData) => {
            data.active = active;
            // A taller rig covers more ground per step but turns by the same angle.
            data.deltaPosition.x = moved.x * travel;
            data.deltaPosition.y = moved.y * travel;
            data.deltaPosition.z = moved.z * travel;
            data.deltaRotation.w = turn.w;
            data.deltaRotation.x = turn.x;
            data.deltaRotation.y = turn.y;
            data.deltaRotation.z = turn.z;
            data.deltaTime = active ? span.to - span.from : 0;
        });
    }

    /**
     * World units a second the base motion's root track travels this frame; 0
     * without one. Read even when nothing moves the character by it, since a
     * stride warp compares it with how fast the character went.
     */
    private travelSpeed(
        world: World, entity: Entity, ctx: MotionContext, motion: AnimatorMotion | null, span: MotionSpan,
        dt: number, travel: number, rt: AnimatorRuntime,
    ): number {
        if (motion === null || dt <= 0) return 0;
        const out = this.speedScratch_;
        if (!ctx.rootDelta(motion, span, out)) return 0;
        let moved: Vec3 = out.position;
        const rigRoot = this.rigRootOf(world, entity, world.get(entity, Animator) as AnimatorData);
        if (rigRoot !== entity) moved = inFrameOf(world, rigRoot, moved);
        moved = inFrameOf(world, entity, moved);
        const ground = Math.hypot(moved.x, moved.z);
        if (ground > 1e-9) rt.motionDirection = { x: moved.x / ground, z: moved.z / ground };
        return ground * travel / dt;
    }

    /**
     * Ratio of the character's ground speed to its motion's, and its heading, for
     * stride and orientation warps. Measured from the last position whoever moved
     * it, and eased so one jolted frame does not throw the legs.
     */
    private measureStride(
        world: World, entity: Entity, rt: AnimatorRuntime, ground: GroundContext, dt: number, ease: number,
    ): void {
        if (!world.has(entity, Transform) || dt <= 0) return;
        const t = world.get(entity, Transform) as TransformData;
        const at = world.has(entity, Parent) ? t.worldPosition : t.position;
        const last = rt.lastAt;
        if (!last) { rt.lastAt = { x: at.x, z: at.z }; rt.sinceMoved = 0; return; }
        // On a display faster than the fixed step the character does not move every
        // frame: speed is distance since it last moved, not zero then double.
        const since = (rt.sinceMoved ?? 0) + dt;
        const dx = at.x - last.x, dz = at.z - last.z;
        let vx: number, vz: number;
        if (dx * dx + dz * dz > 1e-12) {
            vx = dx / since; vz = dz / since;
            rt.lastAt = { x: at.x, z: at.z };
            rt.sinceMoved = 0;
            rt.lastVelocity = { x: vx, z: vz };
        } else if (since < STILL_AFTER) {
            rt.sinceMoved = since;
            vx = rt.lastVelocity?.x ?? 0; vz = rt.lastVelocity?.z ?? 0;
        } else {
            rt.sinceMoved = since;
            vx = 0; vz = 0;
        }
        const went = Math.hypot(vx, vz);
        const goes = rt.motionSpeed ?? 0;
        // A motion that travels nowhere has no stride to fit. While stopping, strides
        // shrink all the way down rather than snapping back to the clip's.
        const wanted = goes > 1e-3 ? went / goes : 1;
        const was = ground.stride?.ratio ?? 1;
        const k = ease > 0 ? 1 - Math.exp(-dt / ease) : 1;
        // The angle about up between the heading and the motion's direction; 0 while either stands still.
        const from = rt.motionDirection;
        let turned = 0;
        if (from && goes > 1e-3 && went > 1e-3) {
            turned = Math.atan2(from.z * vx - from.x * vz, from.x * vx + from.z * vz);
        }
        const wasTurned = ground.stride?.angle ?? 0;
        ground.stride = {
            ratio: was + (wanted - was) * k,
            direction: went > 1e-3 ? { x: vx / went, y: 0, z: vz / went } : ground.stride?.direction ?? { x: 0, y: 0, z: 1 },
            angle: wasTurned + (turned - wasTurned) * k,
        };
    }

    /**
     * The time at which the root track has `left` world units still to travel;
     * null for a motion that travels nowhere. Travel left only falls, so bisection
     * finds it.
     */
    private timeWithTravelLeft(
        world: World, entity: Entity, ctx: MotionContext, motion: AnimatorMotion, left: number,
    ): number | null {
        const end = ctx.duration(motion);
        if (!(end > 0)) return null;
        const rigRoot = this.rigRootOf(world, entity, world.get(entity, Animator) as AnimatorData);
        const out = this.speedScratch_;
        const travelFrom = (t: number): number => {
            if (!ctx.rootDelta(motion, { from: t, to: end, inclusiveStart: false }, out)) return -1;
            let moved: Vec3 = out.position;
            if (rigRoot !== entity) moved = inFrameOf(world, rigRoot, moved);
            moved = inFrameOf(world, entity, moved);
            return Math.hypot(moved.x, moved.z);
        };
        const whole = travelFrom(0);
        if (whole <= 0) return null;
        if (left >= whole) return 0;
        let lo = 0, hi = end;
        for (let i = 0; i < 24; i++) {
            const mid = 0.5 * (lo + hi);
            if (travelFrom(mid) > left) lo = mid; else hi = mid;
        }
        return 0.5 * (lo + hi);
    }

    private rigRootOf(world: World, entity: Entity, data: AnimatorData): Entity {
        const rig = data.rig;
        return rig && world.has(rig, Transform) ? rig : entity;
    }

    /**
     * The clock restarts and the motion being left keeps running to fade out of,
     * only when both can be sampled: a fade over a switched motion would be a pause.
     */
    private beginState(
        rt: LayerRuntime,
        leaving: AnimatorMotion | null, leavingDrivesRoot: boolean,
        entering: AnimatorMotion | null, fadeDuration: number,
    ): void {
        const blendable = fadeDuration > 0 && leaving !== null && entering !== null
            && this.canSample(leaving) && this.canSample(entering);
        if (blendable) {
            rt.fadeFrom = leaving;
            rt.fadeFromRoot = leavingDrivesRoot;
            rt.fadeFromTime = rt.time;
            rt.fadeElapsed = 0;
            rt.fadeDuration = fadeDuration;
        } else {
            rt.fadeFrom = null;
        }
        rt.time = 0;
        rt.prevTime = 0;
        rt.span = 0;
        rt.entered = true;
    }

    private advance(rt: LayerRuntime, dt: number): void {
        rt.prevTime = rt.time;
        rt.entered = false;
        rt.time += dt;
        if (rt.fadeFrom === null) return;
        rt.fadeFromTime += dt;
        rt.fadeElapsed += dt;
        if (rt.fadeElapsed >= rt.fadeDuration) rt.fadeFrom = null;
    }

    private reachFor(
        world: World, entity: Entity, rt: LayerRuntime, mask: AnimatorMask | undefined,
        resolveJoint: JointResolver,
    ): MaskReach | null {
        if (!mask) return null;
        const reach = rt.reach ?? (rt.reach = new MaskReach());
        reach.resolve(world, entity, mask, resolveJoint);
        return reach;
    }

    /**
     * This layer's pose for the stack, already mixed when a fade runs. Null for a
     * motion that can only be driven, such as a sprite sheet.
     */
    private poseLayer(
        world: World, ctx: MotionContext, rt: LayerRuntime,
        motion: AnimatorMotion, drivesRoot: boolean, enter: boolean,
    ): Pose | null {
        if (rt.fadeFrom !== null) {
            rt.poseFrom.reset();
            rt.poseTo.reset();
            ctx.extractRootMotion = rt.fadeFromRoot;
            const from = ctx.sample(rt.fadeFrom, rt.fadeFromTime, rt.poseFrom);
            ctx.extractRootMotion = drivesRoot;
            const to = ctx.sample(motion, rt.time, rt.poseTo);
            if (from && to) {
                const t = Math.min(rt.fadeElapsed / rt.fadeDuration, 1);
                rt.mixed.reset();
                rt.fade[0].pose = rt.poseFrom; rt.fade[0].weight = 1 - t;
                rt.fade[1].pose = rt.poseTo; rt.fade[1].weight = t;
                mixPoses(rt.fade, rt.mixed, world, 2);
                return rt.mixed;
            }
            rt.fadeFrom = null;
        }

        rt.poseTo.reset();
        ctx.extractRootMotion = drivesRoot;
        if (ctx.sample(motion, rt.time, rt.poseTo)) return rt.poseTo;
        ctx.drive(motion, enter);
        return null;
    }

    /** A motion with a stated length is judged against our clock; anything else answers for itself. */
    private motionEnded(ctx: MotionContext, motion: AnimatorMotion, time: number): boolean {
        if (ctx.loops(motion)) return false;
        const duration = ctx.duration(motion);
        return duration > 0 ? time >= duration : ctx.finished(motion);
    }

    private canSample(motion: AnimatorMotion): boolean {
        return this.motions_.driverFor(motion)?.sample !== undefined;
    }

    private groundFor(rt: AnimatorRuntime, dt: number): GroundContext {
        const ground = rt.ground ??= { probe: null, dt: 0, memory: new Map() };
        ground.probe = this.groundProbe_;
        ground.dt = dt;
        return ground;
    }

    /**
     * Grown to the controller now running, not rebuilt, so a swap to one with more
     * layers keeps the base layer mid-clip.
     */
    private runtimeFor(entity: Entity, layers: number, storage: PoseStorage): AnimatorRuntime {
        let rt = this.runtimes_.get(entity);
        if (!rt) {
            rt = { layers: [], composed: new Pose(storage), rest: new Pose(storage) };
            this.runtimes_.set(entity, rt);
        }
        while (rt.layers.length < layers) {
            rt.layers.push({
                time: 0, prevTime: 0, span: 0, entered: true,
                fadeFrom: null, fadeFromRoot: false,
                fadeFromTime: 0, fadeElapsed: 0, fadeDuration: 0,
                poseFrom: new Pose(storage), poseTo: new Pose(storage), mixed: new Pose(storage),
                fade: [{ pose: null!, weight: 0 }, { pose: null!, weight: 0 }],
            });
        }
        return rt;
    }

    /**
     * Drop buffered triggers past their buffer. Runs after the layers so a trigger
     * is asked at least once: a buffer of 0 means this frame only.
     */
    private ageTriggers(entity: Entity, def: AnimatorControllerDef, triggers: Set<string>, dt: number): void {
        let ages = this.triggerAges_.get(entity);
        for (const name of triggers) {
            const buffer = def.parameters.find((p) => p.name === name && p.type === 'trigger')?.buffer;
            if (buffer === undefined || !(buffer >= 0)) continue;
            if (!ages) {
                ages = new Map();
                this.triggerAges_.set(entity, ages);
            }
            const age = (ages.get(name) ?? 0) + dt;
            if (age >= buffer) {
                triggers.delete(name);
                ages.delete(name);
            } else {
                ages.set(name, age);
            }
        }
    }

    private readonly spentTriggers_: string[] = [];

    /** Reused so a steady animation allocates nothing per frame. */
    private readonly eventScratch_: MotionEvent[] = [];
    private readonly windowScratch_: MotionWindow[] = [];
    private readonly openNames_ = new Set<string>();
    /** Seconds waited, for triggers whose parameter has a buffer. */
    private readonly triggerAges_ = new Map<Entity, Map<string, number>>();
    /** Swapped each update. */
    private windows_ = new Map<Entity, AnimatorWindow[]>();
    private windowsBefore_ = new Map<Entity, AnimatorWindow[]>();
    private nextWindowId_ = 1;
    private readonly speedScratch_: RootMotionDelta = {
        position: { x: 0, y: 0, z: 0 }, rotation: { w: 1, x: 0, y: 0, z: 0 },
    };
    private readonly rootScratch_: RootMotionDelta = {
        position: { x: 0, y: 0, z: 0 },
        rotation: { w: 1, x: 0, y: 0, z: 0 },
    };
}

const ZERO_VEC = { x: 0, y: 0, z: 0 };
/** Default seconds a stride or orientation warp's measure eases over. */
const STRIDE_EASE = 0.1;
/** Seconds without moving after which a character is standing, not between two fixed steps. */
const STILL_AFTER = 0.1;

/** The first warp's stated ease. */
function strideEaseOf(ik: readonly AnimatorIK[] | undefined): number {
    for (const c of ik ?? []) {
        if ((c.kind === 'stride-warp' || c.kind === 'orientation-warp') && typeof c.ease === 'number') return Math.max(0, c.ease);
    }
    return STRIDE_EASE;
}
/** Defaults for a state's `distanceFloor` and `distanceMaxPace`. */
const DISTANCE_MATCH_FLOOR = 2;
const DISTANCE_MATCH_MAX_PACE = 2.5;
const IDENTITY_QUAT = { w: 1, x: 0, y: 0, z: 0 };

/** Transient per-entity playback state, kept off the component a scene saves. */
interface AnimatorRuntime {
    ground?: GroundContext;
    /** World units a second, as of this frame. */
    motionSpeed?: number;
    inertia?: InertiaState;
    /** Seconds of the inertial transition the base layer began this frame; 0 when none. */
    inertiaRequest?: number;
    /** World ground direction; keeps the last one while standing. */
    motionDirection?: { x: number; z: number };
    /** Where the character last moved, the seconds since, and its velocity then. */
    lastAt?: { x: number; z: number };
    sinceMoved?: number;
    lastVelocity?: { x: number; z: number };
    layers: LayerRuntime[];
    /** Written to the world once. */
    composed: Pose;
    /** An additive layer's rest pose. */
    rest: Pose;
}

interface LayerRuntime {
    time: number;
    /** {@link time} before this frame's advance; the start of the span events must fall in. */
    prevTime: number;
    entered: boolean;
    /** One pass's length at the last advance; 0 before the first. */
    span: number;
    fadeFrom: AnimatorMotion | null;
    /** Whether the faded-out state drove the root, so it is sampled as it was while active. */
    fadeFromRoot: boolean;
    fadeFromTime: number;
    fadeElapsed: number;
    fadeDuration: number;
    poseFrom: Pose;
    poseTo: Pose;
    mixed: Pose;
    fade: [WeightedPose, WeightedPose];
    /** The mask resolved against this rig. */
    reach?: MaskReach;
}

/** One animator's playback as {@link AnimatorControllerAPI.debugView} reads it. */
export interface AnimatorDebugView {
    /** Only those set on the entity; the rest hold the controller's default. */
    params: Record<string, number | boolean>;
    layers: {
        time: number;
        /** Seconds one pass lasts; 0 before it is known. */
        span: number;
        fade?: { elapsed: number; duration: number };
    }[];
    /** An inertial transition on the base layer still under way. */
    inertia?: { elapsed: number; duration: number };
}

const EMPTY_PARAMS: ReadonlyMap<string, number | boolean> = new Map();
const EMPTY_TRIGGERS: ReadonlySet<string> = new Set();

/** Per-App animator resource, published by `AnimationPlugin`. */
export const AnimatorController = defineResource<AnimatorControllerAPI>(null!, 'AnimatorController');
