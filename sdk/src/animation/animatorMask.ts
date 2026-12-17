// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    animatorMask.ts
 * @brief   The part of a rig a layer is allowed to write.
 *
 * A mask is a set of `childPath`s, each standing for its subtree, resolved against the animated entity since one
 * controller drives many rigs.
 */

import type { Entity } from '../types';
import type { World } from '../ecs/world';
import { collectSubtree } from '../ecs/childPath';
import type { JointResolver } from './animatorAvatar';
import type { PoseTrack } from './pose';
import type { LayerReach } from './layerStack';

export interface AnimatorMask {
    /**
     * Subtree roots, included. The empty path is the whole rig; no paths admits
     * nothing, unlike having no mask. Named the clip's way and translated by the
     * rig's avatar.
     */
    paths: string[];
}

/**
 * Re-resolved every frame, not cached: a rig gains and loses entities while it
 * plays, and a stale mask would write a joint the author excluded.
 */
export class MaskReach implements LayerReach {
    private readonly admitted_ = new Set<Entity>();

    resolve(
        world: Pick<World, 'tryGet'>, root: Entity, mask: AnimatorMask,
        resolveJoint: JointResolver,
    ): void {
        this.admitted_.clear();
        for (const path of mask.paths) {
            const at = resolveJoint(root, path);
            if (at !== null) collectSubtree(world, at, this.admitted_);
        }
    }

    admits(track: PoseTrack): boolean {
        return this.admitted_.has(track.entity);
    }
}
