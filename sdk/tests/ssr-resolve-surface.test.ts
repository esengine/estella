// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { lightingEffects } from '../src/postprocess/sources/lighting';
import { Material } from '../src/render/material';

it('keeps SSR resolve samples tied to the surface that supplied each ray', () => {
    const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(1 as never);
    try {
        lightingEffects.createSsrResolve();
        const fragment = compile.mock.calls[0][0];
        const resolve = fragment.slice(fragment.lastIndexOf('void main()'));
        expect(resolve).toContain('ssrSurface(c, size, surface)');
        expect(resolve).toContain('float rough = surface.rough;');
        expect(resolve).not.toMatch(/texture\s*\(u_texture/);
        expect(fragment).toContain('screenTexel(uvOfTexel(at, traceSize), depthSize)');
        expect(fragment).toContain('neighbour.water != centre.water');
        expect(fragment).toContain('separation > 3.0 * plane');
    } finally {
        compile.mockRestore();
    }
});
