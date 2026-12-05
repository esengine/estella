// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

const cli = fileURLToPath(new URL('../bin/estella.mjs', import.meta.url));

function project(file: string, text: string): string {
  const tmp = realpathSync(tmpdir());
  const root = mkdtempSync(path.join(tmp, 'estella-export-manifest-'));
  onTestFinished(() => {
    if (path.dirname(root) === tmp) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  writeFileSync(path.join(root, file), text);
  mkdirSync(path.join(root, 'levels'));
  writeFileSync(path.join(root, 'levels/main.esscene'), JSON.stringify({ version: '1.0', name: 'Main', entities: [] }));
  writeFileSync(path.join(root, 'levels/main.esscene.meta'), JSON.stringify({
    uuid: 'aabbccdd-1111-4222-8333-123456789abc', version: '2.0', type: 'scene', importer: {},
  }));
  return root;
}

function runExport(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, 'export', root, ...args], { encoding: 'utf8', windowsHide: true });
}

it.each(['project.esproject', 'project.json'])('reads a BOM and normalizes legacy profile targets from %s', (file) => {
  const root = project(file, '\ufeff' + JSON.stringify({
    name: 'Mobile fixture', defaultScene: 'levels/main.esscene',
    packaging: { profiles: { mobile: { platform: 'native' } } },
  }));
  expect(runExport(root, '--profile', 'mobile', '--platform', 'web')).toMatchObject({
    status: 1, stderr: expect.stringContaining('export profile "mobile" is for android, not web'),
  });
  expect(runExport(root, '--profile', 'mobile', '--output', 'project', '--no-aot')).toMatchObject({
    status: 0, stdout: expect.stringContaining('"platform": "android"'),
  });
}, 30_000);

it('finds a conventional entry scene in the parsed project layout', () => {
  const root = project('project.esproject', JSON.stringify({
    name: 'Layout fixture', layout: { scenes: 'levels' },
  }));
  expect(runExport(root, '--platform', 'missing-vendor')).toMatchObject({
    status: 2, stderr: expect.stringContaining('Unknown platform "missing-vendor"'),
  });
}, 30_000);

it('reports a malformed manifest instead of pretending the project has no entry scene', () => {
  const root = project('project.esproject', '{');
  expect(runExport(root)).toMatchObject({
    status: 2, stderr: expect.stringContaining('Cannot read project.esproject:'),
  });
}, 30_000);

it('keeps the CDN tree outside the WeChat game and refuses to replace an existing tree', () => {
  const root = project('project.esproject', JSON.stringify({
    name: 'CDN fixture', defaultScene: 'levels/main.esscene',
    packaging: { remoteRoot: 'https://assets.example.test/game' },
  }));
  const game = path.join(root, 'game');
  const cdn = path.join(root, 'cdn');
  expect(runExport(root, '--platform', 'wechat', '--out', game, '--cdn-out', path.join(game, '..cdn')))
    .toMatchObject({ status: 1, stderr: expect.stringContaining('outside the game package') });
  mkdirSync(path.join(cdn, 'remote'), { recursive: true });
  expect(runExport(root, '--platform', 'wechat', '--out', game, '--cdn-out', cdn))
    .toMatchObject({ status: 1, stderr: expect.stringContaining('target already exists') });
}, 30_000);

it('requires a remote URL when separating WeChat assets', () => {
  const root = project('project.esproject', JSON.stringify({
    name: 'CDN fixture', defaultScene: 'levels/main.esscene',
  }));
  expect(runExport(root, '--platform', 'wechat', '--cdn-out', path.join(root, 'cdn')))
    .toMatchObject({ status: 1, stderr: expect.stringContaining('requires an HTTP(S) packaging.remoteRoot') });
}, 30_000);
