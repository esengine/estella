// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { applyColorSpace, applyFrameOptions } from '../src/app/renderOptions';
import { createNativeEngineApi } from '../src/ecs/bridge/nativeEngineApi.generated';
import { linearColorSpace, setLinearColorSpace } from '../src/ecs/env';
import { packagedAppOptions } from '../src/runtime/packagedRuntime';

it.each(['native', 'wasm'])('passes the packaged colour pipeline to %s and resets it on reload', host => {
    const space = vi.fn();
    const curve = vi.fn();
    const api = host === 'native'
        ? createNativeEngineApi({ es_renderer_setColorSpace: space, es_postprocess_setOutputTransform: curve })
        : { renderer_setColorSpace: space, postprocess_setOutputTransform: curve };
    const before = linearColorSpace();
    try {
        for (const config of [
            { colorSpace: 'linear', outputTransform: 'neutral' },
            { colorSpace: 'linear', outputTransform: 'aces' },
            {},
        ] as const) {
            const options = packagedAppOptions(config);
            applyColorSpace(api, options);
            expect(linearColorSpace()).toBe(options.colorSpace === 'linear');
            applyFrameOptions(api, options);
        }
        expect(space.mock.calls).toEqual([[1], [1], [0]]);
        expect(curve.mock.calls).toEqual([[2], [1], [0]]);
    } finally {
        setLinearColorSpace(before);
    }
});
