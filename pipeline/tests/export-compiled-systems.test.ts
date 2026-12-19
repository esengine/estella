// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What a package carries for the systems a project marked `@compiled`.
 *
 * @details `build-compiled-systems.test.ts` proves the compile; this proves the
 *          EXPORT — that the module is staged where the runtime looks and named
 *          in `game.config.json`, because a module nothing points at is a module
 *          nothing loads, and the game would interpret with no sign anything
 *          went wrong (docs/REARCH_AOT.md §9).
 *
 *          Stub sdk/wasm trees, like the other export tests: what is under test
 *          is the package's shape, not the engine in it.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PackagedGameConfig } from 'esengine';
import { exportGame } from '../src/export/exportGame';
import { DEFAULT_RUNTIME_CONFIG } from '../src/project/runtimeConfig';
import { readSizeRecord } from '../src/export/sizeHistory';
import { resolveEmcc } from '../src/bundle/emccPath';
import { writeFakeSdkDist } from './fixtures/fakeSdkDist';
import { miniGameSdkStub } from './fixtures/miniGameSdkStub';
import { compiledSystemModule } from './fixtures/compiledSystemModule';
import { wechatExportProfile } from '../src/export/miniGameExportProfile';
import { OFFICIAL_PACKAGES } from './officialPackagesDir';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOSTS = path.join(HERE, '..', 'src', 'runtime');
const SCN = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const EMCC = resolveEmcc();

/** A system the subset lowers, and its author says so. */
const PROMISED = `import { defineComponent, defineSystem, Query, Mut } from 'esengine';

export const Drift = defineComponent('ExportDrift', { x: 0, step: 0.5 });

/**
 * @compiled
 */
export const driftSystem = defineSystem(
    [Query(Mut(Drift))],
    (query) => {
        for (const [, drift] of query) {
            drift.x += drift.step;
        }
    },
    { name: 'ExportDriftSystem' },
);
`;

/** The same promise over something the subset refuses: a call it cannot lower. */
// Math.tan, which ECMAScript does not specify exactly, so no compiled answer can promise the interpreter's.
const BROKEN = PROMISED.replace('drift.x += drift.step;', 'drift.x += Math.tan(drift.step);');

/** A project with no marker at all — the state every project starts in. */
const UNMARKED = PROMISED.replace(/\n \* @compiled\n/, '\n');

/** A mini-game package needs the vendor SDK entry and its own glue staged. */
function miniGameStubs(root: string): void {
  // The names the fixture project imports: a stub entry missing one fails the
  // bundle, and the bundle is what carries the boot call under test.
  writeFileSync(path.join(root, '_sdk', 'index.wechat.js'),
    miniGameSdkStub(wechatExportProfile)
    + 'export const defineComponent = () => {};\nexport const defineSystem = () => {};\n'
    + 'export const Query = () => {};\nexport const Mut = () => {};\n');
  writeFileSync(path.join(root, '_wasm', 'esengine.wxgame.js'), 'module.exports = () => Promise.resolve({});');
  writeFileSync(path.join(root, '_wasm', 'esengine.wxgame.wasm'), 'wasmbytes');
}

function project(source: string | null): { root: string; out: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'estella-aot-export-'));
  mkdirSync(path.join(root, 'scenes'), { recursive: true });
  writeFileSync(path.join(root, 'scenes', 'main.esscene'), JSON.stringify({
    version: '1.0', name: 'Main', entities: [{ id: 0, components: [{ type: 'Sprite', data: {} }] }],
  }));
  writeFileSync(path.join(root, 'scenes', 'main.esscene.meta'),
    JSON.stringify({ uuid: SCN, version: '2.0', type: 'scene', importer: {} }));

  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'main.ts'), source ?? 'export {};\n');

  writeFakeSdkDist(path.join(root, '_sdk'));
  mkdirSync(path.join(root, '_wasm'), { recursive: true });
  writeFileSync(path.join(root, '_wasm', 'esengine.js'), 'export default () => {};');
  writeFileSync(path.join(root, '_wasm', 'esengine.wasm'), 'ENGINE');
  writeFileSync(path.join(root, '_wasm', 'wasm.manifest.json'), JSON.stringify({ schema: 1 }));
  return { root, out: path.join(root, 'dist') };
}

const run = (f: { root: string; out: string }, threadedRendering = false, platform: 'web' | 'desktop' = 'web') => exportGame({
  root: f.root, entryScene: 'scenes/main.esscene', hostsDir: HOSTS, packagesDir: OFFICIAL_PACKAGES,
  scriptsEntry: 'src/main.ts', platform,
  sdkDistDir: path.join(f.root, '_sdk'), wasmDir: path.join(f.root, '_wasm'),
  outDir: f.out,
  runtime: { ...DEFAULT_RUNTIME_CONFIG, threadedRendering },
});

const config = (out: string): PackagedGameConfig =>
  JSON.parse(readFileSync(path.join(out, 'game.config.json'), 'utf8')) as PackagedGameConfig;

const runWeChat = (f: { root: string; out: string }, compileAllSystems?: boolean) => exportGame({
  root: f.root, entryScene: 'scenes/main.esscene', hostsDir: 'unused-for-wechat', packagesDir: OFFICIAL_PACKAGES,
  scriptsEntry: 'src/main.ts', platform: 'wechat', miniGameAppid: 'wxTEST0123456789',
  sdkDistDir: path.join(f.root, '_sdk'), wasmDir: path.join(f.root, '_wasm'),
  outDir: f.out, compileAllSystems,
});

describe('what a package carries for a compiled system', () => {
  it.each(['web', 'wechat', 'desktop'] as const)('prunes stale engine modules and preserves custom files on %s', async platform => {
    const f = project(null);
    const dir = path.join(f.out, 'aot');
    try {
      mkdirSync(dir, { recursive: true });
      for (const file of ['systems.wasm', 'systems-shared.wasm', 'systems.dll', 'systems.dylib', 'systems.so', 'custom.wasm']) {
        writeFileSync(path.join(dir, file), file);
      }
      if (platform === 'wechat') miniGameStubs(f.root);
      const result = platform === 'wechat' ? await runWeChat(f) : await run(f, false, platform);
      expect(result.errors).toEqual([]);
      expect(readdirSync(dir)).toEqual(['custom.wasm']);
      expect(readFileSync(path.join(dir, 'custom.wasm'), 'utf8')).toBe('custom.wasm');
    } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });

  it('reports whether this gate could run at all', () => {
    if (EMCC) console.log(`[aot-export] emcc at ${EMCC}`);
    else console.warn('[aot-export] NO EMSDK — the staged module was NOT built (pnpm emsdk:setup).');
    expect(true).toBe(true);
  });

  it.skipIf(!EMCC)('stages the module and names it in the config', async () => {
    const f = project(PROMISED);
    try {
      const res = await run(f);
      expect(res.errors).toEqual([]);
      const cfg = config(f.out);
      expect(cfg.aot?.module).toBe('aot/systems.wasm');
      expect(cfg.aot?.sharedModule).toBeUndefined();
      // The path in the config is the path in the package, or the runtime 404s
      // at boot and falls back to interpreting with nothing to see.
      expect(existsSync(path.join(f.out, cfg.aot!.module))).toBe(true);
      expect(cfg.aot?.manifest.systems.map((s) => s.name)).toEqual(['ExportDriftSystem']);
      expect(cfg.aot?.manifest.engineAbi).toMatch(/^[0-9a-f]{16}$/);
    } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  }, 120_000);

  it.skipIf(!EMCC)('packages both Web heaps and the WeChat system selection during overlapping exports', async () => {
    const f = project(PROMISED + `
export const optional = defineSystem([Query(Mut(Drift))], query => {
    for (const [, drift] of query) drift.x -= drift.step;
}, { name: 'OptionalDrift' });
`);
    const mini = { root: f.root, out: path.join(f.root, 'wechat') };
    try {
      miniGameStubs(f.root);
      for (const ext of ['js', 'wasm']) {
        writeFileSync(path.join(f.root, '_wasm', `esengine-threaded.${ext}`), 'threaded core');
      }
      const packages = await Promise.all([run(f, true), runWeChat(mini, false)]);
      for (const result of packages) expect(result.errors).toEqual([]);
      const aot = config(f.out).aot!;
      expect(aot.manifest.systems.map(s => s.name).sort()).toEqual(['ExportDriftSystem', 'OptionalDrift']);
      expect(aot.sharedModule).toBeTruthy();
      for (const [file, shared] of [[aot.module, false], [aot.sharedModule!, true]] as const) {
        expect(compiledSystemModule(path.join(f.out, file), shared)).toEqual({
          imports: [{ module: 'env', name: 'memory', kind: 'memory' }], memoryUnchanged: true,
          contract: aot.manifest.moduleContract, symbols: aot.manifest.systems.map(s => s.symbol).sort(),
        });
      }
      const miniModule = compiledSystemModule(path.join(mini.out, 'aot/systems.wasm'), false);
      expect(miniModule.symbols).toEqual(['es_sys_ExportDriftSystem']);
      expect(miniModule.contract).not.toBe(aot.manifest.moduleContract);
      expect(readFileSync(path.join(mini.out, 'game-bundle.js'), 'utf8')).toContain(miniModule.contract);
      const sharedPath = path.join(f.out, aot.sharedModule!);
      expect((await run(f)).errors).toEqual([]);
      expect(config(f.out).aot?.sharedModule).toBeUndefined();
      expect(existsSync(sharedPath)).toBe(false);
      expect(existsSync(path.join(f.out, aot.module))).toBe(true);
      writeFileSync(path.join(f.root, 'src', 'main.ts'), 'export {};\n');
      expect((await run(f)).errors).toEqual([]);
      expect(config(f.out).aot).toBeUndefined();
      expect(existsSync(path.join(f.out, aot.module))).toBe(false);
    } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  }, 120_000);

  it.skipIf(!EMCC)('fails the export when a promise cannot be kept, and says where', async () => {
    const f = project(BROKEN);
    try {
      const res = await run(f);
      expect(res.ok).toBe(false);
      expect(res.errors.join('\n')).toMatch(/main\.ts:\d+:.*ExportDriftSystem is @compiled/);
      expect(existsSync(path.join(f.out, 'aot', 'systems.wasm'))).toBe(false);
    } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  }, 120_000);

  it.skipIf(!EMCC)('a mini-game carries it too, and boots from the path', async () => {
    const f = project(PROMISED);
    miniGameStubs(f.root);
    try {
      const res = await runWeChat(f);
      expect(res.errors).toEqual([]);
      expect((await readSizeRecord(f.root, 'wechat'))?.settings.compileAllSystems).toBe(true);
      expect(existsSync(path.join(f.out, 'aot', 'systems.wasm'))).toBe(true);
      // A mini-game has no game.config.json — its configuration IS the generated
      // boot call, and WXWebAssembly takes the PATH, never the bytes.
      const boot = readFileSync(path.join(f.out, 'game-bundle.js'), 'utf8');
      expect(boot).toContain('aot/systems.wasm');
      expect(boot).toContain('ExportDriftSystem');
    } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  }, 120_000);

  it.skipIf(!EMCC)('compiles an unmarked system the subset takes, by default', async () => {
    const f = project(UNMARKED);
    try {
      const res = await run(f);
      expect(res.errors).toEqual([]);
      expect(config(f.out).aot?.manifest.systems.map((x) => x.name)).toEqual(['ExportDriftSystem']);
      expect((await readSizeRecord(f.root, 'web'))?.settings.compileAllSystems).toBe(true);
      expect(existsSync(path.join(f.out, 'aot'))).toBe(true);
    } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  }, 120_000);

  it.each([
    { aotMode: 'release' as const, compileAllSystems: false },
    { aotMode: 'dev' as const, compileAllSystems: true },
  ])('leaves an unmarked system interpreted in $aotMode with compileAllSystems=$compileAllSystems', async (options) => {
    const f = project(UNMARKED);
    try {
      const res = await exportGame({
        root: f.root, entryScene: 'scenes/main.esscene', hostsDir: HOSTS, packagesDir: OFFICIAL_PACKAGES,
        scriptsEntry: 'src/main.ts', sdkDistDir: path.join(f.root, '_sdk'), wasmDir: path.join(f.root, '_wasm'),
        outDir: f.out, ...options,
      });
      expect(res.errors).toEqual([]);
      // Not an empty module and not an empty key: a project that asked for none of this pays nothing for it.
      expect(config(f.out).aot).toBeUndefined();
      expect((await readSizeRecord(f.root, 'web'))?.settings.compileAllSystems).toBe(false);
      expect(existsSync(path.join(f.out, 'aot'))).toBe(false);
    } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  }, 120_000);
});
