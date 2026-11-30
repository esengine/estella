// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { MiniGamePlatformAdapter } from '../src/platform/minigame/adapter';
import type { MiniGameGlobal } from '../src/platform/minigame/api';

function makeHost() {
    const loadSubpackage = vi.fn<NonNullable<MiniGameGlobal['loadSubpackage']>>();
    const global = { loadSubpackage } as unknown as MiniGameGlobal;
    const adapter = new MiniGamePlatformAdapter({ id: 'wechat', hostLabel: 'WeChat', global });
    return { adapter, loadSubpackage };
}

it('shares a host load for each package and remembers a successful mount', async () => {
    const { adapter, loadSubpackage } = makeHost();
    const first = adapter.loadSubpackage('forest');
    const second = adapter.loadSubpackage('forest');
    const other = adapter.loadSubpackage('city');

    expect(loadSubpackage.mock.calls.map(([request]) => request.name)).toEqual(['forest', 'city']);
    loadSubpackage.mock.calls[0][0].success?.();
    loadSubpackage.mock.calls[1][0].success?.();
    await Promise.all([first, second, other]);
    await adapter.loadSubpackage('forest');
    expect(loadSubpackage).toHaveBeenCalledTimes(2);
});

it('rejects concurrent waiters and permits a fresh mount after a host failure', async () => {
    const { adapter, loadSubpackage } = makeHost();
    const first = adapter.loadSubpackage('forest');
    const second = adapter.loadSubpackage('forest');
    const failure = { errMsg: 'offline', detail: {} };
    failure.detail = failure;
    const rejected = Promise.all([
        expect(first).rejects.toThrow('offline'),
        expect(second).rejects.toThrow('offline'),
    ]);

    expect(() => loadSubpackage.mock.calls[0][0].fail?.(failure)).not.toThrow();
    await rejected;
    const retry = adapter.loadSubpackage('forest');
    expect(loadSubpackage).toHaveBeenCalledTimes(2);
    loadSubpackage.mock.calls[1][0].success?.();
    await retry;
});
