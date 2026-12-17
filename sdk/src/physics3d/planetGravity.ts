// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    planetGravity.ts
 * @brief   Planets pull dynamic bodies toward their centres with a force that replaces the world's single gravity vector.
 *
 * Each dynamic body near a planet with `gravity` > 0 gets `mass * (g * down - worldGravity * gravityScale)` each fixed step.
 */
import type { App } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { Transform } from '../ecs/component';
import type { Entity } from '../types';
import { PlanetRegistryRes } from '../terrain/planetQuery';
import { Physics3DRuntime } from './physics3dRuntime';
import { setGravityField } from './gravityField';
import { worldUnitsPerMeter } from '../ecs/worldUnits';
import { RigidBody3D, type RigidBody3DData } from './Physics3DComponents';

/** SI units. Cancels the world's gravity and applies the planet's pull. */
export function planetPullForce(
    mass: number, gravityScale: number, down: readonly [number, number, number], pull: number, world: readonly [number, number, number],
): [number, number, number] {
    return [
        mass * (down[0] * pull - world[0] * gravityScale),
        mass * (down[1] * pull - world[1] * gravityScale),
        mass * (down[2] * pull - world[2] * gravityScale),
    ];
}

export function installPlanetGravity(app: App): void {
    // The nearest pulling planet defines a character's up and gravity.
    setGravityField(app.world, (x, y, z) => {
        if (!app.hasResource(PlanetRegistryRes)) return null;
        const registry = app.getResource(PlanetRegistryRes);
        const planet = registry.nearest(x, y, z);
        const facts = planet === null ? undefined : registry.planets.get(planet);
        const up = planet === null ? null : registry.up(planet, x, y, z);
        if (!facts || !(facts.gravity > 0) || !up) return null;
        const ppu = app.hasResource(Physics3DRuntime) ? app.getResource(Physics3DRuntime).config?.pixelsPerUnit ?? worldUnitsPerMeter() : worldUnitsPerMeter();
        return { up, strength: facts.gravity * ppu };
    });
    app.addSystemToSchedule(Schedule.FixedUpdate, defineSystem([], () => {
        if (!app.hasResource(PlanetRegistryRes) || !app.hasResource(Physics3DRuntime)) return;
        const registry = app.getResource(PlanetRegistryRes);
        if (registry.planets.size === 0) return;
        const runtime = app.getResource(Physics3DRuntime);
        const module = runtime.module, config = runtime.config;
        if (!module?._physics3d_addForce || !module._physics3d_getBodyDynamics || !config) return;
        const ppu = config.pixelsPerUnit;
        const world: [number, number, number] = [config.gravity.x, config.gravity.y, config.gravity.z];
        for (const entity of app.world.getEntitiesWithComponents([RigidBody3D, Transform])) {
            const body = app.world.get(entity, RigidBody3D) as RigidBody3DData;
            if (!body.enabled || body.bodyType !== 2) continue;
            const id = runtime.bodies.get(entity as Entity);
            if (!id || !module._physics3d_getBodyState(id)) continue;
            const f = module.HEAPF32;
            const state = module._physics3d_queryResult() >> 2;
            const x = f[state]! * ppu, y = f[state + 1]! * ppu, z = f[state + 2]! * ppu;
            const planet = registry.nearest(x, y, z);
            if (planet === null) continue;
            const facts = registry.planets.get(planet)!;
            const up = registry.up(planet, x, y, z);
            if (facts.gravity <= 0 || !up) continue;
            if (!module._physics3d_getBodyDynamics(id)) continue;
            const mass = module.HEAPF32[module._physics3d_queryResult() >> 2]!;
            const force = planetPullForce(mass, body.gravityScale, [-up[0], -up[1], -up[2]], facts.gravity, world);
            module._physics3d_addForce(id, force[0], force[1], force[2], f[state]!, f[state + 1]!, f[state + 2]!);
        }
    }, { name: 'PlanetGravitySystem' }));
}
