// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    animatorRootMotion.ts
 * @brief   How far the animation asks the character to move: a request, never written to the Transform.
 *
 * The character controller decides where the character ends up, so it cannot be animated through walls. The
 * deltas carry the seconds they cover because a controller usually steps on a fixed clock: a consumer forms a
 * rate rather than adding the delta per step.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import type { Quat, Vec3 } from '../types';

/** @experimental */
export interface AnimatorRootMotionData {
    enabled: boolean;
    /**
     * Engine-written: a root-motion state is driving this frame. Read this rather
     * than test the delta, which is zero in a dodge's still moments too.
     */
    active: boolean;
    /** Engine-written, world space. */
    deltaPosition: Vec3;
    /** Engine-written, in the character's own frame. */
    deltaRotation: Quat;
    /** Engine-written: seconds the deltas cover; 0 when nothing was asked. */
    deltaTime: number;
}

/**
 * Publishes the active animation's movement request for a character controller.
 * Without it a root-motion state still leaves the character's Transform alone
 * and plays on the spot.
 *
 * @experimental
 */
export const AnimatorRootMotion: ComponentDef<AnimatorRootMotionData> =
    defineComponent<AnimatorRootMotionData>('AnimatorRootMotion', {
        enabled: true,
        active: false,
        deltaPosition: { x: 0, y: 0, z: 0 },
        deltaRotation: { w: 1, x: 0, y: 0, z: 0 },
        deltaTime: 0,
    }, {
        readonlyFields: ['active', 'deltaPosition', 'deltaRotation', 'deltaTime'],
        fields: {
            active: { advanced: true },
            deltaPosition: { advanced: true },
            deltaRotation: { advanced: true },
            deltaTime: { advanced: true, unit: 's' },
        },
    });
