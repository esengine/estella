// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    terrainBand2D.ts
 * @brief   A 2D ground drawn along a Spline: a filled body, a lip along its surface, and the chain collider that stands on it.
 *
 *          The lip is one strip all along the surface, or (`edgeMode` By Angle) three by how the surface faces: a top lip where it faces up
 *          (grass on a hill), a side lip on a wall (earth) and an under lip where it faces down (rock on a ceiling), each with its own
 *          image, width and colour.
 *
 * @details An open spline is a ground profile: the fill reaches from the curve down to `depth` below its lowest point, and the lip runs along
 *          the curve. A closed one is a shape (an island, a platform): the fill is what it encloses and the lip runs round the inside of
 *          its rim. Either way the curve is read in the entity's own x, y, the way a sprite is, so moving the entity moves the ground.
 *
 *          The mesh is the entity's own MeshRenderer geometry (so it sorts, batches and saves like any other, and the renderer's texture
 *          and tint apply), rebuilt only when the spline or the band's fields change. The fill's texture coordinates are in world units
 *          over `tile`, so a texture repeats at one size however the curve is drawn.
 */
import type { App } from '../app/app';
import type { Entity, Vec2 } from '../types';
import { defineSystem, Schedule } from '../ecs/system';
import { defineComponent, MeshRenderer, Canvas, type ComponentDef, type MeshRendererGeometry } from '../ecs/component';
import { MeshRenderers } from '../render/meshRenderer';
import { triangulateRing } from '../render/vectorPath';
import { ChainCollider2D, type ChainCollider2DData } from '../physics/PhysicsComponents';
import { SplineCurve, type SplinePoint } from './curve';
import { Spline, type SplineData } from './splineComponent';
import { Transform } from '../ecs/component';

/** The fields of the `TerrainBand2D` component. @experimental */
export interface TerrainBand2DData {
    /** How far apart, along the curve, the points of the outline are: smaller is smoother and costs more triangles. */
    resolution: number;
    /** An open spline's fill reaches this far below its lowest point. A closed one ignores it. */
    depth: number;
    /** The length of one repeat of the fill's texture, in world units. */
    tile: number;
    /** How wide the lip along the surface is, drawn over the fill; 0 draws none. */
    edgeWidth: number;
    /** The lip's colour, multiplying the texture under it. */
    edgeColor: { r: number; g: number; b: number; a: number };
    /** An image the lip is drawn with, repeating along the surface (grass, snow, a rocky rim). None draws the lip as a flat colour in the fill's own mesh. */
    edgeTexture: number;
    /** The length of one repeat of the lip's image along the surface, in world units. */
    edgeTile: number;
    /** One lip all along the surface (`EdgeMode.All`), or a top, a side and an under lip by how each part faces (`EdgeMode.ByAngle`). */
    edgeMode: number;
    /** By Angle: a surface whose normal is within this many degrees of up is a top, within it of down is an under, and any other is a side. */
    flatAngle: number;
    /** By Angle: the side lip (a wall): its width, colour, image and image repeat, as `edge*` are the top lip's. */
    sideWidth: number;
    sideColor: { r: number; g: number; b: number; a: number };
    sideTexture: number;
    sideTile: number;
    /** By Angle: the under lip (a ceiling): its width, colour, image and image repeat. */
    underWidth: number;
    underColor: { r: number; g: number; b: number; a: number };
    underTexture: number;
    underTile: number;
    /** Whether the band gives its entity a chain collider along the surface, for a static body to carry. */
    collider: boolean;
}

/**
 * Ground along the `Spline` of the same entity, drawn by the entity's MeshRenderer.
 *
 * @experimental
 */
/** How a band's lip is laid. */
export const EdgeMode = { All: 0, ByAngle: 1 } as const;

export const TerrainBand2D: ComponentDef<TerrainBand2DData> = defineComponent<TerrainBand2DData>('TerrainBand2D', {
    resolution: 16, depth: 200, tile: 128, edgeWidth: 12, edgeColor: { r: 0.35, g: 0.65, b: 0.2, a: 1 }, edgeTexture: 0, edgeTile: 64,
    edgeMode: EdgeMode.All, flatAngle: 45,
    sideWidth: 12, sideColor: { r: 0.45, g: 0.3, b: 0.15, a: 1 }, sideTexture: 0, sideTile: 64,
    underWidth: 12, underColor: { r: 0.35, g: 0.35, b: 0.4, a: 1 }, underTexture: 0, underTile: 64,
    collider: false,
}, {
    assetFields: [{ field: 'edgeTexture', type: 'texture' }, { field: 'sideTexture', type: 'texture' }, { field: 'underTexture', type: 'texture' }],
    fields: {
        resolution: { min: 1, category: 'Shape', tooltip: 'How far apart, along the curve, the outline\'s points are. Smaller is smoother and costs more triangles.' },
        depth: { min: 0, category: 'Shape', tooltip: 'How far below its lowest point an open spline\'s fill reaches. A closed spline ignores it.' },
        tile: { min: 1, category: 'Look', tooltip: 'The length of one repeat of the fill\'s texture, in world units.' },
        edgeWidth: { min: 0, category: 'Look', tooltip: 'How wide the lip along the surface is, drawn over the fill. 0 draws none.' },
        edgeColor: { category: 'Look', tooltip: 'The lip\'s colour, multiplying the texture under it.' },
        edgeTexture: { category: 'Look', tooltip: 'An image the lip is drawn with, repeating along the surface. None draws the lip as a flat colour.' },
        edgeTile: { min: 1, category: 'Look', tooltip: 'The length of one repeat of the lip\'s image along the surface, in world units.' },
        edgeMode: {
            enum: [{ label: 'One lip', value: EdgeMode.All }, { label: 'By angle', value: EdgeMode.ByAngle }], category: 'Look',
            tooltip: 'One lip all along the surface, or a top, a side and an under lip by how each part of the surface faces. The Edge fields above are the top lip when By angle.',
        },
        flatAngle: {
            min: 1, max: 89, unit: '°', category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] },
            tooltip: 'A part of the surface within this many degrees of facing up is a top, within it of facing down is an under; the rest is a side.',
        },
        sideWidth: { min: 0, category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'How wide the lip is on a wall. 0 draws none.' },
        sideColor: { category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'The wall lip\'s colour, multiplying its image.' },
        sideTexture: { category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'An image the wall lip repeats along the surface. None draws it as a flat colour.' },
        sideTile: { min: 1, category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'The length of one repeat of the wall lip\'s image, in world units.' },
        underWidth: { min: 0, category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'How wide the lip is where the surface faces down. 0 draws none.' },
        underColor: { category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'The under lip\'s colour, multiplying its image.' },
        underTexture: { category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'An image the under lip repeats along the surface. None draws it as a flat colour.' },
        underTile: { min: 1, category: 'Look', shownWhen: { field: 'edgeMode', values: [EdgeMode.ByAngle] }, tooltip: 'The length of one repeat of the under lip\'s image, in world units.' },
        collider: { category: 'Collision', tooltip: 'Give this entity a chain collider along the surface. Add a static Rigidbody2D to make it solid.' },
    },
});

/** What a band is built into: the mesh, and the outline its collider follows. */
export interface TerrainBandBuild {
    geometry: MeshRendererGeometry;
    /** The lip as a mesh of its own, with its image laid along the surface by arc length, when the band has an `edgeTexture`; the lip is then not in `geometry`. By angle it is the top lip. */
    edge: MeshRendererGeometry | null;
    /** By angle: the side lip and the under lip as meshes of their own, when they have an image; else null, and a flat lip is in `geometry`. */
    sideEdge: MeshRendererGeometry | null;
    underEdge: MeshRendererGeometry | null;
    /** The surface, in the entity's own space: the curve for an open spline, the ring for a closed one. */
    outline: Vec2[];
    closed: boolean;
}

const lerpColor = (c: TerrainBand2DData['edgeColor']): number[] => [c.r, c.g, c.b, c.a];

/** Which way a part of the surface faces. */
type EdgeClass = 'top' | 'side' | 'under';
interface Lip { width: number; color: number[]; texture: number; tile: number }

/** The points of the curve, a `step` apart. An open curve ends on its last point; a closed one is a ring with no repeat. */
function sampleCurve(curve: SplineCurve, step: number): Vec2[] {
    const n = Math.max(curve.closed ? 3 : 2, Math.ceil(curve.length / Math.max(step, 1e-3)) + (curve.closed ? 0 : 1));
    const out: Vec2[] = [];
    const last = curve.closed ? n : n - 1;
    for (let i = 0; i < n; i++) {
        const p = curve.position((i / last) * curve.length);
        out.push({ x: p[0], y: p[1] });
    }
    return out;
}

const area = (ring: readonly Vec2[]): number => {
    let a = 0;
    for (let i = 0; i < ring.length; i++) { const p = ring[i]!, q = ring[(i + 1) % ring.length]!; a += p.x * q.y - q.x * p.y; }
    return a / 2;
};

/**
 * The geometry of a band over `points`. Pure: the same inputs give the same mesh.
 *
 * @experimental
 */
export function buildTerrainBand(points: readonly SplinePoint[], closedCurve: boolean, band: TerrainBand2DData): TerrainBandBuild | null {
    if (points.length < 2) return null;
    const curve = new SplineCurve(points, closedCurve);
    let outline = sampleCurve(curve, band.resolution);
    const closed = curve.closed;
    // A closed ring goes counter-clockwise (its surface faces out to the right of travel); an open profile goes left to right.
    if (closed ? area(outline) < 0 : outline[outline.length - 1]!.x < outline[0]!.x) outline = outline.slice().reverse();

    const fill: Vec2[] = closed ? outline : (() => {
        const bottom = Math.min(...outline.map((p) => p.y)) - Math.max(band.depth, 0);
        return [...outline, { x: outline[outline.length - 1]!.x, y: bottom }, { x: outline[0]!.x, y: bottom }];
    })();

    const positions: number[] = [], uvs: number[] = [], colors: number[] = [], indices: number[] = [];
    const tile = Math.max(band.tile, 1e-3);
    const push = (x: number, y: number, c: number[]): number => {
        positions.push(x, y); uvs.push(x / tile, y / tile); colors.push(c[0]!, c[1]!, c[2]!, c[3]!);
        return positions.length / 2 - 1;
    };
    const white = [1, 1, 1, 1];
    for (const p of fill) push(p.x, p.y, white);
    for (const i of triangulateRing(fill)) indices.push(i);

    // The lips: a strip from each surface point a lip's width into the fill, along the outline's surface side. One lip all along the surface, or by
    // angle a top, a side and an under, each on the parts of the surface that face that way. One with an image of its own is a mesh apart.
    const n = outline.length;
    const pieces = closed ? n : n - 1;
    const arcs: number[] = [0];
    for (let i = 1; i < n; i++) arcs.push(arcs[i - 1]! + Math.hypot(outline[i]!.x - outline[i - 1]!.x, outline[i]!.y - outline[i - 1]!.y));
    const inward: Vec2[] = [];
    for (let i = 0; i < n; i++) {
        const a = outline[closed ? (i + n - 1) % n : Math.max(i - 1, 0)]!;
        const c = outline[closed ? (i + 1) % n : Math.min(i + 1, n - 1)]!;
        const dx = c.x - a.x, dy = c.y - a.y, len = Math.hypot(dx, dy) || 1;
        // Into the fill is to the left of travel round a counter-clockwise ring; for an open profile (left to right) it is down, to the right.
        inward.push(closed ? { x: -dy / len, y: dx / len } : { x: dy / len, y: -dx / len });
    }
    const lipOf = (width: number, color: TerrainBand2DData['edgeColor'], texture: number, tile: number): Lip =>
        ({ width, color: lerpColor(color), texture, tile: Math.max(tile, 1e-3) });
    const byAngle = band.edgeMode === EdgeMode.ByAngle;
    const lips: Record<EdgeClass, Lip> = {
        top: lipOf(band.edgeWidth, band.edgeColor, band.edgeTexture, band.edgeTile),
        side: lipOf(band.sideWidth, band.sideColor, band.sideTexture, band.sideTile),
        under: lipOf(band.underWidth, band.underColor, band.underTexture, band.underTile),
    };
    // How piece i faces: its outward normal is the opposite of `inward`, and what matters is how far that is from straight up.
    const classOfPiece = (i: number): EdgeClass => {
        if (!byAngle) return 'top';
        const a = outline[i]!, c = outline[(i + 1) % n]!;
        const dx = c.x - a.x, dy = c.y - a.y, len = Math.hypot(dx, dy) || 1;
        const up = closed ? -dx / len : dx / len;   // the outward normal's y: right of travel round a ring, up from a left-to-right profile
        const flat = Math.cos((Math.min(Math.max(band.flatAngle, 1), 89) * Math.PI) / 180);
        return up >= flat ? 'top' : up <= -flat ? 'under' : 'side';
    };
    const edges: Record<EdgeClass, MeshRendererGeometry | null> = { top: null, side: null, under: null };
    for (const cls of ['top', 'side', 'under'] as const) {
        const lip = lips[cls];
        if (lip.width <= 0) continue;
        const mine: number[] = [];
        for (let i = 0; i < pieces; i++) if (classOfPiece(i) === cls) mine.push(i);
        if (mine.length === 0) continue;
        const separate = !!lip.texture;
        const ep: number[] = [], eu: number[] = [], ec: number[] = [], ei: number[] = [];
        // A vertex of the lip: in the fill's mesh with the lip's colour, or in the lip's own with the image laid by distance along the surface (0 at the surface, 1 at the lip's inner edge).
        const lipVertex = (x: number, y: number, v: number, arc: number): number => {
            if (!separate) return push(x, y, lip.color);
            ep.push(x, y); eu.push(arc / lip.tile, v); ec.push(1, 1, 1, 1);
            return ep.length / 2 - 1;
        };
        const made = new Map<number, [number, number]>();
        const ends = (i: number): [number, number] => {
            let pair = made.get(i);
            if (!pair) {
                const p = outline[i]!, d = inward[i]!;
                pair = [lipVertex(p.x, p.y, 0, arcs[i]!), lipVertex(p.x + d.x * lip.width, p.y + d.y * lip.width, 1, arcs[i]!)];
                made.set(i, pair);
            }
            return pair;
        };
        // One lip all along the surface takes every point in order, as it always has; by angle a lip takes the points its pieces touch.
        if (!byAngle) for (let i = 0; i < n; i++) ends(i);
        const target = separate ? ei : indices;
        for (const i of mine) {
            const j = (i + 1) % n;
            const [topI, underI] = ends(i), [topJ, underJ] = ends(j);
            // Counter-clockwise, so it faces the same way as the fill.
            if (closed) target.push(topI, underI, underJ, topI, underJ, topJ);
            else target.push(topI, underJ, topJ, topI, underI, underJ);
        }
        if (separate) edges[cls] = { positions: ep, uvs: eu, colors: ec, indices: ei };
    }
    return { geometry: { positions, uvs, colors, indices }, edge: edges.top, sideEdge: edges.side, underEdge: edges.under, outline, closed };
}

/** The pixels-per-unit physics measures a Transform's units in. */
function pixelsPerUnit(app: App): number {
    for (const entity of app.world.getEntitiesWithComponents([Canvas])) {
        const ppu = (app.world.get(entity, Canvas) as { pixelsPerUnit?: number }).pixelsPerUnit;
        if (ppu) return ppu;
    }
    return 100;
}

/** Keeps every `TerrainBand2D`'s mesh and collider matching its spline. Called once by the spline plugin. */
export function installTerrainBands(app: App): void {
    /** What each entity's mesh was last built from, and whether that left it any (an empty one is not worth looking for). */
    const built = new Map<Entity, { key: string; empty: boolean }>();
    const wroteCollider = new Set<Entity>();
    /** The entities that draw each band's lips that have an image of their own, by which way the lip faces. */
    const lips = new Map<Entity, Map<EdgeClass, Entity>>();
    const dropLips = (band: Entity, keep: ReadonlySet<EdgeClass> = new Set()): void => {
        const mine = lips.get(band);
        if (!mine) return;
        for (const [cls, lip] of [...mine]) {
            if (keep.has(cls)) continue;
            mine.delete(cls);
            if (app.world.valid(lip)) app.world.despawn(lip);
        }
        if (mine.size === 0) lips.delete(band);
    };
    app.world.onDespawn((entity: Entity) => {
        built.delete(entity); wroteCollider.delete(entity);
        dropLips(entity);
    });

    app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
        const world = app.world;
        if (!app.hasResource(MeshRenderers)) return;
        const api = app.getResource(MeshRenderers);
        for (const entity of world.getEntitiesWithComponents([TerrainBand2D, Spline])) {
            const band = world.get(entity, TerrainBand2D) as TerrainBand2DData;
            const spline = world.get(entity, Spline) as SplineData;
            const ppu = band.collider ? pixelsPerUnit(app) : 0;
            const key = JSON.stringify([spline.points, spline.closed, band, ppu]);
            const held = built.get(entity);
            // The editor re-imports a MeshRenderer from its scene model, which carries no geometry, and that clears what was uploaded: a mesh
            // that has gone missing is built again, not trusted to still be there.
            if (held && held.key === key && (held.empty || api.hasGeometry(entity))) continue;
            const result = buildTerrainBand(spline.points, spline.closed, band);
            built.set(entity, { key, empty: !result });
            if (!world.has(entity, MeshRenderer)) world.insert(entity, MeshRenderer, { enabled: true });
            if (result) api.setGeometry(entity, result.geometry); else api.clearGeometry(entity);
            // A lip with an image of its own is an entity under the band, one layer above it, drawn with the image and the lip's colour.
            const wanted: [EdgeClass, MeshRendererGeometry | null | undefined, number, TerrainBand2DData['edgeColor']][] = [
                ['top', result?.edge, band.edgeTexture, band.edgeColor],
                ['side', result?.sideEdge, band.sideTexture, band.sideColor],
                ['under', result?.underEdge, band.underTexture, band.underColor],
            ];
            const kept = new Set<EdgeClass>();
            for (const [cls, geometry, texture, color] of wanted) {
                if (!geometry || !texture) continue;
                kept.add(cls);
                let mine = lips.get(entity);
                if (!mine) lips.set(entity, mine = new Map());
                let lip = mine.get(cls);
                if (lip === undefined || !world.valid(lip)) {
                    lip = world.spawn(cls === 'top' ? 'Edge' : cls === 'side' ? 'SideEdge' : 'UnderEdge');
                    world.insert(lip, Transform, {});
                    world.setParent(lip, entity);
                    mine.set(cls, lip);
                }
                const own = world.get(entity, MeshRenderer) as { layer?: number };
                world.insert(lip, MeshRenderer, { enabled: true, texture, color, layer: (own.layer ?? 0) + 1 });
                api.setGeometry(lip, geometry);
            }
            dropLips(entity, kept);
            if (band.collider && result && result.outline.length >= 4) {
                // Physics measures in units, the Transform in pixels.
                const points = result.outline.map((p) => ({ x: p.x / ppu, y: p.y / ppu }));
                const held = world.has(entity, ChainCollider2D) ? world.get(entity, ChainCollider2D) as ChainCollider2DData : {};
                world.insert(entity, ChainCollider2D, { ...held, points, isLoop: result.closed });
                wroteCollider.add(entity);
            } else if (wroteCollider.has(entity)) {
                world.remove(entity, ChainCollider2D);
                wroteCollider.delete(entity);
            }
        }
    }, { name: 'TerrainBand2DSystem' }));
}
