// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app/app';
import { setNativeEngineApi } from '../src/ecs/bridge/engineApi';
import { captureFrameReport, type DeviceHealth } from '../src/render/frameDebugReport';
import { DeviceStatus } from '../src/render/renderer';

const REPORT = 'GPU device lost: context-lost [backend=WebGL2, frame=41]';
const app = { wasmModule: null } as unknown as App;

/** A capture engine whose frames never hold a capture. */
function engineThatDrawsNothing(): void {
    setNativeEngineApi({
        renderer_captureNextFrame() {},
        renderer_hasCapturedData: () => 0,
        HEAPU8: new Uint8Array(8),
    } as never);
}

function device(lost: () => boolean): DeviceHealth {
    return { status: () => (lost() ? DeviceStatus.Lost : DeviceStatus.Live), report: () => (lost() ? REPORT : '') };
}

describe('frame capture on a lost GPU device', () => {
    afterEach(() => setNativeEngineApi(null));

    it('says the device was gone before the capture, without waiting for frames', async () => {
        engineThatDrawsNothing();
        let frames = 0;
        const capture = captureFrameReport(app, async () => { frames++; }, undefined, device(() => true));
        await expect(capture).rejects.toThrow(/already lost before this capture.*did not cause it: GPU device lost: context-lost/);
        expect(frames).toBe(0);
    });

    it('says the device was lost during the capture when it goes while frames render', async () => {
        engineThatDrawsNothing();
        let frames = 0;
        const capture = captureFrameReport(app, async () => { frames++; }, undefined, device(() => frames >= 2));
        await expect(capture).rejects.toThrow(/lost during this capture: GPU device lost: context-lost \[backend=WebGL2, frame=41\]/);
    });

    it('still answers null for a frame that drew nothing on a live device', async () => {
        engineThatDrawsNothing();
        await expect(captureFrameReport(app, async () => {}, undefined, device(() => false))).resolves.toBeNull();
    });
});
