// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    source.ts
 * @brief   Load a prefab and the documents it depends on, once per pass.
 */
import { collectNestedPrefabPaths, preloadNestedPrefabs } from './collect';
import { migratePrefabData } from './migrate';
import type { PrefabData } from './types';

/** The asset and the versions of its bases and nested prefabs used by one expansion. */
export interface PrefabSource {
    readonly prefab: PrefabData;
    readonly dependencies: ReadonlyMap<string, PrefabData>;
}

export class PrefabSourceUnavailable extends Error {
    constructor(readonly ref: string, cause?: unknown) {
        super(`Could not load prefab "${ref}"${cause instanceof Error ? `: ${cause.message}` : ''}`);
    }
}

/** Capture the sources already resident when constructing or updating an editor instance. */
export function capturePrefabSource(prefab: PrefabData, resolve: (ref: string) => PrefabData | null): PrefabSource {
    const dependencies = new Map<string, PrefabData>();
    collectNestedPrefabPaths(prefab, ref => {
        const asset = resolve(ref);
        if (!asset) throw new PrefabSourceUnavailable(ref);
        dependencies.set(ref, asset);
        return asset;
    });
    return { prefab, dependencies };
}

/** One scene read. Root inspection and full expansion use the same migrated documents. */
export function createPrefabSourceReader(load: (ref: string) => Promise<unknown>): {
    readDocument: (ref: string) => Promise<PrefabData>;
    readSource: (ref: string, onReference?: (ref: string) => void) => Promise<PrefabSource>;
} {
    const documents = new Map<string, Promise<PrefabData>>();
    const sources = new Map<string, { pending: Promise<PrefabSource>; visited: Set<string> }>();
    const readDocument = (ref: string): Promise<PrefabData> => {
        let pending = documents.get(ref);
        if (!pending) {
            pending = (async () => {
                try {
                    const data = await load(ref);
                    if (data) return migratePrefabData(data).data;
                } catch (error) {
                    throw new PrefabSourceUnavailable(ref, error);
                }
                throw new PrefabSourceUnavailable(ref);
            })();
            documents.set(ref, pending);
        }
        return pending;
    };
    const readSource = (ref: string, onReference?: (ref: string) => void): Promise<PrefabSource> => {
        let entry = sources.get(ref);
        if (!entry) {
            const visited = new Set<string>();
            const pending = (async () => {
                const prefab = await readDocument(ref);
                const dependencies = new Map<string, PrefabData>();
                await preloadNestedPrefabs(prefab, readDocument, dependencies, visited);
                return { prefab, dependencies };
            })();
            entry = { pending, visited };
            sources.set(ref, entry);
        }
        const { pending, visited } = entry;
        if (!onReference) return pending;
        return pending.finally(() => {
            onReference(ref);
            for (const dependency of visited) if (dependency !== ref) onReference(dependency);
        });
    };
    return { readDocument, readSource };
}

/** Each referenced document, including a failed read, is resolved once for the pass. */
export function createPrefabSourceLoader(load: (ref: string) => Promise<PrefabData | null>): (ref: string) => Promise<PrefabSource> {
    return createPrefabSourceReader(load).readSource;
}
