// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    modeling-hand-properties.test.ts
 * @brief   A model baked again keeps what was set on its material by hand and the bake does not write.
 */
import { describe, expect, it } from 'vitest';
import { withHandProperties } from '../src/modeling';

const baked = { version: '1.0', type: 'material', shader: 'builtin:tree', properties: { u_alphaCutoff: 0.35, u_roughness: 1, u_normalMap: 'leaves_normal.png' } };
const text = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;

describe('a material baked again', () => {
    it('keeps a property set by hand that the bake does not write: a fade near the camera, a tint', () => {
        const before = text({ ...baked, properties: { ...baked.properties, u_nearFade: 300, u_tint: { r: 0.82, g: 0.8, b: 0.84, a: 1 } } });
        expect(withHandProperties(baked, before).properties).toEqual({ ...baked.properties, u_nearFade: 300, u_tint: { r: 0.82, g: 0.8, b: 0.84, a: 1 } });
    });

    it('takes what the bake writes from the bake: the model is where those are changed for good', () => {
        const before = text({ ...baked, properties: { ...baked.properties, u_roughness: 0.4 } });
        expect(withHandProperties(baked, before).properties.u_roughness).toBe(1);
    });

    it('keeps nothing of a material made for another shader, which may not have it', () => {
        const before = text({ ...baked, shader: 'builtin:model', properties: { u_nearFade: 300 } });
        expect(withHandProperties(baked, before)).toBe(baked);
    });

    it('keeps a Model material\'s hand-set properties when the model is given a fade into the ground, and not the other way', () => {
        const model = { version: '1.0', type: 'material', shader: 'builtin:model', properties: { u_roughness: 1, u_tint: { r: 0.9, g: 0.8, b: 0.8, a: 1 } } };
        const faded = { ...model, shader: 'builtin:ground-blend', properties: { u_roughness: 1, u_blendDistance: 60 } };
        expect(withHandProperties(faded, text(model)).properties).toEqual({ u_roughness: 1, u_blendDistance: 60, u_tint: { r: 0.9, g: 0.8, b: 0.8, a: 1 } });
        // Back to Model: the fade's own properties would mean nothing there.
        expect(withHandProperties(model, text({ ...faded, properties: { ...faded.properties, u_layer2Tile: 80 } }))).toBe(model);
    });

    it('is the bake as it is with no file before it, or one that is not a material', () => {
        expect(withHandProperties(baked, null)).toBe(baked);
        expect(withHandProperties(baked, 'not json')).toBe(baked);
    });
});
