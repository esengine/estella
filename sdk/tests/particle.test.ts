// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi } from 'vitest';
import { getComponent } from '../src/ecs/component';
import { ParticleAPI } from '../src/particle/ParticleAPI';
import type { CppRegistry } from '../src/wasm';

it('requests a frame for simulation changes, successful immediate emission and reset', () => {
    const requestFrame = vi.fn();
    const particle_update = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const particle_emitAt = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(4);
    const particle_reset = vi.fn();
    const api = new ParticleAPI({ particle_update, particle_emitAt, particle_reset },
        {} as CppRegistry, undefined, requestFrame);
    const position = { x: 0, y: 0, z: 0 };

    api.update(1 / 60);
    expect(api.emitAt(1, 4, position)).toBe(0);
    expect(requestFrame).not.toHaveBeenCalled();
    api.update(1 / 60);
    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(api.emitAt(1, 4, position)).toBe(4);
    expect(requestFrame).toHaveBeenCalledTimes(2);
    api.reset(1);
    expect(particle_reset).toHaveBeenCalledOnce();
    expect(requestFrame).toHaveBeenCalledTimes(3);
});

describe('ParticleEmitter Component', () => {
    it('should be registered as a builtin component', () => {
        const def = getComponent('ParticleEmitter');
        expect(def).toBeDefined();
        expect(def!._builtin).toBe(true);
        expect(def!._name).toBe('ParticleEmitter');
    });

    it('should have correct default values', () => {
        const def = getComponent('ParticleEmitter');
        const defaults = def!._default as Record<string, unknown>;

        expect(defaults.rate).toBe(10);
        expect(defaults.burstCount).toBe(0);
        expect(defaults.burstInterval).toBe(1);
        expect(defaults.duration).toBe(5);
        expect(defaults.looping).toBe(true);
        expect(defaults.playOnStart).toBe(true);
        expect(defaults.maxParticles).toBe(1000);
        expect(defaults.lifetimeMin).toBe(5);
        expect(defaults.lifetimeMax).toBe(5);
        expect(defaults.enabled).toBe(true);
    });

    it('should have shape defaults', () => {
        const def = getComponent('ParticleEmitter');
        const defaults = def!._default as Record<string, unknown>;

        expect(defaults.shape).toBe(3);
        expect(defaults.shapeRadius).toBe(100);
        // A BOX, whose depth of 0 is the flat rectangle a 2D emitter spawns from.
        expect(defaults.shapeSize).toEqual({ x: 100, y: 100, z: 0 });
        expect(defaults.shapeAngle).toBe(25);
    });

    it('should have color defaults', () => {
        const def = getComponent('ParticleEmitter');
        const defaults = def!._default as Record<string, unknown>;

        expect(defaults.startColor).toEqual({ r: 1, g: 1, b: 1, a: 1 });
        expect(defaults.endColor).toEqual({ r: 1, g: 1, b: 1, a: 0 });
        expect(defaults.colorEasing).toBe(0);
    });

    it('should have texture defaults', () => {
        const def = getComponent('ParticleEmitter');
        const defaults = def!._default as Record<string, unknown>;

        expect(defaults.spriteColumns).toBe(1);
        expect(defaults.spriteRows).toBe(1);
        expect(defaults.spriteFPS).toBe(10);
        expect(defaults.spriteLoop).toBe(true);
    });

    it('should have rendering defaults', () => {
        const def = getComponent('ParticleEmitter');
        const defaults = def!._default as Record<string, unknown>;

        expect(defaults.blendMode).toBe(1);
        expect(defaults.layer).toBe(0);
        expect(defaults.simulationSpace).toBe(0);
    });
});

describe('Particle Enums', () => {
    it('should export EmitterShape constants', async () => {
        const { EmitterShape } = await import('../src/ecs/component');
        expect(EmitterShape.Point).toBe(0);
        expect(EmitterShape.Circle).toBe(1);
        expect(EmitterShape.Box).toBe(2);
        expect(EmitterShape.Cone).toBe(3);
    });

    it('should export SimulationSpace constants', async () => {
        const { SimulationSpace } = await import('../src/ecs/component');
        expect(SimulationSpace.World).toBe(0);
        expect(SimulationSpace.Local).toBe(1);
    });
});
