// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tilesetAsset.ts
 * @brief   The `.estileset` asset: atlas slicing plus per-tile collision, animation and terrain.
 *
 * Maps derive collision from it at runtime, so editing a tileset updates every map.
 * `parse(serialize(x))` round-trips; new per-tile fields must not need a version break.
 */
import { stripUtf8Bom } from '../util/utf8';

export const TILESET_FORMAT_VERSION = '1';

/** A tile's collision shape in tile-local pixels (origin top-left, y down). `box` is the full cell. */
export type TileCollisionShape =
    | { type: 'box' }
    | { type: 'polygon'; points: [number, number][] }
    | { type: 'circle'; cx: number; cy: number; r: number };

/**
 * Modifiers at their defaults are omitted, so existing files round-trip unchanged.
 * `oneWay` is in the layer's y-up frame (`{0,1}` = solid top); flips and rotation reorient it.
 */
export type TilesetCollision = TileCollisionShape & {
    /** Contacts from behind this normal pass through. */
    oneWay?: { nx: number; ny: number };
    sensor?: boolean;
    density?: number;
    friction?: number;
    restitution?: number;
};

export interface TilesetAnimFrame {
    tile: number;
    durationMs: number;
}

/**
 * How a terrain's tiles match neighbours. `edge` (16 tiles) and `corner` (47-tile blob) are
 * single-terrain peering masks; `wang` gives each tile corner a color, so one set blends
 * many terrains.
 */
export type TerrainMode = 'edge' | 'corner' | 'wang';

export interface TerrainColor {
    name: string;
    /** CSS color for the authoring swatch. */
    color: string;
}

/** A named terrain (autotile rule set) in a tileset; tiles join it via {@link TilesetTileTerrain}. */
export interface TilesetTerrain {
    name: string;
    mode: TerrainMode;
    /** Authoring tint (CSS color) for an edge or corner terrain; cosmetic. */
    color?: string;
    /** The corner-color palette for a `wang` set (index 0 in `corners` = none/empty). */
    colors?: TerrainColor[];
}

/**
 * A tile's terrain membership. Edge and corner sets use `mask`; a `wang` set uses `corners`,
 * color indices in [TL, TR, BR, BL] order (0 = none, else 1-based into
 * {@link TilesetTerrain.colors}).
 */
export interface TilesetTileTerrain {
    set: number;
    mask?: number;
    corners?: number[];
}

/** Per-tile metadata; sparse, only tiles carrying any of it appear. */
export interface TilesetTile {
    collision?: TilesetCollision;
    properties?: Record<string, string>;
    animation?: TilesetAnimFrame[];
    terrain?: TilesetTileTerrain;
    /** Random-brush weight (Tiled's tile probability). Default 1; 0 = never scattered. */
    probability?: number;
}

export interface TilesetAsset {
    version: string;
    /** `@uuid:` ref to the atlas texture. */
    texture: string;
    tileWidth: number;
    tileHeight: number;
    columns: number;
    /** Atlas border before the first tile, in px. */
    margin: number;
    /** Gap between adjacent tiles, in px. */
    spacing: number;
    /**
     * Duplicated edge pixels around each atlas cell, in px; a property of the texture.
     * Non-zero lets the renderer use the exact cell rect instead of a half-texel inset, and
     * implies `margin === extrude`, `spacing === 2 * extrude`.
     */
    extrude: number;
    /** Total tile count; otherwise derived from the texture and grid. */
    tileCount?: number;
    /** Per-tile metadata keyed by tile id (1-based; id 0 = empty). */
    tiles: Record<number, TilesetTile>;
    /** Autotile terrain sets; a tile joins one via its `terrain.set` index. */
    terrains?: TilesetTerrain[];
}

function posInt(v: unknown, fallback: number): number {
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
}

function nonNeg(v: unknown, fallback: number): number {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** A one-way normal: `true` → solid-top (0,1); an {nx,ny}/{x,y} object → that unit normal. */
function normalizeOneWay(raw: any): { nx: number; ny: number } | undefined {
    if (raw === true) return { nx: 0, ny: 1 };
    if (!raw || typeof raw !== 'object') return undefined;
    const nx = Number.isFinite(raw.nx) ? raw.nx : (Number.isFinite(raw.x) ? raw.x : 0);
    const ny = Number.isFinite(raw.ny) ? raw.ny : (Number.isFinite(raw.y) ? raw.y : 1);
    const len = Math.hypot(nx, ny);
    return len > 1e-6 ? { nx: nx / len, ny: ny / len } : { nx: 0, ny: 1 };
}

function normalizeCollision(raw: any): TilesetCollision | undefined {
    if (raw === true) return { type: 'box' };          // Tiled-style boolean flag
    if (!raw || typeof raw !== 'object') return undefined;

    let shape: TileCollisionShape;
    if (raw.type === 'polygon' && Array.isArray(raw.points)) {
        const points = raw.points
            .filter((p: any) => Array.isArray(p) && p.length >= 2
                && typeof p[0] === 'number' && typeof p[1] === 'number')
            .map((p: any) => [p[0], p[1]] as [number, number]);
        if (points.length < 3) return undefined;
        shape = { type: 'polygon', points };
    } else if (raw.type === 'circle' && Number.isFinite(raw.r) && raw.r > 0) {
        shape = {
            type: 'circle',
            cx: Number.isFinite(raw.cx) ? raw.cx : 0,
            cy: Number.isFinite(raw.cy) ? raw.cy : 0,
            r: raw.r,
        };
    } else {
        shape = { type: 'box' };
    }

    // Modifiers are attached only when present, so a plain shape round-trips byte-identical.
    const out: TilesetCollision = shape;
    const oneWay = normalizeOneWay(raw.oneWay);
    if (oneWay) out.oneWay = oneWay;
    if (raw.sensor === true) out.sensor = true;
    if (Number.isFinite(raw.density)) out.density = raw.density;
    if (Number.isFinite(raw.friction)) out.friction = raw.friction;
    if (Number.isFinite(raw.restitution)) out.restitution = raw.restitution;
    return out;
}

/** Decode a tileset document without normalizing fields that the cooker should round-trip. */
export function decodeTilesetJson(text: string): unknown {
    return JSON.parse(stripUtf8Bom(text));
}

/** Read a tileset as the editor and runtime use it. */
export function parseTilesetText(text: string): TilesetAsset {
    return parseTileset(decodeTilesetJson(text));
}

/** Parse JSON into a normalized {@link TilesetAsset}, tolerating missing fields. */
export function parseTileset(rawJson: unknown): TilesetAsset {
    const raw = rawJson as Record<string, any> | null | undefined;
    const tiles: Record<number, TilesetTile> = {};
    const rawTiles = (raw && typeof raw.tiles === 'object' && raw.tiles) || {};
    for (const key of Object.keys(rawTiles)) {
        const id = Number(key);
        if (!Number.isInteger(id) || id <= 0) continue;
        const t = rawTiles[key] ?? {};
        const tile: TilesetTile = {};
        const collision = normalizeCollision(t.collision);
        if (collision) tile.collision = collision;
        if (t.properties && typeof t.properties === 'object') {
            tile.properties = {};
            for (const k of Object.keys(t.properties)) tile.properties[k] = String(t.properties[k]);
        }
        if (Array.isArray(t.animation)) {
            const frames = t.animation
                .filter((f: any) => f && Number.isInteger(f.tile))
                .map((f: any) => ({ tile: f.tile, durationMs: nonNeg(f.durationMs, 100) }));
            if (frames.length > 0) tile.animation = frames;
        }
        if (t.terrain && typeof t.terrain === 'object'
            && Number.isInteger(t.terrain.set) && t.terrain.set >= 0) {
            const tt: TilesetTileTerrain = { set: t.terrain.set };
            if (Number.isInteger(t.terrain.mask) && t.terrain.mask >= 0) tt.mask = t.terrain.mask;
            if (Array.isArray(t.terrain.corners) && t.terrain.corners.length === 4
                && t.terrain.corners.every((c: any) => Number.isInteger(c) && c >= 0)) {
                tt.corners = [t.terrain.corners[0], t.terrain.corners[1], t.terrain.corners[2], t.terrain.corners[3]];
            }
            if (tt.mask !== undefined || tt.corners !== undefined) tile.terrain = tt;
        }
        if (typeof t.probability === 'number' && Number.isFinite(t.probability)
            && t.probability >= 0 && t.probability !== 1) {
            tile.probability = t.probability;
        }
        if (tile.collision || tile.properties || tile.animation || tile.terrain
            || tile.probability !== undefined) tiles[id] = tile;
    }
    const terrains: TilesetTerrain[] = Array.isArray(raw?.terrains)
        ? raw.terrains
            .filter((t: any) => t && typeof t.name === 'string')
            .map((t: any): TilesetTerrain => {
                const mode: TerrainMode = t.mode === 'corner' ? 'corner' : t.mode === 'wang' ? 'wang' : 'edge';
                const colors: TerrainColor[] = Array.isArray(t.colors)
                    ? t.colors
                        .filter((c: any) => c && typeof c.color === 'string')
                        .map((c: any): TerrainColor => ({ name: typeof c.name === 'string' ? c.name : '', color: c.color }))
                    : [];
                return {
                    name: t.name,
                    mode,
                    ...(typeof t.color === 'string' ? { color: t.color } : {}),
                    ...(colors.length > 0 ? { colors } : {}),
                };
            })
        : [];
    return {
        version: typeof raw?.version === 'string' ? raw.version : TILESET_FORMAT_VERSION,
        texture: typeof raw?.texture === 'string' ? raw.texture : '',
        tileWidth: posInt(raw?.tileWidth, 16),
        tileHeight: posInt(raw?.tileHeight, 16),
        columns: posInt(raw?.columns, 1),
        margin: nonNeg(raw?.margin, 0),
        spacing: nonNeg(raw?.spacing, 0),
        extrude: nonNeg(raw?.extrude, 0),
        tileCount: Number.isInteger(raw?.tileCount) ? raw?.tileCount : undefined,
        tiles,
        ...(terrains.length > 0 ? { terrains } : {}),
    };
}

/** Serialize to a JSON-ready object, dropping empty and undefined fields. */
export function serializeTileset(asset: TilesetAsset): Record<string, unknown> {
    const tiles: Record<string, TilesetTile> = {};
    for (const id of Object.keys(asset.tiles)) tiles[id] = asset.tiles[Number(id)];
    const out: Record<string, unknown> = {
        version: asset.version || TILESET_FORMAT_VERSION,
        texture: asset.texture,
        tileWidth: asset.tileWidth,
        tileHeight: asset.tileHeight,
        columns: asset.columns,
        margin: asset.margin,
        spacing: asset.spacing,
        tiles,
    };
    // Absent already means 0, so a zero is not written.
    if (asset.extrude > 0) out.extrude = asset.extrude;
    if (asset.tileCount !== undefined) out.tileCount = asset.tileCount;
    if (asset.terrains && asset.terrains.length > 0) out.terrains = asset.terrains;
    return out;
}

export function createTileset(
    texture: string, tileWidth = 16, tileHeight = 16, columns = 1,
): TilesetAsset {
    return {
        version: TILESET_FORMAT_VERSION,
        texture, tileWidth, tileHeight, columns,
        margin: 0, spacing: 0, extrude: 0, tiles: {},
    };
}

/** Ids of every tile with collision, whatever its shape. */
export function collidableTileIds(asset: TilesetAsset): number[] {
    return Object.keys(asset.tiles)
        .map(Number)
        .filter((id) => asset.tiles[id].collision !== undefined)
        .sort((a, b) => a - b);
}
