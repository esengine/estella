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
