// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/text/sdf.ts
 * @brief   Wrapper over the engine's C++ SDF generator.
 */
import type { ESEngineModule } from '../../wasm';
import { withScratch } from '../../wasm/wasmScratch';

/** Alpha coverage to SDF: 128 is the edge, `spread` px map to half the range. Null when the engine lacks it. */
export function sdfFromAlpha(
    module: ESEngineModule,
    alpha: Uint8Array,
    width: number,
    height: number,
    spread: number,
): Uint8Array | null {
    if (!module.sdfFromAlpha) return null;
    const n = width * height;
    if (n === 0 || alpha.length < n) return null;

    const out = new Uint8Array(n);
    withScratch(module, alloc => {
        const alphaPtr = alloc(n);
        const outPtr = alloc(n);
        module.HEAPU8.set(alpha.subarray(0, n), alphaPtr);
        module.sdfFromAlpha!(alphaPtr, outPtr, width, height, spread);
        // Copy out before the scratch buffers are freed on return.
        out.set(module.HEAPU8.subarray(outPtr, outPtr + n));
    });
    return out;
}
