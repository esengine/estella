// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    moduleState.ts
 * @brief   A module's own top-level `let`s, reachable by name for compiled systems.
 * @details A build appends one call to each project module whose bindings a
 *          compiled system may share: an object of accessors onto those
 *          bindings, under the resource the compiler reads them as. The runtime
 *          treats it as that resource: fills the block before the call and
 *          copies it back after. The binding stays the only copy.
 */

const states = new Map<string, Readonly<Record<string, unknown>>>();

/**
 * Register a module's shareable bindings. Exported because the code a build
 * appends to a project module calls it; a game does not call it by hand.
 *
 * @experimental
 */
export function registerModuleState(resource: string, accessors: Readonly<Record<string, unknown>>): void {
    states.set(resource, accessors);
}

/** The accessors registered as `resource`, or undefined. */
export function moduleStateOf(resource: string): Readonly<Record<string, unknown>> | undefined {
    return states.get(resource);
}
