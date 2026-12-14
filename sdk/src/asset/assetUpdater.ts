// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    assetUpdater.ts
 * @brief   Content updates for {@link Assets}: check, download and verify, commit, persist, and the disk cache.
 */

import { RuntimeConfig } from '../defaults';
import type { Backend } from './Backend';
import { ManifestModel, type AddressableManifest } from './AddressableManifest';
import { diffManifests, type UpdatePlan, type UpdateFile } from './hotUpdate';
import { physicalAssetFiles, remoteAssetUrl } from './physicalAssetFiles';
import { contentHashHex } from './contentHash';
import { encodeUtf8 } from '../util/utf8';
import { getPlatform, isPlatformInitialized } from '../platform/base';
import { contentCacheFor, type CacheVersion, type ContentCacheReport, type CacheCleanupResult } from '../platform/contentCache';
import { platformGetStorageItem, platformSetStorageItem, platformRemoveStorageItem, platformWriteCacheFile } from '../platform';
import { log } from '../util/logger';
import { runWithConcurrency } from '../util/runWithConcurrency';

/** Input to {@link Assets.checkForUpdate}. */
export interface CheckForUpdateOptions {
    /** Url of the candidate (remote) manifest JSON — diffed against the active one. */
    manifestUrl: string;
    /** CDN root the candidate's `remote`-group assets are served from; remembered
     *  and applied by {@link Assets.applyUpdate}. Defaults to the current root. */
    remoteRoot?: string;
}

/** One asset {@link Assets.applyUpdate} could not deliver: `fetch` (download
 *  failed) or `integrity` (bytes' content hash ≠ the manifest's). */
export interface AssetDownloadFailure {
    path: string;
    /** `packed`: the update's manifest packs the asset, and an update downloads assets one by one. */
    reason: 'fetch' | 'integrity' | 'packed';
}

/**
 * How far an update got. Each is its own answer: an update can be running in this
 * session and still be gone on the next launch, which a single `ok` cannot say.
 */
export interface UpdateStages {
    /** Every changed asset downloaded and matched its content hash. */
    verified: boolean;
    /** This session runs on the new manifest, and its asset graph has settled on it. */
    applied: boolean;
    /** The next launch starts on it: stored, and read back. Null without a persistence key. */
    persisted: boolean | null;
    /** Every changed remote asset is in the disk cache, so the next launch reads them
     *  without the network. Null where the platform keeps no cache. */
    cached: boolean | null;
}

/** Outcome of {@link Assets.applyUpdate} — atomic: `ok` only when every changed
 *  asset downloaded + verified and the manifest was swapped. On failure nothing
 *  is applied (`updated: 0`) and `failed` lists why (rollback). */
export interface ApplyUpdateResult {
    ok: boolean;
    /** Assets with new payloads or settings in the committed manifest. */
    updated: number;
    failed: AssetDownloadFailure[];
    stages: UpdateStages;
    /** The revision this session runs on afterwards. */
    revision: string | null;
    /** The changed assets the cache refused, by url: what the next launch fetches again. */
    uncached: string[];
    /** Why nothing was attempted: no update staged (none checked, or another apply took it). */
    reason?: 'nothing-staged';
}

/** What {@link Assets.updateStatus} reports. */
export interface UpdateStatus {
    /** The revision this session runs on. */
    revision: string | null;
    /** The revision the next launch starts on, when an update was persisted. */
    persistedRevision: string | null;
    /** The update {@link Assets.checkForUpdate} staged, and what applying it downloads. */
    staged: { revision: string | null; assets: number; bytes: number } | null;
    applying: boolean;
}

interface PendingUpdate {
    model: ManifestModel;
    manifestJson: AddressableManifest;
    remoteRoot: string | null;
}

/** What the updater needs of the asset realm it updates. */
export interface AssetUpdaterHost {
    /** Resolves refs through the active manifest. */
    readonly backend: Backend;
    /** Fetches a staged path as it is, past the active manifest. */
    readonly transport: Backend;
    readonly manifest: ManifestModel | null;
    readonly remoteRoot: string | undefined;
    setManifest(manifest: AddressableManifest | ManifestModel): void;
    setRemoteRoot(url: string): void;
    mountSubpackage(group: string): Promise<void>;
    /** Swap in a verified manifest, or throw with nothing swapped. The returned step rebinds what is loaded. */
    activate(model: ManifestModel, plan: UpdatePlan, remoteRoot: string | null): () => Promise<void>;
}

export class AssetUpdater {
    /** Applies run one after another: two at once would each commit. */
    private applyChain_: Promise<unknown> = Promise.resolve();
    private applying_ = 0;
    private pendingUpdate_: PendingUpdate | null = null;
    private activeUpdate_: PendingUpdate | null = null;
    /** Storage key the active manifest persists under; null turns persistence off. */
    private persistKey_: string | null = null;
    /** The revision this package shipped, read when persistence is armed. */
    private shippedRevision_: string | null = null;
    private cacheOwner_: string | null = null;
    private cacheRollback_: CacheVersion | null = null;
    private cacheLaunch_: CacheVersion | null = null;
    private cacheLaunchRollback_: CacheVersion | null = null;

    constructor(private readonly host: AssetUpdaterHost) {}

    /**
     * Fetch a candidate manifest and diff it against the active one WITHOUT
     * applying anything — the "is there an update, and how big?" query. The
     * returned plan lists both payloads to download and assets that can reuse
     * their bytes. The candidate is staged for {@link applyUpdate}.
     */
    async checkForUpdate(options: CheckForUpdateOptions): Promise<UpdatePlan> {
        const text = await this.host.backend.fetchText(this.host.backend.resolveUrl(options.manifestUrl));
        const json = JSON.parse(text) as AddressableManifest;
        const model = ManifestModel.fromJson(json);
        const remoteRoot = options.remoteRoot ?? this.host.remoteRoot ?? null;
        const plan = this.planUpdate_(model, remoteRoot);
        this.pendingUpdate_ = { model, manifestJson: json, remoteRoot };
        await this.protectCacheVersions_();
        return plan;
    }

    /**
     * Apply the update staged by {@link checkForUpdate}, atomically: download and verify every changed asset, then
     * swap the manifest, rebind and persist. Any failure swaps nothing. No-op with nothing staged.
     */
    async applyUpdate(onProgress?: (loaded: number, total: number) => void): Promise<ApplyUpdateResult> {
        this.applying_++;
        const run = this.applyChain_.then(async () => {
            try { return await this.applyStaged_(onProgress); }
            finally { this.activeUpdate_ = null; }
        });
        this.applyChain_ = run.catch(() => {});
        try {
            return await run;
        } finally {
            this.applying_--;
        }
    }

    private async applyStaged_(onProgress?: (loaded: number, total: number) => void): Promise<ApplyUpdateResult> {
        const pending = this.pendingUpdate_;
        const revision = (): string | null => this.host.manifest?.revision() ?? null;
        const none: UpdateStages = { verified: false, applied: false, persisted: false, cached: false };
        if (!pending) {
            log.warn('asset', 'applyUpdate() called with no pending update — call checkForUpdate first');
            onProgress?.(0, 0);
            return { ok: false, updated: 0, failed: [], stages: none, revision: revision(), uncached: [], reason: 'nothing-staged' };
        }
        // Against what runs NOW, not what ran when it was checked: an apply that
        // finished in between moved the base, and its assets need no second download.
        const plan = this.planUpdate_(pending.model, pending.remoteRoot);
        const downloads = plan.downloadFiles;
        const root = pending.remoteRoot ?? undefined;
        this.activeUpdate_ = pending;
        await this.protectCacheVersions_();

        // Downloads and verifies without touching the active manifest; content-addressed urls overwrite
        // nothing, so a failure rolls back.
        const failed: AssetDownloadFailure[] = [];
        const uncached: string[] = [];
        let cacheable = false;
        let done = 0;
        onProgress?.(0, downloads.length);
        const tasks = downloads.map((c) => async (): Promise<void> => {
            const got = await this.fetchAndVerify_(c, pending.model, root);
            if (got.failure) failed.push({ path: c.path, reason: got.failure });
            if (got.cache !== 'unsupported' && got.cache !== undefined) cacheable = true;
            if (got.cache === 'failed') uncached.push(got.url);
        });
        await runWithConcurrency(tasks, RuntimeConfig.preloadConcurrency, () => {
            onProgress?.(++done, downloads.length);
        });

        if (failed.length > 0) {
            log.warn('asset', `applyUpdate: ${failed.length}/${downloads.length} asset(s) failed — update rolled back (manifest unchanged)`);
            return { ok: false, updated: 0, failed, stages: none, revision: revision(), uncached: [] };
        }

        const rollback = this.cacheVersion_(this.host.manifest, this.host.remoteRoot, 'rollback');
        // Protect both sides before committing: a crash may still boot the old persisted manifest.
        const previousRollback = this.cacheRollback_;
        let rebind: () => Promise<void>;
        this.cacheRollback_ = rollback;
        try {
            await this.protectCacheVersions_(this.cacheVersion_(pending.model, root, 'current'));
            rebind = this.host.activate(pending.model, plan, pending.remoteRoot);
        } catch (err) {
            this.cacheRollback_ = previousRollback;
            throw err;
        }
        // A newer check staged while this one downloaded stays staged.
        if (this.pendingUpdate_ === pending) this.pendingUpdate_ = null;
        await rebind();
        const persisted = this.persistActiveManifest_(pending.manifestJson);
        // Until storage accepts the new manifest, the previous next-launch
        // version AND its rollback must remain pinned across subsequent updates.
        if (persisted === true) {
            this.cacheLaunch_ = this.cacheVersion_(pending.model, root, 'retained');
            this.cacheLaunchRollback_ = rollback ? { ...rollback, reason: 'retained' } : null;
        }
        await this.protectCacheVersions_().catch(e => log.warn('asset', 'updated content is protected but its cache index could not be refreshed', e));
        if (persisted !== true) {
            log.warn('asset', persisted === false
                ? 'applyUpdate: the update runs now, but was not stored — the next launch starts on the previous version'
                : 'applyUpdate: no persistence key (restorePersistedUpdate was never called), so the next launch starts on what shipped');
        }
        return {
            ok: true, updated: plan.changedAssets.length + plan.reconfiguredAssets.length, failed: [], revision: revision(), uncached,
            stages: { verified: true, applied: true, persisted, cached: cacheable ? uncached.length === 0 : null },
        };
    }

    /** Which revision runs, which one the next launch starts on, and what is staged. */
    updateStatus(): UpdateStatus {
        const pending = this.pendingUpdate_;
        const plan = pending ? this.planUpdate_(pending.model, pending.remoteRoot) : null;
        return {
            revision: this.host.manifest?.revision() ?? null,
            persistedRevision: this.persistedRevision_(),
            staged: plan ? {
                revision: plan.toRevision, assets: plan.downloadFiles.length, bytes: plan.totalBytes,
            } : null,
            applying: this.applying_ > 0,
        };
    }

    /**
     * Persist future updates under `key` and restore one a prior run stored, so boot works offline. Returns true if
     * one was made active. Call before the first scene loads.
     */
    restorePersistedUpdate(key: string): boolean {
        this.persistKey_ = key;
        // What this package shipped: an update stored against any other package is
        // older than what the player now has installed.
        this.shippedRevision_ = this.host.manifest?.revision() ?? null;
        const raw = platformGetStorageItem(key);
        if (!raw) return false;
        try {
            const parsed = JSON.parse(raw) as { manifest: AddressableManifest; remoteRoot?: string | null; base?: string | null; cacheRollback?: CacheVersion | null };
            if (parsed.base === undefined || parsed.base !== this.shippedRevision_) {
                log.info('asset', `a stored update (${parsed.manifest?.revision ?? '?'}) was made for another package `
                    + `(${parsed.base ?? 'unknown'}, this one ships ${this.shippedRevision_ ?? 'none'}) — starting on what shipped`);
                platformRemoveStorageItem(key);
                return false;
            }
            this.host.setManifest(parsed.manifest);
            if (parsed.remoteRoot) this.host.setRemoteRoot(parsed.remoteRoot);
            if (parsed.cacheRollback && typeof parsed.cacheRollback.revision === 'string'
                && Array.isArray(parsed.cacheRollback.keys) && parsed.cacheRollback.keys.every(k => typeof k === 'string')) {
                this.cacheRollback_ = { ...parsed.cacheRollback, reason: 'rollback' };
                this.cacheLaunchRollback_ = { ...this.cacheRollback_, reason: 'retained' };
            }
            void this.protectCacheVersions_().catch(e => log.warn('asset', 'cache protection could not be persisted', e));
            return true;
        } catch (e) {
            log.warn('asset', 'failed to restore persisted manifest', e);
            return false;
        }
    }

    /** Disk cache statistics, distinct from texture/audio residency budgets.
     * A scan reconciles interrupted writes/deletes; unknown files stay pinned. */
    async diskCacheReport(rescan = false): Promise<ContentCacheReport> {
        if (!isPlatformInitialized()) return { capability: 'unavailable', usedBytes: null, indexBytes: null,
            protectedBytes: null, reclaimableBytes: null, entries: [], versions: [] };
        // Keep in-memory protection even at quota: requiring an index write
        // before showing/cleaning a full disk would make it impossible to free.
        await this.protectCacheVersions_().catch(e => log.warn('asset', 'cache protection is active but its index could not be stored', e));
        return { ...await contentCacheFor(getPlatform()).report(rescan), owner: this.cacheOwner_ ?? undefined };
    }

    /** Preview by default; execution recomputes LRU against current protections. */
    async cleanDiskCache(budgetBytes: number, execute = false): Promise<CacheCleanupResult> {
        if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 0) throw Error('cache budget must be a non-negative safe integer');
        await this.diskCacheReport();
        if (!isPlatformInitialized()) return { report: await this.diskCacheReport(), budgetBytes,
            candidates: [], releaseBytes: 0, remainingBytes: null, budgetMet: null, removed: [], failed: [] };
        const result = await contentCacheFor(getPlatform()).cleanup(budgetBytes, execute);
        result.report.owner = this.cacheOwner_ ?? undefined;
        return result;
    }

    /** Keep an older downloaded build, independently of the rolling rollback. */
    async retainDiskCacheVersion(revision: string, retain = true): Promise<ContentCacheReport> {
        await this.diskCacheReport();
        if (!isPlatformInitialized() || !this.cacheOwner_) throw Error('cache management unavailable');
        const cache = contentCacheFor(getPlatform());
        await cache.retainVersion(this.cacheOwner_, revision, retain);
        return { ...await cache.report(), owner: this.cacheOwner_ };
    }

    private planUpdate_(model: ManifestModel, nextRoot: string | null): UpdatePlan {
        return diffManifests(this.host.manifest, model, { current: this.host.remoteRoot, next: nextRoot });
    }

    /** Download and verify one changed asset against the pending manifest and root. */
    private async fetchAndVerify_(
        c: UpdateFile, model: ManifestModel, root: string | undefined,
    ): Promise<{ url: string; failure?: AssetDownloadFailure['reason']; cache?: 'stored' | 'failed' | 'unsupported' }> {
        const mode = model.bundleMode(c.group);
        const remote = mode === 'remote';
        // An export with hot update configured does not pack; a manifest that does
        // was built for a package that is not updated, and is refused rather than
        // fetched as files that do not exist.
        if (c.kind === 'pack') return { url: c.path, failure: 'packed' };
        // The candidate supplies a staged path. Resolving it against the active
        // manifest would send a move from CDN to package back to the old CDN.
        const path = remote ? remoteAssetUrl(c.path, root) : c.path;
        const url = this.host.transport.resolveUrl(path);
        try {
            if (mode === 'lazy') await this.host.mountSubpackage(c.group);
            const buf = await this.host.transport.fetchBinary(url);
            if ((c.kind === 'streamTail' && c.size > 0 && buf.byteLength !== c.size)
                || (c.contentHash && contentHashHex(new Uint8Array(buf)) !== c.contentHash)) {
                return { url, failure: 'integrity' };
            }
            // Verified, content-addressed bytes go to the disk cache keyed by the
            // immutable CDN url, so the next launch reads them offline. A refused
            // write does not fail the update; it is reported as not cached.
            return { url, cache: remote ? await platformWriteCacheFile(url, buf) : undefined };
        } catch {
            return { url, failure: 'fetch' };
        }
    }

    private cacheVersion_(model: ManifestModel | null, root: string | undefined, reason: CacheVersion['reason']): CacheVersion | null {
        if (!model) return null;
        const urls = new Set<string>();
        for (const { group, asset } of model.entries()) {
            if (model.bundleMode(group) !== 'remote') continue;
            for (const file of physicalAssetFiles(asset)) {
                if (!root && !/^https?:\/\//i.test(file.path)) continue;
                const url = this.host.backend.resolveUrl(remoteAssetUrl(file.path, root));
                if (/^https?:\/\//i.test(url)) urls.add(url);
            }
        }
        const keys = [...urls];
        return { revision: model.revision() ?? contentHashHex(encodeUtf8(JSON.stringify(keys))), reason, keys };
    }

    private async protectCacheVersions_(current?: CacheVersion | null): Promise<void> {
        if (!isPlatformInitialized()) return;
        const cache = contentCacheFor(getPlatform());
        if (cache.capability() !== 'managed') return;
        this.cacheOwner_ ??= `assets:${this.persistKey_ ?? this.host.remoteRoot ?? 'package'}`;
        this.cacheLaunch_ ??= this.cacheVersion_(this.host.manifest, this.host.remoteRoot, 'retained');
        const versions = [current ?? this.cacheVersion_(this.host.manifest, this.host.remoteRoot, 'current'),
            this.cacheRollback_, this.cacheLaunch_, this.cacheLaunchRollback_];
        for (const update of [this.pendingUpdate_, this.activeUpdate_]) if (update) {
            versions.push(this.cacheVersion_(update.model, update.remoteRoot ?? undefined, 'pending'));
        }
        await cache.protect(this.cacheOwner_, versions.filter((v): v is CacheVersion => v !== null));
    }

    /** True once stored and read back; a store can drop a write without throwing.
     *  Null with no persistence key. */
    private persistActiveManifest_(json: AddressableManifest): boolean | null {
        if (!this.persistKey_) return null;
        const value = JSON.stringify({ manifest: json, remoteRoot: this.host.remoteRoot ?? null, base: this.shippedRevision_, cacheRollback: this.cacheRollback_ });
        try {
            platformSetStorageItem(this.persistKey_, value);
            return platformGetStorageItem(this.persistKey_) === value;
        } catch (e) {
            log.warn('asset', 'failed to persist updated manifest', e);
            return false;
        }
    }

    private persistedRevision_(): string | null {
        const raw = this.persistKey_ ? platformGetStorageItem(this.persistKey_) : null;
        if (!raw) return null;
        try {
            return (JSON.parse(raw) as { manifest?: AddressableManifest }).manifest?.revision ?? null;
        } catch {
            return null;
        }
    }
}
