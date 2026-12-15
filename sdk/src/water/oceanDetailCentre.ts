// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Vec3 } from '../types';

/** Centre the live foam and spray on the patch of sea in view. A grazing ray would send both
 * grids racing to infinity. Below 30 degrees, fade the offset back to zero at the horizon. */
export function oceanDetailCentre(eye: readonly [number, number, number], forward: Vec3, level: number): [number, number] {
    const down = Math.max(0, -forward.y);
    const distance = Math.max(0, eye[1] - level) * down / Math.max(0.25, down * down);
    return [eye[0] + distance * forward.x, eye[2] + distance * forward.z];
}

/** Follow the rendered centre ray without unprojecting a far face that may be at infinity.
 * Keep the eye within the window even when the water is beyond the horizon. */
export function rippleWindowCentre(eye: Vec3, forward: Vec3, level: number, size: number): [number, number] {
    const horizontal = Math.hypot(forward.x, forward.z);
    if (!(horizontal > 1e-6)) return [eye.x, eye.z];
    const limit = size * 0.3 / horizontal;
    const distance = forward.y < 0 && eye.y > level ? Math.min((eye.y - level) / -forward.y, limit) : limit;
    return [eye.x + forward.x * distance, eye.z + forward.z * distance];
}
