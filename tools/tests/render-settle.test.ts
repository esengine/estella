// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, expect, it, vi } from 'vitest';
// @ts-expect-error — JS module passed directly to Playwright
import { settleRender } from '../lib/renderSettle.mjs';

afterEach(() => vi.unstubAllGlobals());

function scene(counts: (frame: number) => Record<string, number>) {
    let frame = -1;
    vi.stubGlobal('__estellaCooked', {
        step: async () => { frame++; },
        render: () => ({ 'batch.draws': 6, ...counts(frame) }),
    });
}

it('requires twenty consecutive stable checks after a preview even if the draw count never changes', async () => {
    scene(i => ({ 'render.mesh.previewing': i < 24 || i === 41 ? 16 : 0 }));
    expect(await settleRender({ attempts: 62, delay: 0 })).toBe(61);
});

it('rejects measurements that never leave preview shading', async () => {
    scene(() => ({ 'render.mesh.previewing': 4096 }));
    await expect(settleRender({ attempts: 25, delay: 0 })).rejects.toThrow('4096 preview meshes');
});

it('rejects an empty viewport and skipped programs', async () => {
    scene(() => ({ 'batch.draws': 0 }));
    await expect(settleRender({ attempts: 25, delay: 0 })).rejects.toThrow('0 draws');
    scene(() => ({ 'render.draws.waitingForProgram': 3 }));
    await expect(settleRender({ attempts: 25, delay: 0 })).rejects.toThrow('3 waiting draws');
});

it('allows a steady 2D scene with unused programs queued', async () => {
    scene(() => ({ 'batch.draws': 1, 'render.programs.pending': 2 }));
    expect(await settleRender({ attempts: 21, delay: 0 })).toBe(20);
});
