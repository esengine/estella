// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nativeTemplates.ts
 * @brief   The editor's half of the runtime-template contract: find one, install one.
 *
 * A native target's compiled half (engine, Dawn, QuickJS, the Java shim) is built once per release and shipped as a
 * template; the editor assembles the app around it. The layout and store path come from
 * build-tools/utils/nativeTemplate.js, which the CLI's emitter also reads.
 */

import path from 'node:path';
import { existsSync, readFileSync, rmSync, renameSync, mkdirSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
    findTemplate, readTemplateManifest, missingTemplateFiles, installedTemplateDir,
    templateStoreDir, iosTemplateSources, releaseAssetBases, parseTemplateIndex,
    TEMPLATE_INDEX, templateSpineVersions,
    type TemplatePlatform, type NativeTemplateManifest,
} from '../../../build-tools/utils/nativeTemplate.js';
import { extractZip } from '../../../build-tools/utils/zip.js';
import { saveVerified } from '../fs/verifiedDownload';

export type { NativeTemplateManifest };

/**
 * A warning naming the shipped Spine skeletons a template cannot play, or null. Only an older template or one
 * built with a narrowed --spine lacks a release. The package is still assembled. `target` names the template.
 */
export function nativeSpineMismatch(
    skeletons: ReadonlyMap<string, readonly string[]>, templateDir: string, target: string,
): string | null {
    const carried = templateSpineVersions(readTemplateManifest(templateDir));
    const missing = [...skeletons].filter(([v]) => !carried.includes(v)).sort(([a], [b]) => a.localeCompare(b));
    if (missing.length === 0) return null;
    const files = missing.flatMap(([, paths]) => paths);
    const named = files.slice(0, 3).join(', ') + (files.length > 3 ? `, and ${files.length - 3} more` : '');
    return `${files.length} Spine skeleton${files.length === 1 ? ' is' : 's are'} ${missing.map(([v]) => v).join(' / ')} `
        + `(${named}), and the installed ${target} runtime template carries Spine ${carried.join(', ')} only, so `
        + `${files.length === 1 ? 'it does' : 'they do'} not play in this app. Install this editor version's ${target} `
        + 'runtime template from Package Project, then export again.';
}

export interface UsableTemplate {
    dir: string;
    manifest: NativeTemplateManifest;
}

/**
 * The runtime template for @p platform and this editor version, or null. An incomplete template counts as absent,
 * since it would produce an app that fails to link.
 */
export function resolveNativeTemplate(platform: TemplatePlatform, engineVersion: string): UsableTemplate | null {
    const found = findTemplate({ platform, engineVersion });
    if (!found || found.missing.length > 0) return null;
    return { dir: found.dir, manifest: found.manifest };
}

/** The files an iOS Xcode project is built around, or null without a template. */
export function iosSourcesFromTemplate(engineVersion: string): {
    xcframework: string; mainM: string; infoPlistIn: string; icon: string; bytecode: string;
} | null {
    const template = resolveNativeTemplate('ios', engineVersion);
    return template ? iosTemplateSources(template.dir) : null;
}

export interface NativeTemplateEntry {
    id: string;
    platform: string;
    /** Android only. */
    abis: string[];
    engineVersion: string;
    /** The Spine releases the host carries (see {@link nativeSpineMismatch}). */
    spineVersions: string[];
    dir: string;
    /** Usable by this editor; an older release's template stays listed but cannot be packaged with. */
    current: boolean;
}

/** Every template installed on this machine, newest version first. */
export function listNativeTemplates(engineVersion: string): NativeTemplateEntry[] {
    const store = templateStoreDir();
    if (!existsSync(store)) return [];
    const out: NativeTemplateEntry[] = [];
    for (const version of readdirSync(store, { withFileTypes: true }).filter((e) => e.isDirectory())) {
        const versionDir = path.join(store, version.name);
        for (const entry of readdirSync(versionDir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
            const dir = path.join(versionDir, entry.name);
            const manifest = readTemplateManifest(dir);
            if (!manifest) continue;
            out.push({
                id: manifest.id,
                platform: manifest.platform,
                abis: manifest.abis ?? [],
                engineVersion: manifest.engineVersion,
                spineVersions: templateSpineVersions(manifest),
                dir,
                current: manifest.engineVersion === engineVersion
                    && missingTemplateFiles(dir, manifest.platform).length === 0,
            });
        }
    }
    return out.sort((a, b) => b.engineVersion.localeCompare(a.engineVersion) || a.id.localeCompare(b.id));
}

export interface InstallResult {
    ok: boolean;
    id?: string;
    engineVersion?: string;
    dir?: string;
    /** Installed under its own version, and not offered until the editor matches. */
    versionMismatch?: boolean;
    error?: string;
}

/**
 * Install a template archive. It is unpacked to staging and validated before replacing an installed template, so a
 * truncated download cannot take out the working copy. `extractZip` checks the untrusted entry names.
 */
export function installNativeTemplate(zipPath: string, engineVersion: string): InstallResult {
    const store = templateStoreDir();
    const staging = path.join(store, `.incoming-${randomUUID()}`);
    try {
        mkdirSync(staging, { recursive: true });
        extractZip(readFileSync(zipPath), staging);

        const manifest = readTemplateManifest(staging);
        if (!manifest) {
            return { ok: false, error: 'not an Estella runtime template (no readable template.json)' };
        }
        const missing = missingTemplateFiles(staging, manifest.platform);
        if (missing.length > 0) {
            return { ok: false, error: `incomplete template — missing ${missing.join(', ')}` };
        }

        const dest = installedTemplateDir(manifest.engineVersion, manifest.platform, store);
        rmSync(dest, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        mkdirSync(path.dirname(dest), { recursive: true });
        renameSync(staging, dest);
        return {
            ok: true,
            id: manifest.id,
            engineVersion: manifest.engineVersion,
            dir: dest,
            versionMismatch: manifest.engineVersion !== engineVersion,
        };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
        rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
}

export interface TemplateDownloadProgress {
    received: number;
    total: number;
}

/**
 * Download this editor version's runtime template for @p platform and install it. Never throws. The release index
 * names the archive and its digest, checked before unpacking, so a truncated or wrong download fails by name.
 */
export async function downloadNativeTemplate(
    platform: TemplatePlatform,
    engineVersion: string,
    options: {
        onProgress?: (progress: TemplateDownloadProgress) => void;
        fetchImpl?: typeof fetch;
        /** Overridable for tests and for an offline mirror. */
        baseUrl?: string;
    } = {},
): Promise<InstallResult> {
    const fetchImpl = options.fetchImpl ?? fetch;
    const bases = options.baseUrl ? [options.baseUrl] : releaseAssetBases(engineVersion);

    // Mirrors first, the origin last; a download that fails any check falls through to the next source.
    let lastError = `no source for v${engineVersion}`;
    for (const base of bases) {
        const attempt = await downloadFrom(base, platform, engineVersion, fetchImpl, options.onProgress);
        if (attempt.ok) return attempt;
        lastError = attempt.error ?? `download failed from ${base}`;
        if (bases.length > 1) console.warn(`[templates] ${base}: ${lastError}`);
    }
    return { ok: false, error: lastError };
}

async function downloadFrom(
    base: string,
    platform: TemplatePlatform,
    engineVersion: string,
    fetchImpl: typeof fetch,
    onProgress?: (progress: TemplateDownloadProgress) => void,
): Promise<InstallResult> {
    const staging = path.join(templateStoreDir(), `.download-${randomUUID()}`);

    try {
        const indexRes = await fetchImpl(`${base}/${TEMPLATE_INDEX}`);
        if (!indexRes.ok) {
            return { ok: false, error: `no template index for v${engineVersion} (HTTP ${indexRes.status})` };
        }
        const entries = parseTemplateIndex(await indexRes.json(), engineVersion);
        if (!entries) return { ok: false, error: `the template index for v${engineVersion} is not readable` };

        const entry = entries.find((t) => t.platform === platform);
        if (!entry) return { ok: false, error: `v${engineVersion} publishes no ${platform} template` };

        const res = await fetchImpl(`${base}/${entry.file}`);
        if (!res.ok || !res.body) return { ok: false, error: `download failed (HTTP ${res.status})` };

        mkdirSync(staging, { recursive: true });
        const file = path.join(staging, entry.file);
        const refused = await saveVerified(
            res.body as AsyncIterable<Uint8Array>, file, entry,
            (received) => onProgress?.({ received, total: entry.bytes }),
        );
        if (refused) return { ok: false, error: refused };
        return installNativeTemplate(file, engineVersion);
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
        rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
}

/** Takes platform and version rather than a path, so a renderer cannot ask to remove an arbitrary directory. */
export function removeNativeTemplate(platform: TemplatePlatform, engineVersion: string): boolean {
    const dir = installedTemplateDir(engineVersion, platform);
    if (!readTemplateManifest(dir)) return false;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    return true;
}
