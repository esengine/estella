// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
export { parsePhysicalMaterial, type PhysicalMaterialData, type SurfaceTrace } from './physicalMaterial';
export {
    SurfaceMaterial, groundSurfaceAt, loadPhysicalMaterial, preloadSurfaces, registerSurfaceResolver, resolveMaterialRef,
    type GroundSurface, type SurfaceMaterialData, type SurfaceResolver,
} from './surface';
export { playSurfaceSound, playMaterialSound, type SurfaceSoundKind } from './surfaceSound';
export { SurfaceImpact, type SurfaceImpactData } from './surfaceImpact';
export { playSurfaceEffect, playMaterialEffect, playSurfaceImpact, type SurfaceEffectKind, type ImpactHit } from './surfaceEffect';
