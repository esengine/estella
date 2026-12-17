// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ScriptGraphAgent.ts
 * @brief   ScriptGraphAgent component + the compiled-graph store.
 *
 * The entity carries the reference and the plugin does the ticking, so the component stays serializable.
 */

import { registeredAssetFields } from '../asset/registeredAssetFields';
import { defineComponent } from '../ecs/component';
import { aiRegistry } from '../ai/fsm/AiContext';
import { ensureBuiltinAiRegistrations } from '../ai/builtins';
import { ensureBuiltinScriptNodes } from './builtinNodes';
import { compileScriptGraph, type CompiledScriptGraph } from './ScriptGraphRunner';
import { scriptCatalog, signatureOf, type ScriptGraphSignature } from './nodes';
import type { ScriptGraph } from './types';

export interface ScriptGraphAgentData {
    /** Key of the graph to run: a `registerScriptGraph` name or a `.esgraph` path. */
    graph: string;
}

export const ScriptGraphAgent = defineComponent<ScriptGraphAgentData>('ScriptGraphAgent', {
    graph: '',
}, {
    assetFields: [registeredAssetFields.ScriptGraphAgent],
});

/**
 * Installs the engine's own verbs first: the compile happens at asset prepare, which can precede any plugin's
 * build. `signatures` is what the graphs this one calls declare.
 */
export function compileAgainstRegistry(
    graph: ScriptGraph,
    signatures?: ReadonlyMap<string, ScriptGraphSignature>,
): CompiledScriptGraph {
    ensureBuiltinAiRegistrations();
    ensureBuiltinScriptNodes();
    const catalog = scriptCatalog(aiRegistry, signatures);
    return compileScriptGraph(graph, {
        ...catalog,
        // Graphs registered in code answer for themselves, so two can call each other without a loader.
        graphSignature: (ref) => catalog.graphSignature(ref) ?? storedSignature(ref),
    });
}

/** Process-wide. A `.esgraph` does not land here: it belongs to the realm that loaded it, asked first. */
const graphStore = new Map<string, CompiledScriptGraph>();

export function registerScriptGraph(key: string, graph: ScriptGraph): CompiledScriptGraph {
    const compiled = compileAgainstRegistry(graph);
    graphStore.set(key, compiled);
    return compiled;
}

export function getScriptGraph(key: string): CompiledScriptGraph | undefined {
    return graphStore.get(key);
}

function storedSignature(ref: string): ScriptGraphSignature | null {
    const compiled = graphStore.get(ref);
    return compiled ? signatureOf(compiled.graph) : null;
}

/** What the schedule reads to learn this system's reach. */
export function allScriptGraphs(): Iterable<CompiledScriptGraph> {
    return graphStore.values();
}

/** For tests and hot reload. */
export function clearScriptGraphStore(): void {
    graphStore.clear();
}
