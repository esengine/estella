// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    loadSpineScene.ts
 * @brief   The one spine scene loader every host uses: fetch each pair, then bind entities.
 *
 * The two steps are separate so entity ids exist before binding:
 * {@link loadSpineAssets} runs before the scene spawns, {@link applySpineEntities} after.
 */
import type { ESEngineModule } from '../wasm';
import type { Entity } from '../types';
import { getComponentSkeletalFieldDescriptor, type SceneData } from '../scene/scene';
import { discoverSceneAssets } from '../asset/discoverAssets';
import { getAssetTypeEntry } from '../assetTypes';
import { log } from '../util/logger';
import { SpineManager, type SpineVersion } from './SpineManager';
import { assetPairKey } from '../asset/assetPairKey';
import { prepareSpine, spineEraOf,
         type SpineAssetValue, type SpineEraBinding, type SpineEraClaim, type SpineIO,
         type SpinePair } from './prepareSpine';
import type { RuntimeAssetSource } from '../runtime/runtimeAssets';
import { requireResourceManager } from '../wasm/resourceManager';
import { atlasPagePath, withAtlasPages } from '../runtime/atlasPages';
import type { BasisTranscoder } from '../asset/compressed';
import type { AssetsData } from '../asset/AssetPlugin';
import { AssetScope, type AssetLease } from '../asset/AssetLease';
import { disposeAll } from '../util/disposeAll';
import { spineCertificatesFrom } from './spineCertificates';

/**
 * The in-place editable props of a SpineAnimation component. Both the scene
 * loader and the editor's live sync read them here, so a new prop reaches both.
 */
export function spineEntityProps(d: Record<string, unknown>): {
  skeletonScale: number; flipX: boolean; flipY: boolean; layer: number;
  timeScale: number; playing: boolean; color?: { r: number; g: number; b: number; a: number };
} {
  const num = (v: unknown, dflt: number) => (typeof v === 'number' ? v : dflt);
  const color = d.color;
  return {
    skeletonScale: num(d.skeletonScale, 1),
    flipX: d.flipX === true,
    flipY: d.flipY === true,
    layer: num(d.layer, 0),
    timeScale: num(d.timeScale, 1),
    playing: d.playing !== false,
    // Opaque white, not undefined, so clearing the field resets the tint:
    // setEntityProps only writes a defined color.
    color: color && typeof color === 'object' ? (color as { r: number; g: number; b: number; a: number }) : { r: 1, g: 1, b: 1, a: 1 },
  };
}

/** Lazily yields the realm's Basis transcoder for KTX2 atlas pages, or null where
 *  compressed textures cannot occur (editor, uncooked dev). */
export type TranscoderProvider = () => Promise<BasisTranscoder | null>;

type CppRegistry = Parameters<SpineManager['loadEntity']>[2];

/** One prepared pair: its era, the runtime version its skeleton names, and the
 *  preparation's own claim, which the caller releases once the eras are bound. */
export interface SpineAssetInfo {
    version: SpineVersion | null;
    era: SpineEraBinding;
    /** Null when an owner holds the claim (the scene's receipt). */
    preparation: SpineEraClaim | null;
}

/**
 * The asset layer that prepares pairs and owns what preparation takes. With one,
 * scenes of one spine asset share its era (one page upload, one native skeleton);
 * without one the host's own file access is used and the host owns the uploads.
 */
export interface SpineAssetOwner {
    assets: Pick<AssetsData, 'acquireSpine'>;
    scope: AssetScope;
}

/**
 * Fetch and decode each spine pair and detect its runtime version, keyed by the
 * authored pair for {@link applySpineEntities}.
 */
export async function loadSpineAssets(
    /** Null on a core with no heap; atlas pages then upload through the ResourceManager's byte path. */
    module: ESEngineModule | null,
    source: RuntimeAssetSource,
    spineManager: SpineManager | null | undefined,
    spinePairs: ReadonlyArray<{ skeleton: string; atlas: string }>,
    transcoderProvider?: TranscoderProvider,
    owner?: SpineAssetOwner,
    /** Runs after each attempted pair, including a pair that failed to read. */
    onPairSettled?: () => void,
): Promise<Map<string, SpineAssetInfo>> {
    if (owner) {
        const certificates = spineCertificatesFrom(source);
        const acquired: AssetLease[] = [];
        try {
            return await readSpinePairs(spinePairs, spineManager, async pair => {
                const lease = owner.scope.add(await owner.assets.acquireSpine(pair.skeleton, pair.atlas));
                acquired.push(lease);
                const culling = certificates.envelopeFor(pair.skeleton, pair.atlas);
                return { era: spineEraOf(pair, lease, culling), preparation: null };
            }, onPairSettled);
        } catch (error) {
            disposeAll(acquired, lease => { if (owner.scope.forget(lease)) lease.release(); }, true);
            throw error;
        }
    }
    return withAtlasPages(module, source, transcoderProvider, acquirePage =>
        readSpinePairs(spinePairs, spineManager, async pair => {
            const pages = new AssetScope();
            try {
                const io = hostSpineIo(source, pair.atlas, async path => pages.add(await acquirePage(path)).value);
                const value = await prepareSpine(io, pair.skeleton, pair.atlas);
                return hostEra(pair, value, pages);
            } catch (error) {
                pages.releaseAll();
                throw error;
            }
        }, onPairSettled));
}

async function readSpinePairs(
    pairs: ReadonlyArray<SpinePair>, manager: SpineManager | null | undefined,
    prepare: (pair: SpinePair) => Promise<Pick<SpineAssetInfo, 'era' | 'preparation'>>,
    onPairSettled?: () => void,
): Promise<Map<string, SpineAssetInfo>> {
    const assets = new Map<string, SpineAssetInfo>();
    for (const pair of pairs) {
        const key = assetPairKey(pair.skeleton, pair.atlas);
        if (assets.has(key)) continue;
        let preparation: SpineEraClaim | null = null;
        try {
            const prepared = await prepare(pair);
            preparation = prepared.preparation;
            const { skelData } = prepared.era.value;
            const version = manager
                ? (typeof skelData === 'string'
                    ? SpineManager.detectVersionJson(skelData)
                    : SpineManager.detectVersion(skelData))
                : null;
            assets.set(key, { ...prepared, version });
        } catch (err) {
            preparation?.release();
            log.warn('runtime', `Failed to load spine asset: skel=${pair.skeleton} atlas=${pair.atlas}`, err);
        }
        try { onPairSettled?.(); }
        catch (error) {
            disposeAll([...assets.values()], info => info.preparation?.release());
            throw error;
        }
    }
    return assets;
}

/** Makes each preparation's era id distinct, so two preparations never share a skeleton. */
let preparations = 0;

/**
 * An era prepared by a host with no asset layer, over the pages this preparation
 * uploaded. It starts with the preparation's own claim; once that is released
 * the runtimes posing it are the only holders.
 */
function hostEra(
    pair: SpinePair, value: SpineAssetValue, pages: AssetScope,
): { era: SpineEraBinding; preparation: SpineEraClaim } {
    let holders = 0;
    const claim = (): SpineEraClaim => {
        holders++;
        let live = true;
        return {
            release() {
                if (!live) return;
                live = false;
                if (--holders === 0) pages.releaseAll();
            },
        };
    };
    return {
        era: { id: `${assetPairKey(pair.skeleton, pair.atlas)}#${++preparations}`, pair, value,
            culling: { kind: 'unknown' }, retain: () => holders ? claim() : null },
        preparation: claim(),
    };
}

function hostSpineIo(source: RuntimeAssetSource, atlas: string, page: SpineIO['page']): SpineIO {
    const resolveRef = source.resolveRef ?? ((ref: string) => ref);
    const logical = source.resolveAddress?.(atlas) ?? resolveRef(atlas);
    const rm = requireResourceManager();
    return {
        text: ref => source.backend.fetchText(resolveRef(ref)),
        binary: ref => source.backend.fetchBinary(resolveRef(ref)),
        page,
        renderId: handle => rm.getTextureGLId(handle),
        pagePath: name => atlasPagePath(logical, name),
        isBinary: ref => getAssetTypeEntry(resolveRef(ref))?.contentType === 'binary',
    };
}

/** Bind each SpineAnimation entity to its loaded asset and apply props, skin and animation. */
export async function applySpineEntities(opts: {
    spineManager: SpineManager;
    sceneData: SceneData;
    entityMap: Map<number, Entity>;
    registry: CppRegistry;
    assetInfo: Map<string, SpineAssetInfo>;
}): Promise<void> {
    const { spineManager, sceneData, entityMap, registry, assetInfo } = opts;
    if (assetInfo.size === 0) return;
    const lifetime = spineManager.bindingLifetime;

    for (const sceneEntity of sceneData.entities) {
        // Unexpanded prefab instances carry no inline components.
        if (!Array.isArray(sceneEntity.components)) continue;
        for (const comp of sceneEntity.components) {
            const spineDesc = getComponentSkeletalFieldDescriptor(comp.type);
            // DragonBones carries the same two fields and has its own loader.
            if (!spineDesc || spineDesc.runtime === 'dragonbones' || !comp.data) continue;
            const skelRef = comp.data[spineDesc.skeletonField] as string;
            const atlasRef = comp.data[spineDesc.atlasField] as string;
            if (!skelRef || !atlasRef) continue;

            const info = assetInfo.get(assetPairKey(skelRef, atlasRef));
            if (!info || !info.version) continue;

            const entity = entityMap.get(sceneEntity.id);
            if (entity === undefined) continue;

            const bound = await spineManager.loadEntity(entity, info.era, registry);
            if (spineManager.bindingLifetime !== lifetime) return;
            if (!bound) continue;

            spineManager.setEntityProps(entity, spineEntityProps(comp.data as Record<string, unknown>));
            const skin = comp.data.skin as string;
            if (skin) spineManager.setSkin(entity, skin);
            const animation = comp.data.animation as string;
            if (animation) {
                spineManager.setAnimation(entity, animation, comp.data.loop !== false);
            }
        }
    }
}

/** Discover the scene's spine pairs, load them, and bind the spawned entities. */
export async function loadSpineSceneEntities(opts: {
    module: ESEngineModule | null;
    source: RuntimeAssetSource;
    spineManager: SpineManager;
    sceneData: SceneData;
    entityMap: Map<number, Entity>;
    registry: CppRegistry;
    transcoderProvider?: TranscoderProvider;
}): Promise<void> {
    const discovered = discoverSceneAssets(opts.sceneData);
    if (discovered.spines.length === 0) return;
    const lifetime = opts.spineManager.bindingLifetime;
    const assetInfo = await loadSpineAssets(opts.module, opts.source, opts.spineManager, discovered.spines, opts.transcoderProvider);
    try {
        if (opts.spineManager.bindingLifetime !== lifetime) return;
        await applySpineEntities({
            spineManager: opts.spineManager, sceneData: opts.sceneData,
            entityMap: opts.entityMap, registry: opts.registry, assetInfo,
        });
    } finally {
        for (const info of assetInfo.values()) info.preparation?.release();
    }
}
