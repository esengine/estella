// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   Platform adapter exports.
 */

export type {
    PlatformAdapter,
    PlatformType,
    PlatformRequestOptions,
    PlatformResponse,
    WasmInstantiateResult,
    ImageLoadResult,
    PlatformCanvas,
    PlatformCanvas2DContext,
    PlatformImage,
    PlatformGlyph,
    PlatformGlyphRequest,
} from './types';

export {
    setPlatform,
    extendPlatform,
    getPlatform,
    getPlatformType,
    isPlatformInitialized,
    isWeChat,
    isMiniGame,
    isWeb,
    isNative,
    platformFetch,
    platformReadFile,
    platformReadTextFile,
    platformFileExists,
    platformLoadImagePixels,
    platformInstantiateWasm,
    platformCreateCanvas,
    platformCreateImage,
    platformHasGlyphRasterizer,
    platformRasterizeGlyph,
    platformCreateTextEditor,
    platformNow,
    platformUnbindInputEvents,
    platformCreateAudioBackend,
    platformLoadSubpackage,
    platformReadCacheFile,
    platformWriteCacheFile,
    platformOnMemoryWarning,
    platformOnUnhandledError,
    platformOnContextLost,
    platformOnAppShow,
    platformOnAppHide,
    platformGetStorageItem,
    platformSetStorageItem,
    platformRemoveStorageItem,
    platformDevicePixelRatio,
    platformLanguage,
    platformCanCreateAds,
    platformCreateRewardedAd,
    platformCreateInterstitialAd,
    platformNativeChannel,
    platformCanShare,
    platformShare,
    platformOnShareRequest,
    platformScreenRecorder,
    platformCanSignIn,
    platformCanPay,
    platformRequestPayment,
    platformLogin,
    platformCheckSession,
    platformCanOpenData,
    platformOpenDataPostMessage,
    platformOpenDataCanvas,
    platformSetCloudKeyValues,
} from './base';

// wechatAdapter is imported from './wechat' directly so web builds do not bundle it.
export { webAdapter } from './web';
