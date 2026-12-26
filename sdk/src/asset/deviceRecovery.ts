// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    deviceRecovery.ts
 * @brief   GPU content of one asset realm that no file load owns: refills after a lost device, and geometry and
 *          textures built at run time.
 */

import { TextureContent, textureContentName } from '../wasm';
import type { CppResourceManager } from '../wasm';
import { requireResourceManager, getResourceManager, evictTextureDimensions, textureRefill } from '../wasm/resourceManager';
import { logicalTextureKey, type TextureLoader } from './loaders/TextureLoader';
import type { MeshAssetLoader } from './loaders/MeshAssetLoader';
import type { AssetLoadServices } from './AssetLoader';
import type { ParsedTextureImportSettings } from './textureImportSettings';
import type { MeshData } from './meshFormat';
import { bindingFile } from './manifestBinding';
import { log } from '../util/logger';
import { disposeAll } from '../util/disposeAll';
import { recoverDevice, getDeviceStatus, DeviceStatus } from '../render/renderer';

interface MeshRecoverySource {
    readonly owner: DeviceRecovery;
    readonly loader: MeshAssetLoader;
    pending?: Promise<boolean>;
}

const PROGRAM_LINK_WAIT_MS = 30_000;

/** Mesh handles are per resource pool, so realms sharing one see each other's sources. */
const meshOwnersByPool = new WeakMap<CppResourceManager, Map<number, MeshRecoverySource>>();

/** What recovery needs of the asset realm it serves. */
export interface DeviceRecoveryHost {
    readonly textures: TextureLoader;
    readonly epoch: number;
    readonly releasing: boolean;
    readonly boundResourceManager: CppResourceManager | null | undefined;
    assertLoading(epoch?: number): void;
    loadContext(): AssetLoadServices;
    textureBinding(ref: string): { path: string; settings?: ParsedTextureImportSettings };
    meshLoader(): MeshAssetLoader | null;
    meshPath(handle: number): string | null;
}

export class DeviceRecovery {
    /** Geometry built at run time, by handle: it has no file, so the data itself is kept for replay. */
    private builtMeshes_ = new Map<number, MeshData>();
    private borrowedMeshes_ = new Set<number>();
    private meshOwners_?: Map<number, MeshRecoverySource>;
    private builtTextures_ = new Set<number>();
    private textureManager_: CppResourceManager | null = null;

    constructor(private readonly host: DeviceRecoveryHost) {}

    /** The texture loader is bound to the first resource manager it uploads to. */
    claimTextureManager(rm: CppResourceManager): void {
        this.textureManager_ ??= rm;
        if (rm !== this.textureManager_) throw new Error('Resource manager changed while loading a texture');
    }

    /** Teardown steps that give back everything built here. */
    releaseSteps(): (() => void)[] {
        return [
            () => disposeAll([...this.borrowedMeshes_], handle => this.releaseBuiltMesh(handle)),
            () => disposeAll([...this.builtMeshes_.keys()], handle => this.releaseBuiltMesh(handle)),
            () => disposeAll([...this.builtTextures_], handle => this.releaseBuiltTexture(handle)),
        ];
    }

    forgetOwners(): void {
        this.meshOwners_ = undefined;
    }

    /**
     * Pays what the engine owes after rebuilding the device. The rebuild itself
     * is the engine's, once per loss; this only refills content. Returns whether
     * the device is whole — false while the context is not back yet, or while
     * content is still owed, so a caller retries.
     */
    async recover(): Promise<boolean> {
        const rm = getResourceManager();
        const epoch = this.host.epoch;
        if (!rm || this.host.releasing || (this.textureManager_ && this.textureManager_ !== rm)) return false;
        if (!recoverDevice()) return false;
        await this.reuploadTextures();
        if (!this.ownsRecovery_(rm, epoch)) return false;
        await this.rematerializeMeshes();
        if (!this.ownsRecovery_(rm, epoch)) return false;
        const owed = this.texturesAwaitingReupload().length + this.meshesAwaitingRematerialization().length;
        if (owed === 0) await this.programsLinked_(rm, epoch);
        const whole = this.ownsRecovery_(rm, epoch) && getDeviceStatus() === DeviceStatus.Live;
        if (!whole && owed > 0) log.warn('assets', `Device recovery: ${owed} texture(s)/mesh(es) have not come back`);
        return whole;
    }

    /**
     * The textures the engine is waiting for content for — its ledger, not a
     * mirror of this cache — with who refills each and the path it was
     * registered under. A blank path is not this layer's to fetch.
     */
    texturesAwaitingReupload(): { handle: number; content: TextureContent; path: string }[] {
        return this.owedTextureEntries_().map(row => row.content === TextureContent.Asset
            ? { ...row, path: bindingFile(logicalTextureKey(row.path)) } : row);
    }

    /**
     * Held textures are restored by their producers. A native file with no registered
     * producer can still be loaded by path. Unheld GPU cache entries can be discarded.
     */
    async reuploadTextures(): Promise<number> {
        const rm = getResourceManager();
        if (!rm?.adoptTextureContent || (this.textureManager_ && this.textureManager_ !== rm)) return 0;
        this.textureManager_ = rm;
        const epoch = this.host.epoch;
        const active = () => this.ownsRecovery_(rm, epoch);

        const pass = {};
        let restored = 0;
        let discardCold = false;
        for (const { handle, content, path: poolKey } of this.owedTextureEntries_()) {
            if (!active()) break;
            if (content === TextureContent.Asset && poolKey && typeof rm.trimTextureCache === 'function'
                && rm.getTextureRefCount?.(handle) === 0) {
                discardCold = true;
                continue;
            }
            const refill = textureRefill(handle);
            if (refill) {
                try {
                    if (await refill(pass) && active()) {
                        evictTextureDimensions(handle);
                        restored++;
                    }
                } catch (e) {
                    if (active()) log.warn('assets', `Device recovery: refilling texture ${handle} (${textureContentName(content)}) failed`, e);
                }
                continue;
            }
            const path = logicalTextureKey(poolKey);
            if (content !== TextureContent.Asset || !path) {
                // Let go of since the ledger was read: the refills before it are awaited, and a producer that made its content again
                // meanwhile (a field of grass whose ground was made again) released the old texture and withdrew its refill. Nobody
                // will draw it, so there is nothing to warn of: a meadow's cells logged hundreds of these after every lost device.
                if (rm.getTextureRefCount?.(handle) === 0) {
                    rm.forgoTextureContent?.(handle);
                    continue;
                }
                log.warn('assets', `Device recovery: texture ${handle} (${textureContentName(content)})`
                    + ' has no provider to refill it; it stays blank');
                rm.forgoTextureContent?.(handle);
                continue;
            }
            if (poolKey !== path && this.host.textures.poolKey(path, rm) !== poolKey) continue;
            const cut = path.lastIndexOf(':');
            const ref = cut < 0 ? path : path.slice(0, cut);
            const flip = cut < 0 || path.slice(cut + 1) === 'f';
            try {
                const source = this.host.textureBinding(ref);
                const resident = rm.getTextureDimensions?.(handle);
                const edge = resident ? Math.max(resident.width, resident.height) : 0;
                const fresh = await this.host.textures.loadDetached(source.path, this.host.loadContext(), flip, source.settings, edge);
                try {
                    if (active() && rm.adoptTextureContent(handle, fresh.handle)) {
                        evictTextureDimensions(handle);
                        restored++;
                    }
                }
                finally { if (getResourceManager() === rm) rm.releaseTexture(fresh.handle); }
            } catch (e) {
                if (active()) log.warn('assets', `Device recovery: re-upload failed for ${ref}`, e);
            }
        }
        // A file can be reacquired during a refill. Trim by current ownership so a new handle keeps its path.
        if (discardCold && active()) rm.trimTextureCache();
        log.info('assets', `Device recovery: ${restored} texture(s) re-uploaded`);
        return restored;
    }

    /**
     * The meshes the engine is waiting for geometry for, by handle. No path
     * travels with them: the engine never knew one, and this layer does.
     */
    meshesAwaitingRematerialization(): number[] {
        const raw = requireResourceManager().meshesAwaitingRemat?.() ?? '';
        return raw ? raw.split(',').map(Number).filter((h) => h > 0) : [];
    }

    /** Every live mesh and whether its geometry is on the device. */
    meshRealizations(): { handle: number; realized: boolean }[] {
        const raw = requireResourceManager().meshRealizations?.() ?? '';
        if (!raw) return [];
        return raw.split(',').map((row) => {
            const [handle, realized] = row.split(':');
            return { handle: Number(handle), realized: realized === '1' };
        });
    }

    /**
     * Replays each owed mesh into its existing handle. A missing source is a contract violation, since only
     * replayable producers are owed. @return How many came back; the rest stay owed.
     */
    async rematerializeMeshes(): Promise<number> {
        const rm = getResourceManager();
        if (!rm) return 0;
        const epoch = this.host.epoch;
        const owners = meshOwnersByPool.get(rm);
        let restored = 0;
        for (const handle of this.meshesAwaitingRematerialization()) {
            if (!this.ownsRecovery_(rm, epoch)) break;
            const source = owners?.get(handle);
            if (!source) {
                log.error('assets', `Device recovery: mesh ${handle} is declared replayable and has no recorded source`);
                continue;
            }
            try {
                source.pending ??= Promise.resolve().then(() => source.owner.replayMesh_(rm, handle, source))
                    .finally(() => { delete source.pending; });
                const replayed = await source.pending;
                if (!this.ownsRecovery_(rm, epoch)) break;
                if (replayed) restored++;
                else if (owners?.get(handle) === source) log.error('assets', `Device recovery: could not restore mesh ${handle}`);
            } catch (e) {
                if (!this.ownsRecovery_(rm, epoch)) break;
                log.error('assets', `Device recovery: replaying mesh ${handle} failed`, e);
            }
        }
        log.info('assets', `Device recovery: ${restored} mesh(es) rematerialized`);
        return restored;
    }

    /** The decoded geometry behind a mesh handle this realm loaded, or null when nothing here can name it. */
    async readMeshData(handle: number): Promise<MeshData | null> {
        const path = this.host.meshPath(handle);
        const source = this.meshOwners_?.get(handle);
        if (!path || source?.owner !== this) return null;
        try {
            return await source.loader.readSource(path, this.host.loadContext());
        } catch (e) {
            log.warn('assets', `Reading the geometry of ${path} failed`, e);
            return null;
        }
    }

    /** Uploads geometry built at run time. Returns its handle, or 0 when the engine refused it. */
    createMesh(data: MeshData): number {
        this.host.assertLoading();
        const loader = this.host.meshLoader();
        if (!loader) return 0;
        const handle = loader.uploadData(data);
        if (handle !== 0) {
            this.builtMeshes_.set(handle, data);
            this.adoptMesh(handle, loader);
        }
        return handle;
    }

    /**
     * A mesh of the vertices of `source` (a mesh {@link createMesh} made) drawn through triangles of its own: `indices` number
     * those vertices. Only the indices are uploaded, and the mesh follows `source` when that comes back after a lost device, so a
     * thousand meshes each drawing part of one patch hold one copy of its vertices. Returns 0 where the engine has no such mesh
     * or refuses the indices (one names a vertex `source` does not have); give it back with {@link releaseBuiltMesh}.
     */
    borrowMesh(source: number, indices: Uint32Array): number {
        this.host.assertLoading();
        const loader = this.host.meshLoader();
        if (!loader || !this.builtMeshes_.has(source)) return 0;
        const handle = loader.borrowData(source, indices);
        if (handle !== 0) this.borrowedMeshes_.add(handle);
        return handle;
    }

    /** Gives back geometry {@link createMesh} or {@link borrowMesh} made. */
    releaseBuiltMesh(handle: number): void {
        if (this.borrowedMeshes_.delete(handle)) {
            const loader = this.host.meshLoader();
            loader?.releaseData(handle);
            return;
        }
        if (!this.builtMeshes_.delete(handle)) return;
        const loader = this.meshOwners_?.get(handle)?.loader ?? this.host.meshLoader();
        this.forgetMesh(handle);
        loader?.releaseData(handle);
    }

    /**
     * A texture made here from pixels and not read from a file: RGBA, a byte a channel, rows from the top (`flipY` false keeps them as given, for
     * a texture a shader reads by its own coordinates). `srgb` false says its texels are numbers and not colours (a map a shader looks values up
     * in). Returns its handle, to give a material (`Material.setUniform(m, 'u_map', { textureId })`) or a `MeshRenderer.texture`; give it back with
     * {@link releaseBuiltTexture} when done. The asset realm also releases it during {@link releaseAll}.
     */
    async createTexture(image: { width: number; height: number; pixels: Uint8Array }, options: { srgb?: boolean; flipY?: boolean; mipmaps?: boolean } = {}): Promise<number> {
        if (image.pixels.length !== image.width * image.height * 4) throw new Error(`createTexture: ${image.width} by ${image.height} is ${image.width * image.height * 4} bytes of RGBA, and ${image.pixels.length} were given`);
        const epoch = this.host.epoch;
        this.host.assertLoading(epoch);
        const { handle } = this.host.textures.uploadPixels(image.width, image.height, image.pixels,
            options.flipY ?? true, TextureContent.Retained, options.srgb ?? true, options.mipmaps ?? false);
        // Teardown must already own the upload when it runs, while the pool is still live.
        if (handle !== 0) this.builtTextures_.add(handle);
        await Promise.resolve();
        this.host.assertLoading(epoch);
        return handle;
    }

    /** Gives back a texture {@link createTexture} made. */
    releaseBuiltTexture(handle: number): void {
        if (!this.builtTextures_.delete(handle)) return;
        this.host.textures.releaseHandle(handle);
    }

    adoptMesh(handle: number, loader: MeshAssetLoader): void {
        if (!this.meshOwners_) {
            const rm = this.host.boundResourceManager ?? getResourceManager();
            if (!rm) return;
            this.meshOwners_ = meshOwnersByPool.get(rm) ?? new Map();
            meshOwnersByPool.set(rm, this.meshOwners_);
        }
        if (this.meshOwners_.get(handle)?.owner !== this) this.meshOwners_.set(handle, { owner: this, loader });
    }

    forgetMesh(handle: number): void {
        if (this.meshOwners_?.get(handle)?.owner === this) this.meshOwners_.delete(handle);
    }

    private owedTextureEntries_(): { handle: number; content: TextureContent; path: string }[] {
        const raw = requireResourceManager().texturesAwaitingReupload?.() ?? '';
        if (!raw) return [];
        return raw.split('\n').map((line) => {
            const [handle, content, ...path] = line.split('|');
            return {
                handle: Number(handle),
                content: Number(content) as TextureContent,
                path: path.join('|'),
            };
        });
    }

    private async replayMesh_(rm: CppResourceManager, handle: number, source: MeshRecoverySource): Promise<boolean> {
        const epoch = this.host.epoch;
        const owned = () => this.ownsRecovery_(rm, epoch) && this.meshOwners_?.get(handle) === source;
        if (!owned()) return false;
        const { loader } = source;
        const built = this.builtMeshes_.get(handle);
        if (built) return loader.uploadData(built, handle) !== 0;
        const path = this.host.meshPath(handle);
        if (!path) return false;
        return loader.rematerialize(handle, path, this.host.loadContext(),
            () => owned() && this.host.meshPath(handle) === path);
    }

    private async programsLinked_(rm: CppResourceManager, epoch: number): Promise<void> {
        const deadline = Date.now() + PROGRAM_LINK_WAIT_MS;
        while (this.ownsRecovery_(rm, epoch) && getDeviceStatus() === DeviceStatus.Recovering && Date.now() < deadline) {
            recoverDevice();
            await new Promise<void>((resolve) => setTimeout(resolve, 16));
        }
    }

    private ownsRecovery_(rm: CppResourceManager, epoch: number): boolean {
        return getResourceManager() === rm && this.host.epoch === epoch && !this.host.releasing;
    }
}
