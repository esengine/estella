// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    splatPlugin.ts
 * @brief   The `GaussianSplat` component: a captured person, object or place drawn from a Gaussian splat file.
 *
 * The cloud is one mesh and an unsaved child entity draws it. Splats blend over each other, so they are drawn from the
 * farthest to the nearest: when the view has moved, the child draws the same vertices through triangles put in that order again.
 * Given a `body` (a skinned mesh laid over the same person), every splat takes the joints and weights of the body's skin beside
 * it, and the child draws with the body's joints: the splats are posed by the engine's skinning as the body is.
 */
import type { App, Plugin } from '../app/app';
import { INVALID_ENTITY, isValidEntity, type Entity } from '../types';
import { defineComponent, getComponent, MeshRenderer, RuntimeOnly, Transform, type ComponentDef, type MeshRendererData, type TransformData } from '../ecs/component';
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
import { composeTRS, invertMatrix4, multiplyAffine } from '../math/mat4';
import { log } from '../util/logger';
import { decodeSplatFile, splatFormatOf, type SplatCloud } from './splatFormat';
import { buildSplatMesh, SplatSorter, SPLAT_INDICES } from './splatMesh';
import { bindSplatsToSkin } from './splatBind';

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
    /** A skinned mesh (MeshRenderer and MeshSkin) laid over the capture, whose skin moves the splats; none draws the cloud still. */
    body: Entity;
}

/**
 * A Gaussian splat capture (3DGS), drawn where the entity is: a person, an object or a place as a cloud of soft, coloured
 * ellipsoids trained from photographs. It shows the light it was captured in and takes none of the scene's. With a `body`, it
 * moves as that skinned mesh does.
 *
 * @experimental
 */
export const GaussianSplat: ComponentDef<GaussianSplatData> = /* @__PURE__ */ defineComponent<GaussianSplatData>('GaussianSplat', {
    splat: '', turnOver: false, opacity: 1, splatScale: 1, body: INVALID_ENTITY,
}, {
    assetFields: [{ field: 'splat', type: 'splat' }],
    // Lets a scene's reference to the body resolve on load.
    entityFields: ['body'],
    fields: {
        splat: { tooltip: 'The Gaussian splat file to draw: a 3DGS .ply, a .splat or a .spz (versions 1 to 3). Its units are metres.' },
        turnOver: { tooltip: 'Turns the cloud upside down. A .ply or .splat is read with y down, as a camera solve leaves it, and a .spz with y up; tick this for a file that was saved the other way.' },
        opacity: { min: 0, max: 1, step: 0.01, slider: true, tooltip: 'A scale on the opacity of every splat.' },
        splatScale: { min: 0, max: 2, step: 0.01, slider: true, tooltip: 'A scale on the size of every splat. Below 1 the cloud shows as the points it is made of; 1 is as it was captured.' },
        body: { tooltip: 'A skinned mesh of the same person, placed over the capture in its rest pose: each splat takes the joints and weights of the skin nearest it and moves as the body does. Hide the body\'s own MeshRenderer to see only the splats. None draws the cloud still.' },
    },
});

/** How far the eye must move, as a share of the cloud's size, or turn (the cosine of the angle), before the splats are put in order again. */
export const SPLAT_RESORT_MOVE = 0.002;
export const SPLAT_RESORT_TURN = 0.99999;
/** How long a cloud bound to a body waits, after it was last bound, before it is bound again where the two have moved apart. */
export const SPLAT_REBIND_SECONDS = 0.25;

interface Skinned {
    joints: Entity[];
    /** The joint each splat follows most, for ordering the splats as posed. */
    mainJoint: Uint16Array;
    inverseBind: Float32Array;
    /** The posed centres, in the world, and the bones they were last posed with. */
    posed: Float32Array;
    bones: Float32Array;
    lastBones: Float32Array | null;
}

interface Built {
    key: string;
    /** The file and axes the cloud was read with, so a new binding does not read it again. */
    source: string;
    cloud: SplatCloud;
    builtAt: number;
    child: Entity;
    /** The mesh of every vertex, in file order, which the drawn one borrows. */
    base: number;
    /** The mesh the child draws: the base's vertices in the last order. */
    drawn: number;
    material: number;
    /** The centres in the mesh's own space (the entity's, or the body mesh's when skinned). */
    centres: Float32Array;
    order: Uint32Array;
    radius: number;
    count: number;
    skin: Skinned | null;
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
    /** Whether an entity's splats are bound to its body's skin. */
    skinned(entity: Entity): boolean { return !!this.built_.get(entity)?.skin; }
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

/** An entity's world matrix, column-major, at the place the renderer draws it. */
function worldMatrix(app: App, entity: Entity): number[] {
    const t = app.world.get(entity, Transform) as TransformData;
    return composeTRS(renderWorldPosition(app.world, entity, t), t.worldRotation, t.worldScale);
}

/** The body a GaussianSplat names, if it is one: a mesh and the joints that skin it. */
function bodyOf(app: App, data: GaussianSplatData): { mesh: number; joints: Entity[] } | null {
    const world = app.world;
    if (!isValidEntity(data.body) || !world.valid(data.body)) return null;
    const skinDef = getComponent('MeshSkin');
    if (!world.has(data.body, MeshRenderer) || !world.has(data.body, Transform) || !skinDef || !world.has(data.body, skinDef)) return null;
    const mesh = (world.get(data.body, MeshRenderer) as MeshRendererData).mesh;
    const joints = (world.get(data.body, skinDef) as { joints: Entity[] }).joints;
    return mesh ? { mesh, joints: [...joints] } : null;
}

/** Where the splats sit in the body mesh's own space: its world matrix undone, after the GaussianSplat entity's. */
function bodyPlacement(app: App, entity: Entity, body: Entity): number[] {
    const inverse = invertMatrix4(new Float32Array(worldMatrix(app, body)), new Float64Array(16));
    return multiplyAffine([...inverse], worldMatrix(app, entity));
}

/** What a GaussianSplat is built from; a change to it builds it again. */
function buildKey(app: App, res: GaussianSplatRes, entity: Entity, data: GaussianSplatData): string {
    const own = `${data.splat}#${data.turnOver}#${res.revision_}#${worldUnitsPerMeter()}`;
    if (!isValidEntity(data.body)) return own;
    const body = bodyOf(app, data);
    if (!body) return `${own}#body:${data.body}:none`;
    const place = bodyPlacement(app, entity, data.body).map((v) => Math.round(v * 1e4) / 1e4).join(',');
    return `${own}#body:${data.body}:${body.mesh}:${body.joints.join(',')}:${place}`;
}

async function build(app: App, res: GaussianSplatRes, entity: Entity, data: GaussianSplatData, key: string): Promise<void> {
    const assets = app.getResource(Assets);
    const format = splatFormatOf(data.splat);
    if (!format) throw new Error(`${data.splat} is not a splat file: it should end in .ply, .splat or .spz`);
    const source = `${data.splat}#${data.turnOver}#${res.revision_}`;
    const kept = res.built_.get(entity);
    const cloud = kept?.source === source ? kept.cloud : await decodeSplatFile(await assets.fetchBinary(data.splat), format, data.turnOver);
    if (!res.stock_) {
        const made = await createSplatMaterial(assets);
        if (res.stock_) Material.release(made); else res.stock_ = made;
    }
    const world = app.world;
    let body: { mesh: number; joints: Entity[] } | null = null;
    let bodyMesh = null;
    if (isValidEntity(data.body)) {
        body = bodyOf(app, data);
        if (!body) throw new Error('its body is not a skinned mesh: it needs a MeshRenderer with a mesh and a MeshSkin');
        bodyMesh = await assets.readMeshData(body.mesh);
        if (!bodyMesh) throw new Error('its body\'s mesh cannot be read back to bind the splats to');
    }
    const now = world.valid(entity) && world.has(entity, GaussianSplat) ? world.get(entity, GaussianSplat) as GaussianSplatData : null;
    if (!now || now.splat !== data.splat || now.body !== data.body) return;
    const scale = worldUnitsPerMeter();
    let skin = null, place: number[] | undefined;
    if (body && bodyMesh) {
        if (body.joints.length * 16 !== bodyMesh.inverseBindMatrices?.length) {
            throw new Error(`its body has ${body.joints.length} joints and its mesh's bind pose ${(bodyMesh.inverseBindMatrices?.length ?? 0) / 16}`);
        }
        place = bodyPlacement(app, entity, data.body);
        // The centres in the body's space, to find the skin beside each.
        const plain = buildSplatMesh(cloud, scale, { place });
        if (!plain) throw new Error(`${data.splat} holds no splats`);
        skin = bindSplatsToSkin(plain.centres, bodyMesh);
    }
    const built = buildSplatMesh(cloud, scale, { place, skin: skin ?? undefined });
    if (!built) throw new Error(`${data.splat} holds no splats`);
    letGo(app, res, entity);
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
    let skinned: Skinned | null = null;
    if (skin && body) {
        // Posed in each draw's vertex stage, where the Splat shader reads the blend of bones (es_vertexToWorld); the skin cache
        // would hand it the posed vertices with no bones to carry the covariance through.
        world.insert(child, getComponent('MeshSkin')!, { joints: body.joints, skinCache: 1 });
        const mainJoint = new Uint16Array(cloud.count);
        for (let i = 0; i < cloud.count; i++) mainJoint[i] = skin.joints[i * 4]!;
        skinned = {
            joints: body.joints, mainJoint, inverseBind: skin.inverseBindMatrices,
            posed: new Float32Array(cloud.count * 3), bones: new Float32Array(body.joints.length * 16), lastBones: null,
        };
    }
    world.setParent(child, entity);
    const { aabbMin: lo, aabbMax: hi } = built.mesh;
    const held: Built = {
        key, source, cloud, builtAt: performance.now(), child, base, drawn: base, material, centres: built.centres,
        order: new Uint32Array(cloud.count * SPLAT_INDICES), radius: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2,
        count: cloud.count, skin: skinned, lastEye: null, lastForward: [0, 0, 0], look: '',
    };
    applyLook(held, data);
    res.built_.set(entity, held);
}

/** The bones of a skinned cloud now (joint world times bind), into `skin.bones`; false if a joint is gone. */
function poseBones(app: App, skin: Skinned): boolean {
    const world = app.world;
    for (let j = 0; j < skin.joints.length; j++) {
        const joint = skin.joints[j]!;
        if (!world.valid(joint) || !world.has(joint, Transform)) return false;
        const m = worldMatrix(app, joint);
        const ib = skin.inverseBind.subarray(j * 16, j * 16 + 16);
        for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
            skin.bones[j * 16 + c * 4 + r] = m[r]! * ib[c * 4]! + m[4 + r]! * ib[c * 4 + 1]! + m[8 + r]! * ib[c * 4 + 2]! + m[12 + r]! * ib[c * 4 + 3]!;
        }
    }
    return true;
}

/** Puts an entity's splats in order for the view, when it (or, for a skinned cloud, the pose) has moved since the last order. */
function resort(app: App, res: GaussianSplatRes, entity: Entity, held: Built, assets: AssetsApi): void {
    const view = renderViewpoint(app);
    if (!view || !app.world.has(entity, Transform)) return;
    let eye: [number, number, number], forward: [number, number, number], centres: Float32Array, posed = false;
    const skin = held.skin;
    if (skin) {
        // Ordered in the world, at the place each splat is posed: by the joint it follows most, which is near enough to order by.
        if (!poseBones(app, skin)) return;
        posed = !skin.lastBones || skin.bones.some((v, i) => Math.abs(v - skin.lastBones![i]!) > 1e-6 * (1 + Math.abs(v)));
        eye = [view.position.x, view.position.y, view.position.z];
        forward = [view.forward.x, view.forward.y, view.forward.z];
        centres = skin.posed;
    } else {
        const m = worldMatrix(app, entity);
        const inverse = invertMatrix4(new Float32Array(m), new Float64Array(16));
        const p = view.position, f = view.forward;
        eye = [inverse[0]! * p.x + inverse[4]! * p.y + inverse[8]! * p.z + inverse[12]!,
            inverse[1]! * p.x + inverse[5]! * p.y + inverse[9]! * p.z + inverse[13]!,
            inverse[2]! * p.x + inverse[6]! * p.y + inverse[10]! * p.z + inverse[14]!];
        const fx = inverse[0]! * f.x + inverse[4]! * f.y + inverse[8]! * f.z;
        const fy = inverse[1]! * f.x + inverse[5]! * f.y + inverse[9]! * f.z;
        const fz = inverse[2]! * f.x + inverse[6]! * f.y + inverse[10]! * f.z;
        const fl = Math.hypot(fx, fy, fz) || 1;
        forward = [fx / fl, fy / fl, fz / fl];
        centres = held.centres;
    }
    if (held.lastEye && !posed) {
        const moved = Math.hypot(eye[0] - held.lastEye[0], eye[1] - held.lastEye[1], eye[2] - held.lastEye[2]);
        const turned = forward[0] * held.lastForward[0] + forward[1] * held.lastForward[1] + forward[2] * held.lastForward[2];
        if (moved <= held.radius * SPLAT_RESORT_MOVE && turned >= SPLAT_RESORT_TURN) return;
    }
    held.lastEye = eye;
    held.lastForward = forward;
    if (skin) {
        const b = skin.bones, c = held.centres, out = skin.posed;
        for (let i = 0; i < held.count; i++) {
            const o = skin.mainJoint[i]! * 16, x = c[i * 3]!, y = c[i * 3 + 1]!, z = c[i * 3 + 2]!;
            out[i * 3] = b[o]! * x + b[o + 4]! * y + b[o + 8]! * z + b[o + 12]!;
            out[i * 3 + 1] = b[o + 1]! * x + b[o + 5]! * y + b[o + 9]! * z + b[o + 13]!;
            out[i * 3 + 2] = b[o + 2]! * x + b[o + 6]! * y + b[o + 10]! * z + b[o + 14]!;
        }
        skin.lastBones = skin.bones.slice();
    }
    // An orthographic view orders by depth alone; a perspective one too, from the eye.
    res.sorter_.sort(centres, view.perspective ? eye : [0, 0, 0], forward, held.order);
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
                if (!data.splat) { letGo(app, res, entity); res.failed_.delete(entity); continue; }
                const key = buildKey(app, res, entity, data);
                const held = res.built_.get(entity);
                // A cloud moved against its body is bound again, but not on every frame of a drag.
                const settled = !held || held.key.split('#body:')[0] !== key.split('#body:')[0]
                    || performance.now() - held.builtAt >= SPLAT_REBIND_SECONDS * 1000;
                if (held && (held.key === key || !settled)) {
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
