// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sizeReport.ts
 * @brief   What the finished build weighs, measured from the output directory.
 *
 * Measuring files on disk keeps every target on one code path. Delivery comes from
 * the AddressableManifest's per-group `bundleMode` (`local` = main package, `lazy` =
 * subpackage, `remote` = CDN, not in the package); files it does not claim count as initial.
 */
import { readFile, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { ExportPlatform } from '../project/platforms';
import {
  evaluateSizeBudget, resolveSizeBudgets,
  type SizeBudget, type SizeVerdict,
} from '../project/sizeBudget';
import type { Inclusion, InclusionReason } from '../assets/cookAssets';
import { physicalAssetFiles, type AssetFileRefs } from '../../../sdk/src/asset/physicalAssetFiles';
import {
  compareSizes, readSizeRecord, recordOf, writeSizeRecord,
  type SizeComparison, type SizeSettings,
} from './sizeHistory';

export type SizeBucket = 'initial' | 'lazy' | 'remote';

/** Coarse on purpose: "textures are 60%" is what a developer acts on; `largest` names the files. */
export type SizeKind = 'engine' | 'scripts' | 'texture' | 'audio' | 'video' | 'font' | 'scene' | 'data' | 'other';

export interface SizeAttribution {
  reason: InclusionReason;
  /** From the file's own logical path back to the seed that let it in; one entry when it is the seed. */
  chain: string[];
}

export interface BuildSizeEntry {
  /** Relative to the measured root, in POSIX form. */
  path: string;
  bytes: number;
  bucket: SizeBucket;
  kind: SizeKind;
  /** Absent for a file the cook did not stage (the engine runtime, the host page). */
  why?: SizeAttribution;
  /** Set only for a file the export compressed itself; `bytes` is always what ships. */
  sourceBytes?: number;
}

export interface KindTotal {
  kind: SizeKind;
  bytes: number;
  count: number;
}

export interface BuildSizeVerdict extends SizeVerdict {
  /** The largest files charged to the limit, set when it is exceeded. */
  largestFiles?: BuildSizeEntry[];
}

export interface BuildSizeReport {
  /** Bytes a player downloads before the game is playable. */
  initialBytes: number;
  lazyBytes: number;
  /** Staged for a CDN; not in the package. */
  remoteBytes: number;
  /** `initial` + `lazy`; excludes `remote`. */
  packageBytes: number;
  /** Total on disk, including the CDN staging area. */
  totalBytes: number;
  fileCount: number;
  /** The single uploaded file (an ad network's index.html/zip, an .apk); absent for directory targets. */
  deliverableBytes?: number;
  deliverableName?: string;
  largestSubpackage?: { root: string; bytes: number };
  /** Largest first, capped at {@link LARGEST_FILES}. */
  largest: BuildSizeEntry[];
  /** Package composition (initial + lazy), largest kind first; excludes remote. */
  byKind: KindTotal[];
  /** Empty when the target declares no limit and the project set no budget. */
  verdicts: BuildSizeVerdict[];
  /** Against the last build of the same platform; absent for the first. */
  since?: SizeComparison;
  /** Limits are judged on packed bytes, so this is the only place the unpacked size appears. */
  packing?: { fromBytes: number; toBytes: number; fileCount: number };
  /** The start screen in the host page; absent for a target whose host draws its own. */
  splashBytes?: number;
}

export const LARGEST_FILES = 12;
const LARGEST_BUDGET_FILES = 4;

/** The export deletes the intermediate flat manifest, and the host never downloads sourcemaps. */
const NOT_SHIPPED = new Set(['assets.manifest.json']);
const isSourceMap = (rel: string): boolean => rel.endsWith('.map');

const EXT_KIND: Readonly<Record<string, SizeKind>> = {
  '.wasm': 'engine',
  '.png': 'texture', '.jpg': 'texture', '.jpeg': 'texture', '.webp': 'texture',
  '.ktx2': 'texture', '.basis': 'texture', '.astc': 'texture', '.pvr': 'texture',
  '.mp3': 'audio', '.ogg': 'audio', '.wav': 'audio', '.m4a': 'audio', '.aac': 'audio',
  '.mp4': 'video', '.esv': 'video', '.webm': 'video',
  '.ttf': 'font', '.otf': 'font', '.woff': 'font', '.woff2': 'font', '.fnt': 'font',
  '.js': 'scripts', '.mjs': 'scripts', '.cjs': 'scripts',
  '.json': 'data', '.txt': 'data', '.atlas': 'data', '.skel': 'data', '.tmj': 'data',
  '.esshader': 'data', '.eslocale': 'data', '.bin': 'data',
  '.html': 'other', '.css': 'other',
};

/**
 * The wasm directory is engine whatever it holds: its JS is emscripten glue, not
 * game code. Scenes are split from other JSON because they need a different fix.
 */
export function kindOf(rel: string): SizeKind {
  const p = rel.toLowerCase();
  if (p === 'wasm' || p.startsWith('wasm/') || p.includes('/wasm/')) return 'engine';
  if (p.startsWith('scenes/') || p.endsWith('.esscene')) return 'scene';
  let ext = path.extname(p);
  // Mini-game packers that refuse an extension get `<name>.<ext>.bin`
  // (miniGameExportProfile `binRestageExts`); a `.ktx2.bin` is still a texture.
  if (ext === '.bin') {
    const inner = path.extname(p.slice(0, -'.bin'.length));
    if (inner) ext = inner;
  }
  if (ext === '.br') {
    const inner = path.extname(p.slice(0, -'.br'.length));
    if (inner) ext = inner;
  }
  return EXT_KIND[ext] ?? 'other';
}

const normalizeRel = (p: string): string => p.replace(/\\/g, '/').replace(/^\.?\//, '');
type SizeManifestGroup = { bundleMode?: string; assets?: Record<string, AssetFileRefs & { address?: string }> };
const deliveryOrder: Record<SizeBucket, number> = { initial: 0, lazy: 1, remote: 2 };

/** Each physical file counts once at the earliest delivery that needs it. */
function indexManifestFiles(manifest: unknown) {
  const buckets = new Map<string, SizeBucket>();
  const logical = new Map<string, string>();
  const previews = new Map<string, string>();
  const groups = (manifest as { groups?: Record<string, SizeManifestGroup> } | null)?.groups;
  for (const group of Object.values(groups ?? {})) {
    const bucket: SizeBucket = group?.bundleMode === 'lazy' ? 'lazy' : group?.bundleMode === 'remote' ? 'remote' : 'initial';
    for (const [key, asset] of Object.entries(group?.assets ?? {})) {
      if (!asset) continue;
      const source = asset.address ?? (key.startsWith('@uuid:') ? undefined : key);
      for (const file of physicalAssetFiles(asset)) {
        const shipped = normalizeRel(file.path);
        const previous = buckets.get(shipped);
        if (previous === undefined || deliveryOrder[bucket] < deliveryOrder[previous]) buckets.set(shipped, bucket);
        // A pack serves multiple sources. A preview inherits its texture's source unless it also ships as a full asset.
        const names = file.kind === 'streamTail' ? previews : logical;
        if (file.kind !== 'pack' && source && !names.has(shipped)) names.set(shipped, normalizeRel(source));
      }
    }
  }
  for (const [file, source] of previews) if (!logical.has(file)) logical.set(file, source);
  return { buckets, logical };
}

/** Shipped path to the delivery bucket charged for it. Unlisted files default to initial. */
export function bucketIndexFrom(manifest: unknown): Map<string, SizeBucket> {
  return indexManifestFiles(manifest).buckets;
}

/** Shipped file to its logical source for size attribution. Packs aggregate multiple sources. */
export function logicalIndexFrom(manifest: unknown): Map<string, string> {
  return indexManifestFiles(manifest).logical;
}

/** Stops at the first repeat, since a project can have reference cycles. */
export function inclusionChain(logical: string, inclusion: Record<string, Inclusion>): SizeAttribution | undefined {
  const first = inclusion[logical];
  if (!first) return undefined;
  const chain = [logical];
  const seen = new Set([logical]);
  let step = first;
  while (step.reason === 'dependency' && step.via && !seen.has(step.via)) {
    chain.push(step.via);
    seen.add(step.via);
    const next = inclusion[step.via];
    if (!next) break;
    step = next;
  }
  // The reason is the seed's: "a dependency" says nothing on its own.
  return { reason: step.reason, chain };
}

const isUnder = (rel: string, roots: readonly string[]): boolean =>
    roots.some((root) => rel === root || rel.startsWith(`${root}/`));

export function entriesOf(
  files: readonly { path: string; bytes: number }[],
  opts: {
    buckets?: Map<string, SizeBucket>;
    logical?: Map<string, string>;
    inclusion?: Record<string, Inclusion>;
    /** Project-relative staged path → what it weighed before being packed. */
    packedFrom?: Readonly<Record<string, number>>;
  } = {},
): BuildSizeEntry[] {
  const buckets = opts.buckets ?? new Map<string, SizeBucket>();
  const entries: BuildSizeEntry[] = [];
  for (const file of files) {
    const rel = normalizeRel(file.path);
    if (NOT_SHIPPED.has(rel) || isSourceMap(rel)) continue;
    const bucket = buckets.get(rel) ?? 'initial';
    const logical = opts.logical?.get(rel);
    const why = logical && opts.inclusion ? inclusionChain(logical, opts.inclusion) : undefined;
    const from = opts.packedFrom?.[rel];
    entries.push({
      path: rel, bytes: file.bytes, bucket, kind: kindOf(rel),
      ...(why ? { why } : {}), ...(from !== undefined ? { sourceBytes: from } : {}),
    });
  }
  return entries;
}

export function summarizeBuildFiles(
  files: readonly { path: string; bytes: number }[],
  opts: {
    buckets?: Map<string, SizeBucket>;
    budgets?: readonly SizeBudget[];
    deliverableBytes?: number;
    deliverableName?: string;
    /** Shipped path → logical path ({@link logicalIndexFrom}). */
    logical?: Map<string, string>;
    /** The cook's inclusion map, by logical path. */
    inclusion?: Record<string, Inclusion>;
  } = {},
): BuildSizeReport {
  return summarizeEntries(entriesOf(files, opts), opts);
}

function subpackageOf(file: string, subpackageByFile?: ReadonlyMap<string, string>): string {
  return subpackageByFile?.get(file) ?? file.split('/').slice(0, 2).join('/');
}

/** Takes counted entries so {@link measureBuild}'s history record and report are one measurement. */
export function summarizeEntries(
  entries: readonly BuildSizeEntry[],
  opts: {
    budgets?: readonly SizeBudget[];
    /** Exact roots assigned by the mini-game export layout. */
    subpackageByFile?: ReadonlyMap<string, string>;
    deliverableBytes?: number;
    deliverableName?: string;
  } = {},
): BuildSizeReport {
  let initialBytes = 0, lazyBytes = 0, remoteBytes = 0, totalBytes = 0;
  const kinds = new Map<SizeKind, KindTotal>();
  const bySubpackage = new Map<string, number>();

  for (const file of entries) {
    const { bucket, kind } = file;
    totalBytes += file.bytes;
    if (bucket === 'remote') remoteBytes += file.bytes;
    else {
      if (bucket === 'lazy') {
        lazyBytes += file.bytes;
        const root = subpackageOf(file.path, opts.subpackageByFile);
        bySubpackage.set(root, (bySubpackage.get(root) ?? 0) + file.bytes);
      } else initialBytes += file.bytes;
      const total = kinds.get(kind) ?? { kind, bytes: 0, count: 0 };
      total.bytes += file.bytes;
      total.count++;
      kinds.set(kind, total);
    }
  }

  const packageBytes = initialBytes + lazyBytes;
  const sortedFiles = [...entries].sort((a, b) => b.bytes - a.bytes);
  const report: BuildSizeReport = {
    initialBytes, lazyBytes, remoteBytes, packageBytes, totalBytes,
    fileCount: entries.length,
    largest: sortedFiles.slice(0, LARGEST_FILES),
    byKind: [...kinds.values()].sort((a, b) => b.bytes - a.bytes),
    verdicts: [],
  };
  for (const [root, bytes] of bySubpackage) {
    if (!report.largestSubpackage || bytes > report.largestSubpackage.bytes) report.largestSubpackage = { root, bytes };
  }
  if (opts.deliverableBytes != null) {
    report.deliverableBytes = opts.deliverableBytes;
    if (opts.deliverableName) report.deliverableName = opts.deliverableName;
  }
  // Summed from the entries so a file packed but not shipped is not counted as a saving.
  const packed = entries.filter((e) => e.sourceBytes !== undefined);
  if (packed.length > 0) {
    report.packing = {
      fromBytes: packed.reduce((n, e) => n + (e.sourceBytes ?? 0), 0),
      toBytes: packed.reduce((n, e) => n + e.bytes, 0),
      fileCount: packed.length,
    };
  }
  report.verdicts = judge(report, opts.budgets ?? [], sortedFiles, opts.subpackageByFile);
  return report;
}

/**
 * A `deliverable` limit on a build with no upload file is skipped rather than
 * judged against zero, which would falsely report it as under the limit.
 */
function judge(
  report: BuildSizeReport, budgets: readonly SizeBudget[], files: readonly BuildSizeEntry[],
  subpackageByFile?: ReadonlyMap<string, string>,
): BuildSizeVerdict[] {
  const verdicts: BuildSizeVerdict[] = [];
  for (const budget of budgets) {
    const measured = budget.scope === 'initial' ? report.initialBytes
      : budget.scope === 'total' ? report.packageBytes
        : budget.scope === 'eachSubpackage' ? report.largestSubpackage?.bytes
          : report.deliverableBytes;
    if (measured == null) continue;
    const verdict: BuildSizeVerdict = evaluateSizeBudget(measured, budget);
    if (verdict.status === 'over' && budget.scope !== 'deliverable') {
      verdict.largestFiles = files.filter(file => budget.scope === 'initial' ? file.bucket === 'initial'
        : budget.scope === 'eachSubpackage' ? file.bucket === 'lazy'
          && subpackageOf(file.path, subpackageByFile) === report.largestSubpackage?.root
          : file.bucket !== 'remote').slice(0, LARGEST_BUDGET_FILES);
    }
    verdicts.push(verdict);
  }
  return verdicts;
}

export async function collectBuildFiles(root: string): Promise<{ path: string; bytes: number }[]> {
  const out: { path: string; bytes: number }[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let items;
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      return;  // A size report never fails a build.
    }
    for (const item of items) {
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      const abs = path.join(dir, item.name);
      if (item.isDirectory()) await walk(abs, rel);
      else if (item.isFile()) {
        try {
          out.push({ path: rel, bytes: (await stat(abs)).size });
        } catch { /* same */ }
      }
    }
  };
  await walk(root, '');
  return out;
}

/**
 * `root` is the payload dir; for desktop that is the web build under `app/`, not
 * the Electron shell, which weighs the same for every game.
 */
export async function measureBuild(opts: {
  root: string;
  platform: ExportPlatform;
  /** Limits the vendor / ad-network profile declares. */
  profileBudgets?: readonly SizeBudget[];
  /** `packaging.sizeBudget[platform]`, in bytes. */
  projectMaxBytes?: number;
  /**
   * Absolute path to the single uploaded file. Weighed on its own and not excluded
   * from the directory totals: a repackaging is already in {@link packages}, and the
   * playable's `index.html` is the build itself.
   */
  deliverable?: string;
  /**
   * Absolute paths to packages written inside `root` (.apk, .aab, the playable's
   * .zip, a desktop app directory). They repackage loose files beside them, so they
   * are left out of the totals. This is the only exclusion: a new package kind must be named here.
   */
  packages?: readonly string[];
  /**
   * Subpackage directories in the mini-game output. An empty array puts every file
   * in the main package; omission uses the asset manifest's delivery groups.
   */
  subPackageRoots?: readonly string[];
  /** WeChat moves its CDN tree to a separate output after measuring it. */
  separateCdn?: boolean;
  /**
   * A single-file target's file and its spans, each under the path those bytes would
   * carry loose; the file is replaced by its spans so it composes like other targets.
   */
  inlineOf?: { file: string; parts: readonly { path: string; bytes: number }[] };
  inclusion?: Record<string, Inclusion>;
  /**
   * Compare against this platform's last build and leave the record for the next.
   * `projectRoot` is the project, not the output, so a shipped package never carries the history.
   */
  history?: { projectRoot: string; settings: SizeSettings };
  /** Project-relative staged path → what that file weighed before this export packed it. */
  packedFrom?: Readonly<Record<string, number>>;
  splashBytes?: number;
}): Promise<BuildSizeReport> {
  const excluded: string[] = [];
  for (const file of opts.packages ?? []) {
    const rel = path.relative(opts.root, file);
    // path-sandbox: not a boundary — classifying which built files a report counts.
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) excluded.push(normalizeRel(rel));
  }
  // By prefix: a desktop build's package is the assembled app directory.
  const files = (await collectBuildFiles(opts.root))
    .filter((f) => !isUnder(normalizeRel(f.path), excluded))
    .flatMap((f) => (opts.inlineOf && normalizeRel(f.path) === normalizeRel(opts.inlineOf.file)
      ? [...opts.inlineOf.parts]
      : [f]));
  let manifest: unknown = null;
  try {
    manifest = JSON.parse(await readFile(path.join(opts.root, 'asset-manifest.json'), 'utf8'));
  } catch { /* No addressable manifest: everything is initial. */ }

  let deliverableBytes: number | undefined;
  if (opts.deliverable) {
    try {
      const info = await stat(opts.deliverable);
      // A directory's own stat size is bookkeeping; what ships is what is inside it.
      deliverableBytes = info.isDirectory()
        ? (await collectBuildFiles(opts.deliverable)).reduce((n, f) => n + f.bytes, 0)
        : info.size;
    } catch { /* Not produced (no template installed); the limit is then skipped. */ }
  }

  const { buckets, logical } = indexManifestFiles(manifest);
  const subpackageByFile = new Map<string, string>();
  if (opts.subPackageRoots !== undefined) {
    buckets.clear();
    const roots = opts.subPackageRoots.map(root => normalizeRel(root).replace(/\/+$/, ''))
      .sort((a, b) => b.length - a.length);
    for (const f of files) {
      const rel = normalizeRel(f.path);
      if (opts.separateCdn && rel.startsWith('remote/')) {
        buckets.set(rel, 'remote');
      } else {
        const root = roots.find(candidate => rel.startsWith(`${candidate}/`));
        if (root !== undefined) {
          buckets.set(rel, 'lazy');
          subpackageByFile.set(rel, root);
        }
      }
    }
  }
  const entries = entriesOf(files, {
    buckets,
    logical,
    inclusion: opts.inclusion,
    packedFrom: opts.packedFrom,
  });
  const report = summarizeEntries(entries, {
    subpackageByFile,
    budgets: resolveSizeBudgets(opts.platform, {
      profile: opts.profileBudgets,
      projectMaxBytes: opts.projectMaxBytes,
    }),
    deliverableBytes,
    deliverableName: opts.deliverable ? path.basename(opts.deliverable) : undefined,
  });
  if (opts.splashBytes !== undefined) report.splashBytes = opts.splashBytes;

  if (opts.history) {
    const record = recordOf(report, opts.platform, opts.history.settings, entries);
    const previous = await readSizeRecord(opts.history.projectRoot, opts.platform);
    if (previous) report.since = compareSizes(previous, record);
    // Written after the comparison, so a failed write leaves the last good record.
    await writeSizeRecord(opts.history.projectRoot, opts.platform, record);
  }
  return report;
}
