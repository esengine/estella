// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    waveField.ts
 * @brief   The waves of a water zone baked on the GPU into a stack of levels about the eye, which the Water shader reads instead of summing them.
 *
 * @details Each level is a square of `WAVE_FIELD_TEXELS` texels, its texel twice the one inside it, about the eye. A texel holds the height of
 *          the waves at its centre, the slope along x and z that what stands in the water adds to them (waveletGrid.ts) and how tall the swell
 *          stands there over the open sea's (1 where nothing acts), each frame, from the one table Waters.sample sums (waves.ts) and with the
 *          same arithmetic. A level holds only the waves a cell of WAVE_FIELD_OVERSAMPLE of its texels can hold (at
 *          least three such cells long, fading in to six), as the mesh fades what its cells cannot hold; so a vertex reads the level whose
 *          texel is its cell over that. The shading still sums the waves per pixel: a far pixel lies only in a coarse level, whose texel is
 *          many times what the pixel spans across, and seen low toward the horizon its crests would be filtered away.
 *
 *          The texels' centres lie on the surface mesh's own lattice: level 0's texel is the mesh's finest cell over WAVE_FIELD_OVERSAMPLE and a
 *          power of two, fine enough for the shortest wave summed, and every level is snapped to the mesh's origin. So a vertex of a ring of
 *          cell c reads the texel centred on it, in the level made for c: the height Waters.sample gives for that cell, not one blended
 *          between texels or levels. Nothing swims as the eye moves, since a level only ever moves by whole texels.
 *
 *          Levels too coarse for any wave share one calm tile. The shader still blends with them at their own distances.
 *          The remaining levels are tiles of the surface atlas (rippleGpu.ts RippleAtlas), four to a row, beside the ripple grids: the one texture a
 *          Water material has room for. What else comes to move the surface (a sea computed by its spectrum, waves bent round rocks) is
 *          written into the same levels, and every reader takes it from there.
 */
import { Renderer } from '../render/renderer';
import { Material } from '../render/material';
import { WAVE_SET, WAVE_SET_SIZE } from './waves';
import { WAVE_FADE_CELLS, WAVE_FIELD_OVERSAMPLE, WAVE_FIELD_SHADER } from './waterShader';
import { WAVELET_COLUMNS, setSettled, waveletExtent, type WaveletInputState } from './waveletGrid';

/** Texels along a level's side. */
export const WAVE_FIELD_TEXELS = 256;
/** The most levels a field has. */
export const WAVE_FIELD_MOST_LEVELS = 12;
/** Levels to an atlas row: twelve of 256 make 1024 by 768, inside the 2048 every WebGL2 device takes, with the ripple grids beside them. */
export const WAVE_FIELD_COLUMNS = 4;
/** How many lengths of the longest wave out it is still drawn: where the shader that summed the waves faded it out (dist / (length * 220)). */
const LONGEST_REACH = 220;

/** Where a field lies: its finest texel, how many levels, and the eye and lattice it is baked on. */
export interface WaveFieldPlan {
    /** Level 0's texel, in world units. */
    cell: number;
    /** All levels the field's reader can address, including those that share the calm tile. */
    levels: number;
    /** Levels fine enough to have their own tile, starting at level zero. */
    activeLevels: number;
    texels: number;
    /** The eye's x and z the levels are placed about. */
    x: number;
    z: number;
    /** The mesh's origin: a vertex of every ring, so every level's texel centres lie on the lattice through it. Not wrapped to a cell: a
     *  coarse ring's vertices are its own multiples from it. */
    phaseX: number;
    phaseZ: number;
}

/**
 * The field for waves whose longest is `length` long, `count` of the set summed (the quality level's), drawn by a mesh whose finest cell is
 * `meshCell` with a vertex at (phaseX, phaseZ), about an eye at (x, z): its first level fine enough to hold the shortest wave whole and on the
 * mesh's lattice, and as many levels as reach the longest out to where it is drawn.
 */
export function waveFieldPlan(length: number, count: number, meshCell: number, phaseX: number, phaseZ: number, x: number, z: number,
                              texels = WAVE_FIELD_TEXELS): WaveFieldPlan {
    const summed = Math.min(Math.max(Math.floor(count), 1), WAVE_SET_SIZE);
    const shortest = Math.max(length, 1e-3) * WAVE_SET[summed - 1]![1];
    // The finest of the mesh's cells halved until a cell of it holds the shortest wave six times; then oversampled.
    const mesh = meshCell > 0 ? meshCell : shortest / 6;
    const halvings = Math.ceil(Math.log2(6 * mesh / shortest) - 1e-9);
    const cell = mesh / 2 ** halvings / WAVE_FIELD_OVERSAMPLE;
    // Level l holds a point while it is within (texels/2 - 2) of its texels of the eye (one each side of margin, as the shader asks).
    const holds = (texels / 2 - 2) * cell;
    const levels = Math.min(WAVE_FIELD_MOST_LEVELS, Math.max(1, Math.ceil(Math.log2(Math.max(LONGEST_REACH * length / holds, 1))) + 1));
    // Match the shader's float arithmetic at the cutoff, so a level is omitted only
    // when even the longest wave would have zero weight there.
    const longest = Math.fround(length);
    let activeLevels = 1;
    while (activeLevels < levels) {
        const levelCell = WAVE_FIELD_OVERSAMPLE * Math.fround(cell * 2 ** activeLevels);
        if (Math.fround(longest / levelCell) <= WAVE_FADE_CELLS) break;
        activeLevels++;
    }
    return { cell, levels, activeLevels, texels, x, z, phaseX, phaseZ };
}

/** Where level `l` of a field starts in world x and z (its first texel's corner): the shader's waveFieldOrigin. */
export function waveFieldOrigin(plan: WaveFieldPlan, l: number): [number, number] {
    const c = plan.cell * 2 ** l;
    const at = (eye: number, phase: number) => Math.floor((eye - phase) / c) * c + phase - (0.5 * plan.texels + 0.5) * c;
    return [at(plan.x, plan.phaseX), at(plan.z, plan.phaseZ)];
}

/** One tile per active level, plus a common tile if any levels are calm. */
function waveFieldTileCount(plan: WaveFieldPlan): number {
    return Math.min(plan.levels, plan.activeLevels + 1);
}

/** The atlas texels occupied by those tiles: WAVE_FIELD_COLUMNS to a row. */
export function waveFieldExtent(plan: WaveFieldPlan): [number, number] {
    const tiles = waveFieldTileCount(plan);
    return [Math.min(tiles, WAVE_FIELD_COLUMNS) * plan.texels, Math.ceil(tiles / WAVE_FIELD_COLUMNS) * plan.texels];
}

/** The wave values the bake reads from the zone's Water instance, copied to its own material each frame. */
const COPIED = ['u_waveLength', 'u_waveHeight', 'u_waveDirection', 'u_waveSpeed', 'u_waveGravity', 'u_waveCount'] as const;

/** What the wavelet grids add this frame (waveletGrid.ts): the live one about the eye and the zone's settled one, either or both. */
export interface WaveletInput {
    near: WaveletInputState | null;
    settled: WaveletInputState | null;
}

/**
 * Bakes a zone's field each frame, the waves taken from its Water instance, and says when one has been drawn. Through a material of its own:
 * the wavelet state is a texture the Water material has no unit to spare for.
 */
export class WaveField {
    private shader = 0;
    private material = 0;
    private ticket = 0;
    private drawn = false;

    /** Whether a field has been drawn: until then the shader reads the water as calm (u_waveFieldOn). */
    get ready(): boolean {
        if (!this.drawn && this.ticket) {
            const state = Renderer.bakeState(this.ticket);
            if (state !== 0) this.ticket = 0;
            this.drawn = state === 1;
        }
        return this.drawn;
    }

    /**
     * Queues this frame's levels into the tiles of `target` from its corner, the waves taken from `water` (the zone's Water instance: its
     * wave length, height, direction, speed and count, by name), and what `wavelets` adds where it lies. False where nothing could be queued.
     */
    bake(water: number, target: number, plan: WaveFieldPlan, wavelets: WaveletInput | null = null): boolean {
        if (!this.shader) this.shader = Material.compileShader(WAVE_FIELD_SHADER);
        if (!this.shader || !water || !target) return false;
        if (!this.material) this.material = Material.create({ shader: this.shader });
        const material = this.material;
        for (const name of COPIED) {
            const value = Material.getUniform(water, name);
            if (value !== undefined) Material.setUniform(material, name, value);
        }
        const near = wavelets?.near ?? null, settled = wavelets?.settled ?? null;
        Material.setUniform(material, 'u_waveletOn', near || settled ? 1 : 0);
        if (near) {
            const [w, h] = waveletExtent(near.plan);
            Material.setUniform(material, 'u_waveletState', Material.tex(near.texture));
            Material.setUniform(material, 'u_waveletAt', { x: near.plan.x, y: near.plan.z, z: near.plan.cell, w: near.plan.cells });
            Material.setUniform(material, 'u_waveletTiles', { x: w, y: h, z: near.plan.bands, w: WAVELET_COLUMNS });
        } else if (settled) {
            // No live grid: its window lies far away, so every read goes past it to the settled one.
            Material.setUniform(material, 'u_waveletAt', { x: 1e9, y: 1e9, z: 1, w: 1 });
            Material.setUniform(material, 'u_waveletTiles', { x: 1, y: 1, z: settled.plan.bands, w: WAVELET_COLUMNS });
        }
        setSettled(material, settled);
        let last = 0;
        const tiles = waveFieldTileCount(plan);
        for (let l = 0; l < tiles; l++) {
            const [ox, oz] = waveFieldOrigin(plan, l);
            const x = (l % WAVE_FIELD_COLUMNS) * plan.texels, y = Math.floor(l / WAVE_FIELD_COLUMNS) * plan.texels;
            last = Renderer.bakeMaterial(material, this.shader, target, x, y, plan.texels, plan.texels,
                [ox, oz, plan.cell * 2 ** l, x], [y, l === plan.activeLevels ? 1 : 0, 0, 0]);
            if (!last) return false;
        }
        if (!this.drawn && !this.ticket) this.ticket = last;
        return true;
    }

    release(): void {
        if (this.material) Material.release(this.material);
        this.material = 0;
        if (this.shader) Material.releaseShader(this.shader);
        this.shader = 0;
        this.ticket = 0;
        this.drawn = false;
    }
}
