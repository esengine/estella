// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  nodeBuiltin.ts — Node's own modules, asked for when they are used and not when a file is loaded.
 *
 *        The model steps are one table, and an editor's window loads that table to check a source it will hand to a thread
 *        to bake. A step that reads a template from disk would bring `node:fs` into the window's bundle with it, where
 *        there is none, and the window would not build. Asked for through this, the module is found where the step runs.
 */
type Builtins = { 'node:fs': typeof import('node:fs'); 'node:path': typeof import('node:path'); 'node:zlib': typeof import('node:zlib'); 'node:crypto': typeof import('node:crypto'); 'node:os': typeof import('node:os') };

export function nodeBuiltin<K extends keyof Builtins>(name: K): Builtins[K] {
    const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
    const found = get ? get(name) : undefined;
    if (!found) throw new Error('MakeHuman\'s template is read from disk: a person is made where there is one, in Node, and not in a page');
    return found as Builtins[K];
}
