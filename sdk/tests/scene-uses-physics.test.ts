// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Physics self-gating scan: a scene needs the physics module when it has
 *        physics components OR a TilemapLayer that may spawn tile colliders —
 *        baked ids (legacy) or a `.estileset` reference whose collision derives
 *        live at load. Editor-created tilemaps stopped baking collidableTileIds,
 *        so the ref check is what keeps tilemap-only-collision scenes working.
 */
import { describe, it, expect } from 'vitest';
import { sceneUsesPhysics, sceneUses3DPhysics } from '../src/runtime/runtimeLoader';
import type { PrefabData, PrefabOverride } from '../src/prefab/types';
import type { SceneData } from '../src/scene/scene';

function scene(components: Array<{ type: string; data?: Record<string, unknown> }>): SceneData {
    return {
        version: '1.0',
        name: 'test',
        entities: [{ id: 1, name: 'e', parent: null, children: [], components: components.map(c => ({ type: c.type, data: c.data ?? {} })) }],
    };
}

describe('sceneUsesPhysics', () => {
    it('false for a scene with no physics surface', () => {
        expect(sceneUsesPhysics(scene([{ type: 'Sprite' }]))).toBe(false);
    });

    it('true for a physics component', () => {
        expect(sceneUsesPhysics(scene([{ type: 'RigidBody2D' }]))).toBe(true);
    });

    it('true for a TilemapLayer with baked collidable ids (legacy scenes)', () => {
        expect(sceneUsesPhysics(scene([
            { type: 'TilemapLayer', data: { collidableTileIds: [1, 2] } },
        ]))).toBe(true);
    });

    it('true for a TilemapLayer referencing a .estileset (live-derived collision)', () => {
        expect(sceneUsesPhysics(scene([
            { type: 'TilemapLayer', data: { tilesetAsset: '@uuid:e43a0ed9-50e9-46d8-b1db-da1c549590a8' } },
        ]))).toBe(true);
    });

    it('false for a TilemapLayer with neither ids nor a tileset ref', () => {
        expect(sceneUsesPhysics(scene([
            { type: 'TilemapLayer', data: { collidableTileIds: [], tilesetAsset: '' } },
        ]))).toBe(false);
    });

    it('enables physics when a layer only carries an ordered tileset list', () => {
        expect(sceneUsesPhysics(scene([{ type: 'TilemapLayer', data: { tilesetAssets: ['assets/ground.estileset'] } }]))).toBe(true);
    });

    it('ignores a stale legacy tileset when the layer explicitly clears its list', () => {
        expect(sceneUsesPhysics(scene([{ type: 'TilemapLayer', data: { tilesetAssets: [], tilesetAsset: 'old.estileset' } }]))).toBe(false);
    });

    it('recognizes tileset property overrides on a nested prefab without requiring a 3D solver', () => {
        const patch: PrefabOverride = { type: 'property', prefabEntityId: 'layer', componentType: 'TilemapLayer',
            propertyName: 'tilesetAssets', value: ['assets/ground.estileset'] };
        const prefab: PrefabData = { version: '2', name: 'Map', rootEntityId: 'root', entities: [{
            prefabEntityId: 'root', name: 'Map', parent: null, children: [], visible: true, components: [],
            nestedPrefab: { prefabPath: 'assets/layer.esprefab', overrides: [patch] },
        }] };
        expect(sceneUsesPhysics(prefab)).toBe(true);
        expect(sceneUses3DPhysics(prefab)).toBe(false);
        patch.value = [];
        expect(sceneUsesPhysics(prefab)).toBe(false);
    });

    it('counts a variant replacement that can add a collider while ignoring removal overrides', () => {
        const unrelated: PrefabOverride = { type: 'component_removed', prefabEntityId: 'root', componentType: 'BoxCollider2D' };
        const replaced: PrefabOverride = { type: 'component_replaced', prefabEntityId: 'root', componentData: { type: 'BoxCollider3D', data: {} } };
        const variant = { entities: [], overrides: [unrelated, replaced] };
        expect(sceneUsesPhysics(variant)).toBe(false);
        expect(sceneUses3DPhysics(variant)).toBe(true);
    });
});
