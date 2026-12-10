// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import config from '../build.config.js';
import { buildWasm } from '../tasks/wasm.js';
import { checkEnvironment } from '../utils/emscripten.js';

test('WASM overrides stay in their CMake tree and follow the published cache entry', async (t) => {
    assert.ok(await checkEnvironment());
    const root = await mkdtemp(path.join(os.tmpdir(), 'estella-wasm-overrides-'));
    const originalPaths = { ...config.paths };
    const originalFlags = process.env.ESTELLA_CMAKE_FLAGS;
    t.after(async () => {
        Object.assign(config.paths, originalPaths);
        delete config.wasm.fixture;
        if (originalFlags === undefined) delete process.env.ESTELLA_CMAKE_FLAGS;
        else process.env.ESTELLA_CMAKE_FLAGS = originalFlags;
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    Object.assign(config.paths, { root, output: path.join(root, 'out'), cache: path.join(root, 'cache') });
    config.wasm.fixture = {
        buildDir: 'build/cmake', cmakeFlags: [], targets: ['fixture'], outputs: { 'fixture.js': 'fixture.js' },
    };
    await writeFile(path.join(root, 'CMakeLists.txt'), `cmake_minimum_required(VERSION 3.20)
project(OverrideFixture NONE)
option(ES_FIXTURE_DEFAULT "Engine feature" ON)
option(FIXTURE_CUSTOM "Custom flag" OFF)
if(FIXTURE_FAIL)
    message(FATAL_ERROR "Requested test failure")
endif()
file(GENERATE OUTPUT "fixture.js" CONTENT "\${ES_FIXTURE_DEFAULT}:\${FIXTURE_CUSTOM}")
add_custom_target(fixture)
`);

    const output = () => readFile(path.join(config.paths.output, 'fixture.js'), 'utf8');
    delete process.env.ESTELLA_CMAKE_FLAGS;
    const standard = await buildWasm('fixture');
    assert.equal(await output(), 'ON:OFF');
    assert.equal((await buildWasm('fixture')).skipped, true);

    const cmakeCache = path.join(standard.buildDir, 'CMakeCache.txt');
    const previousCache = await readFile(cmakeCache, 'utf8');
    await writeFile(cmakeCache, previousCache.replace('ES_FIXTURE_DEFAULT:BOOL=ON', 'ES_FIXTURE_DEFAULT:BOOL=OFF'));
    await buildWasm('fixture', { noCache: true });
    assert.equal(await output(), 'ON:OFF');

    const overrides = '-DES_FIXTURE_DEFAULT=OFF -DFIXTURE_CUSTOM=ON';
    process.env.ESTELLA_CMAKE_FLAGS = overrides;
    const experiment = await buildWasm('fixture');
    assert.notEqual(experiment.buildDir, standard.buildDir);
    assert.equal(await output(), 'OFF:ON');
    assert.equal((await buildWasm('fixture')).skipped, true);

    delete process.env.ESTELLA_CMAKE_FLAGS;
    assert.notEqual((await buildWasm('fixture')).skipped, true);
    assert.equal(await output(), 'ON:OFF');

    process.env.ESTELLA_CMAKE_FLAGS = overrides;
    assert.equal((await buildWasm('fixture', { noCache: true })).buildDir, experiment.buildDir);
    assert.equal(await output(), 'OFF:ON');
    delete process.env.ESTELLA_CMAKE_FLAGS;
    assert.notEqual((await buildWasm('fixture')).skipped, true);
    assert.equal(await output(), 'ON:OFF');

    process.env.ESTELLA_CMAKE_FLAGS = '-DFIXTURE_FAIL=ON';
    await assert.rejects(buildWasm('fixture'), /Command failed/);
    delete process.env.ESTELLA_CMAKE_FLAGS;
    assert.notEqual((await buildWasm('fixture')).skipped, true);
    assert.equal(await output(), 'ON:OFF');
});
