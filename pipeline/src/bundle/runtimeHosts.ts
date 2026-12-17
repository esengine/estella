// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    runtimeHosts.ts
 * @brief   The browser-realm hosts an export bundles, named once.
 *
 * An export bundles them from `pipeline/src/runtime` or from the tree a packaged editor prebuilds (esbuild cannot
 * read app.asar). The prebuild reads this list too, so every host an export asks for ships.
 */
import path from 'node:path';
import { ESENGINE_EXTERNAL } from './esengineResolve';

// The *PlatformProfile entries are not hosts, but generated entries import them, so they ship the same way.
export const RUNTIME_HOSTS = [
  'gameHost', 'playableHost', 'playableLoader', 'douyinPlatformProfile', 'kuaishouPlatformProfile',
  'bilibiliPlatformProfile', 'quickgamePlatformProfile', 'alipayPlatformProfile',
  'huaweiPlatformProfile', 'openpaasPlatformProfile', 'modelBakeWorker',
] as const;

export type RuntimeHost = (typeof RUNTIME_HOSTS)[number];

/** Extensionless on purpose: sources are `.ts`, a prebuilt tree `.js`, and esbuild resolves either. */
export function runtimeHostEntry(hostsDir: string, host: RuntimeHost): string {
  return path.join(hostsDir, host);
}

/** esbuild options that prebuild every runtime host from `sourceDir` into `outdir`. */
export function runtimeHostPrebuild(sourceDir: string, outdir: string) {
  return {
    entryPoints: RUNTIME_HOSTS.map((host) => ({ in: path.join(sourceDir, `${host}.ts`), out: host })),
    outdir,
    bundle: true,
    format: 'esm' as const,
    platform: 'browser' as const,
    target: 'es2020',
    external: [...ESENGINE_EXTERNAL, 'manifold-3d/manifold'],
  };
}
