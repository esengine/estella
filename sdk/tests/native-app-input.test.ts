// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    native-app-input.test.ts
 * @brief   The native App runtime (Stage B foundation): the same App + the native
 *          platform. A mock NativeBridge captures the input listener the SDK's real
 *          inputPlugin subscribes, so host touch flows through the actual
 *          inputPlugin -> native adapter -> Input resource path, headless.
 */
import { describe, expect, it, vi } from 'vitest';
import { createNativeApp } from '../src/ecs/bridge/nativeRuntime';
import { Input } from '../src/input/input';
import type { NativeBridge, NativeInputListener } from '../src/platform/native/bridge';
import { hostWithRegistryOps } from './helpers/nativeRegistryOps';

/** A NativeBridge whose registerInput captures the engine's listener; everything
 *  else is a stub (input needs none of it). */
function makeBridge() {
    let listener: NativeInputListener | null = null;
    const bridge: NativeBridge = {
        readFile: async () => new ArrayBuffer(0),
        fileExists: async () => false,
        fetch: async () => ({ ok: false, status: 404 }),
        loadImagePixels: async () => ({ width: 0, height: 0, pixels: new Uint8Array(0) }),
        getStorageItem: () => null,
        setStorageItem: () => {},
        removeStorageItem: () => {},
        storageKeys: () => [],
        registerInput: (l) => { listener = l; return () => { listener = null; }; },
        devicePixelRatio: () => 1,
    };
    return { bridge, listener: () => listener };
}

describe('createNativeApp', () => {
    it('gives a replacement game on the same bridge exclusive host input across late teardown', () => {
        const { bridge, listener } = makeBridge();
        const first = createNativeApp(bridge, hostWithRegistryOps());
        listener()!.onTouchStart(1, 10, 20);
        const next = createNativeApp(bridge, hostWithRegistryOps());
        expect(first.getResource(Input).touches.size).toBe(0);
        first.quit();
        listener()!.onTouchStart(2, 30, 40);
        expect(next.getResource(Input).getMousePosition()).toEqual({ x: 30, y: 40 });
        expect(next.getResource(Input).touches.size).toBe(1);
        next.quit();
        expect(listener()).toBeNull();
    });

    it('withdraws host input if the bridge rejects the following hide subscription', () => {
        const { bridge, listener } = makeBridge();
        const error = new Error('host is closing');
        bridge.onHide = vi.fn(() => { throw error; });
        expect(() => createNativeApp(bridge, hostWithRegistryOps())).toThrow(error);
        expect(listener()).toBeNull();
        delete bridge.onHide;
        const next = createNativeApp(bridge, hostWithRegistryOps());
        expect(listener()).not.toBeNull();
        next.quit();
    });

    it('unwinds already installed plugins when a later native plugin fails to build', () => {
        const { bridge, listener } = makeBridge();
        const failure = new Error('visibility service stopped');
        const off = vi.fn();
        bridge.onHide = vi.fn().mockReturnValueOnce(off).mockImplementation(() => { throw failure; });
        expect(() => createNativeApp(bridge, hostWithRegistryOps())).toThrow(failure);
        expect(listener()).toBeNull();
        expect(off).toHaveBeenCalledOnce();
    });

    it('routes host touch through the real input plugin to the Input resource', async () => {
        const { bridge, listener } = makeBridge();
        const app = createNativeApp(bridge, hostWithRegistryOps());

        // First tick finishes plugin builds: inputPlugin.build calls
        // getPlatform().bindInputEvents, which registers with the host bridge.
        await app.tick(0);
        const l = listener();
        expect(l).not.toBeNull();                       // the SDK subscribed to host input

        // The host pushes touch; the native adapter synthesizes the primary pointer.
        l!.onTouchStart(0, 100, 200);
        l!.onTouchMove(0, 150, 250);
        await app.tick(1 / 60);

        const input = app.getResource(Input);
        expect(input.getMousePosition()).toEqual({ x: 150, y: 250 });

        const drag = input.getTouch(0)!;
        l!.onTouchEnd(0, 172, 251);
        expect(input.getTouchEnd(drag)).toEqual({ id: 0, x: 172, y: 251 });
        l!.onTouchStart(0, 300, 200);
        const next = input.getTouch(0)!;
        l!.onTouchMove(0, 310, 202);
        l!.onTouchEnd(0);
        expect(input.getTouchEnd(next)).toEqual({ id: 0, x: 310, y: 202 });
        expect(input.getTouchEnd(drag)).toBe(drag);
        await app.tick(1 / 60);
        app.quit();
    });

    it('gives the game the real World over the native core', async () => {
        const { bridge } = makeBridge();
        const app = createNativeApp(bridge, hostWithRegistryOps());
        await app.tick(0);
        expect(app.world).toBeDefined();
        expect(app.world.hasCpp).toBe(true);            // connected to the native registry
        app.quit();
    });
});
