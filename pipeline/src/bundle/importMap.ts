// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    importMap.ts
 * @brief   How `esengine` resolves inside a staged realm, shared by the editor's play page and shipped games.
 *
 * A shipped game's map names only what it installs, and the export derives its payload from the map, so a page
 * that cannot reach a subsystem is a package that does not carry it. Subpaths are listed file by file: an import
 * map does not append `/index.js`.
 */
import { createHash } from 'node:crypto';
import { ESENGINE_SUBPATHS } from './esengineResolve';

/** Relative to the page. */
const STAGED = './sdk/';

/** The engine entry a lean package aliases `esengine` to. */
export const LEAN_ENTRY_FILE = 'index.lean.js';
/** The engine entry that carries every optional subsystem. */
export const FULL_ENTRY_FILE = 'index.js';

/** An import map, and what a page needs to carry it under a CSP. */
export interface EngineImportMap {
    imports: Record<string, string>;
    json: string;
    /** For the page's CSP, which allows the inline `<script type=importmap>` by hash rather than `unsafe-inline`. */
    cspHash: string;
    /** The entry bundles in sdk/dist this map names, relative to `dist`. */
    entries: string[];
}

function finish(imports: Record<string, string>): EngineImportMap {
    const json = JSON.stringify({ imports });
    return {
        imports,
        json,
        cspHash: `sha256-${createHash('sha256').update(json).digest('base64')}`,
        entries: Object.values(imports).map((t) => t.replace(/^\.\/sdk\//, '')),
    };
}

/**
 * The map for a package that installs `subpaths` on `entry`. `esengine/wasm` is
 * always named: the runtime loads the engine module through it on every target.
 */
export function engineImportMap(entry: string, subpaths: Iterable<string>): EngineImportMap {
    const imports: Record<string, string> = { esengine: STAGED + entry };
    for (const specifier of ['esengine/wasm', ...subpaths]) {
        const rel = ESENGINE_SUBPATHS[specifier];
        if (rel) imports[specifier] = STAGED + rel;
    }
    return finish(imports);
}

/** A page with nothing to resolve: the SDK is inside the bundles it loads, so no bare `esengine` reaches the browser. */
export const NO_IMPORT_MAP: EngineImportMap = finish({});

/** Every subsystem the engine has, for a realm that authors all of them. */
export const FULL_IMPORT_MAP: EngineImportMap = finish({
    esengine: STAGED + FULL_ENTRY_FILE,
    ...Object.fromEntries(
        Object.entries(ESENGINE_SUBPATHS).map(([specifier, rel]) => [specifier, STAGED + rel]),
    ),
});
