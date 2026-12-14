// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/input/focusable.ts
 * @brief   Keyboard-focus primitives: Focusable component + the FocusManager
 *          resource tracking the currently-focused entity. Driven by the
 *          FocusPlugin system in this concept module.
 */
import { defineComponent } from '../../ecs/component';
import { defineResource } from '../../ecs/resource';
import type { Entity } from '../../types';

export interface FocusableData {
    tabIndex: number;
    isFocused: boolean;
}

export const Focusable = defineComponent<FocusableData>('Focusable', {
    tabIndex: 0,
    isFocused: false,
});

const revisions = new WeakMap<FocusManagerState, number>();

/** Identify the focus session even if the same entity regains focus between frames. */
export function focusRevisionOf(manager: FocusManagerState): number {
    return revisions.get(manager) ?? 0;
}

export class FocusManagerState {
    focusedEntity: Entity | null = null;

    /** The `:focus-visible` rule: only keyboard focus is drawn. Per-session input state, so not on {@link Focusable}. */
    focusVisible = false;

    /** `visible` = acquired by keyboard. Pointer presses pass false. */
    focus(entity: Entity, visible = false): Entity | null {
        const prev = this.focusedEntity;
        if (prev !== entity) revisions.set(this, focusRevisionOf(this) + 1);
        this.focusedEntity = entity;
        this.focusVisible = visible;
        return prev;
    }

    blur(): Entity | null {
        const prev = this.focusedEntity;
        if (prev !== null) revisions.set(this, focusRevisionOf(this) + 1);
        this.focusedEntity = null;
        this.focusVisible = false;
        return prev;
    }

    /** Whether `entity` holds focus AND that focus should be drawn. */
    isVisiblyFocused(entity: Entity): boolean {
        return this.focusedEntity === entity && this.focusVisible;
    }
}

export const FocusManager = defineResource<FocusManagerState>(
    new FocusManagerState(), 'FocusManager'
);
