// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { TERRAIN_SHADER_TEMPLATE, TERRAIN_LAYERS_SHADER_TEMPLATE, TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE } from '../src/terrain/terrainShader';
import { PLANET_SHADER_TEMPLATE } from '../src/terrain/planetShader';
import { layerSurfaceGlsl, LAYER_SURFACE_GLSL, LAYER_SURFACE_WGSL } from '../src/terrain/layerSurfaceShader';
import { withWgslTwin } from '../src/shaders/wgsl/twin';
import { BRUSH_GLSL } from '../src/terrain/brushPreview';

// The vec4 / ivec4 names a GLSL piece declares or takes, and every place it indexes one by anything but a literal.
function dynamicVectorIndexes(glsl: string): string[] {
    const code = glsl.replace(/\/\/[^\n]*/g, '');
    const vectors = new Set([...code.matchAll(/\b(?:i|u|b)?vec4\s+(\w+)\b(?!\s*\()/g)].map((m) => m[1]!));
    for (const m of code.matchAll(/#pragma param (\w+) vec4\b/g)) vectors.add(m[1]!);
    // A name also declared as an array in another function (vec3 mask[4] beside the brush's vec4 mask) is read as the array.
    for (const m of code.matchAll(/\b(?:vec[234]|float|int)\s+(\w+)\[\d+\]/g)) vectors.delete(m[1]!);
    return [...code.matchAll(/\b(\w+)\[([^\]]+)\]/g)]
        .filter((m) => vectors.has(m[1]!) && !/^\d+$/.test(m[2]!.trim()))
        .map((m) => m[0]);
}

describe('the ground\'s layers are one piece of shader code', () => {
    it('keeps the stock terrain shortcut consistent with the four default textures and the layer cutoff', () => {
        const source = TERRAIN_SHADER_TEMPLATE.source;
        const branches = source.split('#ifdef ES_TERRAIN_WHITE_LAYERS').slice(1);
        expect(branches).toHaveLength(2);
        for (const [i, axis] of [...'xyzw'].entries()) {
            expect(source).toContain(`#pragma param u_layer${i} texture default(white)`);
            for (const branch of branches) {
                const [stock, textured] = branch.split('#endif')[0]!.split('#else');
                expect(stock).toContain(`w.${axis} > 1e-3`);
                expect(stock).not.toContain('tnRead(');
                expect(textured).toContain(`tnRead(u_layer${i},`);
            }
        }
    });

    it('lifts a vertex by its layers\' height in both languages, flat by default and only where Terrain Layers draws', () => {
        const layers = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        expect(layers).toContain('#pragma param u_layerDisplace float default(0)');
        const [glsl, wgsl] = layers.split('#pragma vertexoffset').slice(1).map(part => part.split('#pragma end')[0]!);
        for (const code of [glsl!, wgsl!]) {
            // The mip follows the vertex spacing, including the coarser footprint at a shared corner.
            expect(code).toMatch(/spacingTexels = spacing \*/);
            expect(code).toMatch(/log2\(spacingTexels \/ tile\)/);
            expect(code).toMatch(/footprintMorph = mix\(k, 1\.0, overviewWeight\);/);
            expect(code).toMatch(/u_patchCells \* exp2\(footprintMorph\)\) \* (mc\.)?u_layerDisplace \* n\.y \* n\.y/);
            // Read where the fragment reads it: the world's own place, in the layer's repeats, about its middle height.
            expect(code).toMatch(/uv = terrainAt \/ tile/);
            expect(code).toContain('u_groundNearX0');
            expect(code).toContain('u_groundNearZ1');
            expect(code).toMatch(/tnVertexLayerHeight\(uv, (?:regularUv|uv \+ phase), i, lod\) - 0\.5\) \* tile/);
            expect(code).toMatch(/tnVertexLayerDisplace\(terrainAt, 0, (mc\.)?u_tiles0\.x, spacingTexels\)/);
            expect(code).toMatch(/cornerOnPatch = corner\.xz - (?:mc\.)?u_terrainLayerFrame/);
            expect(code).toMatch(/layerAt = cornerOnPatch \+ at \* size/);
            expect(code).toMatch(/tnVertexDisplace\(layerAt,\s+paint\.a, paint\.b/);
        }
        // The four-layer Terrain shader has no layer heights to stand on.
        expect(TERRAIN_SHADER_TEMPLATE.source).not.toContain('tnVertexDisplace');
    });

    it('reads a layer where the eye\'s line meets its relief, in both languages, and flat by default', () => {
        expect(TERRAIN_LAYERS_SHADER_TEMPLATE.source).toContain('#pragma param u_layerRelief float default(0)');
        for (const code of [LAYER_SURFACE_GLSL, LAYER_SURFACE_WGSL]) {
            // The line leans as the ground faces it, not as the world's up does: a slope has its relief too.
            expect(code).toMatch(/\(toEye - N \* facing\)\.xz \/ max\(facing, 0\.35\) \* relief/);
            // Under hex tiling a step reads the one cell it stands in, turned and shifted as that cell is.
            expect(code.split('tnRelief(')[1]!.split('tnBend(')[0]).toMatch(/turn \* \(uv - lean \* next\) \+ shift/);
            expect(code.match(/u_maskLayers[^;]*turn \* \(uv - lean \* next\)/g)).toHaveLength(1);
            // A ray that enters on the crest intersects the surface before its first step.
            expect(code).toMatch(/over = 1\.0 - texture[^;]+\.b;\s*if \(over <= 0\.0\)\s*\{?\s*return uv;/);
            expect(code).toMatch(/tnRelief\(uv, (?:layer|i), gx, gy, false, lean\)/);
            expect(code).toMatch(/tnRelief\(uv, (?:layer|i), gx, gy, true, lean\)/);
            expect(code).toMatch(/tnPlain\(plainUV, (?:layer|i), gx, gy\)/);
            expect(code).toMatch(/tnHex\(hexUV, (?:layer|i), gx, gy, nearFar\.x\)/);
        }
        // A page is baked for every eye, and a planet's ground is not read this way: neither leans.
        const bake = TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE.source;
        expect(bake).toMatch(/tnGround\([^;]*, vec3\(0\.0\), 0\.0, 0\.0\);/);
        expect(PLANET_SHADER_TEMPLATE.source).toMatch(/tnLayers\([^;]*, vec3\(0\.0\), 0\.0, softness\);/);
        const planetTwin = withWgslTwin(PLANET_SHADER_TEMPLATE.source).split('#pragma fragment wgsl')[1];
        expect(planetTwin).toMatch(/tnLayers\([^;]*, vec3f\(0\.0\), 0\.0, softness\);/);
        const twin = withWgslTwin(TERRAIN_LAYERS_SHADER_TEMPLATE.source).split('#pragma fragment wgsl')[1]!;
        expect(twin).toContain('fn tnRelief(');
    });

    it('uses the parallel view direction for orthographic relief and fades subpixel offsets', () => {
        const source = withWgslTwin(TERRAIN_LAYERS_SHADER_TEMPLATE.source);
        for (const code of source.split('#pragma fragment wgsl')) {
            expect(code).toMatch(/viewDir\s*=\s*viewDirection\(P\)/);
            expect(code).toMatch(/pixelFootprintMajorAxis\(dpx, dpy\)/);
            expect(code).toMatch(/lean\s*\*=\s*smoothstep\(0\.5, 1\.5, pixels\)/);
            expect(code).toMatch(/cacheBlend\s*\*=\s*(?:\()?1\.0\s*-\s*smoothstep\(0\.25, 0\.5, pixels\)/);
            expect(code).toMatch(/tnGround\(local, N,[^;]*viewDir, orthoFootprint, groundEdgeSoftness\(overview\.z\)\)/);
        }
    });

    it('uses live layers when a baked page is magnified or minified, in both languages', () => {
        const code = withWgslTwin(TERRAIN_LAYERS_SHADER_TEMPLATE.source);
        expect(code).toContain('#pragma param u_surfaceSharp float default(0.7)');
        // Measure the page coordinates before branching and apply the threshold in either projection.
        expect(code).toContain('pageDx = dFdx(pageTexel), pageDy = dFdy(pageTexel)');
        expect(code).toContain('if (u_surfaceSharp > 0.0 && cacheBlend > 0.0)');
        expect(code).toContain('cacheBlend *= 1.0 - smoothstep(1.0, 2.0, major)');
        expect(code).toContain('requiredArea = u_surfaceSharp * max(major, 1e-8)');
        expect(code).toContain('cacheBlend *= smoothstep(requiredArea, requiredArea * 1.25, area)');
        const twin = code.split('#pragma fragment wgsl')[1]!;
        expect(twin).toContain('pixelFootprintMajorAxis(vec3f(pageDx, 0.0), vec3f(pageDy, 0.0))');
        expect(twin).toMatch(/cacheBlend\s*\*=\s*smoothstep\(requiredArea, requiredArea\s*\*\s*1\.25, area\)/);
        expect(twin).toMatch(/1\.0 - smoothstep\(1\.0, 2\.0, major\)/);
        expect(twin).toContain('dpdx(pageTexel)');
        expect(TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE.source).not.toContain('pixelFootprintMajorAxis');
    });

    it('projects the brush on the lit ground in both shader languages and leaves baked surface pages clean', () => {
        for (const shader of [TERRAIN_SHADER_TEMPLATE, TERRAIN_LAYERS_SHADER_TEMPLATE]) {
            const code = withWgslTwin(shader.source);
            expect(code).toContain('vec3 tnBrush(');
            expect(code).toContain('fn tnBrush(');
            expect(code).toMatch(/tnBrush\([^;]+\bP\.xz\)/);
            expect(code.split('#pragma fragment wgsl')[1]).toMatch(/tnBrush\([^;]+\bP\.xz\)/);
        }
        expect(TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE.source).not.toContain('u_sculptBrush');
    });

    it('Terrain Layers and Planet both draw their layers with it, in both languages', () => {
        for (const [source, layers] of [[TERRAIN_LAYERS_SHADER_TEMPLATE.source, layerSurfaceGlsl(8)],
            [TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE.source, layerSurfaceGlsl(8, true)],
            [PLANET_SHADER_TEMPLATE.source, layerSurfaceGlsl(4)]] as const) {
            expect(source).toContain(layers);
            expect(source).toContain('TnSurface layers = tnLayers(');
            // One copy of the code each: a layer read written a second time is a second place to change.
            expect(source.split('TnTap tnHex(').length).toBe(2);
            // Its own WGSL, or the one written from its GLSL as it compiles on WebGPU.
            const wgsl = withWgslTwin(source);
            expect(wgsl).toContain('let layers = tnLayers(');
            expect(wgsl.split('fn tnHex(').length).toBe(2);
        }
    });

    it('fades randomized tiles into plain tiles in terrain, planet and surface bakes', () => {
        for (const template of [TERRAIN_SHADER_TEMPLATE, TERRAIN_LAYERS_SHADER_TEMPLATE,
            PLANET_SHADER_TEMPLATE, TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE]) {
            const stages = withWgslTwin(template.source).split('#pragma fragment wgsl');
            expect(stages).toHaveLength(2);
            for (const code of stages) {
                expect(code).toContain('smoothstep(0.01, 0.15, strength)');
                expect(code).toMatch(/if \(+hexBlend < 1\.0\)+/);
                if (template !== TERRAIN_SHADER_TEMPLATE) {
                    expect(code).toContain('tnMix(plain, top, hexBlend)');
                    for (const channel of ['albedo', 'slope', 'mask']) {
                        expect(code).toContain(`mix(a.${channel}, b.${channel},`);
                    }
                }
            }
        }
    });

    it('never indexes a vector by a loop counter or a uniform in GLSL, which ANGLE D3D11 fails to compile', () => {
        // The check itself: a param and a local vector indexed by a variable are found, a literal index and an array are not.
        const probe = '#pragma param u_tiles0 vec4 default(4,4,4,4)\nvec4 paintA; ivec4 id; vec3 mask[4]; vec4 mask2;\n'
            + 'float a = u_tiles0[i] + paintA[i - 4] + paintA[2]; int b = id[k]; vec3 c = mask[k];';
        expect(dynamicVectorIndexes(probe)).toEqual(['u_tiles0[i]', 'paintA[i - 4]', 'id[k]']);
        for (const glsl of [LAYER_SURFACE_GLSL, BRUSH_GLSL, TERRAIN_LAYERS_SHADER_TEMPLATE.source.split('#pragma fragment wgsl')[0]!]) {
            expect(dynamicVectorIndexes(glsl)).toEqual([]);
        }
        expect(LAYER_SURFACE_GLSL).toContain('tnPick(wt, k)');
    });

    it('reads the four layers with the most say at a pixel, not all eight', () => {
        for (const code of [LAYER_SURFACE_GLSL, LAYER_SURFACE_WGSL]) {
            expect(code).not.toMatch(/array<vec3f, 8>|vec3 albedo\[8\]/);
            expect(code).toMatch(/array<vec3f, 4>|vec3 albedo\[4\]/);
            // A layer not painted here costs no noise.
            expect(code).toMatch(/if \(raw <= 0\.0\) (\{ )?continue;/);
        }
    });

    it('bounds skipped mask weights before fetching height and skips tiny colour and normal taps', () => {
        const generated = withWgslTwin(TERRAIN_LAYERS_SHADER_TEMPLATE.source).split('#pragma fragment wgsl')[1];
        for (const code of [LAYER_SURFACE_GLSL, LAYER_SURFACE_WGSL, generated]) {
            expect(code.replace(/[()]/g, '')).toContain('c1.mask * w.x + c2.mask * w.y + c3.mask * w.z');
            expect(code).toContain(String(1 / 65536));
            expect(code).toContain('0.193');
            expect(code).toMatch(/if \(+w\.x >= minWeight\)+\s*\{?\s*c1 = tnHexMask\(/);
            expect(code).toMatch(/if \(+significant\.x > 0\.0\)+\s*\{?\s*tnHexAccumulate\(c1,/);
        }
        expect(0.193 ** 7).toBeLessThan(1 / 65536);
    });

    it('reads all three hex masks in GLES while keeping the bounded path for WebGPU', () => {
        const fallback = LAYER_SURFACE_GLSL.match(/#ifdef GL_ES\n([\s\S]+?)#else/)?.[1];
        expect(fallback?.match(/= tnHexMask\(/g)).toHaveLength(3);
        expect(fallback).not.toContain('minWeight');
        const generated = withWgslTwin(TERRAIN_LAYERS_SHADER_TEMPLATE.source).split('#pragma fragment wgsl')[1]!;
        expect(generated).toMatch(/#else\s+let minWeight/);
        expect(LAYER_SURFACE_WGSL).not.toContain('GL_ES');
    });

    it('decodes a resident render page and its surface bake against the same stored height range', () => {
        const ground = TERRAIN_SHADER_TEMPLATE.source;
        const layers = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        const bake = TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE.source;
        const decoder = ground.match(/float tnRangeFloat[\s\S]+?float tnPageHeight[\s\S]+?\n\}/)![0];
        expect(decoder).toContain('uintBitsToFloat');
        expect(layers).toContain(decoder);
        expect(bake).toContain(decoder);
        expect(bake).toContain('tnPageHeight(texel, tnPageRange(u_bakeB.xy))');
        const wgsl = withWgslTwin(bake);
        expect(wgsl).toContain('bitcast<f32>');
        expect(wgsl).toContain('tnPageRange(mc.u_bakeB.xy)');
    });

    it('the Planet keeps its own look by default: no height blend, blend noise or hex tiling', () => {
        const source = PLANET_SHADER_TEMPLATE.source;
        expect(source).toContain('#pragma param u_heightBlend float default(0)');
        expect(source).toContain('#pragma param u_blendNoise float default(0)');
        expect(source).toContain('#pragma param u_antiTile float default(0)');
        expect(source).not.toContain('u_tiles vec4');
        const layers = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        expect(layers).toContain('#pragma param u_heightBlend float default(0.8)');
        expect(layers).toContain('#pragma param u_blendNoise float default(0.5)');
        expect(layers).toContain('#pragma param u_antiTile float default(0.6)');
    });

    it("the virtual texture's bake takes the ground material's params by their names, and never declares the atlas it draws into", () => {
        const bake = TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE.source;
        const lit = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        expect(bake).toContain('#pragma domain PostProcess');
        const params = (src: string): string[] => src.split(/\r?\n/).filter((l) => l.startsWith('#pragma param ')).map((l) => l.split(' ')[2]!);
        const theirs = new Set(params(lit));
        // Older authored layer materials bind their upper four weights separately; the bake accepts both layouts.
        for (const name of params(bake).filter((n) => !n.startsWith('u_bake') && n !== 'u_paintPages2')) expect(theirs.has(name)).toBe(true);
        expect(theirs.has('u_pairedPaint')).toBe(true);
        expect(theirs.has('u_paintPages2')).toBe(false);
        expect(params(bake)).toContain('u_paintPages2');
        // A texture drawn into and bound to be read in one pass is refused on WebGPU.
        expect(params(bake)).not.toContain('u_surfacePages');
        expect(params(lit)).toContain('u_surfacePages');
        expect(params(bake)).not.toContain('u_colorMap');
        expect(params(bake)).not.toContain('u_occlusionMap');
        // Both languages write the two halves of a page, and Terrain Layers reads them in both.
        expect(bake).toContain('tnOctEncode(g.N)');
        expect(lit.split('tnOctDecode(b.xy)').length).toBe(2);
        expect(withWgslTwin(lit).split('tnOctDecode(b.xy)').length).toBe(3);
    });

    it('checks baked tiling against the current perspective distance without shifting surface atlas UVs', () => {
        const source = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        const wgsl = withWgslTwin(source);
        for (const shader of [source, wgsl]) {
            expect(shader).toContain('surf.y += level');
            expect(shader).toMatch(/v_color\.w\s*-\s*pageInfo/);
            expect(shader).toContain('perspective == bakedPerspective');
            expect(shader).toMatch(/if\s*\(\s*baked\s*&&\s*perspective\s*\)/);
            expect(shader).toContain('tnCachedTilingWeight(bakedEye, eyeDistance)');
            expect(shader).toMatch(/texture(?:Lod|SampleLevel)\(u_surfacePages, [^\n]*surfaceUV/);
        }
    });

    it('applies the page handoff weight without changing the terrain edge or atlas address', () => {
        const source = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        for (const shader of [source, withWgslTwin(source)]) {
            expect(shader).toMatch(/edges[^=]*= (?:uint|u32)\(round\(edgeInfo\)\)/);
            expect(shader).toMatch(/surf\.x \+= round\(\(edgeInfo - (?:float|f32)\(edges\)\)/);
            expect(shader).toMatch(/v_color\.z - fadeStepsLeft/);
            expect(shader).toMatch(/cacheBlend[^=]*= readyBlend \* \(1\.0 - overview\.z\)/);
        }
    });

    it('reads the paint weights only on the live layers path', () => {
        const source = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        const fragment = source.split('#pragma fragment\n')[1]!;
        const wgsl = withWgslTwin(source).split('#pragma fragment wgsl')[1]!;
        for (const code of [fragment, wgsl]) {
            const [helpers, main] = code.split(/(?:void main|fn es_main)\(/);
            const [cached, live] = main!.split(/if\s*\(\s*\(?\s*!baked\s*\)?\s*\|\|\s*\(?\s*cacheBlend\s*<\s*1\.0\s*\)?\s*\)\s*\{/);
            expect(cached).toMatch(/g\.ao = b\.z;/);
            expect(cached).not.toMatch(/tnLayerPaint\(|tnReadLayerPaint\(|texture\w*\(\s*u_paintPages\b/);
            expect(live).toMatch(/tnLayerPaint\([^;]*overview\)/);
            expect(helpers!.match(/texture\w*\(\s*u_paintPages\b/g)).toHaveLength(2);
            expect(helpers).toContain('tnReadLayerPaint(overview.xy)');
            expect(helpers).toMatch(/mix\(detail\.a, coarse\.a, overview\.z\)/);
            expect(helpers).toMatch(/mix\(detail\.b, coarse\.b, overview\.z\)/);
        }
    });
});
