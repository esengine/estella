// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    script-pool-strings.test.ts
 * @brief   A string field in a script pool: its id in the slot, its text out.
 *
 * @details The slot is what a compiled system compares with a literal's id, so
 *          it may only ever hold the id of the string the field holds — or 0,
 *          which equals no literal, when the field holds anything else.
 */
import { describe, it, expect } from 'vitest';
import { ScriptPool, poolShape } from '../src/ecs/ScriptPool';
import { ScriptStrings, scriptStrings } from '../src/ecs/scriptStrings';
import { stringId } from '../src/math/hash';
import type { Entity } from '../src/types';

const e = (n: number): Entity => n as unknown as Entity;
const DEFAULTS = { kind: 'grunt', hp: 10, state: 'idle' };

function slotOf(pool: ScriptPool, entity: Entity, field: number): number {
    return pool.buffer[pool.baseOf(entity)! / 8 + field]!;
}

describe('a string field in a pool', () => {
    it('holds the id in the slot and reads back as the text', () => {
        const pool = new ScriptPool(poolShape(DEFAULTS, true)!);
        const { view } = pool.put(e(1), DEFAULTS);
        expect({ ...view }).toEqual(DEFAULTS);
        expect(slotOf(pool, e(1), 0)).toBe(stringId('grunt'));
        view['state'] = 'flee';
        expect(view['state']).toBe('flee');
        expect(slotOf(pool, e(1), 2)).toBe(stringId('flee'));
    });

    it('reads what compiled code wrote, once its literal is pinned', () => {
        const pool = new ScriptPool(poolShape(DEFAULTS, true)!);
        const { view } = pool.put(e(1), DEFAULTS);
        expect(scriptStrings.pin(['pinned-by-a-module'])).toBeNull();
        pool.buffer[pool.baseOf(e(1))! / 8 + 2] = stringId('pinned-by-a-module');
        expect(view['state']).toBe('pinned-by-a-module');
    });

    it('keeps what is not a string beside the row, with 0 in the slot', () => {
        const pool = new ScriptPool(poolShape(DEFAULTS, true)!);
        const { view } = pool.put(e(1), DEFAULTS);
        for (const value of [7, null, undefined, { a: 1 }, false]) {
            view['kind'] = value;
            expect(view['kind']).toEqual(value);
            expect(slotOf(pool, e(1), 0)).toBe(0);
        }
        view['kind'] = 'boss';
        expect(view['kind']).toBe('boss');
        expect(slotOf(pool, e(1), 0)).toBe(stringId('boss'));
    });

    it('a slot compiled code overwrote wins over what was kept beside it', () => {
        const pool = new ScriptPool(poolShape(DEFAULTS, true)!);
        const { view } = pool.put(e(1), DEFAULTS);
        view['kind'] = 42;
        scriptStrings.pin(['boss']);
        pool.buffer[pool.baseOf(e(1))! / 8] = stringId('boss');
        expect(view['kind']).toBe('boss');
    });

    it('a detached view keeps the text', () => {
        const pool = new ScriptPool(poolShape(DEFAULTS, true)!);
        const { view } = pool.put(e(1), DEFAULTS);
        view['state'] = 'gone';
        pool.delete(e(1));
        expect(view['state']).toBe('gone');
        expect(view['kind']).toBe('grunt');
    });
});

describe('the string table', () => {
    it('drops what no pool holds, and keeps what one does', () => {
        const table = new ScriptStrings();
        const held = new Set<number>();
        table.watch(() => held);
        const keep = table.intern('kept');
        held.add(keep);
        table.intern('dropped');
        table.sweep();
        expect(table.text(keep)).toBe('kept');
        expect(table.text(stringId('dropped'))).toBeUndefined();
    });

    it('keeps a pinned literal no pool holds', () => {
        const table = new ScriptStrings();
        expect(table.pin(['literal'])).toBeNull();
        table.sweep();
        expect(table.text(stringId('literal'))).toBe('literal');
    });

    it('stays bounded while strings churn through one field', () => {
        const pool = new ScriptPool(poolShape(DEFAULTS, true)!);
        const { view } = pool.put(e(1), DEFAULTS);
        const before = scriptStrings.size;
        for (let i = 0; i < 20000; i++) view['state'] = `score ${i}`;
        expect(view['state']).toBe('score 19999');
        expect(scriptStrings.size - before).toBeLessThan(5000);
    });

    it('refuses a literal whose id another string holds, and pins none of the set', () => {
        const table = new ScriptStrings();
        const id = table.intern('first');
        // A collision, forced: the same id under different text.
        (table as unknown as { text_: Map<number, string> }).text_.set(stringId('second'), 'not second');
        expect(table.pin(['zeroth', 'second'])).toBe('second');
        expect(table.text(stringId('zeroth'))).toBeUndefined();
        expect(table.text(id)).toBe('first');
        expect(table.intern('second')).toBe(0);
    });
});
