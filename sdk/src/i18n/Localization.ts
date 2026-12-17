// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Localization.ts
 * @brief   String localization: per-App catalogs and `t(key, params)`.
 *
 * Free of `Intl` so web and WeChat (no full Intl) behave alike; languages with
 * other plural rules supply a PluralSelector.
 */

import { defineResource } from '../ecs/resource';
import { LocaleCatalogs } from './localeCatalogs';
import { pseudoLocalize, type PseudoLocalizationOptions } from './pseudo-localization';

export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

/** A pluralized message. `other` is required (the catch-all). */
export interface PluralForms {
    zero?: string;
    one?: string;
    two?: string;
    few?: string;
    many?: string;
    other: string;
}

export type LocaleEntry = string | PluralForms;
export type LocaleCatalog = Record<string, LocaleEntry>;
export type TParams = Record<string, string | number>;
export type PluralSelector = (count: number) => PluralCategory;

/** Default (English-like) rule: exactly 1 → `one`, everything else → `other`.
 *  `zero` is honored separately by selectPluralForm when count is 0. */
export const defaultPluralSelector: PluralSelector = (count) => (count === 1 ? 'one' : 'other');

/** Replace `{name}` placeholders from `params`; unknown placeholders are left
 *  intact so a missing binding is visible rather than silently blank. Pure. */
export function interpolate(template: string, params?: TParams): string {
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
        Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : whole,
    );
}

/** Pick a plural form: explicit `zero` when count is 0, else the selector's
 *  category, falling back to `other`. Pure. */
export function selectPluralForm(forms: PluralForms, count: number, selector: PluralSelector): string {
    if (count === 0 && forms.zero !== undefined) return forms.zero;
    const category = selector(count);
    return forms[category] ?? forms.other;
}

/** Resolves `t()` active locale, then fallback, then the key itself. */
export class LocalizationAPI {
    private readonly catalogs = new LocaleCatalogs((locale, previous) => {
        if (locale === undefined || locale === this.locale_ || locale === this.fallback_
            || previous === this.locale_ || previous === this.fallback_) this.plainCache_.clear();
    });
    private readonly selectors = new Map<string, PluralSelector>();
    private locale_: string;
    private fallback_: string;
    private pseudo_: PseudoLocalizationOptions | null = null;
    private readonly plainCache_ = new Map<string, string>();

    constructor(locale = 'en', fallback = 'en') {
        this.locale_ = locale;
        this.fallback_ = fallback;
        catalogIndexes.set(this, this.catalogs);
    }

    /** Merge `entries` into a locale's catalog (later calls override keys). */
    addCatalog(locale: string, entries: LocaleCatalog): void {
        this.catalogs.add(locale, entries);
    }

    setLocale(locale: string): void { chosenLocales.add(this); this.locale_ = locale; this.plainCache_.clear(); }
    get locale(): string { return this.locale_; }

    setFallbackLocale(locale: string): void { this.fallback_ = locale; this.plainCache_.clear(); }
    get fallbackLocale(): string { return this.fallback_; }

    /** Opt-in length stress preview. Pass null to restore ordinary translation. */
    setPseudoLocalization(options: PseudoLocalizationOptions | null): void {
        this.plainCache_.clear();
        this.pseudo_ = options ? { ...options } : null;
    }

    /** Override the plural rule for a locale (e.g. languages with few/many). */
    setPluralSelector(locale: string, selector: PluralSelector): void {
        this.selectors.set(locale, selector);
    }

    /** Insertion order. */
    availableLocales(): string[] {
        return this.catalogs.locales();
    }

    /** True if the key resolves in the active locale or the fallback. */
    has(key: string): boolean {
        return this.catalogs.get(this.locale_, key) !== undefined
            || (this.locale_ !== this.fallback_ && this.catalogs.get(this.fallback_, key) !== undefined);
    }

    /**
     * A pluralized entry selects its form from `params.count` (default 0). An
     * unknown key returns itself, visible and greppable, rather than throwing.
     */
    t(key: string, params?: TParams): string {
        if (params === undefined) {
            const cached = this.plainCache_.get(key);
            if (cached !== undefined) return cached;
        }
        let language = this.locale_;
        let entry = this.catalogs.get(language, key);
        if (entry === undefined && language !== this.fallback_) {
            language = this.fallback_;
            entry = this.catalogs.get(language, key);
        }
        if (entry === undefined) return key;
        if (typeof entry === 'string') {
            const translated = this.translate_(entry, params);
            if (params === undefined) {
                // Bound memory for projects that generate translation keys.
                if (this.plainCache_.size >= 256) this.plainCache_.delete(this.plainCache_.keys().next().value!);
                this.plainCache_.set(key, translated);
            }
            return translated;
        }
        const count = typeof params?.count === 'number' ? params.count : 0;
        const selector = this.selectors.get(language) ?? defaultPluralSelector;
        return this.translate_(selectPluralForm(entry, count, selector), params);
    }

    private translate_(template: string, params?: TParams): string {
        return interpolate(this.pseudo_ ? pseudoLocalize(template, this.pseudo_) : template, params);
    }
}

const catalogIndexes = new WeakMap<LocalizationAPI, LocaleCatalogs>();
const chosenLocales = new WeakSet<LocalizationAPI>();

/** @internal Asset publications feed the same index that t() reads. */
export function localeCatalogsFor(service: LocalizationAPI): LocaleCatalogs { return catalogIndexes.get(service)!; }

/** @internal A scene follows the player's language until the game or a matching table chooses one. */
export function selectSystemLocale(service: LocalizationAPI, language: () => string): void {
    if (chosenLocales.has(service)) return;
    const match = matchLocale(language(), service.availableLocales());
    if (match) service.setLocale(match);
}

/** Published by `LocalizationPlugin`. */
export const Localization = defineResource<LocalizationAPI>(null!, 'Localization');

/** A `.eslocale` asset: one locale's catalog, so a game loads only the languages it needs. */
export interface LocaleTableAsset {
    version: number;
    /** BCP-47-ish tag the entries register under (e.g. 'en', 'zh-CN'). */
    locale: string;
    entries: LocaleCatalog;
}

const LOCALE_TABLE_VERSION = 1;

/**
 * Pick the best available locale for a platform tag: exact match first, else
 * the first locale sharing the primary language ('zh-Hans-CN' → 'zh-CN'),
 * else null — the caller keeps its current locale. Pure.
 */
export function matchLocale(tag: string, available: readonly string[]): string | null {
    if (available.includes(tag)) return tag;
    const lang = tag.split('-')[0].toLowerCase();
    return available.find((l) => l.split('-')[0].toLowerCase() === lang) ?? null;
}

/**
 * Parse + validate `.eslocale` text. Fail-loud: a malformed table names the
 * offending file and field instead of silently registering nothing. Pure.
 */
export function parseLocaleTable(text: string, path: string): LocaleTableAsset {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (e) {
        throw new Error(`${path}: not valid JSON — ${e instanceof Error ? e.message : String(e)}`);
    }
    const table = raw as Partial<LocaleTableAsset>;
    if (typeof table !== 'object' || table === null) {
        throw new Error(`${path}: expected an object { version, locale, entries }`);
    }
    if (table.version !== undefined && table.version !== LOCALE_TABLE_VERSION) {
        throw new Error(`${path}: unsupported locale-table version ${String(table.version)} (expected ${LOCALE_TABLE_VERSION})`);
    }
    if (typeof table.locale !== 'string' || table.locale.length === 0) {
        throw new Error(`${path}: 'locale' must be a non-empty string (e.g. "en", "zh-CN")`);
    }
    if (typeof table.entries !== 'object' || table.entries === null || Array.isArray(table.entries)) {
        throw new Error(`${path}: 'entries' must be an object of key → string | plural forms`);
    }
    for (const [key, entry] of Object.entries(table.entries)) {
        if (typeof entry === 'string') continue;
        if (typeof entry === 'object' && entry !== null && typeof (entry as PluralForms).other === 'string') {
            // Check every provided form, or a non-string one throws later in
            // interpolate when its category is selected.
            let bad: string | null = null;
            for (const [cat, v] of Object.entries(entry as unknown as Record<string, unknown>)) {
                if (typeof v !== 'string') { bad = cat; break; }
            }
            if (bad === null) continue;
            throw new Error(`${path}: entry '${key}' plural form '${bad}' must be a string`);
        }
        throw new Error(`${path}: entry '${key}' must be a string or plural forms with an 'other' catch-all`);
    }
    return { version: LOCALE_TABLE_VERSION, locale: table.locale, entries: table.entries };
}
