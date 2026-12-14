// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { InputState } from '../input/input';

const blockers = new WeakMap<InputState, Set<object>>();
const suppressedJump = new WeakSet<InputState>();

// A held jump is an ongoing request on the ground. Never turn the key used
// by a dialog into a jump when gameplay gets focus back.
export function controllerJumpHeld(input: InputState, blocked: boolean): boolean {
    const held = input.isKeyDown('Space');
    if (!held) suppressedJump.delete(input);
    else if (blocked) suppressedJump.add(input);
    else if (input.isKeyPressed('Space')) suppressedJump.delete(input);
    return held && !blocked && !suppressedJump.has(input);
}

/**
 * Suppress first- and third-person control requests while a panel owns input.
 * Use a stable owner and release it on close or teardown. Each owner can only
 * release its own block. Raw input stays available for the panel itself.
 * @experimental
 */
export function setControllerInputBlocked(input: InputState, owner: object, blocked: boolean): void {
    let active = blockers.get(input);
    if (blocked) {
        if (!active) blockers.set(input, active = new Set());
        active.add(owner);
    } else if (active?.delete(owner) && !active.size) {
        blockers.delete(input);
    }
}

/** Whether custom controls should also ignore gameplay input. @experimental */
export function isControllerInputBlocked(input: InputState): boolean {
    return blockers.has(input);
}
