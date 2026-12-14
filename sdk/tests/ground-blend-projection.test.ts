// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** Which way Ground Blend takes for up: the world's, or away from the planet the camera is at. */
import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '../src/app/app';
import * as material from '../src/render/material';
import * as origin from '../src/render/renderOrigin';
import { updateGroundBlendProjection } from '../src/render/groundBlendProjection';
import { PlanetRegistry, type PlanetFacts } from '../src/terrain/planetQuery';

afterEach(() => vi.restoreAllMocks());

function upOf(app: App, at: { x: number; y: number; z: number }) {
    vi.spyOn(origin, 'renderOrigin').mockReturnValue(at as ReturnType<typeof origin.renderOrigin>);
    vi.spyOn(material.Material, 'materialsDeclaring').mockReturnValue([7 as never]);
    vi.spyOn(material.Material, 'getUniform').mockReturnValue(40 as never);
    const set = vi.spyOn(material, 'setRuntimeMaterialUniform').mockImplementation(() => {});
    updateGroundBlendProjection(app);
    return Object.fromEntries(set.mock.calls.map(([, name, value]) => [name, value]));
}
const appWith = (registry: PlanetRegistry | undefined): App => ({ getResourceByName: (name: string) => (name === 'PlanetRegistry' ? registry : undefined) }) as unknown as App;

it('is away from the centre of the nearest planet, given from the render origin', () => {
    const registry = new PlanetRegistry();
    registry.planets.set(1 as never, { centre: [0, -1000, 0], radius: 1000 } as unknown as PlanetFacts);
    registry.planets.set(2 as never, { centre: [9000, 0, 0], radius: 1000 } as unknown as PlanetFacts);
    expect(upOf(appWith(registry), { x: 1000, y: -1000, z: 0 }).u_groundBlendPlanet).toEqual({ x: -1000, y: 0, z: 0, w: 1 });
    expect(upOf(appWith(registry), { x: 8000, y: 0, z: 0 }).u_groundBlendPlanet).toEqual({ x: 1000, y: 0, z: 0, w: 1 });
});

it('is the world\'s where there is no planet', () => {
    expect(upOf(appWith(new PlanetRegistry()), { x: 500, y: 0, z: 0 }).u_groundBlendPlanet).toBeUndefined();
    const noTerrain = upOf(appWith(undefined), { x: 500, y: 0, z: 0 });
    expect(noTerrain.u_groundBlendPlanet).toBeUndefined();
    expect(noTerrain.u_groundBlendNoisePhase).toMatchObject({ y: 0, w: 0 });
});
