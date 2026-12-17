// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    splatPlugin.ts
 * @brief   The `GaussianSplat` component: a captured person, object or place drawn from a Gaussian splat file.
 *
 * The cloud is one mesh and an unsaved child entity draws it. Splats blend over each other, so they are drawn from the
 * farthest to the nearest: when the view has moved, the child draws the same vertices through triangles put in that order again.
 */
import type { App, Plugin } from '../app/app';
import type { Entity } from '../types';
import { defineComponent, MeshRenderer, RuntimeOnly, Transform, type ComponentDef, type MeshRendererData, type TransformData } from '../ecs/component';
import { defineSystem, Schedule } from '../ecs/system';
import { defineResource } from '../ecs/resource';
import { worldUnitsPerMeter } from '../ecs/worldUnits';
import { Assets } from '../asset/AssetPlugin';
import type { Assets as AssetsApi } from '../asset/Assets';
import type { MaterialShaderSource } from '../asset/loaders/MaterialShaderAssetLoader';
import { Material, MATERIAL_FORMAT_VERSION } from '../render/material';
import { BlendMode } from '../render/blend';
import { holdShaderWarmup } from '../render/shaderWarmup';
import { renderViewpoint } from '../camera/RenderViewpoint';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { q } from '../math/quat';
import { log } from '../util/logger';
import { decodeSplatFile, splatFormatOf } from './splatFormat';
import { buildSplatMesh, SplatSorter, SPLAT_INDICES } from './splatMesh';

/** The fields of the `GaussianSplat` component. @experimental */
export interface GaussianSplatData {
    /** The `.ply`, `.splat` or `.spz` to draw. */
    splat: string;
    /** Turns the cloud upside down (half a turn about x), for a file whose axes are not its format's usual ones. */
    turnOver: boolean;
    /** A scale on every splat's opacity. */
    opacity: number;
    /** A scale on every splat's size. */
    splatScale: number;
}

/**
 * A Gaussian splat capture (3DGS), drawn where the entity is: a person, an object or a place as a cloud of soft, coloured
 * ellipsoids trained from photographs. It shows the light it was captured in and takes none of the scene's.
 *
 * @experimental
 */
export const GaussianSplat: ComponentDef<GaussianSplatData> = /* @__PURE__ */ defineComponent<GaussianSplatData>('GaussianSplat', {
    splat: '', turnOver: false, opacity: 1, splatScale: 1,
}, {
    assetFields: [{ field: 'splat', type: 'splat' }],
    fields: {
        splat: { tooltip: 'The Gaussian splat file to draw: a 3DGS .ply, a .splat or a .spz (versions 1 to 3). Its units are metres.' },
        turnOver: { tooltip: 'Turns the cloud upside down. A .ply or .splat is read with y down, as a camera solve leaves it, and a .spz with y up; tick this for a file that was saved the other way.' },
        opacity: { min: 0, max: 1, step: 0.01, slider: true, tooltip: 'A scale on the opacity of every splat.' },
        splatScale: { min: 0, max: 2, step: 0.01, slider: true, tooltip: 'A scale on the size of every splat. Below 1 the cloud shows as the points it is made of; 1 is as it was captured.' },
    },
});

/** How far the eye must move, as a share of the cloud's size, or turn (the cosine of the angle), before the splats are put in order again. */
export const SPLAT_RESORT_MOVE = 0.002;
export const SPLAT_RESORT_TURN = 0.99999;

interface Built {
    key: string;
    child: Entity;
    /** The mesh of every vertex, in file order, which the drawn one borrows. */
    base: number;
    /** The mesh the child draws: the base's vertices in the last order. */
    drawn: number;
    material: number;
    centres: Float32Array;
    order: Uint32Array;
    radius: number;
    count: number;
    lastEye: [number, number, number] | null;
    lastForward: [number, number, number];
    /** The opacity and size scale last given to the material. */
    look: string;
}

/** Every `GaussianSplat`'s cloud, kept as its file says. @experimental */
export class GaussianSplatRes {
    /** @internal */ readonly built_ = new Map<Entity, Built>();
    /** @internal */ readonly loading_ = new Set<Entity>();
    /** @internal What could not be drawn: the key it was tried at, and why. */ readonly failed_ = new Map<Entity, { key: string; why: string }>();
    /** @internal Bumped when a splat file changes on disk. */ revision_ = 0;
    /** @internal */ stock_ = 0;
    /** @internal */ readonly sorter_ = new SplatSorter();
    /** @internal Sorts done, for tests and the profiler. */ sorts_ = 0;

    /** Why an entity's splats could not be drawn, or null. */
    failure(entity: Entity): string | null { return this.failed_.get(entity)?.why ?? null; }
    /** The entity drawing an entity's splats, or null. */
    drawer(entity: Entity): Entity | null { return this.built_.get(entity)?.child ?? null; }
    /** How many splats an entity's cloud holds. */
    count(entity: Entity): number { return this.built_.get(entity)?.count ?? 0; }
}

/** A stock Splat material. The caller owns it (`Material.release`). @experimental */
export async function createSplatMaterial(assets: AssetsApi): Promise<number> {
    const source = await assets.load<MaterialShaderSource>('material-shader', 'builtin:splat');
    return Material.createFromAsset({
        version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:splat', blendMode: BlendMode.Normal,
        depthTest: true, depthWrite: false, cull: 0, properties: {},
    }, source.compile([]));
}

function letGo(app: App, res: GaussianSplatRes, entity: Entity): void {
    const held = res.built_.get(entity);
    res.built_.delete(entity);
    if (!held) return;
    if (app.world.valid(held.child)) app.world.despawn(held.child);
    const assets = app.hasResource(Assets) ? app.getResource(Assets) : null;
    if (held.drawn !== held.base) assets?.releaseBuiltMesh(held.drawn);
    assets?.releaseBuiltMesh(held.base);
    Material.release(held.material);
}

function applyLook(held: Built, data: GaussianSplatData): void {
    const look = `${data.opacity}|${data.splatScale}`;
    if (look === held.look) return;
    held.look = look;
    Material.setUniform(held.material, 'u_opacity', data.opacity);
    Material.setUniform(held.material, 'u_splatScale', data.splatScale);
}

async function build(app: App, res: GaussianSplatRes, entity: Entity, data: GaussianSplatData, key: string): Promise<void> {
    const assets = app.getResource(Assets);
    const format = splatFormatOf(data.splat);
    if (!format) throw new Error(`${data.splat} is not a splat file: it should end in .ply, .splat or .spz`);
    const cloud = await decodeSplatFile(await assets.fetchBinary(data.splat), format, data.turnOver);
    if (!res.stock_) {
        const made = await createSplatMaterial(assets);
        if (res.stock_) Material.release(made); else res.stock_ = made;
    }
    const world = app.world;
    if (!world.valid(entity) || !world.has(entity, GaussianSplat) || (world.get(entity, GaussianSplat) as GaussianSplatData).splat !== data.splat) return;
    letGo(app, res, entity);
    const built = buildSplatMesh(cloud, worldUnitsPerMeter());
    if (!built) throw new Error(`${data.splat} holds no splats`);
    const base = assets.createMesh(built.mesh);
    if (base === 0) throw new Error(`the engine refused the ${cloud.count} splats of ${data.splat}`);
    const material = Material.createInstance(res.stock_);
    if (material === 0) { assets.releaseBuiltMesh(base); throw new Error('the Splat material could not be made'); }
    const child = world.spawn('Gaussian Splats');
    world.insert(child, RuntimeOnly);
    world.insert(child, Transform, {});
    world.insert(child, MeshRenderer, {
        mesh: base, material, lit: true, opaque: false, cullBackfaces: false, castShadows: false,
        color: { r: 1, g: 1, b: 1, a: 1 },
    } as Partial<MeshRendererData>);
    world.setParent(child, entity);
    const { aabbMin: lo, aabbMax: hi } = built.mesh;
    const held: Built = {
        key, child, base, drawn: base, material, centres: built.centres, order: new Uint32Array(cloud.count * SPLAT_INDICES),
        radius: Math.hypot(hi![0] - lo![0], hi![1] - lo![1], hi![2] - lo![2]) / 2, count: cloud.count,
        lastEye: null, lastForward: [0, 0, 0], look: '',
    };
    applyLook(held, data);
    res.built_.set(entity, held);
}

/** Puts an entity's splats in order for the view, when it has moved far enough since the last order. */
function resort(app: App, res: GaussianSplatRes, entity: Entity, held: Built, assets: AssetsApi): void {
    const view = renderViewpoint(app);
    if (!view || !app.world.has(entity, Transform)) return;
    const t = app.world.get(entity, Transform) as TransformData;
    const at = renderWorldPosition(app.world, entity, t);
    const back = q.conjugate(t.worldRotation);
    const s = t.worldScale;
    const rel = q.rotate(back, { x: view.position.x - at.x, y: view.position.y - at.y, z: view.position.z - at.z });
    const eye: [number, number, number] = [rel.x / (s.x || 1), rel.y / (s.y || 1), rel.z / (s.z || 1)];
    const f = q.rotate(back, view.forward);
    let fx = f.x / (s.x || 1), fy = f.y / (s.y || 1), fz = f.z / (s.z || 1);
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    if (held.lastEye) {
        const moved = Math.hypot(eye[0] - held.lastEye[0], eye[1] - held.lastEye[1], eye[2] - held.lastEye[2]);
        const turned = fx * held.lastForward[0] + fy * held.lastForward[1] + fz * held.lastForward[2];
        if (moved <= held.radius * SPLAT_RESORT_MOVE && turned >= SPLAT_RESORT_TURN) return;
    }
    held.lastEye = eye;
    held.lastForward = [fx, fy, fz];
    // An orthographic view orders by depth alone; a perspective one too, from the eye.
    res.sorter_.sort(held.centres, view.perspective ? eye : [0, 0, 0], [fx, fy, fz], held.order);
    res.sorts_++;
    const drawn = typeof assets.borrowMesh === 'function' ? assets.borrowMesh(held.base, held.order) : 0;
    if (drawn === 0) return;
    const world = app.world;
    if (!world.valid(held.child) || !world.has(held.child, MeshRenderer)) { assets.releaseBuiltMesh(drawn); return; }
    world.insert(held.child, MeshRenderer, { ...(world.get(held.child, MeshRenderer) as MeshRendererData), mesh: drawn });
    if (held.drawn !== held.base) assets.releaseBuiltMesh(held.drawn);
    held.drawn = drawn;
}

/** Keeps every `GaussianSplat` drawn as its file says, in order for the view. @experimental */
export class GaussianSplatPlugin implements Plugin {
    name = 'splat';
    activeWhen = [GaussianSplat];

    build(app: App): void {
        const res = new GaussianSplatRes();
        app.insertResource(GaussianSplatResource, res);
        app.world.onDespawn((entity) => letGo(app, res, entity));
        holdShaderWarmup(app, () => res.loading_.size);
        let listening = false;
        app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
            const world = app.world;
            if (!app.hasResource(Assets)) return;
            const assets = app.getResource(Assets);
            if (!listening) {
                listening = true;
                assets.onSourceChanged?.((changed) => { if (splatFormatOf(changed)) res.revision_++; });
            }
            for (const entity of [...res.built_.keys()]) if (!world.valid(entity) || !world.has(entity, GaussianSplat)) letGo(app, res, entity);
            for (const entity of world.getEntitiesWithComponents([GaussianSplat, Transform])) {
                const data = world.get(entity, GaussianSplat) as GaussianSplatData;
                const key = `${data.splat}#${data.turnOver}#${res.revision_}#${worldUnitsPerMeter()}`;
                if (!data.splat) { letGo(app, res, entity); res.failed_.delete(entity); continue; }
                const held = res.built_.get(entity);
                if (held?.key === key) {
                    applyLook(held, data);
                    resort(app, res, entity, held, assets);
                    continue;
                }
                if (res.loading_.has(entity) || res.failed_.get(entity)?.key === key) continue;
                res.loading_.add(entity);
                void build(app, res, entity, { ...data }, key)
                    .then(() => { res.failed_.delete(entity); })
                    .catch((e) => {
                        res.failed_.set(entity, { key, why: e instanceof Error ? e.message : String(e) });
                        log.error('splat', `the splats ${data.splat} cannot be drawn`, e);
                    })
                    .finally(() => { res.loading_.delete(entity); });
            }
        // It draws what the file says rather than simulating, so it runs in the editor's paused viewport too.
        }, { name: 'GaussianSplatSystem', runWhenPaused: true }));
    }
}

/** The Gaussian splats an app draws. @experimental */
export const GaussianSplatResource = /* @__PURE__ */ defineResource<GaussianSplatRes>(new GaussianSplatRes(), 'GaussianSplats');

export const gaussianSplatPlugin = (): GaussianSplatPlugin => new GaussianSplatPlugin();
