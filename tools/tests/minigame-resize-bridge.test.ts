// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { MiniGamePlatformAdapter } from '../../sdk/src/platform/minigame/adapter';
import type { MiniGameProfile } from '../../sdk/src/platform/minigame/api';
import { HOST_PAGE, miniGameResizeBridge } from '../launchers/minigameHost.mjs';

it('notifies each subscriber once and lets it unsubscribe independently', () => {
    const target = Object.assign(new EventTarget(), { innerWidth: 960, innerHeight: 540 });
    const bridge = miniGameResizeBridge(target);
    const first = vi.fn();
    const second = vi.fn();

    bridge.onWindowResize(first);
    bridge.onWindowResize(first);
    bridge.onWindowResize(second);
    target.dispatchEvent(new Event('resize'));
    expect(first).toHaveBeenCalledOnce();
    expect(first).toHaveBeenCalledWith({ windowWidth: 960, windowHeight: 540 });

    bridge.offWindowResize(first);
    target.innerWidth = 540;
    target.innerHeight = 960;
    target.dispatchEvent(new Event('resize'));
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenNthCalledWith(2, { windowWidth: 540, windowHeight: 960 });
    expect(HOST_PAGE('game.js')).toContain(miniGameResizeBridge.toString());
});

it('resizes the mini-game display canvas at the current pixel ratio', () => {
    const target = Object.assign(new EventTarget(), { innerWidth: 320, innerHeight: 180 });
    const canvas = { width: 0, height: 0 };
    const global = {
        ...miniGameResizeBridge(target),
        createCanvas: () => canvas,
        getSystemInfoSync: () => ({ windowWidth: target.innerWidth, windowHeight: target.innerHeight, pixelRatio: 2 }),
    };
    const adapter = new MiniGamePlatformAdapter({ id: 'wechat', global } as unknown as MiniGameProfile);

    adapter.createScreenCanvas();
    expect(canvas).toEqual({ width: 640, height: 360 });
    target.innerWidth = 180;
    target.innerHeight = 320;
    target.dispatchEvent(new Event('resize'));
    expect(canvas).toEqual({ width: 360, height: 640 });
});
