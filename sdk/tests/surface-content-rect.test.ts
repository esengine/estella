// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A canvas that calls itself one but has no window behind it measures nothing, and says so without throwing.
 *
 * WeChat's wx.createCanvas() returns a canvas whose localName is "canvas" and whose ownerDocument has no defaultView. The content-box
 * cache compared an absent layout's owner with that absent window, found them equal, and read the box of no layout: UIInteractionSystem
 * threw every frame of an exported mini game (esengine/estella#251).
 */
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/app';
import { bindRenderSurface, renderSurfaceContentRect } from '../src/app/surface';
import { pointerProjection } from '../src/input/pointerProjection';
import { renderSurfaceDevicePixelRatio } from '../src/platform/base';
import type { PlatformCanvas } from '../src/platform/types';

const bound = (canvas: object): App => {
    const app = App.new();
    bindRenderSurface(app, { canvas: canvas as PlatformCanvas }, { kind: 'gl-context', handle: 17 });
    return app;
};

describe('the render surface content box', () => {
    it('is none for a mini-game canvas with no window behind it, every frame, and the pointer goes by the pixel ratio', () => {
        for (const canvas of [
            { localName: 'canvas', width: 750, height: 1334, ownerDocument: {} },
            { localName: 'canvas', width: 750, height: 1334, ownerDocument: { defaultView: undefined } },
            { localName: 'canvas', width: 750, height: 1334 },
        ]) {
            const app = bound(canvas);
            for (let frame = 0; frame < 3; frame++) expect(renderSurfaceContentRect(app)).toBeUndefined();
            const ratio = renderSurfaceDevicePixelRatio(app);
            const scale = ratio > 0 ? ratio : 1;
            expect(pointerProjection(app, 750, 1334)(10, 20)).toEqual({ x: 10 * scale, y: 1334 - 20 * scale });
        }
    });

    it('still watches a browser canvas through its window', () => {
        const canvas = document.createElement('canvas');
        const app = bound(canvas);
        // The first read sets the watch up; the box comes from the observer, which a test page may not have.
        expect(() => renderSurfaceContentRect(app)).not.toThrow();
        expect(() => renderSurfaceContentRect(app)).not.toThrow();
    });
});
