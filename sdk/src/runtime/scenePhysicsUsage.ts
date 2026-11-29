// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { PrefabInstanceEntry } from '../prefab/sceneInstance';
import type { PrefabEntityData, PrefabOverride } from '../prefab/types';
import { someAuthoredComponent } from '../scene/authoredComponents';
import { canonicalComponentType } from '../scene/legacyComponents';
import type { SceneComponentData } from '../scene/scene';
import { tilemapLayerTilesetRefs } from '../tilemap/layerTilesetRefs';

const PHYSICS_COMPONENT_TYPES = new Set([
    'RigidBody2D', 'BoxCollider2D', 'CircleCollider2D', 'CapsuleCollider2D',
    'SegmentCollider2D', 'PolygonCollider2D', 'ChainCollider2D',
]);

const PHYSICS3D_COMPONENT_TYPES = new Set([
    'RigidBody3D', 'BoxCollider3D', 'SphereCollider3D', 'CapsuleCollider3D',
    'MeshCollider3D', 'ConvexCollider3D', 'CharacterController3D',
    'CompoundCollider3D', 'Ragdoll',
    'PointJoint3D', 'HingeJoint3D', 'SliderJoint3D', 'DistanceJoint3D', 'FixedJoint3D', 'SwingTwistJoint3D', 'SixDOFJoint3D',
]);

export function uses2DPhysics(comp: SceneComponentData): boolean {
    if (PHYSICS_COMPONENT_TYPES.has(canonicalComponentType(comp.type))) return true;
    if (comp.type !== 'TilemapLayer') return false;
    const ids = comp.data?.collidableTileIds;
    return (Array.isArray(ids) && ids.length > 0) || tilemapLayerTilesetRefs(comp.data).length > 0;
}

export function uses3DPhysics(comp: SceneComponentData): boolean {
    return PHYSICS3D_COMPONENT_TYPES.has(comp.type);
}

type AuthoredEntity = Partial<Pick<PrefabEntityData, 'components' | 'nestedPrefab'>>
    & Partial<Pick<PrefabInstanceEntry, 'added' | 'overrides'>>;

/** The parts of a serialized scene or prefab that can supply physics components. */
export interface AuthoredPhysicsDocument {
    entities?: readonly AuthoredEntity[];
    overrides?: readonly PrefabOverride[];
}

/** Collect the 2D solver requirement from authored content, including tile collision and prefab edits. */
export function sceneUsesPhysics(doc: AuthoredPhysicsDocument): boolean {
    return someAuthoredComponent(doc, uses2DPhysics, (type, name, value) =>
        type === 'TilemapLayer' && uses2DPhysics({ type, data: { [name]: value } }));
}

/** Collect the independent 3D solver requirement from authored content. */
export function sceneUses3DPhysics(doc: AuthoredPhysicsDocument): boolean {
    return someAuthoredComponent(doc, uses3DPhysics);
}
