// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  planetUp.ts
 * @brief Which way is up for a surface that has to know it: the world's, or away from the centre of the planet the view is at.
 *
 * A grass blade lit as the ground it stands on and a wall that fades into the ground it meets both ask for up. A shader that takes the
 * world's +Y is right on a flat world and at a planet's pole, and turns wrong on the way round it.
 */
import type { App } from '../app/app';
import { Material, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';

/** The param a shader that asks for up declares: the planet's centre from the render origin, and w 1 on one. */
const CENTRE = 'u_upCentre';

/** That param, and `surfaceUp(at)` over it: the up at a place given from the render origin, as a fragment's world position is. */
export const SURFACE_UP_PARAM = `// The centre of the planet stood on, from the render origin; w is 1 on one and 0 where up is the world's.
#pragma param ${CENTRE} vec4 default(0,0,0,0) ui(hidden)
`;
export const SURFACE_UP_GLSL = `highp vec3 surfaceUp(highp vec3 at) {
    return ${CENTRE}.w > 0.5 ? normalize(at - ${CENTRE}.xyz) : vec3(0.0, 1.0, 0.0);
}`;

/** The planets of an app, read by name: a project without one ships none of it. */
interface PlanetCentres {
    nearest(x: number, y: number, z: number): unknown;
    planets: ReadonlyMap<unknown, { centre: readonly [number, number, number] }>;
}

let published = false;

/** Tells every material that asks where the planet nearest the render origin has its centre. Once a frame, after the origin is set. */
export function updateSurfaceUp(app: App): void {
    const { x, y, z } = renderOrigin();
    const registry = app.getResourceByName?.('PlanetRegistry') as PlanetCentres | undefined;
    const planet = registry?.planets?.size ? registry.planets.get(registry.nearest(x, y, z)) : undefined;
    if (!planet && !published) return;
    published = planet !== undefined;
    const centre = planet && { x: planet.centre[0] - x, y: planet.centre[1] - y, z: planet.centre[2] - z, w: 1 };
    for (const material of Material.materialsDeclaring(CENTRE)) setRuntimeMaterialUniform(material, CENTRE, centre);
}
