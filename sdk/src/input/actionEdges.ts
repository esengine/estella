// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
export interface ActionEdge {
    code: string | number;
    down: boolean;
    sequence: number;
}
interface EdgeState {
    readonly owner: { fixed: boolean; cancellation: number };
    sequence: number;
    readonly eventsByCode: Map<string | number, ActionEdge[]>;
}
const states = new WeakMap<object, EdgeState>();

function stateFor(input: object): EdgeState {
    let state = states.get(input);
    if (!state) {
        state = { owner: { fixed: false, cancellation: 0 }, sequence: 0, eventsByCode: new Map() };
        states.set(input, state);
    }
    return state;
}

/** Keyboard codes are strings and mouse buttons are numbers. All maps share the frame's index. */
export function recordActionEdge(input: object, code: ActionEdge['code'], down: boolean): void {
    const state = stateFor(input);
    let events = state.eventsByCode.get(code);
    if (!events) state.eventsByCode.set(code, events = []);
    events.push({ code, down, sequence: ++state.sequence });
}

export function actionEdges(input: object): Readonly<EdgeState> { return stateFor(input); }

export function beginFixedActionEdges(input: object): void { stateFor(input).owner.fixed = true; }
export function endFixedActionEdges(input: object): void {
    const state = states.get(input);
    if (state) { state.owner.fixed = false; }
}

/** A claimed release cancels that source without manufacturing gameplay edges. */
export function discardActionEdges(input: object, code: ActionEdge['code']): void {
    states.get(input)?.eventsByCode.delete(code);
}

export function clearActionEdges(input: object): void {
    states.get(input)?.eventsByCode.clear();
}

export function cancelActionEdges(input: object): void {
    const state = states.get(input);
    if (state) { state.eventsByCode.clear(); state.owner.cancellation++; }
}
