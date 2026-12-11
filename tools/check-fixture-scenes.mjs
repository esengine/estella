#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    check-fixture-scenes.mjs
 * @brief   Every fixture scene must be driven by something.
 * @details A fixture with no criterion behind it is the shape a deleted gate
 *          leaves: coverage looks whole because the scene is still there. The
 *          four ShadowCaster2D scenes sat like that, so 2D shadows had no pixel
 *          criterion at all.
 *
 * Run: node tools/check-fixture-scenes.mjs   (exit 1 on an undriven fixture)
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { listTrackedSources } from './lib/sourceRoots.mjs';
import { ROOT } from './lib/repo.mjs';
import { SCENES as RENDER_GATES, sceneFileOf } from './renderScenes.mjs';

const SCENES = 'fixtures/scenes';

/**
 * Fixtures kept without a criterion, and why. Empty is the intended state: an
 * entry here is a scene someone drew and nothing looks at.
 */
const UNDRIVEN = {
    // Each of these would prove something about a GLYPH, and a probe on a glyph
    // reads the host's font — it says as much about the machine as the engine.
    // They need a criterion shaped for text, not a point.
    'ui-text-effects.esscene': 'outline and shadow on a glyph',
    'ui-text-zorder.esscene': 'a text drawn over the panel it sits on',
    'ui-textinput.esscene': 'the glyphs and caret inside an SDF input field',
    // Pixel-perfect snapping moves a solid-colour sprite by less than a fifth of
    // a pixel here: the fixture has no texture whose sampling would show it.
    'pixel-perfect.esscene': 'a camera at a fractional position snapped to whole pixels',
    // A scene to measure and not to judge: it is handed to the render host by name when the cost of lit sprites is read
    // (docs/GPU_PERFORMANCE_OPTIONS.md), and a cost is a number for a machine, which no criterion here can hold.
    'sprite-lit-cost.esscene': 'what 32 layers of lit sprites cost a frame on each backend',
    // The same, the layers a round picture drawn as its quad and as its outline: the cost the outline saves (GPU_PERFORMANCE_OPTIONS.md).
    'sprite-outline-cost.esscene': 'what 32 layers of a round lit sprite drawn as its outline cost a frame',
    'sprite-outline-cost-plain.esscene': 'what the same 32 layers cost drawn as whole quads',
};

const drivers = new Set();
const { files, missing } = listTrackedSources(['tools', 'desktop/scripts', 'bench']);
if (missing.length) {
    console.log(`check-fixture-scenes: no editor checkout — ${missing.join(', ')} not scanned for drivers.`);
}
const SELF = 'tools/check-fixture-scenes.mjs';
for (const f of files) {
    if (!/\.(mjs|js|ts)$/.test(f)) continue;
    // Not this file: it names every undriven scene below, so counting itself
    // would make each of them look driven the moment it entered the index.
    if (f === SELF || f === 'tools/renderScenes.mjs') continue;
    const source = readFileSync(path.join(ROOT, f), 'utf8');
    for (const name of source.match(/[\w.-]+\.esscene(?![\w.-])/g) ?? []) drivers.add(name);
}

// Read resolved paths from the registry, including oracle entries and entries
// assembled from a scene name, instead of relying on literals in its source.
const renderScenes = new Set(RENDER_GATES.map(sceneFileOf));
const scenes = readdirSync(path.join(ROOT, SCENES)).filter((f) => f.endsWith('.esscene'));
const undriven = scenes.filter((s) => !renderScenes.has(`scenes/${s}`) && !drivers.has(s));
const problems = [];
for (const s of undriven) {
    if (!UNDRIVEN[s]) problems.push(`  ${SCENES}/${s} — nothing drives it`);
}
for (const declared of Object.keys(UNDRIVEN)) {
    if (!undriven.includes(declared)) {
        problems.push(`  UNDRIVEN names ${declared}, which something drives now — drop the entry`);
    }
}

if (problems.length > 0) {
    console.error('Fixture scenes and the criteria that drive them disagree:\n');
    console.error(problems.join('\n'));
    console.error(`\nGive it a criterion (tools/renderScenes.mjs, an editor check) or record it in`
        + ' UNDRIVEN with what it would prove.');
    process.exit(1);
}

console.log(`check-fixture-scenes: ${scenes.length} fixture scene(s), ${scenes.length - undriven.length}`
    + ` driven by a criterion; ${undriven.length} declared undriven.`);
