// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A sprite library names pictures by category and label, and a SpriteResolver draws the one it is told to. The same names in another
 *        library are another look of the same character.
 */
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { Sprite } from '../src/ecs/component';
import { SpriteResolver, installSpriteResolver, parseSpriteLibrary, releaseSpriteLibraries, spriteLibraryLabel, spriteLibraryPicture } from '../src/spritelib';
import type { Entity } from '../src/types';
import { createMockModule } from './mocks/wasm';

describe('parseSpriteLibrary', () => {
    it('reads categories and the labels in them, with the rectangle of a sheet where one is given', () => {
        const library = parseSpriteLibrary({ version: 1, categories: [
            { name: 'Outfit', labels: [{ name: 'Red', texture: 'red.png' }, { name: 'Blue', texture: 'sheet.png', uvOffset: { x: 0.5, y: 0 }, uvScale: { x: 0.5, y: 1 } }] },
            { name: 'Head', labels: [] },
        ] });
        expect(library.categories.map(c => c.name)).toEqual(['Outfit', 'Head']);
        expect(spriteLibraryLabel(library, 'Outfit', 'Red')).toEqual({ name: 'Red', texture: 'red.png' });
        expect(spriteLibraryLabel(library, 'Outfit', 'Blue')).toEqual({ name: 'Blue', texture: 'sheet.png', uvOffset: { x: 0.5, y: 0 }, uvScale: { x: 0.5, y: 1 } });
        expect(spriteLibraryLabel(library, 'Outfit', 'Green')).toBeNull();
        expect(spriteLibraryLabel(library, 'Hat', 'Red')).toBeNull();
    });

    it('drops what cannot name a picture, and keeps the first of two with one name', () => {
        const library = parseSpriteLibrary({ categories: [
            { name: ' Outfit ', labels: [{ name: 'Red', texture: 'a.png' }, { name: 'Red', texture: 'b.png' }, { name: '', texture: 'c.png' }, { name: 'NoTexture' }, 7] },
            { name: 'Outfit', labels: [{ name: 'Other', texture: 'd.png' }] },
            { labels: [] }, { name: 'Bad', labels: 'no' }, null,
        ] });
        expect(library.categories).toHaveLength(1);
        expect(library.categories[0]!.labels).toEqual([{ name: 'Red', texture: 'a.png' }]);
        // A rectangle needs both halves; one alone is no rectangle.
        const half = parseSpriteLibrary({ categories: [{ name: 'A', labels: [{ name: 'x', texture: 't.png', uvOffset: { x: 0, y: 0 } }] }] });
        expect(half.categories[0]!.labels[0]).toEqual({ name: 'x', texture: 't.png' });
    });

    it('refuses what is no library', () => {
        for (const bad of [null, undefined, 'x', {}, { categories: 'no' }]) expect(() => parseSpriteLibrary(bad)).toThrow();
    });
});

describe('SpriteResolver', () => {
    const files: Record<string, unknown> = {
        'red.esspritelib': { categories: [{ name: 'Outfit', labels: [{ name: 'Day', texture: 'red-day.png' }, { name: 'Night', texture: 'red-night.png', uvOffset: { x: 0.25, y: 0 }, uvScale: { x: 0.5, y: 1 } }] }] },
        'blue.esspritelib': { categories: [{ name: 'Outfit', labels: [{ name: 'Day', texture: 'blue-day.png' }] }] },
        'broken.esspritelib': { categories: 'no' },
    };
    const handles: Record<string, number> = { 'red-day.png': 11, 'red-night.png': 12, 'blue-day.png': 21 };

    const boot = () => {
        const app = App.new();
        const core = createMockModule();
        app.connectCpp(core.getRegistry(), core);
        const fetched: string[] = [];
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
            fetchText: async path => {
                fetched.push(path);
                if (!(path in files)) throw new Error('missing');
                return JSON.stringify(files[path]);
            },
        } });
        const released: number[] = [];
        const acquired: string[] = [];
        vi.spyOn(assets, 'acquireTexture').mockImplementation(async (ref: string) => {
            if (!(ref in handles)) throw new Error('no such texture');
            acquired.push(ref);
            const handle = handles[ref]!;
            return { key: ref, generation: 1, value: { handle, width: 4, height: 4 }, release: () => { released.push(handle); } } as never;
        });
        app.insertResource(Assets, assets);
        const stop = installSpriteResolver(app);
        const spriteOf = (e: Entity) => app.world.get(e, Sprite) as { texture: number; uvOffset: { x: number; y: number }; uvScale: { x: number; y: number } };
        const person = (library: string, category: string, label: string, enabled = true) => {
            const e = app.world.spawn();
            app.world.insert(e, Sprite, { texture: 1 });
            app.world.insert(e, SpriteResolver, { library, category, label, enabled });
            return e;
        };
        const settle = async () => { for (let i = 0; i < 4; i++) { await app.tick(1 / 60); await new Promise(r => setTimeout(r, 0)); } };
        const done = () => { stop(); app.quit(); assets.releaseAll(); };
        return { app, person, spriteOf, settle, released, acquired, fetched, done };
    };

    it('gives the sprite the picture the names say, and the rectangle of a sheet where the label has one', async () => {
        const w = boot();
        const day = w.person('red.esspritelib', 'Outfit', 'Day');
        const night = w.person('red.esspritelib', 'Outfit', 'Night');
        await w.settle();
        expect(w.spriteOf(day)).toMatchObject({ texture: 11, uvOffset: { x: 0, y: 0 }, uvScale: { x: 1, y: 1 } });
        expect(w.spriteOf(night)).toMatchObject({ texture: 12, uvOffset: { x: 0.25, y: 0 }, uvScale: { x: 0.5, y: 1 } });
        expect(w.fetched.filter(f => f === 'red.esspritelib')).toHaveLength(1);   // one library file, however many sprites
        w.done();
    });

    it('changes the picture when the label changes, from the library already in memory', async () => {
        const w = boot();
        const e = w.person('red.esspritelib', 'Outfit', 'Day');
        await w.settle();
        expect(w.spriteOf(e).texture).toBe(11);
        w.app.world.update(e, SpriteResolver, d => { d.label = 'Night'; });
        await w.app.tick(1 / 60);                          // no load to wait for: the next frame has it
        expect(w.spriteOf(e).texture).toBe(12);
        expect(w.fetched.filter(f => f === 'red.esspritelib')).toHaveLength(1);
        w.done();
    });

    it('re-skins the same names from another library', async () => {
        const w = boot();
        const e = w.person('red.esspritelib', 'Outfit', 'Day');
        await w.settle();
        w.app.world.update(e, SpriteResolver, d => { d.library = 'blue.esspritelib'; });
        await w.settle();
        expect(w.spriteOf(e).texture).toBe(21);
        w.done();
    });

    it('applies the names the sprite has now, not the ones it had while the library was loading', async () => {
        const w = boot();
        const e = w.person('red.esspritelib', 'Outfit', 'Day');
        await w.app.tick(1 / 60);                          // the first ask starts, the library is still loading
        w.app.world.update(e, SpriteResolver, d => { d.label = 'Night'; });
        await w.settle();
        expect(w.spriteOf(e).texture).toBe(12);
        w.done();
    });

    it('leaves the sprite as it is for a name it cannot find, a library that is no library, and a switched-off resolver', async () => {
        const w = boot();
        const noLabel = w.person('red.esspritelib', 'Outfit', 'Dusk');
        const noCategory = w.person('red.esspritelib', 'Hat', 'Day');
        const broken = w.person('broken.esspritelib', 'Outfit', 'Day');
        const missing = w.person('absent.esspritelib', 'Outfit', 'Day');
        const off = w.person('red.esspritelib', 'Outfit', 'Day', false);
        await w.settle();
        for (const e of [noLabel, noCategory, broken, missing, off]) expect(w.spriteOf(e).texture).toBe(1);
        expect(w.acquired).toEqual(['red-day.png', 'red-night.png']);   // only the library that was read, and only its own textures
        // Switched on, it draws.
        w.app.world.update(off, SpriteResolver, d => { d.enabled = true; });
        await w.settle();
        expect(w.spriteOf(off).texture).toBe(11);
        w.done();
    });

    it('holds the library until the app is done with it, and lets every texture go then', async () => {
        const w = boot();
        w.person('red.esspritelib', 'Outfit', 'Day');
        await w.settle();
        expect(w.acquired.sort()).toEqual(['red-day.png', 'red-night.png']);   // the whole library, not only what was asked for
        expect(w.released).toEqual([]);
        w.done();
        expect(w.released.sort()).toEqual([11, 12]);
    });

    it('does not remember "no" for a question asked before the assets existed', async () => {
        const app = App.new();
        const core = createMockModule();
        app.connectCpp(core.getRegistry(), core);
        expect(spriteLibraryPicture(app, 'red.esspritelib', 'Outfit', 'Day')).toBeUndefined();   // not yet, and not a verdict
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
            fetchText: async path => JSON.stringify(files[path]),
        } });
        vi.spyOn(assets, 'acquireTexture').mockImplementation(async (ref: string) => ({ key: ref, generation: 1, value: { handle: handles[ref]!, width: 4, height: 4 }, release: () => {} }) as never);
        app.insertResource(Assets, assets);
        for (let i = 0; i < 50 && spriteLibraryPicture(app, 'red.esspritelib', 'Outfit', 'Day') === undefined; i++) await new Promise(r => setTimeout(r, 0));
        expect(spriteLibraryPicture(app, 'red.esspritelib', 'Outfit', 'Day')).toEqual({ texture: 11, width: 4, height: 4 });
        releaseSpriteLibraries(app);
        app.quit(); assets.releaseAll();
    });

    it('reports the size of a picture: the texture, or the cut of it a label takes, from the full size the file has', async () => {
        const w = boot();
        files['sheet.esspritelib'] = { categories: [{ name: 'Body', labels: [{ name: 'Whole', texture: 'red-day.png' }, { name: 'Half', texture: 'red-day.png', uvOffset: { x: 0.5, y: 0 }, uvScale: { x: 0.5, y: 1 } }] }] };
        vi.mocked(w.app.getResource(Assets).acquireTexture).mockImplementation(async (ref: string) => ({ key: ref, generation: 1, value: { handle: 5, width: 8, height: 8, fullWidth: 64, fullHeight: 32 }, release: () => {} }) as never);
        for (let i = 0; i < 50 && spriteLibraryPicture(w.app, 'sheet.esspritelib', 'Body', 'Whole') === undefined; i++) await new Promise(r => setTimeout(r, 0));
        expect(spriteLibraryPicture(w.app, 'sheet.esspritelib', 'Body', 'Whole')).toMatchObject({ width: 64, height: 32 });
        expect(spriteLibraryPicture(w.app, 'sheet.esspritelib', 'Body', 'Half')).toMatchObject({ width: 32, height: 32, uvScale: { x: 0.5, y: 1 } });
        delete files['sheet.esspritelib'];
        w.done();
    });

    it('leaves the sprite alone when the texture will not load', async () => {
        const w = boot();
        files['bad.esspritelib'] = { categories: [{ name: 'Outfit', labels: [{ name: 'Day', texture: 'gone.png' }] }] };
        const e = w.person('bad.esspritelib', 'Outfit', 'Day');
        await w.settle();
        expect(w.spriteOf(e).texture).toBe(1);
        delete files['bad.esspritelib'];
        w.done();
    });
});
