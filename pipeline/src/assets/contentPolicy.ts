// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  contentPolicy.ts
 * @brief What counts as browsable project content, shared by every enumerator so they cannot disagree.
 */
import { PROJECT_PLUGIN_REL } from '../project/pluginPaths';

/** Sidecar suffix carrying an asset's uuid/type/importer. */
export const META_EXT = '.meta';

/** Dot dirs are excluded by the dot rule. */
const NON_CONTENT_DIRS = new Set(['node_modules', 'dist', 'dist-electron']);

/**
 * Export output (`dist-web`, `dist-android`, ...) looks exactly like content. Left in, the registry adopts a
 * finished build's assets as authored, and the next build ships the previous one's manifest inside itself.
 */
const isBuildOutputDir = (name: string): boolean => name.startsWith('dist-');

// Project and tool build trees hold output. In the project's assets tree,
// "build" can be the authored kit of walls, floors and other building pieces.
const isContentSegment = (name: string, inAssets: boolean): boolean =>
  !name.startsWith('.') && !NON_CONTENT_DIRS.has(name) && !isBuildOutputDir(name)
    && (name !== 'build' || inAssets);

/** The parent is project-relative. A bare name is a project-root entry. */
export const isContentDir = (name: string, parent = ''): boolean =>
  isContentSegment(name, parent === 'assets' || parent.startsWith('assets/') || parent.startsWith('assets\\'));

/** Under a folder the manifest's `assetExclude` names. The folder itself counts, so the walkers do not enter it. */
export function isExcludedByProject(rel: string, exclude: readonly string[] | undefined): boolean {
  if (!exclude || exclude.length === 0) return false;
  const p = rel.replace(/\\/g, '/');
  return exclude.some((folder) => p === folder || p.startsWith(`${folder}/`));
}

export const isContentFile = (name: string): boolean =>
  !name.startsWith('.') && !name.endsWith(META_EXT);

/** `.meta` files themselves stay content: an external edit must re-scan. */
export function isNonContentPath(rel: string, exclude?: readonly string[]): boolean {
  if (isExcludedByProject(rel, exclude)) return true;
  const segments = rel.replace(/\\/g, '/').split('/');
  return segments.some(seg => !isContentSegment(seg, segments[0] === 'assets'));
}

/**
 * Editor-plugin source under a dot dir: not browsable content, but the watcher reports it for plugin hot reload.
 * Below the plugin root the content exclusions apply, so a dependency install does not trigger a reload.
 */
export function isPluginSourcePath(rel: string): boolean {
  const p = rel.replace(/\\/g, '/');
  if (!p.startsWith(`${PROJECT_PLUGIN_REL}/`)) return false;
  const rest = p.slice(PROJECT_PLUGIN_REL.length + 1);
  return rest.length > 0 && rest.split('/').every(seg => isContentSegment(seg, false));
}

export function isWatchedPath(rel: string, exclude?: readonly string[]): boolean {
  return isPluginSourcePath(rel) || !isNonContentPath(rel, exclude);
}
