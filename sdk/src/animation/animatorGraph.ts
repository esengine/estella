// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    animatorGraph.ts
 * @brief   Immutable graph operations on an AnimatorControllerDef, the controller editor's model.
 *
 * Binds the shared `stateGraph` core to the `.esanimator` shape and adds the
 * animator-only ops. The file payload is the runtime def, so there is no
 * separate editor model.
 */

import { ANIMATOR_FORMAT_VERSION } from './Animator';
import { animatorLayer } from './Animator';
import type { AnimatorIK, AnimatorIKKind } from './animatorIK';
import type {
    AnimatorControllerDef,
    AnimatorLayer,
    AnimatorScope,
    AnimatorState,
    AnimatorTransition,
    AnimatorCondition,
    AnimatorParam,
    AnimatorParamType,
} from './Animator';
import { isBlend1D, isBlend2D, type AnimatorMotion } from './motion';
import {
    type GraphSpec, type GraphEdge,
    graphEdges, addGraphState, removeGraphState, moveGraphState, renameGraphState,
    setGraphInitial, addGraphTransition, removeGraphTransition, updateGraphTransition,
} from '../stateGraph';

export type AnimatorEdge = GraphEdge<AnimatorTransition>;

type AnimatorSpec = GraphSpec<AnimatorControllerDef, AnimatorState, AnimatorTransition>;

function withLayer(
    def: AnimatorControllerDef, index: number, patch: Partial<AnimatorLayer>,
): AnimatorControllerDef {
    if (index === 0) return { ...def, ...patch };
    const layers = (def.layers ?? []).map((l, i) => (i === index - 1 ? { ...l, ...patch } : l));
    return { ...def, layers };
}

function scopeAt(def: AnimatorControllerDef, index: number): AnimatorScope {
    return animatorLayer(def, index) ?? EMPTY_SCOPE;
}

const EMPTY_SCOPE: AnimatorScope = { states: [], initialState: '' };

/** One spec per layer, memoized because the ops run per keystroke. */
const specs = new Map<number, AnimatorSpec>();

function specFor(index: number): AnimatorSpec {
    let found = specs.get(index);
    if (found) return found;
    found = {
        states: def => scopeAt(def, index).states,
        withStates: (def, states) => withLayer(def, index, { states }),
        initial: def => scopeAt(def, index).initialState,
        withInitial: (def, initialState) => withLayer(def, index, { initialState }),
        transitions: state => state.transitions,
        withTransitions: (state, transitions) => ({ ...state, transitions }),
        makeState: (name, x, y) => ({ name, x, y, transitions: [] }),
        makeTransition: to => ({ to, conditions: [] }),
    };
    specs.set(index, found);
    return found;
}

export function animatorEdges(def: AnimatorControllerDef, layer = 0): AnimatorEdge[] {
    return graphEdges(specFor(layer), def);
}

export function emptyAnimatorController(): AnimatorControllerDef {
    return {
        version: ANIMATOR_FORMAT_VERSION,
        parameters: [],
        states: [{ name: 'Idle', x: 80, y: 80, transitions: [] }],
        initialState: 'Idle',
    };
}

export function addState(def: AnimatorControllerDef, name: string, x = 0, y = 0, layer = 0): AnimatorControllerDef {
    return addGraphState(specFor(layer), def, name, x, y);
}

export function removeState(def: AnimatorControllerDef, name: string, layer = 0): AnimatorControllerDef {
    const next = removeGraphState(specFor(layer), def, name);
    const anyState = scopeAt(def, layer).anyStateTransitions;
    if (!anyState?.some(t => t.to === name)) return next;
    return withLayer(next, layer, { anyStateTransitions: anyState.filter(t => t.to !== name) });
}

export function moveState(def: AnimatorControllerDef, name: string, x: number, y: number, layer = 0): AnimatorControllerDef {
    return moveGraphState(specFor(layer), def, name, x, y);
}

/** Also repoints any-state transitions. */
export function renameState(
    def: AnimatorControllerDef, oldName: string, newName: string, layer = 0,
): AnimatorControllerDef {
    const next = renameGraphState(specFor(layer), def, oldName, newName);
    const anyState = scopeAt(def, layer).anyStateTransitions;
    if (next === def || !anyState) return next;
    return withLayer(next, layer, {
        anyStateTransitions: anyState.map(t => (t.to === oldName ? { ...t, to: newName } : t)),
    });
}

export function setInitial(def: AnimatorControllerDef, name: string, layer = 0): AnimatorControllerDef {
    return setGraphInitial(specFor(layer), def, name);
}

/** Keeps the state's playback settings. */
function withMotion(state: AnimatorState, source: Pick<AnimatorState, 'clip' | 'motion'>): AnimatorState {
    const next = { ...state };
    delete next.clip;
    delete next.blend;
    delete next.spine;
    delete next.stateMachine;
    delete next.motion;
    return Object.assign(next, source);
}

/** Clears any other motion. */
export function setStateClip(
    def: AnimatorControllerDef, name: string, clip: string, layer = 0,
): AnimatorControllerDef {
    return withLayer(def, layer, {
        states: scopeAt(def, layer).states.map((s) =>
            s.name === name ? withMotion(s, clip ? { clip } : {}) : s),
    });
}

/** Null leaves a state that plays nothing. */
export function setStateMotion(
    def: AnimatorControllerDef, name: string, motion: AnimatorMotion | null, layer = 0,
): AnimatorControllerDef {
    return withLayer(def, layer, {
        states: scopeAt(def, layer).states.map((s) =>
            s.name === name ? withMotion(s, motion ? { motion } : {}) : s),
    });
}

export function setStateProps(
    def: AnimatorControllerDef, name: string,
    patch: {
        speed?: number; loop?: boolean; rootMotion?: boolean; speedParameter?: string;
        distanceParameter?: string; distanceFloor?: number; distanceMaxPace?: number;
    }, layer = 0,
): AnimatorControllerDef {
    return withLayer(def, layer, {
        states: scopeAt(def, layer).states.map((s) => {
            if (s.name !== name) return s;
            const next = { ...s, ...patch };
            // Undefined or empty removes the field.
            for (const k of Object.keys(patch) as (keyof typeof patch)[]) {
                if (patch[k] === undefined || patch[k] === '') delete (next as Record<string, unknown>)[k];
            }
            if (s.motion && !isBlend1D(s.motion) && !isBlend2D(s.motion) && ('loop' in patch || 'speed' in patch)) {
                next.motion = { ...s.motion };
                if ('loop' in patch) next.motion.loop = patch.loop;
                if ('speed' in patch) next.motion.speed = patch.speed;
            }
            return next;
        }),
    });
}

export function addTransition(def: AnimatorControllerDef, from: string, to: string, layer = 0): AnimatorControllerDef {
    return addGraphTransition(specFor(layer), def, from, to);
}

export function removeTransition(def: AnimatorControllerDef, from: string, index: number, layer = 0): AnimatorControllerDef {
    return removeGraphTransition(specFor(layer), def, from, index);
}

export function updateTransition(
    def: AnimatorControllerDef,
    from: string,
    index: number,
    patch: Partial<AnimatorTransition>,
    layer = 0,
): AnimatorControllerDef {
    return updateGraphTransition(specFor(layer), def, from, index, patch);
}

export function setConditions(
    def: AnimatorControllerDef, from: string, index: number,
    conditions: AnimatorCondition[], layer = 0,
): AnimatorControllerDef {
    return updateTransition(def, from, index, { conditions }, layer);
}

// — Parameters —

export function addParam(def: AnimatorControllerDef, name: string, type: AnimatorParamType): AnimatorControllerDef {
    if (!name || def.parameters.some((p) => p.name === name)) return def;
    return { ...def, parameters: [...def.parameters, { name, type }] };
}

export function removeParam(def: AnimatorControllerDef, name: string): AnimatorControllerDef {
    const parameters = def.parameters.filter(p => p.name !== name);
    if (parameters.length === def.parameters.length) return def;
    return changeParamReferences({ ...def, parameters }, name, undefined);
}

export function updateParam(def: AnimatorControllerDef, name: string, patch: Partial<AnimatorParam>): AnimatorControllerDef {
    if (!def.parameters.some(p => p.name === name)) return def;
    const nextName = patch.name ?? name;
    if (nextName !== name && (!nextName.trim() || def.parameters.some(p => p.name === nextName))) return def;
    const next = { ...def, parameters: def.parameters.map(p => p.name === name ? { ...p, ...patch, name: nextName } : p) };
    return nextName === name ? next : changeParamReferences(next, name, nextName);
}

/** An empty binding keeps the authored condition or blend available for repair. */
function changeParamReferences(def: AnimatorControllerDef, from: string, to: string | undefined): AnimatorControllerDef {
    const binding = to ?? '';
    const rename = (name: string) => name === from ? binding : name;
    // Clip window names belong to the clip, independently of controller parameters.
    const refersToParam = (c: AnimatorCondition) => c.op !== 'window' && c.param === from;
    const transitions = (list: AnimatorTransition[]) => list.map(t => {
        return t.conditions.some(refersToParam)
            ? { ...t, conditions: t.conditions.map(c => refersToParam(c) ? { ...c, param: binding } : c) }
            : t;
    });

    function motionTree(motion: AnimatorMotion): AnimatorMotion {
        if (isBlend1D(motion)) {
            return { ...motion, parameter: rename(motion.parameter),
                thresholds: motion.thresholds.map(stop => ({ ...stop, motion: motionTree(stop.motion) })) };
        }
        if (isBlend2D(motion)) {
            return { ...motion, parameterX: rename(motion.parameterX), parameterY: rename(motion.parameterY),
                points: motion.points.map(point => ({ ...point, motion: motionTree(point.motion) })) };
        }
        return motion;
    }

    function machine<S extends AnimatorScope>(scope: S): S {
        return {
            ...scope,
            ...(scope.anyStateTransitions && { anyStateTransitions: transitions(scope.anyStateTransitions) }),
            states: scope.states.map(state => ({
                ...state,
                transitions: transitions(state.transitions),
                ...(state.speedParameter === from && { speedParameter: to }),
                ...(state.distanceParameter === from && { distanceParameter: to }),
                ...(state.blend?.parameter === from && { blend: { ...state.blend, parameter: binding } }),
                ...(state.motion && { motion: motionTree(state.motion) }),
                ...(state.stateMachine && { stateMachine: machine(state.stateMachine) }),
            })),
        };
    }

    return {
        ...machine(def),
        ...(def.layers && { layers: def.layers.map(machine) }),
        ...(def.ik && { ik: def.ik.map(ik => ik.parameter === from ? { ...ik, parameter: to } : ik) }),
    };
}

// — Layers —

/** Added on top, with one state. */
export function addLayer(def: AnimatorControllerDef, name: string): AnimatorControllerDef {
    if (!name || (def.layers ?? []).some(l => l.name === name)) return def;
    const layer: AnimatorLayer = {
        name,
        states: [{ name: 'Idle', x: 80, y: 80, transitions: [] }],
        initialState: 'Idle',
    };
    return { ...def, layers: [...(def.layers ?? []), layer] };
}

/** The base layer cannot be removed. */
export function removeLayer(def: AnimatorControllerDef, index: number): AnimatorControllerDef {
    if (index <= 0 || !def.layers?.[index - 1]) return def;
    return { ...def, layers: def.layers.filter((_, i) => i !== index - 1) };
}

/** Refuses the base layer, which has no weight, blend or mask. */
export function updateLayer(
    def: AnimatorControllerDef, index: number,
    patch: Pick<Partial<AnimatorLayer>, 'name' | 'weight' | 'blend' | 'mask'>,
): AnimatorControllerDef {
    if (index <= 0 || !def.layers?.[index - 1]) return def;
    return withLayer(def, index, patch);
}

/** Both indices count the base layer as 0, which neither moves nor is displaced. */
export function moveLayer(
    def: AnimatorControllerDef, index: number, to: number,
): AnimatorControllerDef {
    const layers = def.layers;
    if (!layers || index <= 0 || to <= 0) return def;
    const from = index - 1;
    const dest = Math.min(to - 1, layers.length - 1);
    if (from === dest || !layers[from]) return def;
    const next = layers.slice();
    next.splice(dest, 0, next.splice(from, 1)[0]!);
    return { ...def, layers: next };
}

// — IK constraints —

/** Inert until named: an empty tip resolves to nothing. */
export function addIK(def: AnimatorControllerDef, kind: AnimatorIKKind): AnimatorControllerDef {
    const ik: AnimatorIK = { kind, tip: '', target: '' };
    return { ...def, ik: [...(def.ik ?? []), ik] };
}

export function removeIK(def: AnimatorControllerDef, index: number): AnimatorControllerDef {
    if (!def.ik?.[index]) return def;
    return { ...def, ik: def.ik.filter((_, i) => i !== index) };
}

/** Changing `kind` drops the fields only other kinds read. */
export function updateIK(
    def: AnimatorControllerDef, index: number, patch: Partial<AnimatorIK>,
): AnimatorControllerDef {
    const current = def.ik?.[index];
    if (!current) return def;
    const merged = { ...current, ...patch };
    if (merged.kind === 'look-at') delete merged.pole;
    else delete merged.axis;
    if (merged.kind !== 'foot-plant') {
        delete merged.pelvis; delete merged.align; delete merged.reach; delete merged.smooth; delete merged.layers;
    }
    if (merged.kind !== 'stride-warp') { delete merged.minStride; delete merged.maxStride; }
    if (merged.kind !== 'stride-warp' && merged.kind !== 'orientation-warp') delete merged.ease;
    if (merged.kind !== 'orientation-warp') { delete merged.spine; delete merged.maxAngle; }
    return { ...def, ik: def.ik!.map((x, i) => (i === index ? merged : x)) };
}
