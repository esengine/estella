// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Regenerate with node examples/tropical-coast/tools/build.mjs after building the SDK.
import { hash, noise, smooth, texture, asset, material } from './assets.mjs';
import { scrub } from './scrub.mjs';
import { cape, limestone, seabed, scree, seaStacks } from './coast.mjs';

const entities = [];
const white = { r: 1, g: 1, b: 1, a: 1 };
function add(name, transform, parts) {
  const components = Object.entries({ Transform: transform, ...parts }).map(([type, data]) => ({ type, data }));
  entities.push({ id: entities.length, name, parent: null, children: [], visible: true, components });
}
const effects = [
  { type: 'skyAtmosphere', enabled: true, uniforms: { u_intensity: 1, u_haze: .055,
    u_clouds: .13, u_cloudShadow: .08, u_unitsPerKm: 100000, u_sunBrightness: 18 } },
  { type: 'gtao', enabled: true, uniforms: { u_radius: 210, u_intensity: .86 } },
  { type: 'ssgi', enabled: true, uniforms: { u_radius: 580, u_thickness: 72, u_intensity: .86, u_maxBounce: 2.6 } },
  { type: 'contactShadows', enabled: true, uniforms: { u_intensity: .54, u_length: 148, u_thickness: 26,
    u_fadeStart: 15000, u_fadeEnd: 26000, u_followSun: 1, u_softness: .52 } },
  { type: 'heightFog', enabled: true, colors: { u_fogColor: { r: .65, g: .82, b: .93, a: 1 } },
    uniforms: { u_density: .0000054, u_heightFalloff: .000035, u_baseHeight: 0, u_maxOpacity: .5, u_volumetric: 0 } },
  { type: 'bloom', enabled: true, uniforms: { u_threshold: 1.44, u_intensity: .058, u_radius: .6 } },
  { type: 'colorGrade', enabled: true, uniforms: { u_contrast: 1.06, u_saturation: .93, u_temperature: .015 } },
  { type: 'fxaa', enabled: true, uniforms: { u_intensity: .34 } },
  { type: 'sharpen', enabled: true, uniforms: { u_intensity: .36, u_limit: 0 } },
];
const pitch = -Math.atan2(100, 122);
add('Camera', { position: { x: 0, y: 10000, z: 12200 },
  rotation: { x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) } }, {
  Camera: { projectionType: 0, fov: 44, nearPlane: 20, farPlane: 120000, isActive: true },
  PostProcessVolume: { isGlobal: true, priority: 0, weight: 1, effects },
});
add('Late morning', {}, { TimeOfDay: { hour: 8.23, daySeconds: 0, latitude: 0, declination: 0, north: 71, drive: 31 } });
add('Sun', {}, { Light: { type: 1, color: white, intensity: 3.35, enabled: true, meshShadows: true,
  shadowExtent: 22500, shadowStrength: 1, sourceAngle: .52 } });
add('Skylight', {}, { Light: { type: 2, color: { r: .86, g: .9, b: .98, a: 1 }, intensity: 1.12, enabled: true } });
const ground = material('beach', 'terrain-layers', { u_macroVariation: .16, u_antiTile: .55,
  u_wetLevel: 0, u_wetBand: 57, u_sharpness: 1 });
add('Beach and submarine shelf', { position: { x: 0, y: -4000, z: 0 } }, { Terrain: { ...seabed(), material: ground } });

const records = [];
const chalk = limestone();
const rock = material('chalk', 'model', { u_roughness: .84, u_metallic: 0,
  u_normalMap: chalk.normal, u_normalScale: 1.18, u_detailMap: chalk.detail, u_detailSize: 260,
  u_detailStrength: .94, u_detailBump: .79 });
for (const [name, mesh] of [['Limestone escarpment', cape(records)], ['Fallen blocks', scree()], ['Sea stacks', seaStacks()]]) {
  add(name, {}, { MeshRenderer: { mesh, texture: chalk.colour, material: rock,
    color: white, lit: true, opaque: true, castShadows: true, cullBackfaces: false, enabled: true } });
}

const kinds = scrub(records);
add('Coastal scrub', {}, { PlacedFoliage: { sizeX: 40000, sizeZ: 40000, cellSize: 4200, kinds, records } });

// The area of each pocket of open water and the dense ridges separating
// neighbours. Wrapped sites give the foam generator a seamless boundary.
function cells(x, y, count) {
  x *= count; y *= count;
  let a = 4, b = 4;
  for (let i = Math.floor(x) - 1; i <= Math.floor(x) + 1; i++) {
    for (let j = Math.floor(y) - 1; j <= Math.floor(y) + 1; j++) {
      const ix = (i % count + count) % count, iy = (j % count + count) % count;
      const d = (x - i - .12 - .76 * hash(ix, iy, 2)) ** 2 + (y - j - .12 - .76 * hash(ix, iy, 3)) ** 2;
      if (d < a) { b = a; a = d; } else if (d < b) b = d;
    }
  }
  return smooth(.018, .33, Math.sqrt(b) - Math.sqrt(a));
}
const foam = texture('spindrift', 512, (u, v) => {
  const warp = noise(u * 6, v * 6, 1, 6);
  const f = noise(u * 17 + warp, v * 12 + warp, 4, 17, 12) * .24
    + noise(u * 48, v * 48, 5, 48) * .18 + noise(u * 124, v * 124, 6, 124) * .11;
  const lace = Math.abs(noise(27 * u + warp * .6, 43 * v + warp, 19, 27, 43));
  const x = u + .045 * warp + .043 * f, y = v + .037 * noise(u * 9, v * 9, 55, 9) + .023 * f;
  const pores = .64 * cells(x, y, 21) + .36 * cells(x, y, 58);
  // Shear the open pockets into streamers. Keep the two frequency bands
  // periodic so that advection can carry a patch through its own boundary.
  const streak = noise(x * 39, y * 9, 2, 39, 9) + .56 * noise(x * 91, y * 26, 27, 91, 26);
  const holes = smooth(.16, .81, .32 + .21 * pores + .26 * warp + .31 * streak + 1.26 * f);
  return [255 * (.89 + .81 * f - .3 * lace - .21 * holes + .11 * streak), 255 * holes, 0];
}, 'data');
const sea = material('lagoon', 'water', {
  u_density: .015, u_absorption: { r: .9, g: .29, b: .235, a: 1 },
  u_shallowColor: { r: .003, g: .142, b: .178, a: 1 }, u_deepColor: { r: .001, g: .037, b: .053, a: 1 },
  u_deepening: .133, u_bedShade: 1, u_causticStrength: .15, u_causticScale: 160,
  u_rippleLength: 40, u_rippleStrength: .665, u_rippleGusts: .32, u_roughness: .1,
  u_rippleTile: 6.8, u_rippleWeight: 1.35, u_rippleFineWeight: 1.15, u_rippleWideWeight: .72,
  u_rippleFineSize: .52, u_rippleWideSize: 2.12, u_rippleTurn: 67, u_rippleVariance: .032,
  u_foamWidth: 130, u_foamCrest: .09, u_foamMap: foam, u_foamTile: 1350, u_foamRelief: 1.28,
  u_foamHalfLife: 1.24, u_bubbleScatter: .13, u_foamPorosity: .87, u_foamFlow: { x: 8, y: 4 },
  u_breakerCurl: .46, u_surfTrail: .58, u_surfTransport: 1.18, u_foamColor: { r: .125, g: .175, b: .208, a: 1 },
  u_edgeSoftness: 8, u_whitecaps: .115, u_whitecapSqueeze: .27, u_wetSand: 1, u_refractionStrength: .72, u_distortionRange: 360,
});
add('Reef and breakers', {}, { WaterZone: { sizeX: 40000, sizeZ: 40000, resolution: 1024, material: sea,
  waveLength: 1600, waveSpeed: 1, waveDirection: 250, waveChop: .68, surf: 1.77, surfLength: 1320,
  surfSpread: 1, spray: .86, tileSize: 1250, tessellationFactor: 5, extentInTiles: { x: 44, y: 44 },
  lodScale: 1.45, farDistance: true, farDistanceExtent: 250000, forceCollapseDensityLevel: -1 } });
add('Open ocean', {}, { WaterBody: { form: 0, waveHeight: 45, shoreWidth: 380, waveAttenuationDepth: 310 } });
const scene = JSON.stringify({ version: 4, name: 'Tropical Coast', entities }, null, 1)
  .replace(/"records": \[[^\]]*\]/, () => '"records": ' + JSON.stringify(records));
asset('scenes/main.esscene', 'scene', scene + '\n');
console.log('Tropical Coast, ' + records.length / 6 + ' shrubs');
