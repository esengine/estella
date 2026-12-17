// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  platforms.ts
 * @brief The built-in packaging targets and their families, named once.
 *
 * The build dialog, the main process's readiness catalog and the Import Settings tabs all take
 * their ids from here. Free of node and React imports so all of them can read it.
 */

/** The targets the editor ships. `android` and `ios` package through different toolchains, so they are separate. */
export type BuiltinPlatform = 'web' | 'desktop' | 'wechat' | 'douyin' | 'kuaishou' | 'bilibili' | 'quickgame' | 'alipay' | 'huawei' | 'playable' | 'android' | 'ios';

/** Built-ins, in the order they are offered. */
export const BUILTIN_PLATFORMS: readonly BuiltinPlatform[] = [
    'web', 'desktop', 'wechat', 'douyin', 'kuaishou', 'bilibili', 'quickgame', 'alipay', 'huawei', 'playable', 'android', 'ios',
];

/**
 * A packaging target. The type is open: a project adds its own platform with a
 * profile in `.esengine/platforms/<id>.mjs`, and that id flows through packaging
 * settings, the export and per-platform Import Settings like a built-in one.
 */
export type ExportPlatform = BuiltinPlatform | (string & {});

/**
 * The targets that ship as a native app (embedded Dawn + QuickJS, see
 * `native/README.md`). They share one runtime and one content-only export payload,
 * and differ only in assembly. The rule is whether the app must be the host, not
 * whether it is mobile; hence `desktop`.
 */
export const NATIVE_PLATFORMS = ['android', 'ios', 'desktop'] as const;
export type NativePlatform = (typeof NATIVE_PLATFORMS)[number];

/** Whether this target's export is app CONTENT rather than a runnable payload. */
export function isNativePlatform(platform: ExportPlatform): platform is NativePlatform {
    return (NATIVE_PLATFORMS as readonly string[]).includes(platform);
}

/**
 * The built-in mini-game targets: a CommonJS package plus a vendor global. A
 * project's own vendor is a mini-game too without appearing here.
 */
export const MINIGAME_PLATFORMS = ['wechat', 'douyin', 'kuaishou', 'bilibili', 'quickgame', 'alipay', 'huawei'] as const;
export type MiniGamePlatform = (typeof MINIGAME_PLATFORMS)[number];

/** Where a package runs, for the settings that differ by it: a browser page (Web and editor Play), a playable ad, a mini-game host, or a native app. */
export type DeliveryTarget = 'web' | 'playable' | 'minigame' | 'native';
export const DELIVERY_TARGETS: readonly DeliveryTarget[] = ['web', 'playable', 'minigame', 'native'];

export function deliveryTargetOf(platform: ExportPlatform | undefined): DeliveryTarget {
    if (platform === 'playable') return 'playable';
    if (platform !== undefined && isNativePlatform(platform)) return 'native';
    if ((MINIGAME_PLATFORMS as readonly string[]).includes(platform ?? '')) return 'minigame';
    return 'web';
}

/**
 * Which engine build a web-runtime target packages. 'quickgame' is the mini-game
 * build without wasm SIMD: quick-game V8 8.3 and Douyin's iOS host refuse SIMD,
 * WeChat phones run wasm3, which fails on the first SIMD function, and Alipay and
 * Huawei publish no wasm feature level. Side modules come from the same build.
 */
export function engineBuildFor(platform: ExportPlatform): 'web' | 'minigame' | 'quickgame' {
    if (platform === 'quickgame' || platform === 'wechat' || platform === 'douyin' || platform === 'alipay' || platform === 'huawei') return 'quickgame';
    return isMiniGamePlatform(platform) ? 'minigame' : 'web';
}

export function isMiniGamePlatform(platform: ExportPlatform): platform is MiniGamePlatform {
    return (MINIGAME_PLATFORMS as readonly string[]).includes(platform);
}

/** Every platform a runtime template is published for. Mirrors build-tools' TemplatePlatform; a test pins them equal. */
export type TemplatePlatform = 'android' | 'ios' | DesktopOs;

/**
 * The OSes one `desktop` target is assembled for. A build produces one app per
 * installed template, whatever OS runs it: assembly is pure Node.
 */
export const DESKTOP_OSES = ['windows', 'macos', 'linux'] as const;
export type DesktopOs = (typeof DESKTOP_OSES)[number];

/** The desktop OS this machine is, for the template hint a missing prerequisite
 *  offers and for choosing which build a size limit is judged on. */
export function desktopTemplateFor(osPlatform: string): DesktopOs {
    if (osPlatform === 'darwin') return 'macos';
    return osPlatform === 'win32' ? 'windows' : 'linux';
}

/** Retired platform ids and their replacements. `native` maps to Android, whose toolchain runs on every desktop OS. */
export const LEGACY_PLATFORM_IDS: Readonly<Record<string, BuiltinPlatform>> = {
    native: 'android',
};

/** A persisted platform id, as this editor spells it. Unknown ids are the project's own and pass through. */
export function normalizePlatform(id: string): string {
    return LEGACY_PLATFORM_IDS[id] ?? id;
}

export function defaultOutDir(platform: ExportPlatform): string {
    return `dist-${platform}`;
}

/**
 * Why a target is not ready to produce a package, as facts the build dialog turns
 * into localized text. A missing runtime blocks the package; a missing toolchain
 * blocks only assembly into an installable app, which can run on another machine.
 */
export type PlatformPrereq =
    | {
        kind: 'runtime-missing';
        /** Display path that was searched (project-relative where possible). */
        dir: string;
        /** Glue filenames looked for in it. */
        looked: string[];
        /** The build command that produces it, only when the editor ships that target. */
        command?: string;
    }
    | {
        kind: 'toolchain-missing';
        tool: ToolchainPiece;
    }
    | {
        /** No prebuilt runtime template for this native target (`build-tools/utils/nativeTemplate.js`); installed once per editor release. */
        kind: 'template-missing';
        /** The published template id (`windows`, not `desktop`), which the download asks for. */
        id: TemplatePlatform;
        /** This editor's version; matched exactly, since the SDK bundle is compiled into the app binary. */
        version: string;
    };

/**
 * The toolchain pieces the editor probes for. `xcode` and `macos` gate only
 * assembly; `emsdk` gates the export, because the compiled module ships inside
 * the package.
 */
export type ToolchainPiece = 'xcode' | 'macos' | 'emsdk' | 'hostcc' | 'ndk';

/**
 * What this target's compiled systems are built as, or null where there is no such
 * step: emcc for a wasm module sharing the engine's memory, the host cc for a
 * native library. A playable has nowhere to put a module.
 */
export function compileTargetFor(platform: ExportPlatform): 'wasm' | 'native' | 'linked' | null {
    if (platform === 'web' || isMiniGamePlatform(platform)) return 'wasm';
    // Android builds the same 64-bit module with the NDK, once per ABI (export/androidAot.ts).
    if (platform === 'desktop' || platform === 'android') return 'native';
    // iOS loads only signed code it shipped: the C is compiled into the Xcode project, so the export needs no compiler.
    if (platform === 'ios') return 'linked';
    if (platform === 'playable') return null;
    // A project platform is a mini-game; playable networks are chosen inside the built-in target.
    return 'wasm';
}
