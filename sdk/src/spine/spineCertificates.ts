// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spineCertificates.ts
 * @brief   Where a promise about a spine asset's extent comes from.
 *
 * A certified envelope belongs to the asset, not a generation of its bytes, and
 * to the skeleton+atlas pair, since atlas trimming shapes the geometry. It is
 * read straight from the manifest the cook wrote from `.meta`, so no copy of it
 * can go stale.
 */
import type { SpineCullingEnvelope } from './spineBounds';
import { certifyBounds } from './spineBounds';

/** What a runtime asks when it is about to make a residency. */
export interface SpineCertificateSource {
    /** The promise recorded for this pair, or unknown where there is none. */
    envelopeFor(skeleton: string, atlas: string): SpineCullingEnvelope;
}

/** The slice of a realm's asset source a certificate is read from. */
export interface SpineCullingProvider {
    spineCulling?(skeleton: string, atlas: string):
        { x: number; y: number; width: number; height: number } | undefined;
}

/**
 * The promises a realm ships, read from the source that serves its assets. A
 * source that answers nothing certifies nothing, so unconfigured projects and
 * editor previews never defer.
 */
export function spineCertificatesFrom(source: SpineCullingProvider): SpineCertificateSource {
    const read = source.spineCulling?.bind(source);
    if (!read) return NO_CERTIFICATES;
    return {
        envelopeFor(skeleton, atlas) {
            const bounds = read(skeleton, atlas);
            return bounds
                ? certifyBounds({
                    minX: bounds.x, minY: bounds.y,
                    maxX: bounds.x + bounds.width, maxY: bounds.y + bounds.height,
                })
                : { kind: 'unknown' };
        },
    };
}

/** A realm with no recorded promises: everything materialises. */
export const NO_CERTIFICATES: SpineCertificateSource = {
    envelopeFor: () => ({ kind: 'unknown' }),
};
