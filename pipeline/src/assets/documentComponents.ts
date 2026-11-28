// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { ComponentData, PrefabOverride } from '../../../sdk/src/prefab/types';
import { canonicalComponentType } from '../../../sdk/src/scene/legacyComponents';

interface ComponentDocument {
    entities?: Array<{
        components?: ComponentData[];
        overrides?: PrefabOverride[];
        added?: Array<{ components?: ComponentData[] }>;
        nestedPrefab?: { overrides?: PrefabOverride[] };
    }>;
    overrides?: PrefabOverride[];
}

/** Visit component data written in a scene or prefab, including instance edits and variant overrides. */
export function visitDocumentComponents(document: unknown, visit: (type: string, fields: Record<string, unknown>) => void): void {
    const doc = document as ComponentDocument | null;
    const component = (value: ComponentData | null | undefined) => {
        if (typeof value?.type === 'string') visit(canonicalComponentType(value.type), value.data);
    };
    const overrides = (items?: readonly PrefabOverride[]) => {
        if (!Array.isArray(items)) return;
        for (const edit of items) {
            if (edit?.type === 'property' && typeof edit.componentType === 'string' && edit.propertyName) {
                visit(canonicalComponentType(edit.componentType), { [edit.propertyName]: edit.value });
            } else if (edit?.type === 'component_added' || edit?.type === 'component_replaced') {
                component(edit.componentData);
            }
        }
    };
    overrides(doc?.overrides);
    if (!Array.isArray(doc?.entities)) return;
    for (const entity of doc.entities) {
        if (!entity) continue;
        if (Array.isArray(entity.components)) entity.components.forEach(component);
        if (Array.isArray(entity.added)) for (const added of entity.added) {
            if (Array.isArray(added?.components)) added.components.forEach(component);
        }
        overrides(entity.overrides);
        overrides(entity.nestedPrefab?.overrides);
    }
}
