// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { projectRelativePath } from './projectPath';
import { isExcludedByProject } from '../assets/contentPolicy';

const sceneExtension = /\.esscene$/i;

export function isScenePath(path: string | null | undefined): path is string {
  return typeof path === 'string' && sceneExtension.test(path);
}

export interface ProjectSceneEntry {
  name: string;
  path: string;
}

export function normalizeScenePath(path: string): string {
  return projectRelativePath(path) ?? path.split(/[/\\]/).filter(segment => segment !== '' && segment !== '.').join('/');
}

/**
 * The scenes a package ships, by the export's rule, the first of `paths` first: `keep` (the scene booted or previewed)
 * always, then the startup scene and every scene inside `scenesDir`, outside the project's excluded folders and not ticked
 * off in packaging. Names are reserved across all of them before the exclusions, so ticking one off renames no other. Play
 * registers the same set, so a scene a build would not find is not found in Play either.
 */
export function shippedSceneEntries(paths: Iterable<string>, opts: {
  scenesDir: string; startup: string; keep?: readonly string[]; excludeScenes?: readonly string[]; excludedFolders?: readonly string[];
}): ProjectSceneEntry[] {
  const dir = normalizeScenePath(opts.scenesDir);
  const startup = normalizeScenePath(opts.startup);
  const keep = new Set((opts.keep ?? []).map(normalizeScenePath));
  const excluded = new Set((opts.excludeScenes ?? []).map(normalizeScenePath));
  const candidates: string[] = [];
  for (const raw of paths) {
    const path = normalizeScenePath(raw);
    if (keep.has(path)) candidates.push(path);
    else if (isExcludedByProject(path, opts.excludedFolders)) continue;
    else if (path === startup || !dir || path.startsWith(`${dir}/`)) candidates.push(path);
  }
  return projectSceneEntries(candidates, dir, startup)
    .filter((scene) => keep.has(scene.path) || scene.path === startup || !excluded.has(scene.path));
}

/** Reserve the export names before registering additional scenes for Play. */
export function projectSceneEntries(paths: Iterable<string>, scenesDir: string, entryScene?: string): ProjectSceneEntry[] {
  const dir = normalizeScenePath(scenesDir);
  const startup = entryScene === undefined ? undefined : normalizeScenePath(entryScene);
  const seenPaths = new Set<string>();
  const entries: ProjectSceneEntry[] = [];
  const inside: ProjectSceneEntry[] = [];
  const outside: ProjectSceneEntry[] = [];
  for (const raw of paths) {
    const path = normalizeScenePath(raw);
    if (seenPaths.has(path)) continue;
    seenPaths.add(path);
    const inDirectory = !dir || path.startsWith(`${dir}/`);
    const relative = inDirectory && dir ? path.slice(dir.length + 1) : path;
    const entry = { path, name: relative.replace(sceneExtension, '') };
    entries.push(entry);
    (inDirectory ? inside : outside).push(entry);
  }

  // Use the same in-directory ordering even when Play starts at a different scene.
  inside.sort((a, b) => {
    const priority = Number(b.path === startup) - Number(a.path === startup);
    if (priority) return priority;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  const outsideEntry = outside.find(entry => entry.path === startup);
  const published = outsideEntry ? [...inside, outsideEntry] : inside;
  const occupied = new Set<string>();
  reserveSceneNames(published, occupied);
  reserveSceneNames(outside.filter(entry => entry !== outsideEntry), occupied);
  return entries;
}

function reserveSceneNames(entries: ProjectSceneEntry[], occupied: Set<string>): void {
  const collisions: ProjectSceneEntry[] = [];
  for (const entry of entries) {
    if (occupied.has(entry.name)) collisions.push(entry);
    else occupied.add(entry.name);
  }
  for (const entry of collisions) {
    let name = `@project/${entry.path.replace(sceneExtension, '')}`;
    while (occupied.has(name)) name = `@project/${name}`;
    entry.name = name;
    occupied.add(name);
  }
}
