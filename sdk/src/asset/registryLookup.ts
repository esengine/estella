// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    registryLookup.ts
 * @brief   What this app's asset realm publishes for a ref-bound asset.
 * @details A module-global map would answer for whichever app loaded last. Code registrations have no realm.
 */
import type { App } from '../app/app';
import { sceneAssetScopeForEntity } from '../scene/sceneManagerResource';
import type { Entity } from '../types';
import { Assets } from './AssetPlugin';

/** The current era of one ref-bound asset in `app`'s realm. */
export function appRegistryAsset<T>(app: App, type: string, ref: string, entity?: Entity): T | undefined {
    if (!app.hasResource(Assets)) return;
    const assets = app.getResource(Assets);
    if (entity === undefined || !assets.hasScopedRegistryAssets?.(type)) return assets.resolveRegistryAsset<T>(type, ref);
    return assets.resolveRegistryAsset<T>(type, ref, assets.entityScopes.scopeFor(entity, app.world), sceneAssetScopeForEntity(app, entity));
}

/** Every ref-bound asset of one type this realm publishes — what a schedule
 *  analysis reads, so it sees the graphs THIS app loaded and no others. */
export function appRegistryAssets<T>(app: App, type: string): T[] {
    return app.hasResource(Assets) ? app.getResource(Assets).publishedRegistryAssets<T>(type) : [];
}
