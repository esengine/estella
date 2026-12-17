// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  landMemo.ts — the dear parts of a bake, kept from one bake to the next.
 *
 * A land is shaped by baking it over and over with one step changed, and the water's work takes seconds: what `wear` and `erode`
 * make depends on nothing but the ground they are given and their numbers, so a bake whose ground and numbers were seen before
 * takes the answer it got then. Editing a later step then costs that step alone.
 */
import { contentHashHex } from '../../../sdk/src/asset/contentHash';

/** The most grid kept, in bytes: a dozen results of a 2049 land. The least lately used is let go first. */
const MOST_BYTES = 256 * 1024 * 1024;

const kept = new Map<string, Float32Array>();
let bytes = 0;

/** `compute()`, or the answer the same `kind` of work gave for the same `ground` and `params` before. The caller owns what it gets. */
export function remembered(kind: string, ground: Float32Array, params: unknown, compute: () => Float32Array): Float32Array {
    const key = `${kind}:${ground.length}:${contentHashHex(new Uint8Array(ground.buffer, ground.byteOffset, ground.byteLength))}:${JSON.stringify(params)}`;
    const hit = kept.get(key);
    if (hit) {
        // Back to the end of the order: a map lists what was set last, last.
        kept.delete(key);
        kept.set(key, hit);
        return Float32Array.from(hit);
    }
    const made = compute();
    if (made.byteLength > MOST_BYTES) return made;
    kept.set(key, Float32Array.from(made));
    bytes += made.byteLength;
    for (const [old, value] of kept) {
        if (bytes <= MOST_BYTES) break;
        kept.delete(old);
        bytes -= value.byteLength;
    }
    return made;
}
