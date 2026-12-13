// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The claim: a character whose model faces +Z (glTF, the modeling tools) is
 * turned by its face, not by the entity's -Z, so it never walks backwards - and
 * one made to face -Z, or with no feet to read, turns as it always did.
 */
import { describe, it, expect } from 'vitest';
import { ThirdPersonController, observeMotion, type ThirdPersonControllerData } from '../src/gameplay';
import { modelFront, toeReach } from '../src/gameplay/modelFront';
import { CharacterController3D, type CharacterController3DData } from '../src/physics3d/Physics3DComponents';
import { Transform, Children, Name, Parent, type TransformData } from '../src/ecs/component';
import { q } from '../src/math/quat';

const PLAYER = 1;
const FOOT_L = 2, TOE_L = 3, FOOT_R = 4, TOE_R = 5;

function makeWorld() {
    const store = new Map<unknown, Map<number, unknown>>();
    const mapOf = (c: unknown) => {
        let m = store.get(c);
        if (!m) { m = new Map(); store.set(c, m); }
        return m;
    };
    return {
        insert(e: number, c: unknown, d: unknown) { mapOf(c).set(e, d); },
        get(e: number, c: unknown) { return mapOf(c).get(e); },
        tryGet(e: number, c: unknown) { return mapOf(c).get(e) ?? null; },
        has(e: number, c: unknown) { return mapOf(c).has(e); },
        set(e: number, c: unknown, d: unknown) { mapOf(c).set(e, d); },
        update(e: number, c: unknown, edit: (d: any) => void) {
            const d = mapOf(c).get(e);
            edit(d); mapOf(c).set(e, d);
        },
        getEntitiesWithComponents(comps: unknown[]) {
            const [first, ...rest] = comps;
            return [...mapOf(first).keys()].filter(e => rest.every(c => mapOf(c).has(e)));
        },
    } as any;
}

const at = (x: number, y: number, z: number, rotation = { w: 1, x: 0, y: 0, z: 0 }): TransformData => ({
    position: { x, y, z }, rotation: { ...rotation }, scale: { x: 1, y: 1, z: 1 },
    worldPosition: { x, y, z }, worldRotation: { ...rotation },
} as TransformData);

/** A character with two feet whose toes reach `toeZ` from the ankle, the whole entity turned by `turn`. */
function walker(toeZ: number | null, turn = { w: 1, x: 0, y: 0, z: 0 }, names = ['toe.L', 'toe.R']) {
    const world = makeWorld();
    world.insert(PLAYER, Transform, at(0, 0, 0, turn));
    world.insert(PLAYER, CharacterController3D, {
        velocity: { x: 0, y: 0, z: 0 }, realVelocity: { x: 0, y: 0, z: 0 },
        isOnFloor: true, floorNormal: { x: 0, y: 1, z: 0 }, enabled: true,
    } as unknown as CharacterController3DData);
    world.insert(PLAYER, ThirdPersonController, {
        moveSpeed: 4, acceleration: 1000, deceleration: 1000, rotationSpeed: 720,
        jumpSpeed: 0, airControl: 0.3, cameraRelative: true, camera: 0 as never,
        idleThreshold: 0.1, enabled: true,
    } as ThirdPersonControllerData);
    if (toeZ === null) return world;
    world.insert(PLAYER, Children, { entities: [FOOT_L, FOOT_R] });
    const place = (foot: number, toe: number, x: number, name: string) => {
        const ahead = q.rotate(turn, { x: 0, y: -0.05, z: toeZ });
        const side = q.rotate(turn, { x, y: 0.1, z: 0 });
        world.insert(foot, Transform, at(side.x, side.y, side.z));
        world.insert(foot, Name, { value: name.replace(/toe/i, 'foot') });
        world.insert(foot, Children, { entities: [toe] });
        world.insert(toe, Transform, at(side.x + ahead.x, side.y + ahead.y, side.z + ahead.z));
        world.insert(toe, Name, { value: name });
        world.insert(toe, Parent, { entity: foot });
    };
    place(FOOT_L, TOE_L, 0.1, names[0]);
    place(FOOT_R, TOE_R, -0.1, names[1]);
    return world;
}

/** Walk the character along +X for a second and say where its face points. */
function faceAfterWalkingX(world: any, front: 0 | 180): { x: number; z: number } {
    world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => { c.realVelocity.x = 3; });
    observeMotion(world, null, 1);
    const face = q.rotate((world.get(PLAYER, Transform) as TransformData).rotation, { x: 0, y: 0, z: front === 180 ? 1 : -1 });
    return { x: face.x, z: face.z };
}

describe('which way a character model faces', () => {
    it('reads +Z from toes that stand on the +Z side of the ankles', () => {
        const world = walker(0.12);
        expect(toeReach(world, PLAYER)!.z).toBeCloseTo(0.24, 6);
        expect(modelFront(world, PLAYER)).toBe(180);
    });

    it('reads -Z from toes on the -Z side, and from no feet at all', () => {
        expect(modelFront(walker(-0.12), PLAYER)).toBe(0);
        expect(modelFront(walker(null), PLAYER)).toBe(0);
    });

    it('knows the toes by the names rigs give them', () => {
        expect(modelFront(walker(0.12, undefined, ['mixamorig:LeftToeBase', 'mixamorig:RightToeBase']), PLAYER)).toBe(180);
        expect(modelFront(walker(0.12, undefined, ['ball_l', 'ball_r']), PLAYER)).toBe(180);
    });

    it('reads the toes in the entity\'s own frame, however it stands turned', () => {
        const half = Math.SQRT1_2;
        expect(modelFront(walker(0.12, { w: half, x: 0, y: half, z: 0 }), PLAYER)).toBe(180);
        expect(modelFront(walker(-0.12, { w: half, x: 0, y: half, z: 0 }), PLAYER)).toBe(0);
    });
});

describe('a third-person controller turns a model by its face', () => {
    it('turns a +Z model to face the way it walks', () => {
        const face = faceAfterWalkingX(walker(0.12), 180);
        expect(face.x).toBeCloseTo(1, 4);
        expect(face.z).toBeCloseTo(0, 4);
    });

    it('turns a -Z model as it always did', () => {
        const face = faceAfterWalkingX(walker(-0.12), 0);
        expect(face.x).toBeCloseTo(1, 4);
        expect(face.z).toBeCloseTo(0, 4);
    });
});
