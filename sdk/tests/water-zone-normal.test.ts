// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the zone surface\'s ripple normal', () => {
    const shader = readFileSync(path.resolve(__dirname, '../src/water/waterShader.ts'), 'utf8');
    const from = shader.indexOf('lipOver = 1.0 - smoothstep');
    const zone = shader.slice(from, shader.indexOf('#endif', from));

    it('takes no frame from screen derivatives, which is one answer a triangle on lifted water', () => {
        expect(from).toBeGreaterThan(0);
        expect(zone).toContain('vec3 lying = normalize(vec3(-slope.x, 1.0, -slope.y))');
        expect(zone.replace(/\/\/.*$/gm, '')).not.toMatch(/perturbNormal|dFd[xy]|fwidth/);
    });
});
