// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  liteEngine.ts — whether a mini-game package can carry the engine without the subsystems it never uses.
 *
 * The engine core compiles particles, post-processing and tilemaps in or out (`ES_ENABLE_*`), and a package whose content
 * uses none of them does not need the ~200 KB they cost against a 4 MB main package. The install plan and the bundled imports
 * reveal optional modules that need core support. Scripts can also add an emitter or volume through the base SDK, so the source
 * scan remains conservative where a module import gives no evidence.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Metafile } from 'esbuild';
import { SUBSYSTEM_INSTALL, type Subsystem } from '../project/targetSupport';

/** The subsystems the lite engine is built without. */
export const LITE_OMITS: readonly Subsystem[] = ['particles', 'postprocess', 'tilemap'];

// Weather can create effects, and water can add an underwater pass without an authored volume.
const MODULES_REQUIRING_FULL_ENGINE = new Set(
  (['tilemap', 'fxBasic', 'fxAtmosphere', 'fxLighting', 'fxAgx', 'water'] as const).map(system => SUBSYSTEM_INSTALL[system]),
);

/** What a script says when it uses one of them. Broad on purpose: a comment that names one only costs the saving. */
const SCRIPT_MENTIONS = /\b(ParticleEmitter|ParticleForceField|ParticleCollider|Particle|ParticlePlugin|PostProcess\w*|Tilemap\w*|TilemapLayer|Tilemaps)\b/;

const SCRIPT_EXT = /\.(?:[cm]?[jt]sx?)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '.esengine', 'dist', 'build', 'out']);
const MAX_FILES = 4000;

/**
 * What a script says when it uses the animator graph or a grip pose. Those names are exported from `esengine` itself, not
 * only from the subpath that installs them, so a script that reaches one by name leaves no import to read. `SpriteAnimator`
 * does not match: the boundary sits before `Animator`, not inside a longer name.
 */
const SKELETAL_MENTIONS = /\b(Animator\w*|Grip[A-Z]\w*|registerAnimatorController|getRegisteredAnimatorController|solveAnimatorIK|parseAvatar|emptyAvatar|avatarResolver|MotionRegistry|motionOf|blend[12]DMotionDriver)\b|esengine\/skeletal-animation/;

/** Whether any of the project's script sources mentions a subsystem the lite engine leaves out. */
export function scriptsMentionOmitted(root: string, scriptsEntry?: string): Promise<boolean> {
  return scriptsMatch(root, scriptsEntry, SCRIPT_MENTIONS);
}

/** Whether any of the project's script sources names the animator graph or a grip pose. */
export function scriptsMentionSkeletal(root: string, scriptsEntry?: string): Promise<boolean> {
  return scriptsMatch(root, scriptsEntry, SKELETAL_MENTIONS);
}

async function scriptsMatch(root: string, scriptsEntry: string | undefined, pattern: RegExp): Promise<boolean> {
  let seen = 0;
  const walk = async (dir: string): Promise<boolean> => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (await walk(path.join(dir, e.name))) return true;
      } else if (SCRIPT_EXT.test(e.name) && !e.name.endsWith('.d.ts')) {
        if (++seen > MAX_FILES) return true;  // too many to say: carry everything
        try {
          if (pattern.test(await readFile(path.join(dir, e.name), 'utf8'))) return true;
        } catch { return true; }
      }
    }
    return false;
  };
  if (await walk(path.join(root, 'src'))) return true;
  if (scriptsEntry) {
    const entryDir = path.dirname(path.join(root, scriptsEntry));
    if (path.resolve(entryDir) !== path.resolve(root, 'src') && await walk(entryDir)) return true;
  }
  return false;
}

/** Whether this package can run with the subsystems compiled out of the lite engine. */
export function liteEngineAnswer(evidence: {
  subsystems: Iterable<Subsystem>;
  scriptsMention: boolean;
  plannedModules?: readonly string[];
  bundle?: Pick<Metafile, 'inputs'>;
}): boolean {
  if (evidence.scriptsMention) return false;
  if (evidence.plannedModules?.some(module => MODULES_REQUIRING_FULL_ENGINE.has(module))) return false;
  if (evidence.bundle && Object.values(evidence.bundle.inputs).some(input =>
    input.imports.some(entry => MODULES_REQUIRING_FULL_ENGINE.has(entry.original ?? entry.path)))) return false;
  const used = new Set(evidence.subsystems);
  return !LITE_OMITS.some((s) => used.has(s));
}
