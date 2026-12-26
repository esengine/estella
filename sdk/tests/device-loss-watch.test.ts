// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Who hears that a device is lost, when one engine serves many Apps in turn (the editor's Play): once per device,
 *        whether or not an App is running, and with a replacement asked for until the host has one.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
    DeviceLostReason, initRendererAPI, shutdownRendererAPI, watchWebGPUDeviceLoss,
} from '../src/render/renderer';
import type { ESEngineModule } from '../src/wasm';

interface FakeDevice { name: string; lost: Promise<{ reason: string; message: string }>; lose(reason?: string): void }
function fakeDevice(name: string): FakeDevice {
    let lose!: (info: { reason: string; message: string }) => void;
    const lost = new Promise<{ reason: string; message: string }>((resolve) => { lose = resolve; });
    return { name, lost, lose: (reason = 'unknown') => lose({ reason, message: `${name} is gone` }) };
}

const requestAdapter = vi.fn<() => Promise<unknown>>();
const has = (device: FakeDevice) => ({ features: new Set(), limits: {}, requestDevice: async () => device });

function core(first?: FakeDevice) {
    return {
        preinitializedWebGPUDevice: first,
        notifyDeviceLost: vi.fn(), provideReplacementDevice: vi.fn(),
        _malloc: () => 0, _free: () => {},
    };
}
const asModule = (m: object) => m as unknown as ESEngineModule;

beforeEach(() => {
    vi.useFakeTimers();
    requestAdapter.mockReset();
    vi.stubGlobal('navigator', { gpu: { requestAdapter } });
});
afterEach(() => {
    shutdownRendererAPI();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

it('answers one lost device with one report and one replacement, however many Apps the engine has served', async () => {
    const first = fakeDevice('first'), second = fakeDevice('second');
    const m = core(first);
    for (let play = 0; play < 3; play++) watchWebGPUDeviceLoss(asModule(m));
    requestAdapter.mockResolvedValue(has(second));
    first.lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.notifyDeviceLost.mock.calls).toEqual([[DeviceLostReason.Unknown, 'first is gone']]);
    expect(requestAdapter).toHaveBeenCalledTimes(1);
    expect(m.provideReplacementDevice).toHaveBeenCalledTimes(1);

    // The next Play is not told of the first device again, and the one in use is watched.
    watchWebGPUDeviceLoss(asModule(m));
    await vi.advanceTimersByTimeAsync(0);
    expect(m.notifyDeviceLost).toHaveBeenCalledTimes(1);
    second.lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.notifyDeviceLost).toHaveBeenLastCalledWith(DeviceLostReason.Unknown, 'second is gone');
});

it('goes on asking for a device while the host has none', async () => {
    const first = fakeDevice('first');
    const m = core(first);
    watchWebGPUDeviceLoss(asModule(m));
    requestAdapter.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('GPU process is starting'))
        .mockResolvedValue(has(fakeDevice('second')));
    first.lose();
    await vi.advanceTimersByTimeAsync(300);
    expect(m.provideReplacementDevice).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(requestAdapter).toHaveBeenCalledTimes(3);
    expect(m.provideReplacementDevice).toHaveBeenCalledTimes(1);
});

it('replaces nothing for a device destroyed with its renderer', async () => {
    const first = fakeDevice('first');
    const m = core(first);
    watchWebGPUDeviceLoss(asModule(m));
    first.lose('destroyed');
    await vi.advanceTimersByTimeAsync(1000);
    expect(requestAdapter).not.toHaveBeenCalled();
});

it('tells the engine of a WebGL context lost between two Apps', () => {
    const canvas = new EventTarget();
    const context = { canvas, texStorage2D: () => {} };
    const m = { ...core(), GL: { contexts: [null, { GLctx: context }], currentContext: { GLctx: context } } };
    initRendererAPI(asModule(m));
    shutdownRendererAPI();
    const lost = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(m.notifyDeviceLost.mock.calls).toEqual([[DeviceLostReason.ContextLost, expect.any(String)]]);
});
