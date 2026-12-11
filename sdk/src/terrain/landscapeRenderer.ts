// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { App } from '../app/app';
import type { Entity, Vec3 } from '../types';
import { MeshRenderer, RuntimeOnly, Transform } from '../ecs/component';
import { playModeOnly } from '../ecs/env';
import { Assets } from '../asset/AssetPlugin';
import { AssetScope } from '../asset/AssetLease';
import type { MaterialResult } from '../asset/AssetLoader';
import type { MeshData } from '../asset/meshFormat';
import { extractPositions } from '../asset/meshCollision';
import { collisionGeometryOf } from '../runtime/collisionGeometry';
import { Material } from '../render/material';
import { BlendMode } from '../render/blend';
import { orthographicLodDistance } from '../render/lodDistance';
import { log } from '../util/logger';
import type { LandscapeSpline, LandscapeSegment } from './landscapeSpline';
import { landscapeSpans } from './landscapeSpline';
import { deformLandscapeMesh, landscapePieces, landscapePointMesh } from './landscapeMesh';
import type { TiledSource } from './tiles';

interface Item {
    mesh: MeshData;
    material: number;
    segment?: LandscapeSegment;
    child?: Entity;
    handle?: number;
    collision?: string;
    visible?: boolean;
}
interface Batch {
    key: string;
    items: Item[];
    scope: AssetScope;
    meshes: readonly string[];
    materials: readonly string[];
    missing?: ReadonlySet<string>;
    stale: boolean;
}
export class LandscapeRenderer {
    private readonly batches = new Map<Entity, Batch>();
    private readonly building = new Map<Entity, Batch>();
    private stopWatching?: () => void;

    private watchAssets(app: App): void {
        if (this.stopWatching) return;
        const assets = app.getResource(Assets);
        const mark = (path: string, type?: string) => {
            const matches = (ref: string) => assets.sourceIdentity(ref) === path;
            for (const batches of [this.batches, this.building]) {
                for (const batch of batches.values()) {
                    if (((!type || type === 'mesh') && batch.meshes.some(matches))
                        || ((!type || type === 'material') && batch.materials.some(matches))) batch.stale = true;
                }
            }
        };
        // Source changes also arrive for missing files. Cache invalidations
        // tell us when the asset graph has reached a road material indirectly.
        const stopSource = assets.onSourceChanged(mark);
        const stopInvalidate = assets.onInvalidate(({ ref, type }) => mark(assets.sourceIdentity(ref), type));
        this.stopWatching = () => {
            stopSource();
            stopInvalidate();
        };
    }

    cleanup(app: App): void {
        this.stopWatching?.();
        this.stopWatching = undefined;
        for (const owner of this.batches.keys()) this.drop(app, owner);
        this.building.clear();
    }

    drop(app: App, owner: Entity): void {
        this.building.delete(owner);
        const b = this.batches.get(owner);
        if (!b) return;
        this.batches.delete(owner);
        for (const item of b.items) this.remove(app, item);
        b.scope.releaseAll();
    }
    dropCollision(app: App, owner: Entity): void {
        const batch = this.batches.get(owner);
        if (batch) for (const item of batch.items) this.removeCollision(app, item);
    }

    private removeCollision(app: App, item: Item): void {
        if (item.collision) collisionGeometryOf(app).delete(item.collision);
        item.collision = undefined;
    }

    private remove(app: App, item: Item): void {
        this.removeCollision(app, item);
        if (item.child !== undefined && app.world.valid(item.child)) app.world.despawn(item.child);
        if (item.handle) app.getResource(Assets).releaseBuiltMesh(item.handle);
        item.child = undefined;
        item.handle = undefined;
        item.visible = undefined;
    }
    update(
        app: App,
        owner: Entity,
        drawRoot: Entity,
        graph: LandscapeSpline | undefined,
        view: { position: readonly [number, number, number]; orthoHalfHeight?: number } | null,
        tile: TiledSource | null,
        origin: Vec3,
        layer: number,
        friction: number,
    ): void {
        if (!graph?.segments.length && !graph?.points.some((p) => p.mesh)) {
            this.drop(app, owner);
            return;
        }
        const key = JSON.stringify(graph);
        const visible = this.batches.get(owner);
        const loading = this.building.get(owner);
        if (visible?.key === key && !visible.stale) this.building.delete(owner);
        else if (loading?.key !== key || loading.stale) {
            this.watchAssets(app);
            const entries = [...graph.points, ...graph.segments.flatMap((s) => s.meshes)].filter(entry => entry.mesh);
            const pending: Batch = {
                key, items: [], scope: new AssetScope(), stale: false,
                meshes: [...new Set(entries.map((entry) => entry.mesh))],
                materials: [...new Set(entries.map((entry) => entry.material).filter(Boolean))],
            };
            this.building.set(owner, pending);
            void this.build(app, owner, pending, graph);
        }
        if (!visible) return;
        const eye = view?.position;
        const orthoDistance = orthographicLodDistance(view?.orthoHalfHeight);
        for (const [i, item] of visible.items.entries()) {
            if (item.child !== undefined && !app.world.valid(item.child)) this.remove(app, item);
            const s = item.segment,
                m = item.mesh;
            const x = (m.aabbMin[0] + m.aabbMax[0]) / 2,
                z = (m.aabbMin[2] + m.aabbMax[2]) / 2;
            if (s?.stream && tile && !tile.residentAt(x, z)) {
                if (item.child !== undefined) this.remove(app, item);
                continue;
            }
            if (item.child === undefined) {
                const handle = app.getResource(Assets).createMesh(m);
                if (!handle) continue;
                const e = app.world.spawn('LandscapeSplineMesh');
                item.child = e;
                item.handle = handle;
                app.world.insert(e, RuntimeOnly);
                app.world.insert(e, Transform, {});
                app.world.setParent(e, drawRoot);
                const transparent = !!item.material && Material.getBlendMode(item.material) !== BlendMode.None;
                app.world.insert(e, MeshRenderer, {
                    mesh: handle,
                    material: item.material,
                    castShadows: s?.castShadow ?? true,
                    opaque: !transparent,
                    layer: transparent ? (s?.sortPriority ?? 0) : 0,
                });
            }
            let show = !(s?.hidden && playModeOnly());
            if (show && s?.drawDistance && eye) {
                // In an orthographic view only zoom changes projected size. The
                // regular renderer still clips the road against the camera volume.
                const distance = orthoDistance ?? Math.hypot(
                    Math.max(m.aabbMin[0] - eye[0], 0, eye[0] - m.aabbMax[0]),
                    Math.max(m.aabbMin[1] - eye[1], 0, eye[1] - m.aabbMax[1]),
                    Math.max(m.aabbMin[2] - eye[2], 0, eye[2] - m.aabbMax[2]),
                );
                show = distance <= s.drawDistance;
            }
            if (show !== item.visible) {
                const renderer = app.world.get(item.child, MeshRenderer);
                app.world.set(item.child, MeshRenderer, { ...renderer, enabled: show });
                item.visible = show;
            }
            if (s && s.collisionProfile !== 'None') {
                const id = owner + ':spline:' + i,
                    ck = [id, origin.x, origin.y, origin.z, layer, friction].join('/');
                if (item.collision === ck) continue;
                this.removeCollision(app, item);
                const positions = extractPositions(m.vertices, m.vertexCount, m.vertexStride, m.channels);
                if (positions) {
                    const fixed = /^Layer (\d+)$/.exec(s.collisionProfile);
                    collisionGeometryOf(app).set(ck, {
                        owner,
                        positions,
                        indices: m.indices,
                        origin: [origin.x, origin.y, origin.z],
                        layer: fixed ? Number(fixed[1]) : layer,
                        friction,
                        restitution: 0,
                    });
                    item.collision = ck;
                }
            }
        }
    }
    private async build(app: App, owner: Entity, batch: Batch, graph: LandscapeSpline): Promise<void> {
        const assets = app.getResource(Assets),
            scope = new AssetScope(),
            meshes = new Map<string, MeshData>(),
            materials = new Map<string, number>();
        const current = () => this.building.get(owner) === batch && !batch.stale;
        try {
            if (assets.assetGraphPending) await assets.assetGraphSettled();
            if (!current()) return;
            // Each acquisition has an owner even if the graph changes while the files arrive.
            await Promise.all(
                batch.meshes.map(async (ref) => {
                    try {
                        const lease = scope.add(await assets.acquireTyped<{ handle: number }>('mesh', ref));
                        const data = await assets.readMeshData(lease.value.handle);
                        if (data) meshes.set(ref, data);
                    } catch (e) {
                        log.warn('terrain', 'Reading spline mesh ' + ref + ' failed', e);
                    }
                }),
            );
            if (!current()) return;
            await Promise.all(
                batch.materials.map(async (ref) => {
                    try {
                        const { handle } = scope.add(await assets.acquireTyped<MaterialResult>('material', ref)).value;
                        if (handle) materials.set(ref, handle);
                    } catch (e) {
                        log.warn('terrain', 'Reading spline material ' + ref + ' failed', e);
                    }
                }),
            );
            if (assets.assetGraphPending) await assets.assetGraphSettled();
            if (!current()) return;
            const missing = [
                ...batch.meshes.filter(ref => !meshes.has(ref)).map(ref => 'mesh:' + ref),
                ...batch.materials.filter(ref => !materials.has(ref)).map(ref => 'material:' + ref),
            ];
            const visible = this.batches.get(owner);
            // Keep the published geometry and collision when an asset reload is incomplete. Leave
            // this request in the watch list so a change to an unavailable asset can retry it.
            if (visible?.key === batch.key && missing.some(ref => !visible.missing?.has(ref))) return;
            if (missing.length > 0) batch.missing = new Set(missing);
            for (const p of graph.points) {
                const src = meshes.get(p.mesh),
                    mesh = src && landscapePointMesh(src, p);
                if (mesh) batch.items.push({ mesh, material: materials.get(p.material) ?? 0 });
            }
            for (const span of landscapeSpans(graph))
                for (const piece of landscapePieces(span, meshes)) {
                    const mesh = deformLandscapeMesh(span, piece);
                    if (mesh) batch.items.push({ mesh, material: materials.get(piece.entry.material) ?? 0, segment: span.segment });
                }
            this.drop(app, owner);
            batch.scope.absorb(scope);
            this.batches.set(owner, batch);
        } catch (e) {
            log.warn('terrain', 'Building landscape spline meshes failed', e);
        } finally {
            scope.releaseAll();
        }
    }
}
