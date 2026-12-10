// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  pageBake.ts
 * @brief A heightfield ground's pages drawn on the GPU: the heights, slopes and paint of a node, sampled from the field by a shader
 *        straight into the page atlases (pages.ts), where the CPU sampled them one at a time and uploaded the bytes.
 *
 * @details The field is one texture (its heights in 24 bits of red, green and blue; how much of the grass the rain took, in alpha) and the
 *          splatmaps two more. The Terrain Page Bake shader reads them texel by texel and does what `makePage` does: the height at each
 *          of a page's samples, flat or curved between the field's samples; the slope across the same terrain-space radius at
 *          every level; and the paint, from the splatmaps or by height and slope, through the
 *          ground's layers. The pages a frame asks for are drawn a row of the atlas at a time (Renderer.bakeMaterial): one draw into
 *          the heights atlas, one into the paint atlas and one for the second paint, over the slots of that row from the first asked
 *          for to the last. What each page is (its place on its level's grid, its level and any staging slot) is in a
 *          small texture a slot wide, and a texel finds its page by where it is drawn; a slot nothing asked for is left as it was.
 *          What a page costs the main thread is then a few bytes written, where a draw of its own was a tenth of a millisecond.
 *
 *          A sample's place is its whole-number index on the level's grid times the level's step, so the sample two neighbouring pages
 *          share is worked out from the same numbers in both and comes out the same to the bit: the ground has no skirts, and pages
 *          that disagreed at their shared edge by one step of height would open a crack. A page made here and one made by `makePage`
 *          can disagree by that step (single precision here, double there), so a ground is made by one of them at a time.
 *
 *          What is laid over the ground (a plot levelled, a bed cut) is code, which no shader runs. The samples a modifier can reach
 *          are worked out on the CPU, those alone, and handed to the draw in a staging texture (`pageOverride`); the shader takes a
 *          height or slope from there when present and from the field otherwise. Every page sharing a sample gets the same
 *          height and slope, including when a modifier changes the ground within the slope's radius.
 *
 *          The box of a page (its least and most height) is not read back: it comes from the field's own least and most over blocks
 *          of samples, which holds the curved ground too, as that never stands above or below the samples about it.
 */
import type { App } from '../app/app';
import { makeBuiltinShaderTemplate } from '../render/builtinShaders';
import { Material, type MaterialHandle } from '../render/material';
import { Renderer, type RenderTargetHandle } from '../render/renderer';
import { createTextureFromPixels, updateTextureSubregion } from '../runtime/runtimeAssets';
import { getResourceManager, provideTextureContent, withdrawTextureContent } from '../wasm/resourceManager';
import { TextureContent } from '../wasm';
import type { Heightfield } from './heightfield';
import type { TerrainPaintTarget } from './paintLayers';
import { PAGE_SIDE, pageSampleStep } from './pages';
import { encodeGroundNormalAxis, GROUND_NORMAL_ENCODE_GLSL } from './groundNormal';
import { FieldSource, type ModifiedSource, type Splat } from './source';

/** Staging slots, each two page images tall, for many pages on their way at once. */
const PAGE_STAGE_COLUMNS = 16;
const PAGE_STAGE_ROWS = 8;

/** What a draw of the Terrain Page Bake shader writes (u_pageOut.x). */
const OUT_HEIGHTS = 0, OUT_PAINT = 1, OUT_PAINT2 = 2, OUT_RANGE = 3;

// u_bakeA: how far down its atlas the draw is (the second paint under the first), and the step between samples at level 0.
// u_bakeB: what the heights are encoded from and over, in z and w. Each page's own numbers are in u_pageParams (PageBaker.bakePages).
// A draw of the range row (u_pageOut.x = 3) is given the bytes of a page's range instead, each over 255.
const TERRAIN_PAGE_BAKE = `#pragma shader "Terrain Page Bake"
#pragma version 300 es
#pragma domain PostProcess
// The ground is curved between its samples (Smooth); and the draw is of the paint, not of the heights. Programs of their own: the
// curve is most of what a driver has to compile, and a ground that is flat between samples never asks for it.
#pragma feature PAGE_CURVED
#pragma feature PAGE_PAINT
#pragma param u_field texture default(black) texel(data)
#pragma param u_splatA texture default(black) texel(data)
#pragma param u_splatB texture default(black) texel(data)
// The samples modifiers own: one image of heights and one of normals per slot, with a presence bit in each.
#pragma param u_override texture default(black) texel(data)
// Three texels a slot of the atlas: the page drawn there, and whether one is asked for.
#pragma param u_pageParams texture default(black) texel(data)
// The field's dimensions in samples, and the terrain-space slope radius on each axis.
#pragma param u_fieldSize vec4 default(2,2,0,0)
#pragma param u_splatSize vec4 default(1,1,1,1)
// The ground's low corner on x and z, and its size.
#pragma param u_ground vec4 default(-0.5,-0.5,1,1)
// The height at the field's 0 and what its 0 to 1 spans; a spare; whether the rain's wear is laid.
#pragma param u_heights vec4 default(0,1,0,0)
// How steep rock begins, how high dirt and snow do; then what is drawn (0 heights, 1 paint, 2 the second paint, 3 the range row).
#pragma param u_paintRule vec4 default(0.5,0.3,0.8,0)
#pragma param u_pageOut vec4 default(0,0,0,0)
// Which splatmaps there are (a, b), whether the ground has a layout of layers, and the layout's background layer.
#pragma param u_paintMode vec4 default(0,0,0,0)
// The layout: which stored channels seed the height-and-slope paint; the stored channel each layer's weight is read from (-1 none);
// and the overlays in order, each a stored channel (-1 none) and the layer it covers.
#pragma param u_seedMask vec4 default(1,1,1,1)
#pragma param u_weightSlotA vec4 default(-1,-1,-1,-1)
#pragma param u_weightSlotB vec4 default(-1,-1,-1,-1)
#pragma param u_alphaSlotA vec4 default(-1,-1,-1,-1)
#pragma param u_alphaSlotB vec4 default(-1,-1,-1,-1)
#pragma param u_alphaLayerA vec4 default(0,0,0,0)
#pragma param u_alphaLayerB vec4 default(0,0,0,0)
#pragma param u_bakeA vec4 default(0,0,1,0)
#pragma param u_bakeB vec4 default(129,129,0,1)

#pragma fragment
precision highp float;
precision highp int;
// The field's bytes are read whole: a sampler of less precision may round them.
precision highp sampler2D;

out vec4 fragColor;

${GROUND_NORMAL_ENCODE_GLSL}
float pbRound(float x) { return floor(x + 0.5); }

float pbSmooth(float a, float b, float x) {
    float d = b - a;
    float t = clamp((x - a) / (d == 0.0 ? 0.000001 : d), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

// A field sample, 0 to 1: three bytes of height.
float pbField(int x, int y) {
    vec3 b = floor(texelFetch(u_field, ivec2(x, y), 0).rgb * 255.0 + 0.5);
    return (b.r * 65536.0 + b.g * 256.0 + b.b) / 16777215.0;
}

float pbFlat(vec2 f) {
    int w = int(u_fieldSize.x), h = int(u_fieldSize.y);
    int x0 = min(int(floor(f.x)), w - 2), y0 = min(int(floor(f.y)), h - 2);
    float tx = f.x - float(x0), ty = f.y - float(y0);
    float a = pbField(x0, y0), b = pbField(x0 + 1, y0), c = pbField(x0, y0 + 1), d = pbField(x0 + 1, y0 + 1);
    float top = a + (b - a) * tx, bottom = c + (d - c) * tx;
    return top + (bottom - top) * ty;
}

#ifdef PAGE_CURVED
float pbHeldSlope(float before, float after) {
    if (before * after <= 0.0) return 0.0;
    float mean = (before + after) * 0.5, most = 3.0 * min(abs(before), abs(after));
    return abs(mean) > most ? sign(mean) * most : mean;
}

float pbCurve(float a, float b, float c, float d, float t) {
    float rise = c - b, m0 = pbHeldSlope(b - a, rise), m1 = pbHeldSlope(rise, d - c), t2 = t * t, t3 = t2 * t;
    return (2.0 * t3 - 3.0 * t2 + 1.0) * b + (t3 - 2.0 * t2 + t) * m0 + (-2.0 * t3 + 3.0 * t2) * c + (t3 - t2) * m1;
}

// The field at (f), on the curve through sixteen samples about it: along each of four rows, then down them. Past the field's edge
// there is no sample, and the ground is taken to run on as it was going.
float pbCurved(vec2 f) {
    int w = int(u_fieldSize.x), h = int(u_fieldSize.y);
    int x1 = min(int(floor(f.x)), w - 2), y1 = min(int(floor(f.y)), h - 2);
    float fx = f.x - float(x1), fy = f.y - float(y1);
    vec4 rows = vec4(0.0);
    for (int r = 0; r < 4; r++) {
        int y = clamp(y1 - 1 + r, 0, h - 1);
        float b = pbField(x1, y), c = pbField(x1 + 1, y);
        float a = x1 > 0 ? pbField(x1 - 1, y) : 2.0 * b - c;
        float d = x1 + 1 < w - 1 ? pbField(x1 + 2, y) : 2.0 * c - b;
        float v = pbCurve(a, b, c, d, fx);
        if (r == 0) rows.x = v;
        else if (r == 1) rows.y = v;
        else if (r == 2) rows.z = v;
        else rows.w = v;
    }
    float a = y1 > 0 ? rows.x : 2.0 * rows.y - rows.z;
    float d = y1 + 1 < h - 1 ? rows.w : 2.0 * rows.z - rows.y;
    return pbCurve(a, rows.y, rows.z, d, fy);
}
#endif

// Where sample (i, j) of the page stands on the ground, held to the ground's edges.
// page: the page's first sample on its level's grid (x, z), the level's step, and its staging slot plus one (0 none).
vec2 pbPlace(int i, int j, vec4 page) {
    vec2 at = (page.xy + vec2(float(i), float(j))) * page.z;
    return clamp(at, u_ground.xy, u_ground.xy + u_ground.zw);
}

// The same place, 0 to 1 across the ground.
vec2 pbAcross(vec2 place) {
    return clamp(place / u_ground.zw + 0.5, 0.0, 1.0);
}

float pbHeight(vec2 across) {
    vec2 f = across * (u_fieldSize.xy - 1.0);
    float ground = 0.0;
#ifdef PAGE_CURVED
    ground = pbCurved(f);
#else
    ground = pbFlat(f);
#endif
    return ground;
}

${['A', 'B'].map(m => `vec4 pbSplat${m}(vec2 size, vec2 across) {
    vec2 f = across * (size - 1.0);
    ivec2 p0 = ivec2(floor(f)), p1 = min(p0 + ivec2(1), ivec2(size) - ivec2(1));
    vec2 t = f - vec2(p0);
    vec4 a = floor(texelFetch(u_splat${m}, p0, 0) * 255.0 + 0.5), b = floor(texelFetch(u_splat${m}, ivec2(p1.x, p0.y), 0) * 255.0 + 0.5);
    vec4 c = floor(texelFetch(u_splat${m}, ivec2(p0.x, p1.y), 0) * 255.0 + 0.5), d = floor(texelFetch(u_splat${m}, p1, 0) * 255.0 + 0.5);
    vec4 top = a * (1.0 - t.x) + b * t.x, bottom = c * (1.0 - t.x) + d * t.x;
    return (top * (1.0 - t.y) + bottom * t.y) / 255.0;
}
`).join('')}
// One of eight weights by its number; 0 for a number that names none.
vec4 pbOne(float index, float first) {
    return 1.0 - min(abs(vec4(index - first) - vec4(0.0, 1.0, 2.0, 3.0)), 1.0);
}
float pbPick(vec4 a, vec4 b, float index) {
    return dot(a, pbOne(index, 0.0)) + dot(b, pbOne(index, 4.0));
}

void main() {
    if (u_pageOut.x > 2.5) {
        // The row of ranges: a page's two numbers, a texel each.
        fragColor = mod(floor(gl_FragCoord.x), 2.0) < 0.5 ? u_bakeA : u_bakeB;
        return;
    }
    // Which slot of the atlas this texel is in says which page it is a sample of.
    vec2 pixel = floor(gl_FragCoord.xy) - vec2(0.0, u_bakeA.x);
    ivec2 cell = ivec2(floor(pixel / ${PAGE_SIDE}.0));
    ivec2 at = ivec2(pixel) - cell * ${PAGE_SIDE};
    vec4 p0 = floor(texelFetch(u_pageParams, ivec2(cell.x * 3, cell.y), 0) * 255.0 + 0.5);
    if (p0.a < 0.5) discard;
    vec4 p1 = floor(texelFetch(u_pageParams, ivec2(cell.x * 3 + 1, cell.y), 0) * 255.0 + 0.5);
    vec4 p2 = floor(texelFetch(u_pageParams, ivec2(cell.x * 3 + 2, cell.y), 0) * 255.0 + 0.5);
    // A level's step is the first level's doubled, by doubling: a power worked out another way need not come out whole.
    float stride = u_bakeA.y;
    for (int k = 0; k < 24; k++) {
        if (float(k) < p1.a) stride *= 2.0;
    }
    vec4 page = vec4(p0.r * 65536.0 + p0.g * 256.0 + p0.b - 8388608.0, p1.r * 65536.0 + p1.g * 256.0 + p1.b - 8388608.0, stride, p2.r + p2.g * 256.0);
    vec2 across = pbAcross(pbPlace(at.x, at.y, page));
    vec4 laidHeight = vec4(0.0), laidNormal = vec4(0.0);
    if (page.w > 0.5) {
        float slot = page.w - 1.0, row = floor(slot / ${PAGE_STAGE_COLUMNS}.0);
        ivec2 staged = ivec2(int(slot - row * ${PAGE_STAGE_COLUMNS}.0) * ${PAGE_SIDE}, int(row) * ${PAGE_SIDE * 2}) + at;
        laidHeight = floor(texelFetch(u_override, staged, 0) * 255.0 + 0.5);
        laidNormal = floor(texelFetch(u_override, staged + ivec2(0, ${PAGE_SIDE}), 0) * 255.0 + 0.5);
    }
    vec2 offset = u_fieldSize.zw / u_ground.zw;
    vec2 before = max(across - offset, 0.0), after = min(across + offset, 1.0);
    // The height and its four slope samples use the same field lookup. Modifiers can supply either independently.
    float h = 0.0;
    vec4 about = vec4(0.0);
    for (int k = 0; k < 5; k++) {
        if (k == 0 && laidHeight.a > 0.5) {
            h = u_bakeB.z + (laidHeight.r * 65536.0 + laidHeight.g * 256.0 + laidHeight.b) / 16777215.0 * u_bakeB.w;
        } else if (k == 0 || laidNormal.a < 128.0) {
            vec2 sampleAt = k == 0 ? across : (k == 1 ? vec2(before.x, across.y) : (k == 2 ? vec2(after.x, across.y) :
                (k == 3 ? vec2(across.x, before.y) : vec2(across.x, after.y))));
            float v = pbHeight(sampleAt);
            if (k == 0) h = u_heights.x + v * u_heights.y;
            else if (k == 1) about.x = v;
            else if (k == 2) about.y = v;
            else if (k == 3) about.z = v;
            else about.w = v;
        }
    }
    vec2 span = (after - before) * u_ground.zw;
    float sx = span.x > 0.0 ? (about.y - about.x) * u_heights.y / span.x : 0.0;
    float sz = span.y > 0.0 ? (about.w - about.z) * u_heights.y / span.y : 0.0;
    vec3 n = normalize(vec3(-sx, 1.0, -sz));
    if (laidNormal.a >= 128.0) {
        n.y = (laidNormal.b * 128.0 + laidNormal.a - 128.0) / 32767.0;
    }
#ifdef PAGE_PAINT
    bool laid = u_paintMode.z > 0.5;
    // The stored weights: what was painted, or what the height and the slope say.
    vec4 wa = vec4(0.0), wb = vec4(0.0);
    bool eight = laid;
    bool painted = false;
    if (u_paintMode.x > 0.5 || u_paintMode.y > 0.5) {
        if (u_paintMode.x > 0.5) wa = pbSplatA(u_splatSize.xy, across);
        if (u_paintMode.y > 0.5) wb = pbSplatB(u_splatSize.zw, across);
        float sum = dot(wa, vec4(1.0)) + dot(wb, vec4(1.0));
        if (laid) painted = true;
        else if (sum > 0.001) { painted = true; wa /= sum; wb /= sum; eight = u_paintMode.y > 0.5; }
    }
    if (!painted) {
        float h01 = (h - u_heights.x) / u_heights.y;
        float rock = pbSmooth(u_paintRule.x - 0.08, u_paintRule.x + 0.08, 1.0 - n.y);
        float snow = pbSmooth(u_paintRule.z - 0.06, u_paintRule.z + 0.06, h01) * (1.0 - rock * 0.85);
        float dirt = pbSmooth(u_paintRule.y - 0.15, u_paintRule.y + 0.15, h01) * (1.0 - snow) * (1.0 - rock);
        float grass = (1.0 - rock) * (1.0 - snow) * (1.0 - dirt);
        float sum = grass + dirt + snow + rock;
        wa = vec4(grass, dirt, snow, rock) / (sum == 0.0 ? 1.0 : sum);
        wb = vec4(0.0);
        if (laid) {
            wa *= u_seedMask;
            float seeded = dot(wa, vec4(1.0));
            if (seeded > 0.0) wa /= seeded;
        }
    }
    if (u_heights.w > 0.5) {
        // Where the rain ran it took the grass and left dirt.
        ivec2 nearest = ivec2(floor(across * (u_fieldSize.xy - 1.0) + 0.5));
        float channel = texelFetch(u_field, nearest, 0).a * wa.x;
        wa.x -= channel;
        wa.y += channel;
    }
    if (laid) {
        // Stored channels to layers: the weights share the ground between them, then each overlay covers what is under it.
        vec4 ra = wa, rb = wb;
        wa = vec4(pbPick(ra, rb, u_weightSlotA.x), pbPick(ra, rb, u_weightSlotA.y), pbPick(ra, rb, u_weightSlotA.z), pbPick(ra, rb, u_weightSlotA.w));
        wb = vec4(pbPick(ra, rb, u_weightSlotB.x), pbPick(ra, rb, u_weightSlotB.y), pbPick(ra, rb, u_weightSlotB.z), pbPick(ra, rb, u_weightSlotB.w));
        float sum = dot(wa, vec4(1.0)) + dot(wb, vec4(1.0));
        if (sum > 0.0) { wa /= sum; wb /= sum; }
        else if (u_paintMode.w >= 0.0) { wa = pbOne(u_paintMode.w, 0.0); wb = pbOne(u_paintMode.w, 4.0); }
        // The overlays in order: one piece of code run for each, as the heights are.
        for (int k = 0; k < 8; k++) {
            vec4 slots = k < 4 ? u_alphaSlotA : u_alphaSlotB, layers = k < 4 ? u_alphaLayerA : u_alphaLayerB;
            int c = k < 4 ? k : k - 4;
            float slot = c == 0 ? slots.x : (c == 1 ? slots.y : (c == 2 ? slots.z : slots.w));
            float layer = c == 0 ? layers.x : (c == 1 ? layers.y : (c == 2 ? layers.z : layers.w));
            if (slot >= 0.0) {
                // It covers what is under it, and stands in its own layer.
                float alpha = clamp(pbPick(ra, rb, slot), 0.0, 1.0);
                wa = wa * (1.0 - alpha) + pbOne(layer, 0.0) * alpha;
                wb = wb * (1.0 - alpha) + pbOne(layer, 4.0) * alpha;
            }
        }
    }
    vec4 w = u_pageOut.x < 1.5 ? wa : (eight ? wb : vec4(0.0));
    fragColor = floor(clamp(w, 0.0, 1.0) * 255.0 + 0.5) / 255.0;
#else
    float enc = pbRound(clamp((h - u_bakeB.z) / u_bakeB.w, 0.0, 1.0) * 65535.0);
    float high = floor(enc / 256.0);
    fragColor = vec4(vec2(high, enc - high * 256.0) / 255.0, laidNormal.a >= 128.0 ? laidNormal.rg / 255.0 : encodeGroundNormalAxes(n.xz));
#endif
}
#pragma end

`;

export const TERRAIN_PAGE_BAKE_SHADER_TEMPLATE = makeBuiltinShaderTemplate('terrain-page-bake', 'Terrain Page Bake',
    'A node of heightfield ground sampled into its page of the terrain\'s atlases: the heights and slopes, or the paint of its layers.',
    TERRAIN_PAGE_BAKE);

/** The most a field's side may be to be read as one texture on any device the engine draws on. */
export const PAGE_BAKE_FIELD_LIMIT = 4096;

/** Whether the pages of this ground can be drawn by the shader: a field of at least a cell each way that fits a texture. */
export function pageBakeFits(field: Heightfield, limit: number = PAGE_BAKE_FIELD_LIMIT): boolean {
    return field.width >= 2 && field.height >= 2 && field.width <= limit && field.height <= limit;
}

/** How much of the grass the rain took at a sample, as the paint lays it (source.ts). */
function rainWear(flow: number): number {
    const t = Math.min(Math.max((flow - 0.45) / 0.4, 0), 1);
    return t * t * (3 - 2 * t) * 0.8;
}

/**
 * The texels of the field's rectangle (x0, y0) to (x1, y1), its last column and row included: a height in 24 bits of red, green and
 * blue, and in alpha how much of the grass the rain took there.
 */
export function packFieldTexels(field: Heightfield, flow: Float32Array | null, x0 = 0, y0 = 0, x1 = field.width - 1, y1 = field.height - 1): Uint8Array {
    const w = x1 - x0 + 1, h = y1 - y0 + 1, out = new Uint8Array(w * h * 4);
    const data = field.data;
    let at = 0;
    for (let y = y0; y <= y1; y++) {
        let k = y * field.width + x0;
        for (let x = x0; x <= x1; x++, k++, at += 4) {
            const v = Math.round(Math.min(Math.max(data[k]!, 0), 1) * 16777215);
            out[at] = v >>> 16;
            out[at + 1] = (v >>> 8) & 255;
            out[at + 2] = v & 255;
            out[at + 3] = flow ? Math.round(rainWear(flow[k]!) * 255) : 0;
        }
    }
    return out;
}

/** The least and the most of a field over blocks of its samples, for the box of any square of it without reading every sample. */
export class FieldBounds {
    static readonly BLOCK = 16;
    private readonly columns: number;
    private readonly rows: number;
    private readonly min: Float32Array;
    private readonly max: Float32Array;

    constructor(private readonly field: Heightfield) {
        const block = FieldBounds.BLOCK;
        this.columns = Math.max(1, Math.ceil((field.width - 1) / block));
        this.rows = Math.max(1, Math.ceil((field.height - 1) / block));
        this.min = new Float32Array(this.columns * this.rows);
        this.max = new Float32Array(this.columns * this.rows);
        this.refresh(0, 0, field.width - 1, field.height - 1);
    }

    /** Reads again the blocks the samples (x0, y0) to (x1, y1) lie in. */
    refresh(x0: number, y0: number, x1: number, y1: number): void {
        const block = FieldBounds.BLOCK, { width, height, data } = this.field;
        // A block holds its samples and the one past them, which the next block starts on: a sample on the seam is in both.
        const bx0 = Math.max(0, Math.floor((x0 - 1) / block)), bx1 = Math.min(this.columns - 1, Math.floor(x1 / block));
        const by0 = Math.max(0, Math.floor((y0 - 1) / block)), by1 = Math.min(this.rows - 1, Math.floor(y1 / block));
        for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) {
            let lo = Infinity, hi = -Infinity;
            const xe = Math.min(bx * block + block, width - 1), ye = Math.min(by * block + block, height - 1);
            for (let y = by * block; y <= ye; y++) {
                const row = y * width;
                for (let x = bx * block; x <= xe; x++) {
                    const v = data[row + x]!;
                    if (v < lo) lo = v;
                    if (v > hi) hi = v;
                }
            }
            this.min[by * this.columns + bx] = lo;
            this.max[by * this.columns + bx] = hi;
        }
    }

    /** The least and most of the field between samples (fx0, fy0) and (fx1, fy1), which need not be whole: no tighter than its blocks. */
    over(fx0: number, fy0: number, fx1: number, fy1: number): [number, number] {
        const block = FieldBounds.BLOCK, { width, height } = this.field;
        const clampX = (v: number) => Math.min(Math.max(v, 0), width - 1), clampY = (v: number) => Math.min(Math.max(v, 0), height - 1);
        const x0 = Math.floor(clampX(fx0)), x1 = Math.ceil(clampX(fx1)), y0 = Math.floor(clampY(fy0)), y1 = Math.ceil(clampY(fy1));
        const bx0 = Math.min(this.columns - 1, Math.floor(x0 / block)), bx1 = Math.min(this.columns - 1, Math.floor(Math.max(x1 - 1, x0) / block));
        const by0 = Math.min(this.rows - 1, Math.floor(y0 / block)), by1 = Math.min(this.rows - 1, Math.floor(Math.max(y1 - 1, y0) / block));
        let lo = Infinity, hi = -Infinity;
        for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) {
            const k = by * this.columns + bx;
            if (this.min[k]! < lo) lo = this.min[k]!;
            if (this.max[k]! > hi) hi = this.max[k]!;
        }
        return [lo, hi];
    }
}

/**
 * The box of the page of the node at (x0, z0), `size` wide, of `source`, from the least and most of its field there. A page's heights
 * are whole steps of `range`, and the shader may round one a step from where the CPU would: the box is two steps wider each way.
 */
export function pageBox(bounds: FieldBounds, source: FieldSource, x0: number, z0: number, size: number,
    range: readonly [min: number, span: number]): [number, number] {
    const field = source.field, [bx0, bz0, bx1, bz1] = source.bounds;
    const fx = (x: number) => (Math.min(Math.max(x, bx0), bx1) - bx0) / (bx1 - bx0) * (field.width - 1);
    const fz = (z: number) => (Math.min(Math.max(z, bz0), bz1) - bz0) / (bz1 - bz0) * (field.height - 1);
    const [lo, hi] = bounds.over(fx(x0), fz(z0), fx(x0 + size), fz(z0 + size));
    const min = source.minHeight, span = Math.max(source.maxHeight - min, 1e-6), step = 2 * range[1] / 65535;
    const hold = (v: number) => Math.min(Math.max(v, range[0]), range[0] + range[1]);
    return [hold(min + Math.min(Math.max(lo, 0), 1) * span - step), hold(min + Math.min(Math.max(hi, 0), 1) * span + step)];
}

/**
 * How many pages a frame may ask the GPU for. A row of pages is one draw, so a page costs the main thread little; what a frame full
 * of them costs is the GPU's time to shade them, which differs by a great deal from one device to the next. So the number is found,
 * not chosen: it grows while the frames that draw pages take no longer than the frames that draw none, and halves when one runs long.
 */
export class PageDrawPace {
    static readonly LEAST = 64;
    static readonly MOST = 256;
    private pages_ = PageDrawPace.LEAST;
    /** How long a frame that asks for no pages takes, in milliseconds; 0 until one has been seen. */
    private quiet_ = 0;

    /** The pages this frame may ask for, given how long the frame before it took and how many pages that one asked for. */
    frame(period: number, asked: number): number {
        if (!(period > 0)) return this.pages_;
        if (asked === 0) {
            this.quiet_ = this.quiet_ > 0 ? this.quiet_ + (period - this.quiet_) * 0.2 : period;
            return this.pages_;
        }
        // Without a quiet frame to go by, a frame is long past a sixtieth of a second and a little.
        const long = this.quiet_ > 0 ? Math.max(this.quiet_ * 1.5, this.quiet_ + 4) : 20;
        if (period > long) this.pages_ = Math.max(PageDrawPace.LEAST, Math.floor(this.pages_ / 2));
        else if (asked >= this.pages_) this.pages_ = Math.min(PageDrawPace.MOST, Math.ceil(this.pages_ * 1.5));
        return this.pages_;
    }
}

/**
 * The heights and slopes that a modifier can reach, one page image after the other. Heights use 24 bits over `range`;
 * normals use the atlas bytes for x and z and fifteen bits for y. Each has a presence bit.
 * The extrema cover modified interior heights. They are infinite if only slopes or border heights change.
 */
export function pageOverride(source: ModifiedSource, x0: number, z0: number, size: number,
    range: readonly [min: number, span: number]): { texels: Uint8Array; min: number; max: number } | null {
    const n = PAGE_SIDE, step = pageSampleStep(size);
    const [bx0, bz0, bx1, bz1] = source.bounds ?? [-Infinity, -Infinity, Infinity, Infinity];
    const field = source.base instanceof FieldSource ? source.base : null;
    const [rx, rz] = field?.pageSlopeRadius ?? [0, 0];
    const normalStart = n * n * 4;
    let texels: Uint8Array | null = null, min = Infinity, max = -Infinity;
    for (let j = 0; j < n; j++) {
        const z = Math.min(Math.max(z0 + (j - 1) * step, bz0), bz1);
        for (let i = 0; i < n; i++) {
            const x = Math.min(Math.max(x0 + (i - 1) * step, bx0), bx1);
            const at = (j * n + i) * 4;
            if (source.touched(x, z, x, z)) {
                const h = source.height(x, z);
                if (h !== null) {
                    texels ??= new Uint8Array(normalStart * 2);
                    const v = Math.round(Math.min(Math.max((h - range[0]) / range[1], 0), 1) * 16777215);
                    texels[at] = v >>> 16;
                    texels[at + 1] = (v >>> 8) & 255;
                    texels[at + 2] = v & 255;
                    texels[at + 3] = 255;
                    if (i >= 1 && i <= n - 2 && j >= 1 && j <= n - 2) { min = Math.min(min, h); max = Math.max(max, h); }
                }
            }
            if (field && source.touched(x - rx, z - rz, x + rx, z + rz)) {
                texels ??= new Uint8Array(normalStart * 2);
                const [nx, ny, nz] = field.pageNormal(x, z, source);
                const up = Math.round(ny * 32767), pixel = normalStart + at;
                texels[pixel] = encodeGroundNormalAxis(nx);
                texels[pixel + 1] = encodeGroundNormalAxis(nz);
                texels[pixel + 2] = up >>> 7;
                texels[pixel + 3] = 128 + (up & 127);
            }
        }
    }
    return texels ? { texels, min, max } : null;
}

/** The layout of a ground's layers as the shader's tables. */
export function pageBakeLayout(layout: readonly TerrainPaintTarget[] | undefined): {
    on: boolean; background: number; seed: number[]; weightSlot: number[]; alphaSlot: number[]; alphaLayer: number[]; rainLaid: boolean;
} {
    const seed = [0, 0, 0, 0], weightSlot = Array<number>(8).fill(-1), alphaSlot = Array<number>(8).fill(-1), alphaLayer = Array<number>(8).fill(0);
    if (!layout?.length) return { on: false, background: -1, seed: [1, 1, 1, 1], weightSlot, alphaSlot, alphaLayer, rainLaid: true };
    let background = -1, fallback = -1, overlays = 0;
    for (const t of layout) {
        if (t.materialIndex < 0) continue;
        if (fallback < 0) fallback = t.materialIndex;
        if (t.slot < 0) continue;
        if (t.blend === 'alpha') {
            if (overlays < 8) { alphaSlot[overlays] = t.slot; alphaLayer[overlays] = t.materialIndex; overlays++; }
            continue;
        }
        if (background < 0) background = t.materialIndex;
        if (t.materialIndex < 8) weightSlot[t.materialIndex] = t.slot;
        if (t.slot < 4) seed[t.slot] = 1;
    }
    const weighs = (slot: number) => layout.some(t => t.slot === slot && t.materialIndex >= 0 && t.blend === 'weight');
    return { on: true, background: background < 0 ? fallback : background, seed, weightSlot, alphaSlot, alphaLayer, rainLaid: weighs(0) && weighs(1) };
}

interface DataTexture { handle: number; width: number; height: number; whole: boolean }

/** A page to draw: its slot in the atlases, its node, and its slot in the staging texture plus one (0 when no modifier reaches it). */
export interface PageAsk { slot: number; x0: number; z0: number; size: number; level: number; staged: number }

/** The draws a page is waiting on, and which of them have landed. Pages drawn together hold the same one. */
export interface PageDraws { tickets: number[]; done: boolean[] }

/** The page's signed grid coordinates (three bytes each), presence byte, LOD and staging slot. */
export function writePageParams(bytes: Uint8Array, at: number, page: Omit<PageAsk, 'slot'>): void {
    const step = pageSampleStep(page.size);
    const grid = (start: number, to: number): void => {
        // A node's corner is a whole number of its own sizes from the origin. Include the outermost sample.
        const n = Math.round(start / step) - 1 + 8388608;
        bytes[to] = (n >>> 16) & 255; bytes[to + 1] = (n >>> 8) & 255; bytes[to + 2] = n & 255;
    };
    grid(page.x0, at);
    bytes[at + 3] = 255;
    grid(page.z0, at + 4);
    bytes[at + 7] = page.level;
    bytes[at + 8] = page.staged & 255; bytes[at + 9] = page.staged >>> 8;
}

/** The targets a page is drawn into: the heights atlas, the paint atlas, and the second paint atlas or, paired, the paint atlas again. */
export interface PageBakeTargets {
    heights: RenderTargetHandle;
    paint: RenderTargetHandle;
    paint2: RenderTargetHandle;
    /** The second paint lies under the first in one atlas, this many texels down; 0 when it has an atlas of its own. */
    pairedOffset: number;
}

/**
 * Draws one ground's pages. It keeps the field and the splatmaps as textures, sent again where the ground is edited, and a material
 * for each thing a page's draws write.
 */
export class PageBaker {
    private field_: DataTexture | null = null;
    /** The staging texture, made when a modifier first reaches a page, and its slots not in use. */
    private stage_: { handle: number; free: number[] } | null = null;
    /** What each slot's page is, as the shader reads it: the texture, the bytes it holds, and the slots the last frame asked for. */
    private params_: { handle: number; perRow: number; bytes: Uint8Array; whole: boolean; asked: number[] } | null = null;
    private splats_: [DataTexture | null, DataTexture | null] = [null, null];
    private materials_: MaterialHandle[] = [];
    /** The program each material is drawn through: the heights' or the paint's, flat or curved as the ground is. */
    private shaders_: number[] = [];
    private source_: FieldSource | null = null;
    private bounds_: FieldBounds | null = null;
    private uniforms_ = '';
    /** The world squares edited since the textures were last sent; null for all of it. */
    private dirty_: (readonly [number, number, number, number])[] | null = null;

    /** `compile` gives the Terrain Page Bake program with the features named. */
    constructor(private readonly app: App, private readonly compile: (features: string[]) => number) {}

    /**
     * Makes the textures and the tables say what `source` is now. Called before a frame's pages are asked for; costs nothing while the
     * ground is as it was.
     */
    sync(source: FieldSource, origin: { x: number; z: number }): boolean {
        if (this.source_ !== source) {
            this.release();
            this.source_ = source;
            const curved = source.heightFilterRadius === 2 ? ['PAGE_CURVED'] : [];
            const heights = this.compile(curved), paint = this.compile([...curved, 'PAGE_PAINT']);
            if (!heights || !paint) return false;
            for (const out of [OUT_HEIGHTS, OUT_PAINT, OUT_PAINT2, OUT_RANGE]) {
                const shader = out === OUT_PAINT || out === OUT_PAINT2 ? paint : heights;
                const material = Material.create({ shader });
                Material.setUniform(material, 'u_pageOut', { x: out, y: 0, z: 0, w: 0 });
                this.materials_.push(material);
                this.shaders_.push(shader);
            }
            this.dirty_ = null;
        }
        const field = source.field, data = source.toData(), { a, b } = source.splats();
        if (!this.upload(this.field_, field.width, field.height, 'u_field', (t) => { this.field_ = t; },
            (x0, y0, x1, y1) => packFieldTexels(field, data.flow, x0, y0, x1, y1), origin, data)) return false;
        for (const [i, splat] of [a, b].entries()) {
            if (!splat) {
                // A splatmap taken away leaves its texture unread (u_paintMode).
                continue;
            }
            if (!this.upload(this.splats_[i]!, splat.width, splat.height, i === 0 ? 'u_splatA' : 'u_splatB', (t) => { this.splats_[i] = t; },
                (x0, y0, x1, y1) => cutTexels(splat, x0, y0, x1, y1), origin, data)) return false;
        }
        if (!this.bounds_) this.bounds_ = new FieldBounds(field);
        else if (this.dirty_ === null) this.bounds_.refresh(0, 0, field.width - 1, field.height - 1);
        else for (const region of this.dirty_) this.bounds_.refresh(...texelsOf(region, origin, data, field.width, field.height));
        this.dirty_ = [];
        const layout = pageBakeLayout(data.paintLayout);
        const p = data.params;
        const values: Record<string, [number, number, number, number]> = {
            u_fieldSize: [field.width, field.height, ...source.pageSlopeRadius],
            u_splatSize: [a?.width ?? 1, a?.height ?? 1, b?.width ?? 1, b?.height ?? 1],
            u_ground: [-p.sizeX / 2, -p.sizeZ / 2, p.sizeX, p.sizeZ],
            u_heights: [data.range[0], Math.max(data.range[1] - data.range[0], 1e-6), 0, data.flow && layout.rainLaid ? 1 : 0],
            u_paintRule: [p.rockSlope, p.dirtHeight, p.snowHeight, 0],
            u_paintMode: [a ? 1 : 0, b ? 1 : 0, layout.on ? 1 : 0, layout.background],
            u_seedMask: layout.seed as [number, number, number, number],
            u_weightSlotA: layout.weightSlot.slice(0, 4) as [number, number, number, number],
            u_weightSlotB: layout.weightSlot.slice(4) as [number, number, number, number],
            u_alphaSlotA: layout.alphaSlot.slice(0, 4) as [number, number, number, number],
            u_alphaSlotB: layout.alphaSlot.slice(4) as [number, number, number, number],
            u_alphaLayerA: layout.alphaLayer.slice(0, 4) as [number, number, number, number],
            u_alphaLayerB: layout.alphaLayer.slice(4) as [number, number, number, number],
        };
        const key = JSON.stringify(values);
        if (key !== this.uniforms_) {
            this.uniforms_ = key;
            for (const material of this.materials_) {
                for (const [name, v] of Object.entries(values)) Material.setUniform(material, name, { x: v[0], y: v[1], z: v[2], w: v[3] });
            }
        }
        return true;
    }

    /** The ground changed inside the world square `region` (null: anywhere): its textures are sent again there before the next draw. */
    edited(region: readonly [number, number, number, number] | null): void {
        if (region === null) this.dirty_ = null;
        else this.dirty_?.push(region);
    }

    /** The least and most height of the node at (x0, z0), `size` wide, as its page encoded over `range` can hold them: its box. */
    box(x0: number, z0: number, size: number, range: readonly [number, number]): [number, number] {
        return pageBox(this.bounds_!, this.source_!, x0, z0, size, range);
    }

    /**
     * Asks for the pages `asks` names to be drawn, each in its slot of atlases `perRow` slots a row: a row of the atlas in one draw a
     * target, from the first slot asked for to the last. Answers each page's draws (pages of a row share theirs), or null when
     * no parameter texture could be prepared. Wait for these draws before updating the shared parameter texture again.
     */
    bakePages(targets: PageBakeTargets, perRow: number, asks: readonly PageAsk[], range: readonly [number, number]): PageDraws[] | null {
        const params = this.pageParams(perRow);
        if (!params || asks.length === 0) return null;
        const bytes = params.bytes;
        // By row: the columns whose bytes changed, and the columns to draw.
        const changed = new Map<number, [number, number]>(), drawn = new Map<number, [number, number]>();
        const widen = (rows: Map<number, [number, number]>, slot: number): void => {
            const row = Math.floor(slot / perRow), column = slot % perRow, span = rows.get(row);
            if (!span) rows.set(row, [column, column]);
            else { span[0] = Math.min(span[0], column); span[1] = Math.max(span[1], column); }
        };
        for (const slot of params.asked) { bytes[slot * 12 + 3] = 0; widen(changed, slot); }
        params.asked = [];
        let step0 = 1;
        for (const ask of asks) {
            writePageParams(bytes, ask.slot * 12, ask);
            step0 = pageSampleStep(ask.size) / 2 ** ask.level;
            widen(changed, ask.slot);
            widen(drawn, ask.slot);
            params.asked.push(ask.slot);
        }
        const module = this.app.wasmModule, width = perRow * 3;
        if (!params.whole) {
            updateTextureSubregion(module, params.handle, 0, 0, width, perRow, bytes);
            params.whole = true;
        } else for (const [row, [from, to]] of changed) {
            const at = (row * width + from * 3) * 4;
            updateTextureSubregion(module, params.handle, from * 3, row, (to - from + 1) * 3, 1, bytes.subarray(at, at + (to - from + 1) * 12));
        }
        const rows = new Map<number, PageDraws>();
        for (const [row, [from, to]] of drawn) {
            const draw = (out: number, target: RenderTargetHandle, down: number): number =>
                Renderer.bakeMaterial(this.materials_[out]!, this.shaders_[out]!, target, from * PAGE_SIDE, row * PAGE_SIDE + down,
                    (to - from + 1) * PAGE_SIDE, PAGE_SIDE, [down, step0, 0, 0], [0, 0, range[0], range[1]]);
            const tickets = [draw(OUT_HEIGHTS, targets.heights, 0), draw(OUT_PAINT, targets.paint, 0)];
            if (targets.pairedOffset > 0) tickets.push(draw(OUT_PAINT2, targets.paint, targets.pairedOffset));
            else if (targets.paint2) tickets.push(draw(OUT_PAINT2, targets.paint2, 0));
            rows.set(row, { tickets, done: tickets.map(() => false) });
        }
        return asks.map(ask => rows.get(Math.floor(ask.slot / perRow))!);
    }

    /** The texture of what each slot's page is, for atlases `perRow` slots a row; null where the engine refuses one. */
    private pageParams(perRow: number): NonNullable<PageBaker['params_']> | null {
        if (this.params_ && this.params_.perRow !== perRow) {
            withdrawTextureContent(this.params_.handle);
            getResourceManager()?.releaseTexture(this.params_.handle);
            this.params_ = null;
        }
        if (this.params_) return this.params_;
        const handle = createTextureFromPixels(this.app.wasmModule, { width: perRow * 3, height: perRow, pixels: null }, TextureContent.Composed, false,
            { filterMode: 'nearest', wrapMode: 'clamp', srgb: false });
        if (!handle) return null;
        const made = { handle, perRow, bytes: new Uint8Array(perRow * perRow * 12), whole: false, asked: [] as number[] };
        // After a loss it comes back blank: its bytes are sent whole with the next pages asked for.
        provideTextureContent(handle, () => { made.whole = false; getResourceManager()?.restoreTextureContent?.(handle); return true; });
        for (const material of this.materials_) Material.setUniform(material, 'u_pageParams', Material.tex(handle));
        return this.params_ = made;
    }

    /**
     * Asks each program for one texel at (x, y) of its atlas, a place no page's samples are read from: the tickets say when the
     * programs have been compiled and draw. A draw waits for its program where everything else in a frame may not, so a ground
     * asks this first and has its pages made on the CPU until it is answered.
     */
    probe(targets: PageBakeTargets, x: number, y: number): number[] {
        const draw = (out: number, target: RenderTargetHandle): number =>
            Renderer.bakeMaterial(this.materials_[out]!, this.shaders_[out]!, target, x, y, 1, 1, [0, 1, 0, 0], [0, 0, 0, 1]);
        return [draw(OUT_HEIGHTS, targets.heights), draw(OUT_PAINT, targets.paint)];
    }

    /**
     * Hands a page's modifier-owned samples (`pageOverride`) to the draws that follow: the slot they were put in plus one, for `bake`,
     * or 0 when every slot is in use. The slot is the page's until `unstage`.
     */
    stage(texels: Uint8Array): number {
        if (!this.stage_) {
            const handle = createTextureFromPixels(this.app.wasmModule, { width: PAGE_STAGE_COLUMNS * PAGE_SIDE, height: PAGE_STAGE_ROWS * PAGE_SIDE * 2, pixels: null }, TextureContent.Composed, false,
                { filterMode: 'nearest', wrapMode: 'clamp', srgb: false });
            if (!handle) return 0;
            // After a loss it comes back blank, and whoever asked for the pages on their way asks for them again.
            provideTextureContent(handle, () => { getResourceManager()?.restoreTextureContent?.(handle); return true; });
            for (const material of this.materials_) Material.setUniform(material, 'u_override', Material.tex(handle));
            this.stage_ = { handle, free: Array.from({ length: PAGE_STAGE_COLUMNS * PAGE_STAGE_ROWS }, (_, i) => PAGE_STAGE_COLUMNS * PAGE_STAGE_ROWS - 1 - i) };
        }
        const slot = this.stage_.free.pop();
        if (slot === undefined) return 0;
        updateTextureSubregion(this.app.wasmModule, this.stage_.handle, (slot % PAGE_STAGE_COLUMNS) * PAGE_SIDE, Math.floor(slot / PAGE_STAGE_COLUMNS) * PAGE_SIDE * 2,
            PAGE_SIDE, PAGE_SIDE * 2, texels);
        return slot + 1;
    }

    /** Gives back what `stage` answered, once the page's draws have landed or been given up; 0 is nothing. */
    unstage(staged: number): void {
        if (staged > 0 && this.stage_ && !this.stage_.free.includes(staged - 1)) this.stage_.free.push(staged - 1);
    }

    /** Asks for `width` texels of the heights atlas's row `row`, from `x`, to be written with a page's range, as its bytes repeat in `bytes`. */
    bakeRange(target: RenderTargetHandle, x: number, row: number, width: number, bytes: Uint8Array): number {
        const part = (at: number): [number, number, number, number] => [bytes[at]! / 255, bytes[at + 1]! / 255, bytes[at + 2]! / 255, bytes[at + 3]! / 255];
        return Renderer.bakeMaterial(this.materials_[OUT_RANGE]!, this.shaders_[OUT_RANGE]!, target, x, row, width, 1, part(0), part(4));
    }

    release(): void {
        const rm = getResourceManager();
        for (const texture of [this.field_, ...this.splats_]) {
            if (!texture) continue;
            withdrawTextureContent(texture.handle);
            rm?.releaseTexture(texture.handle);
        }
        this.field_ = null;
        this.splats_ = [null, null];
        for (const texture of [this.stage_, this.params_]) {
            if (!texture) continue;
            withdrawTextureContent(texture.handle);
            rm?.releaseTexture(texture.handle);
        }
        this.stage_ = null;
        this.params_ = null;
        for (const material of this.materials_) Material.release(material);
        this.materials_ = [];
        this.shaders_ = [];
        this.source_ = null;
        this.bounds_ = null;
        this.uniforms_ = '';
    }

    /** Sends `name`'s texture what changed: all of it when it is new, was lost or the ground changed anywhere, else the edited squares. */
    private upload(texture: DataTexture | null, width: number, height: number, name: string, keep: (t: DataTexture) => void,
        texels: (x0: number, y0: number, x1: number, y1: number) => Uint8Array, origin: { x: number; z: number },
        data: ReturnType<FieldSource['toData']>): boolean {
        const module = this.app.wasmModule;
        if (texture && (texture.width !== width || texture.height !== height)) {
            withdrawTextureContent(texture.handle);
            getResourceManager()?.releaseTexture(texture.handle);
            texture = null;
        }
        if (!texture) {
            const handle = createTextureFromPixels(module, { width, height, pixels: null }, TextureContent.Composed, false,
                { filterMode: 'nearest', wrapMode: 'clamp', srgb: false });
            if (!handle) return false;
            const made: DataTexture = { handle, width, height, whole: false };
            // The device keeps no copy: after a loss the storage comes back blank and the ground is sent again.
            provideTextureContent(handle, () => { made.whole = false; getResourceManager()?.restoreTextureContent?.(handle); return true; });
            for (const material of this.materials_) Material.setUniform(material, name, Material.tex(handle));
            keep(made);
            texture = made;
        }
        if (!texture.whole || this.dirty_ === null) {
            updateTextureSubregion(module, texture.handle, 0, 0, width, height, texels(0, 0, width - 1, height - 1));
            texture.whole = true;
            return true;
        }
        for (const region of this.dirty_) {
            const [x0, y0, x1, y1] = texelsOf(region, origin, data, width, height);
            updateTextureSubregion(module, texture.handle, x0, y0, x1 - x0 + 1, y1 - y0 + 1, texels(x0, y0, x1, y1));
        }
        return true;
    }
}

/** The samples of a `width` by `height` map over the ground that the world square `region` reaches, and one more each way. */
function texelsOf(region: readonly [number, number, number, number], origin: { x: number; z: number },
    data: ReturnType<FieldSource['toData']>, width: number, height: number): [number, number, number, number] {
    const { sizeX, sizeZ } = data.params;
    const across = (v: number, size: number, n: number) => (v / size + 0.5) * (n - 1);
    const hold = (v: number, n: number) => Math.min(Math.max(v, 0), n - 1);
    return [
        hold(Math.floor(across(region[0] - origin.x, sizeX, width)) - 1, width), hold(Math.floor(across(region[1] - origin.z, sizeZ, height)) - 1, height),
        hold(Math.ceil(across(region[2] - origin.x, sizeX, width)) + 1, width), hold(Math.ceil(across(region[3] - origin.z, sizeZ, height)) + 1, height),
    ];
}

/** The texels (x0, y0) to (x1, y1) of a splatmap, as rows of their own. */
function cutTexels(splat: Splat, x0: number, y0: number, x1: number, y1: number): Uint8Array {
    if (x0 === 0 && y0 === 0 && x1 === splat.width - 1 && y1 === splat.height - 1) return splat.pixels;
    const w = x1 - x0 + 1, out = new Uint8Array(w * (y1 - y0 + 1) * 4);
    for (let y = y0; y <= y1; y++) {
        const from = (y * splat.width + x0) * 4;
        out.set(splat.pixels.subarray(from, from + w * 4), (y - y0) * w * 4);
    }
    return out;
}
