/**
 * @file    languageTag.ts
 * @brief   Reduce an OS locale to the language-region tag a browser reports.
 *
 * Hosts pass the OS string raw ('zh-Hans-CN', 'zh_CN.UTF-8'); this is the one place it
 * becomes what `navigator.language` reports.
 */

/** Regions that write Chinese in the traditional script. */
const TRADITIONAL_REGIONS = new Set(['TW', 'HK', 'MO']);

/**
 * 'zh-Hans-CN' → 'zh-CN', 'zh_TW.UTF-8' → 'zh-TW'. Null for nothing usable ('', POSIX
 * 'C'). The script subtag is dropped, except that for Chinese it decides the region
 * when they disagree or the region is missing: 'zh-Hant' must not land on Simplified.
 */
export function browserLanguageTag(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const parts = raw.trim().split(/[.@]/)[0].split(/[-_]/).filter(Boolean);
    const language = parts[0]?.toLowerCase();
    if (!language || !/^[a-z]{2,3}$/.test(language) || language === 'posix') return null;

    let script = '';
    let region = '';
    for (const part of parts.slice(1)) {
        if (!script && !region && /^[A-Za-z]{4}$/.test(part)) script = part.toLowerCase();
        else if (!region && /^([A-Za-z]{2}|\d{3})$/.test(part)) region = part.toUpperCase();
        else break;   // variants and extensions say nothing a locale table is keyed on
    }

    if (language === 'zh' && script) {
        const traditional = script === 'hant';
        if (!region || TRADITIONAL_REGIONS.has(region) !== traditional) region = traditional ? 'TW' : 'CN';
    }
    return region ? `${language}-${region}` : language;
}
