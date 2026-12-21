// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What a bake may assume about a light (Light.mobility) and about a mesh-drawing entity, read by the one rule every
 *        collector shares.
 */
import { describe, it, expect } from 'vitest';
import { bakeFingerprint, bakeLightOf, bakeLightProblem, bakeLightProblemText, bakeReceiverOf } from '../src/lightmap';
import { BodyType, LightMobility, LightPulse, LightType } from '../src/wasm/wasm.generated';

const AT: [number, number, number] = [0, 0, 0];
const FACING = { x: 0, y: 0, z: 0, w: 1 };
const lamp = (authored: Record<string, unknown>) => bakeLightOf(authored, AT, FACING)?.lamp;

describe('a light\'s mobility in a bake', () => {
    it('is realtime unless the light says otherwise, and carries Stationary and Static', () => {
        expect(lamp({ type: LightType.Point })?.mobility).toBeUndefined();
        expect(lamp({ type: LightType.Point, mobility: LightMobility.Realtime })?.mobility).toBeUndefined();
        expect(lamp({ type: LightType.Spot, mobility: LightMobility.Stationary })?.mobility).toBe('stationary');
        expect(lamp({ type: LightType.Directional, mobility: LightMobility.Static })?.mobility).toBe('static');
    });

    it('is realtime where the light changes after all: it pulses, or follows the environment\'s sun', () => {
        const pulsing = { type: LightType.Point, mobility: LightMobility.Static, pulse: LightPulse.Flicker };
        expect(bakeLightProblem(pulsing)).toBe('pulse');
        expect(lamp(pulsing)?.mobility).toBeUndefined();
        // A stationary light keeps its place; how bright it is stays the frame's.
        const flicker = { ...pulsing, mobility: LightMobility.Stationary };
        expect(bakeLightProblem(flicker)).toBeNull();
        expect(lamp(flicker)?.mobility).toBe('stationary');
        const sun = { type: LightType.Directional, mobility: LightMobility.Stationary, followEnvironmentSun: true };
        expect(bakeLightProblem(sun)).toBe('environmentSun');
        expect(lamp(sun)?.mobility).toBeUndefined();
        expect(bakeLightProblemText('pulse')).toMatch(/pulses/);
        expect(bakeLightProblemText('environmentSun')).toMatch(/sun/);
    });

    it('raises no problem for a realtime light, whatever it does, nor for an ambient one', () => {
        expect(bakeLightProblem({ type: LightType.Point, pulse: LightPulse.Sine })).toBeNull();
        expect(bakeLightProblem({ type: LightType.Directional, followEnvironmentSun: true })).toBeNull();
        expect(bakeLightProblem({ type: LightType.Ambient, mobility: LightMobility.Static, pulse: LightPulse.Sine })).toBeNull();
        expect(bakeLightProblem({ type: LightType.Point, mobility: LightMobility.Static })).toBeNull();
    });

    it('leaves the fingerprint of a realtime light as it was, and marks a bake stale when it changes', () => {
        const inputs = (mobility?: number) => ({
            surfaces: [], volumes: [],
            lights: [lamp({ type: LightType.Point, ...(mobility === undefined ? {} : { mobility }) })!],
        });
        const before = bakeFingerprint(inputs());
        expect(bakeFingerprint(inputs(LightMobility.Realtime))).toBe(before);
        expect(bakeFingerprint(inputs(LightMobility.Static))).not.toBe(before);
        expect(bakeFingerprint(inputs(LightMobility.Stationary))).not.toBe(bakeFingerprint(inputs(LightMobility.Static)));
    });
});

describe('an entity as a lightmap receiver', () => {
    it('holds still without physics, and moves with a dynamic body or a character controller', () => {
        expect(bakeReceiverOf([{ type: 'MeshRenderer', data: {} }]).holdsStill).toBe(true);
        expect(bakeReceiverOf([{ type: 'RigidBody3D', data: { bodyType: BodyType.Static } }]).holdsStill).toBe(true);
        expect(bakeReceiverOf([{ type: 'RigidBody3D', data: {} }]).holdsStill).toBe(false);
        expect(bakeReceiverOf([{ type: 'RigidBody3D', data: { bodyType: BodyType.Kinematic } }]).holdsStill).toBe(false);
        expect(bakeReceiverOf([{ type: 'CharacterController3D', data: {} }]).holdsStill).toBe(false);
    });

    it('takes lamps from the frame where its renderer is lit, and both faces where it culls none', () => {
        expect(bakeReceiverOf([{ type: 'MeshRenderer', data: { lit: true } }])).toEqual(
            { holdsStill: true, realtimeDirect: true, twoSided: false, castsShadows: true });
        expect(bakeReceiverOf([{ type: 'MeshRenderer', data: { cullBackfaces: false } }])).toEqual(
            { holdsStill: true, realtimeDirect: false, twoSided: true, castsShadows: true });
        expect(bakeReceiverOf([{ type: 'MeshRenderer', data: { castShadows: false } }]).castsShadows).toBe(false);
    });
});
