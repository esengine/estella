// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The whole render-policy change is one thing: the size the scene is
 *        drawn at and the rect it lands in stop being the same numbers. So the
 *        test asserts exactly that, on the two calls that carry them, and
 *        asserts they still AGREE under the default policy — a test that only
 *        ran the default would be measuring an inert change.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../src/render/renderer', () => ({
    getWidePerspectiveDepthRatio: () => 2 ** 21,
    Renderer: {
        init: vi.fn(), resize: vi.fn(), begin: vi.fn(), flush: vi.fn(), end: vi.fn(),
        submitAll: vi.fn(), setStage: vi.fn(), setClearColor: vi.fn(),
        setViewport: vi.fn(), setCullingMask: vi.fn(), setViewId: vi.fn(),
        updateTransforms: vi.fn(),
        beginFrame: vi.fn(), setPerspectiveClipPlanes: vi.fn(),
        primarySun: vi.fn(),
    },
}));

import { Renderer } from '../src/render/renderer';
import { RenderPipeline } from '../src/render/renderPipeline';
import { RenderResolution } from '../src/camera/presentPlan';

/** Only the four calls this change touches; everything else a no-op. */
function fakePostProcess(hasStack: boolean) {
    let initialized = false;
    return {
        setQualityFilter: vi.fn(),
        getStack: vi.fn().mockReturnValue(hasStack ? {} : null),
        isInitialized: vi.fn(() => initialized),
        init: vi.fn(() => { initialized = true; return true; }),
        resize: vi.fn(),
        setOutputViewport: vi.fn(),
        setPresentRequired: vi.fn(),
        setPresentPixelArt: vi.fn(),
        begin: vi.fn(),
        end: vi.fn(),
        _applyForCamera: vi.fn(),
        _resetAfterCamera: vi.fn(),
        _beginRenderedFrame: vi.fn(),
    };
}

const VP = { x: 0, y: 0, w: 1244, h: 700 };   // an editor play panel
const DESIGN_WORLD_HEIGHT = 1080;

function run(policy: RenderResolution | undefined, hasStack: boolean, renderTarget = 0, presentationTarget = 0, pixelArt?: boolean) {
    const pp = fakePostProcess(hasStack);
    const pipeline = new RenderPipeline();
    pipeline.setPostProcess(pp as never);
    pipeline.beginFrame(0, presentationTarget);
    pipeline.renderCamera({
        registry: { _cpp: {} as never },
        viewProjection: new Float32Array(16),
        viewportPixels: VP,
        clearFlags: 3,
        elapsed: 0,
        cameraEntity: 1 as never,
        worldHeight: DESIGN_WORLD_HEIGHT,
        renderPolicy: policy,
        renderTarget,
        pixelArt,
    });
    return pp;
}

beforeEach(() => vi.clearAllMocks());

describe('renderCamera — the render size and the present rect', () => {
    it('isolates very wide perspective depth only when the screen cameras clear independently', () => {
        const pp = fakePostProcess(false);
        const pipeline = new RenderPipeline();
        pipeline.setPostProcess(pp as never);
        vi.spyOn(pipeline, 'submitScene').mockImplementation(() => {});
        const view = {
            registry: { _cpp: {} as never }, viewProjection: new Float32Array(16),
            viewportPixels: { x: 200, y: 50, w: 800, h: 600 },
            clearFlags: 3, elapsed: 0,
            perspectiveClip: { clipNear: 0.03, clipFar: 200000 },
        };

        pipeline.renderCamera({ ...view, independentScreenDepth: false });
        expect(pp.begin).not.toHaveBeenCalled();

        pipeline.renderCamera({ ...view, independentScreenDepth: true });
        expect(pp.begin).toHaveBeenCalledTimes(1);
        expect(pp.resize).toHaveBeenCalledWith(800, 600);
        expect(pp.setOutputViewport).toHaveBeenCalledWith(200, 50, 800, 600);
        expect(Renderer.setViewport).toHaveBeenLastCalledWith(0, 0, 800, 600);
        expect(pp.setPresentRequired.mock.calls).toEqual([[true], [false]]);
    });

    it('THE CHANGE: under a render policy the two calls carry different numbers', () => {
        const pp = run(RenderResolution.Design, /*hasStack=*/false);

        // Drawn at the world height, so one world unit is one rendered pixel.
        expect(pp.resize).toHaveBeenCalledWith(expect.any(Number), DESIGN_WORLD_HEIGHT);
        // Landed on the whole panel, which is a different height entirely.
        expect(pp.setOutputViewport).toHaveBeenCalledWith(0, 0, VP.w, VP.h);

        const [, renderH] = pp.resize.mock.calls[0]!;
        const [, , , presentH] = pp.setOutputViewport.mock.calls[0]!;
        expect(renderH).not.toBe(presentH);
    });

    it('engages the chain with no effects on it — the blit that ends it IS the present', () => {
        const pp = run(RenderResolution.Design, /*hasStack=*/false);
        expect(pp.begin).toHaveBeenCalled();
        expect(pp.end).toHaveBeenCalled();
        // No stack means no per-camera effect state to apply or unwind.
        expect(pp._applyForCamera).not.toHaveBeenCalled();
        expect(pp._resetAfterCamera).not.toHaveBeenCalled();
    });

    it('tells the present whether the camera shows pixel art, and says no when it is not told', () => {
        expect(run(RenderResolution.Design, false, 0, 0, true).setPresentPixelArt).toHaveBeenCalledWith(true);
        expect(run(RenderResolution.Design, false).setPresentPixelArt).toHaveBeenCalledWith(false);
    });

    it('SAYS a present is needed, because the rects alone cannot', () => {
        // A 1x letterbox is the same size as its chain and merely offset, which is
        // also what a split-screen viewport looks like. The engine cannot infer the
        // difference, so the decision is stated.
        expect(run(RenderResolution.Design, false).setPresentRequired)
            .toHaveBeenCalledWith(true);
    });

    it('brings the pipeline up itself — with no stack nothing else ever would', () => {
        // Only a stack initialises it, and an uninitialised pipeline reports
        // itself disengaged. Without this the policy goes quietly missing on
        // every project that uses no post-process at all.
        const pp = run(RenderResolution.Design, /*hasStack=*/false);
        expect(pp.init).toHaveBeenCalled();
    });

    it('shares a failed presentation initialization within the frame and retries next frame', () => {
        const pp = fakePostProcess(false);
        pp.init.mockReturnValueOnce(false);
        const pipeline = new RenderPipeline();
        pipeline.setPostProcess(pp as never);

        pipeline.beginFrame();
        expect(pipeline.cameraPresentPlan(VP, DESIGN_WORLD_HEIGHT, RenderResolution.Design).oneToOne).toBe(true);
        expect(pipeline.cameraPresentPlan(VP, DESIGN_WORLD_HEIGHT, RenderResolution.Design).oneToOne).toBe(true);
        expect(pp.init).toHaveBeenCalledTimes(1);

        pipeline.beginFrame();
        expect(pipeline.cameraPresentPlan(VP, DESIGN_WORLD_HEIGHT, RenderResolution.Design).oneToOne).toBe(false);
        expect(pp.init).toHaveBeenCalledTimes(2);
    });

    it('draws the scene into the whole render target, not the panel rect', () => {
        run(RenderResolution.Design, false);
        expect(Renderer.setViewport).toHaveBeenCalledWith(0, 0, expect.any(Number), DESIGN_WORLD_HEIGHT);
    });

    it('...and the default policy leaves both calls agreeing, as they always did', () => {
        // The same measurement on the untouched path. Without it, the assertions
        // above could pass on a pipeline that scaled everything unconditionally.
        const pp = run(undefined, /*hasStack=*/true);
        expect(pp.resize).toHaveBeenCalledWith(VP.w, VP.h);
        expect(pp.setOutputViewport).toHaveBeenCalledWith(VP.x, VP.y, VP.w, VP.h);
        expect(Renderer.setViewport).toHaveBeenCalledWith(VP.x, VP.y, VP.w, VP.h);
    });

    it('...and with no policy and no stack the chain stays out of the frame entirely', () => {
        const pp = run(undefined, /*hasStack=*/false);
        expect(pp.begin).not.toHaveBeenCalled();
        expect(pp.resize).not.toHaveBeenCalled();
    });

    it('draws an authored render texture at its own resolution under the integer display policy', () => {
        const pp = run(RenderResolution.IntegerMultiple, false, 7);

        expect(Renderer.setViewport).toHaveBeenCalledWith(VP.x, VP.y, VP.w, VP.h);
        expect(pp.begin).not.toHaveBeenCalled();
    });

    it('keeps camera effects at the authored render texture resolution', () => {
        const pp = run(RenderResolution.IntegerMultiple, true, 7);

        expect(pp.resize).toHaveBeenCalledWith(VP.w, VP.h);
        expect(pp.setPresentRequired).toHaveBeenCalledWith(false);
        expect(pp._applyForCamera).toHaveBeenCalledWith(1, undefined);
        expect(pp._resetAfterCamera).toHaveBeenCalled();
    });

    it('uses the display policy for a preview that presents to a texture', () => {
        const pp = run(RenderResolution.Design, false, 7, 7);

        expect(pp.resize).toHaveBeenCalledWith(expect.any(Number), DESIGN_WORLD_HEIGHT);
        expect(pp.setOutputViewport).toHaveBeenCalledWith(VP.x, VP.y, VP.w, VP.h);
        expect(pp.begin).toHaveBeenCalled();
    });

    it('a camera whose viewport already matches the world height does not scale', () => {
        // Nothing to gain and a blit to pay for. `oneToOne` is what spares it.
        const pp = fakePostProcess(false);
        const pipeline = new RenderPipeline();
        pipeline.setPostProcess(pp as never);
        pipeline.renderCamera({
            registry: { _cpp: {} as never },
            viewProjection: new Float32Array(16),
            viewportPixels: { x: 0, y: 0, w: 1920, h: 1080 },
            clearFlags: 3,
            elapsed: 0,
            cameraEntity: 1 as never,
            worldHeight: 1080,
            renderPolicy: RenderResolution.Design,
        });
        expect(pp.begin).not.toHaveBeenCalled();
    });

    it('offsets the present rect by the camera viewport, so split-screen still lands right', () => {
        const pp = fakePostProcess(false);
        const pipeline = new RenderPipeline();
        pipeline.setPostProcess(pp as never);
        pipeline.renderCamera({
            registry: { _cpp: {} as never },
            viewProjection: new Float32Array(16),
            viewportPixels: { x: 960, y: 0, w: 960, h: 700 },
            clearFlags: 3,
            elapsed: 0,
            cameraEntity: 1 as never,
            worldHeight: 1080,
            renderPolicy: RenderResolution.Design,
        });
        const [x, , w] = pp.setOutputViewport.mock.calls[0]!;
        expect(x).toBe(960);
        expect(w).toBe(960);
    });
});
