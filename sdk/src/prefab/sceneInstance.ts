// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sceneInstance.ts
 * @brief   Prefab instance ⇄ scene-delta boundary (the canonical expand/collapse core)
 *
 * A prefab instance is persisted as a DELTA over its prefab asset and lives,
 * once loaded, as EXPANDED ordinary entities. This module is the lossless
 * boundary between the two, built on the engine's own prefab data layer
 * (`flattenPrefab` / `diffAgainstSource`):
 *
 *   expand:   prefab asset + delta  →  flat instance entities
 *   collapse: flat instance entities →  delta
 *
 * It is the SINGLE source for that transform — both the runtime scene loader
 * (`scene.ts` `loadSceneWithAssets`, for `play == ship`) and the editor's
 * model layer build on it, so the two never diverge.
 *
 * A `{prefab, overrides}` pair covers edits to entities; the delta also carries
 * `added` (entities added
 * under the instance) and `removed` (prefab children deleted in the instance),
 * sourced from `diffAgainstSource`'s `untracked` / `orphanedSourceIds`. Both
 * structural buckets reference entities by stable `prefabEntityId`, so the round
 * trip survives the id reallocation that `flattenPrefab` performs.
 *
 * Pure data (no World / wasm) — unit-testable as the data-loss safety net.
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
    /** Stable instance-local identity (its prefabEntityId — absent from the asset). */
    prefabEntityId: PrefabEntityId;
    name: string;
    components: ComponentData[];
    visible: boolean;
    /** Parent by stable id — a prefab entity OR another added entity; null = under the instance root. */
    parentId: PrefabEntityId | null;
}

/** The persisted form of a prefab instance: a minimal delta over the asset. */
export interface PrefabInstanceDelta {
    /** `@uuid:` ref to the prefab asset. */
    prefab: string;
    /** Property / component / name / visibility / metadata edits. */
    overrides: PrefabOverride[];
    /** Entities added under the instance (not in the asset). */
    added: AddedEntity[];
    /** Prefab children deleted in this instance (by their asset prefabEntityId). */
    removed: PrefabEntityId[];
}

/** A prefab instance as it lives in the scene FILE: a delta + where it attaches. */
export interface PrefabInstanceEntry extends PrefabInstanceDelta {
    /** The instance root's stable scene source id. */
    id: number;
    /** The instance root's scene parent (its attach point), or null = scene root. */
    parent: number | null;
    /** When present, parent names the host instance and this names its internal member. */
    parentPrefabMember?: PrefabEntityId;
    /** Fields of this instance's members that name a member of another instance. @experimental */
    prefabMemberRefs?: import('../scene/scene').PrefabMemberRef[];
}

/**
 * Expand a prefab asset + instance delta into flat instance entities, allocating
 * ids via `allocateId`. Reuses `flattenPrefab` (which applies the overrides),
 * drops `removed` prefab entities, and appends `added` entities re-linked by
 * their stable parent id. `loadPrefab` resolves nested prefab refs (callers that
 * know the prefab is flat may omit it).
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

    // Structural re-parent overrides move a prefab-origin entity BEFORE the
    // removed-closure runs, so an entity re-parented OUT of a doomed subtree
    // survives the cascade (and a pure re-parent actually takes effect). This
    // pass sees only prefab entities; a re-parent whose target is an ADDED entity
    // is left in place here and resolved in the second pass below.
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

/**
 * Resolve removal addresses once and follow the same parent links used to spawn
 * the instance. The root is the scene entry's attachment point.
 */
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
 * The pristine baseline to diff a collapsed instance against, plus each baseline
 * entity's parent (in stable-id space) for subtree-root minimisation. A FLAT
 * prefab's own `entities` list already IS that baseline (entity refs in
 * prefab-local id space); a nested prefab is flattened so its children exist in
 * composed-address space — `loadPrefab` resolves the nested refs synchronously,
 * so callers with nested prefabs must preload them.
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
// A prefab instance is ONE entry in the scene file and an expanded subtree in
// the loaded scene. The instance root keeps a stable scene id across save/load
// (other entities may parent to it); the internal entities are re-allocated each
// load.

/**
 * Expand a scene instance entry into flat entities: flatten the asset + delta,
 * pin the instance root to the entry's stable `id` (re-allocating only the
 * internal entities), and attach the root under the entry's scene `parent`.
 */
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

/**
 * Collapse an expanded instance subtree (root `rootId`, attached under
 * `sceneParent`) back to a scene entry — the inverse of {@link expandEntry}.
 */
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
 * Bake a complete instance delta into a prefab's source — the STRUCTURAL
 * "Apply to Prefab". `applyOverridesToSource` only folds property/component/
 * name/visibility/metadata edits; this also inserts `added` entities (linked
 * under their parent) and deletes `removed` subtree roots and their descendants
 * (never the prefab root), so an instance's structural changes truly enter the
 * asset. Edits to mounted members keep their composed addresses on this asset.
 * Structural changes target its own entity table. Scene bindings stay on the
 * instance. Supply the resolver to preserve inherited defaults in mixed lists.
 * Pure: `source` is not mutated.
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

    // 2. Re-parent overrides, BEFORE the removed-closure so an entity moved out
    //    of a doomed subtree survives (mirrors expandInstance). Targets among the
    //    source entities are re-linked; a target that is only an `added` entity is
    //    left in place (added is appended below and is a niche Apply case).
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
            // Identity must stay unique: an added id that already exists in the
            // source (e.g. a delta applied twice without re-diffing) would mint a
            // duplicate that mis-addresses every future override. Skip it.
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

/** Walk `node`'s parent chain in a stable-id entity map; true if `ancestor` is on
 *  it (so re-parenting `ancestor` under `node` would create a cycle). */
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
 * Build a prefab VARIANT that inherits `baseRef` and bakes an instance delta as
 * the variant's own authored state — the authoring inverse of instantiating a
 * variant, and the sibling of {@link applyDeltaToSource} (which bakes INTO the
 * base instead of layering a new variant on top). Property / component / name /
 * visibility overrides become the variant's `overrides`; entities the instance
 * ADDED become variant `entities` (appended onto the base by
 * `mergeVariantEntities`, which links them into their parent's children on
 * flatten). The variant's rootEntityId mirrors the base — variants EXTEND their
 * base, they never relocate the root.
 *
 * A variant cannot DELETE a base entity (merge only replaces / appends), so
 * `delta.removed` is not representable and is ignored here; a caller that must
 * surface dropped removals should inspect it first. Supply the resolver when
 * inheriting reference defaults from a nested prefab or a variant base. Pure: neither `base` nor
 * `delta` is mutated.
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
        // Additions attach to a base entity (or another addition); parentId=null
        // means "under the instance root", which for a variant is the base root.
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

/**
 * Build a fresh {@link PrefabData} from a live entity subtree (the inverse of
 * instantiation — "Create Prefab from selection"). Source ids are remapped to
 * stable string `prefabEntityId`s (root first → rootEntityId), parent/child
 * links are remapped within the subtree (the root detaches → parent null), and
 * components are deep-cloned so the asset owns its own data. Emits the current
 * prefab format, so no migration runs on load.
 *
 * Component fields that REFERENCE another entity (declared via the component's
 * `entityFields` metadata) are remapped to prefab-local ids when the target is
 * inside the subtree; instantiation maps them back (see remapComponentEntityRefs).
 * A reference pointing OUTSIDE the subtree cannot be expressed in the prefab, so
 * it is CLEARED (set to `INVALID_ENTITY`) rather than left as a runtime number
 * that would dangle onto an unrelated entity when the prefab is instantiated
 * elsewhere. Call {@link collectExternalEntityRefs} first to warn the user which
 * refs will be dropped.
 */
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

/**
 * List the entity-ref fields in a subtree that point OUTSIDE it — the refs that
 * {@link extractPrefab} will clear. The editor calls this before "Create Prefab"
 * to warn the user (or let them cancel) rather than silently dropping links.
 */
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

export function extractPrefab(
    entities: readonly ExtractEntity[],
    rootId: number,
    name: string,
    makeId: (sourceId: number) => PrefabEntityId = () => crypto.randomUUID(),
    entityFieldsOf?: PrefabEntityFields,
): PrefabData {
    // Root first so it reads first in the file. Ids come from `makeId(sourceId)`
    // (UUIDs by default) so a newly authored prefab's entity identities are
    // globally unique. Passing the source id lets a caller PRESERVE existing ids
    // (Prefab Mode's save-back keeps each entity's prefabEntityId so instances'
    // overrides survive) while still minting for newly-added entities.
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
