// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    legacyComponents.ts
 * @brief   Component data written by an older engine, brought forward.
 *
 * Scenes and prefabs hold the same component records, so both migrations call
 * {@link upgradeEntityComponents}; it is idempotent.
 */

import { q } from '../math/quat';
import { lightAimRotation } from '../render/lightAim';
import type { Vec3 } from '../types';

export interface UpgradableComponent {
    type: string;
    data: Record<string, unknown>;
}

export interface UpgradableEntity {
    components: UpgradableComponent[];
}

/** Removed engine components that old files still name; dropped so the loader does not warn. */
export const RETIRED_COMPONENT_TYPES: ReadonlySet<string> = new Set(['StateMachine', 'StateVisuals']);

/** Old component name to new. Files key components by name, so every rename needs an entry here. */
export const RENAMED_COMPONENT_TYPES: ReadonlyMap<string, string> = new Map([
    ['LocalTransform', 'Transform'],
    ['WorldTransform', 'Transform'],
    ['Light2D', 'Light'],
    ['Mesh2D', 'MeshRenderer'],
    // Physics has two worlds; the unsuffixed names were the flat one.
    ['RigidBody', 'RigidBody2D'],
    ['BoxCollider', 'BoxCollider2D'],
    ['CircleCollider', 'CircleCollider2D'],
    ['CapsuleCollider', 'CapsuleCollider2D'],
    ['SegmentCollider', 'SegmentCollider2D'],
    ['PolygonCollider', 'PolygonCollider2D'],
    ['ChainCollider', 'ChainCollider2D'],
    ['CharacterController', 'CharacterController2D'],
    ['OneWayPlatform', 'OneWayPlatform2D'],
    ['DistanceJoint', 'DistanceJoint2D'],
    ['WheelJoint', 'WheelJoint2D'],
    ['MotorJoint', 'MotorJoint2D'],
    // The flat joints take the 3D names; both earlier spellings still appear in files.
    ['RevoluteJoint', 'HingeJoint2D'],
    ['RevoluteJoint2D', 'HingeJoint2D'],
    ['PrismaticJoint', 'SliderJoint2D'],
    ['PrismaticJoint2D', 'SliderJoint2D'],
    ['WeldJoint', 'FixedJoint2D'],
    ['WeldJoint2D', 'FixedJoint2D'],
]);

export function canonicalComponentType(type: string): string {
    return RENAMED_COMPONENT_TYPES.get(type) ?? type;
}

/** Directional (1) and Spot (3). */
const AIMED_LIGHT_TYPES = new Set([1, 3]);

const IDENTITY = { w: 1, x: 0, y: 0, z: 0 };

/** Whether {@link upgradeEntityComponents} would change this entity; keep the two in step. */
export function needsComponentUpgrade(entity: UpgradableEntity): boolean {
    return entity.components.some((c) => RETIRED_COMPONENT_TYPES.has(c.type)
        || RENAMED_COMPONENT_TYPES.has(c.type)
        || (c.type === 'UIMask' && typeof c.data['mode'] === 'string')
        || (c.type === 'Light' && ('direction' in c.data || 'directionZ' in c.data)));
}

/** Component records for a read-only projection, cloning only when a migration writes to them. */
export function upgradedComponentRecords(components: UpgradableComponent[]): UpgradableComponent[] {
    if (!needsComponentUpgrade({ components })) return components;
    // Migrations write to a component's type and top-level data fields.
    const copy = { components: components.map(component => ({ ...component, data: { ...component.data } })) };
    upgradeEntityComponents(copy);
    return copy.components;
}

/**
 * `direction`/`directionZ` become the entity's rotation, replacing the stored
 * one, which the renderer never read for a light. Point and Ambient lose the
 * fields and keep their rotation.
 */
function upgradeLightAim(entity: UpgradableEntity): boolean {
    const light = entity.components.find((c) => c.type === 'Light');
    if (!light) return false;
    const data = light.data;
    if (!('direction' in data) && !('directionZ' in data)) return false;

    const named = data['direction'] as { x?: unknown; y?: unknown } | undefined;
    const aim: Vec3 = {
        x: Number(named?.x ?? 0),
        y: Number(named?.y ?? 0),
        // The component's own default, for a file that named only the plane's half.
        z: 'directionZ' in data ? Number(data['directionZ']) : -1,
    };
    delete data['direction'];
    delete data['directionZ'];
    if (!AIMED_LIGHT_TYPES.has(Number(data['type'] ?? 0))) return true;

    // A zero aim meant an unrotated light, which is what this returns for it.
    const rotation = lightAimRotation(aim);
    const stored = { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };
    const transform = entity.components.find((c) => c.type === 'Transform');
    if (transform) {
        transform.data['rotation'] = stored;
    } else if (Math.abs(q.dot(rotation, IDENTITY)) < 1 - 1e-9) {
        // No Transform is the identity rotation already, so one is added only for
        // an aim that identity does not give.
        entity.components.unshift({ type: 'Transform', data: { rotation: stored } });
    }
    return true;
}

function upgradeComponent(component: UpgradableComponent): boolean {
    let changed = false;
    const renamed = canonicalComponentType(component.type);
    if (renamed !== component.type) {
        component.type = renamed;
        changed = true;
    }
    if (component.type === 'UIMask') {
        const mask = component.data;
        if (mask['mode'] === 'scissor') { mask['mode'] = 0; changed = true; }
        else if (mask['mode'] === 'stencil') { mask['mode'] = 1; changed = true; }
    }
    return changed;
}

/**
 * Upgrades in place. Dropped retired component names are added to `retired`,
 * which the editor reports to the user.
 *
 * @returns true when anything changed.
 */
export function upgradeEntityComponents(entity: UpgradableEntity, retired?: Set<string>): boolean {
    let changed = false;
    const live = entity.components.filter((c) => {
        if (!RETIRED_COMPONENT_TYPES.has(c.type)) return true;
        retired?.add(c.type);
        return false;
    });
    if (live.length !== entity.components.length) {
        entity.components = live;
        changed = true;
    }
    for (const component of entity.components) {
        if (upgradeComponent(component)) changed = true;
    }
    if (upgradeLightAim(entity)) changed = true;
    return changed;
}
