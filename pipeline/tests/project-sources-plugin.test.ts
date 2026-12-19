// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    project-sources-plugin.test.ts
 * @brief   What a bundle changes in the project's sources, bundled and run: the
 *          module-state accessors, and the engine's trig in place of the host's.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { projectSourcesPlugin } from '../src/bundle/projectSourcesPlugin';

let root: string;

beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'estella-module-state-'));
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'ticker.ts'), [
        'let timer = 0;',
        'let armed = false;',
        'let label = "a string is not shared";',
        'export const session = { paused: false, restore: null as number | null };',
        'export function bump(): void { timer += 1; armed = !armed; session.paused = !session.paused; }',
        'export function read(): unknown { return { timer, armed, label, paused: session.paused }; }',
        '',
    ].join('\n'));
    writeFileSync(path.join(root, 'src', 'plain.ts'), 'export const N = 3;\n');
    writeFileSync(path.join(root, 'src', 'main.ts'),
        "export { bump, read } from './ticker';\nexport { N } from './plain';\nexport { wave, label, sine } from './wave';\n");
    // What `esengine` exports to the appended code, recorded where the test can see it.
    writeFileSync(path.join(root, 'esengine.mjs'),
        'export function registerModuleState(name, accessors) {\n'
        + '    (globalThis.__esRegistered ??= new Map()).set(name, accessors);\n}\n'
        + 'export const exact = { sin: (x) => 1000 + x, cos: (x) => 2000 + x };\n');
    writeFileSync(path.join(root, 'src', 'wave.ts'), [
        '// Math.sin in a comment stays as written.',
        'export const label = "Math.cos";',
        'export function wave(x: number): number[] { return [Math.sin(x), Math.cos(x), Math.max(x, 1)]; }',
        'export const sine = Math.sin;',
        '',
    ].join('\n'));
});

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

describe('the module-state accessors a build appends', () => {
    it('register under the resource the compiler reads, onto the module\'s own bindings', async () => {
        const out = path.join(root, 'out.mjs');
        await esbuild.build({
            entryPoints: [path.join(root, 'src', 'main.ts')],
            bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
            alias: { esengine: path.join(root, 'esengine.mjs') },
            plugins: [projectSourcesPlugin(root, { moduleState: true })],
        });
        const game = await import(pathToFileURL(out).href) as { bump(): void; read(): Record<string, unknown>; wave(x: number): number[]; label: string; sine(x: number): number };
        // The stub is bundled in, so it records where a second import cannot miss it.
        const registered = (globalThis as { __esRegistered?: Map<string, Record<string, unknown>> }).__esRegistered;
        expect([...(registered?.keys() ?? [])]).toEqual(['module:src/ticker.ts']);
        const state = registered!.get('module:src/ticker.ts')!;
        expect(Object.keys(state)).toEqual(['timer', 'armed', 'session.paused']);

        game.bump();
        expect(state['timer']).toBe(1);
        expect(state['armed']).toBe(true);
        expect(state['session.paused']).toBe(true);
        // Written through the accessor, read by the module's own code.
        state['timer'] = 41;
        state['session.paused'] = false;
        game.bump();
        expect(game.read()).toEqual({ timer: 42, armed: false, label: 'a string is not shared', paused: true });

        // The engine's trig, wherever the code names Math.sin or Math.cos — and
        // nowhere else: Math.max is the host's, and text is left as written.
        expect(game.wave(3)).toEqual([1003, 2003, 3]);
        expect(game.sine(1)).toBe(1001);
        expect(game.label).toBe('Math.cos');
    });
});
