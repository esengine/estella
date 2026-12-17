// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavDebugDraw.ts
 * @brief   The navigable world, drawn by the running game.
 *
 * Drawn from the surface the search reads, through {@link NavSurface.describe}, so the picture cannot disagree
 * with the routes and a grid and a mesh share one drawer.
 */
import type { App } from '../../app/app';
import type { Color, Vec3 } from '../../types';
import { Draw } from '../../render/draw';
import { defineResource } from '../../ecs/resource';
import { registerWorldDrawCallback } from '../../render/customDraw';
import { Nav, type Navigation } from './Navigation';
import type { NavSurface } from './NavSurface';

export interface NavDebugDrawConfig {
    enabled: boolean;
    showFaces: boolean;
    showBorders: boolean;
    showLinks: boolean;
}

/** Off until a game turns it on: a surface is thousands of faces and each is a loop. */
export const NavDebugDraw = defineResource<NavDebugDrawConfig>({
    enabled: false,
    showFaces: true,
    showBorders: true,
    showLinks: true,
}, 'NavDebugDraw');

const FACE: Color = { r: 0.3, g: 0.9, b: 0.5, a: 0.55 };
const BORDER: Color = { r: 1.0, g: 0.35, b: 0.3, a: 0.9 };
const LINK: Color = { r: 0.45, g: 0.7, b: 1.0, a: 0.95 };
/** World units, at 100 to the metre. */
const LINE_THICKNESS = 1.5;
/** Lift off the ground so the lines do not z-fight the floor. */
const LIFT = 1;
/** Faces drawn per frame; past it the overlay would dominate the frame. Raise `cellSize` to see more of a big world. */
const MAX_FACES = 4096;

/** Exported for the unit test, which counts what it asked to be drawn. */
export function drawNavDebug(surface: NavSurface | null, cfg: NavDebugDrawConfig): void {
    if (!surface || !cfg.enabled) return;
    const up = surface.up;
    const lx = up.x * LIFT, ly = up.y * LIFT, lz = up.z * LIFT;
    const a: Vec3 = { x: 0, y: 0, z: 0 };
    const b: Vec3 = { x: 0, y: 0, z: 0 };
    let faces = 0;

    surface.describe({
        face(corners) {
            if (!cfg.showFaces || faces >= MAX_FACES) return;
            faces++;
            for (let i = 0; i < corners.length; i++) {
                const p = corners[i]!;
                const q = corners[(i + 1) % corners.length]!;
                a.x = p.x + lx; a.y = p.y + ly; a.z = p.z + lz;
                b.x = q.x + lx; b.y = q.y + ly; b.z = q.z + lz;
                Draw.line3D(a, b, FACE, LINE_THICKNESS);
            }
        },
        border(p, q) {
            if (!cfg.showBorders) return;
            a.x = p.x + lx; a.y = p.y + ly; a.z = p.z + lz;
            b.x = q.x + lx; b.y = q.y + ly; b.z = q.z + lz;
            Draw.line3D(a, b, BORDER, LINE_THICKNESS);
        },
        link(p, q) {
            if (!cfg.showLinks) return;
            a.x = p.x + lx; a.y = p.y + ly; a.z = p.z + lz;
            b.x = q.x + lx; b.y = q.y + ly; b.z = q.z + lz;
            Draw.line3D(a, b, LINK, LINE_THICKNESS * 2);
        },
    });
}

export function setupNavDebugDraw(app: App): () => void {
    app.insertResource(NavDebugDraw,
        { enabled: false, showFaces: true, showBorders: true, showLinks: true });
    return registerWorldDrawCallback(NavDebugDraw._id, app.world, () => {
        const cfg = app.getResource<NavDebugDrawConfig>(NavDebugDraw);
        if (!cfg?.enabled) return;
        drawNavDebug(app.getResource<Navigation>(Nav)?.surface ?? null, cfg);
    });
}
