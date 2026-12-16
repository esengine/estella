#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  record-render-seconds.mjs — writes tools/renderSceneSeconds.json, what the headless render shards are balanced by.
 *
 *   node tools/record-render-seconds.mjs <job log> [<job log> ...]
 *
 * The logs are those of the "Render verify (headless)" jobs of one Build run (`gh api repos/<repo>/actions/jobs/<id>/logs`).
 * Only scenes that cost enough to unbalance a share are kept. Run it again when the shards drift apart.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/repo.mjs';

const KEEP_FROM_SECONDS = 10;

const logs = process.argv.slice(2);
if (logs.length === 0) {
  console.error('record-render-seconds: name the job logs of one run');
  process.exit(2);
}
const seconds = new Map();
for (const file of logs) {
  const text = readFileSync(file, 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
  for (const [, id, took] of text.matchAll(/[✓✗] (\S+)\s+([0-9.]+)s\b/g)) seconds.set(id, Math.max(Number(took), seconds.get(id) ?? 0));
}
const kept = [...seconds].filter(([, s]) => s >= KEEP_FROM_SECONDS).sort(([a], [b]) => a.localeCompare(b));
if (kept.length === 0) {
  console.error('record-render-seconds: these logs time no scene');
  process.exit(1);
}
writeFileSync(path.join(ROOT, 'tools', 'renderSceneSeconds.json'),
  `${JSON.stringify(Object.fromEntries(kept.map(([id, s]) => [id, Math.round(s)])), null, 2)}\n`);
console.log(`record-render-seconds: ${kept.length} scene(s) of ${seconds.size} cost ${KEEP_FROM_SECONDS} s or more`);
