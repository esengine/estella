// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ads.ts
 * @brief   Rewarded / interstitial ads as an engine service.
 *
 * While an ad shows, the game clock pauses and the audio device suspends without
 * touching user volume; both are restored however the ad ends.
 */
import { defineResource } from '../ecs/resource';
import { platformCreateRewardedAd, platformCreateInterstitialAd, platformCanCreateAds } from '../platform';
import type { PlatformRewardedAd, PlatformInterstitialAd, PlatformRewardedAdResult } from '../platform/types';
import { log } from '../util/logger';
import type { Takeover } from './takeover';

/**
 * An ad source for hosts that have none (editor Play, tests, web dev builds).
 * `create*` mirrors the platform factories so one seam serves both.
 */
export interface AdProvider {
    createRewardedAd(adUnitId: string): PlatformRewardedAd;
    createInterstitialAd(adUnitId: string): PlatformInterstitialAd;
}

export interface MockAdProviderOptions {
    /** Pretend playback in ms. Default 600: long enough to see a broken pause/resume. */
    durationMs?: number;
    /** What `showRewarded` reports. Default true; false exercises the abandoned path. */
    completed?: boolean;
}

/** The pause and audio suspend still run for real, so the editor exercises the frames a device would. */
export function createMockAdProvider(options: MockAdProviderOptions = {}): AdProvider {
    const duration = options.durationMs ?? 600;
    const completed = options.completed ?? true;
    const wait = (): Promise<void> => new Promise((r) => setTimeout(r, duration));
    return {
        createRewardedAd: (adUnitId) => ({
            preload: () => Promise.resolve(),
            show: async () => {
                log.info('services', `mock rewarded ad "${adUnitId}" (${duration}ms, completed=${completed})`);
                await wait();
                return { completed };
            },
            destroy: () => {},
        }),
        createInterstitialAd: (adUnitId) => ({
            preload: () => Promise.resolve(),
            show: async () => {
                log.info('services', `mock interstitial ad "${adUnitId}" (${duration}ms)`);
                await wait();
            },
            destroy: () => {},
        }),
    };
}

export class AdsAPI {
    private readonly takeover_: Takeover;
    private provider_: AdProvider | null = null;
    private readonly rewarded_ = new Map<string, PlatformRewardedAd>();
    private readonly interstitials_ = new Map<string, PlatformInterstitialAd>();
    private showing_ = false;

    /** @param takeover Shared, so a store overlay opening during an ad is one covered game, not two. */
    constructor(takeover: Takeover) {
        this.takeover_ = takeover;
    }

    /** Whether the platform or an installed provider supplies ads. */
    get available(): boolean {
        return this.provider_ !== null || platformCanCreateAds();
    }

    /** True while an ad covers the game (the clock is paused, audio suspended). */
    get showing(): boolean {
        return this.showing_;
    }

    /** An {@link AdProvider} that answers instead of the platform; null clears it and drops cached units. */
    setProvider(provider: AdProvider | null): void {
        this.provider_ = provider;
        this.dropCachedUnits_();
    }

    /** Best-effort: a preload failure only means show() pays the load. */
    preloadRewarded(adUnitId: string): Promise<void> {
        const ad = this.rewardedUnit_(adUnitId);
        return ad ? ad.preload().catch(() => {}) : Promise.resolve();
    }

    /**
     * Resolves with whether the reward was earned, once the game runs again.
     * Rejects with no ad source, no fill, or another ad showing (not queued);
     * game state is restored in every path.
     */
    showRewarded(adUnitId: string): Promise<PlatformRewardedAdResult> {
        if (this.showing_) return Promise.reject(new Error(AdsAPI.ALREADY_SHOWING));
        const ad = this.rewardedUnit_(adUnitId);
        if (!ad) return Promise.reject(new Error(AdsAPI.NO_SOURCE));
        return this.withTakeover_(() => ad.show());
    }

    /** Show an interstitial; resolves when it closed. Same contract as
     *  {@link showRewarded}, minus the reward. */
    showInterstitial(adUnitId: string): Promise<void> {
        if (this.showing_) return Promise.reject(new Error(AdsAPI.ALREADY_SHOWING));
        const ad = this.interstitialUnit_(adUnitId);
        if (!ad) return Promise.reject(new Error(AdsAPI.NO_SOURCE));
        return this.withTakeover_(() => ad.show());
    }

    private static readonly ALREADY_SHOWING = 'an ad is already showing — wait for it to close before requesting another';

    private static readonly NO_SOURCE =
        'no ad source on this platform — check Ads.available, or install a provider (the editor installs a mock in play mode)';

    /** Separate from the takeover: `showing` answers for ads only, not store overlays. */
    private async withTakeover_<T>(show: () => Promise<T>): Promise<T> {
        this.showing_ = true;
        try {
            return await this.takeover_.around(show);
        } finally {
            this.showing_ = false;
        }
    }

    private rewardedUnit_(adUnitId: string): PlatformRewardedAd | null {
        let ad = this.rewarded_.get(adUnitId) ?? null;
        if (!ad) {
            ad = this.provider_?.createRewardedAd(adUnitId) ?? platformCreateRewardedAd(adUnitId);
            if (ad) this.rewarded_.set(adUnitId, ad);
        }
        return ad;
    }

    private interstitialUnit_(adUnitId: string): PlatformInterstitialAd | null {
        let ad = this.interstitials_.get(adUnitId) ?? null;
        if (!ad) {
            ad = this.provider_?.createInterstitialAd(adUnitId) ?? platformCreateInterstitialAd(adUnitId);
            if (ad) this.interstitials_.set(adUnitId, ad);
        }
        return ad;
    }

    private dropCachedUnits_(): void {
        for (const ad of this.rewarded_.values()) ad.destroy();
        for (const ad of this.interstitials_.values()) ad.destroy();
        this.rewarded_.clear();
        this.interstitials_.clear();
    }
}

export const Ads = defineResource<AdsAPI>(null!, 'Ads');
