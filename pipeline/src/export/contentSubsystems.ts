// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    contentSubsystems.ts
 * @brief   Reads subsystem usage from project sources for the editor.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { collectSubsystems, isSubsystemDocument, recordSubsystemUsage, type Subsystem } from '../project/targetSupport';

/** Subsystem → the project documents that use it. Exports use the cook's staged content. */
export async function contentSubsystems(
  root: string, includedPaths: readonly string[],
): Promise<Map<Subsystem, string[]>> {
  const usage = new Map<Subsystem, string[]>();
  for (const rel of includedPaths) {
    if (!isSubsystemDocument(rel)) continue;
    let doc: unknown;
    try {
      doc = JSON.parse(await readFile(path.join(root, rel), 'utf8'));
    } catch {
      continue;
    }
    recordSubsystemUsage(usage, rel, collectSubsystems(doc));
  }
  return usage;
}
