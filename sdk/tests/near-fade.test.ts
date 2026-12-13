// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { FOLIAGE_SHADER_TEMPLATE } from '../src/foliage/foliageShader';
import { MODEL } from '../src/render/builtinShaders';

// A surface that thins out close to the eye leaves pixels out in its colour pass, and the scene's depth prepass (the engine's Mesh
// program, ES_NEAR_FADE) has to leave out the very same ones: a pixel the prepass kept and the colour pass dropped is a hole that
// shows whatever was there before the frame. The two are written apart, so the rule is held to one text here.
const MESH = readFileSync(join(__dirname, '..', '..', 'src', 'esengine', 'data', 'shaders', 'mesh.esshader'), 'utf8');

const KEEP = 'smoothstep(u_nearFade * 0.4, u_nearFade, 1.0 / gl_FragCoord.w)';
const PATTERN = 'fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) >= keep';
const WGSL_KEEP = 'smoothstep(mc.u_nearFade * 0.4, mc.u_nearFade, 1.0 / pos.w)';
const WGSL_PATTERN = 'fract(52.9829189 * fract(dot(floor(pos.xy), vec2f(0.06711056, 0.00583715)))) >= keep';

describe('near fade', () => {
    it.each([['Foliage', FOLIAGE_SHADER_TEMPLATE.source], ['Model', MODEL]])('%s declares it, off by default, and fades by the depth prepass\'s rule', (_name, source) => {
        expect(source).toMatch(/#pragma param u_nearFade float default\(0\)[^\n]*unit\(length\)/);
        expect(source).toContain('#pragma feature ES_NEAR_FADE');
        expect(source).toContain('u_nearFade > 0.0 && u_camera.w > 0.5');
        expect(source).toContain(KEEP);
        expect(source).toContain(PATTERN);
    });

    it('the Mesh depth program has the same rule in both languages, and never in a shadow map', () => {
        expect(MESH).toContain('#pragma feature ES_NEAR_FADE');
        expect(MESH).toContain('if (u_nearFade <= 0.0 || u_camera.w <= 0.5) return false;');
        expect(MESH).toContain(KEEP);
        expect(MESH).toContain(PATTERN);
        expect(MESH).toContain('if (mc.u_nearFade <= 0.0 || frame.camera.w <= 0.5) { return false; }');
        expect(MESH).toContain(WGSL_KEEP);
        expect(MESH).toContain(WGSL_PATTERN);
        expect(MESH.match(/#if defined\(ES_NEAR_FADE\) && !defined\(SHADOW_DEPTH\)/g)?.length).toBe(4);
    });
});
