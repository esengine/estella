// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    validateScene.ts
 * @brief   Scene diagnostics through the document checks prefabs share.
 *
 * A scene adds what is its own: it is a forest rather than one rooted tree, and
 * its prefab-instance entries stand in for entities not expanded yet.
 */
import {
    checkDocumentIds,
    checkDocumentTopology,
    checkParentCycle,
    checkEntityRefs,
    createEntityRefChecker,
    implicitDocumentChildren,
    type DiagnosticSink,
    type DocumentDiagnostic,
    type DocumentNode,
} from '../document/diagnostics';
import { getComponent } from '../ecs/component';
import type { PrefabInstanceEntry } from '../prefab/sceneInstance';
import { INVALID_ENTITY } from '../types';
import type { SceneData, SceneEntityData } from './scene';
import { isPrefabEntry, visitSceneEntryEntityReferences } from './sceneEntry';
import { isSceneEntityId, sceneDocumentShapeIssue } from './sceneFormat';

/** Ordinary rows already match the shared view. Supply defaults for older and compact rows. */
function sceneNodes(entities: readonly SceneEntityData[], instances: PrefabInstanceEntry[]): readonly DocumentNode[] {
    let memberAttachments: Map<number, number[]> | undefined;
    let normalized: DocumentNode[] | undefined;
    for (let i = 0; i < entities.length; i++) {
        const row = entities[i];
        if (row.parent != null && row.parentPrefabMember !== undefined) {
            memberAttachments ??= new Map();
            const children = memberAttachments.get(row.parent);
            if (children) children.push(row.id);
            else memberAttachments.set(row.parent, [row.id]);
        }
        const compact = isPrefabEntry(row);
        if (compact) instances.push(row);
        if (!compact && row.parent !== undefined && row.children != null) continue;
        normalized ??= entities.slice();
        normalized[i] = {
            id: row.id,
            parent: row.parent ?? null,
            children: row.children ?? [],
            components: compact ? [] : row.components,
            ...(compact && row.children == null ? { [implicitDocumentChildren]: true } : {}),
        };
    }
    if (memberAttachments) {
        normalized ??= entities.slice();
        for (const [i, row] of normalized.entries()) {
            if (typeof row.id !== 'number') continue;
            const children = memberAttachments.get(row.id);
            // The serialized parent is the host's ID; the actual member is materialized only during expansion.
            if (children) normalized[i] = { ...row, children: [...new Set([...row.children, ...children])] };
        }
    }
    return normalized ?? entities;
}

/** Pure and total: nothing throws, and the caller decides what a finding costs. */
export function validateScene(scene: SceneData, externalRefs?: Pick<ReadonlySet<number>, 'has'>): DocumentDiagnostic[] {
    const diags: DocumentDiagnostic[] = [];
    const push: DiagnosticSink = (code, severity, message, entityId, field): void => {
        diags.push({
            code,
            severity,
            message,
            ...(entityId !== undefined ? { entityId } : {}),
            ...(field !== undefined ? { field } : {}),
        });
    };

    const issue = sceneDocumentShapeIssue(scene);
    if (issue) {
        push(issue.code, 'error', issue.message, issue.entityId);
        return diags;
    }

    const instances: PrefabInstanceEntry[] = [];
    const nodes = sceneNodes(scene.entities, instances);
    const byId = checkDocumentIds(nodes, push);
    checkDocumentTopology(nodes, byId, push);
    checkParentCycle(byId, push);
    // Match the loader's empty handles and allow a streamed scene to address entities outside its own rows.
    const checkRef = createEntityRefChecker(byId, push,
        v => typeof v !== 'number' || v === INVALID_ENTITY || v < 0 || !!externalRefs?.has(v),
        v => v != null && !isSceneEntityId(v));
    checkEntityRefs(nodes, checkRef);
    const fieldsOf = (type: string) => getComponent(type)?.entityFields ?? [];
    for (const entry of instances) {
        visitSceneEntryEntityReferences(entry, fieldsOf, (type, field, value, index, member) => {
            // Prefab-local string addresses need the asset to resolve them. Numbers name scene entities.
            if (typeof value !== 'string') checkRef(entry.id, type, field, value, index, member);
        });
    }

    return diags;
}
