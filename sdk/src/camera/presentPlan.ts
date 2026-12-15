// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    presentPlan.ts
 * @brief   Where the scene is rendered and where that image lands on the surface.
 *
 * One whole image is scaled, so sprites never seam. Every policy but {@link RenderResolution.Surface} keeps
 * `renderHeight === worldHeight`. No imports: build tools and tests read it too.
 */

/** How the scene's own resolution is chosen. */
export enum RenderResolution {
    /**
     * Render straight to the surface. Every sprite scales itself, so a
     * non-integer texel-to-pixel ratio shows a seam at every sprite boundary.
     * The behaviour every project had before this existed, and the default.
     */
    Surface = 0,
    /**
     * Render at the size the camera's world height asks for, then scale that
     * image to fill the surface. One uniform resample, no seams; slightly soft
     * at non-integer ratios.
     */
    Design = 1,
    /**
     * As {@link Design}, but the image is presented at a WHOLE multiple of its
     * own size. That rect IS the instruction — the engine reads whole-multiple-ness
     * off it and copies rather than interpolates, so nothing carries a second
     * answer. Costs black bars wherever a whole multiple does not fill the surface.
     */
    IntegerMultiple = 2,
}

/** What the render loop needs: a target size, a destination rect, and a filter. */
export interface PresentPlan {
    /** Size of the offscreen target the scene is drawn into. */
    renderWidth: number;
    renderHeight: number;
    /** Where that image lands on the surface, in surface pixels. */
    x: number;
    y: number;
    width: number;
    height: number;
    /**
     * True when the render target IS the destination: same size AND covering the
     * whole surface. Not merely "the same size" — a whole-multiple of 1 that sits
     * letterboxed inside a larger surface still has to be placed and the rest
     * cleared, so calling that a no-op drops the bars.
     */
    oneToOne: boolean;
}

/** A camera's viewport as a fraction of some surface, y-UP from the bottom. */
export interface ViewportFraction {
    x: number;
    y: number;
    w: number;
    h: number;
}

// An edge may be stored directly or as two float32 camera fields (origin
// and extent). For normalized fields their combined error is at most 2^-24.
// Resolve half-pixel ties upward even when the stored edge falls just short.
function snapEdge(fraction: number, pixels: number): number {
    return Math.round((fraction + 2 ** -24) * pixels);
}

/**
 * A viewport fraction in pixels of the surface it is measured against, y-DOWN.
 *
 * Snap each edge independently so adjacent viewports share a boundary even on
 * odd-sized surfaces.
 */
export function viewportPixels(
    rect: ViewportFraction,
    surfaceWidth: number,
    surfaceHeight: number,
): { x: number; y: number; w: number; h: number } {
    const x = snapEdge(rect.x, surfaceWidth);
    const y = snapEdge(1 - (rect.y + rect.h), surfaceHeight);
    return {
        x,
        y,
        w: snapEdge(rect.x + rect.w, surfaceWidth) - x,
        h: snapEdge(1 - rect.y, surfaceHeight) - y,
    };
}

function clampDim(v: number): number {
    return Math.max(1, Math.round(v));
}

/**
 * Plan a frame's render target and present rect.
 *
 * @param worldHeight World units shown vertically (twice the effective ortho size).
 * @param surfaceWidth Width in px of the camera's viewport.
 */
export function planPresent(
    policy: RenderResolution,
    worldHeight: number,
    surfaceWidth: number,
    surfaceHeight: number,
): PresentPlan {
    const sw = clampDim(surfaceWidth);
    const sh = clampDim(surfaceHeight);

    // Surface policy, or no usable world height: draw at the present size.
    if (policy === RenderResolution.Surface || !(worldHeight > 0)) {
        return { renderWidth: sw, renderHeight: sh, x: 0, y: 0, width: sw, height: sh, oneToOne: true };
    }

    // The target keeps the surface's aspect; the scale mode already chose how much world to show.
    const renderHeight = clampDim(worldHeight);
    const renderWidth = clampDim(renderHeight * (sw / sh));

    if (policy === RenderResolution.IntegerMultiple) {
        // Largest whole multiple that fits; below 1 it fills instead.
        const k = Math.floor(Math.min(sw / renderWidth, sh / renderHeight));
        if (k >= 1) {
            const w = renderWidth * k;
            const h = renderHeight * k;
            return {
                renderWidth, renderHeight,
                x: Math.floor((sw - w) / 2), y: Math.floor((sh - h) / 2),
                width: w, height: h,
                oneToOne: k === 1 && w === sw && h === sh,
            };
        }
    }

    return {
        renderWidth, renderHeight,
        x: 0, y: 0, width: sw, height: sh,
        oneToOne: renderWidth === sw && renderHeight === sh,
    };
}

/**
 * World units per rendered pixel under a plan — 1 exactly is what a seam-free
 * frame needs, and what the render policies exist to produce.
 */
export function worldPerRenderedPixel(plan: PresentPlan, worldHeight: number): number {
    return plan.renderHeight > 0 ? worldHeight / plan.renderHeight : 0;
}

/**
 * Whether a plan's present is a whole multiple of its render size — the property
 * the engine derives from the same two rects to decide whether to interpolate.
 * Here so a test can assert the rect rather than a claim about it.
 */
export function presentIsWholeMultiple(plan: PresentPlan): boolean {
    if (plan.oneToOne) return false;
    const kx = plan.width / plan.renderWidth;
    const ky = plan.height / plan.renderHeight;
    return Number.isInteger(kx) && kx === ky;
}
