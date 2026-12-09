// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Pixel-perfect cameras put every whole world unit on a pixel EDGE of the
 *        image the scene is drawn into: the surface, or the policy's render target.
 *        A texel edge that lands mid-pixel is what a seam and a shimmer both are.
 */
import { describe, it, expect } from 'vitest';
import { buildCameraInfo, type CameraPOV } from '../src/camera/CameraPlugin';
import { planPresent, RenderResolution } from '../src/camera/presentPlan';
import { ProjectionType, ClearFlags } from '../src/ecs/component';

const pov = (over: Partial<CameraPOV>): CameraPOV => ({
    entity: -1, isActive: true, x: 0, y: 0, z: 0, rotation: 0,
    projection: ProjectionType.Orthographic, orthoSize: 100, fov: 0, near: 0, far: 1000,
    viewport: { x: 0, y: 0, z: 1, w: 1 }, clearFlags: ClearFlags.ColorAndDepth,
    priority: 0, pixelPerfect: true, cullingMask: 0xFFFFFFFF, renderTarget: 0, ...over,
});

/** Where world (x, y) lands in a W x H image, in pixels from its left / bottom edge. */
function pixelOf(vp: Float32Array, x: number, y: number, w: number, h: number) {
    const cx = vp[0] * x + vp[4] * y + vp[12];
    const cy = vp[1] * x + vp[5] * y + vp[13];
    return { x: (cx + 1) / 2 * w, y: (cy + 1) / 2 * h };
}

/** Largest distance from a pixel edge of the world points @p step units apart, near the view. */
function offGrid(vp: Float32Array, cx: number, cy: number, w: number, h: number, step = 1): number {
    let worst = 0;
    for (let i = -5; i <= 5; i++) {
        const p = pixelOf(vp, Math.round(cx / step + i) * step, Math.round(cy / step + i) * step, w, h);
        worst = Math.max(worst, Math.abs(p.x - Math.round(p.x)), Math.abs(p.y - Math.round(p.y)));
    }
    return worst;
}

describe('pixel-perfect: whole world units on pixel edges', () => {
    it('Surface: a zoom between whole pixels-per-unit is snapped to a whole one', () => {
        const cam = buildCameraInfo(pov({ orthoSize: 100.7 }), 800, 600, null, [], 0);
        expect(offGrid(cam.viewProjection, 0, 0, 800, 600)).toBeLessThan(1e-3);
        // Never less world than asked: 600 / 201.4 is 2.98 pixels a unit, so 2.
        expect(cam.halfH).toBe(150);
    });

    it('Surface: zoomed out past one pixel a unit snaps to whole units a pixel', () => {
        const cam = buildCameraInfo(pov({ orthoSize: 700 }), 800, 600, null, [], 0);
        expect(cam.halfH).toBe(900); // 1400 / 600 = 2.33 units a pixel, so 3
        // Every pixel edge is then on a whole unit: every third one.
        expect(offGrid(cam.viewProjection, 0, 0, 800, 600, 3)).toBeLessThan(1e-3);
    });

    it('Surface: an odd-sized viewport still puts unit edges on pixel edges', () => {
        const cam = buildCameraInfo(pov({ orthoSize: 100, x: 0.2, y: -0.1 }), 801, 601, null, [], 0);
        expect(offGrid(cam.viewProjection, cam.cameraX, cam.cameraY, 801, 601)).toBeLessThan(1e-3);
    });

    it('Design: the projection is exactly the render target, one unit a pixel', () => {
        const cam = buildCameraInfo(pov({ orthoSize: 90.3, pixelPerfect: false }), 1920, 1080, null, [], 0,
            RenderResolution.Design);
        const plan = planPresent(RenderResolution.Design, 2 * cam.halfH, 1920, 1080);
        expect(2 * cam.halfH).toBe(plan.renderHeight);
        expect(2 * cam.halfW).toBe(plan.renderWidth);
    });

    it('Design: the camera snaps to the RENDERED pixel, not the surface pixel', () => {
        for (const x of [0.4, 0.17, 12.6]) {
            const cam = buildCameraInfo(pov({ orthoSize: 90, x }), 1920, 1080, null, [], 0,
                RenderResolution.IntegerMultiple);
            const plan = planPresent(RenderResolution.IntegerMultiple, 2 * cam.halfH, 1920, 1080);
            expect(offGrid(cam.viewProjection, cam.cameraX, cam.cameraY, plan.renderWidth, plan.renderHeight))
                .toBeLessThan(1e-3);
        }
    });

    it('a camera drawing into a texture keeps its authored framing under a policy', () => {
        const a = buildCameraInfo(pov({ orthoSize: 90.3, pixelPerfect: false, viewport: { x: 0, y: 0, z: 0.5, w: 1 } }),
            1920, 1080, null, [], 0, RenderResolution.Surface);
        expect(a.halfH).toBeCloseTo(90.3);
    });

    it('a pixel-perfect orthographic camera says it shows pixel art; a perspective one does not', () => {
        expect(buildCameraInfo(pov({}), 800, 600, null, [], 0).pixelPerfect).toBe(true);
        expect(buildCameraInfo(pov({ pixelPerfect: false }), 800, 600, null, [], 0).pixelPerfect).toBe(false);
        expect(buildCameraInfo(pov({ projection: ProjectionType.Perspective, fov: 60 }), 800, 600, null, [], 0).pixelPerfect)
            .toBe(false);
    });

    it('without pixel-perfect a Surface camera is left exactly as authored', () => {
        const cam = buildCameraInfo(pov({ orthoSize: 100.7, x: 0.3, pixelPerfect: false }), 800, 600, null, [], 0);
        expect(cam.halfH).toBeCloseTo(100.7);
        expect(cam.cameraX).toBeCloseTo(0.3);
    });
});
