// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AiContext.ts
 * @brief   The concrete leaf context + the shared action/condition registry.
 *
 * AiContext is a BehaviorContext plus the blackboard, so an FSM action, a BT leaf or a script-graph node is written
 * like a `defineBehavior.update`. The FSM/BT cores stay generic and wasm-free.
 */

import type { Entity } from '../../types';
import type { World } from '../../ecs/world';
import type { CommandsInstance } from '../../ecs/commands';
import type { AnyComponentDef, ComponentData } from '../../ecs/component';
import type { Blackboard } from './Blackboard';
import { AiRegistry, type AiAction, type AiActionSpec, type AiCondition, type AiConditionSpec, type AiValueSpec } from './registry';
import { InputState } from '../../input/input';

export interface AiContext {
    readonly entity: Entity;
    /** Seconds. */
    readonly dt: number;
    /** {@link noInput} when the caller has no devices (a test, a headless host): nothing pressed. */
    readonly input: InputState;
    readonly blackboard: Blackboard;
    readonly world: World;
    /** Deferred structural ops, safe mid-iteration. */
    readonly commands: CommandsInstance;
    /** On this agent's entity. */
    get<C extends AnyComponentDef>(component: C): ComponentData<C>;
    set<C extends AnyComponentDef>(component: C, data: ComponentData<C>): void;
    has(component: AnyComponentDef): boolean;
}

/** Process-wide: actions and conditions are code registrations, stable across App instances like component defs. */
export const aiRegistry = new AiRegistry<AiContext>();

export const noInput = (): InputState => EMPTY_INPUT;
const EMPTY_INPUT = new InputState();

/** Declared parameters turn the editor's text box for the input into typed controls. */
export function registerAction(name: string, fn: AiAction<AiContext> | AiActionSpec<AiContext>): void {
    aiRegistry.registerAction(name, fn);
}

/** A spec form also declares what the check reads. */
export function registerCondition(name: string, fn: AiCondition<AiContext> | AiConditionSpec<AiContext>): void {
    aiRegistry.registerCondition(name, fn);
}

/** A value is a pure name a script graph reads through its declared outputs; it shares the actions' palettes. */
export function registerValue(name: string, spec: AiValueSpec<AiContext>): void {
    aiRegistry.registerValue(name, spec);
}
