// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spriteResolver.ts
 * @brief   Draws a sprite with the picture a sprite library names for a category and a label.
 *
 * @details `SpriteResolver` goes on an entity with a `Sprite`. It names a library, a category and a label, and the sprite is given that
 *          label's texture (and the rectangle of it, for a picture cut from a sheet). Change the label and the picture changes; give the
 *          entity another library with the same names and the same character wears another look.
 *
 *          The resolver owns the sprite's texture and uv while it names a picture it can find. A name it cannot find leaves the sprite as it
 *          is, and says so once. Do not put it on a sprite that a `SpriteAnimator` plays: the two would each write the texture.
 */
import type { App } from '../app/app';
import type { Entity } from '../types';
import { defineComponent, Sprite } from '../ecs/component';
import { defineSystem, Schedule } from '../ecs/system';
import { Assets } from '../asset/AssetPlugin';
import type { AssetLease } from '../asset/AssetLease';
import type { TextureResult } from '../asset/AssetLoader';
import { log } from '../util/logger';
import { parseSpriteLibrary, spriteLibraryLabel, type SpriteLibraryData } from './spriteLibrary';

/** The fields of the `SpriteResolver` component. @experimental */
export interface SpriteResolverData {
    /** The sprite library (`.esspritelib`) the pictures come from. */
    library: string;
    category: string;
    label: string;
    enabled: boolean;
}

/**
 * Gives the sprite of the same entity the picture a sprite library names for a category and a label.
 *
 * @experimental
 */
export const SpriteResolver = defineComponent<SpriteResolverData>('SpriteResolver', { library: '', category: '', label: '', enabled: true }, {
    assetFields: [{ field: 'library', type: 'sprite-library' }],
    fields: {
        library: { tooltip: 'The sprite library this draws from. Another library with the same categories and labels is another look.' },
        category: { tooltip: "The category in the library, such as Outfit or Head. It must match the library's own spelling." },
        label: { tooltip: "The label in the category, such as Red or Happy. Changing it changes the sprite's picture." },
    },
});

interface Held {
    /** What the sprite was last given, so the same names are not looked up again. */
    key: string;
    lease: AssetLease<TextureResult> | null;
}

/** Libraries are files: each is read once per app, and a file that is no library answers null for good. */
const libraries = new WeakMap<App, Map<string, Promise<SpriteLibraryData | null>>>();

/** Load a sprite library by reference, once. @experimental */
export function loadSpriteLibrary(app: App, ref: string): Promise<SpriteLibraryData | null> {
    let byRef = libraries.get(app);
    if (!byRef) libraries.set(app, byRef = new Map());
    let pending = byRef.get(ref);
    if (!pending) {
        const assets = app.hasResource(Assets) ? app.getResource(Assets) : null;
        pending = (async () => {
            if (!assets) return null;
            try {
                return parseSpriteLibrary(JSON.parse(await assets.fetchText(ref)));
            } catch (error) {
                log.warn('spriteLibrary', `sprite library ${ref} cannot be read: ${String(error)}`);
                return null;
            }
        })();
        byRef.set(ref, pending);
    }
    return pending;
}

/** Keeps every `SpriteResolver`'s sprite showing the picture its names say. Called once by the animation plugin. */
export function installSpriteResolver(app: App): () => void {
    const held = new Map<Entity, Held>();
    const warned = new Set<string>();
    const world = app.world;

    // The texture is held for as long as the entity lives, switched off or not: the sprite keeps what it was last given.
    const drop = (entity: Entity): void => {
        held.get(entity)?.lease?.release();
        held.delete(entity);
    };

    const apply = async (entity: Entity, data: SpriteResolverData, key: string): Promise<void> => {
        const library = await loadSpriteLibrary(app, data.library);
        // The names moved on while the library was loading, or the entity went: this answer is for a question nobody is asking.
        if (held.get(entity)?.key !== key || !world.valid(entity)) return;
        const found = library && spriteLibraryLabel(library, data.category, data.label);
        if (!found) {
            if (library && !warned.has(key)) {
                warned.add(key);
                log.warn('spriteLibrary', `${data.library} has no label "${data.label}" in category "${data.category}"`);
            }
            return;
        }
        const assets = app.hasResource(Assets) ? app.getResource(Assets) : null;
        if (!assets) return;
        let lease: AssetLease<TextureResult>;
        try {
            lease = await assets.acquireTexture(found.texture);
        } catch (error) {
            if (!warned.has(found.texture)) {
                warned.add(found.texture);
                log.warn('spriteLibrary', `the texture ${found.texture} of ${data.library} cannot be loaded: ${String(error)}`);
            }
            return;
        }
        const now = held.get(entity);
        if (now?.key !== key || !world.valid(entity) || !world.has(entity, Sprite)) { lease.release(); return; }
        now.lease?.release();
        now.lease = lease;
        world.update(entity, Sprite, sprite => {
            sprite.texture = lease.value.handle;
            sprite.uvOffset = found.uvOffset && found.uvScale ? { ...found.uvOffset } : { x: 0, y: 0 };
            sprite.uvScale = found.uvOffset && found.uvScale ? { ...found.uvScale } : { x: 1, y: 1 };
        });
    };

    app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
        for (const e of world.getEntitiesWithComponents([SpriteResolver, Sprite])) {
            const entity = e as Entity;
            const data = world.get(entity, SpriteResolver) as SpriteResolverData;
            if (!data.enabled || !data.library || !data.category || !data.label) continue;
            const key = `${data.library}|${data.category}|${data.label}`;
            const known = held.get(entity);
            if (known?.key === key) continue;
            held.set(entity, { key, lease: known?.lease ?? null });
            void apply(entity, data, key);
        }
        // An entity that is gone lets go of its texture. Noticed here, not by a despawn callback of its own: the animation plugin that
        // installs this is held to one despawn subscription an app.
        for (const entity of [...held.keys()]) if (!world.valid(entity)) drop(entity);
    }, { name: 'SpriteResolverSystem' }));

    return () => { for (const entity of [...held.keys()]) drop(entity); };
}
