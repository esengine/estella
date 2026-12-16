// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    renderOrigin.ts
 * @brief   The camera-near origin positions are rebased to, so far worlds keep float precision on the GPU.
 * @details Rounded to `step` and moved only when the camera is further than `step`, so grid caches stay valid.
 *          Step 0 turns it off.
 */
import type { World } from '../ecs/world';
import { countedSource, readSource } from './derivedState';

export interface RenderOriginState {
    /** The grid the origin is rounded to, and how far the camera goes from it before it moves; 0 draws relative to the world's own zero. */
    step: number;
    x: number;
    y: number;
    z: number;
}

const state: RenderOriginState = { step: 0, x: 0, y: 0, z: 0 };
let pushed = { x: 0, y: 0, z: 0 };
const originListeners = new WeakMap<World, Set<() => void>>();

/** The origin now, as a source of kept state: state made from {@link renderOrigin} is stale once it moves. */
export const RenderOriginSource = countedSource('render origin');
/** The origin the renderer was last given: state laid out for what was drawn is stale once it moves. */
export const SubmittedOriginSource = countedSource('submitted render origin');

/** Moves the origin and says so when it changed. */
function moveTo(x: number, y: number, z: number): void {
    if (state.x === x && state.y === y && state.z === z) return;
    state.x = x; state.y = y; state.z = z;
    RenderOriginSource.bump();
}

/** The origin now. Read-only: it moves by {@link followRenderOrigin}. Reads {@link RenderOriginSource}. */
export function renderOrigin(): Readonly<RenderOriginState> {
    readSource(RenderOriginSource);
    return state;
}

/** @internal The origin submitted to the renderer for the last frame. Reads {@link SubmittedOriginSource}. */
export function submittedRenderOrigin(): Readonly<Pick<RenderOriginState, 'x' | 'y' | 'z'>> {
    readSource(SubmittedOriginSource);
    return pushed;
}

/** @internal Keep a periodic field's origin in small cell coordinates near either side of zero. */
export function periodicRenderPhase(coordinate: number, cellSize: number, cells: number): number {
    const period = cellSize * cells;
    return (coordinate - Math.round(coordinate / period) * period) / cellSize;
}

/** Turns the origin on (a step above 0, in world units) or off (0). Turning it off returns it to zero. */
export function setRenderOriginStep(step: number): void {
    state.step = Math.max(step, 0);
    if (state.step === 0) moveTo(0, 0, 0);
}

/**
 * Keeps the origin near the eye: it moves to the eye rounded to `step` once the eye is further than `step` from it. True if it moved.
 * Call it before the frame's cameras are built, with the eye the frame is drawn from.
 */
export function followRenderOrigin(eyeX: number, eyeY: number, eyeZ: number): boolean {
    const step = state.step;
    if (step <= 0) return false;
    if (Math.abs(eyeX - state.x) <= step && Math.abs(eyeY - state.y) <= step && Math.abs(eyeZ - state.z) <= step) return false;
    moveTo(Math.round(eyeX / step) * step, Math.round(eyeY / step) * step, Math.round(eyeZ / step) * step);
    return true;
}

/**
 * Puts the origin at a point of its own while it is on (a step above 0), as a rebase would; the next frame hands it to the engine and to
 * everything laid out from it. It stays there until the eye goes further than `step` from it. A frame must look the same whatever origin it
 * is drawn from, so this is how a check moves the origin without moving the camera. Does nothing while the origin is off.
 */
export function placeRenderOrigin(x: number, y: number, z: number): void {
    if (state.step <= 0) return;
    moveTo(x, y, z);
}

/** @internal Refresh a world's origin-relative data before submission on a rebase. */
export function onRenderOriginPushed(world: World, callback: () => void): () => void {
    let listeners = originListeners.get(world);
    if (!listeners) {
        listeners = new Set();
        originListeners.set(world, listeners);
    }
    listeners.add(callback);
    return () => { listeners.delete(callback); };
}

/** Hands the origin to the engine and then updates the world's origin-relative data. */
export function pushRenderOrigin(set: (x: number, y: number, z: number) => void, world?: World): void {
    if (pushed.x === state.x && pushed.y === state.y && pushed.z === state.z) return;
    pushed = { x: state.x, y: state.y, z: state.z };
    SubmittedOriginSource.bump();
    set(state.x, state.y, state.z);
    if (world) originListeners.get(world)?.forEach(listener => listener());
}

/** @internal Forgets what the engine was given (a new engine starts at zero). */
export function resetRenderOrigin(): void {
    state.step = 0;
    moveTo(0, 0, 0);
    if (pushed.x !== 0 || pushed.y !== 0 || pushed.z !== 0) SubmittedOriginSource.bump();
    pushed = { x: 0, y: 0, z: 0 };
}
