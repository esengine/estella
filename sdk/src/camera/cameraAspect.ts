// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cameraAspect.ts
 * @brief   The shape of what a camera draws, as every stage of the camera pipeline (CameraRig.ts) measures it.
 */
import type { CameraData } from '../ecs/component';
import { renderTargetSize } from '../render/renderTexture';
import { viewportPixels } from './presentPlan';

type CameraViewport = Pick<CameraData, 'viewport'> & Partial<Pick<CameraData, 'renderTarget'>>;
type SurfaceSize = { width: number; height: number };
export type CameraAspectInput = SurfaceSize | number;

function targetSize(camera: CameraViewport): SurfaceSize | null {
    return camera.renderTarget ? renderTargetSize(camera.renderTarget) : null;
}

function pixelRect(vp: CameraData['viewport'], { width, height }: SurfaceSize) {
    return viewportPixels({ x: vp.x, y: vp.y, w: vp.z, h: vp.w }, width, height);
}

export function cameraViewportPixels(camera: CameraViewport, screen: SurfaceSize) {
    return pixelRect(camera.viewport, targetSize(camera) ?? screen);
}

/** The aspect of the same snapped camera rectangle the renderer projects into. A numeric screen aspect is also accepted for callers without pixel dimensions. */
export function cameraAspect(camera: CameraViewport, screen: CameraAspectInput): number {
    const surface = targetSize(camera) ?? screen;
    const vp = camera.viewport;
    if (typeof surface === 'number') return surface > 0 && vp.w > 0 ? surface * vp.z / vp.w : 0;
    const { w, h } = pixelRect(vp, surface);
    return w > 0 && h > 0 ? w / h : 0;
}
