// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    partitionWorld.ts
 * @brief   Cutting one authored world into a persistent scene plus cells.
 *
 * @details Lives in the runtime rather than the pipeline because a packaged build
 *          is not the only host that has to cut a world: an editor Play session
 *          cuts the unsaved document the same way, and two implementations of
 *          "which cell is this in" is two worlds.
 *
 *          The RESULT is still cooked content. A packaged game that walked its
 *          whole world at boot to decide who lives where has already paid for the
 *          world it was trying not to load.
 *
 *          Only TOP-LEVEL entities are placed. That is what makes a subtree the
 *          residency atom rather than a rule to remember: a door cannot be sorted
 *          away from its house, because the door was never asked. Placing by each
 *          entity's own world position is the version of this that leaves children
 *          behind when their parent unloads, and it takes the hierarchy contract
 *          with it.
 *
 *          Pure: the caller supplies what only a project can answer — which
 *          fields hold entity references, and where a prefab's root sits.
 */

import { isPrefabEntry, visitSceneEntryEntityReferences } from '../scene/sceneEntry';
import { isSceneEntityId } from '../scene/sceneFormat';
import { entityRefPath } from '../ecs/entityRefField';
import { orderChildren } from '../ecs/hierarchy';
import { canonicalComponentType, upgradedComponentRecords } from '../scene/legacyComponents';
import { cellAt, cellSquare, planeSecond } from './cells';
import { StreamPlane } from './components';
import { applyOverrides } from '../prefab/override';
import { PrefabParentCycle } from '../prefab/assemblyTopology';
import { composeTRS, multiplyAffine } from '../math/mat4';
import { INVALID_ENTITY } from '../types';
import type { SceneData, SceneEntityData, SceneComponentData } from '../scene/scene';
import type { SceneEntry } from '../scene/sceneEntry';
import { expandWithContext, type PrefabInstanceEntry } from '../prefab/sceneInstance';
import { registeredPrefabEntityFields, type PrefabEntityFields } from '../prefab/entityRef';
import type { PrefabOverride } from '../prefab/types';
import type { PrefabSource } from '../prefab/source';

interface Vec3 { x: number; y: number; z: number }

/** Placement of a prefab asset's root before scene instance overrides. */
export interface PrefabRoot {
    rootId: string;
    /** Other prefab addresses that expansion binds to the same root. */
    rootAliases?: ReadonlySet<string>;
    position: Vec3;
    /** Root component after asset-level overrides. Null means it has no Transform. */
    transform?: Readonly<Record<string, unknown>> | null;
    /** Whether the asset root carries WorldPersistent after asset-level overrides. */
    worldPersistent?: boolean;
    /** StreamedWorld data from the prefab asset root, after asset-level overrides. */
    streamedWorld?: Readonly<Record<string, unknown>>;
}

export interface PartitionOptions {
    /** The entity-valued fields of a component type; empty for most. */
    entityFieldsOf(componentType: string): readonly string[];
    /** Resolve a scene's `@uuid:` prefab reference. Absent = instances must override. */
    resolvePrefab?(ref: string): PrefabRoot | null;
}

/** One cooked cell: what it covers, and the scene document that fills it. */
export interface PartitionedCell {
    name: string;
    x: number;
    z: number;
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
    entityCount: number;
    rootCount: number;
    data: SceneData;
}

export interface WorldPartition {
    cellSize: number;
    /** The plane the cells lie on. */
    plane: 'xz' | 'xy';
    /** The entry scene as it now ships: everything residency never removes. */
    persistent: SceneData;
    cells: PartitionedCell[];
    /**
     * Authored ids a cell references in the persistent world. The runtime needs
     * exactly these to resolve across the document boundary.
     */
    persistentRefs: number[];
    /** Refuse the build. A dangling hard reference is not a warning. */
    errors: string[];
    warnings: string[];
    /** The effective StreamedWorld settings shared by the cut and far proxies. */
    streamedWorld?: Readonly<Record<string, unknown>>;
}

const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 };

/** A scene entry's authored name; a prefab instance carries one the type omits. */
function nameOf(entry: SceneEntry): string {
    return (entry as { name?: string }).name ?? '';
}

interface WorldDeclaration {
    entry: SceneEntry;
    data: Record<string, unknown>;
    prefabEntityId?: string;
}

function canonicalRootOverride(override: PrefabOverride, asset?: PrefabRoot | null): PrefabOverride {
    return asset?.rootAliases?.has(override.prefabEntityId) ? { ...override, prefabEntityId: asset.rootId } : override;
}

function declarationsOn(entry: SceneEntry, asset?: PrefabRoot | null, cache?: ProjectionCache): WorldDeclaration[] | undefined {
    let declarations: WorldDeclaration[] | undefined;
    if (!isPrefabEntry(entry)) {
        for (const component of entry.components ?? []) {
            if (component.type === 'StreamedWorld') (declarations ??= []).push({ entry, data: component.data ?? {} });
        }
        return declarations;
    }

    let children: PrefabProjection | undefined;
    const source = asset && prefabProjections.get(asset);
    if (source?.mayDeclare(entry)) {
        try { children = prefabProjection(entry, source, cache); }
        catch { /* Bounds validation reports unreadable instance projections when required. */ }
    }
    // Replay root edits without needing geometry. When available, the projected children
    // already include their effective overrides, removals and scene-added members.
    let byTarget: Map<string, PrefabOverride[]> | undefined;
    for (const edit of entry.overrides ?? []) {
        if (overriddenComponentType(edit) !== 'StreamedWorld') continue;
        const override = canonicalRootOverride(edit, asset);
        if (children && override.prefabEntityId !== asset?.rootId) continue;
        byTarget ??= new Map();
        const target = byTarget.get(override.prefabEntityId);
        if (target) target.push(override);
        else byTarget.set(override.prefabEntityId, [override]);
    }
    if (asset?.streamedWorld && !byTarget?.has(asset.rootId)) {
        (byTarget ??= new Map()).set(asset.rootId, []);
    }
    for (const [prefabEntityId, overrides] of byTarget ?? []) {
        if (entry.removed?.includes(prefabEntityId)) continue;
        const inherited = asset?.rootId === prefabEntityId ? asset.streamedWorld : undefined;
        const components: SceneComponentData[] = inherited ? [{ type: 'StreamedWorld', data: { ...inherited } }] : [];
        const target = { prefabEntityId, name: '', visible: true, components };
        applyOverrides(target, overrides);
        const component = target.components[0];
        if (component) (declarations ??= []).push({ entry, data: component.data ?? {}, prefabEntityId });
    }
    for (const { address, data } of children?.worldDeclarations ?? []) {
        (declarations ??= []).push({ entry, data, prefabEntityId: address });
    }
    return declarations;
}

/** Effective declaration from a scene entry or a resolved prefab root. */
export function streamedWorldDeclaration(scene: SceneData, resolvePrefab?: PartitionOptions['resolvePrefab']): WorldDeclaration | undefined {
    return firstWorldDeclaration(scene, resolvePrefab);
}

function firstWorldDeclaration(scene: SceneData, resolvePrefab?: PartitionOptions['resolvePrefab'], cache?: ProjectionCache): WorldDeclaration | undefined {
    for (const entry of scene.entities ?? []) {
        const asset = isPrefabEntry(entry) ? resolvePrefab?.(entry.prefab) : undefined;
        const declaration = declarationsOn(entry, asset, cache)?.[0];
        if (declaration) return declaration;
    }
    return undefined;
}

/** A declaration on an ordinary scene row is enough to classify the scene without opening its prefabs. */
export function hasDirectStreamedWorldDeclaration(scene: SceneData): boolean {
    return (scene.entities as SceneEntry[] | undefined)?.some(entry =>
        !isPrefabEntry(entry) && declarationsOn(entry) !== undefined) ?? false;
}

/** Read the settings from the same authored declaration used to select a streamed scene. */
export function streamedWorldData(scene: SceneData): Record<string, unknown> | null {
    return streamedWorldDeclaration(scene)?.data ?? null;
}

function vec3(value: unknown, fallback: Vec3): Vec3 {
    if (value === null || typeof value !== 'object') return fallback;
    const v = value as Partial<Vec3>;
    return {
        x: typeof v.x === 'number' ? v.x : fallback.x,
        y: typeof v.y === 'number' ? v.y : fallback.y,
        z: typeof v.z === 'number' ? v.z : fallback.z,
    };
}

function localPlacement(
    entry: SceneEntry, options: PartitionOptions, problems: string[],
): { transform: Readonly<Record<string, unknown>> | null | undefined; worldPersistent: boolean } {
    if (!isPrefabEntry(entry)) {
        let transform: SceneComponentData | undefined;
        let worldPersistent = false;
        for (const component of entry.components ?? []) {
            if (component.type === 'Transform') transform ??= component;
            else if (component.type === 'WorldPersistent') worldPersistent = true;
            if (transform && worldPersistent) break;
        }
        return { transform: transform ? transform.data : null, worldPersistent };
    }
    const instance = entry as PrefabInstanceEntry;
    const asset = options.resolvePrefab?.(instance.prefab) ?? null;
    if (asset === null) {
        problems.push(
            `entity ${instance.id} ("${nameOf(instance)}") instances a prefab this cook cannot read `
            + `(${instance.prefab}), so where it stands is unknown`,
        );
        // Keep a provisional origin cell for an unresolved prefab in the diagnostics.
        return { transform: undefined, worldPersistent: false };
    }
    const transform = asset.transform === undefined ? { position: asset.position } : asset.transform;
    const worldPersistent = asset.worldPersistent ?? false;
    let overrides: PrefabOverride[] | undefined;
    for (const edit of instance.overrides ?? []) {
        const override = canonicalRootOverride(edit, asset);
        if (override.prefabEntityId !== asset.rootId) continue;
        const type = overriddenComponentType(override);
        if (type === 'WorldPersistent' || (type !== undefined && canonicalComponentType(type) === 'Transform')) {
            (overrides ??= []).push(override);
        }
    }
    if (!overrides) return { transform, worldPersistent };
    const root = { prefabEntityId: asset.rootId, name: '', visible: true,
        components: transform ? [{ type: 'Transform', data: { ...transform } }] : [] };
    if (worldPersistent) root.components.push({ type: 'WorldPersistent', data: {} });
    applyOverrides(root, overrides);
    // Expansion applies the instance edits before migrating their component records.
    const components = upgradedComponentRecords(root.components);
    return {
        transform: components.find(component => component.type === 'Transform')?.data ?? null,
        worldPersistent: components.some(component => component.type === 'WorldPersistent'),
    };
}

function overriddenComponentType(override: PrefabOverride): string | undefined {
    switch (override.type) {
        case 'property':
        case 'component_removed':
            return override.componentType;
        case 'component_added':
        case 'component_replaced':
            return override.componentData?.type;
        default:
            return undefined;
    }
}

const UNIT_SCALE: Vec3 = { x: 1, y: 1, z: 1 };

function localMatrix(transform: Readonly<Record<string, unknown>>, position: Vec3): number[] {
    const r = transform.rotation as Partial<{ x: number; y: number; z: number; w: number }> | undefined;
    return composeTRS(position, { x: r?.x ?? 0, y: r?.y ?? 0, z: r?.z ?? 0, w: r?.w ?? 1 },
        vec3(transform.scale, UNIT_SCALE));
}

function transformPoint(matrix: readonly number[], { x, y, z }: Vec3): Vec3 {
    return {
        x: matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!,
        y: matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!,
        z: matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!,
    };
}

interface CellEntries {
    x: number;
    z: number;
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
    rootCount: number;
    entries: IndexedEntry[];
}

interface IndexedEntry {
    entry: SceneEntry;
    parentId: number | null;
    children: IndexedEntry[] | undefined;
    /** Undefined for an unvisited entity, null for the persistent scene. */
    bucket: CellEntries | null | undefined;
    /** Expanded geometry that contributes bounds without becoming a document row. */
    prefabMember?: string;
}

type ReferenceTarget = number | 'invalid';

interface ProjectedReference {
    type: string;
    field: string;
    target: ReferenceTarget;
    index?: number;
    member: string;
}

interface PrefabProjection {
    references: ProjectedReference[];
    children: IndexedEntry[] | undefined;
    persistentMembers: Array<{ address: string; name: string }> | undefined;
    worldDeclarations: Array<{ address: string; data: Record<string, unknown> }> | undefined;
}

interface PrefabProjectionSource {
    read(instance: PrefabInstanceEntry, fieldsOf?: PrefabEntityFields): PrefabProjection | undefined;
    mayDeclare(instance: PrefabInstanceEntry): boolean;
    usesBaseline(instance: PrefabInstanceEntry, fieldsOf: PrefabEntityFields): boolean;
}

const prefabProjections = new WeakMap<PrefabRoot, PrefabProjectionSource>();
interface ProjectionCache {
    entries: Map<PrefabInstanceEntry, PrefabProjection | undefined>;
    baselines: Map<PrefabProjectionSource, PrefabProjection | undefined>;
    entityFieldsOf: PrefabEntityFields;
}

function prefabProjection(instance: PrefabInstanceEntry, source: PrefabProjectionSource, cache?: ProjectionCache): PrefabProjection | undefined {
    if (cache?.entries.has(instance)) return cache.entries.get(instance);
    const baselines = cache && source.usesBaseline(instance, cache.entityFieldsOf) ? cache.baselines : undefined;
    let result: PrefabProjection | undefined;
    if (baselines?.has(source)) {
        result = baselines.get(source);
    } else {
        const input = baselines && instance.overrides?.length ? { ...instance, overrides: [] } : instance;
        result = source.read(input, cache?.entityFieldsOf);
        baselines?.set(source, result);
    }
    cache?.entries.set(instance, result);
    return result;
}

const declaresWorld = (component: SceneComponentData): boolean => component.type === 'StreamedWorld';
const editsWorld = (override: PrefabOverride): boolean => overriddenComponentType(override) === 'StreamedWorld';

function referenceTarget(candidate: unknown, index?: number): ReferenceTarget | undefined {
    if (index !== undefined && candidate != null && !isSceneEntityId(candidate)) return 'invalid';
    // Local projected IDs and legacy empty references are nonpositive.
    return typeof candidate === 'number' && candidate > INVALID_ENTITY ? candidate : undefined;
}

function editsRootPlacement(edit: PrefabOverride, root: PrefabRoot): boolean {
    return edit.type === 'property'
        && (edit.propertyName === 'position' || edit.propertyName === 'rotation' || edit.propertyName === 'scale')
        && edit.componentType !== undefined && canonicalComponentType(edit.componentType) === 'Transform'
        && (edit.prefabEntityId === root.rootId || root.rootAliases?.has(edit.prefabEntityId) === true);
}

function sourceMayDeclare(prefab: PrefabSource['prefab']): boolean {
    return !!prefab.overrides?.some(editsWorld) || prefab.entities.some(entity =>
        entity.components?.some(declaresWorld) || entity.nestedPrefab?.overrides?.some(editsWorld));
}

/** Keep the subtree source with the resolved root without exposing it on the placement object. */
export async function preparePrefabProjection(root: PrefabRoot, load: () => Promise<PrefabSource>): Promise<PrefabRoot> {
    if (prefabProjections.has(root)) return root;
    let source: PrefabSource;
    try { source = await load(); }
    catch (error) {
        // The root placement is still known. Keep the failure local to this scene so the next cut can retry the source.
        const unavailable = { ...root };
        prefabProjections.set(unavailable, { mayDeclare: () => false, usesBaseline: () => false, read() { throw error; } });
        return unavailable;
    }
    const { prefab, dependencies } = source;
    const loadDependency = (ref: string) => dependencies.get(ref) ?? null;
    const inheritedDeclaration = sourceMayDeclare(prefab) || [...dependencies.values()].some(sourceMayDeclare);
    const simpleRoot = !prefab.basePrefab && prefab.entities.length === 1 && !prefab.entities[0]?.nestedPrefab
        ? prefab.entities[0] : undefined;
    const read = (instance: PrefabInstanceEntry, referenceFields?: PrefabEntityFields): PrefabProjection | undefined => {
        const fieldsOf = referenceFields ?? registeredPrefabEntityFields;
        const hasReferences = (type: string | undefined) => type !== undefined && fieldsOf(canonicalComponentType(type)).length > 0;
        if (simpleRoot && !instance.added?.length && !simpleRoot.components?.some(component => hasReferences(component.type))
            && !prefab.overrides?.some(edit => hasReferences(overriddenComponentType(edit)))
            && !instance.overrides?.some(edit => hasReferences(overriddenComponentType(edit)))) {
            return undefined;
        }
        // Internal members use a disjoint ID range. Positive numbers left in
        // effective entity fields name scene rows, not generated prefab rows.
        let nextId = -1;
        const { entities, rootId } = expandWithContext(prefab, {
            prefab: instance.prefab, overrides: instance.overrides ?? [], added: instance.added ?? [], removed: instance.removed ?? [],
        }, { allocateId: () => nextId--, loadPrefab: loadDependency }, fieldsOf);
        const nodes = new Map<number, IndexedEntry>();
        const references: ProjectedReference[] = [];
        let member: string;
        const collect = (type: string, field: string, value: unknown, index?: number): void => {
            const target = referenceTarget(value, index);
            if (target !== undefined) references.push({ type, field, target, index, member });
        };
        let persistentMembers: PrefabProjection['persistentMembers'];
        let worldDeclarations: PrefabProjection['worldDeclarations'];
        for (const item of entities) {
            const components = upgradedComponentRecords(item.components);
            const entry = components === item.components ? item : { ...item, components };
            member = item.prefabEntityId;
            // A baseline projection is reused across placements. Keep the
            // scene-facing links once, before checking each instance's cell.
            if (referenceFields) visitSceneEntryEntityReferences(entry, referenceFields, collect);
            nodes.set(item.id, { entry, parentId: item.parent, children: undefined, bucket: undefined, prefabMember: member });
            if (item.id !== rootId && item.parent != null && components.some(component => component.type === 'WorldPersistent')) {
                (persistentMembers ??= []).push({ address: item.prefabEntityId, name: item.name });
            }
            if (item.id !== rootId) for (const component of components) {
                if (declaresWorld(component)) (worldDeclarations ??= []).push({ address: item.prefabEntityId, data: component.data ?? {} });
            }
        }
        for (const node of nodes.values()) {
            const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
            if (parent) (parent.children ??= []).push(node);
        }
        return { references, children: nodes.get(rootId)?.children, persistentMembers, worldDeclarations };
    };
    prefabProjections.set(root, {
        read,
        mayDeclare: instance => inheritedDeclaration || !!instance.overrides?.some(editsWorld)
            || !!instance.added?.some(member => member.components?.some(declaresWorld)),
        // The root transform comes from localPlacement for each instance. Its placement edits
        // do not change member transforms, declarations or links in the shared projection.
        usesBaseline: (instance, fieldsOf) => !instance.added?.length && !instance.removed?.length
            && (!instance.overrides?.length || (!fieldsOf('Transform').length && instance.overrides.every(edit => editsRootPlacement(edit, root)))),
    });
    return root;
}

function nonRootPersistence(entity: string): string {
    return `${entity} carries WorldPersistent but is not top-level — a subtree is the residency atom, so persistence is its root's answer`;
}

function inspectPrefabChildren(entry: SceneEntry, options: PartitionOptions, errors: string[], includeBounds: boolean, cache: ProjectionCache): IndexedEntry[] | undefined {
    if (!isPrefabEntry(entry)) return undefined;
    const root = options.resolvePrefab?.(entry.prefab);
    const source = root && prefabProjections.get(root);
    if (!source) return undefined;
    try {
        const projection = prefabProjection(entry, source, cache);
        for (const member of projection?.persistentMembers ?? []) {
            errors.push(nonRootPersistence(`entity ${entry.id} ("${nameOf(entry)}") prefab member "${member.address}" ("${member.name}")`));
        }
        return includeBounds ? projection?.children : undefined;
    } catch (error) {
        if (error instanceof PrefabParentCycle) errors.push(`entity ${entry.id} ("${nameOf(entry)}"): ${error.message}`);
        else if (includeBounds) errors.push(`could not compute the bounds of entity ${entry.id} ("${nameOf(entry)}"): ${String(error)}`);
        return undefined;
    }
}

/** Placements sharing an expanded tree can share its address index too. */
function prefabMembersByAddress(children: readonly IndexedEntry[],
    cache: Map<readonly IndexedEntry[], ReadonlyMap<string, IndexedEntry>>): ReadonlyMap<string, IndexedEntry> {
    const cached = cache.get(children);
    if (cached) return cached;
    const members = new Map<string, IndexedEntry>();
    const pending = [...children];
    while (pending.length) {
        const node = pending.pop()!;
        members.set(node.prefabMember!, node);
        for (const child of node.children ?? []) pending.push(child);
    }
    cache.set(children, members);
    return members;
}

/** Route scene attachments through this placement's projected members without editing the shared prefab tree. */
function prefabAttachmentBranches(children: readonly IndexedEntry[], members: ReadonlyMap<string, IndexedEntry>) {
    const branches = new Map<IndexedEntry, IndexedEntry[]>();
    const direct: IndexedEntry[] = [];
    for (const child of children) {
        const address = child.entry.parentPrefabMember;
        const member = address === undefined ? undefined : members.get(address);
        if (!member) { direct.push(child); continue; }
        const attached = branches.get(member);
        if (attached) attached.push(child);
        else branches.set(member, [child]);
    }
    return { branches, direct };
}

/**
 * Cut `scene` into a persistent scene plus cells, or answer null when the scene
 * never declared itself streamed — which is every scene that came before this
 * and every small one that should stay whole.
 */
export function partitionWorld(
    scene: SceneData, sceneName: string, options: PartitionOptions,
): WorldPartition | null {
    const entries = (scene.entities ?? []) as unknown as SceneEntry[];
    const projections: ProjectionCache = { entries: new Map(), baselines: new Map(), entityFieldsOf: options.entityFieldsOf };
    const found = firstWorldDeclaration(scene, options.resolvePrefab, projections);
    if (!found) return null;
    const { entry: declared, data: declaration, prefabEntityId } = found;
    const cellSize = typeof declaration?.cellSize === 'number' ? declaration.cellSize : 0;
    const plane = declaration?.plane === StreamPlane.Screen ? 'xy' : 'xz';
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
        return {
            cellSize: 0, plane, persistent: scene, cells: [], persistentRefs: [],
            errors: [`StreamedWorld in "${sceneName}" needs a finite, positive cellSize`], warnings: [],
        };
    }

    const errors: string[] = [];
    const warnings: string[] = [];
    const byId = new Map<number, IndexedEntry>();
    let otherDeclaration: WorldDeclaration | undefined;
    for (const source of entries) {
        if (byId.has(source.id)) {
            return { cellSize, plane, persistent: scene, cells: [], persistentRefs: [], warnings,
                errors: [`StreamedWorld in "${sceneName}" has duplicate entity id ${source.id}`] };
        }
        let entry = source;
        if (!isPrefabEntry(source) && source.components) {
            const components = upgradedComponentRecords(source.components);
            if (components !== source.components) entry = { ...source, components };
        }
        byId.set(entry.id, { entry, parentId: null, children: undefined, bucket: undefined });
        if (!otherDeclaration) {
            const asset = isPrefabEntry(source) ? options.resolvePrefab?.(source.prefab) : undefined;
            otherDeclaration = declarationsOn(source, asset, projections)?.[source === declared ? 1 : 0];
        }
    }
    if (otherDeclaration) {
        const location = ({ entry, prefabEntityId }: WorldDeclaration) => `entity ${entry.id} ("${nameOf(entry)}")`
            + (prefabEntityId !== undefined ? ` prefab member "${prefabEntityId}"` : '');
        const locations = `${location(found)} and ${location(otherDeclaration)}`;
        return { cellSize, plane, persistent: scene, cells: [], persistentRefs: [], warnings,
            errors: [`Scene "${sceneName}" can have only one StreamedWorld declaration; found multiple on ${locations}`] };
    }
    if (prefabEntityId !== undefined && isPrefabEntry(declared)
        && options.resolvePrefab?.(declared.prefab)?.rootId !== prefabEntityId) {
        return { cellSize, plane, persistent: scene, cells: [], persistentRefs: [], warnings,
            errors: [`StreamedWorld on entity ${declared.id} ("${nameOf(declared)}") must target its prefab root; cannot match "${prefabEntityId}"`] };
    }

    const roots: IndexedEntry[] = [];
    for (const node of byId.values()) {
        const parentId = node.entry.parent;
        const parent = parentId == null ? undefined : byId.get(parentId);
        if (parent) {
            node.parentId = parentId!;
            (parent.children ??= []).push(node);
        } else {
            if (parentId != null) warnings.push(`entity ${node.entry.id} names a parent (${parentId}) the scene does not hold`);
            roots.push(node);
        }
    }

    // Assign whole subtrees to shared cell buckets and expand their bounds in
    // the same walk. Null identifies the persistent document.
    const cellEntries = new Map<string, CellEntries>();
    let memberIndexes: Map<readonly IndexedEntry[], ReadonlyMap<string, IndexedEntry>> | undefined;
    const stack: Array<{
        node: IndexedEntry; transform: ReturnType<typeof localPlacement>['transform']; parentMatrix: readonly number[] | null;
        attachments?: ReadonlyMap<IndexedEntry, IndexedEntry[]>;
    }> = [];
    for (const root of roots) {
        const { entry } = root;
        const { transform, worldPersistent } = localPlacement(entry, options, errors);
        // Compact prefab instances use their effective root transform, just like expanded entities.
        const streamed = !worldPersistent && entry.id !== declared.id && transform !== null;
        const rootPosition = vec3(transform?.position, ORIGIN);
        let cell = streamed ? cellAt(rootPosition.x, planeSecond(rootPosition, plane), cellSize) : null;
        if (cell && (!Number.isSafeInteger(cell.x) || !Number.isSafeInteger(cell.z))) {
            errors.push(`entity ${entry.id} ("${nameOf(entry)}") is outside the representable cell grid`);
            cell = null;
        }

        let bucket: CellEntries | null = null;
        if (cell) {
            const { x, z } = cell;
            const key = `${x}_${z}`;
            bucket = cellEntries.get(key) ?? null;
            if (!bucket) {
                bucket = { x, z, ...cellSquare(x, z, cellSize), rootCount: 0, entries: [] };
                cellEntries.set(key, bucket);
            }
            bucket.rootCount++;
        }
        stack.push({ node: root, transform, parentMatrix: null });
        while (stack.length > 0) {
            const { node, transform, parentMatrix, attachments } = stack.pop()!;
            if (node.prefabMember === undefined) node.bucket = bucket;
            const local = bucket ? vec3(transform?.position, ORIGIN) : ORIGIN;
            if (bucket) {
                const position = parentMatrix ? transformPoint(parentMatrix, local) : local;
                const { x } = position;
                const second = planeSecond(position, plane);
                bucket.minX = Math.min(bucket.minX, x);
                bucket.maxX = Math.max(bucket.maxX, x);
                bucket.minZ = Math.min(bucket.minZ, second);
                bucket.maxZ = Math.max(bucket.maxZ, second);
            }
            const prefabChildren = inspectPrefabChildren(node.entry, options, errors, bucket !== null, projections);
            let direct = node.children;
            let branches = attachments;
            if (prefabChildren && direct?.some(child => child.entry.parentPrefabMember !== undefined)) {
                const members = prefabMembersByAddress(prefabChildren, memberIndexes ??= new Map());
                ({ direct, branches } = prefabAttachmentBranches(direct, members));
            }
            const attached = attachments?.get(node);
            const projected = prefabChildren ?? attached;
            const children = direct && projected ? [...direct, ...projected] : direct ?? projected;
            if (!children) continue;
            // A folder passes its parent's matrix on. Only a node with children needs its own matrix.
            let matrix = parentMatrix;
            if (bucket && transform) {
                const localTransform = localMatrix(transform, local);
                matrix = parentMatrix ? multiplyAffine(parentMatrix, localTransform) : localTransform;
            }
            for (const child of children) {
                const childEntry = child.entry;
                const { transform: childTransform, worldPersistent: childPersistent } = localPlacement(childEntry, options, errors);
                if (childPersistent && child.prefabMember === undefined) {
                    errors.push(nonRootPersistence(`entity ${childEntry.id} ("${nameOf(childEntry)}")`));
                }
                stack.push({ node: child, transform: childTransform, parentMatrix: matrix,
                    attachments: child.prefabMember !== undefined ? branches : undefined });
            }
        }
    }

    if (declared.parent != null && byId.has(declared.parent)) {
        errors.push(`entity ${declared.id} ("${nameOf(declared)}") carries StreamedWorld but is not top-level`);
    }

    const persistentRefs = new Set<number>();
    checkReferences(byId, options, persistentRefs, errors, warnings, projections);

    // Fill the output buckets in authored order. A cell can now assemble its
    // document directly from its own entries, even when roots are interleaved.
    const persistentEntries: IndexedEntry[] = [];
    let firstUnplaced: number | undefined;
    let unplaced = 0;
    for (const node of byId.values()) {
        const { bucket } = node;
        if (bucket === undefined) { firstUnplaced ??= node.entry.id; unplaced++; continue; }
        (bucket === null ? persistentEntries : bucket.entries).push(node);
    }
    if (firstUnplaced !== undefined) {
        errors.push(`StreamedWorld in "${sceneName}" cannot place ${unplaced} entities `
            + `because of a parent cycle (first affected entity: ${firstUnplaced})`);
    }

    const documentOf = (members: readonly IndexedEntry[], name: string): SceneData => {
        const list = members.map(({ entry, parentId: parent, children }) => {
            const row: SceneEntry & { children?: number[] } = { ...entry, parent };
            // A missing host promotes the entry to a root, so its member address is obsolete here.
            if (parent === null && row.parentPrefabMember !== undefined) delete row.parentPrefabMember;
            // A compact prefab record need not carry a redundant child list.
            const compact = isPrefabEntry(entry);
            if (compact && !('children' in entry)) return row;
            const members: number[] = [];
            for (const child of children ?? []) {
                if (!compact || child.entry.parentPrefabMember === undefined) members.push(child.entry.id);
            }
            row.children = Array.isArray(entry.children) ? orderChildren(members, entry.children) : members;
            return row;
        });
        return {
            version: scene.version,
            name,
            ...(scene.generator ? { generator: scene.generator } : {}),
            entities: list as unknown as SceneEntityData[],
            ...(scene.textureMetadata ? { textureMetadata: scene.textureMetadata } : {}),
            ...(scene.textureImporterSettings ? { textureImporterSettings: scene.textureImporterSettings } : {}),
        };
    };

    const cells: PartitionedCell[] = [];
    const orderedCells = [...cellEntries.values()].sort((a, b) => a.x - b.x || a.z - b.z);
    for (const { x, z, minX, minZ, maxX, maxZ, entries: members, rootCount } of orderedCells) {
        if (!Number.isFinite(minX) || !Number.isFinite(minZ) || !Number.isFinite(maxX) || !Number.isFinite(maxZ)) {
            errors.push(`cell (${x}, ${z}) in "${sceneName}" has non-finite bounds`);
            continue;
        }
        const name = `${sceneName}.cell_${x}_${z}`;
        cells.push({
            name, x, z, minX, minZ, maxX, maxZ,
            entityCount: members.length,
            rootCount,
            data: documentOf(members, name),
        });
    }

    return {
        cellSize,
        plane,
        persistent: documentOf(persistentEntries, scene.name),
        cells,
        persistentRefs: [...persistentRefs].sort((a, b) => a - b),
        streamedWorld: declaration,
        errors,
        warnings,
    };
}

/**
 * Hard entity references, held to what residency can keep true.
 *
 * Same cell is fine, and so is streamed-to-persistent (the persistent world
 * outlives every cell). The other two directions point at something residency is
 * entitled to delete, and are refused.
 */
function referenceSite(holder: SceneEntry, type: string, field: string, index?: number, member?: string): string {
    return `${entityRefPath(type, field, index)} on entity ${holder.id} ("${nameOf(holder)}")`
        + (member === undefined ? '' : ` prefab member "${member}"`);
}

function checkReferences(
    byId: ReadonlyMap<number, IndexedEntry>,
    options: PartitionOptions,
    persistentRefs: Set<number>,
    errors: string[],
    warnings: string[],
    projections: ProjectionCache,
): void {
    for (const { entry: holder, bucket: from } of byId.values()) {
        if (from === undefined) continue;
        const compact = isPrefabEntry(holder);
        const projection = compact ? projections.entries.get(holder) : undefined;
        const check = (componentType: string, field: string, candidate: ReferenceTarget, index?: number, member?: string) => {
            if (candidate === 'invalid') {
                warnings.push(`${referenceSite(holder, componentType, field, index, member)} must contain an entity ID or an empty reference`);
                return;
            }
            const target = byId.get(candidate);
            if (!target) {
                if (index !== undefined) warnings.push(
                    `${referenceSite(holder, componentType, field, index, member)} references entity ${candidate}, which is not in the document`,
                );
                return;
            }
            const to = target.bucket;
            if (to === undefined || from === to) return;
            if (from !== null && to === null) { persistentRefs.add(candidate); return; }
            const where = to === null ? 'the persistent world' : `cell ${to.x},${to.z}`;
            errors.push(
                `${referenceSite(holder, componentType, field, index, member)} references `
                + `entity ${candidate} ("${nameOf(target.entry)}") in ${where} — `
                + 'residency may delete one without the other',
            );
        };
        if (projection) {
            for (const { type, field, target, index, member } of projection.references) {
                check(type, field, target, index, member);
            }
        } else {
            visitSceneEntryEntityReferences(holder, options.entityFieldsOf, (type, field, value, index, member) => {
                // In an unresolved compact row, strings still name prefab-local members.
                if (compact && typeof value === 'string') return;
                const target = referenceTarget(value, index);
                if (target !== undefined) check(type, field, target, index, member);
            });
        }
    }
}
