// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    migrate.ts
 * @brief   Upgrade parsed `.esprefab` documents to the current format.
 */
import type { PrefabData, PrefabEntityData, PrefabOverride } from './types';
import {
    needsComponentUpgrade,
    upgradeEntityComponents,
    type UpgradableEntity,
} from '../scene/legacyComponents';

/** `migrated` is true when anything was upgraded, so a caller can suggest re-saving. */
export interface MigrationResult {
    data: PrefabData;
    migrated: boolean;
    fromVersion: string;
    toVersion: string;
}

export const PREFAB_FORMAT_VERSION = '2';

/**
 * Upgrade a parsed `.esprefab` value. Numeric entity ids become `String(n)`
 * everywhere they are referenced, so links stay consistent. Current data comes
 * back as is with `migrated: false`; irreconcilable shapes throw.
 */
export function migratePrefabData(raw: unknown): MigrationResult {
    if (typeof raw !== 'object' || raw === null) {
        throw new Error('Prefab data must be an object');
    }
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj['entities'])) {
        throw new Error('Prefab data must have an "entities" array');
    }
    if (typeof obj['rootEntityId'] !== 'string' && typeof obj['rootEntityId'] !== 'number') {
        throw new Error('Prefab data must have a "rootEntityId" string or number');
    }

    const fromVersion = typeof obj['version'] === 'string' ? obj['version'] : '1.0';
    // A stale version alone also upgrades, so re-saving lands on the current format.
    const isLegacy = needsMigration(obj) || fromVersion !== PREFAB_FORMAT_VERSION;
    // Old component data in an otherwise current prefab is upgraded on a copy,
    // never on records the caller owns.
    const staleComponents = !isLegacy
        && (obj['entities'] as UpgradableEntity[]).some(needsComponentUpgrade);

    if (!isLegacy && !staleComponents) {
        return {
            data: obj as unknown as PrefabData,
            migrated: false,
            fromVersion,
            toVersion: fromVersion,
        };
    }

    // The id rewrite reuses component, metadata and override objects, so detach first.
    const copy = JSON.parse(JSON.stringify(obj)) as Record<string, unknown>;
    const upgraded = isLegacy ? upgradeNumericIds(copy) : copy as unknown as PrefabData;
    // Scenes upgrade their components through the same function; both must stay in step.
    for (const entity of upgraded.entities) upgradeEntityComponents(entity);
    if (isLegacy) upgraded.version = PREFAB_FORMAT_VERSION;
    return {
        data: upgraded,
        migrated: true,
        fromVersion,
        toVersion: isLegacy ? PREFAB_FORMAT_VERSION : fromVersion,
    };
}

function needsMigration(obj: Record<string, unknown>): boolean {
    if (typeof obj['rootEntityId'] === 'number') return true;
    const entities = obj['entities'] as unknown[];
    for (const e of entities) {
        if (typeof e !== 'object' || e === null) continue;
        const er = e as Record<string, unknown>;
        if (typeof er['prefabEntityId'] === 'number') return true;
        if (typeof er['parent'] === 'number') return true;
        const children = er['children'];
        if (Array.isArray(children) && children.some(c => typeof c === 'number')) return true;
        const nested = er['nestedPrefab'];
        if (typeof nested === 'object' && nested !== null
            && hasNumericOverrideTarget((nested as Record<string, unknown>)['overrides'])) return true;
    }
    return hasNumericOverrideTarget(obj['overrides']);
}

function hasNumericOverrideTarget(overrides: unknown): boolean {
    return Array.isArray(overrides) && overrides.some(o => typeof o === 'object' && o !== null
        && typeof (o as Record<string, unknown>)['prefabEntityId'] === 'number');
}

function upgradeNumericIds(obj: Record<string, unknown>): PrefabData {
    const stringify = (v: unknown): string => {
        if (typeof v === 'string') return v;
        if (typeof v === 'number') return String(v);
        throw new Error(`Cannot stringify prefab id of type ${typeof v}`);
    };

    const entities = (obj['entities'] as unknown[]).map((e): PrefabEntityData => {
        const er = e as Record<string, unknown>;
        const out: PrefabEntityData = {
            prefabEntityId: stringify(er['prefabEntityId']),
            name: typeof er['name'] === 'string' ? er['name'] : '',
            parent: er['parent'] === null || er['parent'] === undefined
                ? null
                : stringify(er['parent']),
            children: Array.isArray(er['children'])
                ? (er['children'] as unknown[]).map(stringify)
                : [],
            components: Array.isArray(er['components'])
                ? (er['components'] as PrefabEntityData['components'])
                : [],
            visible: er['visible'] !== false,
        };
        if (er['metadata'] && typeof er['metadata'] === 'object') {
            out.metadata = er['metadata'] as Record<string, unknown>;
        }
        if (er['nestedPrefab'] && typeof er['nestedPrefab'] === 'object') {
            const np = er['nestedPrefab'] as Record<string, unknown>;
            out.nestedPrefab = {
                prefabPath: typeof np['prefabPath'] === 'string' ? np['prefabPath'] : '',
                overrides: Array.isArray(np['overrides'])
                    ? upgradeOverrides(np['overrides'])
                    : [],
            };
        }
        return out;
    });

    const result: PrefabData = {
        version: PREFAB_FORMAT_VERSION,
        name: typeof obj['name'] === 'string' ? obj['name'] : '',
        rootEntityId: stringify(obj['rootEntityId']),
        entities,
    };
    if (typeof obj['basePrefab'] === 'string') {
        result.basePrefab = obj['basePrefab'];
    }
    if (Array.isArray(obj['overrides'])) {
        result.overrides = upgradeOverrides(obj['overrides']);
    }
    return result;
}

function upgradeOverrides(raw: unknown[]): PrefabOverride[] {
    return raw.map((o): PrefabOverride => {
        const or = o as Record<string, unknown>;
        const id = or['prefabEntityId'];
        const upgraded: PrefabOverride = {
            ...(or as unknown as PrefabOverride),
            prefabEntityId: typeof id === 'number' ? String(id) : (id as string),
        };
        return upgraded;
    });
}
