// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The claim: a planet's sea over a shallow bottom takes the colour the planet gives it, and a planet that gives none
 * (alpha 0, the default) is drawn as before, its shallows worked out from the sea colour.
 */
import { describe, it, expect } from 'vitest';
import { Planet } from '../src/terrain/planetPlugin';
import { PLANET_SEA_SHADER_TEMPLATE } from '../src/terrain/planetSea';

const source = (): string => {
    const t = PLANET_SEA_SHADER_TEMPLATE as unknown as { source?: string; src?: string } | string;
    const text = typeof t === 'string' ? t : (t.source ?? t.src ?? JSON.stringify(t));
    return text;
};

describe('the colour of a planet sea over a shallow bottom', () => {
    it('is a field of the planet that by default asks for the worked-out colour', () => {
        const d = Planet.create();
        expect(d.seaShallowColor.a).toBe(0);
    });

    it('is a parameter of the sea shader, used only when its alpha says it is given', () => {
        const text = source();
        expect(text).toContain('#pragma param u_seaShallowColor color');
        expect(text).toMatch(/u_seaShallowColor\.a > 0\.5 \? u_seaShallowColor\.rgb : mix\(u_seaColor\.rgb,/);
    });
});
