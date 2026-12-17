// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    farProxy.ts
 * @brief   What a cell's far proxy is made from, and where it ships.
 *
 * A far proxy stands in for a non-resident cell: its static opaque meshes merged per draw state and simplified where
 * the host can. Everything but mesh reading and the simplifier lives here, so a build and Play assemble the same
 * proxy.
 */

import { expandScenePrefabSources, migrateSceneData, parseSceneFormatVersion, SCENE_FORMAT_VERSION,
    type PrefabAssetResolver, type SceneData, type SceneEntityData } from '../scene/scene';
import { createPrefabSourceReader } from '../prefab/source';
import { needsComponentUpgrade } from '../scene/legacyComponents';
import { composeTRS, IDENTITY, multiplyAffine } from '../math/mat4';
import { MeshChannel, MeshChannelType, meshTriangleCount, type MeshData } from '../asset/meshFormat';
import { channelSignature, mergeMeshes, planStaticBatches, staticBatchKey, type StaticBatchState } from '../render/staticBatch';
import { builtinMeshTemplate } from '../asset/builtinMeshes';
import { worldFileStem, type CutWorld } from './cutWorld';
import { streamedWorldData } from './partitionWorld';
import type { WorldCell } from './cells';

/** From the world's `StreamedWorld`. @experimental */
export interface FarProxySettings {
    /** Non-resident cells whose box is within this distance of a source show their proxy. */
    farDistance: number;
    /** Target share of triangles kept, in (0, 1]; the error limit can keep more. */
    ratio: number;
    /** Max world-unit distance a simplified surface may move from the original. */
    maxWorldError: number;
}

/** @experimental */
export interface FarProxySurface {
    /** Entity id in the cell document. */
    entity: number;
    /** `builtin:*`, a path, or `@uuid:`. */
    mesh: string;
    /** Column-major, with the whole parent chain composed. */
    world: number[];
    /** MeshRenderer data as the document writes it (asset references are strings). */
    renderer: Record<string, unknown>;
}

/** @experimental */
export type FarProxySkip = 'disabled' | 'blended' | 'moves' | 'skinned' | 'morph' | 'billboard' | 'no-mesh' | 'excluded';

type Vec3 = { x: number; y: number; z: number };
type Quat = Vec3 & { w: number };

/** @experimental */
export function farProxyPath(cellName: string): string {
    return `${worldFileStem(cellName)}.far.json`;
}

/** @experimental */
export function farProxyMeshPath(cellName: string, index: number): string {
    return `${worldFileStem(cellName)}.far.${index}.esmesh`;
}

/** @experimental */
export function farProxySceneName(cellName: string): string {
    return `${cellName}#far`;
}

function componentOf(entity: SceneEntityData, type: string): Record<string, unknown> | null {
    const found = entity.components?.find((c) => c.type === type);
    return found ? (found.data ?? {}) as Record<string, unknown> : null;
}

function finite(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Null when `StreamedWorld.farProxies` is off. @experimental */
export function farProxySettings(scene: SceneData, cut?: CutWorld): FarProxySettings | null {
    const declaration = cut?.streamedWorld ?? streamedWorldData(scene);
    if (declaration?.farProxies !== true) return null;
    return {
        farDistance: Math.max(0, finite(declaration.farDistance, 8000)),
        ratio: Math.min(1, Math.max(0.001, finite(declaration.proxyRatio, 0.01))),
        maxWorldError: Math.max(0, finite(declaration.proxyError, 1)),
    };
}

function localMatrix(transform: Record<string, unknown>): number[] {
    const p = (transform.position ?? {}) as Partial<Vec3>;
    const q = (transform.rotation ?? {}) as Partial<Quat>;
    const s = (transform.scale ?? {}) as Partial<Vec3>;
    return composeTRS(
        { x: finite(p.x, 0), y: finite(p.y, 0), z: finite(p.z, 0) },
        { x: finite(q.x, 0), y: finite(q.y, 0), z: finite(q.z, 0), w: finite(q.w, 1) },
        { x: finite(s.x, 1), y: finite(s.y, 1), z: finite(s.z, 1) },
    );
}

/** A character, a non-static body, or an animated rig. */
function moves(entity: SceneEntityData): boolean {
    if (componentOf(entity, 'CharacterController2D') || componentOf(entity, 'CharacterController3D')
        || componentOf(entity, 'Animator')) return true;
    for (const type of ['RigidBody3D', 'RigidBody2D']) {
        const body = componentOf(entity, type);
        // An unset bodyType is the component default, dynamic.
        if (body && finite(body.bodyType, 2) !== 0) return true;
    }
    return false;
}

interface ProxyHierarchy {
    disabled: boolean;
    excluded: boolean;
    moving: boolean;
    matrix?: number[];
}

/** Memoized inherited state per entity, walking ancestors without recursion. */
function proxyHierarchy(entities: readonly SceneEntityData[], scene: string): (id: number) => ProxyHierarchy {
    const byId = new Map<number, SceneEntityData>();
    // The loader does not spawn invisible rows; their children's parent chain stops here.
    for (const entity of entities) if (entity.visible !== false) byId.set(entity.id, entity);
    const memo = new Map<number, ProxyHierarchy>();
    return (id: number) => {
        const path: SceneEntityData[] = [];
        const seen = new Set<number>();
        let inherited: ProxyHierarchy | undefined;
        for (let row = byId.get(id); row; row = row.parent == null ? undefined : byId.get(row.parent)) {
            inherited = memo.get(row.id);
            if (inherited) break;
            if (seen.has(row.id)) throw new Error(`Scene "${scene}" has a parent cycle at entity ${row.id}`);
            seen.add(row.id);
            path.push(row);
        }
        for (let i = path.length - 1; i >= 0; i--) {
            const row = path[i]!;
            const disabled = inherited?.disabled || componentOf(row, 'Disabled') !== null;
            const excluded = inherited?.excluded || componentOf(row, 'ExcludeFromFarProxy') !== null;
            const moving = inherited?.moving || moves(row);
            let matrix: number[] | undefined;
            if (!disabled && !excluded && !moving) {
                matrix = inherited?.matrix;
                const transform = componentOf(row, 'Transform');
                if (transform) {
                    const local = localMatrix(transform);
                    matrix = matrix ? multiplyAffine(matrix, local) : local;
                }
            }
            inherited = { disabled, excluded, moving, matrix };
            memo.set(row.id, inherited);
        }
        return inherited!;
    };
}

/**
 * Expands prefab instances first. A surface qualifies when enabled, opaque, with a static mesh reference, and
 * neither it nor an ancestor moves or carries `ExcludeFromFarProxy`. Skinning, morphs and billboards are left out.
 *
 * @experimental
 */
export async function farProxySurfaces(
    cell: SceneData, loadPrefab: PrefabAssetResolver,
): Promise<{ surfaces: FarProxySurface[]; skipped: Array<{ entity: number; reason: FarProxySkip }> }> {
    return createFarProxySurfaceReader(loadPrefab)(cell);
}

/** Reads cells from one prefab snapshot. `onPrefabRef` reports each prefab dependency attempted. @experimental */
export function createFarProxySurfaceReader(loadPrefab: PrefabAssetResolver):
    (cell: SceneData, onPrefabRef?: (ref: string) => void) => ReturnType<typeof farProxySurfaces> {
    return createSurfaceScanner(loadPrefab).readSurfaces;
}

function createSurfaceScanner(loadPrefab: PrefabAssetResolver) {
    const { readSource } = createPrefabSourceReader(loadPrefab);
    return {
        readSurfaces: (cell: SceneData, onPrefabRef?: (ref: string) => void) =>
            collectFarProxySurfaces(cell, onPrefabRef ? ref => readSource(ref, onPrefabRef) : readSource),
        hasSurface: async (cell: SceneData) => (await collectFarProxySurfaces(cell, readSource, true)).surfaces.length > 0,
    };
}

async function collectFarProxySurfaces(
    cell: SceneData, readSource: ReturnType<typeof createPrefabSourceReader>['readSource'], stopAfterFirst = false,
) {
    // Documents may omit empty edit lists; the expansion needs all three.
    const entries = (cell.entities ?? []).map((entry) => {
        const instance = entry as unknown as { prefab?: unknown; overrides?: unknown[]; added?: unknown[]; removed?: unknown[] };
        return typeof instance.prefab === 'string'
            ? { ...instance, overrides: instance.overrides ?? [], added: instance.added ?? [], removed: instance.removed ?? [] }
            : entry;
    }) as SceneData['entities'];
    const expanded = await expandScenePrefabSources({ ...cell, entities: entries }, readSource, { expandVirtual: true });
    const normalized = parseSceneFormatVersion(expanded.version) > SCENE_FORMAT_VERSION
        || expanded.entities.some(needsComponentUpgrade) ? migrateSceneData(expanded).data : expanded;
    const hierarchyOf = proxyHierarchy(normalized.entities, cell.name);

    const surfaces: FarProxySurface[] = [];
    const skipped: Array<{ entity: number; reason: FarProxySkip }> = [];
    for (const entity of normalized.entities) {
        const renderer = componentOf(entity, 'MeshRenderer');
        if (!renderer) continue;
        const skip = (reason: FarProxySkip): void => { skipped.push({ entity: entity.id, reason }); };
        if (renderer.enabled === false || entity.visible === false) { skip('disabled'); continue; }
        if (renderer.opaque !== true) { skip('blended'); continue; }
        if (typeof renderer.mesh !== 'string' || renderer.mesh === '') { skip('no-mesh'); continue; }
        if (componentOf(entity, 'MeshSkin')) { skip('skinned'); continue; }
        if (componentOf(entity, 'MeshMorph')) { skip('morph'); continue; }
        const billboard = componentOf(entity, 'Billboard');
        if (billboard && billboard.enabled !== false) { skip('billboard'); continue; }
        const { disabled, excluded, moving, matrix } = hierarchyOf(entity.id);
        if (disabled) { skip('disabled'); continue; }
        if (excluded) { skip('excluded'); continue; }
        if (moving) { skip('moves'); continue; }
        surfaces.push({ entity: entity.id, mesh: renderer.mesh, world: matrix?.slice() ?? Array.from(IDENTITY), renderer: { ...renderer } });
        if (stopAfterFirst) break;
    }
    return { surfaces, skipped };
}

/** @experimental */
export interface FarProxyPart {
    entity: number;
    mesh: MeshData;
    world: ArrayLike<number>;
    state: StaticBatchState;
}

/** Surfaces sharing one draw state, merged into one mesh local to the proxy's origin. @experimental */
export interface FarProxyGroup {
    sources: number[];
    state: StaticBatchState;
    mesh: MeshData;
}

/**
 * A group past `maxVertices` splits; a single surface larger than that stays a group of its own.
 *
 * @experimental
 */
export function groupFarProxy(parts: readonly FarProxyPart[], origin: readonly [number, number, number],
                              maxVertices = 262144): FarProxyGroup[] {
    const byEntity = new Map<number, FarProxyPart>();
    for (const part of parts) byEntity.set(part.entity, part);
    const plan = planStaticBatches(parts.map((part) => ({
        entity: part.entity, key: staticBatchKey(part.state, channelSignature(part.mesh.channels, part.mesh.vertexStride)),
        center: [0, 0, 0] as [number, number, number], vertices: part.mesh.vertexCount,
    })), { cellSize: 1, maxVertices });
    const groups = [...plan.batches.map((batch) => batch.entities), ...plan.alone.map((entity) => [entity])]
        .sort((a, b) => a[0]! - b[0]!);
    return groups.map((ids) => {
        const members = ids.map((entity) => byEntity.get(entity)!);
        const mesh = mergeMeshes(members.map((part) => {
            const world = Array.from(part.world);
            for (let axis = 0; axis < 3; axis++) world[12 + axis]! -= origin[axis]!;
            return { mesh: part.mesh, world };
        }));
        return { sources: ids, state: structuredClone(members[0]!.state), mesh };
    });
}

/** @experimental */
export interface FarProxyHost {
    loadPrefab: PrefabAssetResolver;
    /** For non-builtin references; null when unreadable. */
    readMesh(ref: string): Promise<MeshData | null>;
    /** Refs with the same source key share a read and validation within one build. */
    meshSourceKey?(ref: string): string;
    /** Aliases for one material or texture record share a draw state. Distinct records need distinct keys. */
    drawAssetKey?(ref: string): string;
    /** Without it the merged mesh ships unsimplified. */
    simplify?(mesh: MeshData, ratio: number, maxWorldError: number): Promise<MeshData>;
}

/** @experimental */
export interface AssembledFarProxy {
    cell: string;
    path: string;
    document: SceneData;
    meshes: Array<{ path: string; mesh: MeshData }>;
    surfaces: number;
    trianglesBefore: number;
    trianglesAfter: number;
    /** Surfaces whose mesh reference could not be read. */
    unread: number;
}

/** Repacks vertices without the channel; returns `mesh` itself when it has none. */
function withoutChannel(mesh: MeshData, semantic: number): MeshData {
    const sorted = [...mesh.channels].sort((a, b) => a.offset - b.offset);
    if (!sorted.some((c) => c.semantic === semantic)) return mesh;
    const sizes = sorted.map((c, i) => (sorted[i + 1]?.offset ?? mesh.vertexStride) - c.offset);
    const kept = sorted.map((c, i) => ({ c, size: sizes[i]! })).filter(({ c }) => c.semantic !== semantic);
    let stride = 0;
    const placed = kept.map(({ c, size }) => { const at = stride; stride += size; return { from: c.offset, at, size, channel: { ...c, offset: at } }; });
    const vertices = new Uint8Array(mesh.vertexCount * stride);
    for (let v = 0; v < mesh.vertexCount; v++) {
        const source = v * mesh.vertexStride, target = v * stride;
        for (const p of placed) vertices.set(mesh.vertices.subarray(source + p.from, source + p.from + p.size), target + p.at);
    }
    return { ...mesh, channels: placed.map((p) => p.channel), vertexStride: stride, vertices };
}

/** Multiplies `tint` into the vertex colours; null for a white tint or without a four-byte colour channel. */
function tintVertices(mesh: MeshData, tint: Colour): MeshData | null {
    if (tint.r === 1 && tint.g === 1 && tint.b === 1 && tint.a === 1) return null;
    const colour = mesh.channels.find((c) => c.semantic === MeshChannel.Color);
    if (!colour || colour.type !== MeshChannelType.UNorm8 || colour.components !== 4) return null;
    const vertices = mesh.vertices.slice();
    const k = [tint.r, tint.g, tint.b, tint.a];
    for (let v = 0; v < mesh.vertexCount; v++) {
        const at = v * mesh.vertexStride + colour.offset;
        for (let c = 0; c < 4; c++) vertices[at + c] = Math.max(0, Math.min(255, Math.round(vertices[at + c]! * k[c]!)));
    }
    return { ...mesh, vertices };
}

/** Interns a document's asset references to the integers a draw-state key compares. */
function refTable(host: FarProxyHost): (value: unknown) => number {
    const refs = new Map<string, number>();
    const ids = host.drawAssetKey ? new Map<string, number>() : refs;
    return (value) => {
        if (typeof value !== 'string' || value === '') return 0;
        const known = refs.get(value);
        if (known !== undefined) return known;
        const key = host.drawAssetKey?.(value) ?? value;
        let id = ids.get(key);
        if (id === undefined) { id = ids.size + 1; ids.set(key, id); }
        if (refs !== ids) refs.set(value, id);
        return id;
    };
}

type Colour = { r: number; g: number; b: number; a: number };

/** Reads each mesh source once, even when named through several aliases. */
function meshCache(host: FarProxyHost, retryRejectedReads: boolean): (reference: string) => Promise<MeshData | null> {
    const meshes = new Map<string, Promise<MeshData | null>>();
    const sourceKeys = host.meshSourceKey ? new Map<string, string>() : undefined;
    return (reference) => {
        const builtin = reference.startsWith('builtin:');
        let key = reference;
        if (!builtin && sourceKeys) {
            const cached = sourceKeys.get(reference);
            if (cached !== undefined) key = cached;
            else {
                key = host.meshSourceKey!(reference);
                sourceKeys.set(reference, key);
            }
        }
        let pending = meshes.get(key);
        if (!pending) {
            const read = builtin
                ? Promise.resolve(builtinMeshTemplate(reference)?.build() ?? null)
                : host.readMesh(reference);
            // Validate while the indices are still local to this mesh, once per source.
            pending = read.then(mesh => meshTriangleCount(mesh) > 0 ? mesh : null,
                error => {
                    if (!retryRejectedReads) return null;
                    meshes.delete(key);
                    throw error;
                });
            meshes.set(key, pending);
        }
        return pending;
    };
}

/** One source snapshot for every cell in a build, including the deferred manifest pass. */
function proxySources(host: FarProxyHost, retryRejectedReads = false) {
    return { ...createSurfaceScanner(host.loadPrefab), readMesh: meshCache(host, retryRejectedReads) };
}

/** Null when the cell has no qualifying surface. */
async function assembleCell(
    cell: WorldCell, document: SceneData, plane: 'xz' | 'xy', settings: FarProxySettings, host: FarProxyHost,
    sources: ReturnType<typeof proxySources>,
): Promise<AssembledFarProxy | null> {
    const { surfaces } = await sources.readSurfaces(document);
    const intern = refTable(host);
    const parts: FarProxyPart[] = [];
    const renderers = new Map<number, Record<string, unknown>>();
    let unread = 0;
    for (const surface of surfaces) {
        const mesh = await sources.readMesh(surface.mesh);
        if (!mesh) { unread++; continue; }
        const r = surface.renderer;
        renderers.set(surface.entity, r);
        // Bake the tint into vertex colours so surfaces differing only in tint share one draw.
        const tint = (r.color ?? { r: 1, g: 1, b: 1, a: 1 }) as Colour;
        const tinted = tintVertices(mesh, tint);
        parts.push({
            entity: surface.entity, mesh: tinted ?? mesh, world: surface.world,
            state: {
                material: intern(r.material), texture: intern(r.texture), normalMap: intern(r.normalMap),
                color: tinted ? { r: 1, g: 1, b: 1, a: 1 } : tint,
                layer: typeof r.layer === 'number' ? r.layer : 0,
                cullBackfaces: r.cullBackfaces === true, lit: r.lit === true, castShadows: r.castShadows !== false,
                parallax: (r.parallax ?? { x: 1, y: 1 }) as { x: number; y: number }, group: '',
            },
        });
    }
    if (parts.length === 0) return null;
    const centre = [(cell.minX + cell.maxX) / 2, (cell.minZ + cell.maxZ) / 2] as const;
    const origin: [number, number, number] = plane === 'xy' ? [centre[0], centre[1], 0] : [centre[0], 0, centre[1]];
    const proxy: AssembledFarProxy = {
        cell: cell.name, path: farProxyPath(cell.name),
        document: { version: document.version, name: farProxySceneName(cell.name), entities: [] },
        meshes: [], surfaces: parts.length, trianglesBefore: 0, trianglesAfter: 0, unread,
    };
    for (const [i, group] of groupFarProxy(parts, origin).entries()) {
        // A second UV set is a lightmap's, which no shader reads; it costs bytes and holds seams the simplifier keeps.
        const merged = withoutChannel(group.mesh, MeshChannel.TexCoord1);
        const trianglesBefore = merged.indices.length / 3;
        const reduced = host.simplify ? await host.simplify(merged, settings.ratio, settings.maxWorldError) : merged;
        const trianglesReduced = host.simplify ? meshTriangleCount(reduced) : trianglesBefore;
        const mesh = trianglesReduced > 0 ? reduced : merged;
        const meshPath = farProxyMeshPath(cell.name, i);
        proxy.meshes.push({ path: meshPath, mesh });
        proxy.trianglesBefore += trianglesBefore;
        proxy.trianglesAfter += trianglesReduced || trianglesBefore;
        // The first source's renderer supplies the group's material, textures and switches.
        proxy.document.entities.push({
            id: i + 1, name: 'Far proxy ' + i, parent: null, children: [], visible: true,
            components: [
                { type: 'Transform', data: { position: { x: origin[0], y: origin[1], z: origin[2] } } },
                // The group's colour, so a tint baked into vertices is not applied twice.
                { type: 'MeshRenderer', data: { ...renderers.get(group.sources[0]!)!, color: group.state.color, mesh: meshPath, enabled: true } },
            ],
        });
    }
    return proxy;
}

/**
 * Builds every cell's proxy and records it on the manifest; cells without qualifying surfaces get none.
 *
 * @experimental
 */
export async function assembleFarProxies(
    cut: CutWorld, settings: FarProxySettings, host: FarProxyHost,
): Promise<AssembledFarProxy[]> {
    const out: AssembledFarProxy[] = [];
    const sources = proxySources(host);
    for (const cell of cut.manifest.cells) {
        const document = cut.documents.get(cell.name);
        if (!document) continue;
        const proxy = await assembleCell(cell, document, cut.manifest.plane ?? 'xz', settings, host, sources);
        if (!proxy) continue;
        cell.proxy = proxy.path;
        out.push(proxy);
    }
    if (out.length > 0) cut.manifest.farDistance = settings.farDistance;
    return out;
}

/** Builds cells on demand, sharing mesh reads; leaves the manifest untouched. @experimental */
export function createFarProxyBuilder(
    cut: CutWorld, settings: FarProxySettings, host: FarProxyHost,
): (cellName: string) => Promise<AssembledFarProxy | null> {
    const cells = new Map(cut.manifest.cells.map(cell => [cell.name, cell]));
    return buildFarProxyCells(cut, settings, host, cells, proxySources(host));
}

function buildFarProxyCells(
    cut: CutWorld, settings: FarProxySettings, host: FarProxyHost, cells: ReadonlyMap<string, WorldCell>,
    sources: ReturnType<typeof proxySources>,
): (cellName: string) => Promise<AssembledFarProxy | null> {
    const made = new Map<string, Promise<AssembledFarProxy | null>>();
    return (cellName) => {
        const cell = cells.get(cellName);
        const document = cut.documents.get(cellName);
        if (!cell || !document) return Promise.resolve(null);
        let pending = made.get(cellName);
        if (!pending) {
            pending = assembleCell(cell, document, cut.manifest.plane ?? 'xz', settings, host, sources).catch(error => {
                made.delete(cellName);
                throw error;
            });
            made.set(cellName, pending);
        }
        return pending;
    };
}

/**
 * Records proxies on the manifest now but builds each on first request, for hosts that cannot wait (Play). A cell
 * with only missing or empty meshes gets an empty proxy. A rejected mesh read fails that build so a later request
 * retries.
 *
 * @experimental
 */
export async function deferFarProxies(
    cut: CutWorld, settings: FarProxySettings, host: FarProxyHost,
): Promise<(cellName: string) => Promise<AssembledFarProxy | null>> {
    const named = new Map<string, WorldCell>();
    const sources = proxySources(host, true);
    for (const cell of cut.manifest.cells) {
        const document = cut.documents.get(cell.name);
        if (!document || !(await sources.hasSurface(document))) continue;
        cell.proxy = farProxyPath(cell.name);
        named.set(cell.name, cell);
    }
    if (named.size > 0) cut.manifest.farDistance = settings.farDistance;
    return buildFarProxyCells(cut, settings, host, named, sources);
}
