// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cameraAspect.ts
 * @brief   The shape of what a camera draws, as every stage of the camera pipeline (CameraRig.ts) measures it.
 */
import { Camera, type CameraData } from '../ecs/component';
import { renderTargetSize } from '../render/renderTexture';
import { planPresent, RenderResolution, viewportPixels } from './presentPlan';
import { computeEffectiveOrthoSize, type CanvasScale } from './uiLayoutRect';

type CameraViewport = Pick<CameraData, 'viewport'> & Partial<Pick<CameraData, 'renderTarget'>>;
type SurfaceSize = { width: number; height: number };
export type CameraAspectInput = (SurfaceSize & { fit?: CanvasScale | null; policy?: RenderResolution }) | number;

export function cameraFarPlane(far: number): number {
    return Number.isFinite(far) && far > 0 ? far : Camera._default.farPlane;
}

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

export function isFullFrame(vp: CameraData['viewport']): boolean {
    return vp.x === 0 && vp.y === 0 && vp.z === 1 && vp.w === 1;
}

/** Round up to a half-height where a world unit covers whole pixels, or vice versa. */
function wholePixelHalfHeight(halfH: number, pixels: number): number {
    if (!(halfH > 0) || !(pixels > 0)) return halfH;
    const pixelsPerUnit = pixels / (2 * halfH);
    // Keep exact ratios that float division left a hair under an integer.
    return pixelsPerUnit >= 1
        ? pixels / (2 * Math.floor(pixelsPerUnit + 1e-9))
        : pixels * Math.ceil(1 / pixelsPerUnit - 1e-9) / 2;
}

/** The orthographic projection and sampling grid used for a camera's effective view. */
export function orthographicFrame(camera: CameraViewport & Pick<CameraData, 'orthoSize' | 'pixelPerfect'>,
    viewport: { w: number; h: number }, fit: CanvasScale | null = null, policy = RenderResolution.Surface) {
    let gridW = Math.max(1, viewport.w), gridH = Math.max(1, viewport.h);
    const aspect = gridW / gridH;
    let halfH = camera.orthoSize;
    if (fit && !camera.renderTarget && isFullFrame(camera.viewport)) {
        // Fit the camera's own zoom to the design. The UI layout keeps the design's separate box.
        halfH = computeEffectiveOrthoSize(halfH, fit.designResolution.x / fit.designResolution.y, aspect,
            fit.scaleMode, fit.matchWidthOrHeight);
    }
    if (policy !== RenderResolution.Surface && !camera.renderTarget) {
        const plan = planPresent(policy, 2 * halfH, viewport.w, viewport.h);
        gridW = plan.renderWidth;
        gridH = plan.renderHeight;
        return { halfW: gridW / 2, halfH: gridH / 2, gridW, gridH };
    }
    if (camera.pixelPerfect) halfH = wholePixelHalfHeight(halfH, gridH);
    return { halfW: halfH * aspect, halfH, gridW, gridH };
}
