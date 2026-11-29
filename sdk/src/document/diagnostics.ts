// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What is wrong with an authored document, said the same way for all of
 *        them.
 *
 *        A scene and a prefab are the same shape of thing — entities with ids,
 *        a parent/children topology, components, references between them — and
 *        break in the same ways. The checks that find those breaks belong to
 *        neither format: they take a view of the document and return findings,
 *        so every gate that reads one (editor open, runtime load, cook, CI)
 *        judges by the same rules.
 *
 *        Pure and total: nothing here throws. The caller decides what a finding
 *        costs.
 */
import { getComponent } from '../ecs/component';
import { entityRefPath } from '../ecs/entityRefField';
import { canonicalComponentType } from '../scene/legacyComponents';
import { duplicateDocumentIdMessage, quoteDocumentId as quote } from './topology';
export { checkParentCycle } from './topology';

/** An id as an authored document spells it. Scenes count; prefabs name. */
export type DocumentEntityId = string | number;

export type DocumentDiagnosticSeverity = 'error' | 'warning';

/** One structured problem found in an authored document. */
export interface DocumentDiagnostic {
    /** Stable machine code (kebab-case), e.g. `duplicate-id`, `parent-cycle`. */
    code: string;
    severity: DocumentDiagnosticSeverity;
    /** One-line human-readable explanation. */
    message: string;
    /** The entity the problem is on, when applicable. */
    entityId?: DocumentEntityId;
    /** The component type / `Comp.field` / metadata key involved, when applicable. */
    field?: string;
}

/** How a finding is recorded. Formats pass their own so they can add their own. */
export type DiagnosticSink = (
    code: string,
    severity: DocumentDiagnosticSeverity,
    message: string,
    entityId?: DocumentEntityId,
    field?: string,
) => void;

/** @internal A normalized node whose format allows the reverse links to be omitted. */
export const implicitDocumentChildren = Symbol();

/** One entity of a document, in the terms every format shares. */
export interface DocumentNode {
    id: DocumentEntityId;
    parent: DocumentEntityId | null;
    children: readonly DocumentEntityId[];
    [implicitDocumentChildren]?: true;
    components: readonly { type: string; data: Record<string, unknown> }[];
}

/** @internal Index wide immutable link lists once; short lists need no index. */
export function createChildLookup<Id extends DocumentEntityId>(): (children: readonly Id[], id: Id) => boolean {
    let indexes: Map<readonly Id[], ReadonlySet<Id>> | undefined;
    return (children, id) => {
        // Numeric comparisons stay cheap further into a list than prefab string IDs.
        if (children.length <= 8 || (children.length <= 32 && typeof id === 'number')) return children.includes(id);
        indexes ??= new Map();
        let index = indexes.get(children);
        if (!index) { index = new Set(children); indexes.set(children, index); }
        return index.has(id);
    };
}

/**
 * Ids are unique, and no entity carries the same component twice. A repeated id
 * is the finding nothing downstream can work around: a loader keying by id keeps
 * whichever came last, and every reference to it lands elsewhere in silence.
 * Returns the id→node index the later passes read.
 */
export function checkDocumentIds(
    nodes: readonly DocumentNode[],
    push: DiagnosticSink,
): Map<DocumentEntityId, DocumentNode> {
    const byId = new Map<DocumentEntityId, DocumentNode>();
    for (const node of nodes) {
        if (byId.has(node.id)) {
            push('duplicate-id', 'error', duplicateDocumentIdMessage(node.id), node.id);
        } else {
            byId.set(node.id, node);
        }
        const components = node.components;
        if (components.length < 2) continue;
        // Short lists are cheaper to scan directly; larger lists need a set to stay linear.
        const types = components.length > 4 ? new Set([components[0].type]) : undefined;
        for (let i = 1; i < components.length; i++) {
            const { type } = components[i];
            let repeated: boolean;
            if (types) {
                repeated = types.has(type);
                types.add(type);
            } else {
                let earlier = 0;
                while (earlier < i && components[earlier].type !== type) earlier++;
                repeated = earlier < i;
            }
            if (repeated) {
                push('duplicate-component', 'error',
                    `entity ${quote(node.id)} has more than one "${type}" component`, node.id, type);
            }
        }
    }
    return byId;
}

/**
 * Parent and children agree with each other, and both name entities that exist.
 *
 * Formats that allow omitted reverse links can mark them in the normalized view.
 */
export function checkDocumentTopology(
    nodes: readonly DocumentNode[],
    byId: ReadonlyMap<DocumentEntityId, DocumentNode>,
    push: DiagnosticSink,
): void {
    const hasChild = createChildLookup<DocumentEntityId>();
    for (const node of nodes) {
        if (node.parent !== null) {
            const parent = byId.get(node.parent);
            if (!parent) {
                push('missing-parent', 'error',
                    `entity ${quote(node.id)} parent ${quote(node.parent)} does not exist`, node.id);
            } else if (!hasChild(parent.children, node.id) && !parent[implicitDocumentChildren]) {
                push('inconsistent-topology', 'error',
                    `entity ${quote(node.id)} claims parent ${quote(node.parent)} but that parent's children omit it`, node.id);
            }
        }
        for (const childId of node.children) {
            const child = byId.get(childId);
            if (!child) {
                push('missing-child', 'error',
                    `entity ${quote(node.id)} lists child ${quote(childId)} which does not exist`, node.id, String(childId));
            } else if (child.parent !== node.id) {
                push('inconsistent-topology', 'error',
                    `entity ${quote(node.id)} lists ${quote(childId)} as a child but its parent points elsewhere`, node.id, String(childId));
            }
        }
    }
}

/**
 * Entity-reference fields point at entities of this document.
 *
 * A warning, not an error: a reference to something the author deleted leaves a
 * document that still loads, with one field reading empty.
 */
export function createEntityRefChecker(
    byId: Pick<ReadonlyMap<DocumentEntityId, DocumentNode>, 'has'>,
    push: DiagnosticSink,
    isEmptyOrExternalRef: (value: DocumentEntityId) => boolean,
    isInvalidListSlot?: (value: unknown) => boolean,
) {
    return (id: DocumentEntityId, type: string, field: string, ref: unknown, index?: number, member?: string): void => {
        const invalidSlot = index !== undefined && isInvalidListSlot?.(ref);
        if (!invalidSlot && ((typeof ref !== 'string' && typeof ref !== 'number') || byId.has(ref) || isEmptyOrExternalRef(ref))) return;
        const path = entityRefPath(type, field, index);
        const owner = `entity ${quote(id)}` + (typeof member === 'string' ? ` member ${quote(member)}` : '');
        if (invalidSlot) {
            push('invalid-entity-ref', 'warning',
                `${owner} field "${path}" must contain an entity ID or an empty reference`, id, path);
        } else {
            push('dangling-entity-ref', 'warning',
                `${owner} field "${path}" references ${quote(ref as DocumentEntityId)}, which is not in the document`, id, path);
        }
    };
}

/** Walk the declared entity fields in ordinary component records. */
export function checkEntityRefs(nodes: readonly DocumentNode[], check: ReturnType<typeof createEntityRefChecker>): void {
    // All rows in one validation use the same component registry.
    const fieldsByType = new Map<string, readonly string[]>();
    for (const node of nodes) {
        for (const c of node.components) {
            let fields = fieldsByType.get(c.type);
            if (!fields) {
                fields = getComponent(canonicalComponentType(c.type))?.entityFields ?? [];
                fieldsByType.set(c.type, fields);
            }
            if (fields.length === 0) continue;
            for (const field of fields) {
                const value = c.data[field];
                const refs = Array.isArray(value) ? value : undefined;
                const count = refs?.length ?? 1;
                for (let i = 0; i < count; i++) check(node.id, c.type, field, refs ? refs[i] : value, refs ? i : undefined);
            }
        }
    }
}
