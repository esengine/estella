// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { pointerDragOrigin, type InputState } from '../input/input';

const blockers = new WeakMap<InputState, Set<object>>();
const suppressedJump = new WeakSet<InputState>();
const panelDrags = new WeakSet<object>();

export function isPanelDrag(origin: object): boolean {
    return panelDrags.has(origin);
}

// A drag begun in gameplay can resume. A press on a panel belongs to
// the panel until release, even after the panel itself has closed.
export function controllerDragOrigin(input: InputState, button: 0 | 2) {
    const origin = pointerDragOrigin(input, button);
    if (origin && isControllerInputBlocked(input) && input.isMouseButtonPressed(button)) panelDrags.add(origin);
    return origin && panelDrags.has(origin) ? null : origin;
}

/**
 * Whether a primary or secondary press is held for gameplay. Sample every
 * frame, including while blocked, so a press begun on a panel stays with it
 * until release. A gameplay press can resume when the panel closes.
 * @experimental
 */
export function isControllerMouseButtonDown(input: InputState, button: 0 | 2): boolean {
    const drag = controllerDragOrigin(input, button);
    return drag !== null && !isControllerInputBlocked(input) && input.isMouseButtonDown(button);
}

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
