// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    liveAssetRebind.ts
 * @brief   Publish a replacement to the scopes that own its live bindings.
 */
import { isMeshNormal } from './discoverAssets';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { AssetScope, AssetLease } from './AssetLease';
import type { AssetFieldType } from '../scene/scene';
import { writeProjection } from '../ecs/componentProjection';
import { hasBindingDeclaration, liveAssetBindings, type LiveAssetBinding } from './liveAssetBindings';
import { boundValueOf, sameAcquisition } from './leaseBindings';
import { inheritSurfaceUse } from './surfaceTextureUses';
import { log } from '../util/logger';

type OwnerScopeResolver = (entity: Entity, create: boolean, value: number | string, preferred?: AssetScope) => AssetScope | null;

function boundRow(world: World, binding: LiveAssetBinding): Record<string, unknown> | null {
    if (!world.valid(binding.entity) || world.isDestructionPending(binding.entity)) return null;
    if (!hasBindingDeclaration(world, binding.entity, binding.component)) return null;
    return world.tryGet(binding.entity, binding.component) as Record<string, unknown> | null;
}

function writeFields(world: World, binding: LiveAssetBinding, data: Record<string, unknown>,
    fields: readonly string[], value: number | string): void {
    // Script rows can be live references. Stage the whole edit before notifying observers.
    const updated = { ...data };
    for (const field of fields) updated[field] = value;
    writeProjection(world, binding.entity, binding.component, updated);
}

function replaceFields(
    world: World, scope: AssetScope, bindings: LiveAssetBinding[], ownerOf: OwnerScopeResolver,
    oldValue: number | string, newValue: number | string,
): boolean {
    const attempted: Array<{ binding: LiveAssetBinding; fields: string[] }> = [];
    try {
        // Discovery emits each component row's fields together.
        let start = 0;
        while (start < bindings.length) {
            const binding = bindings[start];
            let end = start + 1;
            while (end < bindings.length && bindings[end].entity === binding.entity
                && bindings[end].component === binding.component) end++;
            const data = boundRow(world, binding);
            const fields: string[] = [];
            if (data) for (let i = start; i < end; i++) {
                const { field } = bindings[i];
                if (data[field] === oldValue) fields.push(field);
            }
            start = end;
            if (!data || fields.length === 0 || ownerOf(binding.entity, false, oldValue, scope) !== scope) continue;
            attempted.push({ binding, fields });
            writeFields(world, binding, data, fields, newValue);
        }
        return attempted.length > 0;
    } catch (error) {
        // Include the throwing write. An observer can throw after the component was updated.
        let transferred = false;
        for (let i = attempted.length - 1; i >= 0; i--) {
            const { binding, fields } = attempted[i];
            try {
                const data = boundRow(world, binding);
                if (!data) continue;
                const changed = fields.filter(field => data[field] === newValue);
                if (!changed.length) continue;
                // Adoption can retain the replacement and let go of the
                // outgoing generation. Only undo fields still owned here.
                const owner = ownerOf(binding.entity, false, newValue, scope);
                if (owner === scope) writeFields(world, binding, data, changed, oldValue);
                else if (owner) transferred = true;
            } catch { /* The component may have disappeared during rollback. */ }
        }
        log.warn('asset', 'live asset rebind: a binding could not be written', error);
        return transferred;
    }
}

interface OwnerBindings {
    fields: LiveAssetBinding[];
    outgoing?: AssetLease;
    added?: AssetLease;
    existing?: AssetLease;
    usesReplacement?: boolean;
}

interface ScopedBinding extends LiveAssetBinding { readonly scope: AssetScope }

function releaseHeld(scope: AssetScope, lease: AssetLease | undefined): void {
    if (!lease || !scope.forgetReplacedBinding(lease)) return;
    try { lease.release(); }
    catch (error) { log.warn('asset', 'hot-update rebind: could not dispose an unused acquisition', error); }
}

/** Borrow the acquired generation. Each scope keeps exactly the receipts its live fields still use. */
export function migrateLiveBindings(
    world: World, type: AssetFieldType, oldValue: number | string, replacement: AssetLease, ownerOf: OwnerScopeResolver, normal?: boolean,
): { moved: number; revisit: boolean } {
    const result = { moved: 0, revisit: false };
    const newValue = boundValueOf(replacement);
    if ((typeof newValue !== 'number' && typeof newValue !== 'string') || !newValue) return result;
    if (newValue === oldValue) {
        log.warn('asset', `hot-update rebind: re-acquiring "${type}" returned the same value (${String(oldValue)})`);
    }

    const owners = new Map<AssetScope, OwnerBindings>();
    const before = new Map<Entity, ScopedBinding[]>();
    for (const binding of liveAssetBindings(world, type, oldValue, newValue)) {
        const outgoing = binding.value === oldValue;
        const scope = ownerOf(binding.entity, outgoing, binding.value);
        if (!scope) continue;
        // A field already using the incoming generation can have a different owner on this same entity.
        const prior = { ...binding, scope };
        const fields = before.get(binding.entity);
        if (fields) fields.push(prior);
        else before.set(binding.entity, [prior]);
        // Both variants participate in receipt accounting. Only write this replacement's fields.
        if (!outgoing || (normal !== undefined && isMeshNormal(binding.component._name, binding.field) !== normal)) continue;
        const group = owners.get(scope);
        if (group) group.fields.push(prior);
        else owners.set(scope, { fields: [prior] });
    }
    if (!owners.size) return result;
    for (const [scope, group] of owners) {
        try {
            const outgoing = scope.bindingLease(type, oldValue);
            const existing = oldValue === newValue ? outgoing : scope.bindingLease(type, newValue);
            group.existing = existing && (sameAcquisition(existing, replacement)
                ? existing : scope.leases().find(held => sameAcquisition(held, replacement)));
            if (!group.existing) {
                const share = replacement.retain();
                if (!share) break;
                // A write may synchronously despawn its owner. Register the share before notifying the world.
                group.added = scope.addFieldLease(type, newValue, inheritSurfaceUse(outgoing, share));
            }
            // Another owner's observer may have moved these fields already. The final walk decides what is still held.
            if (outgoing && !sameAcquisition(outgoing, replacement)) group.outgoing = outgoing;
            if (oldValue === newValue || replaceFields(world, scope, group.fields, ownerOf, oldValue, newValue)) {
                result.moved++;
            }
        } catch (error) {
            log.warn('asset', 'hot-update rebind: an owner could not settle its receipts', error);
        }
    }

    // Observers may edit other fields or transfer entities during a write. Reconcile all scopes in one walk.
    for (const binding of liveAssetBindings(world, type, oldValue, newValue)) {
        const prior = before.get(binding.entity)?.find(f => f.component === binding.component && f.field === binding.field);
        const value = binding.value === newValue && prior ? prior.value : binding.value;
        const scope = ownerOf(binding.entity, false, value, prior?.scope);
        const group = scope && owners.get(scope);
        if (binding.value === newValue) {
            if (group) {
                group.added = undefined;
                group.usesReplacement = true;
            }
        } else {
            if (group) group.outgoing = undefined;
            if (normal !== undefined && isMeshNormal(binding.component._name, binding.field) !== normal) continue;
            if (!group || prior?.value !== oldValue || prior.scope !== scope) result.revisit = true;
        }
    }
    for (const [scope, group] of owners) {
        releaseHeld(scope, group.outgoing);
        if (group.existing && group.usesReplacement) scope.selectDependencyBinding(type, newValue, group.existing);
        releaseHeld(scope, group.added);
    }
    return result;
}
