// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    buildPiece.ts
 * @brief   What a build piece is: its components, its box, and the sockets under it.
 */
import { defineComponent, Transform, Parent, Children, type ComponentDef } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity, Quat, Vec3 } from '../types';
import { q } from '../math/quat';
import { worldUnitScale } from '../ecs/worldUnits';

/** The fields of the `BuildPiece` component. @experimental */
export interface BuildPieceData {
    /** The body's box in the piece's frame; nothing else may be inside it where it is set down. */
    size: Vec3;
    /** The box centre, from the piece's origin. */
    centre: Vec3;
    /** May stand on the ground by itself. Off, it only fits to a built piece (a window to a wall). */
    grounded: boolean;
    /** Shrinks the clear test's box so a touching neighbour, or ground it sinks into, does not count. */
    inset: number;
    /**
     * Distance round the footprint that generated-world plants, grass and stones thin out over; 0 keeps nothing off.
     * Needs a Builder given the world's zones.
     */
    clearance: number;
    /**
     * Depth a foundation's footing reaches below its base. The ground is untouched: the base sits at the highest
     * ground under the footprint, and placement fails where the ground drops further than this. 0 stands it as aimed.
     */
    footing: number;
}

/** The root of a prefab whose {@link BuildSocket}s are where neighbours fit. @experimental */
export const BuildPiece: ComponentDef<BuildPieceData> = defineComponent<BuildPieceData>('BuildPiece', {
    size: { x: 400, y: 20, z: 400 },
    centre: { x: 0, y: 10, z: 0 },
    grounded: true,
    inset: 10,
    clearance: 0,
    footing: 0,
}, {
    worldUnitFields: ['size', 'centre', 'inset', 'clearance', 'footing'],
    fields: {
        size: { tooltip: 'The box the piece fills, in its own frame. Placement asks that nothing else is in it.' },
        centre: { tooltip: 'Where the box\'s centre is, from the piece\'s origin.' },
        grounded: { tooltip: 'May stand on the ground by itself. Off, it only fits to a built piece.' },
        inset: { min: 0, advanced: true, tooltip: 'How far in from the box\'s faces the clear test starts: a neighbour that only touches it, or ground it sinks into, does not count.' },
        clearance: { min: 0, tooltip: 'How far round its footprint plants, grass and stones of a generated world are kept off, thinning out to this distance. 0 keeps nothing off.' },
        footing: { min: 0, tooltip: 'How deep its footing reaches below its base, on the ground (a foundation). The ground is left as it is: the base stands at the highest ground under the footprint and the footing reaches down to the rest; where the ground falls further than this it may not go. 0 stands it where it is aimed.' },
    },
});

/** The fields of the `BuildSocket` component. @experimental */
export interface BuildSocketData {
    /** Such as 'floor-edge' or 'wall-top'. */
    kind: string;
    /** Comma separated; empty fits its own kind. Two sockets fit when each names the other's kind. */
    mates: string;
    /** Engine-written: the joined socket, 0 while open. */
    link: Entity;
}

/**
 * On an entity under a piece where a neighbour meets it: +Z points out toward the neighbour, +Y is the shared up.
 * @experimental
 */
export const BuildSocket: ComponentDef<BuildSocketData> = defineComponent<BuildSocketData>('BuildSocket', {
    kind: 'edge',
    mates: '',
    link: 0 as Entity,
}, {
    entityFields: ['link'],
    readonlyFields: ['link'],
    fields: {
        kind: { tooltip: 'What this socket is, such as floor-edge or wall-top.' },
        mates: { tooltip: 'The kinds it fits, comma separated. Empty fits its own kind.' },
        link: { advanced: true, tooltip: 'The socket it is joined to; 0 while open. Written when a piece is set down.' },
    },
});

/** Marks a {@link Builder}'s held preview: its sockets are not fit targets and it never blocks. @experimental */
export const BuildGhost: ComponentDef<{ blocked: boolean }> = defineComponent<{ blocked: boolean }>('BuildGhost', { blocked: false }, {
    readonlyFields: ['blocked'],
});

export interface BuildFrame {
    position: Vec3;
    rotation: Quat;
}

/** A socket in a piece's frame or the world's. */
export interface SocketSpec extends BuildFrame {
    kind: string;
    /** Empty fits its own kind. */
    mates: readonly string[];
}

/**
 * A built piece's socket, in the world frame. Fitting does not use it up (a floor edge holds the next floor and the
 * wall along it); the clear test decides what may still go there.
 */
export interface BuiltSocket extends SocketSpec {
    socket: Entity;
    piece: Entity;
    /** A piece fitted here keeps square with this rotation where it can. */
    pieceRotation: Quat;
    /** The socket it was first joined to, or 0. */
    link: Entity;
}

export function matesOf(kind: string, mates: string): string[] {
    const named = mates.split(',').map((m) => m.trim()).filter((m) => m.length > 0);
    return named.length > 0 ? named : [kind];
}

/** Expresses `local`, given in `parent`'s frame, in the frame `parent` itself is in. */
export function composeFrame(parent: BuildFrame, local: BuildFrame): BuildFrame {
    const turned = q.rotate(parent.rotation, local.position);
    return {
        position: { x: parent.position.x + turned.x, y: parent.position.y + turned.y, z: parent.position.z + turned.z },
        rotation: q.normalize(q.mul(parent.rotation, local.rotation)),
    };
}

/** The piece's box at `pose`, shrunk by its inset. */
export function pieceBox(pose: BuildFrame, piece: BuildPieceData): { centre: Vec3; halfExtents: Vec3; rotation: Quat } {
    const centre = composeFrame(pose, { position: piece.centre, rotation: q.create() }).position;
    const thinnest = 0.5 * worldUnitScale();
    const shrink = (side: number) => Math.max(thinnest, side / 2 - piece.inset);
    return {
        centre,
        halfExtents: { x: shrink(piece.size.x), y: shrink(piece.size.y), z: shrink(piece.size.z) },
        rotation: pose.rotation,
    };
}

/** The entity itself or its nearest {@link BuildPiece} ancestor, or 0. */
export function pieceOf(world: World, entity: Entity): Entity {
    let at = entity;
    for (let depth = 0; depth < 64 && at; depth++) {
        if (!world.valid(at)) return 0 as Entity;
        if (world.has(at, BuildPiece)) return at;
        at = world.has(at, Parent) ? world.get(at, Parent).entity : 0 as Entity;
    }
    return 0 as Entity;
}

function ownFrame(world: World, entity: Entity): BuildFrame {
    const t = world.get(entity, Transform);
    return { position: { ...t.position }, rotation: { ...t.rotation } };
}

/** The local transform at the root, the world transform under a parent. */
export function pieceFrame(world: World, piece: Entity): BuildFrame {
    if (!world.has(piece, Parent)) return ownFrame(world, piece);
    const t = world.get(piece, Transform);
    return { position: { ...t.worldPosition }, rotation: { ...t.worldRotation } };
}

/** In the piece's frame. Scale between the piece and a socket stretches the socket's position. */
export function socketsOf(world: World, piece: Entity): Array<SocketSpec & { socket: Entity }> {
    return socketNodesOf(world, piece).sockets;
}

/**
 * {@link socketsOf}, with the entities whose place decides the sockets': the sockets and what stands between them and
 * the piece. Another piece underneath keeps its own.
 */
export function socketNodesOf(world: World, piece: Entity): { sockets: Array<SocketSpec & { socket: Entity }>; nodes: Entity[] } {
    const sockets: Array<SocketSpec & { socket: Entity }> = [], nodes: Entity[] = [];
    const visit = (entity: Entity, frame: BuildFrame, scale: Vec3): boolean => {
        if (!world.has(entity, Children)) return false;
        let any = false;
        for (const child of world.get(entity, Children).entities) {
            if (!world.valid(child) || !world.has(child, Transform) || world.has(child, BuildPiece)) continue;
            const t = world.get(child, Transform);
            const local = { x: t.position.x * scale.x, y: t.position.y * scale.y, z: t.position.z * scale.z };
            const here = composeFrame(frame, { position: local, rotation: t.rotation });
            const within = { x: scale.x * t.scale.x, y: scale.y * t.scale.y, z: scale.z * t.scale.z };
            const own = world.has(child, BuildSocket);
            if (own) {
                const s = world.get(child, BuildSocket);
                sockets.push({ ...here, kind: s.kind, mates: matesOf(s.kind, s.mates), socket: child });
            }
            if (visit(child, here, within) || own) { nodes.push(child); any = true; }
        }
        return any;
    };
    visit(piece, { position: { x: 0, y: 0, z: 0 }, rotation: q.create() }, { x: 1, y: 1, z: 1 });
    return { sockets, nodes };
}
