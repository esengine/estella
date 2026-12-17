// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spineBounds.ts
 * @brief   Setup, observed and certified skeleton extents; only certified may skip a world pose.
 *
 * Setup is what the skeleton was authored at; animations reach outside it.
 * Observed is a sampled scan: mixes, runtime bone edits and extremes between
 * samples escape it, so it never authorises a skip. Certified is an explicit
 * promise that no pose leaves the rectangle. All are in skeleton space.
 */

export interface SpineAABB {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

/** What a scan actually visited, so "it scanned everything" is checkable. */
export interface SpineScanCoverage {
    animations: number;
    skins: number;
    samples: number;
}

/**
 * The extent culling may trust, and how far. `observed` carries the era it was
 * scanned from and retires with it; a certificate is about the asset and carries none.
 */
export type SpineCullingEnvelope =
    | { kind: 'certified'; bounds: SpineAABB; source: 'explicit' }
    | {
        kind: 'observed'; bounds: SpineAABB; source: 'animation-scan';
        sampleStep: number; era: string; coverage: SpineScanCoverage;
    }
    | { kind: 'unknown' };

export interface SpineBoundsSource {
    createInstance(skeletonHandle: number): number;
    destroyInstance(instanceId: number): void;
    getAnimations(instanceId: number): string[];
    getSkins(instanceId: number): string[];
    setSkin(instanceId: number, skin: string): void;
    play(instanceId: number, animation: string, loop?: boolean, track?: number): boolean;
    update(instanceId: number, dt: number): void;
    getBounds(instanceId: number): { x: number; y: number; width: number; height: number };
    animationDuration(skeletonHandle: number, animation: string): number;
    skeletonBounds(skeletonHandle: number): SpineAABB | null;
}

const EMPTY: SpineAABB = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

function union(into: SpineAABB, box: { x: number; y: number; width: number; height: number }): SpineAABB {
    if (box.width <= 0 && box.height <= 0) return into;
    return {
        minX: Math.min(into.minX, box.x),
        minY: Math.min(into.minY, box.y),
        maxX: Math.max(into.maxX, box.x + box.width),
        maxY: Math.max(into.maxY, box.y + box.height),
    };
}

/** Never an authority over culling. */
export function setupBounds(source: SpineBoundsSource, skeletonHandle: number): SpineAABB | null {
    return source.skeletonBounds(skeletonHandle);
}

/**
 * Sample every animation in every skin at `sampleStep`, on a scratch instance
 * so the skeleton's entities keep their pose. The result is always `observed`.
 */
export function scanObservedBounds(
    source: SpineBoundsSource, skeletonHandle: number, era: string,
    sampleStep = 1 / 30,
): SpineCullingEnvelope {
    const instanceId = source.createInstance(skeletonHandle);
    try {
        const skins = source.getSkins(instanceId);
        const animations = source.getAnimations(instanceId);
        let bounds = EMPTY;
        let samples = 0;

        for (const skin of skins) {
            source.setSkin(instanceId, skin);
            source.update(instanceId, 0);
            bounds = union(bounds, source.getBounds(instanceId));
            samples++;

            for (const animation of animations) {
                const duration = source.animationDuration(skeletonHandle, animation);
                if (duration < 0) continue;
                source.play(instanceId, animation, false, 0);
                source.update(instanceId, 0);
                bounds = union(bounds, source.getBounds(instanceId));
                samples++;
                for (let t = 0; t < duration; t += sampleStep) {
                    source.update(instanceId, Math.min(sampleStep, duration - t));
                    bounds = union(bounds, source.getBounds(instanceId));
                    samples++;
                }
            }
        }

        return {
            kind: 'observed', source: 'animation-scan', sampleStep, era, bounds,
            coverage: { animations: animations.length, skins: skins.length, samples },
        };
    } finally {
        source.destroyInstance(instanceId);
    }
}

/**
 * Promise that no pose leaves `bounds`. The only way to make a certificate; it
 * takes a rectangle, not an envelope, so an observation is never silently upgraded.
 */
export function certifyBounds(bounds: SpineAABB): SpineCullingEnvelope {
    return { kind: 'certified', bounds: { ...bounds }, source: 'explicit' };
}

/** The envelope as it stands for `era`: an observation of another generation is unknown. */
export function envelopeFor(envelope: SpineCullingEnvelope, era: string): SpineCullingEnvelope {
    if (envelope.kind !== 'observed') return envelope;
    return envelope.era === era ? envelope : { kind: 'unknown' };
}

/**
 * Whether a world pose may be left unresolved when nothing can see it. Needs
 * both proofs: constraints that carry no state across poses, and a certified envelope.
 */
export function mayDeferWorldPose(
    envelope: SpineCullingEnvelope, requiresContinuousWorldPose: boolean,
): boolean {
    return !requiresContinuousWorldPose && envelope.kind === 'certified';
}

/** A 2D affine transform, row-major `[a, b, c, d, tx, ty]`. */
export type SpineAffine = readonly [number, number, number, number, number, number];

/** The local rectangle in world space, re-bounded from all four corners so it stays conservative under rotation. */
export function worldBounds(local: SpineAABB, transform: SpineAffine): SpineAABB {
    const [a, b, c, d, tx, ty] = transform;
    const corners: Array<[number, number]> = [
        [local.minX, local.minY], [local.maxX, local.minY],
        [local.maxX, local.maxY], [local.minX, local.maxY],
    ];
    let out = EMPTY;
    for (const [x, y] of corners) {
        const wx = a * x + c * y + tx;
        const wy = b * x + d * y + ty;
        out = {
            minX: Math.min(out.minX, wx), minY: Math.min(out.minY, wy),
            maxX: Math.max(out.maxX, wx), maxY: Math.max(out.maxY, wy),
        };
    }
    return out;
}

export function contains(outer: SpineAABB, inner: SpineAABB): boolean {
    return inner.minX >= outer.minX && inner.minY >= outer.minY
        && inner.maxX <= outer.maxX && inner.maxY <= outer.maxY;
}
