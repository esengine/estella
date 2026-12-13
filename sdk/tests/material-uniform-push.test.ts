// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Material, clearMaterialUniforms, initMaterialAPI, materialRevision, setRuntimeMaterialUniform, shutdownMaterialAPI } from '../src/render/material';
import type { ESEngineModule } from '../src/wasm';
import { ownedAssetLease } from '../src/asset/AssetLease';
import { MaterialAssetLoader } from '../src/asset/loaders/MaterialAssetLoader';
import type { LoadContext } from '../src/asset/AssetLoader';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { WEATHER_CLEAR, WEATHER_NONE, WEATHER_RAIN, WEATHER_STORM, WeatherDrive } from '../src/postprocess/weather';
import { resetWeatherSystem, weatherSystem } from '../src/postprocess/weatherSystem';
import { followRenderOrigin, setRenderOriginStep } from '../src/render/renderOrigin';
import { updateTerrainMeshProjection } from '../src/terrain/terrainMeshProjection';
import { TextureWrap } from '../src/render/textureParams';

function createMock() {
    const resourceManager = { createShader: vi.fn().mockReturnValue(1), releaseShader: vi.fn(), getTextureWrap: vi.fn((): number => TextureWrap.Repeat) };
    return {
        getResourceManager: vi.fn(() => resourceManager),
        resourceManager,
        material_compileEsshader: vi.fn().mockReturnValue(7),
        material_define: vi.fn(),
        material_setUniform: vi.fn(),
        material_setTexture: vi.fn(),
        material_undefine: vi.fn(),
    };
}

describe('writing one uniform of a material', () => {
    let mock: ReturnType<typeof createMock>;

    beforeEach(() => {
        mock = createMock();
        initResourceManager(mock.resourceManager as never);
        initMaterialAPI(mock as unknown as ESEngineModule);
    });
    afterEach(() => {
        shutdownMaterialAPI();
        shutdownResourceManager();
    });

    const made = (uniforms: Record<string, number | { x: number; y: number }> = { u_a: 1, u_b: 2, u_c: { x: 1, y: 2 } }) =>
        Material.create({ shader: 1, uniforms } as never);

    it('sends the one value that changed, not the whole material again', () => {
        const m = made();
        mock.material_define.mockClear();
        mock.material_setUniform.mockClear();
        Material.setUniform(m, 'u_a', 5);
        expect(mock.material_setUniform).toHaveBeenCalledTimes(1);
        expect(mock.material_setUniform).toHaveBeenCalledWith(m, 'u_a', 1, 5, 0, 0, 0);
        expect(mock.material_define).not.toHaveBeenCalled();
        expect(Material.getUniform(m, 'u_a')).toBe(5);
    });

    it('sends nothing for the number the engine already holds', () => {
        const m = made();
        mock.material_setUniform.mockClear();
        Material.setUniform(m, 'u_a', 1);
        Material.setUniform(m, 'u_c', { x: 1, y: 2 });
        expect(mock.material_setUniform).not.toHaveBeenCalled();
    });

    it('records equal depth overrides and submits only effective changes', () => {
        const parent = made();
        const child = Material.createInstance(parent);
        const inherits = Material.createInstance(parent);
        const revision = materialRevision(child);
        mock.material_define.mockClear();
        mock.material_setUniform.mockClear();

        Material.setDepthWrite(child, true);
        expect(Material.toAssetData(child, '', 'parent.esmaterial')?.depthWrite).toBe(true);
        expect(materialRevision(child)).toBe(revision);
        expect(mock.material_define).not.toHaveBeenCalled();

        Material.setDepthWrite(parent, false);
        Material.setDepthWrite(parent, false);
        expect(mock.material_define.mock.calls).toEqual([[parent, 1, 0, 0, 0], [inherits, 1, 0, 0, 0]]);
        expect(mock.material_setUniform).not.toHaveBeenCalled();
    });

    it('compares reused vectors and arrays to the components last sent to the engine', () => {
        const m = made();
        const value = { x: 1, y: 2, z: 3, w: 4 };
        Material.setUniform(m, 'u_c', value);
        mock.material_setUniform.mockClear();

        Material.setUniform(m, 'u_c', [1, 2, 3, 4, 5]);
        Material.setUniform(m, 'u_c', value);
        expect(mock.material_setUniform).not.toHaveBeenCalled();
        expect(Material.getUniform(m, 'u_c')).toBe(value);

        value.w = 6;
        Material.setUniform(m, 'u_c', value);
        expect(mock.material_setUniform).toHaveBeenCalledTimes(1);
        expect(mock.material_setUniform).toHaveBeenCalledWith(m, 'u_c', 4, 1, 2, 3, 6);
    });

    it('changes resolved revisions only along branches that receive a new uniform value', () => {
        const parent = made();
        const inheriting = Material.createInstance(parent);
        const overriding = Material.createInstance(parent);
        Material.setUniform(overriding, 'u_a', 9);
        const previous = [parent, inheriting, overriding].map(materialRevision);
        Material.setUniform(parent, 'u_a', 1);
        expect([parent, inheriting, overriding].map(materialRevision)).toEqual(previous);
        Material.setUniform(parent, 'u_a', 2);
        expect(materialRevision(parent)).toBeGreaterThan(previous[0]!);
        expect(materialRevision(inheriting)).toBeGreaterThan(previous[1]!);
        expect(materialRevision(overriding)).toBe(previous[2]);
    });

    it('restores inherited and default uniforms without clearing unrelated overrides', () => {
        const parent = made({ u_a: 1 });
        const child = Material.createInstance(parent);
        const grandchild = Material.createInstance(child);
        Material.setUniform(child, 'u_a', 4);
        Material.setUniform(child, 'u_b', 5);
        Material.setUniform(child, 'u_c', 6);
        mock.material_undefine.mockClear();
        clearMaterialUniforms(child, ['u_a', 'u_b']);
        expect(mock.material_undefine.mock.calls).toEqual([[child], [grandchild]]);
        expect(Material.getUniform(grandchild, 'u_a')).toBe(1);
        expect(Material.getUniform(grandchild, 'u_b')).toBeUndefined();
        expect(Material.getUniform(grandchild, 'u_c')).toBe(6);
        Material.setUniform(parent, 'u_a', 9);
        expect(Material.getUniform(grandchild, 'u_a')).toBe(9);
    });

    it('restores material wind inheritance and keeps authored edits when the wind stops or resets', () => {
        setEditorMode(false);
        setPlayMode(true);
        const shader = Material.compileShader('#pragma param u_swayWind float default(1)');
        const parent = Material.create({ shader });
        const child = Material.createInstance(parent);
        Material.setUniform(child, 'u_swayWind', 0.4);
        const system = weatherSystem as unknown as { _fn: (...args: unknown[]) => void };
        const tick = (preset: number) => system._fn(
            [[1, { preset, target: WEATHER_NONE, progress: 0, duration: 0, sequence: '', hold: 8, drive: WeatherDrive.Wind }]],
            [], { delta: 1 / 60 },
        );
        try {
            tick(WEATHER_STORM);
            expect(Material.getUniform(parent, 'u_swayWind')).toBe(3.2);
            expect(Material.getUniform(child, 'u_swayWind')).toBe(3.2);
            expect(Material.toAssetData(parent, 'builtin:foliage')?.properties).toEqual({});
            expect(Material.toAssetData(child, 'builtin:foliage')?.properties).toEqual({ u_swayWind: 0.4 });
            tick(WEATHER_CLEAR);
            expect(Material.get(parent)?.uniforms.has('u_swayWind')).toBe(false);
            expect(Material.getUniform(child, 'u_swayWind')).toBe(0.4);

            tick(WEATHER_STORM);
            // This edit is numerically indistinguishable from the storm's temporary value.
            Material.setUniform(parent, 'u_swayWind', 3.2);
            tick(WEATHER_STORM);
            expect(Material.getUniform(parent, 'u_swayWind')).toBe(3.2);
            expect(Material.toAssetData(parent, 'builtin:foliage')?.properties).toEqual({ u_swayWind: 3.2 });
            resetWeatherSystem();
            expect(Material.getUniform(parent, 'u_swayWind')).toBe(3.2);
            expect(Material.getUniform(child, 'u_swayWind')).toBe(0.4);
        } finally {
            resetWeatherSystem();
            setPlayMode(false);
        }
    });

    it('keeps runtime input live across an authored reload and omits it when flattening an instance for saving', () => {
        const parent = made({ u_a: 1 });
        const child = Material.createInstance(parent);
        setRuntimeMaterialUniform(parent, 'u_a', 3);
        Material.applyState(parent, { uniforms: { u_a: 9 } });
        expect(Material.getUniform(child, 'u_a')).toBe(3);
        expect(Material.toAssetData(child, 'shader.esshader')?.properties.u_a).toBe(9);

        const replacement = createMock();
        initMaterialAPI(replacement as unknown as ESEngineModule);
        setRuntimeMaterialUniform(parent, 'u_a', 3);
        expect(replacement.material_setUniform.mock.calls).toContainEqual([child, 'u_a', 1, 3, 0, 0, 0]);
        setRuntimeMaterialUniform(parent, 'u_a', undefined);
        expect(Material.getUniform(child, 'u_a')).toBe(9);
    });

    it('refreshes cached terrain phases on sampler, inherited material and origin changes', () => {
        const shader = Material.compileShader([
            '#pragma param u_terrainPages float', '#pragma param u_groundMeshFrame float',
            '#pragma param u_groundNearX0 vec4', '#pragma param u_layer0 texture', '#pragma param u_tile0 float',
        ].join('\n'));
        const parent = Material.create({ shader, uniforms: { u_layer0: Material.tex(13), u_tile0: 8 } });
        const child = Material.createInstance(parent);
        const phase = () => Material.getUniform(child, 'u_groundNearX0');
        setRenderOriginStep(1);
        const uniform = vi.spyOn(Material, 'getUniform');
        try {
            followRenderOrigin(1003, 0, 0);
            updateTerrainMeshProjection();
            expect(phase()).toMatchObject({ x: 0.375 });

            uniform.mockClear();
            mock.resourceManager.getTextureWrap.mockClear();
            updateTerrainMeshProjection();
            expect(uniform).not.toHaveBeenCalled();
            expect(mock.resourceManager.getTextureWrap.mock.calls).toEqual([[13]]);

            mock.resourceManager.getTextureWrap.mockReturnValue(TextureWrap.ClampToEdge);
            updateTerrainMeshProjection();
            expect(phase()).toMatchObject({ x: 125.375 });
            mock.resourceManager.getTextureWrap.mockReturnValue(TextureWrap.MirroredRepeat);
            Material.setUniform(parent, 'u_tile0', 16);
            updateTerrainMeshProjection();
            expect(phase()).toMatchObject({ x: 0.6875 });

            followRenderOrigin(1005, 0, 0);
            updateTerrainMeshProjection();
            expect(phase()).toMatchObject({ x: 0.8125 });

            const replacement = createMock();
            initMaterialAPI(replacement as unknown as ESEngineModule);
            updateTerrainMeshProjection();
            expect(replacement.material_setUniform.mock.calls).toContainEqual([child, 'u_groundMeshFrame', 1, 1, 0, 0, 0]);

            Material.setUniform(parent, 'u_terrainPages', 1);
            updateTerrainMeshProjection();
            expect(phase()).toBeUndefined();
            Material.setUniform(parent, 'u_terrainPages', 0);
            updateTerrainMeshProjection();
            expect(phase()).toMatchObject({ x: 0.8125 });
        } finally {
            uniform.mockRestore();
            setRenderOriginStep(0);
            updateTerrainMeshProjection();
        }
        expect(phase()).toBeUndefined();
    });

    it('uses the same wind bindings until materials or their shader declarations change', () => {
        setEditorMode(false);
        setPlayMode(true);
        mock.material_compileEsshader.mockReturnValueOnce(8);
        const windShader = Material.compileShader('#pragma param u_swayWind float default(1)');
        const otherShader = Material.compileShader('#pragma param u_tint float default(0)');
        const parent = Material.create({ shader: windShader });
        const system = weatherSystem as unknown as { _fn: (...args: unknown[]) => void };
        const tick = (preset = WEATHER_STORM) => system._fn(
            [[1, { preset, target: WEATHER_NONE, progress: 0, duration: 0, sequence: '', hold: 8, drive: WeatherDrive.Wind }]],
            [], { delta: 1 / 60 },
        );
        const scans = vi.spyOn(Material, 'materialsDeclaring');
        try {
            tick();
            tick();
            tick(WEATHER_RAIN);
            expect(scans).toHaveBeenCalledTimes(1);
            expect(Material.getUniform(parent, 'u_swayWind')).toBe(1.9);
            const child = Material.createInstance(parent);
            tick(WEATHER_RAIN);
            expect(scans).toHaveBeenCalledTimes(2);
            expect(Material.getUniform(child, 'u_swayWind')).toBe(1.9);
            expect(Material.get(child)?.runtimeUniforms_?.get('u_swayWind')).toBe(1.9);

            Material.applyState(parent, { program: { handle: otherShader, lease: ownedAssetLease('other', 1, {}, vi.fn()) } });
            tick(WEATHER_RAIN);
            expect(scans).toHaveBeenCalledTimes(3);
            expect(Material.getUniform(parent, 'u_swayWind')).toBeUndefined();
            expect(Material.getUniform(child, 'u_swayWind')).toBeUndefined();
        } finally {
            scans.mockRestore();
            resetWeatherSystem();
            setPlayMode(false);
        }
    });

    it('sees a reused object that was edited between two writes', () => {
        const m = made();
        const v = { x: 1, y: 2 };
        Material.setUniform(m, 'u_c', v);
        mock.material_setUniform.mockClear();
        v.x = 9;
        Material.setUniform(m, 'u_c', v);
        expect(mock.material_setUniform).toHaveBeenCalledWith(m, 'u_c', 2, 9, 2, 0, 0);
    });

    it('resends only changed batch uniforms on the same shader and all uniforms on shader replacement', () => {
        const color = { x: 1, y: 2 };
        const parent = made({ u_a: 1, u_b: 2, u_c: color });
        const child = Material.createInstance(parent);
        const sibling = Material.createInstance(parent);
        Material.setUniform(sibling, 'u_c', { x: 7, y: 8 });
        mock.material_setUniform.mockClear();
        mock.material_define.mockClear();

        color.x = 9;
        Material.applyState(parent, { uniforms: { u_a: 1, u_b: 2, u_c: color } });
        expect(mock.material_setUniform.mock.calls).toEqual([
            [parent, 'u_c', 2, 9, 2, 0, 0],
            [child, 'u_c', 2, 9, 2, 0, 0],
        ]);
        expect(mock.material_define).not.toHaveBeenCalled();
        mock.material_setUniform.mockClear();
        const program = { handle: 2, lease: ownedAssetLease('new-shader', 1, {}, vi.fn()) };
        Material.applyState(parent, { program, uniforms: { u_a: 1, u_b: 2, u_c: color } });
        expect(mock.material_setUniform).toHaveBeenCalledTimes(9);
        expect(mock.material_define).toHaveBeenCalledTimes(3);
        expect(mock.material_setUniform).toHaveBeenCalledWith(sibling, 'u_c', 2, 7, 8, 0, 0);
    });

    it('preserves signed zero and uploads the full snapshot after reconnecting', () => {
        const material = made({ u_a: 0, u_b: 2 });
        mock.material_setUniform.mockClear();
        Material.applyState(material, { uniforms: { u_a: -0, u_b: 2 } });
        expect(mock.material_setUniform.mock.calls).toEqual([[material, 'u_a', 1, -0, 0, 0, 0]]);

        const replacement = createMock();
        initMaterialAPI(replacement as unknown as ESEngineModule);
        Material.applyState(material, { uniforms: { u_a: -0, u_b: 2 } });
        expect(replacement.material_setUniform).toHaveBeenCalledTimes(2);
        expect(replacement.material_define).toHaveBeenCalledTimes(1);
    });

    it('reaches an instance that inherits the value and leaves one that overrides it', () => {
        const parent = made();
        const inheriting = Material.createInstance(parent);
        const overriding = Material.createInstance(parent);
        Material.setUniform(overriding, 'u_a', 7);
        mock.material_setUniform.mockClear();
        Material.setUniform(parent, 'u_a', 3);
        const hit = mock.material_setUniform.mock.calls.map((c) => c[0]);
        expect(hit).toContain(parent);
        expect(hit).toContain(inheriting);
        expect(hit).not.toContain(overriding);
        expect(Material.getUniform(overriding, 'u_a')).toBe(7);
        expect(Material.getUniform(inheriting, 'u_a')).toBe(3);
    });

    it('reads the nearest uniform override through deep inheritance and falls back after Reset', () => {
        const root = Material.create({ shader: 1, uniforms: { u_gain: 0.5, u_map: Material.tex(12) } });
        const variant = Material.createInstance(root);
        Material.setUniform(variant, 'u_gain', 0);
        let leaf = variant;
        for (let i = 0; i < 20; i++) leaf = Material.createInstance(leaf);
        expect(Material.getUniform(leaf, 'u_gain')).toBe(0);
        expect(Material.getUniform(leaf, 'u_map')).toEqual(Material.tex(12));
        expect(Material.getUniform(leaf, 'u_unset')).toBeUndefined();
        Material.applyState(variant, {});
        expect(Material.getUniform(leaf, 'u_gain')).toBe(0.5);
        Material.release(root);
        expect(Material.getUniform(leaf, 'u_map')).toBeUndefined();
    });

    it('sends only the changed texture to the material and instances that inherit it', () => {
        const m = Material.create({ shader: 1, uniforms: { u_tex: Material.tex(3), u_other: Material.tex(9), u_gain: 1 } });
        const child = Material.createInstance(m);
        const overriding = Material.createInstance(m);
        Material.setUniform(overriding, 'u_tex', Material.tex(8));
        mock.material_define.mockClear();
        mock.material_setUniform.mockClear();
        mock.material_setTexture.mockClear();
        Material.setUniform(m, 'u_tex', Material.tex(4));
        Material.setUniform(m, 'u_tex', Material.tex(4));
        expect(mock.material_setTexture.mock.calls).toEqual([[m, 'u_tex', 4], [child, 'u_tex', 4]]);
        expect(mock.material_define).not.toHaveBeenCalled();
        expect(mock.material_setUniform).not.toHaveBeenCalled();
        expect(Material.getUniform(overriding, 'u_tex')).toEqual(Material.tex(8));
    });

    it('uploads the material and its textures on the first write after reconnecting', () => {
        const material = Material.create({ shader: 1, uniforms: { u_tex: Material.tex(3), u_other: Material.tex(9), u_gain: 1 } });
        const replacement = createMock();
        initMaterialAPI(replacement as unknown as ESEngineModule);
        Material.setUniform(material, 'u_tex', Material.tex(4));
        expect(replacement.material_define).toHaveBeenCalledTimes(1);
        expect(replacement.material_setTexture.mock.calls).toEqual([[material, 'u_tex', 4], [material, 'u_other', 9]]);
        expect(replacement.material_setUniform).toHaveBeenCalledTimes(1);
    });

    it('refreshes immediate draw caches when only the texture slot changes', () => {
        const material = Material.create({ shader: 1, uniforms: { u_tex: Material.tex(3) } });
        const child = Material.createInstance(material);
        Material.get(material)!.dirty_ = Material.get(child)!.dirty_ = false;
        mock.material_setTexture.mockClear();
        Material.setUniform(material, 'u_tex', Material.tex(3, 0));
        expect(Material.get(material)!.dirty_).toBe(true);
        expect(Material.get(child)!.dirty_).toBe(true);
        expect(Material.getUniform(child, 'u_tex')).toEqual(Material.tex(3, 0));
        expect(mock.material_setTexture).not.toHaveBeenCalled();
    });

    it('uses the shader texture default for a saved zero override while preserving scalar zero', () => {
        const shader = Material.compileShader('#pragma domain Unlit\n#pragma param u_tex texture default(white)\n#pragma param u_gain float');
        const parent = Material.create({ shader, uniforms: { u_tex: Material.tex(9), u_gain: 1 } });
        const generated = {
            version: '1.0', type: 'material' as const, shader: '', instanceOf: 'parent.esmaterial',
            properties: { u_tex: 0, u_gain: 0 },
        };
        const child = Material.createFromAsset(generated, 0, parent);

        expect(mock.material_setTexture).toHaveBeenLastCalledWith(child, 'u_tex', 0);
        expect(Material.getUniform(child, 'u_tex')).toEqual(Material.tex(0));
        expect(Material.getUniform(child, 'u_gain')).toBe(0);
        expect(Material.toAssetData(child, '', 'parent.esmaterial')?.properties).toEqual(generated.properties);
        Material.setUniform(parent, 'u_tex', Material.tex(10));
        expect(Material.getUniform(child, 'u_tex')).toEqual(Material.tex(0));
    });

    it('switches a live base and its instances before releasing the previous shader source', () => {
        const base = Material.create({ shader: 1, uniforms: { u_gain: 0.25 } });
        const child = Material.createInstance(base);
        const dispose = vi.fn(() => {
            expect(Material.getShader(base)).toBe(3);
            expect(Material.getShader(child)).toBe(3);
        });
        const first = ownedAssetLease('first', 1, {}, dispose);
        const second = ownedAssetLease('second', 2, {}, vi.fn());
        Material.applyState(base, { uniforms: { u_gain: 0.5 }, program: { handle: 2, lease: first } });
        expect(Material.getShader(child)).toBe(2);
        Material.applyState(base, { uniforms: { u_gain: 0.75 }, program: { handle: 3, lease: second } });
        expect(Material.getUniform(child, 'u_gain')).toBe(0.75);
        expect(dispose).toHaveBeenCalledTimes(1);
        Material.release(child);
        Material.release(base);
        expect(second.retain()).toBeNull();
    });

    it('reports the current inherited shader and declarations when the parent file has an older program', async () => {
        mock.material_compileEsshader.mockReturnValueOnce(7).mockReturnValueOnce(8);
        const old = Material.compileShader('#pragma param u_old float');
        const next = Material.compileShader('#pragma param u_current float');
        const parent = Material.create({ shader: old });
        const existing = Material.createInstance(parent);
        expect(Material.materialsDeclaring('u_old')).toEqual([parent, existing]);
        expect(Material.materialsDeclaring('u_current')).toEqual([]);
        Material.applyState(parent, { program: { handle: next, lease: ownedAssetLease('updated', 1, {}, vi.fn()) } });
        const loader = new MaterialAssetLoader();
        const ctx = {
            loadText: async () => JSON.stringify({ type: 'material', instanceOf: 'parent.esmaterial', properties: {} }),
            catalog: { getBuildPath: (path: string) => path },
            acquireAsset: async () => ({ value: { handle: parent, shaderHandle: old } }),
        } as unknown as LoadContext;
        const loaded = await loader.load('child.esmaterial', ctx);
        expect(loaded.shaderHandle).toBe(next);
        expect(Material.materialsDeclaring('u_current')).toEqual([parent, existing, loaded.handle]);
        Material.materialsDeclaring('u_current').reverse().pop();
        expect(Material.materialsDeclaring('u_current')).toEqual([parent, existing, loaded.handle]);
        expect(Material.materialsDeclaring('u_old')).toEqual([]);
        Material.applyState(parent, { program: { handle: old, lease: ownedAssetLease('restored', 2, {}, vi.fn()) } });
        expect(loaded.shaderHandle).toBe(old);
        expect(Material.materialsDeclaring('u_current')).toEqual([]);
        expect(Material.materialsDeclaring('u_old')).toEqual([parent, existing, loaded.handle]);
        Material.release(existing);
        expect(Material.materialsDeclaring('u_old')).toEqual([parent, loaded.handle]);
        Material.releaseAll();
        expect(Material.materialsDeclaring('u_old')).toEqual([]);
    });

    it('leaves the engine holding exactly what a full flush would, after any sequence of writes', () => {
        // The engine's store, as the mock sees it: the last value written per (material, name), forgotten on undefine.
        const engine = new Map<string, string>();
        mock.material_setUniform.mockImplementation((id: number, name: string, arity: number, a: number, b: number, c: number, d: number) => {
            engine.set(`${id}|${name}`, `${arity}:${a},${b},${c},${d}`);
        });
        mock.material_undefine.mockImplementation((id: number) => {
            for (const key of [...engine.keys()]) if (key.startsWith(`${id}|`)) engine.delete(key);
        });
        const root = made({ u_a: 1, u_b: 2, u_c: { x: 1, y: 2 }, u_d: 4 });
        const c1 = Material.createInstance(root);
        const c2 = Material.createInstance(root);
        const g = Material.createInstance(c1);
        const all = [root, c1, c2, g];
        const names = ['u_a', 'u_b', 'u_c', 'u_d'];
        let seed = 12345;
        const rnd = (n: number): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 16) % n; };
        // One edited-and-rewritten object per material: the same object handed to two materials and then edited is held by both, and which of them
        // sees the edit used to depend on when each next flushed.
        const reusedBy = new Map<number, { x: number; y: number }>(all.map((handle) => [handle, { x: 1, y: 2 }]));
        for (let step = 0; step < 500; step++) {
            const target = all[rnd(all.length)]!;
            const op = rnd(10);
            if (op < 7) {
                const name = names[rnd(names.length)]!;
                if (name === 'u_c') {
                    // Now a fresh object, now one object edited and written again.
                    if (rnd(2)) { const reused = reusedBy.get(target)!; reused.x = rnd(3); reused.y = rnd(3); Material.setUniform(target, name, reused); }
                    else Material.setUniform(target, name, { x: rnd(3), y: rnd(3) });
                } else {
                    Material.setUniform(target, name, rnd(4));
                }
            } else if (op < 9) {
                const uniforms: Record<string, number> = {};
                for (const name of names) if (name !== 'u_c' && rnd(2)) uniforms[name] = rnd(4);
                Material.applyState(target, { uniforms });
            } else {
                Material.setBlendMode(target, rnd(2));
            }
            const incremental = new Map(engine);
            // A full flush of the whole tree: a blend mode that differs from the one it has is what makes the material push itself again.
            const blend = Material.getBlendMode(root);
            Material.setBlendMode(root, blend === 0 ? 1 : 0);
            expect([...engine.entries()].sort()).toEqual([...incremental.entries()].sort());
            Material.setBlendMode(root, blend);
        }
    });
});
