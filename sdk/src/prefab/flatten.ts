// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { DEFERRED_KEY, canDefer, createPrefabRootProjector, cutToRoot, deferredBindings, isDeferredInstance, rootOverrides } from './deferred';
import type {
    PrefabData,
    PrefabEntityData,
    PrefabEntityId,
    PrefabOverride,
    ProcessedEntity,
    FlattenContext,
    FlattenResult,
} from './types';
import { isPrefabChildOrder, MAX_PREFAB_NESTING_DEPTH, PREFAB_ADDRESS_SEP } from './types';
import { cloneComponents, cloneMetadata } from './clone';
import { mapOverrideRefs, prefabRef, remapPrefabReferences, type PrefabEntityFields } from './entityRef';
import { applyOverrides, bucketOverridesByEntity } from './override';
import { duplicatePrefabId, requireAcyclicPrefabTopology, validatePrefabAssemblyTopology } from './assemblyTopology';
import { INVALID_ENTITY } from '../types';
import { orderChildren, orderEntityRowsByChildren } from '../ecs/hierarchy';

/** Prefix a nested entity's stable id with the slot it was mounted through. */
function joinAddress(slotId: PrefabEntityId, localId: PrefabEntityId): PrefabEntityId {
    return `${slotId}${PREFAB_ADDRESS_SEP}${localId}`;
}

export function flattenPrefab(
    prefab: PrefabData,
    overrides: PrefabOverride[],
    ctx: FlattenContext,
    entityFieldsOf?: PrefabEntityFields,
): FlattenResult {
    const plan = preparePrefabBindings(prefab, overrides, ctx, undefined, entityFieldsOf);
    plan.applyEdits(plan.entities);
    plan.applyChildOrders(plan.entities);
    return { entities: plan.entities, rootId: plan.rootId, unresolved: plan.unresolved };
}

interface ReferenceScope {
    ids: ReadonlyMap<PrefabEntityId, number>;
    prefix: string;
    /** A scene delta stores external references as numbers. */
    scene?: boolean;
}

interface PendingEdits {
    id: number;
    patches: PrefabOverride[];
    local: ReferenceScope;
    origins: ReadonlyMap<PrefabOverride, ReferenceScope>;
}

interface AssemblyContext extends FlattenContext {
    entityFieldsOf?: PrefabEntityFields;
    pending: PendingEdits[];
    origins: ReadonlyMap<PrefabOverride, ReferenceScope>;
    prefix: string;
    finishDeferred: Array<{ id: number; publish: () => void }>;
    removals?: NestedRemovals;
    projectRoot: ReturnType<typeof createPrefabRootProjector>;
}

interface AssembledPrefab extends FlattenResult {
    addresses: Map<PrefabEntityId, number>;
}

interface NestedRemovals {
    slots: ReadonlyMap<string, PrefabEntityId[]>;
    eager: boolean;
}

/** Scene deltas finish this same assembly after reserving ids for their added members. */
export function preparePrefabBindings(prefab: PrefabData, overrides: PrefabOverride[], ctx: FlattenContext,
    sceneIds?: Map<PrefabEntityId, number>, entityFieldsOf?: PrefabEntityFields,
    removals?: NestedRemovals) {
    const pending: PendingEdits[] = [];
    const finishDeferred: AssemblyContext['finishDeferred'] = [];
    const origins = new Map<PrefabOverride, ReferenceScope>();
    if (sceneIds) {
        const scene = { ids: sceneIds, prefix: '', scene: true };
        for (const patch of overrides) origins.set(patch, scene);
    }
    const visited = ctx.visited ? new Set(ctx.visited) : undefined;
    const projectRoot = createPrefabRootProjector();
    const result = assemblePrefab(prefab, overrides, { ...ctx, visited, entityFieldsOf, prefix: '', pending, origins, finishDeferred,
        removals, projectRoot });
    if (sceneIds) {
        for (const [address, id] of result.addresses) sceneIds.set(address, id);
    }
    function applyEdits(entities: readonly ProcessedEntity[]): void {
        const filtered = entities !== result.entities;
        const byId = pending.length > 0 || (filtered && finishDeferred.length > 0)
            ? new Map(entities.map(e => [e.id, e])) : undefined;
        for (const record of finishDeferred) {
            if (!filtered || byId?.has(record.id)) record.publish();
        }
        for (const edits of pending) {
            const target = byId?.get(edits.id);
            if (!target) continue;
            const patches = edits.patches.map(patch => {
                const owner = edits.origins.get(patch) ?? edits.local;
                const mapped = mapOverrideRefs(patch, value => {
                    if (typeof value === 'string') {
                        // Older hand-authored nested edits can name a child in its local scope.
                        return owner.ids.get(value) ?? edits.local.ids.get(value) ?? INVALID_ENTITY;
                    }
                    return owner.scene ? value : prefabRef(value, owner.ids);
                }, entityFieldsOf);
                return { ...mapped, prefabEntityId: target.prefabEntityId };
            });
            applyOverrides(target, patches);
        }
    }
    // Resolve order after structural changes, when every surviving child has an ID and parent.
    function applyChildOrders(entities: ProcessedEntity[]): void {
        let byId: Map<number, ProcessedEntity> | undefined;
        let reordered: Map<number, readonly number[]> | undefined;
        const apply = (id: number, order: readonly PrefabEntityId[], resolve: (address: PrefabEntityId) => number | undefined) => {
            const rows = byId ??= new Map(entities.map(entity => [entity.id, entity]));
            const parent = rows.get(id);
            if (!parent || parent.children.length < 2) return;
            const ids: number[] = [];
            for (const address of order) {
                const child = resolve(address);
                if (child !== undefined && rows.get(child)?.parent === id) ids.push(child);
            }
            if (!ids.length) return;
            const siblings = [...new Set(parent.children)].filter(child => rows.get(child)?.parent === id);
            parent.children = orderChildren(siblings, ids);
            (reordered ??= new Map()).set(id, parent.children);
        };
        for (const { id, patches, local, origins } of pending) {
            for (const patch of patches) {
                if (patch.type !== 'children_order' || !isPrefabChildOrder(patch.value)) continue;
                const owner = origins.get(patch) ?? local;
                if (!owner.scene) apply(id, patch.value, address => owner.ids.get(address) ?? local.ids.get(address));
            }
        }
        if (sceneIds) {
            for (const patch of overrides) {
                if (patch.type !== 'children_order' || !isPrefabChildOrder(patch.value)) continue;
                const id = sceneIds.get(patch.prefabEntityId);
                if (id !== undefined) apply(id, patch.value, address => sceneIds.get(address));
            }
        }
        if (reordered) orderEntityRowsByChildren(entities, reordered);
    }
    return { ...result, applyEdits, applyChildOrders };
}

function assemblePrefab(prefab: PrefabData, overrides: PrefabOverride[], ctx: AssemblyContext): AssembledPrefab {
    const depth = ctx.depth ?? 0;
    if (depth > MAX_PREFAB_NESTING_DEPTH) {
        throw new Error(
            `Prefab nesting depth exceeded ${MAX_PREFAB_NESTING_DEPTH}. ` +
            `Check for deep or circular nesting in: ${prefab.name}`,
        );
    }

    if (prefab.basePrefab) {
        return flattenVariant(prefab, overrides, ctx, depth);
    }
    if (prefab.overrides?.length) overrides = [...prefab.overrides, ...overrides];

    validatePrefabAssemblyTopology(prefab);

    const visited = ctx.visited ?? new Set<string>();
    // Stable identity → runtime entity id allocated by ctx.
    const idMapping = new Map<PrefabEntityId, number>();
    const local: ReferenceScope = { ids: idMapping, prefix: ctx.prefix };
    let slotOverrides: Map<PrefabEntityId, PrefabOverride[] | undefined> | undefined;

    for (const pe of prefab.entities) {
        if (pe.nestedPrefab) {
            if (overrides.length) (slotOverrides ??= new Map()).set(pe.prefabEntityId, undefined);
        } else {
            const reserved = pe.prefabEntityId === prefab.rootEntityId ? ctx.rootId : undefined;
            idMapping.set(pe.prefabEntityId, reserved ?? ctx.allocateId());
        }
    }
    // Visit the address and its prefixes in override order. A bare slot ID
    // names the mounted root, just like the full slot/root address.
    const routedPatches = slotOverrides ? new Set<PrefabOverride>() : undefined;
    if (slotOverrides && routedPatches) {
        for (const patch of overrides) {
            const address = patch.prefabEntityId;
            for (let i = address.indexOf(PREFAB_ADDRESS_SEP);;
                i = address.indexOf(PREFAB_ADDRESS_SEP, i + PREFAB_ADDRESS_SEP.length)) {
                const slot = i === -1 ? address : address.slice(0, i);
                if (slotOverrides.has(slot)) {
                    const patches = slotOverrides.get(slot);
                    if (patches) patches.push(patch);
                    else slotOverrides.set(slot, [patch]);
                    routedPatches.add(patch);
                }
                if (i === -1) break;
            }
        }
    }

    const result: ProcessedEntity[] = [];
    const overrideBuckets = bucketOverridesByEntity(overrides);
    const unresolved: PrefabOverride[] = [];

    for (const pe of prefab.entities) {
        if (pe.nestedPrefab) {
            const nestedPath = pe.nestedPrefab.prefabPath;

            if (visited.has(nestedPath)) {
                throw new Error(
                    `[Prefab] Circular reference detected: "${nestedPath}" ` +
                    `is already being instantiated in the current prefab chain`,
                );
            }

            const nestedPrefab = ctx.loadPrefab(nestedPath);
            if (!nestedPrefab) {
                throw new Error(
                    `Failed to load nested prefab: ${nestedPath}`,
                );
            }

            // Route overrides that address entities INSIDE this slot down into the
            // nested flatten. Instance deltas target nested entities by their
            // composed address (`slot/localId`); strip the slot prefix so they
            // apply in the nested prefab's own id space, and layer them after the
            // slot's authored overrides. This is what makes an instance override
            // on a nested entity survive the collapse→expand round trip.
            const slotPrefix = pe.prefabEntityId + PREFAB_ADDRESS_SEP;
            const prefix = ctx.prefix + slotPrefix;
            const origins = new Map<PrefabOverride, ReferenceScope>();
            const routed: PrefabOverride[] = [];
            const slotPatches = slotOverrides?.get(pe.prefabEntityId);
            if (slotPatches) {
                for (const patch of slotPatches) {
                    const prefabEntityId = patch.prefabEntityId === pe.prefabEntityId
                        ? nestedPrefab.rootEntityId : patch.prefabEntityId.slice(slotPrefix.length);
                    const childPatch = { ...patch, prefabEntityId };
                    origins.set(childPatch, ctx.origins.get(patch) ?? local);
                    routed.push(childPatch);
                }
            }
            const nestedOverrides = routed.length
                ? [...pe.nestedPrefab.overrides, ...routed]
                : pe.nestedPrefab.overrides;

            // DFS ancestor stack: a path counts as "visited" only while it is an
            // ancestor of the entity being flattened, so a genuine cycle still
            // throws but the SAME prefab may be mounted in several sibling slots
            // (e.g. four turrets on one ship). Pop once the branch returns.
            visited.add(nestedPath);
            // A virtual mounting (marked on the slot, on the nested prefab's root, or by an override) is made as its root alone; what
            // it would be made from is recorded for whoever opens it. A prefab that cannot be cut to its root is flattened whole and
            // cut afterwards.
            const removed = ctx.removals?.slots.get(prefix);
            const virtual = ctx.deferred !== undefined && !(ctx.removals?.eager && removed) && canDefer(nestedOverrides, nestedPrefab)
                && (pe.metadata?.[DEFERRED_KEY] === true || isDeferredInstance(nestedPrefab, nestedOverrides, ctx.loadPrefab));
            const stub = virtual ? ctx.projectRoot(nestedPrefab) : null;
            const nested = assemblePrefab(
                stub ?? nestedPrefab,
                stub ? rootOverrides(nestedPrefab, nestedOverrides) : nestedOverrides,
                {
                    ...ctx, origins, prefix, visited, depth: depth + 1,
                    rootId: pe.prefabEntityId === prefab.rootEntityId ? ctx.rootId : undefined,
                    deferred: virtual ? undefined : ctx.deferred,
                },
            );
            visited.delete(nestedPath);
            if (virtual && ctx.deferred) {
                if (!stub) nested.entities = cutToRoot(nested.entities, nested.rootId);
                nested.unresolved = [];
                const records = ctx.deferred;
                const rootAddress = nested.entities.find(e => e.id === nested.rootId)!.prefabEntityId;
                // The enclosing scene may still be allocating a sibling or an added member.
                ctx.finishDeferred.push({ id: nested.rootId, publish: () => records.push({ id: nested.rootId, prefab: nestedPath,
                    ...(removed ? { removed } : {}),
                    ...slotBindings(nestedOverrides, origins, prefix, rootAddress, nestedPrefab, nested.addresses, ctx.entityFieldsOf) }) });
            }

            // Namespace the nested subtree's stable ids by this slot so two
            // instantiations of the same prefab — or two prefabs reusing the same
            // local ids — never collide in the flattened set. Runtime `id`,
            // component data, and entity refs are untouched; only the identity
            // string used for diff/override/tag addressing is composed.
            for (const ne of nested.entities) {
                ne.prefabEntityId = joinAddress(pe.prefabEntityId, ne.prefabEntityId);
            }
            for (const [address, id] of nested.addresses) {
                if (!virtual || id === nested.rootId) idMapping.set(joinAddress(pe.prefabEntityId, address), id);
            }
            for (const o of nested.unresolved) {
                unresolved.push({ ...o, prefabEntityId: joinAddress(pe.prefabEntityId, o.prefabEntityId) });
            }

            idMapping.set(pe.prefabEntityId, nested.rootId);

            result.push(...nested.entities);
            continue;
        }

        const id = idMapping.get(pe.prefabEntityId)!;

        const entity: ProcessedEntity = {
            id,
            prefabEntityId: pe.prefabEntityId,
            name: pe.name,
            // Resolve hierarchy and component references once all slots have ids.
            parent: null,
            children: [],
            components: cloneComponents(pe.components),
            visible: pe.visible,
            ...(pe.metadata ? { metadata: cloneMetadata(pe.metadata) } : {}),
        };

        const patches = overrideBuckets.get(pe.prefabEntityId);
        if (patches) ctx.pending.push({ id, patches, local, origins: ctx.origins });
        result.push(entity);
    }

    for (const o of overrides) {
        if (idMapping.has(o.prefabEntityId)) continue;
        if (routedPatches?.has(o)) continue;
        unresolved.push(o);
    }

    const rootId = idMapping.get(prefab.rootEntityId);
    if (rootId === undefined) {
        throw new Error(
            `Failed to resolve prefab root entity "${prefab.rootEntityId}" in "${prefab.name}"`,
        );
    }

    // Resolve authored links only after nested slots have ids. Preserve the
    // children order the author serialized, including slots that were flattened
    // later; entity-array order is not sibling order.
    const byRuntimeId = new Map(result.map((e) => [e.id, e]));
    for (const pe of prefab.entities) {
        const childId = idMapping.get(pe.prefabEntityId);
        if (childId === undefined) continue;
        const entity = byRuntimeId.get(childId);
        if (!entity) continue;
        entity.parent = pe.prefabEntityId === prefab.rootEntityId ? null
            : (pe.parent !== null ? idMapping.get(pe.parent) ?? null : null);
        const authored = pe.children.map(c => idMapping.get(c)).filter((c): c is number => c !== undefined);
        if (!pe.nestedPrefab) {
            // A field can name a later slot or one of its descendants. Mounted
            // components have already resolved their own local references.
            remapPrefabReferences(entity.components, idMapping, ctx.entityFieldsOf);
            entity.children = authored;
        } else if (authored.length) {
            // A mounted root keeps its own subtree, then children authored on
            // the mounting slot. They share the same final parent.
            const present = new Set(entity.children);
            for (const id of authored) if (!present.has(id)) { present.add(id); entity.children.push(id); }
        }
    }

    return { entities: result, rootId, unresolved, addresses: idMapping };
}

/** A virtual slot reopens as its own prefab. Keep its local addresses and capture any enclosing targets by source id. */
function slotBindings(overrides: PrefabOverride[], origins: ReadonlyMap<PrefabOverride, ReferenceScope>, prefix: string,
    root: PrefabEntityId, prefab: PrefabData, addresses: ReadonlyMap<PrefabEntityId, number>, entityFieldsOf?: PrefabEntityFields) {
    let authoredIds: Set<PrefabEntityId> | undefined;
    return deferredBindings(overrides, (patch, value) => {
        const owner = origins.get(patch);
        if (!owner) {
            // Legacy asset overrides can name numeric locals, including descendants absent from a root-only stub.
            if (typeof value !== 'number' || value <= 0) return value;
            const key = String(value);
            authoredIds ??= new Set(prefab.entities.map(e => e.prefabEntityId));
            return addresses.has(key) || authoredIds.has(key) ? key : value;
        }
        const ref = typeof value === 'number' && value > 0 && !owner.scene && owner.ids.has(String(value)) ? String(value) : value;
        if (typeof ref !== 'string') return ref;
        const address = owner.prefix + ref;
        if (address + PREFAB_ADDRESS_SEP === prefix) return root;
        if (address.startsWith(prefix)) return address.slice(prefix.length);
        return owner.ids.get(ref) ?? (patch.type === 'children_order' ? undefined : ref);
    }, entityFieldsOf);
}

/**
 * Variants merge their own `entities` list onto the base before applying
 * overrides. An entry whose `prefabEntityId` matches an entry in the base
 * **replaces** that entry's authored data; an entry whose id is new gets
 * **appended** as an additional child of the base. The variant's root
 * identity must equal the base's root — variants extend, they do not
 * relocate the root.
 */
function flattenVariant(
    variant: PrefabData,
    instanceOverrides: PrefabOverride[],
    ctx: AssemblyContext,
    depth: number,
): AssembledPrefab {
    const basePath = variant.basePrefab!;
    const visited = ctx.visited ?? new Set<string>();

    if (visited.has(basePath)) {
        throw new Error(
            `[Prefab] Circular variant reference detected: "${basePath}" ` +
            `is already being instantiated in the current prefab chain`,
        );
    }

    const basePrefab = ctx.loadPrefab(basePath);
    if (!basePrefab) {
        throw new Error(`Failed to load base prefab for variant: ${basePath}`);
    }

    visited.add(basePath);

    // If the base is itself a variant, resolve its chain first so we merge
    // against a flat prefab. This preserves the pre-UUID behaviour where
    // the recursive flattenPrefab call transparently handled nested variants.
    const resolvedBase = basePrefab.basePrefab
        ? resolveVariantChain(basePrefab, ctx, depth + 1, visited)
        : basePrefab;

    const merged = mergeVariantEntities(resolvedBase, variant);

    const result = assemblePrefab(
        merged,
        instanceOverrides,
        { ...ctx, visited, depth: depth + 1 },
    );
    visited.delete(basePath); // pop the ancestor stack (see nested branch)
    return result;
}

function resolveVariantChain(
    variant: PrefabData,
    ctx: FlattenContext,
    depth: number,
    visited: Set<string>,
): PrefabData {
    if (depth > MAX_PREFAB_NESTING_DEPTH) {
        throw new Error(
            `Prefab variant chain exceeded depth ${MAX_PREFAB_NESTING_DEPTH}; ` +
            `suspected circular inheritance ending at "${variant.name}"`,
        );
    }
    const basePath = variant.basePrefab;
    if (!basePath) return variant;
    if (visited.has(basePath)) {
        throw new Error(
            `[Prefab] Circular variant reference detected: "${basePath}" ` +
            `is already being instantiated in the current prefab chain`,
        );
    }
    const base = ctx.loadPrefab(basePath);
    if (!base) {
        throw new Error(`Failed to load base prefab for variant: ${basePath}`);
    }
    visited.add(basePath);
    const resolvedBase = base.basePrefab
        ? resolveVariantChain(base, ctx, depth + 1, visited)
        : base;
    const merged = mergeVariantEntities(resolvedBase, variant);
    visited.delete(basePath); // pop after the chain is merged (DFS stack)
    return merged;
}

function mergeVariantEntities(base: PrefabData, variant: PrefabData): PrefabData {
    if (variant.rootEntityId !== base.rootEntityId) {
        throw new Error(
            `Variant "${variant.name}" rootEntityId "${variant.rootEntityId}" ` +
            `must match base "${base.name}" rootEntityId "${base.rootEntityId}". ` +
            `Variants extend the base; they do not relocate the root.`,
        );
    }

    const merged: PrefabEntityData[] = [];
    const mergedIndex = new Map<PrefabEntityId, number>();
    for (const entity of base.entities) {
        const id = entity.prefabEntityId;
        if (mergedIndex.has(id)) throw duplicatePrefabId(base, id);
        mergedIndex.set(id, merged.length);
        merged.push({ ...entity });
    }
    const baseCount = merged.length;
    const variantEntities = variant.entities ?? [];
    const variantIds = new Set<PrefabEntityId>();
    for (const ve of variantEntities) {
        const id = ve.prefabEntityId;
        if (variantIds.has(id)) throw duplicatePrefabId(variant, id);
        variantIds.add(id);
        const index = mergedIndex.get(id);
        if (index === undefined && ve.parent === null) {
            throw new Error(
                `Variant "${variant.name}" entity "${ve.prefabEntityId}" has ` +
                `parent=null but is not the root. Variant additions must attach ` +
                `to an existing entity from the base or another variant addition.`,
            );
        }
        const owned: PrefabEntityData = {
            ...ve,
            children: [...ve.children],
            components: ve.components.map(c => ({
                type: c.type,
                data: { ...c.data },
            })),
            ...(ve.metadata ? { metadata: { ...ve.metadata } } : {}),
        };
        if (index === undefined) {
            mergedIndex.set(id, merged.length);
            merged.push(owned);
        } else {
            // Replace the authored data while retaining the inherited entity's position.
            merged[index] = owned;
        }
    }

    // Pass 2: link added entities into their parents' children lists,
    // and validate referential integrity.
    const extendedChildren = new Map<PrefabEntityId, Set<PrefabEntityId>>();
    for (let index = baseCount; index < merged.length; index++) {
        const ve = merged[index];
        const parentIndex = mergedIndex.get(ve.parent!);
        if (parentIndex === undefined) {
            throw new Error(
                `Variant "${variant.name}" entity "${ve.prefabEntityId}" parent ` +
                `"${ve.parent!}" not found in base or other variant additions.`,
            );
        }
        const parent = merged[parentIndex];
        let children = extendedChildren.get(parent.prefabEntityId);
        if (!children) {
            children = new Set(parent.children);
            parent.children = [...parent.children]; // one owned copy, never mutate the base
            extendedChildren.set(parent.prefabEntityId, children);
        }
        if (!children.has(ve.prefabEntityId)) {
            children.add(ve.prefabEntityId);
            parent.children.push(ve.prefabEntityId);
        }
    }

    // Validate no cycles among the merged set before flatten downstream.
    requireAcyclicPrefabTopology(new Map(merged.map(entity => [entity.prefabEntityId, entity])), variant.name);

    return {
        version: base.version,
        name: variant.name,
        rootEntityId: base.rootEntityId,
        entities: merged,
        overrides: [...(base.overrides ?? []), ...(variant.overrides ?? [])],
        // basePrefab intentionally dropped; the merged result is no longer a
        // variant for downstream flatten purposes.
    };
}
