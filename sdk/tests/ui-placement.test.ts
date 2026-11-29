// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { uiAbsoluteMove, uiFlowSlot, moveUINodeToward, type UIInsetFields, type UIRect } from '../src/ui/core/placement';
import { DimensionUnit } from '../src/ui/core/dimension';
import { FlexDirection } from '../src/ui/layout/flex';
import { App } from '../src/app/app';
import { Canvas, Children, Transform } from '../src/ecs/component';
import { UINode, UIPositionType } from '../src/ui/core/ui-node';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
import { worldSnapshot } from '../src/runtime/worldSnapshot';
import { loadSceneData, serializeScene } from '../src/scene/scene';
import { World } from '../src/ecs/world';

const px = (value: number) => ({ value, unit: DimensionUnit.Px });
const pct = (value: number) => ({ value, unit: DimensionUnit.Percent });
const auto = { value: 0, unit: DimensionUnit.Auto };

function node(over: Partial<UIInsetFields> = {}): UIInsetFields {
    return {
        insetLeft: auto, insetTop: auto, insetRight: auto, insetBottom: auto,
        marginLeft: px(0), marginTop: px(0), marginRight: px(0), marginBottom: px(0),
        ...over,
    };
}

// A 400×200 parent centred on the origin; a 40×20 node whose top-left is 50 px in and 30 px down.
const parent: UIRect = { cx: 0, cy: 0, hw: 200, hh: 100 };
const box: UIRect = { cx: -200 + 50 + 20, cy: 100 - 30 - 10, hw: 20, hh: 10 };

describe('uiAbsoluteMove', () => {
    it('moves a pixel inset by the drag, with layout y running down', () => {
        const patch = uiAbsoluteMove(node({ insetLeft: px(50), insetTop: px(30) }), box, parent, 10, 5);
        expect(patch).toEqual({ insetLeft: px(60), insetTop: px(25) });
    });

    it('keeps a right anchor anchored: the far side moves the other way, in its own unit', () => {
        const patch = uiAbsoluteMove(node({ insetRight: pct(10) }), box, parent, 40, 0);
        expect(patch).toEqual({ insetRight: pct(0) });
    });

    it('pins an axis with no inset set at the near edge where it is drawn', () => {
        expect(uiAbsoluteMove(node(), box, parent, 10, 0)).toEqual({ insetLeft: px(60) });
    });

    it('drops an auto margin that would hold the node centred against the move', () => {
        const patch = uiAbsoluteMove(node({ marginLeft: auto, marginRight: auto, insetLeft: px(50) }), box, parent, 10, 0);
        expect(patch).toEqual({ marginLeft: px(0), marginRight: px(0), insetLeft: px(60) });
    });

    it('writes nothing for an axis that did not move', () => {
        expect(uiAbsoluteMove(node({ insetLeft: px(50) }), box, parent, 0, 0)).toEqual({});
    });
});

describe('uiFlowSlot', () => {
    // Three 20×20 cells in a row at x = 10, 40, 70, all on y = 0.
    const row: UIRect[] = [10, 40, 70].map((cx) => ({ cx, cy: 0, hw: 10, hh: 10 }));

    it('counts the siblings before the point along a row', () => {
        expect(uiFlowSlot(FlexDirection.Row, row, { x: 0, y: 0 })).toBe(0);
        expect(uiFlowSlot(FlexDirection.Row, row, { x: 50, y: 3 })).toBe(2);
        expect(uiFlowSlot(FlexDirection.Row, row, { x: 99, y: 0 })).toBe(3);
    });

    it('reads a reversed row from the right', () => {
        expect(uiFlowSlot(FlexDirection.RowReverse, row, { x: 99, y: 0 })).toBe(0);
        expect(uiFlowSlot(FlexDirection.RowReverse, row, { x: 0, y: 0 })).toBe(3);
    });

    it('runs a column downward, y being up', () => {
        const column: UIRect[] = [0, -30, -60].map((cy) => ({ cx: 0, cy, hw: 10, hh: 10 }));
        expect(uiFlowSlot(FlexDirection.Column, column, { x: 0, y: 5 })).toBe(0);
        expect(uiFlowSlot(FlexDirection.Column, column, { x: 0, y: -45 })).toBe(2);
        expect(uiFlowSlot(FlexDirection.ColumnReverse, column, { x: 0, y: -45 })).toBe(1);
    });

    it('reads a wrapped row like text: a whole earlier line comes first', () => {
        const wrapped: UIRect[] = [
            { cx: 10, cy: 0, hw: 10, hh: 10 }, { cx: 40, cy: 0, hw: 10, hh: 10 },
            { cx: 10, cy: -30, hw: 10, hh: 10 }, { cx: 40, cy: -30, hw: 10, hh: 10 },
        ];
        // Left of the second line's first cell: both cells of line one come before it.
        expect(uiFlowSlot(FlexDirection.Row, wrapped, { x: 0, y: -30 })).toBe(2);
        expect(uiFlowSlot(FlexDirection.Row, wrapped, { x: 99, y: 0 })).toBe(2);
    });
});

it.skipIf(!HAS_WASM)('moves flow siblings without restoring unrelated hierarchy or world iteration order', async () => {
    const engine = await loadWasmModule(), registry = new engine.Registry(), app = App.new();
    app.connectCpp(registry, engine, { ownedRegistry: true });
    const world = app.world;
    try {
        const root = world.spawn(), other = world.spawn();
        world.insert(root, Transform);
        world.insert(root, Canvas);
        world.insert(root, UINode, { width: px(100), height: px(100) });
        const rows = Array.from({ length: 3 }, () => {
            const e = world.spawn();
            world.insert(e, Transform);
            world.insert(e, UINode, { width: px(20), height: px(20) });
            world.setParent(e, root);
            return e;
        });
        const decoration = world.spawn();
        world.insert(decoration, Transform);
        world.insert(decoration, UINode, { position: UIPositionType.Absolute, width: px(2), height: px(2) });
        world.setParent(decoration, root);
        const first = world.spawn(), second = world.spawn();
        world.setParent(first, other);
        world.setParent(second, other);
        expect(world.trySetParentBefore(second, other, first)).toBe(true);
        const sceneOrder = world.getAllEntities();
        const layout = () => {
            engine.uiLayout_update(registry, -50, -50, 50, 50, false);
            world.ensureTransformsComposed();
        };
        const [a, b, c] = rows;
        layout();
        expect(world.moveChildBefore(a, root, first)).toBe(false);
        expect(world.get(root, Children).entities).toEqual([a, b, c, decoration]);
        expect(moveUINodeToward(world, a, { x: -40, y: -20 }, 'parent')).toBe(true);
        expect(world.get(root, Children).entities).toEqual([b, c, a, decoration]);
        for (const withTree of [true, false]) {
            const snapshot = worldSnapshot(app, root, withTree);
            expect(snapshot.selected?.children).toEqual([b, c, a, decoration]);
            if (snapshot.tree) {
                expect(snapshot.tree.entities.filter(row => row.parent === root).map(row => row.id)).toEqual([b, c, a, decoration]);
            }
        }
        const saved = serializeScene(world);
        expect(saved.entities.find(row => row.id === root)?.children).toEqual([b, c, a, decoration]);
        const restored = new World(), restoredRegistry = new engine.Registry();
        restored.connectCpp(restoredRegistry, engine);
        try {
            const entities = loadSceneData(restored, saved);
            expect(restored.get(entities.get(root)!, Children).entities).toEqual([b, c, a, decoration].map(id => entities.get(id)));
        } finally { restored.disconnectCpp(); restoredRegistry.delete(); }
        expect(world.get(other, Children).entities).toEqual([second, first]);
        expect(world.getAllEntities()).toEqual(sceneOrder);
        layout();
        expect(world.get(a, Transform).position.y).toBe(0);
        expect(moveUINodeToward(world, a, { x: -40, y: 49 }, 'parent')).toBe(true);
        expect(world.get(root, Children).entities).toEqual([a, b, c, decoration]);
        layout();
        expect(world.get(a, Transform).position.y).toBe(40);
        expect(moveUINodeToward(world, a, { x: -40, y: 49 }, 'parent')).toBe(false);
    } finally { app.quit({ keepRenderer: true }); }
});
