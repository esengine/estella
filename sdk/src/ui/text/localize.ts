// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/text/localize.ts
 * @brief   Writes `content` of Texts with an `i18nKey` from the Localization resource, only on change.
 */
import type { Entity } from '../../types';
import type { LocalizationAPI } from '../../i18n/Localization';
import { Text, type TextData } from '../core/text';

/** The slice of World the binding needs — mirrors FsmWorldView so tests can
 *  drive it with an in-memory fake. */
export interface TextWorldView {
    getEntitiesWithComponents(components: unknown[]): readonly number[];
    get(entity: Entity, component: unknown): unknown;
    insert(entity: Entity, component: unknown, data: unknown): void;
}

/**
 * Resolve every bound Text once: non-empty `i18nKey` → `t(key)` → write
 * `content` when it differs (missing keys resolve to the key itself — the
 * catalogs' visible, greppable fallback). Returns how many contents changed.
 */
export function applyTextLocalization(world: TextWorldView, i18n: LocalizationAPI): number {
    let changed = 0;
    for (const e of world.getEntitiesWithComponents([Text])) {
        const entity = e as Entity;
        const text = world.get(entity, Text) as TextData;
        if (!text.i18nKey) continue;
        const resolved = i18n.t(text.i18nKey);
        if (resolved === text.content) continue;
        text.content = resolved;
        world.insert(entity, Text, text);
        changed++;
    }
    return changed;
}
