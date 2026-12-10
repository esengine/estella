// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';
import { Material, isTextureRef, materialDeclaresUniform, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';
import { TextureWrap, textureRepeatPeriod } from './textureParams';

export const WATER_DETAIL_TILES = [2, 4.3] as const;
export const WATER_FOAM_TILE = 3;
export const WATER_RIPPLE_DEFAULTS = { length: 250, tile: 9, fineSize: 0.317, wideSize: 2.65, gustSize: 2200 } as const;
export const WATER_NOISE_PERIOD = 10_000;
export const WATER_GUST_WIDE_FACTOR = 3.4;
export const WATER_FOAM_NOISE_WIDTH = 1.2;
const ANCHOR = 'u_waterTextureAnchor';
const PHASE = ['u_waterDetailPhase0', 'u_waterDetailPhase1'] as const;
let published = false;

function samplerWrap(material: number, uniform: string, fallback: number): number {
    const texture = Material.getUniform(material, uniform);
    return texture && isTextureRef(texture) && texture.textureId
        ? getResourceManager()?.getTextureWrap?.(texture.textureId) ?? -1 : fallback;
}

function tilePhase(x: number, z: number, tile: number, wrap: number) {
    if (wrap < 0) return undefined;
    const s = textureRepeatPeriod(tile, wrap & 3);
    const t = textureRepeatPeriod(tile, wrap >> 2);
    if (!s && !t) return undefined;
    return { x: s ? (x % s) / tile : 0, y: t ? (z % t) / tile : 0, z: s ? 1 : 0, w: t ? 1 : 0 };
}

function noisePhase(x: number, z: number, size: number) {
    const period = size * WATER_NOISE_PERIOD;
    return period > 0 && Number.isFinite(period) ? { x: (x % period) / size, y: (z % period) / size } : undefined;
}

/** Binds water's tiled textures and procedural noise to the same local coordinate frame. */
export function setWaterTextureProjection(material: number, x: number, z: number): void {
    if (!materialDeclaresUniform(material, ANCHOR)) return;
    const relative = x !== 0 || z !== 0;
    const read = (name: string, fallback: number): number => {
        const value = relative ? Material.getUniform(material, name) : undefined;
        return Math.fround(typeof value === 'number' ? value : fallback);
    };
    // The default ripples texture repeats. The default white foam mask needs no phase.
    const wrap = relative ? samplerWrap(material, 'u_detailMap', TextureWrap.Repeat) : -1;
    let active = false;
    for (const [i, name] of PHASE.entries()) {
        const strength = relative ? Material.getUniform(material, `u_detailStrength${i}`) : undefined;
        const authoredTile = typeof strength === 'number' && strength > 0 ? Material.getUniform(material, `u_detailTile${i}`) : 0;
        const tile = Math.fround(typeof authoredTile === 'number' ? authoredTile : WATER_DETAIL_TILES[i]!);
        const phase = tilePhase(x, z, tile, wrap);
        setRuntimeMaterialUniform(material, name, phase);
        active ||= phase !== undefined;
    }
    const foamWrap = relative ? samplerWrap(material, 'u_foamMap', -1) : -1;
    const foamTile = foamWrap >= 0 ? Material.getUniform(material, 'u_foamTile') : undefined;
    const foamPhase = tilePhase(x, z, Math.fround(Math.max(1e-4, typeof foamTile === 'number' ? foamTile : WATER_FOAM_TILE)), foamWrap);
    setRuntimeMaterialUniform(material, 'u_foamTexturePhase', foamPhase);
    active ||= foamPhase !== undefined;
    const defaults = WATER_RIPPLE_DEFAULTS;
    const rippleLength = read('u_rippleLength', defaults.length);
    const rippleOn = relative && read('u_rippleStrength', 0.3) !== 0;
    const baseSize = rippleOn ? Math.fround(rippleLength * read('u_rippleTile', defaults.tile)) : 0;
    const base = tilePhase(x, z, baseSize, wrap);
    // The fine layer samples the world axes in reverse order, so wrap S still follows its sampler's first coordinate.
    const fine = tilePhase(z, x, Math.fround(baseSize * read('u_rippleFineSize', defaults.fineSize)), wrap);
    const wide = tilePhase(x, z, Math.fround(baseSize * read('u_rippleWideSize', defaults.wideSize)), wrap);
    setRuntimeMaterialUniform(material, 'u_ripplePhase', base && fine ? { x: base.x, y: base.y, z: fine.x, w: fine.y } : undefined);
    setRuntimeMaterialUniform(material, 'u_rippleWidePhase', wide);
    active ||= wide !== undefined;

    const gustSize = rippleOn && read('u_rippleGusts', 0.6) > 0 ? read('u_gustSize', defaults.gustSize) : 0;
    const gust = noisePhase(x, z, gustSize);
    const broad = noisePhase(x, z, Math.fround(gustSize * Math.fround(WATER_GUST_WIDE_FACTOR)));
    setRuntimeMaterialUniform(material, 'u_rippleGustPhase', gust && broad ? { x: gust.x, y: gust.y, z: broad.x, w: broad.y } : undefined);
    active ||= gust !== undefined;

    const width = Math.fround(rippleLength * Math.fround(WATER_FOAM_NOISE_WIDTH));
    const foamBreakup = relative ? noisePhase(x, z, 1 / Math.fround(1 / width)) : undefined;
    setRuntimeMaterialUniform(material, 'u_foamBreakupPhase', foamBreakup);
    active ||= foamBreakup !== undefined;
    const highX = Math.fround(x), highZ = Math.fround(z);
    setRuntimeMaterialUniform(material, ANCHOR, active ? { x: highX, y: highZ, z: x - highX, w: z - highZ } : undefined);
}

/** Refresh the same projection before the camera draws regular and preview views. */
export function updateWaterTextureProjection(): void {
    const { x, z } = renderOrigin();
    const relative = x !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    for (const material of Material.materialsDeclaring(ANCHOR)) setWaterTextureProjection(material, x, z);
}
