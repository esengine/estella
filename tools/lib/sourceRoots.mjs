// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  sourceRoots.mjs — listing tracked sources across submodule boundaries.
 *
 * The editor and the compiler core are submodules: their files are not in this
 * repo's index, so a plain `git ls-files desktop/src` answers with nothing at all. A gate that scans it
 * would then quietly judge a smaller corpus and still print green — the failure
 * mode this exists to refuse. Ask the submodule's own index, and say when there
 * is none to ask.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './repo.mjs';

const EDITOR = 'desktop';

/** Whether an editor checkout is present at all. */
export function hasEditor() {
    return existsSync(path.join(ROOT, EDITOR, 'package.json'));
}

// A hook exports GIT_DIR, and it beats `cwd`: asking the submodule about itself
// then answers out of the OUTER repo's index, which lists none of its files —
// the failure this file refuses, arriving through the environment.
const GIT_ENV = { ...process.env };
delete GIT_ENV.GIT_DIR;
delete GIT_ENV.GIT_WORK_TREE;
delete GIT_ENV.GIT_INDEX_FILE;
delete GIT_ENV.GIT_COMMON_DIR;

function ls(cwd, args) {
    if (!args.length) return [];
    const tracked = execFileSync('git', ['ls-files', ...args], { cwd, encoding: 'utf8', env: GIT_ENV })
        .split('\n').filter(Boolean);
    // The index still lists a file deleted from the working tree until the
    // deletion is staged, and every caller goes on to READ what it is handed —
    // so a gate run mid-edit died on ENOENT instead of reporting a finding.
    return tracked.filter((rel) => existsSync(path.join(cwd, rel)));
}

/** Our own submodules, whose files a scan of this repo is entitled to read. */
const COMPILER_CORE = 'compiler/core';
const SUBMODULES = [EDITOR, COMPILER_CORE];

const under = (root, sub) => root === sub || root.startsWith(`${sub}/`);

/**
 * Tracked files under `roots` (repo-relative), reading a submodule's own index
 * for anything under `desktop/` or `compiler/core/`. Returns `{ files, missing }`
 * — `missing` names the roots that had no checkout, for the caller to report
 * rather than swallow.
 */
export function listTrackedSources(roots) {
    const inSub = (r) => SUBMODULES.find((sub) => under(r, sub));
    const files = ls(ROOT, roots.filter((r) => !inSub(r)));
    const missing = [];
    for (const sub of SUBMODULES) {
        const subRoots = roots.filter((r) => inSub(r) === sub);
        if (!subRoots.length) continue;
        if (!existsSync(path.join(ROOT, sub, 'package.json'))) { missing.push(...subRoots); continue; }
        const inner = subRoots.map((r) => (r === sub ? '.' : r.slice(sub.length + 1)));
        const subFiles = ls(path.join(ROOT, sub), inner);
        // A checkout that lists nothing is not an empty submodule, it is one
        // nobody asked properly. Reported as missing so the caller says so out
        // loud rather than judging what is left.
        if (!subFiles.length) { missing.push(...subRoots); continue; }
        for (const rel of subFiles) files.push(`${sub}/${rel}`);
    }
    return { files, missing };
}

export { ROOT, EDITOR, COMPILER_CORE };
