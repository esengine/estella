// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { MODEL } from '../src/render/builtinShaders';
import { deriveGroundBlend, deriveTreeGround } from '../src/render/groundBlendShader';
import { deriveTree } from '../src/render/treeShader';
import { deriveVoxelGround } from '../src/voxel/voxelShader';
import { hasWgslTwin } from '../src/render/modelDetail';

/** MODEL as a package that draws only through WebGL ships it: its WGSL sections cut (pipeline/src/bundle/glOnlyShaders.ts). */
const glOnly = (s: string) => s.replace(/^[ \t]*#pragma (?:vertex|fragment|vertexoffset) wgsl[^\n]*\n[\s\S]*?^[ \t]*#pragma end[^\n]*\n?/gm, '');

describe('shaders made from Model, in a package with no WGSL', () => {
    it('are made from its GLSL alone, which is the same GLSL the full source makes', () => {
        const model = glOnly(MODEL);
        expect(hasWgslTwin(model)).toBe(false);
        for (const derive of [deriveGroundBlend, deriveVoxelGround]) {
            const gl = derive(model);
            expect(hasWgslTwin(gl)).toBe(false);
            expect(gl).toBe(glOnly(derive(MODEL)));
        }
    });
});

describe('Ground Blend', () => {
    const textures = (s: string) => [...s.matchAll(/^#pragma param (\w+) texture\b/gm)].map((m) => m[1]);

    it('keeps the repeating detail a rock is grained by, and gives up the emission map for it: a Lit mesh shader has eight textures', () => {
        const source = deriveGroundBlend(MODEL);
        const own = textures(source);
        expect(own).toContain('u_detailMap');
        expect(own).not.toContain('u_emissiveMap');
        expect(source).not.toMatch(/texture\(u_emissiveMap/);
        expect(own.length).toBeLessThanOrEqual(8);
        // Its colour still glows: the emission is u_emissive alone.
        expect(source).toMatch(/vec3 emission = u_emissive\.rgb;/);
    });
});

describe('Tree Ground', () => {
    const textures = (s: string) => [...s.matchAll(/^#pragma param (\w+) texture\b/gm)].map((m) => m[1]);

    it('is the Tree with the fade: its wind and every one of its textures, and the scene\'s copy and depth beside them', () => {
        const tree = deriveTree(MODEL);
        const source = deriveTreeGround(tree);
        expect(source).toMatch(/#pragma shader "Tree Ground"/);
        expect(source).toContain('void esMaterialVertex(');
        const own = textures(source);
        for (const t of textures(tree)) expect(own).toContain(t);
        expect(own).toContain('u_sceneDepthMap');
        expect(own.length).toBeLessThanOrEqual(8);
        // A leaf stays a cut-out, its coverage sharpened as Tree sharpens it.
        expect(source).toMatch(/texture\(u_textures\[0\], uv, cutoutMipBias\(u_alphaCutoff\)\)/);
        // No transmission param: the engine reads that as always wanting the copy, so only a material that asks for the fade has it.
        expect(source).not.toMatch(/#pragma param u_transmission/);
    });
});
