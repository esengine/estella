// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ScriptGraphAssetLoader.ts
 * @brief   Loads a `.esgraph`, compiles it once per generation and publishes it on its slot.
 * @details Prefabs it may spawn and graphs it calls are acquired here, since spawn nodes cannot wait; a
 *          callee's declaration gives the caller's pins.
 */
import type { AssetLoader, LoadContext, RegistryAssetLoader, ScriptGraphResult } from '../AssetLoader';
import type { RegistryEra } from '../registryAssets';
import { compileAgainstRegistry } from '../../logic/ScriptGraphAgent';
import {
    scriptGraphCallRefs, scriptGraphPrefabRefs, signatureOf, type ScriptGraphSignature,
} from '../../logic/nodes';
import type { ScriptGraph } from '../../logic/types';
import { log } from '../../util/logger';

export class ScriptGraphAssetLoader implements AssetLoader<ScriptGraphResult> {
    readonly type = 'scriptgraph';
    readonly bindsTextures = true;
    readonly extensions = ['.esgraph'];

    readonly registry: RegistryAssetLoader<ScriptGraphResult> = {
        prepare: async (path: string, ctx: LoadContext): Promise<RegistryEra<ScriptGraphResult>> => {
            const text = await ctx.loadText(ctx.catalog.getBuildPath(path));
            const graph = JSON.parse(text) as ScriptGraph;
            const signatures = new Map<string, ScriptGraphSignature>();
            for (const ref of scriptGraphCallRefs(graph)) {
                try {
                    const called = await ctx.acquireAsset<ScriptGraphResult>(this.type, ref);
                    if (called.value.signature) signatures.set(ref, called.value.signature);
                } catch (e) {
                    // Reported, not thrown: a graph that will not load leaves its
                    // call sites unmakeable and every other node still running.
                    log.warn('logic', `${path}: graph "${ref}" did not load: ${String(e)}`);
                }
            }
            const compiled = compileAgainstRegistry(graph, signatures);
            for (const ref of scriptGraphPrefabRefs(graph)) {
                try {
                    compiled.prefabs.set(ref, (await ctx.preparePrefab!(ref)).value);
                } catch (e) {
                    // Reported, not thrown: one unspawnable prefab must not take
                    // the whole graph — every other node in it still runs.
                    log.warn('logic', `${path}: prefab "${ref}" did not prepare: ${String(e)}`);
                }
            }
            return { published: compiled, value: { graphId: path, signature: signatureOf(graph) } };
        },
    };
}
