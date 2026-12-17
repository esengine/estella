// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    types.ts
 * @brief   `.esgraph` — the authored shape of a script graph.
 *
 * Nothing compiles it, so the graph the editor runs and the graph the package ships are the same bytes. A node's
 * ports are deliberately absent from the file: they come from its kind, its registered name or the graph it
 * calls, so an old file cannot keep drawing a port its verb no longer has.
 */

/** `exec` is the control wire; the rest are data. */
export type ScriptValueType = 'exec' | 'bool' | 'number' | 'string' | 'entity' | 'any';

/** Also the form a literal is stored in. */
export type ScriptValue = boolean | number | string | null;

export interface ScriptPort {
    /** Unique within its node and side. Also the fallback label. */
    name: string;
    type: ScriptValueType;
    label?: string;
}

export interface ScriptGraphNode {
    id: string;
    /** Built-in node kind (`flow.branch`, `event.start`, …) or `'call'`. */
    kind: string;
    /** For `kind: 'call'`. */
    ref?: string;
    /**
     * Values for unwired input ports, plus the literals that shape a node (an `event.on` type, a `flow.sequence`
     * pin count). Keyed by port id.
     */
    literals?: Record<string, ScriptValue>;
    /** Editor canvas position. */
    x?: number;
    y?: number;
}

export interface ScriptGraphEdge {
    id: string;
    from: string;
    /** Output port id on `from`. */
    fromPort: string;
    to: string;
    /** Input port id on `to`. */
    toPort: string;
}

/** Lives on the graph, not the call, so every caller is redrawn when the signature changes. */
export interface ScriptGraphPort {
    name: string;
    type: Exclude<ScriptValueType, 'exec'>;
    label?: string;
    /** What an unwired input carries. */
    default?: ScriptValue;
}

/** Declared by the asset, valued per entity. */
export interface ScriptGraphVariable {
    name: string;
    type: Exclude<ScriptValueType, 'exec' | 'any'>;
    default?: ScriptValue;
}

export interface ScriptGraph {
    version: string;
    name?: string;
    /** A `graph.call` elsewhere gets these as its pins. The graph is callable only with a `graph.input` node. */
    inputs?: ScriptGraphPort[];
    outputs?: ScriptGraphPort[];
    variables?: ScriptGraphVariable[];
    nodes: ScriptGraphNode[];
    edges: ScriptGraphEdge[];
}


export const SCRIPT_GRAPH_VERSION = '1.0';

/** An empty graph, the shape "New Script Graph" writes. */
export function emptyScriptGraph(name?: string): ScriptGraph {
    return { version: SCRIPT_GRAPH_VERSION, ...(name ? { name } : {}), nodes: [], edges: [] };
}

/**
 * One answer for the editor (refuses the drag) and the loader (reports the file). `any` accepts and is
 * accepted; `exec` only ever meets `exec`.
 */
export function canConnect(from: ScriptValueType, to: ScriptValueType): boolean {
    if (from === 'exec' || to === 'exec') return from === to;
    if (from === 'any' || to === 'any') return true;
    if (from === to) return true;
    // Widening only, where the reading side cannot be surprised.
    if (to === 'string') return from === 'number' || from === 'bool';
    if (to === 'bool') return from === 'number';
    if (to === 'number') return from === 'bool' || from === 'entity';
    return false;
}

/** The runtime half of {@link canConnect}. */
export function coerceValue(value: ScriptValue, type: ScriptValueType): ScriptValue {
    if (value === null || type === 'any' || type === 'exec') return value;
    switch (type) {
        case 'number':
        case 'entity': {
            if (typeof value === 'number') return value;
            if (typeof value === 'boolean') return value ? 1 : 0;
            const n = Number(value);
            return Number.isFinite(n) ? n : 0;
        }
        case 'bool':
            return typeof value === 'boolean' ? value : Boolean(value);
        case 'string':
            return typeof value === 'string' ? value : String(value);
    }
}

export function defaultForType(type: ScriptValueType): ScriptValue {
    switch (type) {
        case 'number': return 0;
        case 'entity': return 0;
        case 'bool': return false;
        case 'string': return '';
        default: return null;
    }
}
