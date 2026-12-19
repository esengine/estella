// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  index.mjs — the oracle scenes as render-registry entries, and the fixture files they load.
 */
import { BATCH_SCENES } from './batch.mjs';
import { SIZE } from './scene.mjs';
import { LIGHT_SCENES } from './lights.mjs';
import { SHADOW_SCENES } from './shadows.mjs';
import { POST_SCENES } from './post.mjs';
import { SKY_SCENES } from './sky.mjs';
import { LENS_SCENES } from './lens.mjs';
import { VOLUMETRIC_SCENES } from './volumetric.mjs';
import { EXPOSURE_SCENES } from './exposure.mjs';
import { OCCLUSION_SCENES } from './occlusion.mjs';
import { REFLECTION_SCENES } from './reflection.mjs';
import { AGX_SCENES } from './agx.mjs';
import { SOFT_LIGHT_SCENES } from './softlight.mjs';
import { PBR_SCENES } from './pbr.mjs';
import { WATER_SCENES } from './water.mjs';
import { TERRAIN_SCENES } from './terrain.mjs';
import { HIERARCHY_SCENES } from './hierarchy.mjs';

export const ORACLE = [...LIGHT_SCENES, ...SHADOW_SCENES, ...POST_SCENES, ...SKY_SCENES, ...LENS_SCENES, ...VOLUMETRIC_SCENES, ...EXPOSURE_SCENES, ...OCCLUSION_SCENES, ...REFLECTION_SCENES, ...AGX_SCENES, ...SOFT_LIGHT_SCENES, ...PBR_SCENES, ...WATER_SCENES, ...TERRAIN_SCENES, ...HIERARCHY_SCENES, ...BATCH_SCENES];

export function oraclePixelProbes(oracle, backend) {
  const backendProbes = backend === 'webgpu' ? oracle.webgpuExpect : oracle.webglExpect;
  return [...(oracle.expect ?? []), ...(backendProbes ?? [])];
}

// ORACLE_PROBES='[[x,y],...]' adds failing probes so the runner prints those pixels.
const expectedPixels = (points) => JSON.stringify([
  ...points, ...JSON.parse(process.env.ORACLE_PROBES ?? '[]').map(([x, y]) => ({ x, y, rgb: [1, 2, 3], tol: 0 })),
]);

/** The renderScenes.mjs entry for one oracle scene. */
export const oracleEntry = (o) => ({
  id: o.id, tier: 'pr',
  ...(o.watchdogMs ? { watchdogMs: o.watchdogMs } : {}),
  ...(o.softwareGpu === false ? { softwareGpu: false } : {}),
  webgpu: o.webgpuExpect || o.webglExpect || o.webgpuCounters ? {
    ...(o.webgpuExpect || o.webglExpect ? {
      ESTELLA_VERIFY_EXPECT: expectedPixels(oraclePixelProbes(o, 'webgpu')),
    } : {}),
    ...(o.webgpuCounters ? { ESTELLA_VERIFY_COUNTERS: JSON.stringify(o.webgpuCounters) } : {}),
  } : true,
  env: {
    ESTELLA_VERIFY_SCENE: `/scenes/${o.id}.esscene`,
    ESTELLA_VERIFY_W: String(o.width ?? o.size ?? SIZE), ESTELLA_VERIFY_H: String(o.height ?? o.size ?? SIZE), ESTELLA_VERIFY_STEPS: String(o.steps ?? 3),
    ...(o.stepWaitMs ? { ESTELLA_VERIFY_STEP_WAIT_MS: String(o.stepWaitMs) } : {}),
    // Pixels a disturbed frame may differ by under verify-perturb, for a scene whose own frame varies by that much between runs.
    ...(o.perturbTolerance ? { ESTELLA_VERIFY_LOSS_TOLERANCE: String(o.perturbTolerance) } : {}),
    ...(o.colorSpace === 'linear' ? { ESTELLA_VERIFY_COLORSPACE: 'linear' } : {}),
    ...(o.outputTransform ? { ESTELLA_VERIFY_OUTPUT_TRANSFORM: o.outputTransform } : {}),
    ...(o.screenEffect ? { ESTELLA_VERIFY_SCREEN_EFFECT: JSON.stringify(o.screenEffect) } : {}),
    ...(o.cameraPass ? { ESTELLA_VERIFY_CAMERA_PASS: JSON.stringify(o.cameraPass) } : {}),
    ...(o.renderResolution ? { ESTELLA_VERIFY_RENDER_RESOLUTION: String(o.renderResolution) } : {}),
    ...(o.quality ? { ESTELLA_VERIFY_QUALITY: JSON.stringify(o.quality) } : {}),
    ...(o.originStep ? { ESTELLA_VERIFY_ORIGIN_STEP: String(o.originStep) } : {}),
    ...(o.msaa ? { ESTELLA_VERIFY_MSAA: String(o.msaa) } : {}),
    ...(o.prepass ? { ESTELLA_VERIFY_PREPASS: '1' } : {}),
    ...(o.depthLayers ? { ESTELLA_VERIFY_DEPTH_LAYERS: String(o.depthLayers) } : {}),
    ...(o.fullResolutionLayers ? { ESTELLA_VERIFY_FULL_RESOLUTION_LAYERS: String(o.fullResolutionLayers) } : {}),
    ...(o.counters ? { ESTELLA_VERIFY_COUNTERS: JSON.stringify(o.counters) } : {}),
    ...(o.countersMin ? { ESTELLA_VERIFY_COUNTERS_MIN: JSON.stringify(o.countersMin) } : {}),
    ...(o.textureWrites?.length ? { ESTELLA_VERIFY_TEXTURE_WRITES: JSON.stringify(o.textureWrites) } : {}),
    ...(o.materialWrites?.length ? { ESTELLA_VERIFY_MATERIAL_WRITES: JSON.stringify(o.materialWrites) } : {}),
    ...(o.waterDisturb ? { ESTELLA_VERIFY_WATER_DISTURB: JSON.stringify(o.waterDisturb) } : {}),
    ...(o.triangleRows ? { ESTELLA_VERIFY_TRIANGLE_ROWS: JSON.stringify(o.triangleRows) } : {}),
    ...(o.preSceneGuide ? { ESTELLA_VERIFY_PRE_SCENE_GUIDE: JSON.stringify(o.preSceneGuide) } : {}),
    ...(o.depthTestedSceneGuides ? { ESTELLA_VERIFY_DEPTH_TESTED_SCENE_GUIDES: JSON.stringify(o.depthTestedSceneGuides) } : {}),
    ...(o.previewCamera === undefined ? {} : { ESTELLA_VERIFY_CAMERA_PREVIEW: String(o.previewCamera) }),
    ...(o.overScreenGuide ? { ESTELLA_VERIFY_OVER_SCREEN_GUIDE: JSON.stringify(o.overScreenGuide) } : {}),
    ...(o.runtimeTextures ? { ESTELLA_VERIFY_TEXTURES: 'runtime' } : {}),
    ...(o.setField ? { ESTELLA_VERIFY_SET_FIELD: JSON.stringify(o.setField), ESTELLA_VERIFY_SET_FIELD_FRAME: '1' } : {}),
    ...(o.expect || o.webglExpect || process.env.ORACLE_PROBES ? {
      ESTELLA_VERIFY_EXPECT: expectedPixels(oraclePixelProbes(o, 'webgl2')),
    } : {}),
    // ORACLE_DUMP=1 adds a count that cannot hold, so the run fails and prints what every count measured (and every probe read).
    ...(o.count || process.env.ORACLE_DUMP ? { ESTELLA_VERIFY_COUNT: JSON.stringify([...(o.count ?? []), ...(process.env.ORACLE_DUMP ? [{ rgb: [1, 2, 3], tol: 0, atLeast: SIZE * SIZE + 1 }] : [])]) } : {}),
    ...(o.uniform ? { ESTELLA_VERIFY_UNIFORM: '1' } : {}),
    // A number is the warm-up's own budget in ms; true keeps the default.
    ...(o.warm ? { ESTELLA_VERIFY_WARM: typeof o.warm === 'number' ? String(o.warm) : '1' } : {}),
    ...(o.play ? { ESTELLA_VERIFY_PLAY: '1' } : {}),
    ...(o.twins ? { ESTELLA_VERIFY_TWINS: JSON.stringify(o.twins) } : {}),
  },
});
