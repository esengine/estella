// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-engine-calls.test.ts
 * @brief   A compiled system's call on a namespace of the engine, made by the
 *          host after the system, on the object that namespace registered.
 */
import { describe, it, expect } from 'vitest';
import { AotCalls, type AotCallSite } from '../src/ecs/aot/AotCalls';
import { AOT_ENGINE_CALLS, aotEngineTarget, registerAotEngineTarget } from '../src/ecs/aot/engineCalls';
import { Material } from '../src/render/material';

const site = (name: string, receiver: string): AotCallSite => ({
    name, receiver: { kind: 'engine', name: receiver },
    chain: [{ method: 'setUniform', args: [{ k: 'slot', index: 0 }, { k: 'value', value: 'u_flash' }, { k: 'slot', index: 1 }] }],
    slots: ['number', 'number'],
});

describe('an engine call a compiled system deferred', () => {
    it('is made on the registered namespace, with the recorded values', () => {
        const made: unknown[][] = [];
        registerAotEngineTarget('TestMaterials', { setUniform: (...args: unknown[]) => { made.push(args); } });
        const calls = new AotCalls({ 'call:0': site('call:0', 'TestMaterials') }, () => undefined, () => undefined, undefined);
        calls.make('call:0', [7, 0.25]);
        calls.make('call:0', [8, 1]);
        expect(made).toEqual([[7, 'u_flash', 0.25], [8, 'u_flash', 1]]);
    });

    it('finds nothing to call where no module registered the namespace, and does not throw', () => {
        const calls = new AotCalls({ 'call:0': site('call:0', 'NoSuchNamespace') }, () => undefined, () => undefined, undefined);
        expect(() => calls.make('call:0', [1, 2])).not.toThrow();
    });

    it('lists only methods the engine has, on the object its module registers', () => {
        expect(aotEngineTarget('Material')).toBe(Material);
        for (const [name, methods] of Object.entries(AOT_ENGINE_CALLS)) {
            const target = aotEngineTarget(name) as Record<string, unknown> | undefined;
            for (const method of methods) expect(typeof target?.[method], `${name}.${method}`).toBe('function');
        }
    });
});
