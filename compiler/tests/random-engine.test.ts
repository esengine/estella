// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    random-engine.test.ts
 * @brief   Compiled `Math.random` draws the SDK's own mulberry32, bit for bit.
 *
 * @details The emitted C repeats the generator's steps in 32-bit C arithmetic;
 *          the interpreter calls the SDK's functions. Agreeing over many draws
 *          from a seed whose state goes negative is what says they are one
 *          generator — the same kind of check exact-trig.test makes of sin.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    AbiMemory, builtinShapes, cSymbol, emitC, findHostCC, inlineSystem, lowerProgram, packLayout, runOnAbi,
    verifySystem,
} from '../src/index';
import { mulberry32 } from '../../sdk/src/math/hash';
import { AOT_RANDOM_RESOURCE } from '../../sdk/src/ecs/aot/randomState';
import { build, frameOfC } from '../core/tests/cHarness';

const FIXTURE = resolve(fileURLToPath(new URL('../core/tests/fixtures/random.ts', import.meta.url)));
const CC = findHostCC();
const SEED = -123456789;

describe.skipIf(!CC)("compiled Math.random, against the SDK's generator", () => {
    it('the emitted C and the interpreter end on one image, and its draws are mulberry32\'s', () => {
        const lowered = lowerProgram([FIXTURE], builtinShapes());
        const raw = lowered.module.systems.find((s) => s.name === 'FixtureJitter');
        expect(raw, JSON.stringify(lowered.diagnostics)).toBeDefined();
        expect(verifySystem(raw!, lowered.module.comps, lowered.module.fns, lowered.module.structs)).toEqual([]);
        const sys = inlineSystem(raw!, lowered.module.fns);
        const layout = packLayout(lowered.module.comps);
        const world = (): AbiMemory => {
            const mem = new AbiMemory(layout, 1 << 16);
            mem.addResource(AOT_RANDOM_RESOURCE, { state: SEED });
            mem.addComponent('FixtureDot', 1, { x: 0, hits: 0 });
            return mem;
        };
        const exe = build(mkdtempSync(join(tmpdir(), 'estella-aot-rng-')), emitC(lowered.module, layout, [sys]), cSymbol(sys.name));
        const byInterp = world();
        const byC = world();
        const FRAMES = 200;
        for (let f = 0; f < FRAMES; f++) {
            runOnAbi(sys, byInterp, layout, lowered.module.fns);
            frameOfC(exe, byC, sys);
        }
        expect(Buffer.from(byC.buffer).equals(Buffer.from(byInterp.buffer))).toBe(true);

        // The same draws, as the SDK's mulberry32 stream from the same seed.
        const draw = mulberry32(SEED);
        let x = 0, hits = 0;
        for (let f = 0; f < FRAMES; f++) {
            x = x + (draw() - draw() * 2);
            if (draw() < 0.25) hits = hits + 1;
        }
        expect(byC.read('FixtureDot', 1, 'x')).toBe(x);
        expect(byC.read('FixtureDot', 1, 'hits')).toBe(hits);
    });
});
