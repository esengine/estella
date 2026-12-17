// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    glOnlyShaders.ts
 * @brief   A package that never draws through WebGPU ships its shaders without their WGSL.
 *
 * The `#pragma <stage> wgsl` ... `#pragma end` sections are about a fifth of the SDK's shader text. This works on the
 * built JavaScript's text: a section is cut only when no backtick lies between its ends, so both ends sit in the same
 * template literal and the cut removes that template's text and any `${...}` in it whole. Helpers only a cut section
 * used are then dropped by the bundler as unused.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isInsideRoot } from '../fs/pathSandbox';
import type { Plugin } from 'esbuild';

const SECTION_START = /^[ \t]*#pragma (?:vertex|fragment|compute|vertexoffset) wgsl\b[^\n]*\n/gm;
const SECTION_END = /^[ \t]*#pragma end\b[^\n]*(?:\n|$)/m;

/** `code` without the WGSL sections of its shaders, and how many characters went. */
export function dropWgslSections(code: string): { code: string; removed: number; sections: number } {
    if (!code.includes(' wgsl')) return { code, removed: 0, sections: 0 };
    let out = '';
    let from = 0;
    let sections = 0;
    SECTION_START.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SECTION_START.exec(code))) {
        const start = m.index;
        const rest = code.slice(start + m[0].length);
        const end = SECTION_END.exec(rest);
        if (!end) break;
        const stop = start + m[0].length + end.index + end[0].length;
        const cut = code.slice(start, stop);
        if (cut.includes('`')) { SECTION_START.lastIndex = start + m[0].length; continue; }
        out += code.slice(from, start);
        from = stop;
        sections++;
        SECTION_START.lastIndex = stop;
    }
    if (sections === 0) return { code, removed: 0, sections: 0 };
    out += code.slice(from);
    return { code: out, removed: code.length - out.length, sections };
}

/** Whether a package draws only through WebGL: a mini-game and a playable always, a web build unless it asked for WebGPU. */
export function drawsOnlyThroughGL(target: 'web' | 'minigame' | 'playable', renderBackend?: string): boolean {
    return target !== 'web' || renderBackend !== 'webgpu';
}

/** The SDK's own modules, under `sdkDir`, load without their WGSL sections. */
export function glOnlyShadersPlugin(sdkDir: string, stats?: { removed: number; sections: number }): Plugin {
    const root = path.resolve(sdkDir);
    return {
        name: 'estella-gl-only-shaders',
        setup(build) {
            build.onLoad({ filter: /\.m?js$/ }, async (args) => {
                const file = path.resolve(args.path);
                if (!isInsideRoot(root, file)) return undefined;
                const r = dropWgslSections(await readFile(file, 'utf8'));
                if (r.sections === 0) return undefined;
                if (stats) { stats.removed += r.removed; stats.sections += r.sections; }
                return { contents: r.code, loader: 'js', resolveDir: path.dirname(file) };
            });
        },
    };
}
