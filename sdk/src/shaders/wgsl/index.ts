// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   esengine/wgsl — shaders written once, in GLSL, drawn through WebGPU.
 *
 * Importing this subpath installs the GLSL-to-WGSL transpiler, so a package that only draws through WebGL carries none of it.
 */
import { installWgslTranspiler } from './install';

export { transpileFragment } from './transpile';
export { GlslError } from './parse';
export { withWgslTwin, wgslTwinProblem, type WgslTwinProblem } from './twin';
export { installWgslTranspiler } from './install';

// Importing this subpath INSTALLS the transpiler — see tilemap/index.ts.
installWgslTranspiler();
