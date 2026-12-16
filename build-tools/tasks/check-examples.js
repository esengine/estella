// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    check-examples.js
 * @brief   Type-check all example projects against current SDK/editor types
 */

import { existsSync, readdirSync, statSync, mkdirSync, symlinkSync, rmSync, lstatSync, unlinkSync } from 'fs';
import path from 'path';
import { availableParallelism } from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as logger from '../utils/logger.js';
import { exampleFailureLines } from '../utils/exampleDiagnostics.js';

// Every project directory that ships to users: the examples plus the editor's
// bundled new-project templates (templates/).
const PROJECT_ROOTS = ['examples', 'templates'];

/** Projects checked at once: each is its own compiler and shares nothing, and holds a few hundred MB while it runs. */
const AT_ONCE = Math.min(8, availableParallelism());
const run = promisify(execFile);

/** The diagnostics of one project, or null where it type-checks. */
async function typeCheck(dir, rootDir, tscBin) {
    try {
        setupTypeLinks(dir, rootDir);
        // Long enough for one compiler among AT_ONCE on a loaded machine; it only has to end one that hangs.
        await run(process.execPath, [tscBin, '--noEmit'], { cwd: dir, timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
        return null;
    } catch (err) {
        return exampleFailureLines(err);
    } finally {
        cleanTypeLinks(dir);
    }
}

function discoverExamples(rootDir) {
    const out = [];
    for (const rel of PROJECT_ROOTS) {
        const rootPath = path.join(rootDir, rel);
        if (!existsSync(rootPath)) continue;
        for (const entry of readdirSync(rootPath)) {
            const fullPath = path.join(rootPath, entry);
            if (statSync(fullPath).isDirectory() &&
                existsSync(path.join(fullPath, 'tsconfig.json')) &&
                existsSync(path.join(fullPath, 'src'))) {
                out.push({ name: entry, dir: fullPath });
            }
        }
    }
    return out;
}

// A directory SYMLINK needs a privilege Windows grants only under Developer Mode
// or elevation, so the gate reported all 53 examples broken on a plain checkout.
// A junction resolves the same and needs none.
const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function setupTypeLinks(exampleDir, rootDir) {
    const sdkDist = path.join(rootDir, 'sdk', 'dist');

    if (!existsSync(sdkDist)) {
        throw new Error(`SDK dist not found at ${sdkDist}. Run "pnpm --filter ./sdk build" first.`);
    }

    const esengineDir = path.join(exampleDir, '.esengine');
    const sdkLink = path.join(esengineDir, 'sdk');
    const packagesLink = path.join(esengineDir, 'packages');

    mkdirSync(esengineDir, { recursive: true });

    // Always relink to the LIVE dist: the editor stages a real-directory type
    // mirror at the same path when a project is opened, and a stale mirror
    // would silently shadow current SDK types (checks would fail — or pass —
    // against an old API). The mirror is a disposable cache; the editor
    // re-stages it on the next open.
    rmSync(sdkLink, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    symlinkSync(sdkDist, sdkLink, LINK_TYPE);

    // What the editor mirrors on open: the official packages, which a project's
    // tsconfig maps as `estella-plugin-*` → ./.esengine/packages/*.
    rmSync(packagesLink, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    symlinkSync(path.join(rootDir, 'plugins'), packagesLink, LINK_TYPE);
}

function isSymlinkOrExists(p) {
    try { lstatSync(p); return true; } catch { return false; }
}

function cleanTypeLinks(exampleDir) {
    const sdkLink = path.join(exampleDir, '.esengine', 'sdk');
    const packagesLink = path.join(exampleDir, '.esengine', 'packages');

    try { if (isSymlinkOrExists(sdkLink)) unlinkSync(sdkLink); } catch {}
    try { if (isSymlinkOrExists(packagesLink)) unlinkSync(packagesLink); } catch {}
}

export async function checkExamples(rootDir) {
    logger.step('Type-checking example projects...');

    const examples = discoverExamples(rootDir);
    if (examples.length === 0) {
        logger.error(`No example projects found under ${PROJECT_ROOTS.join(', ')}`);
        process.exitCode = 1;
        return { passed: 0, failed: 1, errors: [{ name: '(none)', errors: ['no example projects found'] }] };
    }

    const sdkDist = path.join(rootDir, 'sdk', 'dist');
    if (!existsSync(sdkDist)) {
        logger.error('SDK dist not found. Build SDK first: pnpm --filter ./sdk build');
        process.exit(1);
    }

    const tscCandidates = [
        path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc'),
        path.join(rootDir, 'sdk', 'node_modules', 'typescript', 'bin', 'tsc'),
    ];
    const tscBin = tscCandidates.find(p => existsSync(p));
    if (!tscBin) {
        logger.error('TypeScript not found. Run "pnpm install" first.');
        process.exit(1);
    }

    const results = { passed: 0, failed: 0, errors: [] };

    const found = new Array(examples.length);
    let next = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let i = next++; i < examples.length; i = next++) {
            found[i] = await typeCheck(examples[i].dir, rootDir, tscBin);
        }
    }));

    // Reported in the order found, so two runs of one tree read the same.
    examples.forEach((example, i) => {
        const lines = found[i];
        if (lines === null) {
            logger.success(example.name);
            results.passed++;
            return;
        }
        logger.error(`${example.name}`);
        for (const line of lines.slice(0, 10)) {
            logger.error(`  ${line.trim()}`);
        }
        if (lines.length > 10) {
            logger.error(`  ... and ${lines.length - 10} more errors`);
        }
        results.failed++;
        results.errors.push({ name: example.name, errors: lines });
    });

    logger.step(`Results: ${results.passed} passed, ${results.failed} failed out of ${examples.length} examples`);

    if (results.failed > 0) {
        process.exitCode = 1;
    }

    return results;
}
