// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sceneInstance.ts
 * @brief   Prefab instance ⇄ scene-delta boundary: expand a saved delta into entities and collapse them back.
 *
 * The single source for that transform: the runtime scene loader and the editor's model layer both build on it, so the
 * two never diverge. `added` and `removed` name entities by stable `prefabEntityId`, so the round trip survives the id
 * reallocation `flattenPrefab` performs. Pure data, no World or wasm.
 */

import { preparePrefabBindings } from './flatten';
import { applyParentOverrides, rebuildChildren, requireAcyclicPrefabParents } from './assemblyTopology';
import { instanceRef, mapComponentRefs, registeredPrefabEntityFields, type PrefabEntityFields } from './entityRef';
import { isSceneTarget, sharedPrefabEdits } from './publishBindings';
import { baselineRefIds, diffEntities } from './diff';
import type { DeferredRecord } from './deferred';
import type { DiffBaselineEntity } from './diff';
import type { PrefabSource } from './source';
import { cloneComponents } from './clone';
import { applyOverridesToSource } from './override';
import { canonicalComponentType, upgradeEntityComponents } from '../scene/legacyComponents';
import { orderChildren } from '../ecs/hierarchy';
import { INVALID_ENTITY } from '../types';
import { cloneJsonValue } from '../util/cloneJsonValue';
import { PREFAB_ADDRESS_SEP } from './types';
import { PREFAB_FORMAT_VERSION } from './migrate';
import type {
    PrefabData,
    PrefabEntityData,
    PrefabOverride,
    PrefabEntityId,
    ProcessedEntity,
    ComponentData,
    FlattenContext,
    FlattenResult,
} from './types';

export { rebuildChildren } from './assemblyTopology';

/** Sync nested-prefab resolver passed through to `flattenPrefab`. */
export type SyncPrefabResolver = (path: string) => PrefabData | null;

const NO_NESTED: SyncPrefabResolver = () => null;

/** An entity added under a prefab instance (not part of the prefab asset). */
export interface AddedEntity {
    prefabEntityId: PrefabEntityId;
    name: string;
    components: ComponentData[];
    visible: boolean;
    /** A prefab entity or another added entity; null means under the instance root. */
    parentId: PrefabEntityId | null;
}

/** The persisted form of a prefab instance: a minimal delta over the asset. */
export interface PrefabInstanceDelta {
    prefab: string;
    overrides: PrefabOverride[];
    added: AddedEntity[];
    /** Roots of the prefab subtrees deleted in this instance. */
    removed: PrefabEntityId[];
}

/** A prefab instance as it lives in the scene FILE: a delta + where it attaches. */
export interface PrefabInstanceEntry extends PrefabInstanceDelta {
    id: number;
    parent: number | null;
    /** When present, parent names the host instance and this names its internal member. */
    parentPrefabMember?: PrefabEntityId;
    /** @experimental */
    prefabMemberRefs?: import('../scene/scene').PrefabMemberRef[];
}

/**
 * Expand a prefab asset and instance delta into flat instance entities. `loadPrefab` resolves nested prefab refs;
 * a caller that knows the prefab is flat may omit it.
 */
export function expandInstance(
    prefab: PrefabData,
    delta: PrefabInstanceDelta,
    allocateId: () => number,
    loadPrefab: SyncPrefabResolver = NO_NESTED,
    deferred?: DeferredRecord[],
    entityFieldsOf?: PrefabEntityFields,
): { entities: ProcessedEntity[]; rootId: number; unresolved: PrefabOverride[] } {
    return expandWithContext(prefab, delta, { allocateId, loadPrefab, deferred }, entityFieldsOf);
}

/** Expand against the caller's component schema, when it is not the runtime registry. */
export function expandWithContext(prefab: PrefabData, delta: PrefabInstanceDelta, ctx: FlattenContext,
    entityFieldsOf?: PrefabEntityFields): FlattenResult {
    const idByPrefabId = new Map<PrefabEntityId, number>();
    // Moves and additions may have links crossing a slot boundary. Resolve
    // those removals against the live hierarchy before cutting any affected slot.
    const removals = ctx.deferred && delta.removed.length > 0 ? {
        slots: removalsBySlot(delta.removed),
        eager: delta.added.length > 0 || delta.overrides.some(patch => patch.type === 'parent'),
    } : undefined;
    const plan = preparePrefabBindings(prefab, delta.overrides, ctx, idByPrefabId, entityFieldsOf, removals);
    const { entities, rootId, unresolved } = plan;

    // Re-parent before the removed closure, so an entity moved out of a doomed subtree survives. A re-parent onto
    // an added entity waits for the second pass below.
    const moved = applyParentOverrides(entities, delta.overrides, rootId, false);

    // Resolve both slot aliases and full addresses before following the re-parented links.
    const removedIds = delta.removed.length > 0 ? removedClosure(entities, delta.removed, idByPrefabId, rootId) : undefined;
    const kept = removedIds?.size ? entities.filter(entity => !removedIds.has(entity.id)) : entities;
    // A saved scene can still describe a member as added after Apply published it.
    // Keep the asset's identity and overlay that scene's saved values on the member.
    const all = kept.slice();
    const members = new Map(delta.added.length ? kept.map(e => [e.prefabEntityId, e] as const) : []);
    for (const a of delta.added) {
        if (members.has(a.prefabEntityId)) continue;
        const id = ctx.allocateId();
        idByPrefabId.set(a.prefabEntityId, id);
        const member = { id, prefabEntityId: a.prefabEntityId, name: a.name, parent: rootId, children: [], components: [], visible: a.visible };
        all.push(member);
        members.set(a.prefabEntityId, member);
    }
    plan.applyEdits(kept);
    for (const a of delta.added) {
        const member = members.get(a.prefabEntityId)!;
        if (member.id === rootId) continue;
        const parent = a.parentId == null ? undefined : idByPrefabId.get(a.parentId);
        member.parent = parent === undefined || removedIds?.has(parent) ? rootId : parent;
        member.name = a.name;
        member.visible = a.visible;
        member.components = cloneComponents(a.components);
        upgradeEntityComponents(member);
        for (const comp of member.components) mapComponentRefs(comp, ref => instanceRef(ref, idByPrefabId), entityFieldsOf);
    }
    if (removedIds?.size) {
        for (const entity of all) {
            for (const component of entity.components) {
                mapComponentRefs(component, ref => typeof ref === 'number' && removedIds.has(ref) ? INVALID_ENTITY : ref, entityFieldsOf);
            }
        }
    }
    // Second pass over the full id space (kept + added), so a re-parent onto an
    // added entity resolves and any still-unresolved target falls back to root.
    const movedAfterRemovals = applyParentOverrides(all, delta.overrides, rootId, true);
    if (moved || movedAfterRemovals || delta.added.length) requireAcyclicPrefabParents(all, prefab.name);
    rebuildChildren(all);
    plan.applyChildOrders(all);
    // Orders can target a parent added by this delta, outside the source asset's table.
    const unresolvedEdits = members.size > 0 && unresolved.length > 0
        ? unresolved.filter(patch => patch.type !== 'children_order' || !members.has(patch.prefabEntityId))
        : unresolved;
    return { entities: all, rootId, unresolved: unresolvedEdits };
}

/** Match a removal to every enclosing slot, with the address local to that slot. */
function removalsBySlot(addresses: readonly PrefabEntityId[]): Map<string, PrefabEntityId[]> {
    const slots = new Map<string, PrefabEntityId[]>();
    for (const address of addresses) {
        let end = address.indexOf(PREFAB_ADDRESS_SEP);
        while (end !== -1) {
            end += PREFAB_ADDRESS_SEP.length;
            const prefix = address.slice(0, end);
            const local = address.slice(end);
            const list = slots.get(prefix);
            if (list) list.push(local);
            else slots.set(prefix, [local]);
            end = address.indexOf(PREFAB_ADDRESS_SEP, end);
        }
    }
    return slots;
}

/** Resolve removal addresses once and follow the parent links the instance spawns with. The root is the attach point. */
function removedClosure(
    entities: readonly ProcessedEntity[],
    removedRoots: readonly PrefabEntityId[],
    idByAddress: ReadonlyMap<PrefabEntityId, number>,
    rootId: number,
): Set<number> {
    const roots: number[] = [];
    for (const address of removedRoots) {
        const id = idByAddress.get(address);
        if (id !== undefined && id !== rootId) roots.push(id);
    }
    if (roots.length === 0) return new Set();
    const children = new Map<number, number[]>();
    for (const e of entities) {
        if (e.parent == null) continue;
        const group = children.get(e.parent);
        if (group) group.push(e.id);
        else children.set(e.parent, [e.id]);
    }
    return collectRemovedSubtrees(roots, children, rootId);
}

/** Only membership matters. A stack visits each descendant without shifting wide sibling lists. */
function collectRemovedSubtrees<Id>(
    roots: readonly Id[], childrenOf: ReadonlyMap<Id, readonly Id[]>, protectedRoot: Id,
): Set<Id> {
    const closure = new Set<Id>();
    const pending = [...roots];
    while (pending.length > 0) {
        const cur = pending.pop()!;
        if (cur === protectedRoot || closure.has(cur)) continue;
        closure.add(cur);
        for (const child of childrenOf.get(cur) ?? []) pending.push(child);
    }
    return closure;
}

/**
 * Collapse expanded instance entities back to a delta. `diffAgainstSource`
 * yields the override list + the structural buckets (`untracked` → added,
 * `orphanedSourceIds` → removed), with added parents recorded by stable id.
 */
export function collapseInstance(
    prefab: PrefabData,
    prefabRef: string,
    expanded: readonly ProcessedEntity[],
    loadPrefab: SyncPrefabResolver = NO_NESTED,
    entityFieldsOf?: PrefabEntityFields,
): PrefabInstanceDelta {
    return collapseAgainstBaseline(collapseBaseline(prefab, loadPrefab, entityFieldsOf), prefabRef, expanded, entityFieldsOf);
}

function collapseAgainstBaseline(
    { entities: baseline, parentOf, childOrderOf }: ReturnType<typeof collapseBaseline>,
    prefabRef: string,
    expanded: readonly ProcessedEntity[],
    entityFieldsOf?: PrefabEntityFields,
): PrefabInstanceDelta {
    const { overrides, untracked, orphanedSourceIds } = diffEntities(baseline, expanded, { entityFieldsOf });
    const byId = new Map(expanded.map(e => [e.id, e.prefabEntityId]));
    const added: AddedEntity[] = untracked.map((u) => ({
        prefabEntityId: u.prefabEntityId,
        name: u.name,
        components: captureEntityRefs(cloneComponents(u.components), byId, true, entityFieldsOf),
        visible: u.visible,
        parentId: u.parent != null ? (byId.get(u.parent) ?? null) : null,
    }));
    // Record only the ROOTS of removed subtrees (a deleted entity whose baseline
    // parent is still present); expand recomputes the descendant closure.
    const removedSet = new Set(orphanedSourceIds);
    const removed = orphanedSourceIds.filter((id) => {
        const p = parentOf.get(id);
        return p == null || !removedSet.has(p);
    });
    appendChildOrderOverrides(baseline, expanded, untracked, byId, childOrderOf, overrides);
    return { prefab: prefabRef, overrides, added, removed };
}

type TopologyBaseline = DiffBaselineEntity & { children: readonly (PrefabEntityId | number)[] };

/** Compare the edited order to what expansion would create from membership edits alone. */
function appendChildOrderOverrides(baseline: readonly TopologyBaseline[], expanded: readonly ProcessedEntity[],
    added: readonly ProcessedEntity[], byId: ReadonlyMap<number, PrefabEntityId>,
    childOrderOf: ReadonlyMap<PrefabEntityId, readonly PrefabEntityId[]>, overrides: PrefabOverride[]): void {
    const orderChanged = expanded.some(parent => {
        if (parent.children.length === 0) return false;
        const source = childOrderOf.get(parent.prefabEntityId);
        return source?.length !== parent.children.length || parent.children.some((id, i) => byId.get(id) !== source[i]);
    });
    if (!orderChanged) return;
    const byAddress = new Map(expanded.map(entity => [entity.prefabEntityId, entity]));
    const members = new Map<number, number[]>();
    const addChild = (entity: ProcessedEntity) => {
        if (entity.parent === null || !byId.has(entity.parent)) return;
        const children = members.get(entity.parent);
        if (children) children.push(entity.id);
        else members.set(entity.parent, [entity.id]);
    };
    // Baseline members survive in source row order. Added members follow in delta order.
    for (const entity of baseline) {
        const current = byAddress.get(entity.prefabEntityId);
        if (current) addChild(current);
    }
    for (const entity of added) addChild(entity);
    for (const parent of expanded) {
        const children = members.get(parent.id);
        if (!children || children.length < 2) continue;
        const sourceOrder: number[] = [];
        for (const address of childOrderOf.get(parent.prefabEntityId) ?? []) {
            const child = byAddress.get(address);
            if (child) sourceOrder.push(child.id);
        }
        const expected = orderChildren(children, sourceOrder);
        const ordered = orderChildren(expected, parent.children);
        if (ordered !== expected) overrides.push({
            prefabEntityId: parent.prefabEntityId, type: 'children_order', value: ordered.map(id => byId.get(id)!),
        });
    }
}

/**
 * The pristine baseline to diff a collapsed instance against, with each entity's parent by stable id. A nested prefab
 * is flattened into composed-address space, and `loadPrefab` resolves its refs synchronously, so a caller with nested
 * prefabs must preload them.
 */
function collapseBaseline(
    prefab: PrefabData,
    loadPrefab: SyncPrefabResolver,
    entityFieldsOf?: PrefabEntityFields,
) {
    const hasNested = !!prefab.basePrefab || !!prefab.overrides?.length || prefab.entities.some((e) => e.nestedPrefab);
    if (!hasNested) return captureBaselineTopology(prefab.entities);
    let nid = 1;  // 0 is no entity: a reference field mapped to it names nothing.
    const { entities: flat, addresses, applyEdits, applyChildOrders } = preparePrefabBindings(
        prefab, [], { allocateId: () => nid++, loadPrefab }, undefined, entityFieldsOf);
    applyEdits(flat);
    applyChildOrders(flat);
    return captureBaselineTopology(flat, addresses);
}

function captureBaselineTopology(entities: TopologyBaseline[], addresses?: ReadonlyMap<PrefabEntityId, number>) {
    const addrById = baselineRefIds(entities);
    const parentOf = new Map<PrefabEntityId, PrefabEntityId | null>();
    const childOrderOf = new Map<PrefabEntityId, PrefabEntityId[]>();
    for (const e of entities) {
        parentOf.set(e.prefabEntityId, typeof e.parent === 'number' ? addrById.get(e.parent) ?? null : e.parent ?? null);
        if (e.children.length === 0) continue;
        const children: PrefabEntityId[] = [];
        for (const child of e.children) {
            const address = typeof child === 'number' ? addrById.get(child) : child;
            if (address !== undefined) children.push(address);
        }
        childOrderOf.set(e.prefabEntityId, children);
    }
    return { entities, parentOf, childOrderOf, addresses };
}

// ── Scene-entry boundary ────────────────────────────────────────────────────
// The instance root keeps a stable scene id across save and load, since other entities may parent to it; its
// members get new ids each load.

/** Expand a scene instance entry into flat entities, with the root on the entry's `id` under its scene `parent`. */
export function expandEntry(
    prefab: PrefabData,
    entry: PrefabInstanceEntry,
    allocateId: () => number,
    loadPrefab: SyncPrefabResolver = NO_NESTED,
    deferred?: DeferredRecord[],
    entityFieldsOf?: PrefabEntityFields,
): { entities: ProcessedEntity[]; rootId: number; unresolved: PrefabOverride[] } {
    const result = expandWithContext(prefab, entry, { allocateId, loadPrefab, deferred, rootId: entry.id }, entityFieldsOf);
    const root = result.entities.find(e => e.id === result.rootId);
    if (root) root.parent = entry.parent;
    return result;
}

/** The inverse of {@link expandEntry}. */
export function collapseEntry(
    prefab: PrefabData,
    prefabRef: string,
    expanded: readonly ProcessedEntity[],
    rootId: number,
    sceneParent: number | null,
    loadPrefab: SyncPrefabResolver = NO_NESTED,
    entityFieldsOf?: PrefabEntityFields,
): PrefabInstanceEntry {
    return { id: rootId, parent: sceneParent, ...collapseInstance(prefab, prefabRef, expanded, loadPrefab, entityFieldsOf) };
}

/** Prepare one read-only prefab source snapshot for collapsing multiple scene instances. */
export function preparePrefabEntryCollapse(source: PrefabSource, entityFieldsOf?: PrefabEntityFields): (
    prefabRef: string, expanded: readonly ProcessedEntity[], rootId: number, sceneParent: number | null,
) => PrefabInstanceEntry {
    const baseline = collapseBaseline(source.prefab, ref => source.dependencies.get(ref) ?? null, entityFieldsOf);
    return (prefabRef, expanded, id, parent) => ({ id, parent, ...collapseAgainstBaseline(baseline, prefabRef, expanded, entityFieldsOf) });
}

// ── Apply-to-Prefab: fold a whole instance delta back into the asset ─────────

/** The structural + property parts of a delta applied by {@link applyDeltaToSource}. */
export interface SourceDelta {
    overrides: readonly PrefabOverride[];
    added: readonly AddedEntity[];
    removed: readonly PrefabEntityId[];
}

/**
 * Bake a whole instance delta into a prefab's source, the structural "Apply to Prefab": unlike `applyOverridesToSource`
 * it also inserts `added` entities and deletes `removed` subtrees (never the root). Edits to mounted members keep their
 * composed addresses; scene bindings stay on the instance. Supply the resolver to keep inherited defaults in mixed
 * lists. `source` is not mutated.
 */
export function applyDeltaToSource(source: PrefabData, delta: SourceDelta, loadPrefab?: SyncPrefabResolver,
    entityFieldsOf?: PrefabEntityFields): PrefabData {
    const { overrides, added } = sharedPrefabEdits(delta, () =>
        loadPrefab ? collapseBaseline(source, loadPrefab, entityFieldsOf) : source, entityFieldsOf);

    // A mounted or inherited entity is owned by another file. Layer its edits
    // in this asset's address space so a target in a sibling slot still resolves.
    const previouslyLayered = new Set(source.overrides?.map(o => o.prefabEntityId));
    const slots = new Set(source.entities.filter(e => e.nestedPrefab).map(e => e.prefabEntityId));
    const layered = overrides.filter(o => {
        if (o.type === 'parent') return false;
        if (o.type === 'children_order') return true;
        const separator = o.prefabEntityId.indexOf(PREFAB_ADDRESS_SEP);
        return !!source.basePrefab || previouslyLayered.has(o.prefabEntityId)
            || slots.has(separator < 0 ? o.prefabEntityId : o.prefabEntityId.slice(0, separator));
    });
    const layers = new Set(layered);
    let next = applyOverridesToSource(source, overrides.filter(o => !layers.has(o)));
    if (layered.length) next.overrides = [...(next.overrides ?? []), ...cloneJsonValue(layered)];

    // 2. Re-parent before the removed closure, as expandInstance does. A target that is only an `added` entity is
    //    left in place.
    const parentOverrides = overrides.filter((o) => o.type === 'parent');
    if (parentOverrides.length > 0) {
        const entities = next.entities.map((e) => ({ ...e, children: [...e.children] }));
        const byId = new Map<PrefabEntityId, PrefabEntityData>();
        for (const e of entities) byId.set(e.prefabEntityId, e);
        for (const o of parentOverrides) {
            const e = byId.get(o.prefabEntityId);
            if (!e || e.prefabEntityId === next.rootEntityId) continue;
            const newParent = o.value == null ? next.rootEntityId : String(o.value);
            const np = byId.get(newParent);
            if (!np || newParent === e.prefabEntityId) continue;
            if (isAncestor(byId, e.prefabEntityId, newParent)) continue; // would cycle
            if (e.parent != null) {
                const op = byId.get(e.parent);
                if (op) op.children = op.children.filter((c) => c !== e.prefabEntityId);
            }
            e.parent = newParent;
            if (!np.children.includes(e.prefabEntityId)) np.children.push(e.prefabEntityId);
        }
        next = { ...next, entities };
    }

    // 3. Removed: drop each removed subtree root + descendants (never the root),
    //    and unlink them from any parent's children list. Runs AFTER re-parenting.
    if (delta.removed.length > 0) {
        const childrenOf = new Map<PrefabEntityId, PrefabEntityId[]>();
        for (const e of next.entities) childrenOf.set(e.prefabEntityId, e.children);
        const remove = collectRemovedSubtrees(delta.removed, childrenOf, next.rootEntityId);
        if (remove.size > 0) {
            next = {
                ...next,
                entities: next.entities
                    .filter((e) => !remove.has(e.prefabEntityId))
                    .map((e) => ({ ...e, children: e.children.filter((c) => !remove.has(c)) })),
            };
        }
    }

    // 4. Added: append new entities and link each under its parent (root default).
    if (added.length > 0) {
        const entities: PrefabEntityData[] = next.entities.map((e) => ({ ...e, children: [...e.children] }));
        const byId = new Map<PrefabEntityId, PrefabEntityData>();
        for (const e of entities) byId.set(e.prefabEntityId, e);
        for (const a of added) {
            // An id already in the source (a delta applied twice) would mint a duplicate that mis-addresses every
            // future override.
            if (byId.has(a.prefabEntityId)) continue;
            const entity: PrefabEntityData = {
                prefabEntityId: a.prefabEntityId,
                name: a.name,
                parent: a.parentId ?? next.rootEntityId,
                children: [],
                components: cloneComponents([...a.components]),
                visible: a.visible,
            };
            entities.push(entity);
            byId.set(a.prefabEntityId, entity);
        }
        for (const a of added) {
            const parent = byId.get(a.parentId ?? next.rootEntityId);
            if (parent && !parent.children.includes(a.prefabEntityId)) parent.children.push(a.prefabEntityId);
        }
        next = { ...next, entities };
    }

    return next;
}

/** True if `ancestor` is on `node`'s parent chain, so re-parenting `ancestor` under `node` would make a cycle. */
function isAncestor(
    byId: Map<PrefabEntityId, PrefabEntityData>,
    ancestor: PrefabEntityId,
    node: PrefabEntityId,
): boolean {
    let cur: PrefabEntityId | null = node;
    const seen = new Set<PrefabEntityId>();
    while (cur != null && !seen.has(cur)) {
        if (cur === ancestor) return true;
        seen.add(cur);
        cur = byId.get(cur)?.parent ?? null;
    }
    return false;
}

/**
 * Build a prefab variant of `baseRef` that bakes an instance delta as its own state, where {@link applyDeltaToSource}
 * bakes into the base. A variant cannot delete a base entity, so `delta.removed` is ignored; a caller that must report
 * dropped removals inspects it first. Supply the resolver to inherit reference defaults from a nested prefab or a
 * variant base. Neither `base` nor `delta` is mutated.
 */
export function buildVariant(
    base: PrefabData,
    baseRef: string,
    name: string,
    delta: { overrides: readonly PrefabOverride[]; added: readonly AddedEntity[] },
    loadPrefab?: SyncPrefabResolver,
    entityFieldsOf?: PrefabEntityFields,
): PrefabData {
    const { overrides, added } = sharedPrefabEdits(delta, () =>
        loadPrefab ? collapseBaseline(base, loadPrefab, entityFieldsOf) : base, entityFieldsOf);
    const entities: PrefabEntityData[] = added.map((a) => ({
        prefabEntityId: a.prefabEntityId,
        name: a.name,
        // Under the instance root means under the base root for a variant.
        parent: a.parentId ?? base.rootEntityId,
        children: [],
        components: cloneComponents([...a.components]),
        visible: a.visible,
    }));
    return {
        version: base.version,
        name,
        rootEntityId: base.rootEntityId,
        basePrefab: baseRef,
        entities,
        ...(overrides.length ? { overrides: overrides.map(o => ({ ...o })) } : {}),
    };
}

// ── Authoring: live entities → a new prefab asset ───────────────────────────

/** A scene/model entity subtree, as fed to {@link extractPrefab} (id-keyed). */
export interface ExtractEntity {
    id: number;
    name: string;
    parent: number | null;
    children: number[];
    components: ComponentData[];
    visible?: boolean;
    /** Per-entity metadata the asset keeps (a root's `deferred` mark among them). */
    metadata?: Record<string, unknown>;
}

/** Capture-side twin of remapComponentEntityRefs: runtime id → prefab-local id. */
function captureEntityRefs(
    components: ComponentData[],
    idMap: Map<number, string>,
    keepExternal = false,
    entityFieldsOf?: PrefabEntityFields,
): ComponentData[] {
    const one = (value: unknown): unknown => {
        if (typeof value !== 'number') return value;
        if (idMap.has(value)) return idMap.get(value)!;      // in-subtree → stable prefab-local id
        return keepExternal ? value : INVALID_ENTITY;
    };
    for (const comp of components) mapComponentRefs(comp, one, entityFieldsOf);
    return components;
}

/** An entity-ref field pointing OUTSIDE the extracted subtree. */
export interface ExternalEntityRef {
    /** Source id of the entity holding the reference. */
    entityId: number;
    componentType: string;
    /** The entity-typed field name on that component. */
    field: string;
    /** The out-of-subtree runtime id it currently points at. */
    target: number;
}

/** The entity-ref fields in a subtree that point outside it: the refs {@link extractPrefab} clears. */
export function collectExternalEntityRefs(
    entities: readonly ExtractEntity[],
    entityFieldsOf = registeredPrefabEntityFields,
): ExternalEntityRef[] {
    const inSubtree = new Set(entities.map((e) => e.id));
    const out: ExternalEntityRef[] = [];
    for (const e of entities) {
        for (const comp of e.components) {
            for (const field of entityFieldsOf(canonicalComponentType(comp.type))) {
                const value = comp.data[field];
                for (const target of Array.isArray(value) ? value : [value]) {
                    if (isSceneTarget(target) && !inSubtree.has(target)) out.push({ entityId: e.id, componentType: comp.type, field, target });
                }
            }
        }
    }
    return out;
}

/**
 * Build a new {@link PrefabData} from a live entity subtree ("Create Prefab from selection"). An entity reference to a
 * target outside the subtree is cleared to `INVALID_ENTITY` rather than left to dangle onto an unrelated entity where the
 * prefab is instantiated; {@link collectExternalEntityRefs} lists those first.
 */
export function extractPrefab(
    entities: readonly ExtractEntity[],
    rootId: number,
    name: string,
    makeId: (sourceId: number) => PrefabEntityId = () => crypto.randomUUID(),
    entityFieldsOf?: PrefabEntityFields,
): PrefabData {
    // `makeId` gets the source id so Prefab Mode's save-back can keep each entity's prefabEntityId, and with it the
    // instances' overrides, while new entities get fresh UUIDs.
    const ordered = [...entities].sort((a, b) => (a.id === rootId ? -1 : b.id === rootId ? 1 : 0));
    const idMap = new Map<number, string>();
    ordered.forEach((e) => idMap.set(e.id, makeId(e.id)));
    const inSubtree = (sid: number | null): boolean => sid != null && idMap.has(sid);

    const prefabEntities: PrefabEntityData[] = ordered.map((e) => ({
        prefabEntityId: idMap.get(e.id)!,
        name: e.name,
        parent: e.id === rootId ? null : inSubtree(e.parent) ? idMap.get(e.parent!)! : null,
        children: e.children.filter((c) => idMap.has(c)).map((c) => idMap.get(c)!),
        components: captureEntityRefs(cloneComponents(e.components), idMap, false, entityFieldsOf),
        visible: e.visible ?? true,
        ...(e.metadata && Object.keys(e.metadata).length > 0 ? { metadata: structuredClone(e.metadata) } : {}),
    }));

    return {
        version: PREFAB_FORMAT_VERSION,
        name,
        rootEntityId: idMap.get(rootId)!,
        entities: prefabEntities,
    };
}
