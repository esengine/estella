// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    impostor.ts
 * @brief   Renders impostor atlases with the engine's own cameras, so they show the mesh as the scene lights it.
 * @details A copy on a private layer is shot from a hemi-octahedral grid and removed a frame later. Directions
 *          match ImpostorFrames.hpp; a test on each side holds them.
 */
import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { ComponentMutationReader } from '../ecs/ComponentMutationReader';
import { defineResource } from '../ecs/resource';
import { Camera, MeshRenderer, RuntimeOnly, Transform, getComponent, isBuiltinComponent,
    type AnyComponentDef, type MeshRendererData } from '../ecs/component';
import { ENTITY_CHANGE_NO_COMPONENT } from '../wasm/constants.generated';
import { ClearFlags, ProjectionType } from '../wasm/wasm.generated';
import { linearColorSpace, playModeOnly } from '../ecs/env';
import { Assets } from '../asset/AssetPlugin';
import { engineApi } from '../ecs/bridge/engineApi';
import { RENDER_PASS_DATA, RenderTexture, type RenderTextureHandle } from './renderTexture';
import { setCameraClearColor } from '../camera/cameraClear';
import { deviceGeneration, DeviceStatus, getDeviceStatus } from './renderer';
import { pendingShaders } from './shaderWarmup';
import type { Entity } from '../types';
import type { ImpostorData } from '../ecs/component.generated';

type Vec3 = [number, number, number];

/** Where on the unit square a direction of the upper hemisphere folds to. Below the horizon is taken as on it. @experimental */
export function impostorEncode(d: Vec3): [number, number] {
    const y = Math.max(d[1], 0);
    const s = Math.abs(d[0]) + y + Math.abs(d[2]);
    if (s < 1e-12) return [0.5, 0.5];
    const px = d[0] / s, pz = d[2] / s;
    return [(px + pz) * 0.5 + 0.5, (px - pz) * 0.5 + 0.5];
}

/** The direction a point of the unit square unfolds to. @experimental */
export function impostorDecode(u: number, v: number): Vec3 {
    const qx = u * 2 - 1, qy = v * 2 - 1;
    const px = (qx + qy) * 0.5, pz = (qx - qy) * 0.5;
    const y = Math.max(1 - Math.abs(px) - Math.abs(pz), 0);
    const l = Math.hypot(px, y, pz);
    return [px / l, y / l, pz / l];
}

/** The direction, from the object toward the camera, that frame (i, j) of a `frames`-wide atlas is taken from. @experimental */
export function impostorFrameDirection(i: number, j: number, frames: number): Vec3 {
    const last = Math.max(frames, 2) - 1;
    return impostorDecode(i / last, j / last);
}

/** The up a picture is taken with from `d`: world up laid flat across the view, and -Z straight overhead. @experimental */
export function impostorPictureUp(d: Vec3): Vec3 {
    const up: Vec3 = [-d[0] * d[1], 1 - d[1] * d[1], -d[2] * d[1]];
    const l = Math.hypot(up[0], up[1], up[2]);
    return l < 1e-4 ? [0, 0, -1] : [up[0] / l, up[1] / l, up[2] / l];
}

/** A rotation whose -Z looks along `-back` and whose +Y is `up`: how a camera looking back along `back` is turned. */
export function lookRotation(back: Vec3, up: Vec3): { x: number; y: number; z: number; w: number } {
    const right: Vec3 = [up[1] * back[2] - up[2] * back[1], up[2] * back[0] - up[0] * back[2], up[0] * back[1] - up[1] * back[0]];
    // Columns right, up, back; the trace method.
    const m00 = right[0], m01 = up[0], m02 = back[0];
    const m10 = right[1], m11 = up[1], m12 = back[1];
    const m20 = right[2], m21 = up[2], m22 = back[2];
    const trace = m00 + m11 + m22;
    if (trace > 0) {
        const s = Math.sqrt(trace + 1) * 2;
        return { w: s / 4, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s };
    }
    if (m00 > m11 && m00 > m22) {
        const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
        return { w: (m21 - m12) / s, x: s / 4, y: (m01 + m10) / s, z: (m02 + m20) / s };
    }
    if (m11 > m22) {
        const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
        return { w: (m02 - m20) / s, x: (m01 + m10) / s, y: s / 4, z: (m12 + m21) / s };
    }
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    return { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: s / 4 };
}

/** The sorting layer the pictures are taken on: nothing else is drawn by their cameras, and nothing else is put there. */
export const IMPOSTOR_BAKE_LAYER = 31;
/** Where the copy stands while its pictures are taken: up out of the way of what the scene's cameras look at. */
const BAKE_ORIGIN: Vec3 = [0, 20000, 0];

/** One kind of mesh's pictures: being taken, or taken. */
interface ImpostorKind {
    target: RenderTextureHandle | null;
    frames: number;
    /** While being taken: the cameras and the copy, and the frame they were set up on. */
    cameras: Entity[];
    copy: Entity | null;
    since: number;
    ready: boolean;
}

/** What the plugin has taken, by kind. @experimental */
export class ImpostorAtlases {
    readonly kinds = new Map<string, ImpostorKind>();
    /** The entities handed an atlas, and by which kind. */
    readonly given = new Map<Entity, string>();

    /** How many kinds have their pictures. */
    get ready(): number { let n = 0; for (const k of this.kinds.values()) if (k.ready) n++; return n; }
}

/** @experimental */
export const ImpostorAtlasesRes = defineResource<ImpostorAtlases>(new ImpostorAtlases(), 'ImpostorAtlases');

/** What makes two impostors share pictures: everything that decides how the mesh looks, and how the atlas is cut. */
export function impostorKindKey(mr: MeshRendererData, imp: ImpostorData): string {
    const c = mr.color;
    // Blending changes the stored RGB and back faces can add another layer of coverage.
    return [mr.mesh, mr.material, mr.texture, mr.normalMap, c.r, c.g, c.b, c.a, mr.lit ? 1 : 0,
        mr.opaque ? 1 : 0, mr.cullBackfaces ? 1 : 0, imp.frames, imp.resolution].join('|');
}

// The query owns active membership (including disabled ancestors). Its array
// can stay the same across field edits, so also check both producers of writes.
function atlasInputs(app: App, def: AnyComponentDef, members: readonly Entity[], generation: number) {
    const world = app.world, registry = world.getCppRegistry(), api = engineApi(app);
    if (!isBuiltinComponent(def) || !registry?.componentTypeId || !api?.registry_componentMutationRevision) return;
    const meshType = registry.componentTypeId(MeshRenderer._cppName);
    const impostorType = registry.componentTypeId(def._cppName);
    if (!(meshType >= 0 && impostorType >= 0)) return;
    world.flushEngineStamps();
    const entities = api.registry_componentMutationRevision(registry, ENTITY_CHANGE_NO_COMPONENT, false);
    const meshes = api.registry_componentMutationRevision(registry, meshType, false);
    const impostors = api.registry_componentMutationRevision(registry, impostorType, false);
    if (!(entities >= 0 && meshes >= 0 && impostors >= 0)) return;
    // Revisions share a counter within each producer, never across them.
    const native = Math.max(entities, meshes, impostors);
    const sdk = Math.max(world.mutationRevision(MeshRenderer, 'write'), world.mutationRevision(MeshRenderer, 'topology'),
        world.mutationRevision(def, 'write'), world.mutationRevision(def, 'topology'),
        world.mutationRevision(RuntimeOnly, 'topology'));
    return { registry, members, generation, native, sdk };
}

/** @experimental */
export class ImpostorPlugin implements Plugin {
    name = 'impostor';

    build(app: App): void {
        const state = new ImpostorAtlases();
        app.insertResource(ImpostorAtlasesRes, state);
        const world = app.world;
        let frame = 0;
        // One kind at a time: every copy stands at the same place on the same layer, and two being photographed together would be
        // in each other's pictures. It also spreads the cost of a scene with many kinds over its first frames.
        let busy = false;
        const retryAfter = new Map<string, number>();

        const handOver = (entity: Entity, kind: ImpostorKind | null): void => {
            engineApi(app)?.renderer_setImpostorAtlas?.(entity as number, kind?.target?.textureId ?? 0, kind?.frames ?? 0);
        };

        const startBake = async (key: string, mr: MeshRendererData, imp: ImpostorData): Promise<void> => {
            const kind: ImpostorKind = { target: null, frames: Math.max(2, Math.min(16, Math.round(imp.frames))), cameras: [], copy: null, since: -1, ready: false };
            state.kinds.set(key, kind);
            const defer = (): void => {
                // A failed kind must not monopolize the single bake slot every frame.
                retryAfter.set(key, frame + 60);
                state.kinds.delete(key);
                busy = false;
            };
            const mesh = app.hasResource(Assets) ? await app.getResource(Assets).readMeshData(mr.mesh) : null;
            if (!mesh) return defer();
            if (getDeviceStatus() !== DeviceStatus.Live) { state.kinds.delete(key); busy = false; return; }
            const centre: Vec3 = [(mesh.aabbMin[0] + mesh.aabbMax[0]) / 2, (mesh.aabbMin[1] + mesh.aabbMax[1]) / 2, (mesh.aabbMin[2] + mesh.aabbMax[2]) / 2];
            const radius = Math.hypot(mesh.aabbMax[0] - mesh.aabbMin[0], mesh.aabbMax[1] - mesh.aabbMin[1], mesh.aabbMax[2] - mesh.aabbMin[2]) / 2;
            if (!(radius > 0)) return defer();

            const side = Math.max(128, Math.min(4096, Math.round(imp.resolution)));
            // Keep radiance above 1 until the screen camera tone maps it. RenderTarget
            // falls back to RGBA8 on devices without blendable half-float targets.
            kind.target = RenderTexture.create({
                width: side, height: side, depth: true, filter: 'linear', floatColor: linearColorSpace(),
            });

            // Target zero is the screen. Never send bake cameras there or draw
            // into a target that has no colour attachment to sample.
            if (!kind.target.target || !kind.target.textureId) {
                RenderTexture.release(kind.target);
                return defer();
            }

            // The copy: the mesh as it looks, alone on the bake layer, unturned and at its own size.
            const copy = world.spawn();
            world.insert(copy, RuntimeOnly);
            world.insert(copy, Transform, { position: { x: BAKE_ORIGIN[0], y: BAKE_ORIGIN[1], z: BAKE_ORIGIN[2] } });
            world.insert(copy, MeshRenderer, { ...mr, layer: IMPOSTOR_BAKE_LAYER, enabled: true });
            kind.copy = copy;

            const n = kind.frames;
            const target: Vec3 = [BAKE_ORIGIN[0] + centre[0], BAKE_ORIGIN[1] + centre[1], BAKE_ORIGIN[2] + centre[2]];
            for (let i = 0; i < n; i++) {
                for (let j = 0; j < n; j++) {
                    const d = impostorFrameDirection(i, j, n);
                    const up = impostorPictureUp(d);
                    const cam = world.spawn();
                    world.insert(cam, RuntimeOnly);
                    world.insert(cam, Transform, {
                        position: { x: target[0] + d[0] * radius * 3, y: target[1] + d[1] * radius * 3, z: target[2] + d[2] * radius * 3 },
                        rotation: lookRotation(d, up),
                    });
                    world.insert(cam, Camera, {
                        projectionType: ProjectionType.Orthographic, orthoSize: radius, nearPlane: radius, farPlane: radius * 5,
                        isActive: true, priority: -100000, renderTarget: kind.target.target,
                        // Both normalized viewports and the card's UVs count rows from the bottom.
                        viewport: { x: i / n, y: j / n, z: 1 / n, w: 1 / n },
                        cullingMask: (1 << IMPOSTOR_BAKE_LAYER) >>> 0,
                        // The card samples scene colour. Apply exposure and output encoding only when presenting it.
                        clearFlags: ClearFlags.ColorAndDepth | RENDER_PASS_DATA,
                    });
                    setCameraClearColor(cam, { x: 0, y: 0, z: 0, w: 0 });
                    kind.cameras.push(cam);
                }
            }
            kind.since = frame;
        };

        const finish = (kind: ImpostorKind): void => {
            for (const cam of kind.cameras) { setCameraClearColor(cam, null); if (world.valid(cam)) world.despawn(cam); }
            kind.cameras = [];
            if (kind.copy !== null && world.valid(kind.copy)) world.despawn(kind.copy);
            kind.copy = null;
            kind.ready = true;
            busy = false;
        };

        let settled: ReturnType<typeof atlasInputs>;
        let mutations: ComponentMutationReader | undefined;
        // Subscribe lazily. Static scenes need only the revision check and
        // cores without a journal keep the complete scan on every change.
        const onlyOtherMeshesChanged = (def: AnyComponentDef): boolean => {
            if (!engineApi(app)?.registry_readEntityChanges) return false;
            mutations ??= new ComponentMutationReader(world, [def, MeshRenderer], [RuntimeOnly], []);
            const batch = mutations.read({ refreshWorld: false });
            if (!batch) return false;
            mutations.commit(batch);
            // A missing or incomplete history cannot explain the changed revision.
            if (batch.full || batch.refreshPoses || !batch.entities.size) return false;
            for (const e of batch.entities) {
                // Check both previous owners and potential new ones, including
                // disabled impostors that just became eligible for an atlas.
                if (state.given.has(e) || (world.valid(e) && world.has(e, def))) return false;
            }
            return true;
        };

        const seen = new Set<Entity>();
        const used = new Set<ImpostorKind>();
        app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], () => {
            frame++;
            const def = getComponent('Impostor');
            if (!def) return;
            // Pictures set up two frames ago have been drawn: the cameras go, and the atlas is the kind's. Not while a shader compiles,
            // when the draws it is for are left out or stood in for: the atlas is taken once, so the cameras stay until it is done.
            if (state.kinds.size && getDeviceStatus() !== DeviceStatus.Live) return;
            const generation = state.kinds.size ? deviceGeneration() : 0;
            for (const [key, until] of retryAfter) if (frame >= until) retryAfter.delete(key);
            const members = world.getEntitiesWithComponents([def, MeshRenderer]);
            const inputs = !busy && !retryAfter.size && members.length
                ? atlasInputs(app, def, members, generation) : undefined;
            if (inputs && settled && inputs.registry === settled.registry && members === settled.members
                && generation === settled.generation) {
                if (inputs.native === settled.native && inputs.sdk === settled.sdk) return;
                if (onlyOtherMeshesChanged(def)) {
                    settled = inputs;
                    return;
                }
            } else if (mutations) {
                // Do not retain a journal across rebakes, retries or a new query.
                mutations.dispose();
                mutations = undefined;
            }
            settled = undefined;
            const compiling = busy && pendingShaders(app) > 0;
            for (const kind of state.kinds.values()) {
                if (kind.ready || kind.since < 0) continue;
                // A rebuild keeps the handle but loses the pixels. Give an
                // interrupted bake two fresh frames on the restored device.
                if (kind.target && kind.target._generation !== generation) {
                    kind.since = frame;
                    kind.target._generation = generation;
                }
                if (compiling) kind.since = frame;
                else if (frame - kind.since >= 2) finish(kind);
            }
            seen.clear();
            used.clear();
            for (const e of members) {
                const imp = world.get(e, def) as ImpostorData;
                const mr = world.get(e, MeshRenderer) as MeshRendererData;
                if (!imp.enabled || !mr.enabled || mr.mesh === 0 || world.has(e, RuntimeOnly)) continue;
                const key = impostorKindKey(mr, imp);
                const kind = state.kinds.get(key);
                if (!kind) {
                    if (!busy && !retryAfter.has(key)) { busy = true; void startBake(key, mr, imp); }
                    continue;
                }
                // Drop empty restored atlases through the usual detach/release
                // path. The next pass rebakes one kind at a time.
                if (!kind.ready || kind.target?._generation !== generation) continue;
                // Leave the mesh visible while a replacement atlas is baking.
                seen.add(e);
                used.add(kind);
                if (state.given.get(e) !== key) { handOver(e, kind); state.given.set(e, key); }
            }
            for (const [e] of state.given) {
                if (seen.has(e)) continue;
                // The renderer indexes by raw entity ID, even after despawn.
                handOver(e, null);
                state.given.delete(e);
            }
            // A dropped atlas may need to be baked on the next tick after device recovery.
            if (!busy && !retryAfter.size && used.size === state.kinds.size) settled = inputs;
            // Release only after every old reference has been detached. A pending
            // bake owns its target until finish removes its cameras and copy.
            for (const [key, kind] of state.kinds) {
                if (!kind.ready || used.has(kind)) continue;
                if (kind.target) RenderTexture.release(kind.target);
                state.kinds.delete(key);
            }
        }, { name: 'ImpostorBakeSystem' }), { runIf: playModeOnly });
    }
}

/** @experimental */
export const impostorPlugin: Plugin = new ImpostorPlugin();
