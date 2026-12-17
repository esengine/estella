// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  serviceSupport.ts
 * @brief Which engine services a packaging target can provide, answered before a build exists.
 *
 * The runtime asks the installed adapter; the build dialog has no host to ask, so it reads this.
 * It may be less precise than the device, never more confident. `service-support.test.ts` holds it
 * against the adapters that will be installed.
 */
import type { ExportPlatform } from './platforms';

/** The services an adapter may decline: each is one optional method group on `PlatformAdapter` (sdk/src/platform/types.ts). */
export const GAME_SERVICES = ['ads', 'share', 'signIn', 'purchase', 'achievements'] as const;
export type GameService = (typeof GAME_SERVICES)[number];

/** `unknown` means the engine wires the call and the host decides. */
export type ServiceSupport = 'yes' | 'no' | 'unknown';

/** One service on one target. */
export interface ServiceStatus {
    readonly service: GameService;
    readonly support: ServiceSupport;
    /** Why, quoted verbatim where the source is the platform's own words, so it can be checked against the vendor's docs. */
    readonly note: string;
}

const ACHIEVEMENTS_LOCAL_ONLY =
    'Only Steam backs achievements with a platform. Elsewhere the service keeps its local provider:'
    + ' unlocks are recorded and readable, and there is no system notification.';

const NO_HOST_ABOVE =
    'This platform\'s adapter declares no such method — there is no host above the game offering it.'
    + ' A game can still install a provider of its own.';

function noHostServices(): readonly ServiceStatus[] {
    return GAME_SERVICES.map((service) => ({
        service,
        support: 'no' as const,
        note: service === 'achievements' ? ACHIEVEMENTS_LOCAL_ONLY : NO_HOST_ABOVE,
    }));
}

/** Sourced from `minigame-api-typings`, Tencent's published declaration and a dependency here. */
const WECHAT_SERVICES: readonly ServiceStatus[] = [
    {
        service: 'ads',
        support: 'yes',
        note: 'wx.createRewardedVideoAd / wx.createInterstitialAd — declared by minigame-api-typings,'
            + ' WeChat\'s own published API declaration.'
            + ' An ad unit id from the mini-game console is still needed before a unit fills.',
    },
    {
        service: 'share',
        support: 'yes',
        note: 'wx.shareAppMessage / wx.onShareAppMessage — declared by minigame-api-typings.'
            + ' No host reports whether a share went through, so neither does the engine.',
    },
    {
        service: 'signIn',
        support: 'yes',
        note: 'wx.login — declared by minigame-api-typings. It yields a code your own server exchanges;'
            + ' the engine hands the code over and never talks to WeChat\'s server itself.',
    },
    {
        service: 'purchase',
        support: 'unknown',
        note: 'wx.requestMidasPayment 「发起购买游戏币支付请求」(需要基础库 2.19.2) —'
            + ' https://developers.weixin.qq.com/minigame/dev/api/midas-payment/wx.requestMidasPayment.html'
            + ' Two things no build can see decide it: the account must have 虚拟支付 enabled, and WeChat'
            + ' permits the call on Android only — it is refused on an iPhone.',
    },
    { service: 'achievements', support: 'no', note: ACHIEVEMENTS_LOCAL_ONLY },
];

/** Same family adapter as WeChat, but no published `tt` declaration exists here to confirm the calls. */
const DOUYIN_SERVICES: readonly ServiceStatus[] = [
    {
        service: 'ads',
        support: 'unknown',
        note: 'The engine forwards to tt.createRewardedVideoAd / tt.createInterstitialAd. No published'
            + ' declaration for tt is available here, so whether this host has them is the host\'s answer.',
    },
    {
        service: 'share',
        support: 'unknown',
        note: 'The engine forwards to tt.shareAppMessage / tt.onShareAppMessage, unverified on a device.',
    },
    {
        service: 'signIn',
        support: 'unknown',
        note: 'The engine forwards to tt.login, unverified on a device.',
    },
    {
        service: 'purchase',
        support: 'no',
        note: 'The engine sells nothing on Douyin. Payment in the mini-game family is WeChat\'s'
            + ' requestMidasPayment with WeChat\'s rules; Douyin\'s call is its own, and there is no source'
            + ' here for its name or its fields — so the profile leaves the slot empty rather than charge a'
            + ' player through a call invented from a guess.',
    },
    { service: 'achievements', support: 'no', note: ACHIEVEMENTS_LOCAL_ONLY },
];

/** From open.kuaishou.com/miniGameDocs; nothing here has run on a device yet. */
const KUAISHOU_SERVICES: readonly ServiceStatus[] = [
    {
        service: 'ads',
        support: 'unknown',
        note: 'The engine forwards to ks.createRewardedVideoAd / ks.createInterstitialAd, which Kuaishou documents'
            + ' (onClose carries isEnded, as WeChat\'s does); unverified on a device.',
    },
    {
        service: 'share',
        support: 'unknown',
        note: 'ks.shareAppMessage is documented as an active share only, keyed by a templateId from the console;'
            + ' there is no passive share menu to answer, so setShareCard reaches nothing here.',
    },
    {
        service: 'signIn',
        support: 'unknown',
        note: 'The engine forwards to ks.login, which yields a code your server exchanges; unverified on a device.',
    },
    {
        service: 'purchase',
        support: 'no',
        note: 'Kuaishou sells through ks.requestGamePayment, whose order is signed by the game\'s server'
            + ' (sign, goods_name, third_party_trade_no) and needs an ISBN to enable — a shape the engine\'s'
            + ' purchase request does not carry, so the profile leaves the slot empty.',
    },
    { service: 'achievements', support: 'no', note: ACHIEVEMENTS_LOCAL_ONLY },
];

/** From miniapp.bilibili.com/small-game-doc; nothing here has run on a device yet. */
const BILIBILI_SERVICES: readonly ServiceStatus[] = [
    {
        service: 'ads',
        support: 'unknown',
        note: 'bl.createRewardedVideoAd is documented (onClose carries isEnded); no interstitial is —'
            + ' 「当前支持激励视频广告」 — so showInterstitial has no unit to show. Unverified on a device.',
    },
    {
        service: 'share',
        support: 'unknown',
        note: 'bl.shareAppMessage and the passive bl.onShareAppMessage are documented; imageUrl must be on'
            + ' Bilibili\'s own image server (「暂不支持非 bilibili 图片服务器资源地址」). Unverified on a device.',
    },
    {
        service: 'signIn',
        support: 'unknown',
        note: 'bl.login yields a code your server exchanges at Bilibili\'s jscode2session; unverified on a device.',
    },
    {
        service: 'purchase',
        support: 'no',
        note: 'Bilibili sells through bl.requestRecharge, which takes an order your server creates —'
            + ' a shape the engine\'s purchase request does not carry, so the profile leaves the slot empty.',
    },
    { service: 'achievements', support: 'no', note: ACHIEVEMENTS_LOCAL_ONLY },
];

/** From vivo's and OPPO's docs; run in vivo's emulator only, never on a device. */
const QUICKGAME_SERVICES: readonly ServiceStatus[] = [
    {
        service: 'ads',
        support: 'unknown',
        note: 'qg.createRewardedVideoAd / qg.createInterstitialAd are documented by vivo and OPPO (onClose carries'
            + ' isEnded); a phone that is not the vendor\'s only gets preview ads. Unverified on a device.',
    },
    {
        service: 'share',
        support: 'no',
        note: 'The hosts share through their own qg.share rather than shareAppMessage, so the engine\'s share sheet'
            + ' reports itself unavailable here.',
    },
    {
        service: 'signIn',
        support: 'unknown',
        note: 'The engine forwards to qg.login; what it yields differs between vendors. Unverified on a device.',
    },
    {
        service: 'purchase',
        support: 'no',
        note: 'Each vendor sells through its own qg.pay with a server-signed order — a shape the engine\'s purchase'
            + ' request does not carry, so the profile leaves the slot empty.',
    },
    { service: 'achievements', support: 'no', note: ACHIEVEMENTS_LOCAL_ONLY },
];

/** From opendocs.alipay.com/mini-game; nothing here has run on a device yet. */
const ALIPAY_SERVICES: readonly ServiceStatus[] = [
    {
        service: 'ads',
        support: 'unknown',
        note: 'The engine forwards to my.createRewardedAd / my.createInterstitialAd (onClose carries isEnded);'
            + ' unverified on a device.',
    },
    {
        service: 'share',
        support: 'unknown',
        note: 'The engine sets the card on my.onShareAppMessage and opens my.showSharePanel, as Alipay documents;'
            + ' unverified on a device.',
    },
    {
        service: 'signIn',
        support: 'unknown',
        note: 'The engine forwards to my.getAuthCode (auth_base) and hands over its authCode for your server to'
            + ' exchange; unverified on a device.',
    },
    {
        service: 'purchase',
        support: 'no',
        note: 'my.requestGamePayment sells on Android and Harmony only (「需要对 ios 用户屏蔽内购功能」), keyed by a'
            + ' customId the engine\'s purchase request does not carry — so the profile leaves the slot empty.',
    },
    { service: 'achievements', support: 'no', note: ACHIEVEMENTS_LOCAL_ONLY },
];

/** From developer.huawei.com (quickApp-References); nothing here has run on a device. */
const HUAWEI_SERVICES: readonly ServiceStatus[] = [
    {
        service: 'ads',
        support: 'unknown',
        note: 'qg.createRewardedVideoAd is documented (onClose carries isEnded) and needs HMS Core 4.0.0.300 on the'
            + ' phone; unverified on a device.',
    },
    {
        service: 'share',
        support: 'no',
        note: 'Huawei shares through qg.systemShare / qg.serviceShare rather than shareAppMessage, so the engine\'s'
            + ' share sheet reports itself unavailable here.',
    },
    {
        service: 'signIn',
        support: 'no',
        note: 'Huawei signs in through qg.gameLoginWithReal (with real-name checks) over HMS Core, not login — a shape'
            + ' the engine does not map yet.',
    },
    {
        service: 'purchase',
        support: 'no',
        note: 'Huawei sells through qg.createPurchaseIntent (IAP over HMS Core), a shape the engine\'s purchase'
            + ' request does not carry.',
    },
    { service: 'achievements', support: 'no', note: ACHIEVEMENTS_LOCAL_ONLY },
];

const DESKTOP_SERVICES: readonly ServiceStatus[] = noHostServices().map((s) => (
    s.service === 'achievements'
        ? {
            service: 'achievements' as const,
            support: 'unknown' as const,
            note: 'Steam backs them once the project sets a Steam app id AND the player has the client'
                + ' running — neither of which a build can see. Without both, the local provider is used.',
        }
        : s
));

/** What a built-in target can provide. A project-authored platform gets an empty list: its profile picks the adapter. */
export function builtinServiceSupport(platform: ExportPlatform): readonly ServiceStatus[] {
    if (platform === 'wechat') return WECHAT_SERVICES;
    if (platform === 'douyin') return DOUYIN_SERVICES;
    if (platform === 'kuaishou') return KUAISHOU_SERVICES;
    if (platform === 'bilibili') return BILIBILI_SERVICES;
    if (platform === 'quickgame') return QUICKGAME_SERVICES;
    if (platform === 'alipay') return ALIPAY_SERVICES;
    if (platform === 'huawei') return HUAWEI_SERVICES;
    if (platform === 'desktop') return DESKTOP_SERVICES;
    if (platform === 'web' || platform === 'playable' || platform === 'android' || platform === 'ios') {
        return noHostServices();
    }
    return [];
}
