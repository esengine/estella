// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  uiLayoutRect.ts
 * @brief Pure geometry: the world-space box UI is laid out within, plus the
 *        design-resolution ortho scaling behind it. No engine / WASM / DOM
 *        coupling (only the generated CanvasScaleMode enum), so it unit-tests in
 *        isolation like viewportMath. CameraPlugin builds on top of it.
 */

import { CanvasScaleMode } from '../wasm/wasm.generated';

/**
 * Half-height (world units) of the visible area after fitting a design resolution
 * into an actual aspect per @p scaleMode. `orthoForWidth` is the half-height that
 * makes the design *width* exactly fit; `orthoForHeight` the design height.
 */
export function computeEffectiveOrthoSize(
    baseOrthoSize: number,
    designAspect: number,
    actualAspect: number,
    scaleMode: number,
    matchWidthOrHeight: number,
): number {
    const orthoForWidth = baseOrthoSize * designAspect / actualAspect;
    const orthoForHeight = baseOrthoSize;

    switch (scaleMode) {
        case CanvasScaleMode.FixedWidth: return orthoForWidth;
        case CanvasScaleMode.FixedHeight: return orthoForHeight;
        case CanvasScaleMode.Expand: return Math.max(orthoForWidth, orthoForHeight);
        case CanvasScaleMode.Shrink: return Math.min(orthoForWidth, orthoForHeight);
        case CanvasScaleMode.Match: {
            const t = matchWidthOrHeight;
            return Math.pow(orthoForWidth, 1 - t) * Math.pow(orthoForHeight, t);
        }
        default: return orthoForHeight;
    }
}

/**
 * Synthetic camera `entity` id of the editor navigation view (never a real ECS
 * entity — see CameraPlugin.editorCameraInfo). Distinguishes the free-zoom editor
 * view from scene cameras when deciding the UI layout box.
 */
export const EDITOR_VIEW_ENTITY = -1;

/** The minimal camera fields the UI box needs (a subset of CameraInfo). */
export interface CameraExtents {
    entity: number;
    cameraX: number;
    cameraY: number;
    halfW: number;
    halfH: number;
}

/**
 * The design-resolution fit UI and the camera share — the project `ScreenScaling`
 * when it opts in, else the scene's `Canvas` (see CameraPlugin.resolveFitSource).
 * One source for both, so what the editor lays out and what ships cannot differ.
 */
export interface CanvasScale {
    designResolution: { x: number; y: number };
    scaleMode: number;
    matchWidthOrHeight: number;
}

export interface WorldRect {
    left: number;
    right: number;
    bottom: number;
    top: number;
}

/**
 * World anchor of the editor's UI box: the origin, so it pans and zooms with the scene. In play the box follows
 * the camera (see {@link uiLayoutRect}).
 */
export const EDITOR_UI_ANCHOR = { x: 0, y: 0 } as const;

/**
 * The world-space box UI lays out in (`UINode` px are its units) and where screen roots sit. A scene camera uses
 * the design resolution fitted to its aspect, so zoom never reflows UI; the editor view uses that box anchored at
 * {@link EDITOR_UI_ANCHOR}. Without a fit, the camera's extents.
 */
export function uiLayoutRect(
    cam: CameraExtents,
    fit: CanvasScale | null,
    width: number,
    height: number,
    previewAspect = 0,
): WorldRect {
    let halfW = cam.halfW;
    let halfH = cam.halfH;
    let centerX = cam.cameraX;
    let centerY = cam.cameraY;

    if (cam.entity !== EDITOR_VIEW_ENTITY && fit && cam.halfH > 0) {
        // Zoom (orthoSize) must not reflow UI: fit the design resolution to the camera aspect, centred on its view.
        const camAspect = cam.halfW / cam.halfH;
        const designAspect = fit.designResolution.x / fit.designResolution.y;
        halfH = computeEffectiveOrthoSize(
            fit.designResolution.y / 2, designAspect, camAspect, fit.scaleMode, fit.matchWidthOrHeight,
        );
        halfW = halfH * camAspect;
    } else if (cam.entity === EDITOR_VIEW_ENTITY && fit && width > 0 && height > 0) {
        // Lay out against the previewed screen, not the panel: `previewAspect > 0` simulates a device, 0 uses the
        // design aspect.
        const designAspect = fit.designResolution.x / fit.designResolution.y;
        const aspect = previewAspect > 0 ? previewAspect : designAspect;
        halfH = computeEffectiveOrthoSize(
            fit.designResolution.y / 2, designAspect, aspect, fit.scaleMode, fit.matchWidthOrHeight,
        );
        halfW = halfH * aspect;
        centerX = EDITOR_UI_ANCHOR.x;
        centerY = EDITOR_UI_ANCHOR.y;
    }

    return {
        left: centerX - halfW,
        right: centerX + halfW,
        bottom: centerY - halfH,
        top: centerY + halfH,
    };
}
