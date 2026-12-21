// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
export { unwrapLightmapUV, type UnwrapOptions, type UnwrapResult } from './unwrap';
export { bakeLightmap, bakeLightmapSteps, bakeRunner, jobLength, LIGHTMAP_RANGE, encodeLightmap, decodeLightmap, lightmapImage, meshLightmapFields,
         MAX_SURFACE_LAMPS, type BakedLamps,
         type BakeOptions, type BakeResult, type BakeScene, type BakeJob, type BakeStep } from './bake';
export { skyRadiance, type SkySpec } from './sky';
export type { BakeSurface } from './atlas';
export { bakeKeepsDirect, type BakeLight } from './solve';
export { solveProbes, solveProbesAt, planProbes, gatherBricks, stitchBricks, probeAt, BRICK_CELLS, BRICK_PROBES, type ProbeGrid,
         type ProbeLayout } from './probes';
export { encodeProbeFile, decodeProbeFile, isBinaryProbeFile, PROBE_FILE_VERSION, PROBE_FILE_SPARSE_VERSION, PROBES_PER_BRICK,
         type ProbeVolumeDocument } from './probeFile';
export { captureReflection, flatSky, type CapturedPanorama, type SkyRadiance }
    from './reflection';
export { bakeHoldsStill, bakeReceiverOf, type BakeMobility, type BakeReceiver, type BakeComponentLike } from './mobility';
export { bakeFingerprint, type BakeInputs } from './fingerprint';
export { bakePlacements, type BakePlacement, type BakeEntityLike } from './placement';
export { BakedLighting, type BakedLightingData } from './components';
export { bakeLightOf, bakeLightForward, bakeLightProblem, bakeLightProblemText, type AuthoredLight, type BakeLightContribution, type BakeLightProblem }
    from './lights';
export { sceneAmbientLights, sceneEnvironment, carriesEnvironment, type SceneAmbientLight, type AmbientSkip,
         type EnvironmentLightEntity } from './environmentLight';
export { BAKE_DEFAULTS } from './bake';
export { shBasis, convolveCosine, evalIrradianceSH, SH_BASIS_SCALE, SH_COSINE_BAND } from './sh';
export { panoramaDirection, panoramaUV } from './panorama';
export { samplePanorama, octDecode, octEncode, projectIrradianceSH, atlasLayout, encodeRgbm, decodeRgbm, prefilterOctahedral,
         type Panorama } from './environmentAtlas';
