// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    CameraCommit.ts
 * @brief   The camera the picture on screen was drawn from.
 *
 * Overlays project through this copy, published once after the draw; {@link UICameraInfo} is rewritten twice a
 * frame and can hold a state no frame used. `revision` names the frame.
 */
import { defineResource } from '../ecs/resource';
import type { Vec2 } from '../types';
import type { RebasedProjection } from '../ui/util/math';
import { invertMatrix4 } from '../math/mat4';

/** @beta */
export interface CameraCommitData {
    /** The {@link UICameraData.revision} this frame was drawn with; 0 = none. */
    revision: number;
    /** The absolute view-projection, copied for this frame. */
    viewProjection: Float32Array;
    /** The render-space matrix and origin copied together when origin rebasing is active. */
    rebasedProjection?: RebasedProjection;
    /** World-space parallax override used by the editor view for this frame. */
    parallaxAnchor?: Readonly<Vec2>;
    /** Sorting-layer mask of the committed screen camera. */
    cullingMask?: number;
    /** Where the picture landed, in window pixels. */
    vpX: number;
    vpY: number;
    vpW: number;
    vpH: number;
    /** False until a frame has been drawn with a camera at all. */
    valid: boolean;
}

/** The frame's parallax centre in render coordinates, relative to its render origin. @experimental */
export function cameraParallaxCenter(camera: Readonly<CameraCommitData>): Vec2 | undefined {
    if (!camera.valid) return undefined;
    const rebased = camera.rebasedProjection;
    const anchor = camera.parallaxAnchor;
    if (anchor) return { x: anchor.x - (rebased?.origin.x ?? 0), y: anchor.y - (rebased?.origin.y ?? 0) };

    // Matches computeCameraView: the average of two opposite corners at clip z = 0.
    const m = invertMatrix4(rebased?.viewProjection ?? camera.viewProjection);
    const bottomW = m[15] - m[3] - m[7], topW = m[15] + m[3] + m[7];
    const x = ((m[12] - m[0] - m[4]) / bottomW + (m[12] + m[0] + m[4]) / topW) * 0.5;
    const y = ((m[13] - m[1] - m[5]) / bottomW + (m[13] + m[1] + m[5]) / topW) * 0.5;
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

/**
 * Called when the committed camera changes, not on every commit, so a listener need not poll.
 * @beta
 */
export type CameraCommitListener = (source?: Readonly<CameraCommitData>) => void;

const listeners = new Set<CameraCommitListener>();

/** Subscribe to committed-camera changes. Returns an unsubscribe. @beta */
export function onCameraCommitChanged(fn: CameraCommitListener): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** Announce a change. Called by the camera plugin, after the submit. @beta */
export function cameraCommitChanged(source?: Readonly<CameraCommitData>): void {
    for (const fn of [...listeners]) fn(source);
}

/** The last drawn camera, as a resource. @beta */
export const CameraCommit = defineResource<CameraCommitData>({
    revision: 0,
    viewProjection: new Float32Array(16),
    vpX: 0, vpY: 0, vpW: 0, vpH: 0,
    valid: false,
}, 'CameraCommit');
