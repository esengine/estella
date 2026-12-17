// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   Gameplay AI barrel: navigation, state machines, behavior trees and perception.
 */

export * from './nav';

export * from './fsm';
export {
    aiRegistry,
    registerAction,
    registerCondition,
    registerValue,
    type AiContext,
} from './fsm/AiContext';
export {
    StateMachineAgent,
    registerFsm,
    getFsm,
    clearFsmStore,
    type StateMachineAgentData,
} from './fsm/StateMachineAgent';
export {
    FsmPlugin,
    fsmPlugin,
    StateMachines,
    AiFsm,
    stepStateMachines,
    agentBlackboard,
    type FsmWorldView,
} from './fsm/FsmPlugin';

export { Status } from './status';

export { ensureBuiltinAiRegistrations } from './builtins';

export * from './bt';
export {
    BehaviorTreeAgent,
    registerBt,
    getBt,
    clearBtStore,
    type BehaviorTreeAgentData,
} from './bt/BehaviorTreeAgent';
export {
    BtPlugin,
    btPlugin,
    BehaviorTrees,
    AiBt,
    stepBehaviorTrees,
    agentBtBlackboard,
    type AiWorldView,
} from './bt/BtPlugin';

export * from './perception';
