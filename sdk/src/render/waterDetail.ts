// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';
import { Material, isTextureRef, materialDeclaresUniform, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';
import { TextureWrap, textureRepeatPeriod } from './textureParams';

export const WATER_DETAIL_TILES = [2, 4.3] as const;
const ANCHOR = 'u_waterDetailAnchor';
const PHASE = ['u_waterDetailPhase0', 'u_waterDetailPhase1'] as const;
let published = false;

/** Binds the normal-map tile phases before a water surface is drawn into an optical field. */
export function setWaterDetailProjection(material: number, x: number, z: number): void {
    if (!materialDeclaresUniform(material, ANCHOR)) return;
    const relative = x !== 0 || z !== 0;
    const texture = relative ? Material.getUniform(material, 'u_detailMap') : undefined;
    // The default ripples texture repeats on both axes. An explicit image uses its live sampler.
    const wrap = texture && isTextureRef(texture) && texture.textureId
        ? getResourceManager()?.getTextureWrap?.(texture.textureId) ?? -1 : TextureWrap.Repeat;
    let active = false;
    for (const [i, name] of PHASE.entries()) {
        const strength = relative ? Material.getUniform(material, `u_detailStrength${i}`) : undefined;
        const authoredTile = typeof strength === 'number' && strength > 0 ? Material.getUniform(material, `u_detailTile${i}`) : 0;
        const tile = Math.fround(typeof authoredTile === 'number' ? authoredTile : WATER_DETAIL_TILES[i]!);
        const s = textureRepeatPeriod(tile, wrap < 0 ? -1 : wrap & 3);
        const t = textureRepeatPeriod(tile, wrap < 0 ? -1 : wrap >> 2);
        setRuntimeMaterialUniform(material, name, s || t
            ? { x: s ? (x % s) / tile : 0, y: t ? (z % t) / tile : 0, z: s ? 1 : 0, w: t ? 1 : 0 }
            : undefined);
        active ||= !!(s || t);
    }
    const highX = Math.fround(x), highZ = Math.fround(z);
    setRuntimeMaterialUniform(material, ANCHOR, active ? { x: highX, y: highZ, z: x - highX, w: z - highZ } : undefined);
}

/** Refresh the same projection before the camera draws regular and preview views. */
export function updateWaterDetailProjection(): void {
    const { x, z } = renderOrigin();
    const relative = x !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    for (const material of Material.materialsDeclaring(ANCHOR)) setWaterDetailProjection(material, x, z);
}
