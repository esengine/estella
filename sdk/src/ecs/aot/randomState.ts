// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    randomState.ts
 * @brief   Where compiled code keeps the state of its `Math.random`.
 * @details A compiled module holds no data, so its generator's state is a
 *          resource the runtime owns: one field, the mulberry32 state. Seeded
 *          per install from the interpreter's own `Math.random`, so a run is
 *          no more repeatable than an interpreted one.
 */

/** The resource compiled `Math.random` reads and advances. */
export const AOT_RANDOM_RESOURCE = 'aot:random';

/** A fresh state for one installed module. */
export function newRandomState(): { state: number } {
    return { state: (Math.random() * 0x100000000) | 0 };
}
