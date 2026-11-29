// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { SceneComponentData } from './scene';

type ComponentVisitor = (component: SceneComponentData) => boolean | void;
type PropertyVisitor = (componentType: string, propertyName: string, value: unknown) => boolean | void;

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function someComponent(value: unknown, visit: ComponentVisitor): boolean {
    if (!Array.isArray(value)) return false;
    for (const entry of value) {
        if (typeof entry?.type === 'string' && visit(entry)) return true;
    }
    return false;
}

function someOverride(value: unknown, visit: ComponentVisitor, property?: PropertyVisitor): boolean {
    if (!Array.isArray(value)) return false;
    for (const patch of value) {
        if (patch?.type === 'component_added' || patch?.type === 'component_replaced') {
            if (typeof patch.componentData?.type === 'string' && visit(patch.componentData)) return true;
        } else if (property && patch?.type === 'property'
            && typeof patch.componentType === 'string' && typeof patch.propertyName === 'string'
            && property(patch.componentType, patch.propertyName, patch.value)) return true;
    }
    return false;
}

function someEntity(value: unknown, visit: ComponentVisitor, property?: PropertyVisitor): boolean {
    const row = record(value);
    if (!row) return false;
    if (someComponent(row.components, visit) || someOverride(row.overrides, visit, property)
        || someOverride(record(row.nestedPrefab)?.overrides, visit, property)) return true;
    if (Array.isArray(row.added)) {
        for (const added of row.added) {
            if (someComponent(record(added)?.components, visit)) return true;
        }
    }
    // Flat documents carry child IDs. Tree-shaped bodies carry rows inline.
    if (Array.isArray(row.children)) {
        for (const child of row.children) {
            if (someEntity(child, visit, property)) return true;
        }
    }
    return false;
}

/** Visits authored components and instance edits. Return true from a visitor to stop the scan. */
export function someAuthoredComponent(doc: unknown, visit: ComponentVisitor, property?: PropertyVisitor): boolean {
    const body = record(doc);
    if (!body) return false;
    if (Array.isArray(body.entities)) {
        for (const row of body.entities) {
            if (someEntity(row, visit, property)) return true;
        }
    }
    return someEntity(body, visit, property) || someEntity(body.root, visit, property);
}
