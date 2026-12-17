// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    miniGameWorkers.ts
 * @brief   Which of the engine's job workers a mini-game package carries, and the one worker file that carries them.
 *
 * A mini-game host starts one worker from a file in the package (shape in sdk/src/platform/minigame/workers.ts).
 * Unused kinds are left out, since the file counts against the main package. KTX2 transcoding is not here: a
 * mini-game worker cannot instantiate wasm from bytes or import glue by URL, so it runs on the main thread.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MINIGAME_WORKER_DIR, MINIGAME_WORKER_ENTRY, miniGameWorkerFile } from '../../../sdk/src/platform/minigame/workers';
import { PLAN_WORKER_SOURCE } from '../../../sdk/src/runtime/planWorkerBundle.generated';
import { RECIPE_WORKER_SOURCE } from '../../../sdk/src/image/recipeWorkerBundle.generated';
import { SOUND_WORKER_SOURCE } from '../../../sdk/src/sound/soundWorkerBundle.generated';
import { ZONE_BAKE_WORKER_SOURCE } from '../../../sdk/src/water/zoneBakeWorkerBundle.generated';
import { loadEsbuild } from '../bundle/esbuildRuntime';

/** Keyed by the name the engine's jobs ask for (runtime/planPool.ts, image/, sound/, water/). */
const WORKER_SCRIPTS: Readonly<Record<string, string>> = {
    plan: PLAN_WORKER_SOURCE,
    image: RECIPE_WORKER_SOURCE,
    sound: SOUND_WORKER_SOURCE,
    'water-zone': ZONE_BAKE_WORKER_SOURCE,
};

/** The worker kinds the content reaches: from the subsystems its scenes use and the recipe files it ships. */
export function miniGameWorkerKinds(subsystems: Iterable<string>, includedPaths: readonly string[]): string[] {
    const used = new Set(subsystems);
    const kinds: string[] = [];
    if (used.has('worldgen') || used.has('foliage') || used.has('terrain')) kinds.push('plan');
    if (used.has('textureRecipe') || includedPaths.some((p) => /\.esimage$/i.test(p))) kinds.push('image');
    if (includedPaths.some((p) => /\.es(sound|music)$/i.test(p))) kinds.push('sound');
    if (used.has('water')) kinds.push('water-zone');
    return kinds;
}

/**
 * Writes `<out>/workers/index.js` carrying `kinds`, down-levelled to `esTarget` like every script in the package.
 * Returns the path written, relative to the package.
 */
export async function writeMiniGameWorkers(outDir: string, kinds: readonly string[], esTarget: string, minify: boolean): Promise<string> {
    const scripts: Record<string, string> = {};
    for (const kind of kinds) {
        const text = WORKER_SCRIPTS[kind];
        if (text === undefined) throw new Error(`internal: no mini-game worker script named "${kind}"`);
        scripts[kind] = text;
    }
    const { transform } = await loadEsbuild();
    const { code } = await transform(miniGameWorkerFile(scripts), { loader: 'js', target: esTarget, minify, legalComments: 'none' });
    await mkdir(path.join(outDir, MINIGAME_WORKER_DIR), { recursive: true });
    await writeFile(path.join(outDir, MINIGAME_WORKER_ENTRY), code);
    return MINIGAME_WORKER_ENTRY;
}

export { MINIGAME_WORKER_DIR };
