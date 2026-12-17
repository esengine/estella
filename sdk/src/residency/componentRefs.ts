// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    componentRefs.ts
 * @brief   Which component fields hold entity references, read from the component registry.
 *
 * The registry covers every component registered in the current realm, which a hand-kept table would not.
 */

import { getComponentRegistry } from '../ecs/component';

/**
 * A snapshot of the registry: `getComponentRegistry` builds a fresh map per call, and a partition asks once per
 * component of every entity.
 */
export function registryEntityFields(): (componentType: string) => readonly string[] {
    const fields = new Map<string, readonly string[]>();
    for (const [name, def] of getComponentRegistry()) {
        if (def.entityFields.length > 0) fields.set(name, def.entityFields);
    }
    return (componentType) => fields.get(componentType) ?? [];
}
