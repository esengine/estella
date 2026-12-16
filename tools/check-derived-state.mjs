#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    check-derived-state.mjs
 * @brief   Kept render state learns it is out of date one way, on both sides of the wasm boundary.
 *
 * @details sdk/src/render/derivedState.ts and src/esengine/core/Derived.hpp are one model: a source (the GPU device, the
 *          render origin, a file) has a revision; a Stamp records what work rested on, a Derived owns what a cache made. A
 *          cache that kept a device generation beside its state and compared it by hand is what this refuses:
 *          - SDK: `deviceGeneration()` is called only in render/renderer.ts, where the device source reads it.
 *          - C++: `.deviceGeneration()` / `->deviceGeneration()` only in rhi/GfxDevice, behind deviceSource(). A key that folds
 *            many inputs into a hash folds `deviceSource().revision()`.
 *          - Both: the scope the two are made of (`tracked`, `Inputs`) is not used by a cache directly.
 *
 * Run: node tools/check-derived-state.mjs   (exit 1 on violation)
 */

import { existsSync, readFileSync } from 'node:fs';
import { walkFiles } from './lib/repo.mjs';

const RULES = [
    {
        root: 'sdk/src', ext: /\.ts$/,
        owners: new Set(['sdk/src/render/renderer.ts', 'sdk/src/render/derivedState.ts']),
        checks: [
            [/\bdeviceGeneration\s*\(\s*\)/, 'compares the device generation by hand: keep a Stamp (deviceStamp()) or a Derived'],
            [/import\s*\{[^}]*\b(tracked|Inputs)\b[^}]*\}\s*from\s*['"][^'"]*derivedState['"]/, 'uses the scope Stamp and Derived are made of'],
        ],
    },
    {
        root: 'src/esengine', ext: /\.(cpp|hpp|h)$/,
        owners: new Set(['src/esengine/renderer/rhi/GfxDevice.cpp', 'src/esengine/renderer/rhi/GfxDevice.hpp', 'src/esengine/core/Derived.hpp']),
        checks: [
            [/(\.|->)deviceGeneration\s*\(\s*\)/, 'compares the device generation by hand: keep a Stamp, or fold deviceSource().revision() into a key'],
            [/\btracked\s*\(|\breadInputs\s*\(/, 'uses the scope Stamp is made of'],
        ],
    },
];

const violations = [];
for (const { root, ext, owners, checks } of RULES) {
    for (const owner of owners) {
        if (!existsSync(owner)) {
            console.error(`derived-state guard is stale: ${owner} does not exist.`);
            process.exit(1);
        }
    }
    for (const file of walkFiles(root, { match: ext })) {
        const rel = file.replace(/\\/g, '/');
        if (owners.has(rel) || rel.endsWith('.generated.ts')) continue;
        const lines = readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
            const code = line.replace(/\/\/.*$/, '');
            for (const [pattern, why] of checks) {
                if (pattern.test(code)) violations.push(`  ${rel}:${i + 1}: ${why}\n      ${line.trim()}`);
            }
        });
    }
}

if (violations.length > 0) {
    console.error('derived-state: kept state compared what it was made from by hand:\n');
    console.error(violations.join('\n'));
    console.error(`\n${violations.length} violation(s). See sdk/src/render/derivedState.ts and src/esengine/core/Derived.hpp.`);
    process.exit(1);
}
console.log('derived-state: every kept state learns it is out of date through a Stamp or a Derived.');
