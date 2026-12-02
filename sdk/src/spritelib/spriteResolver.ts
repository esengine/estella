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
 *          is, and says so once. Do not put it on a sprite that a `SpriteAnimator` plays: the two would each write the texture; a clip that
 *          should wear a library's look names the picture of its sheet instead (see `sheet.picture` of an `.esanim`).
 */
import type { App } from '../app/app';
import type { Entity } from '../types';
import { defineComponent, Sprite } from '../ecs/component';
import { defineSystem, Schedule } from '../ecs/system';
import { log } from '../util/logger';
import { releaseSpriteLibraries, spriteLibraryPicture } from './libraryPictures';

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
        category: { enumSource: 'spriteLibraryCategories', tooltip: "The category in the library, such as Outfit or Head. It must match the library's own spelling." },
        label: { enumSource: 'spriteLibraryLabels', tooltip: "The label in the category, such as Red or Happy. Changing it changes the sprite's picture." },
    },
});

/** Keeps every `SpriteResolver`'s sprite showing the picture its names say. Called once by the animation plugin. */
export function installSpriteResolver(app: App): () => void {
    /** What each sprite was last given, so the same names are not looked up again. */
    const applied = new Map<Entity, string>();
    const warned = new Set<string>();
    const world = app.world;

    app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
        for (const e of world.getEntitiesWithComponents([SpriteResolver, Sprite])) {
            const entity = e as Entity;
            const data = world.get(entity, SpriteResolver) as SpriteResolverData;
            if (!data.enabled || !data.library || !data.category || !data.label) continue;
            const key = `${data.library}|${data.category}|${data.label}`;
            if (applied.get(entity) === key) continue;
            const picture = spriteLibraryPicture(app, data.library, data.category, data.label);
            if (picture === undefined) continue;           // the library is still loading: asked again next frame
            applied.set(entity, key);
            if (picture === null) {
                if (!warned.has(key)) {
                    warned.add(key);
                    log.warn('spriteLibrary', `${data.library} has no picture for label "${data.label}" in category "${data.category}"`);
                }
                continue;
            }
            world.update(entity, Sprite, sprite => {
                sprite.texture = picture.texture;
                sprite.uvOffset = picture.uvOffset ? { ...picture.uvOffset } : { x: 0, y: 0 };
                sprite.uvScale = picture.uvScale ? { ...picture.uvScale } : { x: 1, y: 1 };
            });
        }
        for (const entity of [...applied.keys()]) if (!world.valid(entity)) applied.delete(entity);
    }, { name: 'SpriteResolverSystem' }));

    return () => { applied.clear(); releaseSpriteLibraries(app); };
}
