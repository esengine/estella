// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    StateMachineAgent.ts
 * @brief   StateMachineAgent component + the compiled-FSM store.
 *
 * Named `StateMachineAgent` to stay clear of the UI-owned `StateMachine` component.
 */

import { registeredAssetFields } from '../../asset/registeredAssetFields';
import { defineComponent } from '../../ecs/component';
import type { FsmDefinition } from './types';
import { compileFsm, type CompiledFsm } from './FsmRunner';

export interface StateMachineAgentData {
    /** Key of the FSM to run: a `registerFsm` name or a `.esfsm` asset path. */
    fsm: string;
    /** Active state name, written by the system each tick. */
    current: string;
}

export const StateMachineAgent = defineComponent<StateMachineAgentData>('StateMachineAgent', {
    fsm: '',
    current: '',
}, {
    assetFields: [registeredAssetFields.StateMachineAgent],
    fields: {
        current: { advanced: true, tooltip: 'Active state (runtime, read-only).' },
    },
});

/**
 * FSMs a game registered in code, process-wide; an `.esfsm` belongs to the realm that loaded it. Live rather than
 * copied per App: hot reload re-imports the bundle into a running app, so a copy would go stale.
 */
const fsmStore = new Map<string, CompiledFsm>();

export function registerFsm(key: string, def: FsmDefinition): CompiledFsm {
    const compiled = compileFsm(def);
    fsmStore.set(key, compiled);
    return compiled;
}

export function getFsm(key: string): CompiledFsm | undefined {
    return fsmStore.get(key);
}

/** What the schedule reads to learn what the FSM system touches: the answer lives in the loaded graphs. */
export function allFsms(): Iterable<CompiledFsm> {
    return fsmStore.values();
}

/** For tests and hot reload. */
export function clearFsmStore(): void {
    fsmStore.clear();
}
