// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui-layout-incremental.test.ts
 * @brief   An incrementally solved layout equals the same layout solved from
 *          scratch — for every node, not just the one that changed.
 *
 * The layout pass keeps its Yoga nodes, their styles AND their hierarchy between
 * frames, and re-applies styles so Yoga's own value-diffing decides what to
 * resolve. That is what makes editing one field cost one subtree instead of the
 * tree. Its failure mode is silent and invisible to a screenshot of a static
 * scene: a node that SHOULD have been recomputed is skipped and keeps last
 * frame's box, which looks perfectly plausible.
 *
 * So every case here is a differential: drive the change incrementally, then
 * build the same end state in a FRESH registry (which resets the retained
 * cache — Registry::instanceId) and require the two to agree exactly.
 *
 * Needs pre-built WASM at build/wasm/web (`node build-tools/cli.js build -t web`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { UIPositionType, UINode, type UINodeData } from '../src/ui/core/ui-node';
import { px, auto, percent } from '../src/ui/core/dimension';
import { App } from '../src/app/app';
import { TweenAPI, TweenTarget } from '../src/animation/Tween';
import { Canvas, Transform } from '../src/ecs/component';
import { FlexContainer } from '../src/ui/layout/flex';
import { UICameraInfo } from '../src/ui/core/ui-camera-info';
import { setScreenBox } from './helpers/screenBox';
import { uiLayoutPlugin } from '../src/ui/layout/layout';
import type { ESEngineModule, CppRegistry } from '../src/wasm';
import { loadWasmModule, HAS_WASM } from './helpers/loadWasm';

const node = (over: Partial<UINodeData> = {}): UINodeData => ({
    position: 0,
    width: auto(), height: auto(),
    minWidth: auto(), minHeight: auto(),
    maxWidth: auto(), maxHeight: auto(),
    flexGrow: 0, flexShrink: 1, flexBasis: auto(),
    alignSelf: 0,
    marginLeft: px(0), marginTop: px(0), marginRight: px(0), marginBottom: px(0),
    insetLeft: auto(), insetTop: auto(), insetRight: auto(), insetBottom: auto(),
    ...over,
});

const TRANSFORM = {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    scale: { x: 1, y: 1, z: 1 },
};

/** Every laid-out node's box, keyed by the caller's own label for it. */
type Boxes = Record<string, { w: number; h: number; x: number; y: number }>;

describe.skipIf(!HAS_WASM)('incremental layout equals a fresh solve', () => {
    let module: ESEngineModule;
    beforeAll(async () => { module = await loadWasmModule(); });

    function createApp(camW = 800, camH = 600) {
        const app = App.new();
        const registry = new module.Registry() as unknown as CppRegistry;
        app.connectCpp(registry, module);
        app.insertResource(UICameraInfo, {
            viewProjection: new Float32Array(16),
            vpX: 0, vpY: 0, vpW: 0, vpH: 0, screenW: 0, screenH: 0,
            worldLeft: -camW / 2, worldBottom: -camH / 2,
            worldRight: camW / 2, worldTop: camH / 2,
            worldMouseX: 0, worldMouseY: 0, valid: true, revision: 1,
        });
        setScreenBox(app, -camW / 2, -camH / 2, camW / 2, camH / 2);
        app.addPlugin(uiLayoutPlugin);
        return { app, registry };
    }

    function dispose(app: App, registry: CppRegistry): void {
        for (const e of app.world.getAllEntities()) { try { app.world.despawn(e); } catch { /* gone */ } }
        app.world.disconnectCpp();
        (registry as unknown as { delete(): void }).delete();
    }

    /**
     * A row of `count` boxes inside a flex container inside a canvas. Returns the
     * entities by label so a case can perturb one and read them all back.
     */
    function build(app: App, count: number, leafWidth = 60) {
        const world = app.world;
        const root = world.spawn();
        world.insert(root, Canvas, {});
        world.insert(root, UINode, node({
            position: UIPositionType.Absolute,
            insetLeft: px(0), insetTop: px(0), insetRight: px(0), insetBottom: px(0),
        }));
        world.insert(root, Transform, TRANSFORM);

        const row = world.spawn();
        world.setParent(row, root);
        world.insert(row, UINode, node({ width: px(600), height: px(200) }));
        world.insert(row, FlexContainer, {
            direction: 0, wrap: 0, justifyContent: 0, alignItems: 0, alignContent: 0,
            gap: { x: 10, y: 10 },
            padding: { left: 8, top: 8, right: 8, bottom: 8 },
        });
        world.insert(row, Transform, TRANSFORM);

        const leaves: number[] = [];
        for (let i = 0; i < count; i++) {
            const leaf = world.spawn();
            world.setParent(leaf, row);
            world.insert(leaf, UINode, node({ width: px(leafWidth), height: px(40) }));
            world.insert(leaf, Transform, TRANSFORM);
            leaves.push(leaf);
        }
        return { root, row, leaves };
    }

    const read = (registry: CppRegistry, labelled: Record<string, number>): Boxes => {
        const out: Boxes = {};
        for (const [label, e] of Object.entries(labelled)) {
            const p = registry.getTransform(e).position;
            out[label] = {
                w: module.getUINodeComputedWidth!(registry, e),
                h: module.getUINodeComputedHeight!(registry, e),
                x: p.x, y: p.y,
            };
        }
        return out;
    };

    const label = (ids: { root: number; row: number; leaves: number[] }) => ({
        root: ids.root, row: ids.row,
        ...Object.fromEntries(ids.leaves.map((e, i) => [`leaf${i}`, e])),
    });

    /**
     * The comparison this file exists for, and the one thing it must not get
     * wrong: the two runs have to reach the same end state by DIFFERENT routes.
     *
     *   live  — solve, then perturb, then solve again. The second solve is the
     *           incremental one under test.
     *   fresh — perturb BEFORE the first solve, so the end state is resolved
     *           from nothing in a registry that has no retained anything.
     *
     * `settle` is how a case asks for a frame mid-perturbation: real for the
     * live run, a no-op for the fresh one, which must reach the end state
     * without ever solving an intermediate.
     */
    async function differential(
        setup: (app: App) => { root: number; row: number; leaves: number[] },
        perturb: (
            app: App,
            ids: { root: number; row: number; leaves: number[] },
            settle: () => Promise<void>,
        ) => void | Promise<void>,
        camAfter?: { w: number; h: number },
    ): Promise<[Boxes, Boxes]> {
        const live = createApp();
        const liveIds = setup(live.app);
        await live.app.tick(1 / 60);
        await perturb(live.app, liveIds, () => live.app.tick(1 / 60));
        if (camAfter) {
            setScreenBox(live.app, -camAfter.w / 2, -camAfter.h / 2,
                         camAfter.w / 2, camAfter.h / 2);
        }
        await live.app.tick(1 / 60);
        const incremental = read(live.registry, label(liveIds));
        dispose(live.app, live.registry);

        const fresh = createApp(camAfter?.w, camAfter?.h);
        const freshIds = setup(fresh.app);
        await perturb(fresh.app, freshIds, async () => { /* no intermediate solve */ });
        await fresh.app.tick(1 / 60);
        const scratch = read(fresh.registry, label(freshIds));
        dispose(fresh.app, fresh.registry);

        return [incremental, scratch];
    }

    it('resizing one leaf moves its siblings exactly as a fresh solve would', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 5),
            (app, ids) => {
                const n = app.world.get(ids.leaves[2], UINode) as UINodeData;
                app.world.insert(ids.leaves[2], UINode, { ...n, width: px(160) });
            },
        );
        expect(inc).toEqual(fresh);
        // And the change actually took, so this is not two identical no-ops.
        expect(inc.leaf2.w).toBeCloseTo(160, 3);
    });

    it.each([
        ['minWidth', px(100)],
        ['minHeight', percent(50)],
        ['maxWidth', percent(5)],
        ['maxHeight', px(20)],
    ] as const)('clears a retained %s when its unit changes to auto', async (field, limit) => {
        const [inc, fresh] = await differential(
            (app) => {
                const ids = build(app, 3);
                app.world.insert(ids.leaves[0], UINode, node({ width: px(60), height: px(40), [field]: limit }));
                return ids;
            },
            (app, ids) => {
                const leaf = ids.leaves[0];
                app.world.insert(leaf, UINode, { ...app.world.get(leaf, UINode), [field]: auto() });
            },
        );
        expect(inc).toEqual(fresh);
        expect(inc.leaf0).toMatchObject({ w: 60, h: 40 });
    });

    it.each([
        ['insetLeft', px(110)],
        ['insetTop', percent(25)],
        ['insetRight', percent(20)],
        ['insetBottom', px(40)],
    ] as const)('clears a retained %s when its unit changes to auto', async (field, inset) => {
        const [inc, fresh] = await differential(
            (app) => {
                const ids = build(app, 3);
                app.world.insert(ids.leaves[0], UINode, node({
                    position: UIPositionType.Absolute, width: px(60), height: px(40), [field]: inset,
                }));
                return ids;
            },
            (app, ids) => {
                const leaf = ids.leaves[0];
                app.world.insert(leaf, UINode, { ...app.world.get(leaf, UINode), [field]: auto() });
            },
        );
        expect(inc).toEqual(fresh);
    });

    it('changing the container re-places every child', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 5),
            (app, ids) => {
                const fc = app.world.get(ids.row, FlexContainer) as Record<string, unknown>;
                app.world.insert(ids.row, FlexContainer, { ...fc, justifyContent: 2, gap: { x: 40, y: 10 } });
            },
        );
        expect(inc).toEqual(fresh);
    });

    // The retained node keeps whatever style it was last given, so "no
    // FlexContainer" has to actively restore Yoga's defaults rather than leave
    // the removed container's padding and justify in place.
    it('removing the container clears the style it had applied', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 4),
            (app, ids) => { app.world.remove(ids.row, FlexContainer); },
        );
        expect(inc).toEqual(fresh);
    });

    it('adding a node lays out the new sibling and re-places the old ones', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 4),
            (app, ids) => {
                const extra = app.world.spawn();
                app.world.setParent(extra, ids.row);
                app.world.insert(extra, UINode, node({ width: px(50), height: px(40) }));
                app.world.insert(extra, Transform, TRANSFORM);
            },
        );
        expect(inc).toEqual(fresh);
    });

    it('clears a measured leaf when its last content size is withdrawn', async () => {
        const { app, registry } = createApp();
        try {
            const ids = build(app, 2);
            const leaf = ids.leaves[0], sibling = ids.leaves[1];
            app.world.insert(leaf, UINode, node({ height: px(40) }));
            await app.tick(1 / 60);
            const empty = read(registry, { leaf, sibling });
            module.ui_setContentSize!(registry, leaf, 123, 40);
            await app.tick(1 / 60);
            expect(read(registry, { leaf }).leaf.w).toBe(123);
            module.ui_setContentSize!(registry, leaf, -1, 0);
            await app.tick(1 / 60);
            expect(read(registry, { leaf, sibling })).toEqual(empty);
        } finally { dispose(app, registry); }
    });

    it('removing a node re-places the survivors', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 5),
            (app, ids) => { app.world.despawn(ids.leaves[1]); },
        );
        // leaf1 is gone in both; compare what is left.
        delete inc.leaf1; delete fresh.leaf1;
        expect(inc).toEqual(fresh);
    });

    // A subtree root positions itself against the camera box, so a resize moves
    // every node even though Yoga may report no new layout for any of them.
    it('re-places siblings when their order changes without any layout property writes', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 3),
            (app, ids) => app.world.applyEntityOrder([ids.root, ids.row, ids.leaves[1], ids.leaves[2], ids.leaves[0]]),
        );
        expect(inc).toEqual(fresh);
        expect(inc.leaf1.x).toBeLessThan(inc.leaf2.x);
        expect(inc.leaf2.x).toBeLessThan(inc.leaf0.x);
    });

    it('moves a control from a later canvas into an earlier canvas through a grouping entity', async () => {
        const [inc, fresh] = await differential(
            (app) => {
                const destination = build(app, 2);
                const source = build(app, 2);
                return { ...destination, leaves: [...destination.leaves, ...source.leaves] };
            },
            (app, ids) => {
                const group = app.world.spawn();
                app.world.setParent(group, ids.row);
                app.world.setParent(ids.leaves[2], group);
            },
        );
        expect(inc).toEqual(fresh);
        expect(inc.leaf2.x).toBeCloseTo(inc.leaf1.x + 70, 3);
        expect(inc.leaf3.x).toBeCloseTo(inc.leaf0.x, 3);
    });

    it('resizing the camera re-places the whole tree', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 5),
            () => { /* only the camera changes */ },
            { w: 1200, h: 400 },
        );
        expect(inc).toEqual(fresh);
    });

    it('uses the available width when a Canvas returns to auto sizing', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 5),
            async (app, ids, settle) => {
                const root = app.world.get(ids.root, UINode);
                app.world.insert(ids.root, UINode, { ...root, width: percent(70), height: px(240) });
                await settle();
                app.world.insert(ids.root, UINode, { ...root, width: auto(), height: px(240) });
            },
            { w: 1200, h: 400 },
        );
        expect(inc).toEqual(fresh);
        expect(inc.root).toMatchObject({ w: 1200, h: 240 });
    });

    it.each(['auto', 'fixed'])('reclaims a finished position axis while another tween runs in a %s Canvas', async sizing => {
        const { app, registry } = createApp();
        try {
            const ids = build(app, 2);
            if (sizing === 'fixed') {
                const root = app.world.get(ids.root, UINode);
                app.world.insert(ids.root, UINode, { ...root, width: px(800), height: px(600) });
            }
            await app.tick(1 / 60);
            const leaf = ids.leaves[0];
            const initial = registry.getTransform(leaf).position;
            const tween = new TweenAPI(module, registry);
            tween.to(leaf, TweenTarget.PositionX, initial.x, initial.x - 90, 0.125);
            tween.to(leaf, TweenTarget.PositionY, initial.y, initial.y + 80, 1);
            tween.update(0.125);
            await app.tick(1 / 60);
            expect(registry.getTransform(leaf).position).toMatchObject({ x: initial.x - 90, y: initial.y + 10 });
            tween.update(0.125);
            await app.tick(1 / 60);
            expect(registry.getTransform(leaf).position).toMatchObject({ x: initial.x, y: initial.y + 20 });
        } finally { dispose(app, registry); }
    });

    it('reclaims a tweened axis even when another world updates first', async () => {
        const scene = createApp(), preview = createApp();
        try {
            const sceneLeaf = build(scene.app, 1).leaves[0];
            const previewLeaf = build(preview.app, 1).leaves[0];
            expect(sceneLeaf).toBe(previewLeaf);
            await scene.app.tick(1 / 60);
            await preview.app.tick(1 / 60);
            const initial = scene.registry.getTransform(sceneLeaf).position.x;
            const sceneTween = new TweenAPI(module, scene.registry);
            const previewTween = new TweenAPI(module, preview.registry);
            sceneTween.to(sceneLeaf, TweenTarget.PositionX, initial, initial - 90, 0.125);
            sceneTween.update(0.125);
            await scene.app.tick(1 / 60);
            expect(scene.registry.getTransform(sceneLeaf).position.x).toBe(initial - 90);

            previewTween.update(0.125);
            await preview.app.tick(1 / 60);
            sceneTween.update(0.125);
            await scene.app.tick(1 / 60);
            expect(scene.registry.getTransform(sceneLeaf).position.x).toBe(initial);
        } finally {
            dispose(preview.app, preview.registry);
            dispose(scene.app, scene.registry);
        }
    });

    // The case the parent-resize propagation exists for, and the only shape that
    // exercises it: a child pinned to its parent's top-left keeps the exact same
    // Yoga box when the parent resizes — same left, top, width, height — so Yoga
    // rightly reports no new layout for it. Its WORLD position still moved,
    // because that is measured from the parent's centre. Skip it and the child
    // silently stays where the smaller parent had put it.
    it('re-places a corner-pinned child when only its parent resized', async () => {
        const buildPinned = (app: App) => {
            const world = app.world;
            const root = world.spawn();
            world.insert(root, Canvas, {});
            world.insert(root, UINode, node({
                position: UIPositionType.Absolute,
                insetLeft: px(0), insetTop: px(0), insetRight: px(0), insetBottom: px(0),
            }));
            world.insert(root, Transform, TRANSFORM);

            const box = world.spawn();
            world.setParent(box, root);
            world.insert(box, UINode, node({ width: px(300), height: px(200) }));
            world.insert(box, Transform, TRANSFORM);

            const pinned = world.spawn();
            world.setParent(pinned, box);
            world.insert(pinned, UINode, node({
                position: UIPositionType.Absolute,
                insetLeft: px(0), insetTop: px(0),
                width: px(50), height: px(30),
            }));
            world.insert(pinned, Transform, TRANSFORM);
            return { root, row: box, leaves: [pinned] };
        };

        const [inc, fresh] = await differential(
            buildPinned,
            (app, ids) => {
                const n = app.world.get(ids.row, UINode) as UINodeData;
                app.world.insert(ids.row, UINode, { ...n, width: px(500) });
            },
        );
        expect(inc).toEqual(fresh);
        // The pinned child's own box is unchanged — which is exactly why Yoga
        // reports nothing for it and the propagation has to carry the move.
        expect(inc.leaf0.w).toBeCloseTo(50, 3);
        expect(inc.leaf0.x).not.toBeCloseTo(fresh.row.x, 3);
    });

    it('a run of edits ends where one fresh solve of the end state does', async () => {
        const [inc, fresh] = await differential(
            (app) => build(app, 6),
            async (app, ids, settle) => {
                for (const [i, w] of [[0, 30], [3, 90], [5, 120], [0, 45]] as const) {
                    const n = app.world.get(ids.leaves[i], UINode) as UINodeData;
                    app.world.insert(ids.leaves[i], UINode, { ...n, width: px(w) });
                    await settle();
                }
            },
        );
        expect(inc).toEqual(fresh);
    });
});
