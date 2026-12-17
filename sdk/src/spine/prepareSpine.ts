// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    prepareSpine.ts
 * @brief   What one spine asset is, and the one preparation algorithm every host shares.
 *
 * A preparation produces data only: the two documents and the atlas pages. The
 * native skeleton belongs to a runtime of one Spine version and is built later.
 */
import { assetPairKey } from '../asset/assetPairKey';
import type { AssetLease } from '../asset/AssetLease';
import { parseSpineAtlasPages } from './atlasPages';
import { log } from '../util/logger';
import type { SpineCullingEnvelope } from './spineBounds';

export interface SpinePage {
    glId: number;
    w: number;
    h: number;
}

export interface SpineAssetValue {
    /** Bytes for `.skel`, text for `.json`. */
    skelData: Uint8Array | string;
    atlasText: string;
    isBinary: boolean;
    /** By the name the atlas gives each page. */
    textures: Map<string, SpinePage>;
}

/**
 * What a preparation needs from its host. `text`/`binary` only read; `page`
 * acquires, and whether it records a receipt is the transport's business.
 */
export interface SpineIO {
    text(ref: string): Promise<string>;
    binary(ref: string): Promise<ArrayBuffer>;
    page(path: string): Promise<{ handle: number; width: number; height: number }>;
    renderId(handle: number): number;
    /** Where the page the atlas names `name` actually lives. */
    pagePath(name: string): string;
    /** Judged from the resolved path, since a uuid ref carries no extension. */
    isBinary(ref: string): boolean;
}

/**
 * A spine asset's identity: the same skeleton with another atlas is another
 * asset. Never composed into a key and split back: refs may contain `:`.
 */
export interface SpinePair {
    skeleton: string;
    atlas: string;
}

/** A claim on an era, held by something derived from it. */
export interface SpineEraClaim {
    release(): void;
}

/**
 * One prepared era and the right to keep it alive, in one object so a runtime
 * always retains the same generation whose bytes it parsed.
 */
export interface SpineEraBinding {
    /** What a runtime keys its native residency by. */
    readonly id: string;
    readonly pair: SpinePair;
    readonly value: SpineAssetValue;
    /**
     * A claim on this generation, never a fresh acquisition by name (after an
     * invalidate the name resolves to another era). Null when it can no longer be joined.
     */
    retain(): SpineEraClaim | null;

    /** What culling may assume about the extent. It belongs to the pair and outlives the generation. */
    readonly culling: SpineCullingEnvelope;
}

/** The era binding for an acquired spine asset: the pair plus the lease's generation. */
export function spineEraOf(
    pair: SpinePair, lease: AssetLease<SpineAssetValue>,
    culling: SpineCullingEnvelope = { kind: 'unknown' },
): SpineEraBinding {
    return {
        id: `${assetPairKey(pair.skeleton, pair.atlas)}#${lease.generation}`,
        pair,
        value: lease.value,
        retain: () => lease.retain(),
        culling,
    };
}

/**
 * Prepare one spine pair. A page that fails to load is left out with a warning
 * rather than failing the asset: a skeleton missing one page still poses.
 */
export async function prepareSpine(
    io: SpineIO, skeletonRef: string, atlasRef: string,
): Promise<SpineAssetValue> {
    const atlasText = await io.text(atlasRef);
    const textures = new Map<string, SpinePage>();

    for (const name of parseSpineAtlasPages(atlasText)) {
        const path = io.pagePath(name);
        try {
            const page = await io.page(path);
            textures.set(name, { glId: io.renderId(page.handle), w: page.width, h: page.height });
        } catch (e) {
            log.warn('spine', `atlas page "${path}" did not load`, e);
        }
    }

    const isBinary = io.isBinary(skeletonRef);
    const skelData: Uint8Array | string = isBinary
        ? new Uint8Array(await io.binary(skeletonRef))
        : await io.text(skeletonRef);

    return { skelData, atlasText, isBinary, textures };
}
