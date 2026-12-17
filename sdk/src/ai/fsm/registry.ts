// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    registry.ts
 * @brief   AiRegistry — names → leaf action/condition functions, plus the
 *          parameters those names take.
 *
 * Generic over `Ctx` so the core stays wasm-free. An action may declare parameters so an editor renders real
 * controls; every action keeps a canonical string form (`"tabs:settings"`) and the two are projected both ways, so
 * data written in either form runs.
 */

import type { Blackboard } from './Blackboard';
import type { Status } from '../status';

export type AiParamValue = string | number | boolean;
export type AiParams = Readonly<Record<string, AiParamValue>>;

// `arg` and `params` are one input in two forms; a declared action always receives both.
export type AiAction<Ctx> = (
    ctx: Ctx,
    bb: Blackboard,
    arg?: string,
    params?: AiParams,
    out?: AiOutputs,
) => void | Status;
export type AiCondition<Ctx> = (ctx: Ctx, bb: Blackboard) => boolean;

/**
 * Filled through the `out` parameter rather than the return, which already carries the BT status: one channel with
 * two meanings would report a leaf as Running because it produced a value.
 */
export type AiOutputs = Record<string, AiParamValue>;

/** Uses the component-field vocabulary so an editor renders parameters with the same controls as fields. */
export interface AiParamDef {
    /** Key in the params record, and the fallback label. */
    name: string;
    /** Asset/entity references are absent until the cook's discovery pass and the entity remapper can see them. */
    type: 'string' | 'number' | 'bool' | 'enum';
    /** Defaults to a prettified `name`. */
    label?: string;
    tooltip?: string;
    options?: readonly { label: string; value: string }[];
    /** Editor-resolved choices that depend on the entity (e.g. `'uiController'`, `'uiControllerPage'`). */
    optionsSource?: string;
    min?: number;
    max?: number;
    step?: number;
}

/** Thinner than {@link AiParamDef}: an output has no control, only the type a wire is checked against. */
export interface AiOutputDef {
    name: string;
    type: 'string' | 'number' | 'bool' | 'entity';
    label?: string;
    tooltip?: string;
}

/** Component names a leaf reads and writes. `opaque` is a leaf admitting it cannot say. */
export interface AiTouches {
    reads?: readonly string[];
    writes?: readonly string[];
    opaque?: boolean;
}

/** Fixed, or derived from the authored input: `property.set` writes the component its `path` names. */
export type AiTouchesSource = AiTouches | ((input: AiActionInput) => AiTouches);

export interface AiActionSpec<Ctx> {
    run: AiAction<Ctx>;
    /** In canonical string order. */
    params?: readonly AiParamDef[];
    outputs?: readonly AiOutputDef[];
    /**
     * Running it changes nothing, so it may be evaluated on demand and in any order: a script graph pulls the value
     * up its data wires. A leaf that mutates the world and also hands back a value is not pure.
     */
    pure?: boolean;
    /** Undeclared means unknown, not nothing. */
    touches?: AiTouchesSource;
    /** Default `':'`. The last parameter absorbs any remaining separators, so a value may contain one. */
    separator?: string;
}

interface ActionEntry<Ctx> {
    fn: AiAction<Ctx>;
    params: readonly AiParamDef[];
    outputs: readonly AiOutputDef[];
    pure: boolean;
    separator: string;
    touches?: AiTouchesSource;
}

/**
 * A pure leaf: {@link AiActionSpec} without a Status (nothing runs across frames) and without a canonical string
 * (a value is reached by a wire, never by a hand-typed `arg`).
 */
export interface AiValueSpec<Ctx> {
    params?: readonly AiParamDef[];
    outputs: readonly AiOutputDef[];
    /** Undeclared means unknown, not nothing. */
    touches?: AiTouches;
    /** Must not change the world. */
    evaluate(ctx: Ctx, bb: Blackboard, params: AiParams, out: AiOutputs): void;
}

export interface AiConditionSpec<Ctx> {
    check: AiCondition<Ctx>;
    /** Undeclared means unknown, not nothing. */
    touches?: AiTouches;
}

interface ConditionEntry<Ctx> {
    fn: AiCondition<Ctx>;
    touches?: AiTouches;
}

export class AiRegistry<Ctx = unknown> {
    private actions = new Map<string, ActionEntry<Ctx>>();
    private conditions = new Map<string, ConditionEntry<Ctx>>();

    /**
     * A declared action is stored wrapped in the projection, so both input forms are filled however it is reached,
     * including a direct `getAction(name)(ctx, bb, "tabs:settings")`.
     */
    registerAction(name: string, fn: AiAction<Ctx> | AiActionSpec<Ctx>): void {
        const spec = typeof fn === 'function' ? { run: fn } : fn;
        const params = spec.params ?? [];
        const separator = spec.separator ?? ':';
        const run = spec.run;
        const wrapped: AiAction<Ctx> = params.length === 0
            ? run
            : (ctx, bb, arg, given, out) => {
                const named = given && Object.keys(given).length > 0
                    ? given
                    : parseActionArg(arg, params, separator);
                return run(ctx, bb, arg ?? formatActionArg(named, params, separator), named, out);
            };
        this.actions.set(name, {
            fn: wrapped, params, outputs: spec.outputs ?? [], pure: spec.pure === true,
            separator, touches: spec.touches,
        });
    }

    /** Values share the actions' store, so one lookup, catalog and palette serve both. */
    registerValue(name: string, spec: AiValueSpec<Ctx>): void {
        const { evaluate } = spec;
        this.registerAction(name, {
            params: spec.params,
            outputs: spec.outputs,
            pure: true,
            touches: spec.touches,
            run: (ctx, bb, _arg, params, out) => {
                if (out) evaluate(ctx, bb, params ?? {}, out);
            },
        });
    }

    registerCondition(name: string, fn: AiCondition<Ctx> | AiConditionSpec<Ctx>): void {
        const spec = typeof fn === 'function' ? { check: fn } : fn;
        this.conditions.set(name, { fn: spec.check, touches: spec.touches });
    }

    getAction(name: string): AiAction<Ctx> | undefined {
        return this.actions.get(name)?.fn;
    }

    /** `undefined` for an unregistered or undeclared name; the caller must not read that as "touches nothing". */
    actionTouches(name: string, input: AiActionInput = {}): AiTouches | undefined {
        const declared = this.actions.get(name)?.touches;
        if (!declared) return undefined;
        return typeof declared === 'function' ? declared(input) : declared;
    }

    conditionTouches(name: string): AiTouches | undefined {
        return this.conditions.get(name)?.touches;
    }

    /** Empty when `name` takes a bare string. */
    getActionParams(name: string): readonly AiParamDef[] {
        return this.actions.get(name)?.params ?? [];
    }

    getActionSeparator(name: string): string {
        return this.actions.get(name)?.separator ?? ':';
    }

    getActionOutputs(name: string): readonly AiOutputDef[] {
        return this.actions.get(name)?.outputs ?? [];
    }

    isActionPure(name: string): boolean {
        return this.actions.get(name)?.pure ?? false;
    }

    getCondition(name: string): AiCondition<Ctx> | undefined {
        return this.conditions.get(name)?.fn;
    }

    hasAction(name: string): boolean {
        return this.actions.has(name);
    }

    hasCondition(name: string): boolean {
        return this.conditions.has(name);
    }

    actionNames(): string[] {
        return [...this.actions.keys()];
    }

    conditionNames(): string[] {
        return [...this.conditions.keys()];
    }

    /** For tests and hot reload. */
    clear(): void {
        this.actions.clear();
        this.conditions.clear();
    }
}

export interface AiActionInput {
    arg?: string;
    params?: Readonly<Record<string, AiParamValue>>;
}

/**
 * The last parameter absorbs the remainder: `"tabs:a:b"` against `[controller, page]` yields
 * `{controller: 'tabs', page: 'a:b'}`. Numbers and booleans are coerced to their declared type.
 */
export function parseActionArg(
    arg: string | undefined,
    params: readonly AiParamDef[],
    separator = ':',
): Record<string, AiParamValue> {
    const out: Record<string, AiParamValue> = {};
    if (!arg || params.length === 0) return out;
    const parts: string[] = [];
    let rest = arg;
    for (let i = 0; i < params.length - 1; i++) {
        const at = rest.indexOf(separator);
        if (at < 0) break;
        parts.push(rest.slice(0, at));
        rest = rest.slice(at + separator.length);
    }
    parts.push(rest);
    for (let i = 0; i < parts.length && i < params.length; i++) {
        out[params[i].name] = coerce(parts[i], params[i].type);
    }
    return out;
}

/** Trailing empties are dropped, giving `"tabs"` rather than `"tabs:"`. */
export function formatActionArg(
    params: Readonly<Record<string, AiParamValue>> | undefined,
    defs: readonly AiParamDef[],
    separator = ':',
): string | undefined {
    if (!params || defs.length === 0) return undefined;
    const parts = defs.map((d) => {
        const v = params[d.name];
        return v === undefined || v === null ? '' : String(v);
    });
    while (parts.length && parts[parts.length - 1] === '') parts.pop();
    return parts.length ? parts.join(separator) : undefined;
}

/**
 * The dispatch path the FSM, the behavior tree and event wires share. An unknown name is a silent no-op so each
 * caller reports it its own way (a BT leaf fails, an event wire warns).
 */
export function invokeAction<Ctx>(
    registry: AiRegistry<Ctx>,
    name: string,
    ctx: Ctx,
    bb: Blackboard,
    input: AiActionInput = {},
    out?: AiOutputs,
): void | Status {
    const fn = registry.getAction(name);
    if (!fn) return undefined;
    // Named values win when the row carries both.
    const named = input.params && Object.keys(input.params).length > 0 ? input.params : undefined;
    const arg = named
        ? formatActionArg(named, registry.getActionParams(name), registry.getActionSeparator(name)) ?? input.arg
        : input.arg;
    return fn(ctx, bb, arg, named, out);
}

function coerce(raw: string, type: AiParamDef['type']): AiParamValue {
    if (type === 'number') {
        const n = Number(raw);
        return Number.isFinite(n) ? n : 0;
    }
    if (type === 'bool') return raw === 'true' || raw === '1';
    return raw;
}
