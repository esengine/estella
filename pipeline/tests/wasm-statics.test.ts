// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * A compiled module sharing the engine's memory may hold no static of its own: initialised data shows as a data
 * segment, zeroed data as a stack pointer starting past the global base plus the stack's size.
 */
import { describe, expect, it } from 'vitest';
import { ownedStatics, wasmStatics } from '../src/bundle/wasmStatics';

/** A minimal module: one mutable i32 global (the stack pointer) at `sp`, and `segments` empty data segments. */
function module(sp: number, segments: number): Uint8Array {
    const sleb = (v: number): number[] => {
        const out: number[] = [];
        for (;;) {
            const byte = v & 0x7f;
            v >>= 7;
            if ((v === 0 && !(byte & 0x40)) || (v === -1 && (byte & 0x40))) { out.push(byte); return out; }
            out.push(byte | 0x80);
        }
    };
    const global = [1, 0x7f, 1, 0x41, ...sleb(sp), 0x0b];
    const data = Array.from({ length: segments }, () => [0, 0x41, 0, 0x0b, 0]).flat();
    return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
        6, global.length, ...global,
        ...(segments > 0 ? [11, 1 + data.length, segments, ...data] : [])]);
}

describe('a compiled module\'s statics', () => {
    const EMPTY = 1024 + 65536;
    it('are none when the stack starts at the global base plus its size, and there is no data', () => {
        expect(wasmStatics(module(EMPTY, 0))).toEqual({ dataSegments: 0, stackPointer: EMPTY });
        expect(ownedStatics(module(EMPTY, 0), EMPTY)).toBeNull();
    });
    it('show as data segments, or as a stack that starts further up', () => {
        expect(ownedStatics(module(EMPTY, 2), EMPTY)).toMatch(/2 data segment/);
        expect(ownedStatics(module(EMPTY + 16, 0), EMPTY)).toMatch(/16 byte/);
    });
});
