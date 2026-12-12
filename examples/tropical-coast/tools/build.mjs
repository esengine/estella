// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Regenerate with node examples/tropical-coast/tools/build.mjs after building the SDK.
import { noise, texture, asset, material } from './assets.mjs';
import { scrub } from './scrub.mjs';
import { cape, limestone, seabed, scree } from './coast.mjs';

const entities = [];
const white = { r: 1, g: 1, b: 1, a: 1 };
function add(name, transform, parts) {
  const components = Object.entries({ Transform: transform, ...parts }).map(([type, data]) => ({ type, data }));
  entities.push({ id: entities.length, name, parent: null, children: [], visible: true, components });
}
const effects = [
  { type: 'skyAtmosphere', enabled: true, uniforms: { u_intensity: 1, u_haze: .055,
    u_clouds: .13, u_cloudShadow: .08, u_unitsPerKm: 100000, u_sunBrightness: 18 } },
  { type: 'gtao', enabled: true, uniforms: { u_radius: 180, u_intensity: .85 } },
  { type: 'heightFog', enabled: true, colors: { u_fogColor: { r: .65, g: .82, b: .93, a: 1 } },
    uniforms: { u_density: .0000035, u_heightFalloff: .000035, u_baseHeight: 0, u_maxOpacity: .5, u_volumetric: 0 } },
  { type: 'bloom', enabled: true, uniforms: { u_threshold: 1.25, u_intensity: .085, u_radius: .6 } },
  { type: 'colorGrade', enabled: true, uniforms: { u_contrast: 1.06, u_saturation: .99, u_temperature: .015 } },
  { type: 'fxaa', enabled: true, uniforms: { u_intensity: .7 } },
];
const pitch = -Math.atan2(100, 122);
add('Camera', { position: { x: 0, y: 10000, z: 12200 },
  rotation: { x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) } }, {
  Camera: { projectionType: 0, fov: 44, nearPlane: 20, farPlane: 120000, isActive: true },
  PostProcessVolume: { isGlobal: true, priority: 0, weight: 1, effects },
});
add('Late morning', {}, { TimeOfDay: { hour: 8.35, daySeconds: 0, latitude: 0, declination: 0, north: 74, drive: 31 } });
add('Sun', {}, { Light: { type: 1, color: white, intensity: 3.35, enabled: true, meshShadows: true,
  shadowExtent: 22500, shadowStrength: 1, sourceAngle: .52 } });
add('Skylight', {}, { Light: { type: 2, color: { r: .69, g: .83, b: 1, a: 1 }, intensity: .72, enabled: true } });
const ground = material('beach', 'terrain-layers', { u_macroVariation: .16, u_antiTile: .55,
  u_wetLevel: 0, u_wetBand: 42, u_sharpness: 1 });
add('Beach and submarine shelf', { position: { x: 0, y: -4000, z: 0 } }, { Terrain: { ...seabed(), material: ground } });

const rock = material('chalk', 'model', { u_roughness: .91, u_metallic: 0 });
const records = [];
const chalk = limestone();
for (const [name, mesh] of [['Limestone escarpment', cape(records)], ['Fallen blocks', scree()]]) {
  add(name, {}, { MeshRenderer: { mesh, texture: chalk, material: rock,
    color: white, lit: true, opaque: true, castShadows: true, cullBackfaces: false, enabled: true } });
}

const kinds = scrub();
add('Coastal scrub', {}, { PlacedFoliage: { sizeX: 40000, sizeZ: 40000, cellSize: 4200, kinds, records } });

const foam = texture('spindrift', 512, (u, v) => {
  const warp = noise(u * 6, v * 6, 1, 6);
  const f = noise(u * 17 + warp, v * 12 + warp, 4, 17, 12) * .24
    + noise(u * 48, v * 48, 5, 48) * .18 + noise(u * 124, v * 124, 6, 124) * .11;
  return [255 * (.974 + f), 0, 0];
}, 'data');
const sea = material('lagoon', 'water', {
  u_density: .007, u_absorption: { r: .51, g: .16, b: .121, a: 1 },
  u_shallowColor: { r: .03, g: .39, b: .405, a: 1 }, u_deepColor: { r: .004, g: .052, b: .082, a: 1 },
  u_deepening: .31, u_bedShade: .98, u_causticStrength: .135, u_causticScale: 160,
  u_rippleLength: 92, u_rippleStrength: .37, u_rippleGusts: .44, u_roughness: .098,
  u_foamWidth: 235, u_foamCrest: .09, u_foamMap: foam, u_foamTile: 640, u_foamRelief: .45,
  u_breakerCurl: .29, u_surfTrail: 1, u_foamColor: { r: .76, g: .86, b: .89, a: 1 },
  u_edgeSoftness: 14, u_whitecaps: .105, u_whitecapSqueeze: .27, u_wetSand: .95, u_refractionStrength: .72, u_distortionRange: 360,
});
add('Reef and breakers', {}, { WaterZone: { sizeX: 40000, sizeZ: 40000, resolution: 1024, material: sea,
  waveLength: 1600, waveSpeed: 1, waveDirection: 259, waveChop: .83, surf: 1.23, surfLength: 740,
  surfSpread: .92, spray: .82, tileSize: 1600, tessellationFactor: 5, extentInTiles: { x: 32, y: 32 },
  lodScale: 1.45, farDistance: true, farDistanceExtent: 250000, forceCollapseDensityLevel: -1 } });
add('Open ocean', {}, { WaterBody: { form: 0, waveHeight: 68, shoreWidth: 380, waveAttenuationDepth: 310 } });
const scene = JSON.stringify({ version: 4, name: 'Tropical Coast', entities }, null, 1)
  .replace(/"records": \[[^\]]*\]/, () => '"records": ' + JSON.stringify(records));
asset('scenes/main.esscene', 'scene', scene + '\n');
console.log('Tropical Coast, ' + records.length / 6 + ' shrubs');
