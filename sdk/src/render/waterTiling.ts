// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';
import { Material, isTextureRef, materialDeclaresUniform, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';
import { TextureWrap, textureRepeatPeriod } from './textureParams';

export const WATER_DETAIL_TILES = [2, 4.3] as const;
export const WATER_FOAM_TILE = 3;
export const WATER_RIPPLE_LENGTH = 250;
export const WATER_FOAM_NOISE_PERIOD = 10_000;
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

/** Binds the tiled normals, foam texture and procedural foam to the same local coordinate frame. */
export function setWaterTextureProjection(material: number, x: number, z: number): void {
    if (!materialDeclaresUniform(material, ANCHOR)) return;
    const relative = x !== 0 || z !== 0;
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
    const rippleLength = relative ? Material.getUniform(material, 'u_rippleLength') : 0;
    const width = Math.fround(Math.fround(typeof rippleLength === 'number' ? rippleLength : WATER_RIPPLE_LENGTH)
        * Math.fround(WATER_FOAM_NOISE_WIDTH));
    const scale = Math.fround(1 / width);
    const period = WATER_FOAM_NOISE_PERIOD / scale;
    const foamBreakup = period > 0 && Number.isFinite(period) ? { x: (x % period) * scale, y: (z % period) * scale } : undefined;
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
