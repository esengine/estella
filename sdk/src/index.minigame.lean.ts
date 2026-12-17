// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.minigame.lean.ts
 * @brief   ESEngine SDK - mini-game family entry with no optional subsystems
 *
 * Same engine as index.minigame, minus Spine, DragonBones, physics, 3D physics,
 * tilemaps, script graphs, gameplay AI and replication. A package built on this
 * imports the subpaths its content needs, which installs them; a scene needing one
 * nobody imported loads without it and says so.
 */
import { installMiniGameEntry } from './runtime/minigameEntry';

installMiniGameEntry();

export * from './index.minigame.base';
