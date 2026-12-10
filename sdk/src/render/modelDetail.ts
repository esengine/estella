// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The Model shader's repeating detail layer, as the shaders made from Model see it.
 */
import { getResourceManager } from '../wasm/resourceManager';
import { isTextureRef, Material, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';
import { TextureWrap } from './textureParams';

const PHASE_S = 'u_modelDetailPhaseS';
const PHASE_T = 'u_modelDetailPhaseT';
let published = false;

/** Keep triplanar detail in the same tiles when the camera changes the render origin. */
export function updateModelDetailProjection(): void {
    const { x, y, z } = renderOrigin();
    const relative = x !== 0 || y !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    const resources = getResourceManager();
    for (const material of Material.materialsDeclaring(PHASE_S)) {
        const size = relative ? Material.getUniform(material, 'u_detailSize') : undefined;
        const tile = typeof size === 'number' ? Math.fround(size) : 0;
        const texture = tile > 0 && Number.isFinite(tile) ? Material.getUniform(material, 'u_detailMap') : undefined;
        const wrap = texture !== undefined && isTextureRef(texture) ? resources?.getTextureWrap?.(texture.textureId) ?? -1 : -1;
        setRuntimeMaterialUniform(material, PHASE_S, detailPhase(wrap < 0 ? -1 : wrap & 3, tile, x, y, z));
        setRuntimeMaterialUniform(material, PHASE_T, detailPhase(wrap < 0 ? -1 : wrap >> 2, tile, x, y, z));
    }
}

function detailPhase(wrap: number, tile: number, x: number, y: number, z: number) {
    if (wrap !== TextureWrap.Repeat && wrap !== TextureWrap.MirroredRepeat) return undefined;
    // Mirror returns to its original orientation after two tiles.
    const period = wrap === TextureWrap.MirroredRepeat ? tile * 2 : tile;
    return { x: (x % period) / tile, y: (y % period) / tile, z: (z % period) / tile, w: 1 };
}

/**
 * The Model shader's source without its repeating detail. A shader made from Model that lays materials of its own from the sides of the
 * world (Voxel Ground, Ground Blend) has no use for a second such layer and no texture unit for it: a Lit mesh shader has eight. The
 * Model source marks the layer: a block between `// <detail>` and `// </detail>`, and single lines ending `// <detail/>`.
 */
export function modelWithoutDetail(model: string): string {
    const lines = model.split('\n'), kept: string[] = [];
    let inside = false;
    for (const line of lines) {
        const mark = line.trim();
        if (mark === '// <detail>') { inside = true; continue; }
        if (mark === '// </detail>') { inside = false; continue; }
        if (inside || line.includes('// <detail/>')) continue;
        kept.push(line);
    }
    if (inside || kept.length === lines.length) throw new Error('the Model shader no longer marks its detail layer');
    return kept.join('\n');
}

/**
 * A whole line of the Model shader by its text, whatever it is indented by: what a shader made from Model swaps a line of the surface by.
 * The indentation is not part of what it matches because the bundled SDK's shader text has none (sdk/scripts/strip-shader-comments.mjs).
 */
export function modelLine(text: string): RegExp {
    return new RegExp(`^[ \\t]*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`, 'm');
}

/** Whether a shader source carries its WGSL twin. A package that draws only through WebGL ships its shaders without one. */
export function hasWgslTwin(source: string): boolean {
    return /^[ \t]*#pragma (?:vertex|fragment) wgsl\b/m.test(source);
}
