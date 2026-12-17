// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    BehaviorTreeAgent.ts
 * @brief   BehaviorTreeAgent component + the tree store.
 */

import { registeredAssetFields } from '../../asset/registeredAssetFields';
import { defineComponent } from '../../ecs/component';
import type { BtDefinition } from './types';

export interface BehaviorTreeAgentData {
    /** Key of the tree to run: a `registerBt` name or a `.esbt` asset path. */
    bt: string;
    /** Last root status, written by the system each tick. */
    status: string;
}

export const BehaviorTreeAgent = defineComponent<BehaviorTreeAgentData>('BehaviorTreeAgent', {
    bt: '',
    status: '',
}, {
    assetFields: [registeredAssetFields.BehaviorTreeAgent],
    fields: {
        status: { advanced: true, tooltip: 'Last root status (runtime, read-only).' },
    },
});

/** Trees a game registered in code, process-wide and live like the FSM store. An `.esbt` belongs to its realm, not
 *  here. */
const btStore = new Map<string, BtDefinition>();

export function registerBt(key: string, def: BtDefinition): BtDefinition {
    btStore.set(key, def);
    return def;
}

export function getBt(key: string): BtDefinition | undefined {
    return btStore.get(key);
}

/** What the schedule reads to learn what the BT system touches: the answer lives in the loaded trees. */
export function allBts(): Iterable<BtDefinition> {
    return btStore.values();
}

/** For tests and hot reload. */
export function clearBtStore(): void {
    btStore.clear();
}
