// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  sizeBudget.ts
 * @brief Packaging targets' size limits: how much, what they count, and where the number comes from.
 *
 * Profiles (`MiniGameExportProfile`, `PlayableAdProfile`) carry their own budgets as data. Targets
 * with no cap (web, desktop) get none rather than an invented one; the project may declare its own.
 */
import type { ExportPlatform } from './platforms';

/** What a limit counts: art behind a lazy subpackage misses a main-package limit but hits a single-file one. */
export type BudgetScope =
    /** Bytes needed before play: host page, engine, scripts and `local` asset groups (a mini-game's main package). */
    | 'initial'
    /** Every byte inside the package, `initial` plus subpackages; excludes CDN-served `remote` groups. */
    | 'total'
    /** The single uploaded file: an ad network's index.html or archive, a store's .apk. */
    | 'deliverable'
    /** The largest one subpackage, for a host that caps each on its own. */
    | 'eachSubpackage';

/** One limit a target imposes. */
export interface SizeBudget {
    readonly scope: BudgetScope;
    readonly maxBytes: number;
    /** Where the number comes from, quoted verbatim wherever the limit is reported,
     *  in the platform's own words so it can be checked against its docs. */
    readonly note: string;
}

/** Binary megabyte, the unit platforms state caps in. */
const MB = 1024 * 1024;

/** The citable limits a built-in target imposes, before any profile or project override. */
export function builtinSizeBudgets(platform: ExportPlatform): readonly SizeBudget[] {
    if (platform === 'wechat') return WECHAT_BUDGETS;
    if (platform === 'douyin') return DOUYIN_BUDGETS;
    if (platform === 'kuaishou') return KUAISHOU_BUDGETS;
    if (platform === 'bilibili') return BILIBILI_BUDGETS;
    if (platform === 'quickgame') return QUICKGAME_BUDGETS;
    if (platform === 'alipay') return ALIPAY_BUDGETS;
    if (platform === 'huawei') return HUAWEI_BUDGETS;
    return NO_BUDGETS;
}

/**
 * 20MB is the default; 「开通虚拟支付后的小游戏不超过30M」 depends on the account,
 * so 30MB is `packaging.sizeBudget.douyin`'s to say.
 * https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/basic-function/subpackages/introduction
 */
const DOUYIN_BUDGETS: readonly SizeBudget[] = [
    { scope: 'initial', maxBytes: 4 * MB, note: "Douyin caps a mini-game's main package at 4MB (单个主包不超过 4MB)" },
    {
        scope: 'total',
        maxBytes: 20 * MB,
        note: 'Douyin caps a mini-game at 20MB across the main package and all subpackages'
            + ' — 30MB once the account has enabled in-game purchase, which only that account knows:'
            + ' set packaging.sizeBudget.douyin to be judged against it',
    },
];

/**
 * 「代码包总大小不能超过 30M，单个分包不限制大小，主包不超过 6M。」
 * https://open.kuaishou.com/miniGameDocs/gameDev/framework/code-package.html
 */
const KUAISHOU_BUDGETS: readonly SizeBudget[] = [
    { scope: 'initial', maxBytes: 6 * MB, note: "Kuaishou caps a mini-game's main package at 6MB (主包不超过 6M)" },
    { scope: 'total', maxBytes: 30 * MB, note: 'Kuaishou caps a mini-game at 30MB across the main package and all subpackages' },
];

/**
 * 「单个分包/主包大小不能超过 4M」「整个小游戏所有分包大小不超过 30M」
 * https://miniapp.bilibili.com/small-game-doc/ability/subpackage
 */
const BILIBILI_BUDGETS: readonly SizeBudget[] = [
    { scope: 'initial', maxBytes: 4 * MB, note: "Bilibili caps a mini-game's main package at 4MB (单个分包/主包大小不能超过 4M)" },
    { scope: 'eachSubpackage', maxBytes: 4 * MB, note: 'Bilibili caps every subpackage at 4MB as well (单个分包/主包大小不能超过 4M)' },
    { scope: 'total', maxBytes: 30 * MB, note: 'Bilibili caps a mini-game at 30MB across the main package and all subpackages' },
];

/**
 * The tightest of the alliance's members, since one .rpk goes to all of them:
 * vivo 「主包<4MB + 所有分包<16MB」(minigame.vivo.com.cn/documents/#/lesson/base/start),
 * OPPO 「主包 ≤ 4M｜所有分包之和 ≤ 26M」.
 */
const QUICKGAME_BUDGETS: readonly SizeBudget[] = [
    { scope: 'initial', maxBytes: 4 * MB, note: 'vivo and OPPO cap a quick game\'s main package at 4MB' },
    { scope: 'total', maxBytes: 20 * MB, note: 'vivo caps a quick game at 20MB — a 4MB main package and 16MB of subpackages' },
];

/**
 * 「整个小游戏所有主包+分包大小不超过 20 M／主包不超过 4 M」
 * https://opendocs.alipay.com/mini-game/08uo7z
 */
const ALIPAY_BUDGETS: readonly SizeBudget[] = [
    { scope: 'initial', maxBytes: 4 * MB, note: "Alipay caps a mini-game's main package at 4MB (主包不超过 4 M)" },
    { scope: 'total', maxBytes: 20 * MB, note: 'Alipay caps a mini-game at 20MB across the main package and all subpackages' },
];

/**
 * 「主包体大小 不超过4MB」, and 「确保打出的正式包不超 20MB 。若正式包超过20MB，将无法在
 * AGC控制台提交上架」 (developer.huawei.com, quickApp-Guides).
 */
const HUAWEI_BUDGETS: readonly SizeBudget[] = [
    { scope: 'initial', maxBytes: 4 * MB, note: "Huawei caps a quick game's main package at 4MB (主包体大小 不超过4MB)" },
    { scope: 'total', maxBytes: 20 * MB, note: 'AppGallery Connect refuses a Huawei quick game over 20MB (正式包不超 20MB)' },
];

const NO_BUDGETS: readonly SizeBudget[] = [];

/**
 * WeChat counts packed bytes, not the download: `miniprogram-ci` sums each file's raw
 * length (plus its path, which this measurement omits) and compresses only the upload.
 * So brotli on a .wasm buys main-package room; compressible assets do not.
 */
const WECHAT_BUDGETS: readonly SizeBudget[] = [
    { scope: 'initial', maxBytes: 4 * MB, note: "WeChat caps a mini-game's main package at 4MB of packed bytes" },
    { scope: 'total', maxBytes: 30 * MB, note: 'WeChat caps a mini-game at 30MB across the main package and all subpackages' },
];

/**
 * The limits in force for one export. A profile limit replaces the built-in for the
 * same scope (it is more specific); a project budget replaces both, since the team
 * is the authority on its own build.
 */
export function resolveSizeBudgets(
    platform: ExportPlatform,
    opts?: {
        /** Limits declared by the vendor / ad-network profile driving this export. */
        profile?: readonly SizeBudget[];
        /** `packaging.sizeBudget[platform]` — bytes, replacing the primary limit. */
        projectMaxBytes?: number;
    },
): readonly SizeBudget[] {
    const byScope = new Map<BudgetScope, SizeBudget>();
    for (const b of builtinSizeBudgets(platform)) byScope.set(b.scope, b);
    for (const b of opts?.profile ?? NO_BUDGETS) byScope.set(b.scope, b);
    const budgets = [...byScope.values()];

    const override = opts?.projectMaxBytes;
    if (override != null && override > 0) {
        // Replaces the primary (first) limit, the scope this target is judged on. With no
        // built-in limit it becomes `initial`, the one measure that means the same on every target.
        const primary = budgets[0]?.scope ?? 'initial';
        const at = budgets.findIndex((b) => b.scope === primary);
        const declared: SizeBudget = { scope: primary, maxBytes: override, note: PROJECT_BUDGET_NOTE };
        if (at >= 0) budgets[at] = declared;
        else budgets.unshift(declared);
    }
    return budgets;
}

/** Marks a limit as the project's own, so the UI does not attribute it to a platform rule. */
export const PROJECT_BUDGET_NOTE = 'project budget';

/** How one measurement came out against one limit. */
export interface SizeVerdict {
    readonly budget: SizeBudget;
    /** Bytes measured for {@link SizeBudget.scope}. */
    readonly measuredBytes: number;
    /** Measured over the limit; 1 is exactly at it. */
    readonly ratio: number;
    readonly status: 'ok' | 'near' | 'over';
}

/** Fraction of a limit at which a build is called `near`. */
export const NEAR_LIMIT_RATIO = 0.9;

export function evaluateSizeBudget(measuredBytes: number, budget: SizeBudget): SizeVerdict {
    const ratio = budget.maxBytes > 0 ? measuredBytes / budget.maxBytes : 0;
    const status = ratio > 1 ? 'over' : ratio >= NEAR_LIMIT_RATIO ? 'near' : 'ok';
    return { budget, measuredBytes, ratio, status };
}

/** Human byte size, the one spelling for the whole editor. Binary units, as platform limits use. */
export function formatBytes(n: number): string {
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return `${Math.round(n)} B`;
    const units = ['KB', 'MB', 'GB'];
    let v = n;
    let i = -1;
    do {
        v /= 1024;
        i++;
    } while (v >= 1024 && i < units.length - 1);
    return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
