// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    module-state-plugin.test.ts
 * @brief   The accessors a build appends to a module with shareable `let`s,
 *          bundled and run: they must read and write the module's own binding.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { moduleStatePlugin } from '../src/bundle/moduleStatePlugin';

let root: string;

beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'estella-module-state-'));
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'ticker.ts'), [
        'let timer = 0;',
        'let armed = false;',
        'let label = "a string is not shared";',
        'export function bump(): void { timer += 1; armed = !armed; }',
        'export function read(): unknown { return { timer, armed, label }; }',
        '',
    ].join('\n'));
    writeFileSync(path.join(root, 'src', 'plain.ts'), 'export const N = 3;\n');
    writeFileSync(path.join(root, 'src', 'main.ts'),
        "export { bump, read } from './ticker';\nexport { N } from './plain';\n");
    // What `esengine` exports to the appended code, recorded where the test can see it.
    writeFileSync(path.join(root, 'esengine.mjs'),
        'export function registerModuleState(name, accessors) {\n'
        + '    (globalThis.__esRegistered ??= new Map()).set(name, accessors);\n}\n');
});

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

describe('the module-state accessors a build appends', () => {
    it('register under the resource the compiler reads, onto the module\'s own bindings', async () => {
        const out = path.join(root, 'out.mjs');
        await esbuild.build({
            entryPoints: [path.join(root, 'src', 'main.ts')],
            bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
            alias: { esengine: path.join(root, 'esengine.mjs') },
            plugins: [moduleStatePlugin(root)],
        });
        const game = await import(pathToFileURL(out).href) as { bump(): void; read(): Record<string, unknown> };
        // The stub is bundled in, so it records where a second import cannot miss it.
        const registered = (globalThis as { __esRegistered?: Map<string, Record<string, unknown>> }).__esRegistered;
        expect([...(registered?.keys() ?? [])]).toEqual(['module:src/ticker.ts']);
        const state = registered!.get('module:src/ticker.ts')!;
        expect(Object.keys(state)).toEqual(['timer', 'armed']);

        game.bump();
        expect(state['timer']).toBe(1);
        expect(state['armed']).toBe(true);
        // Written through the accessor, read by the module's own code.
        state['timer'] = 41;
        game.bump();
        expect(game.read()).toEqual({ timer: 42, armed: false, label: 'a string is not shared' });
    });
});
