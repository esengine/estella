// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-resource-strings.test.ts — a project resource's string field in a compiled system's block: its text's
 *          id going in, the text of a literal the compiled code stored coming back, and a value that is no string,
 *          or one the code left alone, kept as it was.
 */
import { describe, expect, it } from 'vitest';
import { AotResources } from '../src/ecs/aot/AotResources';
import { WasmPoolMemory } from '../src/ecs/WasmPoolMemory';
import { scriptStrings } from '../src/ecs/scriptStrings';
import { stringId } from '../src/math/hash';
import { FakeEngine } from './fakeEngine';

const LAYOUT = new Map([['Mode', { fields: ['n', 'phase'], strings: new Set(['phase']) }]]);

describe('a resource string field in the block', () => {
    it('goes in as its id and comes back as the text of the literal stored', () => {
        const heap = new FakeEngine();
        const value: Record<string, unknown> = { n: 1, phase: 'playing' };
        const resources = new AotResources(new WasmPoolMemory(heap), () => value, LAYOUT);
        try {
            expect(scriptStrings.pin(['won'])).toBeNull();
            const at = resources.addressOf('Mode')!;
            const block = new Float64Array(heap.memory.buffer, at, 2);
            expect(block[1]).toBe(stringId('playing'));
            block[1] = stringId('won');
            resources.writeBack('Mode');
            expect(value.phase).toBe('won');
        } finally { resources.dispose(); }
    });

    it('leaves a value that is no string as it was when the code did not store one', () => {
        const heap = new FakeEngine();
        const value: Record<string, unknown> = { n: 1, phase: 42 };
        const resources = new AotResources(new WasmPoolMemory(heap), () => value, LAYOUT);
        try {
            const at = resources.addressOf('Mode')!;
            expect(new Float64Array(heap.memory.buffer, at, 2)[1]).toBe(0);
            resources.writeBack('Mode');
            expect(value.phase).toBe(42);
        } finally { resources.dispose(); }
    });
});
