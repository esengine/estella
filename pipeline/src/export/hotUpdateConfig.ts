// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hotUpdateConfig.ts
 * @brief   The hot-update delivery a package carries.
 */
import { loadAssetGroups } from '../assets/cookAssets';
import { activeRemoteRoot } from '../../../sdk/src/asset/assetGroups';

/**
 * The active build profile's CDN root (an explicit override wins) and a persistence key so a returning player
 * boots on already-updated content. Nothing when no CDN root is configured.
 */
export async function packagedHotUpdate(
  root: string, override?: { remoteRoot?: string; persistUpdateKey?: string },
): Promise<{ remoteRoot?: string; persistUpdateKey?: string } | undefined> {
  const remoteRoot = override?.remoteRoot ?? activeRemoteRoot(await loadAssetGroups(root));
  const persistUpdateKey = override?.persistUpdateKey ?? (remoteRoot ? 'esengine:hotupdate' : undefined);
  return remoteRoot || persistUpdateKey
    ? { ...(remoteRoot ? { remoteRoot } : {}), ...(persistUpdateKey ? { persistUpdateKey } : {}) }
    : undefined;
}

