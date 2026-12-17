// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    physics3dRuntime.ts
 * @brief   The 3D physics world's live state as a resource; separate from the plugin so readers need not import it.
 */
import { defineResource } from '../ecs/resource';
import type { Entity } from '../types';
import type { Physics3DWasmModule } from './Physics3DModule';
import type { Physics3DConfig, PieceMap } from './Physics3DSystem';
import type { Joint3DMap } from './Physics3DJoints';

export interface Physics3DRuntime {
    module: Physics3DWasmModule | null;
    initPromise: Promise<unknown> | null;
    /** Entity -> body id. */
    bodies: Map<Entity, number>;
    /** Entity -> character id; characters are not bodies. */
    characters: Map<Entity, number>;
    joints: Joint3DMap;
    /** Collision-geometry piece key -> its body. */
    pieces: PieceMap;
    /** Null until the plugin is built. */
    config: Physics3DConfig | null;
}

export const Physics3DRuntime = defineResource<Physics3DRuntime>(
    { module: null, initPromise: null, bodies: new Map(), characters: new Map(),
      joints: new Map(), pieces: new Map(), config: null },
    'Physics3DRuntime',
);
