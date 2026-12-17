// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cutWorld.ts
 * @brief   Cuts an authored world; the single entry for both the cook and Play.
 *
 * The cook writes the result to files and Play keeps it in memory; partition, manifest, names and paths are
 * identical, so the editor and the package cannot disagree about a world.
 */

import {
    hasDirectStreamedWorldDeclaration, partitionWorld, preparePrefabProjection, streamedWorldDeclaration,
    type PartitionOptions, type PrefabRoot,
} from './partitionWorld';
import type { WorldCell, WorldManifest } from './cells';
import type { SceneData } from '../scene/scene';
import { upgradedComponentRecords } from '../scene/legacyComponents';
import { preparePrefabBindings } from '../prefab/flatten';
import { createPrefabSourceReader } from '../prefab/source';
import type { PrefabEntityData } from '../prefab/types';
import { cloneComponentData } from '../prefab/clone';
import { RuntimeConfig } from '../defaults';
import { runWithConcurrency } from '../util/runWithConcurrency';

/** Package-relative. */
export const WORLD_DIR = 'world';

/** Shared by a world's documents and meshes. The `~` marker is escaped too, so names stay distinct. */
export function worldFileStem(name: string): string {
    const stem = name.replace(/[^\p{L}\p{N}_.-]/gu, char => `~${char.codePointAt(0)!.toString(16)}~`);
    return `${WORLD_DIR}/${stem}`;
}

/**
 * Play never fetches this path but still records it, so both hosts' manifests stay identical.
 */
export function cellDocumentPath(cellName: string): string {
    return `${worldFileStem(cellName)}.json`;
}

export function worldManifestPath(sceneName: string): string {
    return `${worldFileStem(sceneName)}.world.json`;
}

/** @experimental */
export interface CutWorld {
    /** Byte-identical on both hosts. */
    manifest: WorldManifest;
    /** The entry scene as it now boots: everything residency never removes. */
    persistent: SceneData;
    /** Cell name to document, for a host delivering cells from memory. */
    documents: Map<string, SceneData>;
    /**
     * Non-empty means refuse, in a build and in Play alike (what the editor runs, the author ships). A hard
     * reference across a residency boundary is one: it dangles once the player walks away.
     */
    errors: readonly string[];
    warnings: readonly string[];
    /** The effective declaration, including prefab inheritance and instance overrides. */
    streamedWorld?: Readonly<Record<string, unknown>>;
}

/** Null when `scene` does not declare a streamed world. */
export function cutWorld(
    scene: SceneData, sceneName: string, options: PartitionOptions,
): CutWorld | null {
    const partition = partitionWorld(scene, sceneName, options);
    if (partition === null) return null;

    const cells: WorldCell[] = partition.cells.map((cell) => ({
        name: cell.name,
        path: cellDocumentPath(cell.name),
        x: cell.x, z: cell.z,
        minX: cell.minX, minZ: cell.minZ, maxX: cell.maxX, maxZ: cell.maxZ,
        entityCount: cell.entityCount,
        rootCount: cell.rootCount,
    }));
    const documents = new Map<string, SceneData>();
    for (const cell of partition.cells) documents.set(cell.name, cell.data);

    return {
        manifest: {
            version: 1,
            scene: sceneName,
            cellSize: partition.cellSize,
            ...(partition.plane === 'xy' ? { plane: 'xy' as const } : {}),
            persistentRefs: partition.persistentRefs,
            cells,
        },
        persistent: partition.persistent,
        documents,
        errors: partition.errors,
        warnings: partition.warnings,
        streamedWorld: partition.streamedWorld,
    };
}

/** The parts of a `.esprefab` needed for the root's placement. */
interface PrefabDocument {
    rootEntityId?: string;
    basePrefab?: string;
    overrides?: unknown[];
    entities?: Array<Pick<PrefabEntityData, 'prefabEntityId'> & Partial<Pick<PrefabEntityData, 'components' | 'nestedPrefab'>>>;
}

/** Null if the document has no root. */
export function prefabRootOf(document: unknown): PrefabRoot | null {
    const root = authoredPrefabRoot(document as PrefabDocument | null);
    if (!root) return null;
    const { transform: _transform, ...placement } = rootPlacement(root.prefabEntityId, root.components);
    return placement;
}

function authoredPrefabRoot(prefab: PrefabDocument | null) {
    if (!Array.isArray(prefab?.entities)) return undefined;
    const rootId = prefab.rootEntityId ?? '0';
    return prefab.entities.find(entity => entity?.prefabEntityId === rootId);
}

function rootPlacement(rootId: string, authored: PrefabEntityData['components'] | undefined): PrefabRoot {
    const components = authored && upgradedComponentRecords(authored);
    const data = components?.find((c) => c.type === 'Transform')?.data;
    const declaration = components?.find((c) => c.type === 'StreamedWorld');
    const at = (data?.position ?? {}) as Partial<PrefabRoot['position']>;
    return {
        rootId,
        position: { x: at.x ?? 0, y: at.y ?? 0, z: at.z ?? 0 },
        transform: data ? cloneComponentData(data) : null,
        ...(components?.some(component => component.type === 'WorldPersistent') ? { worldPersistent: true } : {}),
        ...(declaration ? { streamedWorld: cloneComponentData(declaration.data ?? {}) } : {}),
    };
}

/**
 * Resolves every prefab `scene` instances up front into a synchronous lookup, keeping the partition pure. Both hosts
 * use it; they differ only in how bytes are fetched.
 */
export function resolvePrefabRoots(scene: SceneData, read: PrefabReader): Promise<PrefabRootLookup> {
    return resolveRoots(scene, read);
}

type PrefabReader = (ref: string) => Promise<unknown | null>;
type PrefabRootLookup = (ref: string) => PrefabRoot | null;

/**
 * One resolver per cook: successful placements are reused across scenes, missing prefabs are retried.
 * @experimental
 */
export function createPrefabRootResolver(read: PrefabReader): (scene: SceneData) => Promise<PrefabRootLookup> {
    const placements = new Map<string, PrefabRoot>();
    return scene => resolveRoots(scene, read, placements);
}

/** Classify scenes for target checks without preparing the prefab geometry needed for a world cut. @experimental */
export function createStreamedWorldDetector(read: PrefabReader): (scene: SceneData) => Promise<boolean> {
    const placements = new Map<string, PrefabRoot>();
    return async scene => hasDirectStreamedWorldDeclaration(scene)
        || streamedWorldDeclaration(scene, await resolveRoots(scene, read, placements, false)) !== undefined;
}

async function resolveRoots(
    scene: SceneData, read: PrefabReader, placements?: Map<string, PrefabRoot>, includeBounds = true,
): Promise<PrefabRootLookup> {
    const { readDocument, readSource } = createPrefabSourceReader(read);
    const roots = new Map<string, PrefabRoot | null>();
    const refs = new Set<string>();
    for (const entry of (scene.entities ?? []) as unknown as Array<{ prefab?: string }>) {
        if (typeof entry.prefab === 'string') refs.add(entry.prefab);
    }
    // Cook and Play share the preload limit and the per-scene in-flight document cache, variants included.
    await runWithConcurrency(Array.from(refs, ref => async () => {
        const cached = placements?.get(ref);
        if (cached) {
            roots.set(ref, cached);
            return;
        }
        const document = await readDocument(ref).catch(() => null);
        const authoredRoot = authoredPrefabRoot(document);
        let placement: PrefabRoot | null;
        // A plain root can be read without expanding the rest of its subtree.
        if (document?.basePrefab || document?.overrides?.length || authoredRoot?.nestedPrefab) {
            try {
                const source = await readSource(ref);
                let nextId = 1;
                const { entities, rootId, addresses, applyEdits } = preparePrefabBindings(source.prefab, [], {
                    allocateId: () => nextId++,
                    loadPrefab: dependency => source.dependencies.get(dependency) ?? null,
                });
                applyEdits(entities);
                const root = entities.find(entity => entity.id === rootId);
                placement = root ? rootPlacement(root.prefabEntityId, root.components) : null;
                if (placement) {
                    const aliases = new Set<string>();
                    for (const [address, id] of addresses) {
                        if (id === rootId && address !== placement.rootId) aliases.add(address);
                    }
                    if (aliases.size > 0) placement.rootAliases = aliases;
                }
            } catch {
                placement = null;
            }
        } else {
            placement = authoredRoot ? rootPlacement(authoredRoot.prefabEntityId, authoredRoot.components) : null;
        }
        roots.set(ref, placement);
        if (placement) placements?.set(ref, placement);
    }), RuntimeConfig.preloadConcurrency);
    const lookup = (ref: string) => roots.get(ref) ?? null;
    // Target checks stop at a known declaration; otherwise only prefab sources say whether a subtree declares one.
    if (roots.size && (includeBounds || !streamedWorldDeclaration(scene, lookup))) {
        await runWithConcurrency(Array.from(roots, ([ref, root]) => async () => {
            if (root) roots.set(ref, await preparePrefabProjection(root, () => readSource(ref)));
        }), RuntimeConfig.preloadConcurrency);
    }
    return lookup;
}
