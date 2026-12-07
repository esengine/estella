// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The instances of the dynamic GI's scene, from what a scene's renderers are. Apart from the system that feeds the engine (dynamicGISystem.ts)
 * so that it stands on nothing but the GI's own data: the pipeline's tests build a scene with it, and they are compiled without the App.
 */
import { analyticBox, type GIInstance } from './gpuScene';
import type { MeshSdf } from './meshSdfFormat';
import type { MeshCards } from './cardFormat';

/** Where a renderer stands: the world pose of its Transform, by shape (a `TransformData` is one). */
export interface GIPose {
    worldPosition: { x: number; y: number; z: number };
    worldRotation: { x: number; y: number; z: number; w: number };
    worldScale: { x: number; y: number; z: number };
}

const CUBE = 100;  // the built-in cube is 100 units across

function matrixOf(t: GIPose, scale = 1): number[] {
    const { x, y, z, w } = t.worldRotation, p = t.worldPosition;
    return [
        (1 - 2 * (y * y + z * z)) * scale, 2 * (x * y + z * w) * scale, 2 * (x * z - y * w) * scale, 0,
        2 * (x * y - z * w) * scale, (1 - 2 * (x * x + z * z)) * scale, 2 * (y * z + x * w) * scale, 0,
        2 * (x * z + y * w) * scale, 2 * (y * z - x * w) * scale, (1 - 2 * (x * x + y * y)) * scale, 0,
        p.x, p.y, p.z, 1,
    ];
}

/** What the system reads of one MeshRenderer: enough to place it in the GI scene. */
export interface GIEntry {
    mesh: number;
    transform: GIPose;
    colour: readonly [number, number, number];
    emissive: readonly [number, number, number];
    /** Lookup key for the complete bake bound to this mesh. An analytic cube needs none. */
    path: string | null;
}

export interface GISidecars { sdf: MeshSdf; cards: MeshCards }

/**
 * The instances of the GI scene from the renderers: a built-in cube is a box of its world scale (with its colour and emission); any other
 * mesh uses its bound distance field and surface cards when it has both and is scaled the same along every axis (a distance field
 * does not survive a stretch). Everything else is not in the GI scene.
 */
function poseKey(e: GIEntry): string {
    const s = e.transform.worldScale, p = e.transform.worldPosition, q = e.transform.worldRotation;
    return `${[p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z].map((v) => v.toFixed(3)).join(',')};${e.colour.join(',')};${e.emissive.join(',')}`;
}

/**
 * What `buildInstances` would make of the entries, as a string, without making it. The system asks this every frame and builds only when it
 * changes: building is the distance fields and cards of every box, which is milliseconds on a desktop and tens on a phone, and a scene that
 * has not moved should cost a string compare and not that.
 */
export function instanceKey(entries: readonly GIEntry[], cube: number, sidecars: (path: string) => GISidecars | null): string {
    let key = '';
    for (const e of entries) {
        const s = e.transform.worldScale;
        if (e.mesh === cube) key += `|c${poseKey(e)}`;
        else if (e.path) {
            if (!sidecars(e.path)) continue;
            const lo = Math.min(s.x, s.y, s.z), hi = Math.max(s.x, s.y, s.z);
            if (lo <= 0 || hi / lo > 1.05) continue;
            key += `|m${e.path};${poseKey(e)}`;
        }
    }
    return key;
}

/** The most pixels along a side of a box's card, and the card pixels the boxes of a scene share between them. */
const BOX_CARD_RESOLUTION = 24, BOX_CARD_PIXELS = 4096;

/** The pixels the six cards of a box of `size` hold at a pixel of `cell` (analyticBox lays them out so). */
function boxCardPixels(size: readonly number[], cell: number): number {
    const px = Math.max(cell, Math.max(...size) / BOX_CARD_RESOLUTION);
    const along = size.map((s) => Math.max(1, Math.min(BOX_CARD_RESOLUTION, Math.ceil(s / px))));
    return 2 * (along[0]! * along[1]! + along[1]! * along[2]! + along[0]! * along[2]!);
}

/**
 * The size of a card pixel for a scene's boxes: the finest one world length that keeps them all within BOX_CARD_PIXELS, found by halving.
 * One length for all, so a wall and the crate against it are lit at the same grain; and set by the total, not by the largest box, so one
 * wide ground under a room does not leave the room's walls a few pixels each.
 */
export function boxCardCell(sizes: readonly (readonly number[])[]): number {
    if (sizes.length === 0) return 1;
    let lo = 1e-3, hi = Math.max(1, ...sizes.flat());
    for (let i = 0; i < 40; i++) {
        const mid = Math.sqrt(lo * hi);
        if (sizes.reduce((sum, size) => sum + boxCardPixels(size, mid), 0) > BOX_CARD_PIXELS) lo = mid; else hi = mid;
    }
    return hi;
}

export function buildInstances(entries: readonly GIEntry[], cube: number, sidecars: (path: string) => GISidecars | null): { instances: GIInstance[]; key: string } {
    const instances: GIInstance[] = [];
    let key = '';
    const cardCell = boxCardCell(entries.filter((e) => e.mesh === cube).map((e) => [e.transform.worldScale.x * CUBE, e.transform.worldScale.y * CUBE, e.transform.worldScale.z * CUBE]));
    for (const e of entries) {
        const s = e.transform.worldScale;
        const pose = poseKey(e);
        if (e.mesh === cube) {
            const size: [number, number, number] = [s.x * CUBE, s.y * CUBE, s.z * CUBE];
            const { cards, ...sdf } = analyticBox(size, e.colour, cardCell, BOX_CARD_RESOLUTION, e.emissive);
            instances.push({ sdf, cards, worldFromLocal: matrixOf({ ...e.transform, worldScale: { x: 1, y: 1, z: 1 } }) });
            key += `|c${pose}`;
        } else if (e.path) {
            const found = sidecars(e.path);
            if (!found) continue;
            const lo = Math.min(s.x, s.y, s.z), hi = Math.max(s.x, s.y, s.z);
            if (lo <= 0 || hi / lo > 1.05) continue;
            instances.push({ sdf: found.sdf, cards: found.cards, worldFromLocal: matrixOf(e.transform, (s.x + s.y + s.z) / 3) });
            key += `|m${e.path};${pose}`;
        }
    }
    return { instances, key };
}

/** The settings of the first enabled `dynamicGI` effect of the volumes, or null when there is none. */
