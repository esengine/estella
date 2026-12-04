// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
// @ts-expect-error — the render runner imports the same JavaScript module.
import { applyFieldWrites } from '../render-host/fieldWrites.mjs';

it('captures the final requested frame after the preceding field writes settle', async () => {
    const writes = [
        { entity: 1, component: 'Transform', key: 'position.x', value: 0, steps: 2 },
        { entity: 1, component: 'Transform', key: 'position.x', value: 10, steps: 1 },
    ];
    let frameNumber = 0;
    let position = -1;
    const api = {
        setField: vi.fn((_entity, _component, _key, _type, value: number) => { position = value; }),
        async step() { frameNumber++; },
        async captureNextViewportPixels() {
            await this.step();
            return { frameNumber, position };
        },
    };
    const result = await applyFieldWrites(api, writes, true);
    expect(result).toEqual({ wrote: 'position.x,position.x', frame: { frameNumber: 3, position: 10 } });
    expect(frameNumber).toBe(3);
    expect(api.setField).toHaveBeenNthCalledWith(2, 1, 'Transform', 'position.x', 'asset', 10);
});

it('advances every requested step when the caller leaves readback to the runner', async () => {
    const api = { setField: vi.fn(), step: vi.fn(), captureNextViewportPixels: vi.fn() };
    const result = await applyFieldWrites(api, [
        { entity: 1, component: 'Transform', key: 'position.x', value: 10, steps: 2 },
    ]);
    expect(result).toEqual({ wrote: 'position.x', frame: null });
    expect(api.step).toHaveBeenCalledTimes(2);
    expect(api.captureNextViewportPixels).not.toHaveBeenCalled();
});
