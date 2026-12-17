// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nodes.ts
 * @brief   What a node's pins are — the one answer the interpreter and the
 *          canvas both read.
 *
 * Only kinds the registry cannot express live here (entries, flow, variables, literals). Everything else is an
 * ordinary registered name, so a project or plugin extends the vocabulary exactly the way the engine does.
 */

import type { AiOutputDef, AiParamDef } from '../ai/fsm/registry';
import type { ScriptGraph, ScriptGraphNode, ScriptGraphPort, ScriptPort, ScriptValueType } from './types';

/**
 * The registry, narrowed to what a shape needs. The editor's catalog satisfies it too, with names the open
 * project registered that the editor's own realm never executes.
 */
export interface ScriptVerbCatalog {
    hasAction(name: string): boolean;
    getActionParams(name: string): readonly AiParamDef[];
    getActionOutputs(name: string): readonly AiOutputDef[];
    isActionPure(name: string): boolean;
    /** Null where this build has no such graph. Pins come from the graph, so a changed signature redraws callers. */
    graphSignature(ref: string): ScriptGraphSignature | null;
}

export interface ScriptGraphSignature {
    inputs: readonly ScriptGraphPort[];
    outputs: readonly ScriptGraphPort[];
}

/** It carries the node a call arrives at; declared ports alone would let a caller fall straight through. */
export function isCallableGraph(graph: ScriptGraph): boolean {
    return graph.nodes.some((n) => n.kind === 'graph.input');
}

/**
 * Two sources because they have two owners: a verb is a process-wide registration, a graph is an asset of the
 * realm that loaded it.
 */
export function scriptCatalog(
    verbs: Omit<ScriptVerbCatalog, 'graphSignature'>,
    signatures?: ReadonlyMap<string, ScriptGraphSignature>,
): ScriptVerbCatalog {
    return {
        hasAction: (name) => verbs.hasAction(name),
        getActionParams: (name) => verbs.getActionParams(name),
        getActionOutputs: (name) => verbs.getActionOutputs(name),
        isActionPure: (name) => verbs.isActionPure(name),
        graphSignature: (ref) => signatures?.get(ref) ?? null,
    };
}

export function signatureOf(graph: ScriptGraph): ScriptGraphSignature {
    return { inputs: graph.inputs ?? [], outputs: graph.outputs ?? [] };
}

function portOfSignature(p: ScriptGraphPort): ScriptPort {
    return { name: p.name, type: p.type, label: p.label };
}

export interface ScriptNodeShape {
    /** Pure nodes have none. */
    execIn: boolean;
    /** In display order. */
    execOut: readonly string[];
    inputs: readonly ScriptPort[];
    outputs: readonly ScriptPort[];
    /** May be pulled on demand, in any order. */
    pure: boolean;
    /** Which occasion lights the node, for entry nodes. */
    entry?: 'start' | 'update' | 'destroy' | 'event';
}

export const THEN = 'then';

function portOfParam(p: AiParamDef): ScriptPort {
    return { name: p.name, type: p.type === 'enum' ? 'string' : p.type, label: p.label };
}

function portOfOutput(o: AiOutputDef): ScriptPort {
    return { name: o.name, type: o.type, label: o.label };
}

const NO_PORTS: readonly ScriptPort[] = [];

function entry(outputs: readonly ScriptPort[], occasion: ScriptNodeShape['entry']): ScriptNodeShape {
    return { execIn: false, execOut: [THEN], inputs: NO_PORTS, outputs, pure: false, entry: occasion };
}

const PAYLOAD_TYPES = new Set<ScriptValueType>(['number', 'bool', 'string', 'entity', 'any']);
const PAYLOAD_RESERVED = new Set(['target', 'other']);

/**
 * The `payload` literal: `name:type` pairs separated by commas (`amount:number, who:entity`). A field with no
 * type is `any`; an unknown type, a repeated name, or `target`/`other` is left out.
 */
export function eventPayloadPorts(node: ScriptGraphNode): ScriptPort[] {
    if (node.kind !== 'event.on') return [];
    const raw = node.literals?.payload;
    if (typeof raw !== 'string' || !raw.trim()) return [];
    const ports: ScriptPort[] = [];
    const seen = new Set<string>();
    for (const part of raw.split(',')) {
        const [name = '', type = 'any'] = part.split(':').map((s) => s.trim());
        if (!name || seen.has(name) || PAYLOAD_RESERVED.has(name) || !PAYLOAD_TYPES.has(type as ScriptValueType)) continue;
        seen.add(name);
        ports.push({ name, type: type as ScriptValueType });
    }
    return ports;
}

const LITERAL_KINDS: Record<string, ScriptValueType> = {
    'lit.number': 'number',
    'lit.bool': 'bool',
    'lit.string': 'string',
};

function variableType(graph: ScriptGraph, name: unknown): ScriptValueType {
    if (typeof name !== 'string') return 'any';
    return graph.variables?.find((v) => v.name === name)?.type ?? 'any';
}

/** Authored, not inferred from wires: an unwired pin the author added must survive a reload. */
export function sequenceCount(node: ScriptGraphNode): number {
    const raw = node.literals?.count;
    const n = typeof raw === 'number' ? Math.floor(raw) : 2;
    return Math.max(1, Math.min(16, n));
}

/** Null for an unknown kind, which is reported, never treated as a no-op. */
export function describeNode(
    node: ScriptGraphNode,
    graph: ScriptGraph,
    catalog: ScriptVerbCatalog,
): ScriptNodeShape | null {
    switch (node.kind) {
        case 'event.start':
            return entry(NO_PORTS, 'start');
        case 'event.update':
            return entry([{ name: 'dt', type: 'number' }], 'update');
        case 'event.destroy':
            return entry(NO_PORTS, 'destroy');
        case 'event.on':
            // `other` is who else the event named (a physics contact's partner, 0 for nobody).
            return entry([
                { name: 'target', type: 'entity' },
                { name: 'other', type: 'entity' },
                ...eventPayloadPorts(node),
            ], 'event');

        case 'flow.branch':
            return {
                execIn: true, execOut: ['true', 'false'],
                inputs: [{ name: 'cond', type: 'bool' }], outputs: NO_PORTS, pure: false,
            };
        case 'flow.sequence':
            return {
                execIn: true,
                execOut: Array.from({ length: sequenceCount(node) }, (_, i) => String(i)),
                inputs: NO_PORTS, outputs: NO_PORTS, pure: false,
            };
        case 'flow.while':
            return {
                execIn: true, execOut: ['body', 'done'],
                inputs: [{ name: 'cond', type: 'bool' }], outputs: NO_PORTS, pure: false,
            };
        case 'flow.delay':
            return {
                execIn: true, execOut: [THEN],
                inputs: [{ name: 'seconds', type: 'number' }], outputs: NO_PORTS, pure: false,
            };

        case 'entity.spawn':
            // Built in: a name in the shared registry cannot reach the prefabs this graph prepared.
            return {
                execIn: true, execOut: [THEN],
                inputs: [
                    { name: 'x', type: 'number' },
                    { name: 'y', type: 'number' },
                    { name: 'parent', type: 'entity' },
                ],
                outputs: [{ name: 'entity', type: 'entity' }],
                pure: false,
            };

        case 'graph.input':
            // Where a call arrives. Not an entry: the caller lights it, no occasion does.
            return {
                execIn: false, execOut: [THEN], inputs: NO_PORTS,
                outputs: (graph.inputs ?? []).map(portOfSignature), pure: false,
            };
        case 'graph.output':
            // Where a call returns. Control stops: what follows is the caller's next node.
            return {
                execIn: true, execOut: [],
                inputs: (graph.outputs ?? []).map(portOfSignature), outputs: NO_PORTS, pure: false,
            };
        case 'graph.call': {
            // Built in, like `entity.spawn`: a graph is an asset of its realm, and the registry is process-wide.
            const signature = catalog.graphSignature(graphCallRef(node));
            if (!signature) return null;
            return {
                execIn: true, execOut: [THEN],
                inputs: signature.inputs.map(portOfSignature),
                outputs: signature.outputs.map(portOfSignature),
                pure: false,
            };
        }

        case 'var.get':
            return {
                execIn: false, execOut: [], inputs: NO_PORTS,
                outputs: [{ name: 'value', type: variableType(graph, node.literals?.name) }],
                pure: true,
            };
        case 'var.set':
            return {
                execIn: true, execOut: [THEN],
                inputs: [{ name: 'value', type: variableType(graph, node.literals?.name) }],
                outputs: NO_PORTS, pure: false,
            };

        case 'call': {
            const ref = node.ref;
            if (!ref || !catalog.hasAction(ref)) return null;
            const pure = catalog.isActionPure(ref);
            return {
                execIn: !pure,
                execOut: pure ? [] : [THEN],
                inputs: catalog.getActionParams(ref).map(portOfParam),
                outputs: catalog.getActionOutputs(ref).map(portOfOutput),
                pure,
            };
        }
    }

    const literal = LITERAL_KINDS[node.kind];
    if (literal) {
        return {
            execIn: false, execOut: [], inputs: NO_PORTS,
            outputs: [{ name: 'value', type: literal }], pure: true,
        };
    }
    return null;
}

/** For the editor palette. `call` and `graph.call` are not here: they are listed the way verbs are. */
export const BUILTIN_NODE_KINDS: readonly string[] = [
    'event.start', 'event.update', 'event.destroy', 'event.on',
    'flow.branch', 'flow.sequence', 'flow.while', 'flow.delay',
    'entity.spawn',
    'graph.input', 'graph.output',
    'var.get', 'var.set',
    'lit.number', 'lit.bool', 'lit.string',
];

/** The one reader of the literal, so the compile step and the loader agree on which refs a graph needs. */
export function spawnPrefabRef(node: ScriptGraphNode): string {
    return node.kind === 'entity.spawn' ? String(node.literals?.prefab ?? '') : '';
}

/** Deduplicated, in document order. */
export function scriptGraphPrefabRefs(graph: ScriptGraph): string[] {
    return refsOf(graph, spawnPrefabRef);
}

/** The one reader of the literal, as {@link spawnPrefabRef} is. */
export function graphCallRef(node: ScriptGraphNode): string {
    return node.kind === 'graph.call' ? String(node.literals?.graph ?? '') : '';
}

/** Deduplicated, in document order. */
export function scriptGraphCallRefs(graph: ScriptGraph): string[] {
    return refsOf(graph, graphCallRef);
}

function refsOf(graph: ScriptGraph, of: (node: ScriptGraphNode) => string): string[] {
    const out: string[] = [];
    for (const node of graph.nodes) {
        const ref = of(node);
        if (ref && !out.includes(ref)) out.push(ref);
    }
    return out;
}
