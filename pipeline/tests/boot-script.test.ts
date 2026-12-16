/**
 * A project's own start screen: the script is handed the boot's progress, and the
 * engine shows nothing of its own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { miniGameBootScript, readBootScript } from '../src/export/bootScript';
import { defaultMiniGameEntry } from '../src/export/miniGameExportProfile';
import { hostProgress } from '../../sdk/src/runtime/miniGameRuntime';
import type { BootSink } from '../../sdk/src/runtime/bootStages';

const SCRIPT = `
boot.onProgress(function (p) { seen.push(Math.round(p * 100)); });
boot.onDone(function () { seen.push('done'); });
`;

/** Run an entry with the engine in a subpackage, whose download the test drives. */
function runEntry(script: string) {
    const seen: unknown[] = [];
    const shown: string[] = [];
    const errors: string[] = [];
    let progress: (p: object) => void = () => {};
    const GameGlobal: Record<string, unknown> = {};
    const canvas = { width: 0, height: 0, getContext: () => null };
    const wx = {
        createCanvas: () => canvas,
        getSystemInfoSync: () => ({ windowWidth: 400, windowHeight: 800, pixelRatio: 2 }),
        showLoading: () => { shown.push('show'); },
        hideLoading: () => { shown.push('hide'); },
        loadSubpackage: () => ({ onProgressUpdate(f: typeof progress) { progress = f; } }),
    };
    const src = defaultMiniGameEntry({
        sideModules: [], engineGlueFile: 'esengine.wxgame.js', runtimeDir: 'wasm', hostGlobal: 'wx',
        engineSubpackage: 'engine', bootScript: miniGameBootScript(script, 'wx'),
    });
    vm.runInNewContext(src, { wx, GameGlobal, seen, console: { error: (m: string) => errors.push(m) }, require: () => ({}), Promise });
    return { seen, shown, errors, canvas, sink: GameGlobal.__estellaBoot as BootSink, progress: (v: number) => progress({ progress: v }) };
}

describe("a mini-game with a start screen of its own", () => {
    it('hears one bar from the engine download through the runtime to the first frame', () => {
        const r = runEntry(SCRIPT);
        r.progress(50);
        r.progress(100);
        r.sink.report(0.1);
        r.sink.report(0.5);
        r.sink.done();
        r.sink.report(1);
        expect(r.seen).toEqual([0, 20, 40, 46, 70, 100, 'done']);
    });

    it('takes the display canvas first, sized to the screen, and shows nothing of the engine\'s', () => {
        const r = runEntry(SCRIPT);
        r.progress(50);
        expect(r.sink.canvas).toBe(r.canvas);
        expect([r.canvas.width, r.canvas.height]).toEqual([800, 1600]);
        expect(r.shown).toEqual([]);
    });

    it('boots on when the script throws, and says so', () => {
        const r = runEntry('throw new Error("bad art")');
        expect(r.errors.join('\n')).toContain('bad art');
        expect(r.sink).toBeDefined();
    });
});

describe('reading the script', () => {
    let root: string | undefined;
    afterEach(async () => { if (root) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

    it('refuses one that does not parse, or is not there', async () => {
        root = await mkdtemp(path.join(os.tmpdir(), 'estella-boot-'));
        await writeFile(path.join(root, 'boot.js'), 'function (');
        await expect(readBootScript(root, 'boot.js')).rejects.toThrow('does not parse');
        await expect(readBootScript(root, 'none.js')).rejects.toThrow('cannot be read');
        expect(await readBootScript(root, undefined)).toBeUndefined();
    });
});

describe("the host's loading notice", () => {
    it('is a percentage, after the loading line where the project wrote one', () => {
        const titles: string[] = [];
        const host = { showLoading: (o: { title: string }) => { titles.push(o.title); } };
        hostProgress(host);
        hostProgress(host, '加载中');
        expect(titles).toEqual(['0%', '加载中 0%']);
    });
});
