// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { moveModeOf, restingMemory, stepMovement, swimTarget, type MoveEnvironment, type MoveIntent, type MoveTuning } from '../src/gameplay/movement';

const tuning: MoveTuning = {
    acceleration: 2400, deceleration: 3200, airControl: 0.3, jumpSpeed: 420, coyoteTime: 0.1, jumpBuffer: 0.12, gravityScale: 1,
    swimSpeed: 200, swimChest: 30,
};
const still: MoveIntent = { move: { x: 0, z: 0 }, speed: 320, jumpPressed: false, jumpHeld: false };
const env = (over: Partial<MoveEnvironment> = {}): MoveEnvironment => ({
    onFloor: true, velocity: { x: 0, z: 0 }, realVerticalSpeed: 0, gravity: -981, water: null, ...over,
});

describe('the movement mechanism', () => {
    it('walks toward the push at its rates, with less say in the air', () => {
        const push: MoveIntent = { ...still, move: { x: 0, z: -1 } };
        const ground = stepMovement(restingMemory(), push, env(), tuning, 0.05);
        expect(ground.velocity.z).toBeCloseTo(-120);
        expect(ground.mode).toBe('ground');
        const air = stepMovement(restingMemory(), push, env({ onFloor: false }), tuning, 0.05);
        expect(air.velocity.z).toBeCloseTo(-36);
        expect(air.mode).toBe('air');
        // A drive (an animation's root motion) takes the place of the push.
        expect(stepMovement(restingMemory(), { ...push, drive: { x: 50, z: 0 } }, env(), tuning, 0.05).velocity).toEqual({ x: 50, y: 0, z: 0 });
    });

    it('forgives a jump once: just after walking off an edge, and pressed just before landing', () => {
        let memory = restingMemory();
        const dt = 1 / 60;
        // Off the edge for three steps, then the press: still from the ground.
        for (let i = 0; i < 3; i++) memory = stepMovement(memory, still, env({ onFloor: false }), tuning, dt).memory;
        const late = stepMovement(memory, { ...still, jumpPressed: true, jumpHeld: true }, env({ onFloor: false }), tuning, dt);
        expect(late.jumped).toBe(true);
        expect(late.velocity.y).toBe(420);
        // Not twice in the same time off the ground.
        expect(stepMovement(late.memory, { ...still, jumpPressed: true, jumpHeld: true }, env({ onFloor: false }), tuning, dt).jumped).toBe(false);
        // Pressed in the air, out of coyote time: kept, and it goes on the step it lands.
        let falling = { ...restingMemory(), airTime: 1, jumped: true };
        const early = stepMovement(falling, { ...still, jumpPressed: true }, env({ onFloor: false }), tuning, dt);
        expect(early.jumped).toBe(false);
        falling = early.memory;
        expect(stepMovement(falling, still, env(), tuning, dt).jumped).toBe(true);
    });

    it('asks what a jump costs only when one would go, and none for a character that may not jump', () => {
        let asked = 0;
        const afford = (): boolean => { asked++; return false; };
        expect(stepMovement(restingMemory(), { ...still, affordJump: afford }, env(), tuning, 0.02).jumped).toBe(false);
        expect(asked).toBe(0);
        expect(stepMovement(restingMemory(), { ...still, jumpPressed: true, jumpHeld: true, affordJump: afford }, env(), tuning, 0.02).jumped).toBe(false);
        expect(asked).toBe(1);
        expect(stepMovement(restingMemory(), { ...still, jumpPressed: true, jumpHeld: true, canJump: false }, env(), tuning, 0.02).jumped).toBe(false);
    });

    it('falls by its own gravity when it has one, and leaves the fall to the solver when it is the world\'s', () => {
        const own = stepMovement(restingMemory(), still, env({ onFloor: false, realVerticalSpeed: -100 }), { ...tuning, gravityScale: 2 }, 0.5);
        expect(own.velocity.y).toBeCloseTo(-100 - 981 * 2 * 0.5);
        expect(stepMovement(restingMemory(), still, env({ onFloor: false, realVerticalSpeed: -100 }), tuning, 0.5).velocity.y).toBe(0);
    });

    it('swims in water to the chest, keeps swimming while it floats at the surface, and leaves the water on the bottom or clear of it', () => {
        const under = env({ onFloor: false, water: { depth: -50, normal: [0, 1, 0] } });
        const swim = stepMovement(restingMemory(), still, under, tuning, 0.1);
        expect(swim.mode).toBe('swim');
        expect(swim.velocity.y).toBeGreaterThan(0);
        const atSurface = env({ onFloor: false, water: { depth: 5, normal: [0, 1, 0] } });
        expect(moveModeOf(swim.memory, atSurface, tuning)).toBe('swim');
        expect(moveModeOf(restingMemory(), atSurface, tuning)).toBe('air');
        expect(moveModeOf(swim.memory, env({ water: { depth: 5, normal: [0, 1, 0] } }), tuning)).toBe('ground');
        expect(moveModeOf(swim.memory, env({ onFloor: false, water: { depth: 20, normal: [0, 1, 0] } }), tuning)).toBe('air');
        // A character that does not swim walks along the bottom.
        expect(moveModeOf(restingMemory(), under, { ...tuning, swimSpeed: 0 })).toBe('air');
        // Never exactly 0 vertical in the water: 0 would hand the swimmer back to the solver's gravity.
        expect(stepMovement(restingMemory(), still, env({ onFloor: false, water: { depth: -1e-9, normal: [0, 1, 0] } }), tuning, 0.1).velocity.y).not.toBe(0);
    });

    it('floats a swimmer that is let be up to the surface, quickly from deep and gently near it', () => {
        expect(swimTarget({ x: 0, y: 0, z: 0 }, 0, 200, 200).y).toBeCloseTo(100);
        expect(swimTarget({ x: 0, y: 0, z: 0 }, 0, 10, 200).y).toBeCloseTo(20);
        expect(swimTarget({ x: 0, y: 0, z: 0 }, -1, 200, 200).y).toBeCloseTo(-200);
    });

    it('on a planet moves across its up and jumps along it: the same answer turned with the ground', () => {
        const up = [Math.SQRT1_2, Math.SQRT1_2, 0] as const;
        // Pushed along a direction that lies across that up.
        const across = { x: -Math.SQRT1_2, y: Math.SQRT1_2, z: 0 };
        const walk = stepMovement(restingMemory(), { ...still, move: across }, env({ up }), tuning, 0.05);
        const v = walk.velocity;
        expect(v.x * up[0] + v.y * up[1] + v.z * up[2]).toBeCloseTo(0, 9);
        expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(120, 6);
        const jump = stepMovement(restingMemory(), { ...still, jumpPressed: true, jumpHeld: true }, env({ up }), tuning, 0.05);
        expect(jump.velocity.x).toBeCloseTo(420 * up[0], 6);
        expect(jump.velocity.y).toBeCloseTo(420 * up[1], 6);
        // A push given with some of it along up keeps only what lies across.
        const lifted = stepMovement(restingMemory(), { ...still, move: { x: 0, y: 1, z: 0 } }, env({ up }), tuning, 1);
        const l = lifted.velocity;
        expect(l.x * up[0] + l.y * up[1] + l.z * up[2]).toBeCloseTo(0, 9);
    });
});
