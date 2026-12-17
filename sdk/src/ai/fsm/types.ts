// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    types.ts
 * @brief   State-machine data model — the serializable shape of a `.esfsm`.
 *
 * Action and condition names resolve through the AiRegistry at runtime, so the data embeds no code.
 */

import type { AiParamValue } from './registry';

export type CompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'truthy' | 'falsy';

/** `value` is unused for truthy/falsy. */
export interface BlackboardGuard {
    key: string;
    op: CompareOp;
    value?: number | string | boolean;
}

/** Enabled when every mechanism it specifies holds; a transition with none is unconditional. */
export interface FsmTransition {
    to: string;
    /** Event that must be fired; consumed when the transition is taken. */
    trigger?: string;
    condition?: string;
    /** AND-combined. */
    guard?: BlackboardGuard | BlackboardGuard[];
}

/**
 * A bare registry name, or a name plus its input. The input is the canonical string or the action's declared
 * parameters by name; the two are projections of each other, so either runs the same.
 */
export type FsmActionRef = string | { name: string; arg?: string; params?: Record<string, AiParamValue> };

/** '' for none. */
export function actionRefName(ref: FsmActionRef | undefined): string {
    return typeof ref === 'string' ? ref : ref?.name ?? '';
}

export function actionRefArg(ref: FsmActionRef | undefined): string | undefined {
    return typeof ref === 'object' && ref !== null ? ref.arg : undefined;
}

export function actionRefParams(ref: FsmActionRef | undefined): Record<string, AiParamValue> | undefined {
    return typeof ref === 'object' && ref !== null ? ref.params : undefined;
}

export interface FsmState {
    name: string;
    onEnter?: FsmActionRef;
    /** Runs on ticks where no transition fires. */
    onUpdate?: FsmActionRef;
    onExit?: FsmActionRef;
    /** Evaluated in order; the first enabled one is taken. */
    transitions?: FsmTransition[];
    /** Editor-only canvas position; ignored by the interpreter. */
    x?: number;
    y?: number;
}

export interface FsmDefinition {
    initial: string;
    states: FsmState[];
}
