// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  landMemo.ts
 * @brief An LRU cache of costly bake steps (`wear`, `erode`) keyed by their input ground and parameters.
 *
 * Re-baking after editing a later step then costs only that step.
 */
import { contentHashHex } from '../../../sdk/src/asset/contentHash';

/** Cache budget in bytes, about a dozen results of a 2049 land; least recently used goes first. */
const MOST_BYTES = 256 * 1024 * 1024;

const kept = new Map<string, Float32Array>();
let bytes = 0;

/** `compute()`, or the cached result for the same `kind`, `ground` and `params`. The caller owns the returned array. */
export function remembered(kind: string, ground: Float32Array, params: unknown, compute: () => Float32Array): Float32Array {
    const key = `${kind}:${ground.length}:${contentHashHex(new Uint8Array(ground.buffer, ground.byteOffset, ground.byteLength))}:${JSON.stringify(params)}`;
    const hit = kept.get(key);
    if (hit) {
        // Re-insert to mark as most recently used (Map keeps insertion order).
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
