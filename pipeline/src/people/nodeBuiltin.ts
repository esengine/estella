// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  nodeBuiltin.ts
 * @brief Loads Node built-ins lazily, at use rather than import.
 *
 * The editor window loads the model-step table to validate sources; a static `node:fs` import would break its bundle.
 */
type Builtins = { 'node:fs': typeof import('node:fs'); 'node:path': typeof import('node:path'); 'node:zlib': typeof import('node:zlib'); 'node:crypto': typeof import('node:crypto'); 'node:os': typeof import('node:os') };

export function nodeBuiltin<K extends keyof Builtins>(name: K): Builtins[K] {
    const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
    const found = get ? get(name) : undefined;
    if (!found) throw new Error('MakeHuman\'s template is read from disk: a person is made where there is one, in Node, and not in a page');
    return found as Builtins[K];
}
