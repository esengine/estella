// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, beforeEach } from 'vitest';
import { World } from '../src/ecs/world';
import { Sprite, type SpriteData } from '../src/ecs/component';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import type { Entity } from '../src/types';
import {
    SpriteAnimator,
    SpriteAnimationAPI,
    type SpriteAnimatorData,
    type SpriteAnimClip,
} from '../src/animation/SpriteAnimator';
import { parseAnimClipAsset, parseAnimClipData, serializeAnimClip } from '../src/animation/AnimClipLoader';

function createAnimTestWorld(): { world: World; registry: CppRegistry } {
    const spriteStore = new Map<Entity, Record<string, unknown>>();
    let nextEntity = 1;

    const registry: Record<string, Function | undefined> = {
        create: () => nextEntity++ as Entity,
        destroy: () => {},
        isValid: (e: Entity) => true,
        delete: () => {},
        removeParent: () => {},
        addSprite(entity: Entity, data: Record<string, unknown>) {
            spriteStore.set(entity, { ...data });
        },
        getSprite(entity: Entity) {
            return spriteStore.get(entity);
        },
        hasSprite(entity: Entity) {
            return spriteStore.has(entity);
        },
        removeSprite(entity: Entity) {
            spriteStore.delete(entity);
        },
    };

    const module = {
        registry_getGeneration: () => 0,
    } as unknown as ESEngineModule;

    const cppRegistry = registry as unknown as CppRegistry;
    const world = new World();
    world.connectCpp(cppRegistry, module);
    return { world, registry: cppRegistry };
}

/**
 * A clip whose sheet names a picture plays on the picture the animator's sprite library has for it: the same cells, another sheet.
 */
describe('a clip on the sheet a sprite library names', () => {
    let world: World;
    let anim: SpriteAnimationAPI;
    const libraries: Record<string, Record<string, { texture: number } | null>> = {
        'red.esspritelib': { 'Body/Sheet': { texture: 101 } },
        'blue.esspritelib': { 'Body/Sheet': { texture: 202 } },
        'bare.esspritelib': {},
    };
    let loading = new Set<string>();
    const asked: string[] = [];

    beforeEach(() => {
        world = createAnimTestWorld().world;
        anim = new SpriteAnimationAPI();
        loading = new Set();
        asked.length = 0;
        anim.useSkins((library, category, label) => {
            asked.push(`${library}:${category}/${label}`);
            if (loading.has(library)) return undefined;
            return libraries[library]?.[`${category}/${label}`] ?? null;
        });
        // A 2 by 1 sheet of 32 px cells on texture 7; the sheet names the picture Body/Sheet.
        const data = parseAnimClipAsset({
            version: '1.6', type: 'animation-clip', fps: 10, loop: true,
            sheet: { texture: 'default.png', cellWidth: 32, cellHeight: 32, pageWidth: 64, pageHeight: 32, picture: { category: 'Body', label: 'Sheet' } },
            frames: [{ cell: 0 }, { cell: 1 }],
        });
        anim.registerClip(parseAnimClipData('walk.esanim', data, new Map([['default.png', 7]])));
    });

    const play = (library: string | undefined) => {
        const e = world.spawn();
        world.insert(e, Sprite, { texture: 1 });
        world.insert(e, SpriteAnimator, { clip: 'walk.esanim', ...(library !== undefined ? { library } : {}) });
        return e;
    };
    const sprite = (e: Entity) => world.get(e, Sprite) as SpriteData;

    it('reads the picture of the sheet from a clip, and keeps it through serialization', () => {
        const data = parseAnimClipAsset({ sheet: { texture: 't.png', cellWidth: 8, cellHeight: 8, picture: { category: ' Body ', label: 'Sheet' } }, frames: [] });
        expect(data.sheet?.picture).toEqual({ category: 'Body', label: 'Sheet' });
        const again = parseAnimClipAsset(serializeAnimClip(data));
        expect(again.sheet?.picture).toEqual({ category: 'Body', label: 'Sheet' });
        // Half a picture is none.
        expect(parseAnimClipAsset({ sheet: { texture: 't.png', picture: { category: 'Body' } }, frames: [] }).sheet?.picture).toBeUndefined();
    });

    it('keeps only a whole picture in the file, since an editor holds half of one while the other half is typed', () => {
        const data = parseAnimClipAsset({ sheet: { texture: 't.png', cellWidth: 8, cellHeight: 8, picture: { category: 'Body', label: 'Sheet' } }, frames: [] });
        data.sheet!.picture = { category: 'Body', label: '' };
        expect((serializeAnimClip(data).sheet as { picture?: unknown }).picture).toBeUndefined();
        data.sheet!.picture = { category: 'Body', label: 'Sheet' };
        expect((serializeAnimClip(data).sheet as { picture?: unknown }).picture).toEqual({ category: 'Body', label: 'Sheet' });
    });

    it('plays the same cells on the sheet each library names', () => {
        const red = play('red.esspritelib'), blue = play('blue.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(red).texture).toBe(101);
        expect(sprite(blue).texture).toBe(202);
        expect(sprite(red).uvScale).toEqual(sprite(blue).uvScale);
        expect(sprite(red).uvOffset).toEqual({ x: 0, y: 0 });
        anim.update(world, 0.1);
        expect(sprite(red).uvOffset).toEqual({ x: 0.5, y: 0 });
        expect(sprite(blue).uvOffset).toEqual({ x: 0.5, y: 0 });
        expect(sprite(red).texture).toBe(101);
    });

    it('plays the sheet as authored where there is no library, or the library lacks the picture', () => {
        const none = play(undefined), empty = play(''), bare = play('bare.esspritelib'), unknown = play('absent.esspritelib');
        anim.update(world, 0.001);
        for (const e of [none, empty, bare, unknown]) expect(sprite(e).texture).toBe(7);
        // Only an animator that names a library asks.
        expect(asked.sort()).toEqual(['absent.esspritelib:Body/Sheet', 'bare.esspritelib:Body/Sheet']);
    });

    it('holds the first frame back while the library loads, rather than drawing the unskinned sheet first', () => {
        loading.add('red.esspritelib');
        const e = play('red.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(e).texture).toBe(1);                 // still what the entity had
        loading.delete('red.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(e).texture).toBe(101);
    });

    it('makes one skinned frame per picture, not one every time a frame is drawn', () => {
        const e = play('red.esspritelib');
        const frames: object[] = [];
        for (let i = 0; i < 6; i++) { anim.update(world, 0.1); frames.push({ ...sprite(e).uvOffset }); }
        expect(sprite(e).texture).toBe(101);
        expect(frames.length).toBe(6);
    });
});

/**
 * Frames that name a picture: each takes the texture (and cut) the entity's library has for its label, so a flipbook of separate images
 * plays in every look the libraries have.
 */
describe('a clip whose frames name library pictures', () => {
    let world: World;
    let anim: SpriteAnimationAPI;
    type Pic = { texture: number; width: number; height: number; uvOffset?: { x: number; y: number }; uvScale?: { x: number; y: number } };
    const libraries: Record<string, Record<string, Pic | null>> = {
        'red.esspritelib': { 'Walk/1': { texture: 101, width: 40, height: 60 }, 'Walk/2': { texture: 102, width: 50, height: 60 } },
        'blue.esspritelib': {
            'Walk/1': { texture: 201, width: 32, height: 64, uvOffset: { x: 0, y: 0 }, uvScale: { x: 0.5, y: 1 } },
            'Walk/2': { texture: 201, width: 32, height: 64, uvOffset: { x: 0.5, y: 0 }, uvScale: { x: 0.5, y: 1 } },
        },
        'partial.esspritelib': { 'Walk/1': { texture: 301, width: 30, height: 30 } },
    };
    let loading = new Set<string>();

    beforeEach(() => {
        world = createAnimTestWorld().world;
        anim = new SpriteAnimationAPI();
        loading = new Set();
        anim.useSkins((library, category, label) => {
            if (loading.has(library)) return undefined;
            return libraries[library]?.[`${category}/${label}`] ?? null;
        });
    });

    const register = (clip: object) => anim.registerClip(parseAnimClipData('walk.esanim',
        parseAnimClipAsset({ version: '1.7', type: 'animation-clip', fps: 10, loop: true, ...clip }), new Map([['fallback-1.png', 7], ['fallback-2.png', 8]])));
    const play = (library: string | undefined) => {
        const e = world.spawn();
        world.insert(e, Sprite, { texture: 1, size: { x: 100, y: 100 } });
        world.insert(e, SpriteAnimator, { clip: 'walk.esanim', ...(library !== undefined ? { library } : {}) });
        return e;
    };
    const sprite = (e: Entity) => world.get(e, Sprite) as SpriteData;

    it("reads a frame that names a picture, with the clip's category as its default, and keeps it through serialization", () => {
        const data = parseAnimClipAsset({ category: ' Walk ', frames: [
            { label: '1' }, { label: ' 2 ', category: 'Run' }, { texture: 'a.png', label: '3' }, { texture: 'b.png' }, { label: '   ' }, {},
        ] });
        expect(data.category).toBe('Walk');
        expect(data.frames).toEqual([{ label: '1' }, { label: '2', category: 'Run' }, { texture: 'a.png', label: '3' }, { texture: 'b.png' }]);
        expect(parseAnimClipAsset(serializeAnimClip(data)).frames).toEqual(data.frames);
        expect(parseAnimClipAsset(serializeAnimClip(data)).category).toBe('Walk');
    });

    it("plays each frame on the picture its label names in the animator's library, another library another look", () => {
        register({ category: 'Walk', frames: [{ label: '1' }, { label: '2' }] });
        const red = play('red.esspritelib'), blue = play('blue.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(red).texture).toBe(101);
        expect(sprite(blue)).toMatchObject({ texture: 201, uvOffset: { x: 0, y: 0 }, uvScale: { x: 0.5, y: 1 } });
        anim.update(world, 0.1);
        expect(sprite(red).texture).toBe(102);
        expect(sprite(blue)).toMatchObject({ texture: 201, uvOffset: { x: 0.5, y: 0 } });
    });

    it("gives a frame its own category over the clip's", () => {
        libraries['red.esspritelib']!['Run/1'] = { texture: 150, width: 10, height: 10 };
        register({ category: 'Walk', frames: [{ label: '1', category: 'Run' }] });
        const e = play('red.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(e).texture).toBe(150);
        delete libraries['red.esspritelib']!['Run/1'];
    });

    it("draws the frame's own texture where there is no library or it lacks the picture, and nothing for a frame with only a label", () => {
        register({ category: 'Walk', frames: [{ texture: 'fallback-1.png', label: '1' }, { label: '9' }] });
        const none = play(undefined), partial = play('partial.esspritelib'), absent = play('absent.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(none).texture).toBe(7);
        expect(sprite(absent).texture).toBe(7);
        expect(sprite(partial).texture).toBe(301);
        // The second frame names a picture nobody has and has no texture: the sprite keeps what it was showing.
        anim.update(world, 0.1);
        expect(sprite(none).texture).toBe(7);
        expect(sprite(partial).texture).toBe(301);
    });

    it('holds a frame back while the library loads, and then draws it', () => {
        register({ category: 'Walk', frames: [{ label: '1' }] });
        loading.add('red.esspritelib');
        const e = play('red.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(e).texture).toBe(1);
        loading.delete('red.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(e).texture).toBe(101);
    });

    it("draws a frame at its picture's own size when the clip owns size, and at its authored size over that", () => {
        register({ category: 'Walk', frameSizing: 'frame', frames: [{ label: '1' }, { label: '2', size: { x: 11, y: 22 } }] });
        const red = play('red.esspritelib'), blue = play('blue.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(red).size).toEqual({ x: 40, y: 60 });
        expect(sprite(blue).size).toEqual({ x: 32, y: 64 });   // the left half of a 64 square, which the picture reports already cut
        anim.update(world, 0.1);
        expect(sprite(red).size).toEqual({ x: 11, y: 22 });
    });

    it('leaves the size of the entity alone when the clip does not own it', () => {
        register({ category: 'Walk', frames: [{ label: '1' }] });
        const e = play('red.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(e).size).toEqual({ x: 100, y: 100 });
    });

    it('shifts a frame by its offset in the units of its picture, so differently sized pictures shift by the same distance', () => {
        register({ category: 'Walk', pivot: { x: 0.5, y: 0 }, frames: [{ label: '1', offset: { x: 10, y: 0 } }] });
        const red = play('red.esspritelib'), blue = play('blue.esspritelib');
        anim.update(world, 0.001);
        expect(sprite(red).pivot.x).toBeCloseTo(0.5 - 10 / 40, 10);
        expect(sprite(blue).pivot.x).toBeCloseTo(0.5 - 10 / 32, 10);
        expect(sprite(red).pivot.y).toBeCloseTo(0, 10);
    });

    it('draws the same frame on the same picture again without making a new one', () => {
        register({ category: 'Walk', frames: [{ label: '1' }, { label: '2' }] });
        const e = play('red.esspritelib');
        for (let i = 0; i < 8; i++) anim.update(world, 0.1);
        expect(sprite(e).texture).toBe(101);
    });
});
