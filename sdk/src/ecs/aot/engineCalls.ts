// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    engineCalls.ts
 * @brief   The engine namespaces a compiled system calls, and which of their methods.
 * @details A compiled system makes such a call as it makes `tween.to(...)`: a
 *          record the host turns back into the call once the system returns, in
 *          order with its other deferred calls. That is the call made where it was
 *          written only for a method that sets state no compiled code reads and
 *          that never throws, so the methods are listed here, one by one, and the
 *          compiler refuses the rest. Data only: the compiler reads this file.
 */

/** Each namespace the engine's module exports, and the methods a compiled system may call on it. */
export const AOT_ENGINE_CALLS: Readonly<Record<string, readonly string[]>> = {
    Material: ['setUniform', 'setSwitch', 'setBlendMode', 'setDepthTest', 'setDepthWrite', 'setDepthBias', 'setCull'],
};

const targets = new Map<string, object>();

/**
 * Name the object a namespace of `AOT_ENGINE_CALLS` is, for the host to call.
 * Its module calls this beside the definition, so a bundle without the
 * namespace registers nothing, and a project naming it bundled it.
 */
export function registerAotEngineTarget(name: string, target: object): void {
    targets.set(name, target);
}

/** The object registered as `name`, or undefined. */
export function aotEngineTarget(name: string): object | undefined {
    return targets.get(name);
}
