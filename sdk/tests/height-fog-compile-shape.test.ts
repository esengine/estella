// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { atmosphereEffects } from '../src/postprocess/sources/atmosphere';
import { Material } from '../src/render/material';

// D3D's compiler (ANGLE on Windows) inlines every call: with the fog march written out at three call sites, and a
// `continue` in its planet-shadow loop, the composite took a minute or more to link and fogged nothing meanwhile.
it('writes the height-fog march once and without a continue in its planet-shadow loop', () => {
    const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(1 as never);
    try {
        for (const flatOnly of [false, true]) {
            compile.mockClear();
            atmosphereEffects.createHeightFog(flatOnly);
            const source = compile.mock.calls[0][0] as string;
            const main = source.slice(source.indexOf('void main()'));
            expect(main.match(/fogLayer\(/g)).toHaveLength(1);
        }
        compile.mockClear();
        atmosphereEffects.createHeightFog(false);
        const source = compile.mock.calls[0][0] as string;
        const parts = source.slice(source.indexOf('for (int part = 0; part < parts; ++part)'));
        expect(parts.slice(0, parts.indexOf('stepOpacity = nearOpacity + farOpacity;'))).not.toContain('continue');
    } finally {
        compile.mockRestore();
    }
});
