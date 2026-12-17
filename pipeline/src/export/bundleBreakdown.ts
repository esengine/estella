// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    bundleBreakdown.ts
 * @brief   Which subsystem each byte of a JS bundle came from.
 *
 * esbuild reports bytes per input, but the inputs are the SDK's built chunks, grouped by what reaches them. Each
 * chunk is read back through its source map and grouped by the SDK's directory layout.
 */
import path from 'node:path';
import { sourceBytesOf } from './chunkSources';

/** Bytes of one output that came from one module. */
export interface ModuleBytes {
  /** An SDK subsystem (`spine`, `tilemap`…), `dep:<pkg>`, `core`, or `project`. */
  readonly module: string;
  readonly bytes: number;
  /** How many input files contributed. */
  readonly files: number;
}

/** The part of esbuild's metafile read here, so a caller can pass a parsed metafile from anywhere. */
export interface BundleMetafile {
  outputs: Record<string, { inputs?: Record<string, { bytesInOutput?: number }> }>;
}

/** Which module a path belongs to: an original source, or a built chunk when there is no map. */
export function moduleOfInput(spelled: string): string {
  // A source map's sources are resolved with `path`, which spells them with `\` on Windows.
  const input = spelled.replace(/\\/g, '/');
  const chunk = /(?:^|\/)sdk\/dist\/(?:shared\/)?([^/]+)\.[cm]?js$/.exec(input);
  if (chunk) return chunk[1];
  const src = /(?:^|\/)sdk\/src\/([^/]+)\/.+$/.exec(input);
  if (src) return src[1];
  if (/(?:^|\/)sdk\/src\/[^/]+$/.test(input)) return 'core';
  const dep = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (dep) return `dep:${dep[1]}`;
  return 'project';
}

/**
 * Group one output's inputs by module, largest first. `output` is the metafile key, or a suffix of it when the
 * caller cannot predict esbuild's path spelling.
 */
export function breakdownOf(meta: BundleMetafile, output: string, sdkDist?: string): ModuleBytes[] {
  const key = meta.outputs[output] ? output
    : Object.keys(meta.outputs).find((k) => k.endsWith(output));
  const inputs = key ? meta.outputs[key]?.inputs ?? {} : {};
  const by = new Map<string, { bytes: number; files: number }>();
  const add = (module: string, bytes: number, files: number): void => {
    const at = by.get(module) ?? { bytes: 0, files: 0 };
    at.bytes += bytes;
    at.files += files;
    by.set(module, at);
  };
  for (const [input, info] of Object.entries(inputs)) {
    const bytes = info.bytesInOutput ?? 0;
    // A file tree-shaken to nothing is not carried; listing it as 0 bytes would read as merely small.
    if (bytes <= 0) continue;
    const inside = sdkDist === undefined ? undefined : sourcesOfChunk(input, sdkDist);
    if (inside === undefined) { add(moduleOfInput(input), bytes, 1); continue; }
    // Proportional: esbuild reports what survived into the output, not the chunk's size on disk.
    const mapped = [...inside.values()].reduce((n, v) => n + v, 0);
    for (const [source, span] of inside) add(moduleOfInput(source), (span / mapped) * bytes, 1);
  }
  return [...by.entries()]
    .map(([module, v]) => ({ module, bytes: Math.round(v.bytes), files: v.files }))
    .sort((a, b) => b.bytes - a.bytes);
}

/** The sources inside an SDK chunk, or undefined when `input` is not one. */
function sourcesOfChunk(input: string, sdkDist: string): Map<string, number> | undefined {
  if (!/(?:^|\/)sdk\/dist\//.test(input.replace(/\\/g, '/'))) return undefined;
  const rel = input.replace(/\\/g, '/').replace(/^.*?(?:^|\/)sdk\/dist\//, '');
  return sourceBytesOf(path.join(sdkDist, rel));
}
