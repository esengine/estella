// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    giInstances.ts
 * @brief   The dynamic GI's scene instances, from a scene's renderers.
 *
 * Apart from dynamicGISystem.ts so the pipeline's tests, compiled without the App, can build a scene with it.
 */
import { analyticBox, type GIInstance } from './gpuScene';
import type { MeshSdf } from './meshSdfFormat';
import type { MeshCards } from './cardFormat';

/** A `TransformData` is one. */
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

export interface GIEntry {
    mesh: number;
    transform: GIPose;
    colour: readonly [number, number, number];
    emissive: readonly [number, number, number];
    /** The complete bake bound to this mesh. An analytic cube needs none. */
    path: string | null;
}

export interface GISidecars { sdf: MeshSdf; cards: MeshCards }

/**
 * A built-in cube is a box of its world scale; any other mesh needs its bound field and cards and a uniform scale (a distance field
 * does not survive a stretch). Everything else is left out.
 */
function poseKey(e: GIEntry): string {
    const s = e.transform.worldScale, p = e.transform.worldPosition, q = e.transform.worldRotation;
    return `${[p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z].map((v) => v.toFixed(3)).join(',')};${e.colour.join(',')};${e.emissive.join(',')}`;
}

/**
 * Asked every frame; building runs only when it changes, since building costs tens of milliseconds on a phone and a still scene
 * should cost a string compare.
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

/** As analyticBox lays them out. */
function boxCardPixels(size: readonly number[], cell: number): number {
    const px = Math.max(cell, Math.max(...size) / BOX_CARD_RESOLUTION);
    const along = size.map((s) => Math.max(1, Math.min(BOX_CARD_RESOLUTION, Math.ceil(s / px))));
    return 2 * (along[0]! * along[1]! + along[1]! * along[2]! + along[0]! * along[2]!);
}

/**
 * The finest pixel size keeping all boxes within BOX_CARD_PIXELS. One size for all, so a wall and the crate against it are lit at the
 * same grain; set by the total, not the largest box, so a wide ground does not leave the room's walls a few pixels each.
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

/** The first enabled `dynamicGI` effect's settings, or null. */
