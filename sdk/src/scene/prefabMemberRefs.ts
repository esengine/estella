// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Entity fields that name a member inside a prefab instance. The file gives a member no id - the loader allocates
 *        one - so such a field holds the instance's id and the row's `prefabMemberRefs` names the member, as
 *        `parentPrefabMember` does for a parent. The editor writes them when it collapses instances; the runtime and the
 *        editor read them once the instances are expanded.
 */
import { mapComponentRefs, mapOverrideRefs, registeredPrefabEntityFields, type PrefabEntityFields } from '../prefab/entityRef';
import { INVALID_ENTITY } from '../types';
import { log } from '../util/logger';
import { canonicalComponentType } from './legacyComponents';
import type { PrefabMemberRef, SceneComponentData, SceneEntityData } from './scene';
import { isPrefabEntry, visitSceneEntryEntityReferences, type SceneEntry } from './sceneEntry';
import type { PrefabAttachmentMembers } from './sceneHierarchy';

type MemberRefVisit = (type: string, field: string, ref: unknown, index?: number, holder?: string) => unknown;

function sameSlot(ref: PrefabMemberRef, type: string, field: string, index?: number, holder?: string): boolean {
    return ref.component === canonicalComponentType(type) && ref.field === field && ref.index === index && ref.holder === holder;
}

/** The instances named through member references, and the instances whose own members hold one. Both expand whole. */
export function prefabMemberRefInstances(authored: readonly SceneEntry[], fieldsOf: PrefabEntityFields = registeredPrefabEntityFields,
    into = new Set<number>()): Set<number> {
    for (const row of authored) {
        const refs = row.prefabMemberRefs;
        if (!refs?.length) continue;
        if (isPrefabEntry(row)) into.add(row.id);
        visitSceneEntryEntityReferences(row, fieldsOf, (type, field, ref, index, holder) => {
            if (typeof ref === 'number' && refs.some(r => sameSlot(r, type, field, index, holder))) into.add(ref);
        });
    }
    return into;
}

/** Map every entity reference one scene row authors, the parts of a prefab instance entry included. Returns a copy. */
export function mapSceneEntryEntityReferences<T extends SceneEntry>(entry: T, fieldsOf: PrefabEntityFields, map: MemberRefVisit): T {
    const component = (row: SceneComponentData, holder?: string): SceneComponentData => {
        const copy = { ...row, data: { ...row.data } };
        mapComponentRefs(copy, (value, field, index) => map(row.type, field, value, index, holder), fieldsOf);
        return copy;
    };
    if (!isPrefabEntry(entry)) return { ...entry, components: (entry.components ?? []).map(row => component(row)) };
    return {
        ...entry,
        overrides: entry.overrides.map(patch => mapOverrideRefs(patch, (value, field, index) =>
            map(patch.componentType ?? patch.componentData?.type ?? '', field, value, index, patch.prefabEntityId), fieldsOf)),
        added: entry.added.map(member => ({ ...member, components: member.components.map(row => component(row, member.prefabEntityId)) })),
    };
}

/** The value a member reference's slot holds on an expanded row. */
export function prefabMemberRefSlot(row: SceneEntityData, ref: PrefabMemberRef): unknown {
    const component = row.components?.find(c => canonicalComponentType(c.type) === ref.component);
    const value = component?.data?.[ref.field];
    return ref.index === undefined ? value : Array.isArray(value) ? value[ref.index] : undefined;
}

function writeSlot(row: SceneEntityData, ref: PrefabMemberRef, entity: number): SceneEntityData {
    return {
        ...row,
        components: row.components.map(c => {
            if (canonicalComponentType(c.type) !== ref.component) return c;
            const value = c.data[ref.field];
            const next = ref.index === undefined ? entity
                : Array.isArray(value) ? value.map((v, i) => i === ref.index ? entity : v) : value;
            return { ...c, data: { ...c.data, [ref.field]: next } };
        }),
    };
}

/**
 * Point each member reference at the member the loader made, in place. `membersByHost` holds the members of every instance
 * {@link prefabMemberRefInstances} named. A member the instance no longer has is no entity. A reference whose instance did
 * not expand stays on its row when `keepUnavailable` is set (the editor saves it again), and names the instance otherwise.
 */
export function joinScenePrefabMemberRefs(rows: SceneEntityData[], authored: readonly SceneEntry[],
    membersByHost: PrefabAttachmentMembers, keepUnavailable = false): void {
    let index: Map<number, number> | undefined;
    for (const entry of authored) {
        const refs = entry.prefabMemberRefs;
        if (!refs?.length) continue;
        index ??= new Map(rows.map((row, i) => [row.id, i]));
        const compact = isPrefabEntry(entry);
        const kept = new Map<number, PrefabMemberRef[]>();
        const touched = new Set<number>();
        for (const ref of refs) {
            const holder = compact ? (ref.holder === undefined ? undefined : membersByHost.get(entry.id)?.get(ref.holder)) : entry.id;
            const i = holder === undefined ? undefined : index.get(holder);
            if (i === undefined) continue;
            touched.add(i);
            const host = prefabMemberRefSlot(rows[i]!, ref);
            const members = typeof host === 'number' ? membersByHost.get(host) : undefined;
            if (!members) {
                if (keepUnavailable) {
                    const list = kept.get(i);
                    if (list) list.push(ref);
                    else kept.set(i, [ref]);
                }
                continue;
            }
            const member = members.get(ref.member);
            if (member === undefined) {
                log.warn('scene', `Entity ${entry.id} names member "${ref.member}" of prefab instance ${String(host)} in `
                    + `${ref.component}.${ref.field}, which the instance no longer has; the field names no entity`);
            }
            rows[i] = writeSlot(rows[i]!, ref, member ?? INVALID_ENTITY);
        }
        for (const i of touched) {
            const { prefabMemberRefs: _refs, ...row } = rows[i]!;
            const left = kept.get(i);
            rows[i] = left ? { ...row, prefabMemberRefs: left } as SceneEntityData : row as SceneEntityData;
        }
    }
}
