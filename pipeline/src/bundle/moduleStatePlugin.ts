// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    moduleStatePlugin.ts
 * @brief   Appends to each project module the accessors compiled systems share
 *          its top-level `let`s through.
 *
 * @details A compiled system reads `let timer = 0` as a field of a writable
 *          resource named for the module; the runtime fills that resource from
 *          these accessors before the call and writes it back after. Which
 *          bindings qualify is the compiler's `moduleStateOfText`, the same
 *          answer the compiler lowered against, so the two cannot disagree.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Loader, Plugin } from 'esbuild';
import { moduleStateOfText, type ModuleState } from '../../../compiler/src/index';
import { compiledSources } from './buildCompiledSystems';

const LOADERS: Readonly<Record<string, Loader>> = { '.ts': 'ts', '.tsx': 'tsx', '.mts': 'ts' };

/** The code appended to a module with shareable bindings. */
export function moduleStateAccessors(state: ModuleState): string {
    const members = state.fields.map(([name, kind]) =>
        `get ${name}() { return ${name}; }, set ${name}(__esValue: ${kind}) { ${name} = __esValue; }`);
    return '\n;import { registerModuleState as __esRegisterModuleState } from \'esengine\';\n'
        + `__esRegisterModuleState(${JSON.stringify(state.resource)}, { ${members.join(', ')} });\n`;
}

/** esbuild plugin: for the sources the compiler reads, under the project `root`. */
export function moduleStatePlugin(root: string): Plugin {
    const compiled = new Set(compiledSources(root).map((f) => path.resolve(f)));
    return {
        name: 'estella-module-state',
        setup(build) {
            build.onLoad({ filter: /\.(m?ts|tsx)$/ }, async (args) => {
                if (!compiled.has(path.resolve(args.path))) return undefined;
                const text = await readFile(args.path, 'utf8');
                const state = moduleStateOfText(args.path, text, root);
                if (!state) return undefined;
                return { contents: text + moduleStateAccessors(state), loader: LOADERS[path.extname(args.path)] ?? 'ts' };
            });
        },
    };
}
