// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/controller/ui-gear.ts
 * @brief   UIGear: per-page values for any reflected field, addressed like a Timeline PropertyTrack.
 * @details Pages are keyed by name; a missing page leaves the field alone.
 */
import { defineComponent } from '../../ecs/component';
import type { Color, Vec2, Vec3 } from '../../types';
import type { EasingType } from '../../animation/Easing';

/** A per-page value: numbers, colours and vectors tween; everything else snaps. */
export type GearValue = number | boolean | string | Color | Vec2 | Vec3;

export interface GearTween {
    /** Easing curve applied across the transition (see {@link EasingType}). */
    easing: EasingType;
    /** Transition length in seconds; 0 (or absent tween) = snap. */
    duration: number;
}

export interface GearBinding {
    /** Name of the controller (resolved on self → nearest ancestor) that drives this. */
    controller: string;
    /** Target component name (e.g. "UIVisual", "Transform", "UINode"). */
    component: string;
    /** Dot-path within the component data (e.g. "color", "color.a", "scale.x"). */
    property: string;
    /** page name → value; a page absent here leaves the field alone on that page. */
    pages: Record<string, GearValue>;
    /** Optional interpolation on page change; omit for an instant snap. */
    tween?: GearTween;
}

export interface UIGearData {
    bindings: GearBinding[];
}

export const UIGear = defineComponent<UIGearData>('UIGear', {
    bindings: [],
});

/** Builder for a single {@link GearBinding} (keeps example/authoring code terse). */
export function gearBinding(
    controller: string,
    component: string,
    property: string,
    pages: Record<string, GearValue>,
    tween?: GearTween,
): GearBinding {
    return { controller, component, property, pages, ...(tween ? { tween } : {}) };
}
