// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// A skeleton poses inside its own runtime, where no change stamp sees it: a frame that drew one asks render-on-demand for the next.
import { describe, expect, it, vi } from 'vitest';
import { addSkeletalSubmit } from '../src/skeletal/submitDomains';
import type { App } from '../src/app/app';
import type { Entity } from '../src/types';

vi.mock('../src/ecs/bridge/engineApi', async (original) => ({
    ...await original<typeof import('../src/ecs/bridge/engineApi')>(),
    worldEngineApi: () => ({ ui_isScreenDomain: (_registry: unknown, entity: number) => entity === 2 }),
}));

/** The camera's and the overlay's callbacks over skeletons 1 (world) and 2 (screen), of which `active` are. */
function setup(active: number[]) {
    const request = vi.fn();
    let camera!: (pass: unknown) => void, screen!: (pass: unknown) => void;
    const app = {
        world: { isEntityActive: (e: number) => active.includes(e) },
        pipeline: {
            demand: { request },
            addPreFlushCallback: (cb: typeof camera) => { camera = cb; return () => {}; },
            addScreenOverlayCallback: (cb: typeof screen) => { screen = cb; return () => {}; },
        },
    } as unknown as App;
    addSkeletalSubmit(app, () => null, (_core, _registry, include) => { for (const e of [1, 2]) include(e as Entity); });
    return { request, camera: () => camera({ _cpp: {} }), screen: () => screen({ _cpp: {} }) };
}

describe('render-on-demand with skeletons', () => {
    it('a frame that draws a skeleton asks for the next, in the pass that owns it', () => {
        const world = setup([1]);
        world.screen();
        expect(world.request).not.toHaveBeenCalled();
        world.camera();
        expect(world.request).toHaveBeenCalled();
        const overlay = setup([2]);
        overlay.camera();
        expect(overlay.request).not.toHaveBeenCalled();
        overlay.screen();
        expect(overlay.request).toHaveBeenCalled();
    });

    it('inactive skeletons let the screen rest', () => {
        const none = setup([]);
        none.camera();
        none.screen();
        expect(none.request).not.toHaveBeenCalled();
    });
});
