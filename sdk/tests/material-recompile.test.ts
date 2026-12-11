// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Material, initMaterialAPI, shutdownMaterialAPI } from '../src/render/material';
import type { ESEngineModule } from '../src/wasm';
import { ownedAssetLease } from '../src/asset/AssetLease';
import { MaterialShaderSource } from '../src/asset/loaders/MaterialShaderAssetLoader';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';

const SOURCE = `#pragma switch USE_FOG
#pragma switch USE_RIM default(on)
#pragma param u_a float(1)
`;

describe('a material switching to another permutation of its shader', () => {
    let define: ReturnType<typeof vi.fn>;
    let compileShader: ReturnType<typeof vi.fn>;
    let compiled: string[][];

    beforeEach(() => {
        define = vi.fn();
        compileShader = vi.fn();
        compiled = [];
        const resourceManager = { createShader: vi.fn().mockReturnValue(1), releaseShader: vi.fn() };
        initResourceManager(resourceManager as never);
        initMaterialAPI({
            getResourceManager: () => resourceManager,
            material_compileEsshader: compileShader,
            material_define: define,
            material_setUniform: vi.fn(),
            material_setTexture: vi.fn(),
            material_undefine: vi.fn(),
        } as unknown as ESEngineModule);
    });
    afterEach(() => {
        shutdownMaterialAPI();
        shutdownResourceManager();
    });

    /** A source whose permutations get a handle each, as the loader's does. */
    const program = (features: string[]) => {
        const handles = new Map<string, number>();
        const compile = (f: string[]): number => {
            const key = f.join(',');
            let h = handles.get(key);
            if (h === undefined) {
                h = 100 + handles.size;
                handles.set(key, h);
                compiled.push(f);
                Material.noteProgram(h, f, SOURCE, compile);
            }
            return h;
        };
        return compile(features);
    };

    it('takes the permutation with the switch applied, and keeps the parameters it had', () => {
        const base = program([]);
        const m = Material.create({ shader: base, uniforms: { u_a: 3 } });
        define.mockClear();
        expect(Material.recompile(m, { USE_FOG: true })).toBe(true);
        expect(compiled).toEqual([[], ['USE_FOG']]);
        expect(Material.get(m)!.shader).not.toBe(base);
        expect(define).toHaveBeenCalledTimes(1);
        expect(Material.getUniform(m, 'u_a')).toBe(3);
        expect(Material.getSwitch(m, 'USE_FOG')).toBe(true);
    });

    it('leaves out a switch the shader never declared, and changes nothing when that is all there was', () => {
        const base = program([]);
        const m = Material.create({ shader: base });
        define.mockClear();
        expect(Material.recompile(m, { USE_BATCHING: true })).toBe(false);
        expect(Material.get(m)!.shader).toBe(base);
        expect(define).not.toHaveBeenCalled();
        expect(Material.getSwitch(m, 'USE_BATCHING')).toBe(true);
    });

    it('builds on the permutation it is already in, and can switch back', () => {
        const m = Material.create({ shader: program([]) });
        Material.recompile(m, { USE_FOG: true });
        Material.recompile(m, { USE_RIM: true });
        expect(compiled.at(-1)).toEqual(['USE_FOG', 'USE_RIM']);
        const both = Material.get(m)!.shader;
        Material.recompile(m, { USE_FOG: false });
        expect(compiled.at(-1)).toEqual(['USE_RIM']);
        expect(Material.get(m)!.shader).not.toBe(both);
    });

    it('retains active shader features when an instance changes a declared switch', () => {
        const base = program(['MESH_STYLE']);
        const parent = Material.create({ shader: base });
        const instance = Material.createInstance(parent);

        expect(Material.recompile(instance, { UNKNOWN_SWITCH: true })).toBe(false);
        expect(Material.getShader(instance)).toBe(base);
        expect(Material.recompile(instance, { USE_FOG: true, MESH_STYLE: false })).toBe(true);
        expect(compiled).toEqual([['MESH_STYLE'], ['MESH_STYLE', 'USE_FOG']]);
        expect(Material.getShader(parent)).toBe(base);
    });

    it('keeps the previous permutation and switches when a runtime variant fails to compile', () => {
        compileShader.mockImplementation((_source, features) => features === '' ? 1 : features === 'USE_RIM' ? 2 : 0);
        const source = new MaterialShaderSource('surface.esshader', SOURCE);
        const material = Material.create({ shader: source.compileDocument({}) });
        define.mockClear();

        expect(Material.recompile(material, { USE_FOG: true, USE_RIM: true })).toBe(false);
        expect(Material.getShader(material)).toBe(1);
        expect(Material.getSwitch(material, 'USE_FOG')).toBe(false);
        expect(Material.getSwitch(material, 'USE_RIM')).toBe(false);
        expect(define).not.toHaveBeenCalled();
        expect(() => source.compileDocument({ USE_FOG: true })).toThrow('Failed to compile material shader: surface.esshader');

        expect(Material.recompile(material, { USE_RIM: true })).toBe(true);
        expect(Material.getShader(material)).toBe(2);
        expect(Material.getSwitch(material, 'USE_RIM')).toBe(true);
    });

    it('switches an instance for itself and leaves its parent and siblings on theirs', () => {
        const base = program([]);
        const parent = Material.create({ shader: base });
        const mine = Material.createInstance(parent);
        const sibling = Material.createInstance(parent);
        expect(Material.recompile(mine, { USE_FOG: true })).toBe(true);
        expect(Material.get(parent)!.shader).toBe(base);
        expect(Material.getRenderState(mine)!.shader).not.toBe(base);
        expect(Material.getRenderState(sibling)!.shader).toBe(base);
    });

    it('builds a descendant permutation on the nearest override across a deep chain', () => {
        const root = Material.create({ shader: program([]) });
        const variant = Material.createInstance(root);
        expect(Material.recompile(variant, { USE_FOG: true })).toBe(true);
        let descendent = variant;
        for (let i = 0; i < 20; i++) descendent = Material.createInstance(descendent);
        expect(Material.getShader(descendent)).toBe(Material.getShader(variant));
        expect(Material.recompile(descendent, { USE_RIM: true })).toBe(true);
        expect(compiled.at(-1)).toEqual(['USE_FOG', 'USE_RIM']);
    });

    it('exports the current variant of the nearest shader owner', () => {
        const root = Material.create({ shader: program(['MESH_STYLE', 'USE_FOG']) });
        const variant = Material.createInstance(root);
        const leaf = Material.createInstance(variant);
        expect(Material.recompile(leaf, { USE_FOG: true })).toBe(false);
        expect(Material.recompile(variant, { USE_FOG: false, USE_RIM: true, MESH_STYLE: false })).toBe(true);

        const asset = Material.toAssetData(leaf, 'surface.esshader');
        expect(asset?.switches).toEqual({ MESH_STYLE: true, USE_RIM: true });
        expect(Material.toAssetData(leaf, 'surface.esshader', 'parent.esmaterial')?.switches).toBeUndefined();
        Material.setSwitch(leaf, 'USE_RIM', false);
        expect(Material.toAssetData(leaf, 'surface.esshader')?.switches).toEqual({ MESH_STYLE: true, USE_RIM: false });
        expect(Material.recompile(leaf, { USE_RIM: true })).toBe(false);
        expect(Material.toAssetData(leaf, 'surface.esshader')?.switches).toEqual({ MESH_STYLE: true, USE_RIM: true });
    });

    it('exports a direct compilation using the original feature list', () => {
        compileShader.mockReturnValue(4);
        const features = ['USE_FOG'];
        const parent = Material.create({ shader: Material.compileShader(SOURCE, features) });
        features.push('USE_RIM');
        const leaf = Material.createInstance(parent);
        expect(Material.toAssetData(leaf, 'surface.esshader')?.switches).toEqual({ USE_FOG: true });
    });

    it('keeps an inherited program source alive when a local permutation outlives the parent program', () => {
        const parent = Material.create({ shader: 1 });
        const dispose = vi.fn();
        Material.applyState(parent, { program: { handle: program([]), lease: ownedAssetLease('first', 1, {}, dispose) } });
        const child = Material.createInstance(parent);
        expect(Material.recompile(child, { USE_FOG: true })).toBe(true);
        const childProgram = Material.getShader(child);
        Material.applyState(parent, { program: { handle: 2, lease: ownedAssetLease('second', 2, {}, vi.fn()) } });
        expect(Material.getShader(child)).toBe(childProgram);
        expect(dispose).not.toHaveBeenCalled();
        Material.release(child);
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('answers false for a material whose shader was not compiled from a source', () => {
        const m = Material.create({ shader: 1 });
        expect(Material.recompile(m, { USE_FOG: true })).toBe(false);
    });
});
