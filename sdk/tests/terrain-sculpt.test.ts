// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Brushes on an area's ground: what each one does to a field and to the splatmaps, and that a stroke can be taken back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Material, initMaterialAPI, shutdownMaterialAPI } from '../src/render/material';
import { ownedAssetLease } from '../src/asset/AssetLease';
import { BRUSH_PARAMS } from '../src/terrain/brushPreview';
import { followRenderOrigin, setRenderOriginStep } from '../src/render/renderOrigin';
import { GroundEdit } from '../src/terrain/groundEdit';
import { Terrains } from '../src/terrain/terrainPlugin';
import { FieldSource, ModifiedSource, type Splat } from '../src/terrain/source';
import type { Heightfield } from '../src/terrain/heightfield';
import { type BrushMask, SculptMode, brushDistance, brushWeight, encodeHeightmap, paintSplat, sculptField } from '../src/terrain/sculpt';

const flat = (n: number, v = 0.5): Heightfield => ({ width: n, height: n, data: new Float32Array(n * n).fill(v) });
const at = (f: Heightfield, i: number, j: number): number => f.data[j * f.width + i]!;
const data = { sizeX: 100, sizeZ: 100, height: 50, rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };

describe('brushWeight', () => {
    it('is one over the core and nothing at the edge, easing between', () => {
        expect(brushWeight(0, 10, 0.5)).toBe(1);
        expect(brushWeight(5, 10, 0.5)).toBe(1);
        expect(brushWeight(10, 10, 0.5)).toBe(0);
        const mid = brushWeight(7.5, 10, 0.5);
        expect(mid).toBeGreaterThan(0.4);
        expect(mid).toBeLessThan(0.6);
        expect(brushWeight(9.99, 10, 0)).toBe(1);
    });
});

describe('brush profiles', () => {
    it('keeps the same core and rim for every curve, including hard and fully soft edges', () => {
        for (const curve of ['smooth', 'linear', 'spherical', 'tip'] as const) {
            expect(brushWeight(9.999, 10, 0, curve)).toBe(1);
            expect(brushWeight(5, 10, 0.5, curve)).toBe(1);
            expect(brushWeight(10, 10, 0.5, curve)).toBe(0);
            expect(brushWeight(0, 10, 1, curve)).toBe(1);
            expect(brushWeight(0.1, 10, 1, curve)).toBeLessThan(1);
        }
        const w = (curve: 'smooth' | 'linear' | 'spherical' | 'tip') => brushWeight(9, 10, 0.4, curve);
        expect(w('smooth')).toBeCloseTo(0.15625);
        expect(w('linear')).toBeCloseTo(0.25);
        expect(w('spherical')).toBeCloseTo(Math.sqrt(7) / 4);
        expect(w('tip')).toBeCloseTo(1 - Math.sqrt(15) / 4);
    });

    it('gives sculpt and paint the same footprint and falloff on a rectangular world area', () => {
        for (const shape of ['circle', 'diamond', 'square'] as const) {
            const brush = { x: 0, z: 0, radius: 10, falloff: 0.8, shape, curve: 'linear' as const };
            const f = flat(33, 0);
            const splat = { width: 33, height: 33, pixels: new Uint8Array(33 * 33 * 4) };
            for (let i = 0; i < 33 * 33; i++) splat.pixels[i * 4] = 255;
            sculptField(f, 32, 64, { mode: SculptMode.Raise, brush, amount: 1 });
            paintSplat(splat, null, 32, 64, { layer: 1, brush, strength: 1 });
            expect(brushDistance(3, -4, shape)).toBe({ circle: 5, square: 4, diamond: 7 }[shape]);
            for (let j = 0; j < 33; j++) for (let i = 0; i < 33; i++) {
                const weight = brushWeight(brushDistance(i - 16, (j - 16) * 2, shape), 10, 0.8, 'linear');
                expect(at(f, i, j)).toBeCloseTo(weight);
                expect(splat.pixels[(j * 33 + i) * 4 + 1]).toBe(Math.round(weight * 255));
            }
        }
    });

    it('samples every stamp channel as linear data with the same orientation for heights and paint', () => {
        // Distinct non-opaque data at each corner also catches a vertical flip or premultiplied RGB.
        const image = { width: 2, height: 2, pixels: Uint8Array.of(0, 200, 30, 150, 64, 100, 90, 25, 128, 50, 0, 200, 255, 0, 180, 85) };
        for (const channel of [0, 1, 2, 3] as const) {
            const mask: BrushMask = { image, channel, axisU: { x: 0.25, z: 0 }, axisV: { x: 0, z: 0.25 }, u: 0.5, v: 0.5, repeat: false };
            const brush = { x: 0, z: 0, radius: 2, falloff: 0, mask };
            const f = flat(9, 0), splat = { width: 9, height: 9, pixels: new Uint8Array(9 * 9 * 4) };
            for (let i = 0; i < 81; i++) splat.pixels[i * 4] = 255;
            sculptField(f, 8, 8, { mode: SculptMode.Raise, brush, amount: 1 });
            paintSplat(splat, null, 8, 8, { brush, layer: 1, strength: 1 });
            for (const [i, j, p] of [[3, 3, 0], [5, 3, 4], [3, 5, 8], [5, 5, 12]] as const) {
                const value = image.pixels[p + channel]!;
                expect(at(f, i, j)).toBeCloseTo(value / 255);
                expect(splat.pixels[(j * 9 + i) * 4 + 1]).toBe(value);
            }
            expect(at(f, 4, 4)).toBeCloseTo([0, 4, 8, 12].reduce((v, p) => v + image.pixels[p + channel]!, 0) / (4 * 255));
            expect(at(f, 1, 4)).toBe(0);
        }
    });

    it('wraps bilinearly across the pattern seam and clips component interiors to their rectangle', () => {
        const image = { width: 2, height: 1, pixels: Uint8Array.of(0, 0, 0, 255, 255, 0, 0, 255) };
        const mask: BrushMask = { image, channel: 0, axisU: { x: 0.25, z: 0 }, axisV: { x: 0, z: 0.25 }, u: 0, v: 0, repeat: true };
        const f = flat(17, 0);
        sculptField(f, 16, 16, { mode: SculptMode.Raise, amount: 1, brush: { x: 0, z: 0, radius: 7, falloff: 0, mask } });
        expect(Array.from(f.data.slice(8 * 17 + 4, 8 * 17 + 12))).toEqual([0.5, 0, 0.5, 1, 0.5, 0, 0.5, 1]);
        f.data.fill(0);
        const dirty = sculptField(f, 16, 16, { mode: SculptMode.Raise, amount: 1,
            brush: { x: 0, z: 0, radius: 4, falloff: 0, component: { halfX: 4, halfZ: 2 } } });
        expect(dirty).toEqual({ i0: 4, i1: 12, j0: 6, j1: 10 });
        for (let j = 0; j < 17; j++) for (let i = 0; i < 17; i++)
            expect(at(f, i, j)).toBe(Math.abs(i - 8) <= 4 && Math.abs(j - 8) <= 2 ? 1 : 0);
    });

    it('builds clay along a slope, fills a hollow before raising a crest, and carves in reverse', () => {
        const brush = { x: 0, z: 0, radius: 5, falloff: 0.4 };
        for (const sign of [-1, 1]) {
            const f = flat(17);
            for (let j = 0; j < 17; j++) for (let i = 0; i < 17; i++) f.data[j * 17 + i] = 0.35 + 0.02 * i;
            const centre = 8 * 17 + 8;
            f.data[centre - 1] = 0.5 - 0.25 * sign;
            f.data[centre + 1] = 0.5 + 0.25 * sign;
            const before = f.data.slice();
            for (let i = 0; i < 2; i++) sculptField(f, 16, 16, { mode: SculptMode.Clay, brush, amount: 0.04 * sign });
            expect(f.data[centre - 1]).toBeCloseTo(before[centre - 1]! + 0.08 * sign);
            expect(f.data[centre + 1]).toBe(before[centre + 1]);
            const slopeChange = (at(f, 8, 6) - before[6 * 17 + 8]!) * sign;
            expect(slopeChange).toBeGreaterThan(0.04);
            expect(slopeChange).toBeLessThanOrEqual(0.081);
            expect(at(f, 0, 0)).toBe(before[0]);
        }
    });
});

describe('sculptField', () => {
    it('raises the ground under the brush and only there', () => {
        const f = flat(101);
        const hit = sculptField(f, 100, 100, { mode: SculptMode.Raise, brush: { x: 0, z: 0, radius: 10, falloff: 0.5 }, amount: 0.1 });
        expect(hit).not.toBeNull();
        expect(at(f, 50, 50)).toBeCloseTo(0.6, 5);
        expect(at(f, 60, 50)).toBe(0.5);
        expect(at(f, 0, 0)).toBe(0.5);
        expect(hit!.i0).toBeGreaterThanOrEqual(40);
        expect(hit!.i1).toBeLessThanOrEqual(60);
    });

    it('lowers it, and never past the range of the field', () => {
        const f = flat(101, 0.05);
        sculptField(f, 100, 100, { mode: SculptMode.Lower, brush: { x: 0, z: 0, radius: 10, falloff: 0 }, amount: 0.5 });
        expect(at(f, 50, 50)).toBe(0);
        const g = flat(101, 0.95);
        sculptField(g, 100, 100, { mode: SculptMode.Raise, brush: { x: 0, z: 0, radius: 10, falloff: 0 }, amount: 0.5 });
        expect(at(g, 50, 50)).toBe(1);
    });

    it('flattens toward a height', () => {
        const f = flat(101, 0.2);
        f.data[50 * 101 + 50] = 0.9;
        sculptField(f, 100, 100, { mode: SculptMode.Flatten, brush: { x: 0, z: 0, radius: 10, falloff: 0 }, amount: 1, target: 0.4 });
        expect(at(f, 50, 50)).toBeCloseTo(0.4, 5);
        expect(at(f, 52, 50)).toBeCloseTo(0.4, 5);
    });

    it('smooths a spike toward its neighbours without reading what it has just changed', () => {
        const f = flat(101, 0.2);
        f.data[50 * 101 + 50] = 0.9;
        sculptField(f, 100, 100, { mode: SculptMode.Smooth, brush: { x: 0, z: 0, radius: 10, falloff: 0 }, amount: 1 });
        expect(at(f, 50, 50)).toBeCloseTo((0.9 + 8 * 0.2) / 9, 5);
        // A neighbour saw the spike as it was, not as it had just become.
        expect(at(f, 51, 50)).toBeCloseTo((0.9 + 8 * 0.2) / 9, 5);
    });

    it('does nothing for a brush off the area', () => {
        const f = flat(33);
        expect(sculptField(f, 100, 100, { mode: SculptMode.Raise, brush: { x: 500, z: 0, radius: 10, falloff: 0 }, amount: 1 })).toBeNull();
        expect(Array.from(f.data).every((v) => v === 0.5)).toBe(true);
    });
});

describe('paintSplat', () => {
    const splat = (n: number, r: number, g = 0): Splat => {
        const pixels = new Uint8Array(n * n * 4);
        for (let i = 0; i < n * n; i++) { pixels[i * 4] = r; pixels[i * 4 + 1] = g; }
        return { width: n, height: n, pixels };
    };
    const weights = (a: Splat, b: Splat | null, i: number, j: number): number[] => {
        const o = (j * a.width + i) * 4;
        return [0, 1, 2, 3].map((c) => a.pixels[o + c]! / 255).concat([0, 1, 2, 3].map((c) => b ? b.pixels[o + c]! / 255 : 0));
    };

    it('lays a layer and takes the others down in proportion, so the weights still add to one', () => {
        const a = splat(33, 128, 127);
        paintSplat(a, null, 100, 100, { layer: 2, brush: { x: 0, z: 0, radius: 20, falloff: 0 }, strength: 0.5 });
        const w = weights(a, null, 16, 16);
        expect(w[2]).toBeGreaterThan(0.45);
        expect(w.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 1);
        expect(w[0]! / w[1]!).toBeCloseTo(128 / 127, 1);
    });

    it('reaches layers five to eight through the second map and refuses them without one', () => {
        const a = splat(33, 255), b = splat(33, 0);
        expect(paintSplat(a, null, 100, 100, { layer: 5, brush: { x: 0, z: 0, radius: 20, falloff: 0 }, strength: 1 })).toBeNull();
        paintSplat(a, b, 100, 100, { layer: 5, brush: { x: 0, z: 0, radius: 20, falloff: 0 }, strength: 1 });
        const w = weights(a, b, 16, 16);
        expect(w[5]).toBe(1);
        expect(w[0]).toBe(0);
    });

    it('erases a layer back to the others, or to the first one when it was alone', () => {
        const a = splat(33, 0, 255);
        paintSplat(a, null, 100, 100, { layer: 1, brush: { x: 0, z: 0, radius: 20, falloff: 0 }, strength: 1, erase: true });
        const w = weights(a, null, 16, 16);
        expect(w[1]).toBe(0);
        expect(w[0]).toBe(1);
    });
});

describe('terrain brush preview', () => {
    function materialWith(...uniforms: string[]): number {
        const params = BRUSH_PARAMS.split('\n').filter(line => uniforms.includes(line.split(' ')[2] ?? '')).join('\n');
        return Material.create({ shader: Material.compileShader(params) });
    }

    beforeEach(() => {
        let shader = 0;
        initMaterialAPI({
            material_compileEsshader: () => ++shader,
            material_define: () => {},
            material_undefine: () => {},
            material_setUniform: () => {},
        } as never);
    });
    afterEach(shutdownMaterialAPI);

    it('clears the previous terrain when the preview moves to a custom material or leaves the view', () => {
        const terrains = new Terrains();
        const plain = materialWith('u_sculptBrush', 'u_sculptProfile');
        const unsupported = materialWith();
        terrains.built_.set(1 as never, { instance: plain } as never);
        terrains.built_.set(2 as never, { instance: unsupported } as never);
        const brush = { x: 1, z: 2, radius: 10, falloff: 0.5, shape: 'square', curve: 'tip' } as const;
        const uniform = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        try {
            expect(terrains.previewBrush(1 as never, brush)).toBe(true);
            expect(uniform).toHaveBeenCalledWith(plain, 'u_sculptBrush', { x: 1, y: 2, z: 10, w: 0.5 });
            expect(uniform).toHaveBeenCalledWith(plain, 'u_sculptProfile', { x: 1, y: 3 });
            expect(terrains.previewBrush(1 as never, { ...brush, component: { halfX: 4, halfZ: 2 } })).toBe(false);
            expect(uniform).toHaveBeenLastCalledWith(plain, 'u_sculptBrush', { x: 0, y: 0, z: 0, w: 0 });
            expect(terrains.previewBrush(2 as never, brush)).toBe(false);
            expect(uniform).toHaveBeenLastCalledWith(plain, 'u_sculptBrush', { x: 0, y: 0, z: 0, w: 0 });
            expect(terrains.previewBrush(1 as never, brush)).toBe(true);
            expect(terrains.previewBrush(1 as never, brush, { region: [0, 0, 10, 10] })).toBe(false);
            expect(uniform).toHaveBeenLastCalledWith(plain, 'u_sculptBrush', { x: 0, y: 0, z: 0, w: 0 });
            expect(terrains.previewBrush(null, null)).toBe(false);
            expect(uniform).toHaveBeenLastCalledWith(plain, 'u_sculptBrush', { x: 0, y: 0, z: 0, w: 0 });
            const layered = materialWith('u_sculptBrush', 'u_sculptProfile', 'u_sculptDetail');
            terrains.built_.set(1 as never, { instance: layered } as never);
            expect(terrains.previewBrush(1 as never, { ...brush, component: { halfX: 4, halfZ: 2 } })).toBe(true);
            expect(uniform).toHaveBeenCalledWith(layered, 'u_sculptBrush', { x: 1, y: 2, z: 10, w: 0 });
        } finally {
            uniform.mockRestore();
        }
    });

    it('keeps the sub-unit brush center when the render origin moves', () => {
        const terrains = new Terrains();
        const material = Material.create({ shader: Material.compileShader(BRUSH_PARAMS) });
        terrains.built_.set(1 as never, { instance: material } as never);
        const origin = 1_000_000_000;
        const brush = { x: origin + 0.25, z: -origin - 0.75, radius: 10, falloff: 0.5 };
        const uniform = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        try {
            setRenderOriginStep(32);
            expect(followRenderOrigin(origin, 0, -origin)).toBe(true);
            const region = [origin - 4.5, -origin - 2.25, origin + 6.5, -origin + 7.25] as const;
            expect(terrains.previewBrush(1 as never, brush, { region, inverse: true })).toBe(true);
            expect(uniform).toHaveBeenCalledWith(material, 'u_sculptFrame', { x: 0.25, y: -0.75, z: 1, w: 0 });
            expect(uniform).toHaveBeenCalledWith(material, 'u_sculptRegionMode', 2);
            expect(uniform).toHaveBeenCalledWith(material, 'u_sculptRegion', { x: -4.5, y: -2.25, z: 6.5, w: 7.25 });
            expect(followRenderOrigin(origin + 64, 0, -origin + 64)).toBe(true);
            terrains.updatePreviewOrigin_();
            expect(uniform).toHaveBeenCalledWith(material, 'u_sculptFrame', { x: -63.75, y: -64.75, z: 1, w: 0 });
            expect(uniform).toHaveBeenLastCalledWith(material, 'u_sculptRegion', { x: -68.5, y: -66.25, z: -57.5, w: -56.75 });
            expect(terrains.previewBrush(1 as never, brush)).toBe(true);
            expect(uniform).toHaveBeenCalledWith(material, 'u_sculptRegionMode', 0);
            terrains.previewBrush(null, null);
            uniform.mockClear();
            terrains.updatePreviewOrigin_();
            expect(uniform).not.toHaveBeenCalled();
        } finally {
            setRenderOriginStep(0);
            uniform.mockRestore();
        }
    });

    it('updates brush support when the inherited program changes on the same terrain', () => {
        const terrains = new Terrains();
        const plain = Material.compileShader('#pragma param u_tint vec4');
        const brushShader = Material.compileShader(BRUSH_PARAMS);
        const parent = Material.create({ shader: plain });
        const instance = Material.createInstance(parent);
        const entity = 1 as never;
        const brush = { x: 1, z: 2, radius: 10, falloff: 0.5 };
        terrains.built_.set(entity, { instance } as never);
        const replace = (shader: number) => Material.applyState(parent, {
            program: { handle: shader, lease: ownedAssetLease('terrain-shader', shader, {}, () => {}) },
        });

        expect(terrains.previewBrush(entity, brush)).toBe(false);
        replace(brushShader);
        expect(terrains.previewBrush(entity, brush)).toBe(true);
        expect(Material.getUniform(instance, 'u_sculptBrush')).toEqual({ x: 1, y: 2, z: 10, w: 0.5 });
        replace(plain);
        expect(terrains.previewBrush(entity, brush)).toBe(false);
        expect(Material.getUniform(instance, 'u_sculptBrush')).toBeUndefined();
    });
});

describe('Terrains.load', () => {
    it('counts what is still loading and the ground and paint held in memory', () => {
        const terrains = new Terrains();
        const field = flat(65);
        const source = new FieldSource(field, data, { width: 8, height: 8, pixels: new Uint8Array(256) }, null);
        const wrapped = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
        terrains.built_.set(1 as never, { loading: false, source: wrapped } as never);
        terrains.built_.set(2 as never, { loading: true, source: null } as never);
        expect(terrains.load()).toEqual({ loading: 1, cpuBytes: field.data.byteLength + 256, tiles: 0, unsaved: 0 });
    });
});

describe('GroundEdit', () => {
    it('keeps procedural paint when the selection masks the whole dab', () => {
        const source = new FieldSource(flat(65), data, null, null);
        const modified = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
        const remake = vi.fn();
        const edit = new GroundEdit({ remake }, source, modified, 100, 100);
        edit.begin();
        edit.paint(4, 0, 0, 5, 0.5, 1, false, undefined, { region: [40, 40, 45, 45] });
        edit.paint(4, 0, 0, 5, 0.5, 1, true);
        expect(edit.end()).toBeNull();
        expect(edit.splatmapPixels()).toEqual({ a: null, b: null });
        expect(remake).not.toHaveBeenCalled();
    });

    it('leaves procedural terrain paint in place when a dab has zero strength', () => {
        const source = new FieldSource(flat(65), data, null, null);
        const modified = new ModifiedSource(source, () => [], { x: 10, y: 0, z: 10 }, 1);
        const remade: unknown[] = [];
        const edit = new GroundEdit({ remake: bounds => remade.push(bounds) }, source, modified, 100, 100);
        edit.begin();
        edit.paint(4, 10, 10, 5, 0.5, 0);
        expect(edit.end()).toBeNull();
        expect(edit.splatmapPixels()).toEqual({ a: null, b: null });
        expect(remade).toEqual([]);
    });

    it('preserves secondary-only paint when adding the first weight map', () => {
        const b: Splat = { width: 65, height: 65, pixels: Uint8Array.from({ length: 65 * 65 * 4 }, (_, i) => i % 4 === 0 ? 64 : 0) };
        const source = new FieldSource(flat(65), data, null, null, undefined, b);
        const modified = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
        const edit = new GroundEdit({ remake: () => {} }, source, modified, 100, 100);
        const before = source.paint(20, 20, 25, 1);
        expect(before[4]).toBe(1);
        edit.begin();
        edit.paint(0, 0, 0, 5, 0.5, 1);
        const patch = edit.end()!;
        expect(source.paint(20, 20, 25, 1)).toEqual(before);
        expect(source.paint(0, 0, 25, 1)[4]).toBe(0);
        edit.apply(patch, 'before');
        expect(source.paint(0, 0, 25, 1)).toEqual(before);
    });

    it('paints mismatched splatmaps at their own resolutions and undoes both maps', () => {
        const a = { width: 9, height: 5, pixels: Uint8Array.from({ length: 9 * 5 * 4 }, (_, i) => i % 4 === 0 ? 255 : 0) };
        const b = { width: 33, height: 33, pixels: Uint8Array.from({ length: 33 * 33 * 4 }, (_, i) => i % 8 === 5 ? 200 : 0) };
        const source = new FieldSource(flat(65), data, a, null, undefined, b);
        const modified = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
        const edit = new GroundEdit({ remake: () => {} }, source, modified, 100, 100);
        const beforeA = a.pixels.slice(), beforeB = b.pixels.slice();
        edit.begin();
        edit.paint(1, 0, 0, 1, 0, 1, false, undefined, { weighted: 3 });
        edit.paint(4, 100 / 32, 0, 1, 0, 1, false, undefined, { weighted: 3 });
        const patch = edit.end()!;
        expect(edit.splatmapPixels()).toMatchObject({ a: { width: 9, height: 5 }, b: { width: 33, height: 33 } });
        expect([...a.pixels.subarray(88, 92)]).toEqual([0, 255, 0, 0]);
        expect(b.pixels[(16 * 33 + 17) * 4]).toBe(255);
        expect(b.pixels[(16 * 33 + 17) * 4 + 1]).toBe(200);
        expect(b.pixels[(16 * 33 + 16) * 4]).toBe(0);
        const afterA = a.pixels.slice(), afterB = b.pixels.slice();
        edit.apply(patch, 'before');
        expect(a.pixels).toEqual(beforeA);
        expect(b.pixels).toEqual(beforeB);
        edit.apply(patch, 'after');
        expect(a.pixels).toEqual(afterA);
        expect(b.pixels).toEqual(afterB);
    });

    const make = (): { edit: GroundEdit; field: Heightfield; remade: number[][] } => {
        const field = flat(65);
        const source = new FieldSource(field, data, null, null);
        const modified = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
        const remade: number[][] = [];
        return { edit: new GroundEdit({ remake: (b) => remade.push([...b]) }, source, modified, 100, 100), field, remade };
    };

    it('changes the ground a source answers and has the terrain make again only what the stroke reached', () => {
        const { edit, remade } = make();
        edit.sculpt(SculptMode.Raise, 0, 0, 10, 0.5, 5);
        expect(edit.heightAt(0, 0)).toBeCloseTo(25 + 5, 3);
        expect(edit.heightAt(40, 40)).toBeCloseTo(25, 3);
        expect(remade).toHaveLength(1);
        const [x0, z0, x1, z1] = remade[0]!;
        expect(x0).toBeLessThanOrEqual(-10);
        expect(x1).toBeLessThan(20);
        expect(z0).toBeLessThanOrEqual(-10);
        expect(z1).toBeLessThan(20);
    });

    it.each([false, true])('refreshes rectangular heightmap samples and their interpolation on stroke, undo and redo (smooth=%s)', smooth => {
        const field = { width: 129, height: 9, data: new Float32Array(129 * 9).fill(0.5) };
        const source = new FieldSource(field, { ...data, sizeX: 64, sizeZ: 128, smooth }, null, null);
        const modified = new ModifiedSource(source, () => [], { x: 6, y: 0, z: -4 }, 1);
        const remake = vi.fn();
        const edit = new GroundEdit({ remake }, source, modified, 64, 128);
        const padX = smooth ? 1 : 0.5, padZ = smooth ? 32 : 16;
        // The next row is 16 units away, even though columns are only half a unit apart.
        const bounds = [6 - 0.5 - padX, -20 - padZ, 6 + 0.5 + padX, -20 + padZ];
        edit.begin();
        edit.sculpt(SculptMode.Raise, 6, -20, 0.8, 0.5, 5);
        const patch = edit.end()!;
        edit.apply(patch, 'before');
        edit.apply(patch, 'after');
        expect(remake.mock.calls).toEqual([[bounds], [bounds], [bounds]]);
    });

    it('refreshes each axis of a rectangular splatmap on paint and undo', () => {
        const source = new FieldSource(flat(65), { ...data, sizeX: 64, sizeZ: 128, smooth: true },
            { width: 129, height: 9, pixels: new Uint8Array(129 * 9 * 4) }, null);
        const modified = new ModifiedSource(source, () => [], { x: 6, y: 0, z: -4 }, 1);
        const remake = vi.fn();
        const edit = new GroundEdit({ remake }, source, modified, 64, 128);
        edit.begin();
        edit.paint(3, 6, -20, 0.8, 0.5, 1);
        edit.apply(edit.end()!, 'before');
        expect(remake.mock.calls).toEqual([[[5, -36, 7, -4]], [[5, -36, 7, -4]]]);
    });

    it.each([SculptMode.Raise, SculptMode.Clay])('undoes and redoes a full stroke in sculpt mode %i', mode => {
        const { edit, field } = make();
        edit.begin();
        edit.sculpt(mode, 0, 0, 10, 0.5, 5);
        edit.sculpt(mode, 12, 0, 10, 0.5, 5);
        const patch = edit.end();
        expect(patch).not.toBeNull();
        const peak = Float32Array.from(field.data);
        edit.apply(patch!, 'before');
        expect(Array.from(field.data).every((v) => v === 0.5)).toBe(true);
        edit.apply(patch!, 'after');
        expect(Array.from(field.data)).toEqual(Array.from(peak));
    });

    it('makes a splatmap on the first paint and gives it up on undo', () => {
        const { edit } = make();
        expect(edit.splatmapPixels().a).toBeNull();
        edit.begin();
        edit.paint(3, 0, 0, 10, 0.5, 1);
        const patch = edit.end();
        const a = edit.splatmapPixels().a!;
        expect(a).not.toBeNull();
        const mid = ((a.height >> 1) * a.width + (a.width >> 1)) * 4;
        expect(a.pixels[mid + 3]).toBe(255);
        edit.apply(patch!, 'before');
        expect(a.pixels[mid + 3]).toBe(0);
    });

    it('copies nothing of the ground to begin a stroke', () => {
        const { edit, field } = make();
        const slice = vi.spyOn(field.data, 'slice');
        edit.begin();
        edit.sculpt(SculptMode.Raise, 0, 0, 5, 0.5, 5);
        edit.end();
        expect(slice).not.toHaveBeenCalled();
    });

    it('keeps what a diagonal stroke touched, not the square round it', () => {
        const field = flat(513);
        const source = new FieldSource(field, data, null, null);
        const modified = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
        const edit = new GroundEdit({ remake: () => {} }, source, modified, 100, 100);
        edit.begin();
        for (let t = -45; t <= 45; t += 2) edit.sculpt(SculptMode.Raise, t, t, 2, 0.5, 5);
        const patch = edit.end()!;
        const { rect, tiles } = patch.heights!;
        const kept = tiles.reduce((n, tile) => n + tile.before.length, 0);
        expect(kept).toBeLessThan((rect.i1 - rect.i0 + 1) * (rect.j1 - rect.j0 + 1) / 3);
        const peak = Float32Array.from(field.data);
        edit.apply(patch, 'before');
        expect(field.data.every((v) => v === 0.5)).toBe(true);
        edit.apply(patch, 'after');
        expect(field.data).toEqual(peak);
    });

    it('takes a first paint back to the ground it was laid over', () => {
        const { edit } = make();
        const untouched = new FieldSource(flat(65), data, null, null);
        const ground = untouched.ensureSplats(false).a.pixels;
        edit.begin();
        edit.paint(2, 0, 0, 10, 0.5, 1);
        const patch = edit.end()!;
        edit.apply(patch, 'before');
        expect(edit.splatmapPixels().a!.pixels).toEqual(ground);
    });

    it('encodes heights as sixteen bits across red and green', () => {
        const f = flat(2, 0);
        f.data[1] = 1; f.data[2] = 0.5;
        const px = encodeHeightmap(f);
        expect(Array.from(px.slice(4, 8))).toEqual([255, 255, 0, 255]);
        const v = (px[8]! << 8) | px[9]!;
        expect(v).toBe(Math.round(0.5 * 65535));
    });
});
