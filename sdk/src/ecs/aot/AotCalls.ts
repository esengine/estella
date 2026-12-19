// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotCalls.ts
 * @brief   The calls a compiled system deferred, made after it as it recorded them.
 * @details Compiled code calls the engine zero times. A call it cannot make —
 *          `tween.to(entity, ...)`, `cmds.spawn().insert(...)`,
 *          `Material.setUniform(...)` (see engineCalls.ts) — is a record on
 *          a synthetic event channel, and its template in the manifest says how
 *          to rebuild the call from the record's values. Made in order once the
 *          system returns, as its commands are.
 */
import type { AnyComponentDef } from '../component';
import type { CommandsInstance } from '../commands';
import { scriptStrings } from '../scriptStrings';
import { builtinResource, declaredResource } from '../resource';
import { log } from '../../util/logger';
import { aotEngineTarget } from './engineCalls';

/** One argument of a deferred call's template. @experimental */
export type AotCallArg =
    | { readonly k: 'slot'; readonly index: number }
    | { readonly k: 'value'; readonly value: number | boolean | string }
    | { readonly k: 'component'; readonly name: string }
    | { readonly k: 'resource'; readonly name: string }
    | { readonly k: 'object'; readonly entries: readonly (readonly [string, AotCallArg])[] };

/** One deferred call, as the compiler wrote it into the manifest. @experimental */
export interface AotCallSite {
    readonly name: string;
    readonly receiver: { readonly kind: 'resource'; readonly name: string } | { readonly kind: 'commands' }
        | { readonly kind: 'engine'; readonly name: string };
    readonly chain: readonly { readonly method: string; readonly args: readonly AotCallArg[] }[];
    readonly slots: readonly ('number' | 'boolean' | 'string')[];
}

/** The channels deferred calls are recorded on. */
export const AOT_CALL_PREFIX = 'call:';

export class AotCalls {
    private readonly warned = new Set<string>();

    constructor(
        private readonly sites: Readonly<Record<string, AotCallSite>>,
        private readonly resource: (name: string) => unknown,
        private readonly component: (name: string) => AnyComponentDef | undefined,
        private readonly commands: (() => CommandsInstance) | undefined,
    ) {}

    /** Whether `event` is a deferred call's channel rather than an event. */
    has(event: string): boolean {
        return event.startsWith(AOT_CALL_PREFIX) && this.sites[event] !== undefined;
    }

    /** Make the call one record stands for. */
    make(event: string, values: readonly number[]): void {
        const site = this.sites[event]!;
        const slot = (index: number): unknown => {
            const v = values[index] ?? 0;
            const kind = site.slots[index];
            if (kind === 'boolean') return v !== 0;
            if (kind === 'string') return v === 0 ? undefined : scriptStrings.text(v);
            return v;
        };
        const build = (arg: AotCallArg): unknown => {
            switch (arg.k) {
                case 'slot': return slot(arg.index);
                case 'value': return arg.value;
                case 'component': return this.component(arg.name);
                case 'resource': return declaredResource(arg.name) ?? builtinResource(arg.name);
                case 'object': {
                    const out: Record<string, unknown> = {};
                    for (const [key, value] of arg.entries) out[key] = build(value);
                    return out;
                }
            }
        };
        let commands: CommandsInstance | undefined;
        let target: unknown;
        if (site.receiver.kind === 'commands') {
            commands = this.commands?.();
            target = commands;
        } else if (site.receiver.kind === 'engine') {
            target = aotEngineTarget(site.receiver.name);
        } else {
            target = this.resource(site.receiver.name);
        }
        for (const link of site.chain) {
            const method = (target as Record<string, unknown> | null | undefined)?.[link.method];
            if (typeof method !== 'function') {
                if (!this.warned.has(event)) {
                    this.warned.add(event);
                    log.warn('runtime', `A compiled system's deferred call ${link.method}() found nothing to call.`);
                }
                return;
            }
            target = (method as (...args: unknown[]) => unknown).apply(target, link.args.map(build));
        }
        // As the interpreted system's would be at its end: this record is its turn.
        commands?.flush();
    }
}
