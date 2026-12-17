// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
export {
    GaussianSplat, GaussianSplatPlugin, GaussianSplatRes, GaussianSplatResource, gaussianSplatPlugin, createSplatMaterial,
    SPLAT_RESORT_MOVE, SPLAT_RESORT_TURN, SPLAT_REBIND_SECONDS, type GaussianSplatData,
} from './splatPlugin';
export {
    decodeSplatFile, decodeSplatPly, decodeSplatRecords, decodeSpz, decodeSpzPayload, turnSplatsOver, splatFormatOf, splatFormatIsYDown,
    SH_C0, SPLAT_RECORD_BYTES, type SplatCloud, type SplatFileFormat,
} from './splatFormat';
export { buildSplatMesh, SplatSorter, SPLAT_EXTENT_SIGMAS, SPLAT_VERTICES, SPLAT_INDICES, type SplatMesh, type SplatMeshOptions } from './splatMesh';
export { bindSplatsToSkin, readMeshChannel, SPLAT_BIND_NEIGHBOURS, type SplatSkin } from './splatBind';
export { SPLAT_SHADER_TEMPLATE } from './splatShader';

// Importing this subpath installs Gaussian splats into the build.
import { registerSplatSupport } from './splatSupport';

registerSplatSupport();
