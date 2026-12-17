// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    externalTools.ts
 * @brief   Third-party tools a project can switch on: found, planned, fetched and verified.
 *
 * `tools/external-tools.manifest.json` pins each tool to one vendor file. A missing tool yields a plan to show the person;
 * nothing downloads on its own. Files come from the release mirror, then the engine release, never the vendor's site, and
 * must match the release index and this engine's pin: a stale mirror costs a failed download, never a different tool.
 */
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { estellaDataDir, releaseAssetBases } from '../../../build-tools/utils/nativeTemplate.js';
import { extractZip } from '../../../build-tools/utils/zip.js';
import { saveVerified } from '../fs/verifiedDownload';
import manifestJson from '../../../tools/external-tools.manifest.json';

export type ToolPlatform = 'win-x64' | 'linux-x64' | 'linux-arm64' | 'osx-x64' | 'osx-arm64' | 'any';

interface UpstreamPin { url: string; bytes: number; sha256: string }
interface ToolEntry {
    name: string;
    version: string;
    license: string;
    licenseFiles: string[];
    needs?: string[];
    entry?: string;
    executables?: Partial<Record<ToolPlatform, string[]>>;
    files: Partial<Record<ToolPlatform, { upstream: UpstreamPin }>>;
}
export interface ToolsManifest { formatVersion: number; tools: Record<string, ToolEntry> }

export const TOOLS_INDEX = 'external-tools.json';
/** A URL or directory holding the index and archives, replacing the release sources (CI, offline shares, tests). */
export const TOOLS_BASE_ENV = 'ESTELLA_TOOLS_BASE';
export const TOOLS_STORE_ENV = 'ESTELLA_TOOLS_DIR';
const MARKER = '.estella-tool.json';

export function toolsManifest(): ToolsManifest {
    return manifestJson as unknown as ToolsManifest;
}

export function toolIds(manifest = toolsManifest()): string[] {
    return Object.keys(manifest.tools);
}

/** The platform key this machine's builds use, or null when no tool is pinned for it. */
export function hostPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): ToolPlatform | null {
    const os = platform === 'win32' ? 'win' : platform === 'darwin' ? 'osx' : platform === 'linux' ? 'linux' : null;
    const cpu = arch === 'x64' ? 'x64' : arch === 'arm64' ? 'arm64' : null;
    if (!os || !cpu) return null;
    const key = `${os}-${cpu}`;
    return key === 'win-x64' || key === 'linux-x64' || key === 'linux-arm64' || key === 'osx-x64' || key === 'osx-arm64' ? key : null;
}

export function toolStoreDir(env: NodeJS.ProcessEnv = process.env): string {
    return env[TOOLS_STORE_ENV] || path.join(estellaDataDir(), 'tools');
}

/** The tool's file key for a platform: its own, or the all-platform one. */
function fileKey(tool: ToolEntry, platform: ToolPlatform): ToolPlatform | null {
    if (tool.files[platform]) return platform;
    if (tool.files.any) return 'any';
    return null;
}

export interface ToolStatus {
    id: string;
    name: string;
    version: string;
    license: string;
    installed: boolean;
    dir?: string;
    problem?: string;
    needs: ToolStatus[];
}

interface Marker { tool: string; version: string; platform: string; upstreamSha256: string; sha256: string }

function readMarker(dir: string): Marker | null {
    try { return JSON.parse(readFileSync(path.join(dir, MARKER), 'utf8')) as Marker; } catch { return null; }
}

interface Where { platform?: ToolPlatform | null; manifest?: ToolsManifest; store?: string }

/** Whether `id` is installed, whole, and the pinned version. Looks only at the disk. */
export function toolStatus(id: string, options: Where = {}): ToolStatus {
    const manifest = options.manifest ?? toolsManifest();
    const tool = manifest.tools[id];
    if (!tool) throw new Error(`unknown tool "${id}"`);
    const platform = options.platform === undefined ? hostPlatform() : options.platform;
    const base = { id, name: tool.name, version: tool.version, license: tool.license };
    const needs = (tool.needs ?? []).map((n) => toolStatus(n, options));
    if (!platform) return { ...base, installed: false, problem: `no ${tool.name} build is pinned for this machine (${process.platform}/${process.arch})`, needs };
    const key = fileKey(tool, platform);
    if (!key) return { ...base, installed: false, problem: `no ${tool.name} build is pinned for ${platform}`, needs };
    const dir = path.join(options.store ?? toolStoreDir(), id, tool.version, key);
    const marker = readMarker(dir);
    const pin = tool.files[key]!.upstream;
    if (!marker) return { ...base, installed: false, problem: 'not installed', needs };
    if (marker.version !== tool.version || marker.upstreamSha256 !== pin.sha256) {
        return { ...base, installed: false, dir, problem: 'installed from a different file than this engine pins', needs };
    }
    const wanted = [...(tool.executables?.[platform] ?? []), ...(tool.entry ? [tool.entry] : [])];
    const missing = wanted.filter((f) => !existsSync(path.join(dir, f)));
    if (missing.length) return { ...base, installed: false, dir, problem: `incomplete — missing ${missing.join(', ')}`, needs };
    return { ...base, installed: true, dir, needs };
}

/** Usable only when it and everything it needs are. */
export function toolReady(status: ToolStatus): boolean {
    return status.installed && status.needs.every(toolReady);
}

export interface PlanItem {
    id: string;
    name: string;
    version: string;
    platform: ToolPlatform;
    license: string;
    /** The vendor file this is made from, for the person to see. */
    upstreamUrl: string;
    /** About the download size (the mirror's zip differs slightly). */
    upstreamBytes: number;
}

export interface InstallPlan {
    /** Empty when everything is in place. */
    items: PlanItem[];
    /** In the order tried. */
    sources: string[];
}

export function toolSources(env: NodeJS.ProcessEnv = process.env, engineVersion?: string): string[] {
    const override = env[TOOLS_BASE_ENV];
    return override ? [override.replace(/[\\/]+$/, '')] : (releaseAssetBases(engineVersion ?? defaultEngineVersion(env), env) as string[]);
}

/** Set by a host not running from the source tree, to name its engine release. */
export const ENGINE_VERSION_ENV = 'ESTELLA_ENGINE_VERSION';

/**
 * Which release's files to ask the mirror for. A packaged editor has no source tree, so it passes `engineVersion` or sets
 * {@link ENGINE_VERSION_ENV}. Throws when nothing says: guessing asks for a release that does not exist.
 */
function defaultEngineVersion(env: NodeJS.ProcessEnv = process.env): string {
    if (env[ENGINE_VERSION_ENV]) return env[ENGINE_VERSION_ENV];
    try {
        return (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
    } catch {
        throw new Error(`cannot tell which engine release this is: pass engineVersion, or set ${ENGINE_VERSION_ENV}`);
    }
}

/** What turning `id` on would fetch, its missing needs included. Touches no network. */
export function installPlan(id: string, options: Where & { env?: NodeJS.ProcessEnv; engineVersion?: string } = {}): InstallPlan {
    const manifest = options.manifest ?? toolsManifest();
    const platform = options.platform === undefined ? hostPlatform() : options.platform;
    const items: PlanItem[] = [];
    const seen = new Set<string>();
    const visit = (toolId: string): void => {
        if (seen.has(toolId)) return;
        seen.add(toolId);
        const tool = manifest.tools[toolId];
        if (!tool) throw new Error(`unknown tool "${toolId}"`);
        for (const need of tool.needs ?? []) visit(need);
        if (!platform) return;
        if (toolStatus(toolId, { ...options, platform }).installed) return;
        const key = fileKey(tool, platform);
        if (!key) return;
        const up = tool.files[key]!.upstream;
        items.push({ id: toolId, name: tool.name, version: tool.version, platform: key, license: tool.license, upstreamUrl: up.url, upstreamBytes: up.bytes });
    };
    visit(id);
    return { items, sources: toolSources(options.env ?? process.env, options.engineVersion) };
}

// ---- The index a release publishes -----------------------------------------------------------------

export interface IndexFile { tool: string; version: string; platform: string; file: string; bytes: number; sha256: string; upstreamSha256: string }

export function parseToolsIndex(doc: unknown): IndexFile[] | null {
    const d = doc as { kind?: unknown; formatVersion?: unknown; files?: unknown } | null;
    if (!d || d.kind !== 'estella-external-tools' || d.formatVersion !== 1 || !Array.isArray(d.files)) return null;
    const ok = (d.files as IndexFile[]).filter((f) => typeof f?.tool === 'string' && typeof f.version === 'string' && typeof f.platform === 'string'
        && typeof f.file === 'string' && /^[\w.-]+$/.test(f.file)
        && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256)
        && typeof f.upstreamSha256 === 'string' && /^[0-9a-f]{64}$/.test(f.upstreamSha256)
        && Number.isInteger(f.bytes) && f.bytes > 0);
    return ok.length > 0 ? ok : null;
}

type Read = { ok: true; stream: AsyncIterable<Uint8Array> } | { ok: false; error: string };

async function readBase(base: string, name: string, fetchImpl: typeof fetch): Promise<Read> {
    if (/^https?:\/\//.test(base)) {
        const res = await fetchImpl(`${base}/${name}`);
        if (!res.ok || !res.body) return { ok: false, error: `HTTP ${res.status} for ${name}` };
        return { ok: true, stream: res.body as unknown as AsyncIterable<Uint8Array> };
    }
    const file = path.join(base, name);
    if (!existsSync(file)) return { ok: false, error: `${file} does not exist` };
    const bytes = readFileSync(file);
    return { ok: true, stream: (async function* () { yield new Uint8Array(bytes); })() };
}

async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
    const parts: Buffer[] = [];
    for await (const chunk of stream) parts.push(Buffer.from(chunk));
    return Buffer.concat(parts);
}

export interface ToolProgress { tool: string; received: number; total: number }
export interface InstallResult { ok: boolean; installed: string[]; error?: string }

/** Fetch and install `id` and its needs, verified. Never throws: a failure is a message. A source failing any check is skipped. */
export async function installTool(id: string, options: Where & {
    env?: NodeJS.ProcessEnv;
    engineVersion?: string;
    fetchImpl?: typeof fetch;
    onProgress?: (progress: ToolProgress) => void;
} = {}): Promise<InstallResult> {
    const manifest = options.manifest ?? toolsManifest();
    const platform = options.platform === undefined ? hostPlatform() : options.platform;
    const store = options.store ?? toolStoreDir(options.env);
    const fetchImpl = options.fetchImpl ?? fetch;
    if (!platform) return { ok: false, installed: [], error: `no tools are pinned for this machine (${process.platform}/${process.arch})` };
    const plan = installPlan(id, { ...options, manifest, platform, store });
    const installed: string[] = [];
    for (const item of plan.items) {
        let last = `no source for ${item.name}`;
        let done = false;
        for (const base of plan.sources) {
            const attempt = await installFrom(base, item, manifest, store, platform, fetchImpl, options.onProgress);
            if (attempt === null) { done = true; break; }
            last = attempt;
            if (plan.sources.length > 1) console.warn(`[tools] ${base}: ${last}`);
        }
        if (!done) return { ok: false, installed, error: last };
        installed.push(`${item.id} ${item.version}`);
    }
    return { ok: true, installed };
}

/** Null on success; otherwise why this source did not work. */
async function installFrom(base: string, item: PlanItem, manifest: ToolsManifest, store: string, platform: ToolPlatform, fetchImpl: typeof fetch, onProgress?: (p: ToolProgress) => void): Promise<string | null> {
    const tool = manifest.tools[item.id]!;
    const pin = tool.files[item.platform]!.upstream;
    const staging = path.join(store, `.incoming-${randomUUID()}`);
    try {
        const indexRead = await readBase(base, TOOLS_INDEX, fetchImpl);
        if (!indexRead.ok) return `no tools index (${indexRead.error})`;
        const entries = parseToolsIndex(JSON.parse((await readAll(indexRead.stream)).toString('utf8')));
        if (!entries) return 'the tools index is not readable';
        const entry = entries.find((e) => e.tool === item.id && e.platform === item.platform && e.version === tool.version);
        if (!entry) return `the index has no ${item.name} ${tool.version} for ${item.platform}`;
        // The index may name only the vendor file this engine pins: that keeps the version fixed.
        if (entry.upstreamSha256 !== pin.sha256) return `the index's ${item.name} is made from a different vendor file than this engine pins`;

        const fileRead = await readBase(base, entry.file, fetchImpl);
        if (!fileRead.ok) return `download failed (${fileRead.error})`;
        mkdirSync(staging, { recursive: true });
        const archive = path.join(staging, entry.file);
        const refused = await saveVerified(
            fileRead.stream, archive, entry,
            (received) => onProgress?.({ tool: item.id, received, total: entry.bytes }),
        );
        if (refused) return refused;

        const unpacked = path.join(staging, 'files');
        mkdirSync(unpacked, { recursive: true });
        extractZip(readFileSync(archive), unpacked);
        const executables = tool.executables?.[platform] ?? [];
        const required = [...executables, ...(tool.entry ? [tool.entry] : []), ...tool.licenseFiles];
        const missing = required.filter((f) => !existsSync(path.join(unpacked, f)));
        if (missing.length) return `incomplete archive — missing ${missing.join(', ')}`;
        if (process.platform !== 'win32') for (const exe of executables) chmodSync(path.join(unpacked, exe), 0o755);
        const marker: Marker = { tool: item.id, version: tool.version, platform: item.platform, upstreamSha256: pin.sha256, sha256: entry.sha256 };
        writeFileSync(path.join(unpacked, MARKER), JSON.stringify(marker, null, 2));

        const dest = path.join(store, item.id, tool.version, item.platform);
        rmSync(dest, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        mkdirSync(path.dirname(dest), { recursive: true });
        renameSync(unpacked, dest);
        return null;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    } finally {
        rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
}

/** Deletes every installed version. Takes the id, never a path. */
export function removeTool(id: string, store = toolStoreDir()): boolean {
    if (!toolsManifest().tools[id]) return false;
    const dir = path.join(store, id);
    if (!existsSync(dir) || readdirSync(dir).length === 0) return false;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    return true;
}
