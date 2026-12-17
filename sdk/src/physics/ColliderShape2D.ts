// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ColliderShape2D.ts
 * @brief   2D collider components as shape descriptors and world-pixel outlines, shared by every visualizer.
 *
 * Shape fields are metres as stored; `ppu` scales them to world pixels in shapeCenter and collider2DOutline.
 */
import type { Vec2 } from '../types';
import type { World } from '../ecs/world';
import {
    BoxCollider2D, CircleCollider2D, CapsuleCollider2D,
    SegmentCollider2D, PolygonCollider2D, ChainCollider2D,
} from './PhysicsComponents';
import type {
    BoxCollider2DData, CircleCollider2DData, CapsuleCollider2DData,
    SegmentCollider2DData, PolygonCollider2DData, ChainCollider2DData,
} from './PhysicsComponents';
import { decomposePolygon2D } from './polygonDecompose2D';

/** Segments per capsule end cap. */
export const CAPSULE_ARC_SEGMENTS = 16;

/** Box2D builds no chain below four points. */
export const MIN_CHAIN_POINTS = 4;

/** Metres. Segment, polygon and chain carry their points directly, relative to the entity origin. */
export type Collider2DShape =
    | { kind: 'box'; halfExtents: Vec2; offset: Vec2 }
    | { kind: 'circle'; radius: number; offset: Vec2 }
    | { kind: 'capsule'; radius: number; halfHeight: number; offset: Vec2 }
    | { kind: 'segment'; point1: Vec2; point2: Vec2 }
    | { kind: 'polygon'; vertices: Vec2[] }
    | { kind: 'chain'; points: Vec2[]; isLoop: boolean };

/** A disabled collider is absent from the physics world; the runtime overlay skips it, the editor still draws it. */
export interface Collider2DInstance {
    shape: Collider2DShape;
    isSensor: boolean;
    enabled: boolean;
}

/** World pixels. Circles stay as centre and radius so a backend can stroke true arcs. */
export interface Collider2DOutline {
    polylines: Vec2[][];
    circles: { c: Vec2; r: number }[];
    /** The authored outline when it differs from what collides; backends must stroke it distinctly. */
    declined?: Vec2[][];
}

const ZERO: Vec2 = { x: 0, y: 0 };

/** Metres; zero for segment, polygon and chain. */
export function shapeOffset(shape: Collider2DShape): Vec2 {
    return (shape.kind === 'box' || shape.kind === 'circle' || shape.kind === 'capsule')
        ? shape.offset
        : ZERO;
}

/** World pixels: entity position plus the offset rotated by the entity angle. Every collider drawer uses it. */
export function shapeCenter(shape: Collider2DShape, worldPos: Vec2, angle: number, ppu: number): Vec2 {
    const off = shapeOffset(shape);
    const ox = off.x * ppu;
    const oy = off.y * ppu;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    return { x: worldPos.x + ox * cos - oy * sin, y: worldPos.y + ox * sin + oy * cos };
}

/** World pixels, rotated by `angle` about `center` (see {@link shapeCenter}). */
export function collider2DOutline(shape: Collider2DShape, center: Vec2, angle: number, ppu: number): Collider2DOutline {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const w = (lx: number, ly: number): Vec2 => ({ x: center.x + lx * cos - ly * sin, y: center.y + lx * sin + ly * cos });

    switch (shape.kind) {
        case 'box': {
            const hx = shape.halfExtents.x * ppu;
            const hy = shape.halfExtents.y * ppu;
            const p = [w(-hx, -hy), w(hx, -hy), w(hx, hy), w(-hx, hy)];
            return { polylines: [[...p, p[0]]], circles: [] };
        }
        case 'circle':
            return { polylines: [], circles: [{ c: center, r: shape.radius * ppu }] };
        case 'capsule': {
            const r = shape.radius * ppu;
            const hh = shape.halfHeight * ppu;
            // One closed loop: left side up, top cap, right side down, bottom cap.
            const pts: Vec2[] = [w(-r, -hh), w(-r, hh)];
            for (let i = 1; i <= CAPSULE_ARC_SEGMENTS; i++) {
                const a = (i / CAPSULE_ARC_SEGMENTS) * Math.PI;
                pts.push(w(-r * Math.cos(a), hh + r * Math.sin(a)));
            }
            pts.push(w(r, -hh));
            for (let i = 1; i <= CAPSULE_ARC_SEGMENTS; i++) {
                const a = Math.PI + (i / CAPSULE_ARC_SEGMENTS) * Math.PI;
                pts.push(w(-r * Math.cos(a), -hh + r * Math.sin(a)));
            }
            return { polylines: [pts], circles: [] };
        }
        case 'segment':
            return {
                polylines: [[w(shape.point1.x * ppu, shape.point1.y * ppu), w(shape.point2.x * ppu, shape.point2.y * ppu)]],
                circles: [],
            };
        case 'polygon': {
            const ring = (vs: readonly Vec2[]): Vec2[][] => {
                const p = vs.map((v) => w(v.x * ppu, v.y * ppu));
                return p.length > 0 ? [[...p, p[0]]] : [];
            };
            // A partitionable ring is the collision boundary, so it draws as one outline.
            const { pieces, degenerate } = decomposePolygon2D(shape.vertices);
            if (!degenerate && pieces.length > 0) return { polylines: ring(shape.vertices), circles: [] };
            // It crosses itself, or has no area: what collides is not what was drawn.
            return {
                polylines: pieces.flatMap((piece) => ring(piece)),
                circles: [],
                declined: ring(shape.vertices),
            };
        }
        case 'chain': {
            const p = shape.points.map((v) => w(v.x * ppu, v.y * ppu));
            if (p.length < 2) return { polylines: [], circles: [] };
            return { polylines: [shape.isLoop ? [...p, p[0]] : p], circles: [] };
        }
    }
}

/** In addShapeForEntity's order. A chain has no sensor flag and reports false. */
export function readCollider2DShapes(world: World, entity: number): Collider2DInstance[] {
    const out: Collider2DInstance[] = [];
    const isEnabled = (c: { enabled?: boolean }): boolean => c.enabled !== false;
    if (world.has(entity, BoxCollider2D)) {
        const b = world.get(entity, BoxCollider2D) as BoxCollider2DData;
        out.push({ shape: { kind: 'box', halfExtents: b.halfExtents, offset: b.offset }, isSensor: b.isSensor, enabled: isEnabled(b) });
    }
    if (world.has(entity, CircleCollider2D)) {
        const c = world.get(entity, CircleCollider2D) as CircleCollider2DData;
        out.push({ shape: { kind: 'circle', radius: c.radius, offset: c.offset }, isSensor: c.isSensor, enabled: isEnabled(c) });
    }
    if (world.has(entity, CapsuleCollider2D)) {
        const c = world.get(entity, CapsuleCollider2D) as CapsuleCollider2DData;
        out.push({ shape: { kind: 'capsule', radius: c.radius, halfHeight: c.halfHeight, offset: c.offset }, isSensor: c.isSensor, enabled: isEnabled(c) });
    }
    if (world.has(entity, SegmentCollider2D)) {
        const s = world.get(entity, SegmentCollider2D) as SegmentCollider2DData;
        out.push({ shape: { kind: 'segment', point1: s.point1, point2: s.point2 }, isSensor: s.isSensor, enabled: isEnabled(s) });
    }
    if (world.has(entity, PolygonCollider2D)) {
        const p = world.get(entity, PolygonCollider2D) as PolygonCollider2DData;
        out.push({ shape: { kind: 'polygon', vertices: p.vertices }, isSensor: p.isSensor, enabled: isEnabled(p) });
    }
    if (world.has(entity, ChainCollider2D)) {
        const c = world.get(entity, ChainCollider2D) as ChainCollider2DData;
        out.push({ shape: { kind: 'chain', points: c.points, isLoop: c.isLoop }, isSensor: false, enabled: isEnabled(c) });
    }
    return out;
}
