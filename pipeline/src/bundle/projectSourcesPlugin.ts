// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    projectSourcesPlugin.ts
 * @brief   What a bundle changes in the project's own sources so a compiled
 *          system and its interpreted twin compute the same thing.
 *
 * @details Two rewrites, each matching a promise the compiler makes:
 *          - `Math.sin` / `Math.cos` become the engine's `exact.sin` / `exact.cos`.
 *            ECMAScript leaves their last bits to the host, and the compiled
 *            code computes the engine's (EngineFacts `exact.replacesMath`), so
 *            the interpreted code computes the same function. Every bundle of
 *            the project does it, the editor's Play included, so a game behaves
 *            alike in the editor and in a package.
 *          - With `moduleState`, a module's shareable top-level `let`s gain the
 *            accessors a compiled system reads them through (compiler
 *            `moduleStateOfText`, the same answer the compiler lowered against).
 *
 *          The sources are the compiler's: `.ts` under `src/`. Nothing else is
 *          touched — not the engine, not a package.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import type { Loader, Plugin } from 'esbuild';
import { moduleStateOfText, type ModuleState } from '../../../compiler/src/index';
import { compiledSources } from './buildCompiledSystems';

const LOADERS: Readonly<Record<string, Loader>> = { '.ts': 'ts', '.tsx': 'tsx', '.mts': 'ts' };

/** The engine's trig, under a name no project writes. */
const EXACT = '__esExact';

/** The code appended to a module with shareable bindings. */
export function moduleStateAccessors(state: ModuleState): string {
    const members = state.fields.map(([name, kind]) =>
        `get ${name}() { return ${name}; }, set ${name}(__esValue: ${kind}) { ${name} = __esValue; }`);
    return '\n;import { registerModuleState as __esRegisterModuleState } from \'esengine\';\n'
        + `__esRegisterModuleState(${JSON.stringify(state.resource)}, { ${members.join(', ')} });\n`;
}

/**
 * `text` with every `Math.sin` and `Math.cos` reading the engine's instead, or
 * null when it has none. Found on the syntax tree, so a string or a comment
 * that spells one is left as it is.
 */
export function exactTrig(file: string, text: string): string | null {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    const spans: number[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
            && node.expression.text === 'Math' && (node.name.text === 'sin' || node.name.text === 'cos')) {
            spans.push(node.expression.getStart(source));
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    if (spans.length === 0) return null;
    let out = text;
    for (const at of spans.sort((a, b) => b - a)) out = out.slice(0, at) + EXACT + out.slice(at + 'Math'.length);
    return `${out}\n;import { exact as ${EXACT} } from 'esengine';\n`;
}

/** esbuild plugin over the sources the compiler reads, under the project `root`. */
export function projectSourcesPlugin(root: string, opts: { moduleState?: boolean } = {}): Plugin {
    const compiled = new Set(compiledSources(root).map((f) => path.resolve(f)));
    return {
        name: 'estella-project-sources',
        setup(build) {
            build.onLoad({ filter: /\.(m?ts|tsx)$/ }, async (args) => {
                if (!compiled.has(path.resolve(args.path))) return undefined;
                const original = await readFile(args.path, 'utf8');
                let text = exactTrig(args.path, original) ?? original;
                const state = opts.moduleState ? moduleStateOfText(args.path, original, root) : null;
                if (state) text += moduleStateAccessors(state);
                if (text === original) return undefined;
                return { contents: text, loader: LOADERS[path.extname(args.path)] ?? 'ts' };
            });
        },
    };
}
