// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   Public entry point of the prefab data layer.
 */
export type {
    ComponentData,
    PrefabData,
    PrefabEntityData,
    PrefabEntityId,
    PrefabOverride,
    NestedPrefabRef,
    ProcessedEntity,
    FlattenContext,
    FlattenResult,
} from './types';

export { flattenPrefab } from './flatten';
export { applyOverrides, applyOverridesToSource, bucketOverridesByEntity } from './override';
export type { OverrideTarget } from './override';
export { remapComponentEntityRefs } from './entityRef';
export { cloneComponents, cloneComponentData, cloneMetadata } from './clone';
export { collectNestedPrefabPaths, preloadNestedPrefabs } from './collect';
export { capturePrefabSource, createPrefabSourceLoader, PrefabSourceUnavailable, type PrefabSource } from './source';
export { migratePrefabData, PREFAB_FORMAT_VERSION } from './migrate';
export type { MigrationResult } from './migrate';
export { diffAgainstSource } from './diff';
export type { DiffOptions } from './diff';
export { validateOverrides, validatePrefab } from './validate';
export type {
    ValidateResult,
    StaleOverride,
    PrefabDiagnostic,
    PrefabDiagnosticSeverity,
    ValidatePrefabOptions,
} from './validate';

export {
    expandInstance,
    collapseInstance,
    expandEntry,
    collapseEntry,
    preparePrefabEntryCollapse,
    rebuildChildren,
    extractPrefab,
    applyDeltaToSource,
    buildVariant,
    collectExternalEntityRefs,
} from './sceneInstance';
export type {
    AddedEntity,
    PrefabInstanceDelta,
    PrefabInstanceEntry,
    SyncPrefabResolver,
    ExtractEntity,
    SourceDelta,
    ExternalEntityRef,
} from './sceneInstance';
