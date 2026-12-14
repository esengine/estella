// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';
import { isTextureRef, Material, setRuntimeMaterialUniform } from './material';
import { periodicRenderPhase, renderOrigin } from './renderOrigin';
import { PERIODIC_NOISE2D_CELLS } from './shaderLib';
import { textureProjectionPhase } from './textureParams';
import type { App } from '../app/app';

const NOISE = 'u_groundBlendNoisePhase';
const LAYER = 'u_groundBlendLayerPhase';
const PLANET = 'u_groundBlendPlanet';
let published = false;

/** The planets of an app, read by name: a project without one ships none of it. */
interface PlanetCentres {
    nearest(x: number, y: number, z: number): unknown;
    planets: ReadonlyMap<unknown, { centre: readonly [number, number, number] }>;
}

/** The centre of the planet nearest the render origin, from that origin. */
function planetCentre(app: App | undefined, x: number, y: number, z: number): { x: number; y: number; z: number; w: number } | undefined {
    const registry = app?.getResourceByName('PlanetRegistry') as PlanetCentres | undefined;
    const planet = registry?.planets?.size ? registry.planets.get(registry.nearest(x, y, z)) : undefined;
    return planet && { x: planet.centre[0] - x, y: planet.centre[1] - y, z: planet.centre[2] - z, w: 1 };
}

/** Keep the seam noise and world-tiled second layer fixed while the camera changes render origin, and say which way is up. */
export function updateGroundBlendProjection(app?: App): void {
    const { x, y, z } = renderOrigin();
    const planet = planetCentre(app, x, y, z);
    const relative = x !== 0 || y !== 0 || z !== 0;
    if (!relative && !planet && !published) return;
    published = relative || planet !== undefined;
    const resources = getResourceManager();
    for (const material of Material.materialsDeclaring(NOISE)) {
        setRuntimeMaterialUniform(material, PLANET, planet);
        const authoredScale = Material.getUniform(material, 'u_blendNoiseScale');
        const noiseSize = Math.max(Math.fround(0.01), Math.fround(typeof authoredScale === 'number' ? authoredScale : 40));
        setRuntimeMaterialUniform(material, NOISE, relative && Number.isFinite(noiseSize) ? {
            x: periodicRenderPhase(x, noiseSize, PERIODIC_NOISE2D_CELLS),
            y: periodicRenderPhase(y, noiseSize, PERIODIC_NOISE2D_CELLS),
            z: periodicRenderPhase(z, noiseSize, PERIODIC_NOISE2D_CELLS),
            w: 0,
        } : undefined);

        const size = Material.getUniform(material, 'u_layer2Tile');
        const tile = typeof size === 'number' ? Math.fround(size) : 0;
        const texture = Material.getUniform(material, 'u_layer2');
        const wrap = texture && isTextureRef(texture) ? resources?.getTextureWrap?.(texture.textureId) ?? -1 : -1;
        setRuntimeMaterialUniform(material, LAYER, relative && tile > 0 && Number.isFinite(tile) ? {
            x: textureProjectionPhase(x, tile, wrap & 3),
            // Read along u on a planet's side that faces x, along v on one that faces z; a texture that repeats both ways has one answer.
            y: textureProjectionPhase(y, tile, wrap & 3),
            z: textureProjectionPhase(z, tile, wrap >> 2),
            w: 0,
        } : undefined);
    }
}
