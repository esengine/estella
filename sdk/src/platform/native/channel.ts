// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    platform/native/channel.ts
 * @brief   The app's own native code behind {@link PlatformNativeChannel}, and ads over it.
 *
 * The host carries only text; this decodes it. The engine links no ad SDK: a project
 * whose native code answers {@link NATIVE_ADS_SHOW} has ads, and one that does not has none.
 */
import type {
    PlatformInterstitialAd, PlatformNativeChannel, PlatformRewardedAd, PlatformRewardedAdResult,
} from '../types';
import type { NativeChannelBridge } from './bridge';

/** Args `{ kind: 'rewarded' | 'interstitial', unitId }`; answers once the ad has closed,
 *  with `{ completed: boolean }` for a rewarded one. */
export const NATIVE_ADS_SHOW = 'ads.show';
/** Same args; optional for a handler to answer. */
export const NATIVE_ADS_PRELOAD = 'ads.preload';

function decode(method: string, text: string): unknown {
    if (text === '') return undefined;
    try {
        return JSON.parse(text);
    } catch {
        throw new Error(`native "${method}" answered with something that is not JSON: ${text.slice(0, 120)}`);
    }
}

export function createNativeChannel(bridge: NativeChannelBridge): PlatformNativeChannel {
    const listeners = new Map<string, Set<(data: unknown) => void>>();
    let unsubscribe: (() => void) | null = null;

    const dispatch = (name: string, payload: string): void => {
        const set = listeners.get(name);
        if (!set || set.size === 0) return;
        let data: unknown;
        try {
            data = decode(name, payload);
        } catch (error) {
            // One malformed event must not stop the others in the same frame.
            console.error(error);
            return;
        }
        // A copy: a listener may remove itself, or add another, while it runs.
        for (const handler of [...set]) handler(data);
    };

    return {
        has: (method) => bridge.has(method),
        async call(method, args) {
            const text = await bridge.call(method, args === undefined ? 'null' : JSON.stringify(args));
            return decode(method, text);
        },
        on(event, handler) {
            let set = listeners.get(event);
            if (!set) listeners.set(event, set = new Set());
            set.add(handler);
            unsubscribe ??= bridge.subscribe(dispatch);
            return () => {
                set.delete(handler);
                if (set.size === 0) listeners.delete(event);
                if (listeners.size === 0 && unsubscribe) {
                    unsubscribe();
                    unsubscribe = null;
                }
            };
        },
    };
}

export function nativeChannelHasAds(channel: PlatformNativeChannel): boolean {
    return channel.has(NATIVE_ADS_SHOW);
}

function preload(channel: PlatformNativeChannel, kind: 'rewarded' | 'interstitial', unitId: string): Promise<void> {
    // Optional: a handler that only shows loads when asked to show.
    if (!channel.has(NATIVE_ADS_PRELOAD)) return Promise.resolve();
    return channel.call(NATIVE_ADS_PRELOAD, { kind, unitId }).then(() => {});
}

export function createNativeRewardedAd(channel: PlatformNativeChannel, unitId: string): PlatformRewardedAd {
    return {
        preload: () => preload(channel, 'rewarded', unitId),
        async show(): Promise<PlatformRewardedAdResult> {
            const result = await channel.call(NATIVE_ADS_SHOW, { kind: 'rewarded', unitId });
            // Only an explicit verdict grants the reward.
            return { completed: (result as { completed?: unknown } | null | undefined)?.completed === true };
        },
        // The unit lives in the app's SDK, which frees it as it sees fit.
        destroy: () => {},
    };
}

export function createNativeInterstitialAd(channel: PlatformNativeChannel, unitId: string): PlatformInterstitialAd {
    return {
        preload: () => preload(channel, 'interstitial', unitId),
        show: () => channel.call(NATIVE_ADS_SHOW, { kind: 'interstitial', unitId }).then(() => {}),
        destroy: () => {},
    };
}
