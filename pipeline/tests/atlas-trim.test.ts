// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Which images an atlas may pack without their empty borders: only one every shipped use of which is known to draw a cut
 *        image where the whole one stood.
 */
import { describe, expect, it } from 'vitest';
import { textureTrimmable, type TrimTexture, type TrimUser } from '../src/assets/atlasTrim';

const UUID = '92f1ab5f-28f4-4b95-bb82-7182fdb33494';
const texture: TrimTexture = { uuid: UUID, path: 'assets/hero/run_0.png' };
const ref = `@uuid:${UUID}`;

const scene = (components: unknown[], type = 'scene', path = 'assets/main.esscene'): TrimUser =>
    ({ path, type, text: JSON.stringify({ entities: [{ id: 1, components }] }) });
const clip = (frames: unknown[], path = 'assets/hero/run.esanim', type = 'animclip'): TrimUser =>
    ({ path, type, text: JSON.stringify({ version: '1.0', type: 'animation-clip', fps: 12, frames }) });

describe('textureTrimmable', () => {
    it('cuts an image a Sprite draws whole', () => {
        expect(textureTrimmable(texture, [scene([{ type: 'Sprite', data: { texture: ref, size: { x: 64, y: 64 } } }])])).toBe(true);
        expect(textureTrimmable(texture, [scene([{ type: 'Sprite', data: {
            texture: ref, uvOffset: { x: 0, y: 0 }, uvScale: { x: 1, y: 1 }, tileSize: { x: 0, y: 0 }, drawMode: 0,
        } }], 'prefab', 'assets/hero.esprefab')])).toBe(true);
    });

    it('cuts an image that is a whole frame of a sprite animation, however the clip names it', () => {
        for (const name of [ref, 'assets/hero/run_0.png', 'run_0.png', './run_0.png']) {
            expect(textureTrimmable(texture, [clip([{ texture: name }, { texture: 'other.png' }])]), name).toBe(true);
        }
        expect(textureTrimmable(texture, [clip([{ texture: ref }], 'assets/hero/run.esanim', 'animation')])).toBe(true);
    });

    it('keeps whole an image a Sprite draws part of, tiles or slices', () => {
        const kept = [
            { texture: ref, uvScale: { x: 0.5, y: 1 } },
            { texture: ref, uvOffset: { x: 0.25, y: 0 } },
            { texture: ref, tileSize: { x: 16, y: 16 } },
            { texture: ref, drawMode: 2 },
            { texture: ref, imageScale: { x: 0.5, y: 0.5 } },
        ];
        for (const data of kept) expect(textureTrimmable(texture, [scene([{ type: 'Sprite', data }])]), JSON.stringify(data)).toBe(false);
    });

    it('keeps whole an image anything but a Sprite draws', () => {
        expect(textureTrimmable(texture, [scene([{ type: 'Image', data: { texture: ref } }])])).toBe(false);
        expect(textureTrimmable(texture, [scene([
            { type: 'Sprite', data: { texture: ref } },
            { type: 'ParticleEmitter', data: { texture: ref } },
        ])])).toBe(false);
        // One document drawing it whole does not speak for another.
        expect(textureTrimmable(texture, [
            scene([{ type: 'Sprite', data: { texture: ref } }]),
            scene([{ type: 'Image', data: { texture: ref } }], 'prefab', 'assets/hud.esprefab'),
        ])).toBe(false);
        expect(textureTrimmable(texture, [{ path: 'assets/a.esmaterial', type: 'material', text: JSON.stringify({ textures: { u_main: ref } }) }])).toBe(false);
    });

    it('keeps whole a frame that is a window into a sheet', () => {
        expect(textureTrimmable(texture, [clip([{ texture: ref, atlasFrame: { x: 0, y: 0, width: 32, height: 32 } }])])).toBe(false);
        expect(textureTrimmable(texture, [clip([{ texture: ref, cell: 3 }])])).toBe(false);
    });

    it('keeps whole an image nothing shipped names, one a script finds by a label, and one that cannot be read', () => {
        expect(textureTrimmable(texture, [])).toBe(false);
        const user = scene([{ type: 'Sprite', data: { texture: ref } }]);
        expect(textureTrimmable({ ...texture, labels: ['enemy'] }, [user])).toBe(false);
        expect(textureTrimmable(texture, [{ ...user, text: null }])).toBe(false);
        expect(textureTrimmable(texture, [{ ...user, text: '{' }])).toBe(false);
        // A document that depends on it without a use this reads.
        expect(textureTrimmable(texture, [scene([{ type: 'Sprite', data: { texture: 'other.png' } }])])).toBe(false);
    });

    it('keeps whole a nine-sliced image and one told to stay whole, whatever its wrap mode', () => {
        const user = scene([{ type: 'Sprite', data: { texture: ref } }]);
        // An image repeats unless told otherwise; drawn whole and once, that changes nothing.
        expect(textureTrimmable({ ...texture, importer: { wrapMode: 'repeat' } }, [user])).toBe(true);
        expect(textureTrimmable({ ...texture, importer: { sliceBorder: { left: 4, right: 0, top: 0, bottom: 0 } } }, [user])).toBe(false);
        expect(textureTrimmable({ ...texture, importer: { trim: false } }, [user])).toBe(false);
        expect(textureTrimmable({ ...texture, importer: { wrapMode: 'clamp', sliceBorder: { left: 0, right: 0, top: 0, bottom: 0 } } }, [user])).toBe(true);
    });
});
