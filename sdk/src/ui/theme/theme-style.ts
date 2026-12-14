// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/theme/theme-style.ts
 * @brief   ThemeStyle: records each themed property's colour role so widgets can re-theme, also from prefabs.
 */
import { defineComponent } from '../../ecs/component';
import type { World } from '../../ecs/world';
import type { Entity } from '../../types';
import type { ThemeColors } from './tokens';

/** A semantic color role (a key of {@link ThemeColors}). */
export type ColorRole = keyof ThemeColors;

export interface ThemeStyleData {
    /** Role that drives this entity's `UIVisual.color`. */
    visual?: ColorRole;
    /** Role that drives this entity's `Text.color`. */
    text?: ColorRole;
    /** Page-name → role, for each `$interaction` colour-gear page. */
    states?: Record<string, ColorRole>;
    /** Roles that drive a `TextInput`'s background / text / placeholder colors
     *  (the input plugin owns its UIVisual, so those fields are the source). */
    input?: { background?: ColorRole; text?: ColorRole; placeholder?: ColorRole };
}

// The default DECLARES the fields (even though all are optional): `insert`
// validates data against the schema's keys, so an empty default would reject
// every role a widget tags (e.g. a dialog's `{ visual: 'backdrop' }`).
export const ThemeStyle = defineComponent<ThemeStyleData>(
    'ThemeStyle',
    { visual: undefined, text: undefined, states: {}, input: undefined },
);

/** Tag `entity` so the active theme's colors re-resolve onto it (see
 *  `applyThemeToWorld`). */
export function markThemed(world: World, entity: Entity, style: ThemeStyleData): void {
    world.insert(entity, ThemeStyle, style);
}
