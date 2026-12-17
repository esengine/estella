// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AnimClipLoader.ts
 * @brief   .esanim asset format: parsing, serialization, sheet cells and per-frame size and anchor.
 */

import type { SpriteAnimClip } from './SpriteAnimator';
import { isSpriteFrameDuration } from './spriteFrameTiming';
import { log } from '../util/logger';
import { uvRectFromPixels } from '../render/uvRect';
import { atlasFrameImageRect, atlasFrameUv, type AtlasFrameInfo } from '../asset/Catalog';
import {
    sheetCols, sheetRows, sheetCellRect, sheetCellUv, type SheetGrid,
} from '../asset/sheetGrid';

// =============================================================================
// .esanim File Format
// =============================================================================

export const ANIM_CLIP_FORMAT_VERSION = '1.7';

/**
 * A frame's anchor in exactly the space of `Sprite.pivot`: (0,0) bottom-left,
 * (1,1) top-right, values outside 0..1 allowed. The numbers reach the component
 * unconverted, so feet on the ground is `{ x: 0.5, y: 0 }` in both.
 */
export interface AnimClipPivotData {
    x: number;
    y: number;
}

/** The `Sprite.pivot` default. */
export const DEFAULT_ANIM_CLIP_PIVOT: AnimClipPivotData = { x: 0.5, y: 0.5 };

/** World units (1 = 1 design pixel), for frame sizes and offsets. */
export interface AnimClipVec2 {
    x: number;
    y: number;
}

/**
 * Who owns `Sprite.size` while the clip plays. `'entity'` (the default) draws
 * every frame at the entity's size; `'frame'` draws each at its own, so frames of
 * different sizes can share a clip.
 */
export type AnimClipSizing = 'entity' | 'frame';

/**
 * A clip's sheet: a slicing grid over `texture`, which every cell frame shares.
 * `pageWidth`/`pageHeight` are baked by the editor; the runtime never reads the image.
 */
export interface AnimClipSheetData extends SheetGrid {
    texture: string;
    /**
     * A sprite-library picture to play instead of `texture` on an entity whose
     * `SpriteAnimator.library` has it, with the same cells. Library sheets must be
     * cut like `texture`, which plays where the library lacks the picture.
     */
    picture?: { category: string; label: string };
}

export interface AnimClipFrameData {
    /** Absent on sheet-cell frames and on frames that only name a library picture. */
    texture?: string;
    /**
     * A sprite-library picture drawn instead of `texture` where the entity's
     * library has it; its category is `category`, else the clip's. Where the
     * picture is missing, `texture` plays, and a frame with no texture is skipped.
     */
    label?: string;
    category?: string;
    /** Row-major, 0-based; requires a `sheet`. */
    cell?: number;
    duration?: number;
    /** Absent takes the clip's `pivot`; keeps feet planted when artwork shifts inside the cell. */
    pivot?: AnimClipPivotData;
    /** Absent is the natural size (the sheet cell or the texture's pixels). */
    size?: AnimClipVec2;
    /**
     * Shifts the artwork away from the clip's anchor, in {@link size}'s units, and
     * is folded into the pivot at load. Units, because one offset is the same
     * visual shift at any frame size and a pivot is not.
     */
    offset?: AnimClipVec2;
    atlasFrame?: {
        x: number;
        y: number;
        width: number;
        height: number;
        pageWidth: number;
        pageHeight: number;
    };
}

/** Fired to listeners as the playhead crosses `frame`. */
export interface AnimClipEventData {
    frame: number;
    name: string;
    data?: unknown;
}

export interface AnimClipAssetData {
    version: string;
    type: 'animation-clip';
    fps?: number;
    loop?: boolean;
    /**
     * Anchor frames inherit unless they override it. Absent with no frame anchors,
     * playback leaves `Sprite.pivot` as the entity authored it.
     */
    pivot?: AnimClipPivotData;
    /** Absent is `'entity'`. */
    frameSizing?: AnimClipSizing;
    sheet?: AnimClipSheetData;
    /** Where a frame's `label` is looked up when the frame names no category. */
    category?: string;
    frames: AnimClipFrameData[];
    events?: AnimClipEventData[];
}

// =============================================================================
// Sheet grid math
// =============================================================================

// `.esanim` spellings of asset/sheetGrid.ts; new callers use the neutral names.

/** @see sheetCols */
export function animClipSheetCols(sheet: AnimClipSheetData): number {
    return sheetCols(sheet);
}

/** @see sheetRows */
export function animClipSheetRows(sheet: AnimClipSheetData): number {
    return sheetRows(sheet);
}

/** @see sheetCellRect */
export function animClipCellRect(
    sheet: AnimClipSheetData,
    cell: number,
): { x: number; y: number; width: number; height: number } {
    return sheetCellRect(sheet, cell);
}

/** @see sheetCellUv */
export function animClipCellUv(
    sheet: AnimClipSheetData,
    cell: number,
): { uvOffset: { x: number; y: number }; uvScale: { x: number; y: number } } {
    return sheetCellUv(sheet, cell);
}

/** The frame's source image and top-left pixel crop, shared by the player and editor. */
export function animClipFrameImage(sheet: AnimClipSheetData | undefined, frame: AnimClipFrameData): {
    texture: string | undefined;
    crop?: AnimClipFrameData['atlasFrame'];
} {
    if (sheet && frame.cell !== undefined) {
        const crop = animClipCellRect(sheet, frame.cell);
        return { texture: sheet.texture, crop: { ...crop, pageWidth: sheet.pageWidth, pageHeight: sheet.pageHeight } };
    }
    return { texture: frame.texture, crop: frame.atlasFrame };
}

/** Compose an authored crop with the position of its image in a packed atlas. */
export function animClipImageUv(crop: AnimClipFrameData['atlasFrame'], atlas?: AtlasFrameInfo | null) {
    const uv = crop ? uvRectFromPixels(crop, crop.pageWidth, crop.pageHeight) : undefined;
    return atlas ? atlasFrameUv(atlas, uv) : uv;
}

// =============================================================================
// Frame geometry — size and anchor
// =============================================================================

/**
 * True once the clip or any frame declares an anchor or offset. All or nothing,
 * or plain frames would keep the last frame's override.
 */
export function animClipDrivesPivot(data: AnimClipAssetData): boolean {
    return data.pivot !== undefined
        || data.frames.some(f => f.pivot !== undefined || f.offset !== undefined);
}

/**
 * True for `'frame'` sizing, or any frame size or offset: an offset needs the
 * frame's own size, or one clip would shift differently on two entities.
 */
export function animClipDrivesSize(data: AnimClipAssetData): boolean {
    return data.frameSizing === 'frame'
        || data.frames.some(f => f.size !== undefined || f.offset !== undefined);
}

/** The frame's size, else `natural`; null when the clip does not own size. */
export function animClipFrameSize(
    data: AnimClipAssetData,
    frame: AnimClipFrameData,
    natural?: AnimClipVec2 | null,
): AnimClipVec2 | null {
    return resolveFrameSize(frame, natural, !!frame.size || animClipDrivesSize(data));
}

function resolveFrameSize(frame: AnimClipFrameData, natural: AnimClipVec2 | null | undefined, drivesSize: boolean): AnimClipVec2 | null {
    const size = frame.size ?? (drivesSize ? natural : null);
    return size ? { x: size.x, y: size.y } : null;
}

function defaultClipPivot(data: AnimClipAssetData): AnimClipPivotData | null {
    return animClipDrivesPivot(data) ? data.pivot ?? DEFAULT_ANIM_CLIP_PIVOT : null;
}

/**
 * The frame's anchor, else the clip's, else centred; null when the clip authors
 * none. The runtime bake, the viewport projection and the editor handle all use it.
 */
export function animClipFramePivot(
    data: AnimClipAssetData,
    frame: AnimClipFrameData,
    size?: AnimClipVec2 | null,
): AnimClipPivotData | null {
    return resolveFramePivot(frame, size, frame.pivot ?? defaultClipPivot(data));
}

function resolveFramePivot(frame: AnimClipFrameData, size: AnimClipVec2 | null | undefined, base: AnimClipPivotData | null): AnimClipPivotData | null {
    if (!frame.offset) return base ? { x: base.x, y: base.y } : null;
    // Moving the artwork one way moves the anchor the other. Without a size the
    // shift is dropped, which animClipDrivesSize prevents for clips with offsets.
    if (!size || size.x <= 0 || size.y <= 0) return base ? { x: base.x, y: base.y } : null;
    const b = base ?? DEFAULT_ANIM_CLIP_PIVOT;
    return { x: b.x - frame.offset.x / size.x, y: b.y - frame.offset.y / size.y };
}

// =============================================================================
// Parsing / serialization
// =============================================================================

const DEFAULT_FPS = 12;

function posInt(v: unknown, fallback: number): number {
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback;
}

function nonNeg(v: unknown, fallback: number): number {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** Unclamped: an anchor outside 0..1 is legal on `Sprite.pivot` too. */
function pivotOf(v: unknown): AnimClipPivotData | undefined {
    const p = v as { x?: unknown; y?: unknown } | null | undefined;
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return undefined;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return undefined;
    return { x: p.x, y: p.y };
}

/** `positive` rejects a non-positive size, which would divide an offset by zero. */
function vec2Of(v: unknown, positive: boolean): AnimClipVec2 | undefined {
    const p = v as { x?: unknown; y?: unknown } | null | undefined;
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return undefined;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return undefined;
    if (positive && (p.x <= 0 || p.y <= 0)) return undefined;
    return { x: p.x, y: p.y };
}

/** Tolerant of missing fields. */
export function parseAnimClipAsset(rawJson: unknown): AnimClipAssetData {
    const raw = rawJson as Record<string, any> | null | undefined;
    let sheet: AnimClipSheetData | undefined;
    const rs = raw?.sheet;
    if (rs && typeof rs.texture === 'string' && rs.texture) {
        sheet = {
            texture: rs.texture,
            cellWidth: posInt(rs.cellWidth, 32),
            cellHeight: posInt(rs.cellHeight, 32),
            margin: nonNeg(rs.margin, 0),
            spacing: nonNeg(rs.spacing, 0),
            pageWidth: posInt(rs.pageWidth, 1),
            pageHeight: posInt(rs.pageHeight, 1),
            ...(typeof rs.picture?.category === 'string' && rs.picture.category.trim() && typeof rs.picture?.label === 'string' && rs.picture.label.trim()
                ? { picture: { category: rs.picture.category.trim(), label: rs.picture.label.trim() } } : {}),
        };
    }
    const frames: AnimClipFrameData[] = [];
    for (const f of Array.isArray(raw?.frames) ? raw.frames : []) {
        if (!f) continue;
        const duration = isSpriteFrameDuration(f.duration) ? f.duration : undefined;
        const framePivot = pivotOf(f.pivot);
        const frameSize = vec2Of(f.size, true);
        const frameOffset = vec2Of(f.offset, false);
        if (sheet && typeof f.cell === 'number' && Number.isInteger(f.cell) && f.cell >= 0) {
            frames.push({
                cell: f.cell,
                ...(duration !== undefined ? { duration } : {}),
                ...(framePivot ? { pivot: framePivot } : {}),
                ...(frameSize ? { size: frameSize } : {}),
                ...(frameOffset ? { offset: frameOffset } : {}),
            });
        } else if ((typeof f.texture === 'string' && f.texture) || (typeof f.label === 'string' && f.label.trim())) {
            const frame: AnimClipFrameData = {};
            if (typeof f.texture === 'string' && f.texture) frame.texture = f.texture;
            if (typeof f.label === 'string' && f.label.trim()) frame.label = f.label.trim();
            if (typeof f.category === 'string' && f.category.trim()) frame.category = f.category.trim();
            if (duration !== undefined) frame.duration = duration;
            if (framePivot) frame.pivot = framePivot;
            if (frameSize) frame.size = frameSize;
            if (frameOffset) frame.offset = frameOffset;
            const af = f.atlasFrame;
            if (af && [af.x, af.y, af.width, af.height, af.pageWidth, af.pageHeight]
                .every((n: unknown) => typeof n === 'number' && Number.isFinite(n))) {
                frame.atlasFrame = {
                    x: af.x, y: af.y, width: af.width, height: af.height,
                    pageWidth: af.pageWidth, pageHeight: af.pageHeight,
                };
            }
            frames.push(frame);
        }
    }
    const events: AnimClipEventData[] = [];
    for (const e of Array.isArray(raw?.events) ? raw.events : []) {
        if (e && typeof e.name === 'string' && e.name
            && typeof e.frame === 'number' && Number.isInteger(e.frame) && e.frame >= 0) {
            events.push({ frame: e.frame, name: e.name, ...(e.data !== undefined ? { data: e.data } : {}) });
        }
    }
    const clipPivot = pivotOf(raw?.pivot);
    const clipCategory = typeof raw?.category === 'string' && raw.category.trim() ? raw.category.trim() : undefined;
    const sizing: AnimClipSizing | undefined = raw?.frameSizing === 'frame' ? 'frame'
        : raw?.frameSizing === 'entity' ? 'entity' : undefined;
    return {
        version: typeof raw?.version === 'string' ? raw.version : ANIM_CLIP_FORMAT_VERSION,
        type: 'animation-clip',
        fps: posInt(raw?.fps, DEFAULT_FPS),
        loop: typeof raw?.loop === 'boolean' ? raw.loop : true,
        ...(clipPivot ? { pivot: clipPivot } : {}),
        ...(sizing ? { frameSizing: sizing } : {}),
        ...(clipCategory ? { category: clipCategory } : {}),
        ...(sheet ? { sheet } : {}),
        frames,
        ...(events.length ? { events } : {}),
    };
}

/**
 * Drops empty fields and stamps the current format version, since this writer
 * produced what is on disk whatever the file claimed when read.
 */
export function serializeAnimClip(asset: AnimClipAssetData): Record<string, unknown> {
    return {
        version: ANIM_CLIP_FORMAT_VERSION,
        type: 'animation-clip',
        fps: asset.fps ?? DEFAULT_FPS,
        loop: asset.loop ?? true,
        ...(asset.pivot ? { pivot: { ...asset.pivot } } : {}),
        ...(asset.frameSizing ? { frameSizing: asset.frameSizing } : {}),
        ...(asset.category ? { category: asset.category } : {}),
        // A half-typed picture (category or label missing) is not written.
        ...(asset.sheet ? { sheet: { ...asset.sheet, picture: undefined, ...(asset.sheet.picture?.category && asset.sheet.picture.label ? { picture: { ...asset.sheet.picture } } : {}) } } : {}),
        frames: asset.frames.map(f => ({
            ...f,
            ...(f.pivot ? { pivot: { ...f.pivot } } : {}),
            ...(f.size ? { size: { ...f.size } } : {}),
            ...(f.offset ? { offset: { ...f.offset } } : {}),
        })),
        ...(asset.events && asset.events.length ? { events: asset.events.map(e => ({ ...e })) } : {}),
    };
}

export function createAnimClip(
    texture: string,
    cellWidth: number,
    cellHeight: number,
    pageWidth: number,
    pageHeight: number,
): AnimClipAssetData {
    return {
        version: ANIM_CLIP_FORMAT_VERSION,
        type: 'animation-clip',
        fps: DEFAULT_FPS,
        loop: true,
        sheet: { texture, cellWidth, cellHeight, margin: 0, spacing: 0, pageWidth, pageHeight },
        frames: [],
    };
}

/** Owns size from the start: an image sequence is not meant to draw at one shared size. */
export function createAnimClipFromTextures(textures: string[]): AnimClipAssetData {
    return {
        version: ANIM_CLIP_FORMAT_VERSION,
        type: 'animation-clip',
        fps: DEFAULT_FPS,
        loop: true,
        frameSizing: 'frame',
        frames: textures.filter(t => !!t).map(texture => ({ texture })),
    };
}

// =============================================================================
// Runtime clip resolution
// =============================================================================

export function extractAnimClipTexturePaths(data: AnimClipAssetData): string[] {
    const paths = new Set<string>();
    if (data.sheet?.texture) {
        paths.add(data.sheet.texture);
    }
    for (const frame of data.frames) {
        if (frame.texture) {
            paths.add(frame.texture);
        }
    }
    return Array.from(paths);
}

/** @internal A source image, possibly packed inside a shared GPU texture. */
export interface AnimClipTexture {
    handle: number;
    size?: AnimClipVec2;
    atlas?: AtlasFrameInfo | null;
}

/**
 * @p textureSizes gives each frame texture's pixel size, the natural size a clip
 * that owns size falls back to.
 */
export function parseAnimClipData(
    clipPath: string,
    data: AnimClipAssetData,
    textureHandles: Map<string, number>,
    textureSizes?: Map<string, AnimClipVec2>,
): SpriteAnimClip {
    return bakeAnimClip(clipPath, data, ref => ({
        handle: textureHandles.get(ref) ?? 0, size: textureSizes?.get(ref),
    }));
}

/** @internal Resolve frames in their authored image before placing them on the GPU texture. */
export function bakeAnimClip(
    clipPath: string, data: AnimClipAssetData,
    textureFor: (ref: string) => AnimClipTexture | undefined,
): SpriteAnimClip {
    const sheet = data.sheet;
    const cellCount = sheet ? animClipSheetCols(sheet) * animClipSheetRows(sheet) : 0;
    const drivesSize = animClipDrivesSize(data);
    const defaultPivot = defaultClipPivot(data);
    let missingNatural = 0;
    const clip: SpriteAnimClip = {
        name: clipPath,
        fps: data.fps ?? DEFAULT_FPS,
        loop: data.loop ?? true,
        ...(sheet?.picture ? { skin: { ...sheet.picture } } : {}),
        ...(drivesSize ? { ownsSize: true } : {}),
        ...(data.events?.length ? { events: data.events.map(e => ({ frame: e.frame, name: e.name, data: e.data })) } : {}),
        frames: data.frames.map(f => {
            const { texture: ref, crop } = animClipFrameImage(sheet, f);
            const texture = textureFor(ref ?? '');
            const natural = crop ? { x: crop.width, y: crop.height } : texture?.size;
            const size = resolveFrameSize(f, natural, drivesSize);
            if (drivesSize && !size) missingNatural++;
            const pivot = resolveFramePivot(f, size, f.pivot ?? defaultPivot);
            if (sheet && f.cell !== undefined && f.cell >= cellCount) {
                log.warn('asset', `${clipPath}: frame cell ${f.cell} outside the ${cellCount}-cell sheet grid; clamped`);
            }
            const category = f.category ?? data.category;
            return {
                texture: texture?.handle ?? 0,
                duration: f.duration,
                ...(pivot ? { pivot } : {}),
                ...(size ? { size } : {}),
                ...animClipImageUv(crop, texture?.atlas),
                // The cook trims borders only of images no clip crops.
                ...(crop ? {} : atlasFrameImageRect(texture?.atlas)),
                // A library picture's size, and the anchor its offset implies, resolve once the entity's library is known.
                ...(f.label && category ? { picture: { category, label: f.label }, ...(f.offset ? { offset: { ...f.offset } } : {}),
                    basePivot: f.pivot ?? defaultPivot ?? undefined } : {}),
            };
        }),
    };
    if (sheet?.picture && textureFor(sheet.texture)?.atlas) {
        log.warn('asset', `${clipPath}: the sheet is packed into an atlas, so another library's sheet would be cut wrongly; keep a skinned sheet out of the atlas`);
    }
    if (missingNatural > 0) {
        log.warn('asset', `${clipPath}: ${missingNatural} frame(s) own their size but no natural size was available; they draw at the entity's`);
    }
    return clip;
}
