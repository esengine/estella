// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  engineSources.mjs — the engine units that are several files, for the gates and generators that read their text.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './repo.mjs';

const read = (dir, names) => names.map((n) => readFileSync(path.join(ROOT, dir, `${n}.cpp`), 'utf8')).join('\n');

/** The shader parser: its injected stages and headers, and the logic that assembles them. */
export const shaderParserSource = () =>
    read('src/esengine/resource', ['ShaderCanonicalStages', 'ShaderParser', 'ShaderHeadersWGSL', 'ShaderHeadersGLSL']);

/** The frame renderer's scene, light, shadow and preview work. */
export const renderFrameSource = () =>
    read('src/esengine/renderer/frame', ['RenderFrame', 'RenderFrameLights', 'RenderFrameOcclusion', 'RenderFrameShadow',
        'RenderFrameMaterialBake', 'RenderFramePreview', 'RenderFrameBatchShader']);
