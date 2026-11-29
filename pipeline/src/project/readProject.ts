// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Opening a project: the manifest, and the workspace beside it.
 *
 * The first thing any build does, and the first thing the editor does. One
 * reader, so a headless build and an open window agree on what the project says.
 */
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { stripUtf8Bom } from '../../../sdk/src/util/utf8';
import {
  PROJECT_MANIFEST_FILE,
  WORKSPACE_DIR,
  WORKSPACE_FILE,
  parseManifest,
  ignoredManifestKeys,
  type ProjectManifest,
  type OpenedProject,
  type WorkspaceState,
} from './format';

/**
 * Read a project file as text, without the byte-order mark. A BOM is an encoding
 * hint that `JSON.parse` treats as a syntax error, and any Windows tool can
 * leave one. Stripped at this door rather than at each parse — the parses are
 * many and the door is one.
 */
export async function readTextInRoot(abs: string): Promise<string> {
  return stripUtf8Bom(await readFile(abs, 'utf8'));
}

const decodeManifest = (text: string): unknown => JSON.parse(stripUtf8Bom(text));

async function readManifestJson(root: string, filename = PROJECT_MANIFEST_FILE): Promise<unknown> {
  const manifestPath = path.join(root, filename);
  if (!existsSync(manifestPath)) {
    throw new Error(`not an Estella project (missing ${filename}): ${root}`);
  }
  return decodeManifest(await readFile(manifestPath, 'utf8'));
}

/** Require + parse a project's `project.esproject` manifest (no workspace load). */
export async function readManifest(root: string): Promise<ProjectManifest> {
  return parseManifest(await readManifestJson(root));
}

/** Read the same manifest when a filesystem watcher needs its initial rules synchronously. */
export function readManifestSync(root: string): ProjectManifest {
  return parseManifest(decodeManifest(readFileSync(path.join(root, PROJECT_MANIFEST_FILE), 'utf8')));
}

/** Canonical exclusions for content readers that also work before a manifest exists. */
export async function readAssetExcludedFolders(root: string): Promise<string[]> {
  try {
    return [...new Set((await readManifest(root)).assetExclude ?? [])].sort();
  } catch {
    return [];
  }
}

/** Parse the same manifest while retaining ignored-key diagnostics for the caller. */
export async function readManifestWithDiagnostics(root: string, filename?: string) {
  const raw = await readManifestJson(root, filename);
  return { manifest: parseManifest(raw), ignoredKeys: ignoredManifestKeys(raw) };
}

/** Open a project: require + parse `project.esproject`, load workspace if present. */
export async function openProject(root: string): Promise<OpenedProject> {
  const { manifest, ignoredKeys } = await readManifestWithDiagnostics(root);

  let workspace: WorkspaceState = {};
  const wsPath = path.join(root, WORKSPACE_DIR, WORKSPACE_FILE);
  if (existsSync(wsPath)) {
    try {
      workspace = JSON.parse(await readTextInRoot(wsPath)) as WorkspaceState;
    } catch {
      // A corrupt workspace file is non-fatal — start clean.
    }
  }
  return { root, manifest, workspace, ...(ignoredKeys.length > 0 ? { ignoredKeys } : {}) };
}
