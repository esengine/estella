// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  engineSamplers.mjs — the samplers the engine injects and their units, read from EngineTextureUnits.hpp's ENGINE_SAMPLERS.
 *
 * The engine pins these units at link time (Shader::compile); the WGSL twin generator and the shader API table name a texture by
 * its unit, so they have to agree with it. Both read the C++ table through here instead of keeping a copy: a copy that missed a
 * sampler made WebGPU refuse every material that declared it, and nothing said so until a scene drew nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './repo.mjs';

const HEADER = 'src/esengine/renderer/store/EngineTextureUnits.hpp';

/** @returns {{ name: string, unit: number }[]} in the table's order. */
export function engineSamplers() {
  const text = fs.readFileSync(path.join(ROOT, HEADER), 'utf8');
  const strings = Object.fromEntries([...text.matchAll(/constexpr\s+const\s+char\*\s+(\w+)\s*=\s*"(\w+)"/g)].map((m) => [m[1], m[2]]));
  const numbers = {};
  // A unit may be named by another's constant (the probe atlas is the bake's unit): resolved in the order they are declared.
  for (const m of text.matchAll(/constexpr\s+u32\s+(\w+)\s*=\s*(\w+)\s*;/g)) {
    numbers[m[1]] = /^\d+$/.test(m[2]) ? Number(m[2]) : numbers[m[2]];
  }
  const table = /ENGINE_SAMPLERS\[\]\s*=\s*\{([\s\S]*?)\n\};/.exec(text);
  if (!table) throw new Error(`${HEADER}: no ENGINE_SAMPLERS table`);
  const out = [];
  for (const m of table[1].matchAll(/\{\s*(\w+)\s*,\s*(\w+)\s*\}/g)) {
    const name = strings[m[1]];
    const unit = /^\d+$/.test(m[2]) ? Number(m[2]) : numbers[m[2]];
    if (name === undefined || unit === undefined) throw new Error(`${HEADER}: ENGINE_SAMPLERS names ${m[1]} / ${m[2]}, which it does not define`);
    out.push({ name, unit });
  }
  return out;
}
