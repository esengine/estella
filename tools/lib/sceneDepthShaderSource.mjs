// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './repo.mjs';

export function sceneDepthShaderSource() {
  const header = readFileSync(path.join(ROOT, 'src/esengine/renderer/frame/SceneDepthWGSL.hpp'), 'utf8');
  return ['kFrameConstantsWGSL', 'kPerspectiveSceneDepthWGSL', 'kSceneDepthWGSL'].map(name => {
    const source = new RegExp(`${name}\\[\\]\\s*=\\s*R"WGSL\\(([\\s\\S]*?)\\)WGSL"`).exec(header)?.[1];
    if (!source) throw new Error(`SceneDepthWGSL.hpp does not define ${name}`);
    return source;
  }).join('\n');
}
