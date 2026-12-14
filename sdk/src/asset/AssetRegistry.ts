// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AssetRegistry.ts
 * @brief   Maps stable asset UUIDs (`@uuid:<v4>`) to file paths and importer settings, so renames break no ref.
 * @details Pure data: populate with `loadManifest()` / `addEntries()`.
 */

/** Prefix that distinguishes a UUID ref from a raw path in serialized data. */
export const UUID_REF_PREFIX = '@uuid:';

/** UUID v4 regex — 8-4-4-4-12 lowercase hex. Generators use crypto.randomUUID(). */
export const UUID_V4_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One row in the registry: the UUID, its current path on disk, the asset
 * type (`"texture"`, `"audio"`, ...) and the free-form importer settings
 * parsed out of the `.meta` sidecar.
 */
export interface AssetEntry {
    uuid: string;
    path: string;
    type: string;
    importer?: Record<string, unknown>;
}

/**
 * Runtime-shipped manifest format. The build step (or editor host) scans
 * every `.meta` file in the project and emits this shape; the SDK loads
 * it once at startup to populate the registry.
 */
export interface AssetManifest {
    version: '1.0';
    entries: AssetEntry[];
}

/** True for an asset UUID ref: `"@uuid:<v4>"`, or the bare UUID that older prefabs stored. */
export function isUuidRef(ref: unknown): ref is string {
    if (typeof ref !== 'string') return false;
    if (ref.startsWith(UUID_REF_PREFIX)) {
        return UUID_V4_REGEX.test(ref.slice(UUID_REF_PREFIX.length));
    }
    return UUID_V4_REGEX.test(ref);
}

/**
 * Extract the UUID out of either ref form, or null if `ref` is not a UUID
 * ref. The returned UUID is lower-cased for consistent map lookup.
 */
export function extractUuid(ref: unknown): string | null {
    if (typeof ref !== 'string') return null;
    const body = ref.startsWith(UUID_REF_PREFIX)
        ? ref.slice(UUID_REF_PREFIX.length)
        : ref;
    if (!UUID_V4_REGEX.test(body)) return null;
    return body.toLowerCase();
}

/** Key in a host's asset index. An explicit prefix can also address older, non-UUID keys. */
export function assetRefId(ref: string): string | null {
    if (ref.startsWith(UUID_REF_PREFIX)) return ref.slice(UUID_REF_PREFIX.length).toLowerCase();
    return UUID_V4_REGEX.test(ref) ? ref.toLowerCase() : null;
}

/** Normalize project path separators while preserving locators and query data. */
export function normalizeAssetPathSeparators(ref: string): string {
    if (!ref.includes('\\') || /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(ref)) return ref;
    const suffix = ref.search(/[?#]/);
    if (suffix < 0) return ref.replace(/\\/g, '/');
    return ref.slice(0, suffix).replace(/\\/g, '/') + ref.slice(suffix);
}

/** The candidate indexed filename behind a local URL spelling. Keep locators intact. */
export function localAssetPathWithoutSuffix(ref: string): string {
    const suffix = ref.search(/[?#]/);
    if (suffix <= 0 || /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(ref)) return ref;
    return ref.slice(0, suffix);
}

function indexedLocalAssetPath(ref: string, indexedPaths?: Pick<ReadonlySet<string>, 'has'>): string {
    const portable = normalizeAssetPathSeparators(ref);
    if (!indexedPaths) return portable;
    const local = localAssetPathWithoutSuffix(portable);
    return local !== portable && !indexedPaths.has(portable.replace(/^\//, '')) && indexedPaths.has(local.replace(/^\//, ''))
        ? local : portable;
}

/** Resolve against lower-case index keys and, when supplied, registered filenames. */
export function resolveIndexedAssetRef(ref: string, paths: ReadonlyMap<string, string>, indexedPaths?: Pick<ReadonlySet<string>, 'has'>): string | null {
    const id = assetRefId(ref);
    return id === null ? indexedLocalAssetPath(ref, indexedPaths) : paths.get(id) ?? null;
}

/** Build a `"@uuid:..."` serialized ref. Validates the UUID shape. */
export function makeUuidRef(uuid: string): string {
    if (!UUID_V4_REGEX.test(uuid)) {
        throw new Error(`makeUuidRef: invalid UUID "${uuid}"`);
    }
    return UUID_REF_PREFIX + uuid.toLowerCase();
}

export class AssetRegistry {
    private byUuid_ = new Map<string, AssetEntry>();
    private byPath_ = new Map<string, AssetEntry>();

    /** Number of registered assets. */
    get size(): number {
        return this.byUuid_.size;
    }

    /** Register one entry; a same-uuid entry is replaced. Throws on a malformed entry. */
    addEntry(entry: AssetEntry): void {
        if (!entry || typeof entry !== 'object') {
            throw new Error('AssetRegistry.addEntry: entry must be an object');
        }
        if (!UUID_V4_REGEX.test(entry.uuid)) {
            throw new Error(
                `AssetRegistry.addEntry: invalid uuid "${entry.uuid}" for path "${entry.path}"`,
            );
        }
        if (typeof entry.path !== 'string' || entry.path.length === 0) {
            throw new Error(
                `AssetRegistry.addEntry: missing path for uuid "${entry.uuid}"`,
            );
        }

        const uuid = entry.uuid.toLowerCase();
        const normalized: AssetEntry = {
            uuid,
            path: entry.path,
            type: entry.type,
            importer: entry.importer,
        };

        // If this UUID existed under a different path, drop the stale path mapping.
        const prior = this.byUuid_.get(uuid);
        if (prior && prior.path !== normalized.path) {
            this.byPath_.delete(prior.path);
        }

        this.byUuid_.set(uuid, normalized);
        this.byPath_.set(normalized.path, normalized);
    }

    /**
     * Register many entries. Invalid entries throw immediately and leave
     * prior valid ones in place (no transactional rollback — caller
     * should sanitize the manifest before handing it over).
     */
    addEntries(entries: readonly AssetEntry[]): void {
        for (const entry of entries) {
            this.addEntry(entry);
        }
    }

    /** Load a manifest produced by the build/scan tool. */
    loadManifest(manifest: AssetManifest): void {
        if (manifest.version !== '1.0') {
            throw new Error(
                `AssetRegistry.loadManifest: unsupported version "${manifest.version}"`,
            );
        }
        this.addEntries(manifest.entries);
    }

    /** Remove a single entry by UUID. Returns true if it was present. */
    removeByUuid(uuid: string): boolean {
        const key = uuid.toLowerCase();
        const entry = this.byUuid_.get(key);
        if (!entry) return false;
        this.byUuid_.delete(key);
        this.byPath_.delete(entry.path);
        return true;
    }

    /** Full lookup by UUID. Returns null if unknown. */
    resolveUuid(uuid: string): AssetEntry | null {
        return this.byUuid_.get(uuid.toLowerCase()) ?? null;
    }

    /** Convenience: just the path for a UUID, or null. */
    uuidToPath(uuid: string): string | null {
        return this.byUuid_.get(uuid.toLowerCase())?.path ?? null;
    }

    /** Reverse lookup: which UUID is bound to this path, if any. */
    pathToUuid(path: string): string | null {
        return this.byPath_.get(path)?.uuid ?? null;
    }

    /** Reverse lookup with full entry. */
    getEntryByPath(path: string): AssetEntry | null {
        return this.byPath_.get(path) ?? null;
    }

    /** All entries of a given `.meta` type (`"texture"`, `"audio"`, ...). */
    getAllByType(type: string): AssetEntry[] {
        const out: AssetEntry[] = [];
        for (const entry of this.byUuid_.values()) {
            if (entry.type === type) out.push(entry);
        }
        return out;
    }

    /** Resolve a prefixed or bare UUID to its registered path. Unknown IDs return null. */
    resolveRef(ref: string): string | null {
        const id = assetRefId(ref);
        return id === null ? indexedLocalAssetPath(ref, this.byPath_) : this.byUuid_.get(id)?.path ?? null;
    }

    /** Iterate all entries. Stable across consecutive calls with no mutations. */
    entries(): AssetEntry[] {
        return Array.from(this.byUuid_.values());
    }

    /** Drop everything. Mainly for tests. */
    clear(): void {
        this.byUuid_.clear();
        this.byPath_.clear();
    }
}
