// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Structural guard for the SDK's embedded .esshader strings: every stage
// section must close with `#pragma end` (an unterminated section fails
// ShaderParser.parse at runtime — the sprite-filter shaders shipped broken
// this way once, lazily compiled and never exercised), and every material
// source must carry its `#pragma fragment wgsl` twin so it compiles on the
// WebGPU backend.
import { describe, expect, it, vi } from 'vitest';
import ts from 'typescript';

import { BUILTIN_SHADER_TEMPLATES } from '../src/render/builtinShaders';
import { withWgslTwin } from '../src/shaders/wgsl/twin';
import { transpileFragment } from '../src/shaders/wgsl/transpile';
import { ENGINE_SHADER_API } from '../src/shaders/wgsl/engineApi.generated';
import { Material } from '../src/render/material';
import { basicEffects } from '../src/postprocess/sources/basic';
import { lensEffects } from '../src/postprocess/lensEffects';
import { lightingEffects } from '../src/postprocess/sources/lighting';
import { atmosphereEffects } from '../src/postprocess/sources/atmosphere';
import { starfieldEffects } from '../src/postprocess/sources/starfield';
import { agxEffects } from '../src/postprocess/sources/agx';
import { fog2dEffects } from '../src/postprocess/sources/fog2d';
import { rain2dEffects } from '../src/postprocess/sources/rain2d';
import { gtaoPasses } from '../src/postprocess/gtao';
import { subsurfacePasses } from '../src/postprocess/subsurface';
import { localExposurePasses } from '../src/postprocess/localExposure';
import { voxelGIFallback } from '../src/postprocess/voxelGIFallback';

// The filter modules export functions, not their sources — read the sources
// from disk so the guard sees exactly what ships.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function embeddedEsshaders(file: string): string[] {
    const text = readFileSync(join(SRC, file), 'utf-8');
    const root = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    const sources: string[] = [];
    const collect = (node: ts.Node): void => {
        if (ts.isNoSubstitutionTemplateLiteral(node) && node.text.startsWith('#pragma shader ')) {
            sources.push(node.text);
        } else if (ts.isTemplateExpression(node) && node.head.text.startsWith('#pragma shader ')) {
            // Keep the outer template's static text; factories are checked again after interpolation.
            sources.push([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('${…}'));
        }
        ts.forEachChild(node, collect);
    };
    collect(root);
    return sources;
}

function sectionsBalance(source: string): boolean {
    let open = 0;
    for (const line of source.split('\n')) {
        const t = line.trim();
        if (/^#pragma (vertex|vertexoffset|fragment|properties|variant)\b/.test(t)) {
            if (open !== 0) return false;
            open = 1;
        } else if (t === '#pragma end') {
            if (open !== 1) return false;
            open = 0;
        }
    }
    return open === 0;
}

const CASES: Array<{ name: string; source: string }> = [
    ...BUILTIN_SHADER_TEMPLATES.map((t) => ({ name: `template:${t.id}`, source: t.source })),
    ...embeddedEsshaders('render/filters.ts').map((source, i) => ({ name: `filters.ts[${i}]`, source })),
    ...embeddedEsshaders('render/spriteFilter.ts').map((source, i) => ({ name: `spriteFilter.ts[${i}]`, source })),
    ...['basic', 'agx', 'atmosphere', 'lighting', 'rain2d', 'fog2d'].flatMap((group) => embeddedEsshaders(`postprocess/sources/${group}.ts`).map(
        (source, i) => ({ name: `postProcessEffects.ts[${group}:${i}]`, source }))),
    ...embeddedEsshaders('postprocess/effectStage.ts').map((source, i) => ({ name: `postProcessEffects.ts[stage:${i}]`, source })),
    ...embeddedEsshaders('camera/editorGridRenderer.ts').map(
        (source, i) => ({ name: `editorGridRenderer.ts[${i}]`, source })),
];

describe('embedded .esshader structure', () => {
    it('found the filter, effect and grid sources', () => {
        expect(CASES.filter((c) => c.name.startsWith('filters.ts')).length).toBe(1);
        expect(CASES.filter((c) => c.name.startsWith('spriteFilter.ts')).length).toBe(2);
        // The stage template is counted once. AgX and tonemapping also build on it.
        expect(CASES.filter((c) => c.name.startsWith('postProcessEffects.ts')).length).toBe(45);
        expect(CASES.filter((c) => c.name.startsWith('editorGridRenderer.ts')).length).toBe(1);
    });

    for (const { name, source } of CASES) {
        it(`${name}: every section closes with #pragma end`, () => {
            expect(sectionsBalance(source)).toBe(true);
        });

        // A fullscreen pass's source is assembled as its factory runs (its text here still has its interpolations): the passes
        // the factories compile are checked below.
        if (name.startsWith('postProcessEffects.ts')) continue;
        it(`${name}: carries a WGSL fragment twin with the fs_main entry point, its own or the one its GLSL is written as`, () => {
            const twinned = withWgslTwin(source);
            expect(twinned).toContain('#pragma fragment wgsl');
            const wgsl = twinned.slice(twinned.indexOf('#pragma fragment wgsl'));
            expect(wgsl).toContain('fn fs_main(');
        });

        // A shader that authors its own vertex stage (no canonical injection)
        // must also carry the WGSL vertex twin, or it cannot link on WebGPU.
        if (/^#pragma vertex\s*$/m.test(source)) {
            it(`${name}: authored vertex carries a WGSL twin with the vs_main entry point`, () => {
                expect(source).toContain('#pragma vertex wgsl');
                const wgsl = source.slice(source.indexOf('#pragma vertex wgsl'));
                expect(wgsl).toContain('fn vs_main(');
            });
        }
    }
});

describe('the fullscreen passes the effect groups compile', () => {
    // Written in GLSL alone, as a pass is: a device that draws through WebGPU is given its WGSL as it compiles. Every factory is
    // called with the compile caught, and each source it hands over must transpile.
    const sources = new Map<string, string>();
    const real = Material.compileShader;
    (Material as unknown as { compileShader: (s: string) => number }).compileShader = (s: string) => {
        sources.set(/#pragma shader "([^"]+)"/.exec(s)?.[1] ?? s, s);
        return 1;
    };
    const groups = [basicEffects, lensEffects, lightingEffects, atmosphereEffects, starfieldEffects, agxEffects, fog2dEffects, rain2dEffects, gtaoPasses, subsurfacePasses, localExposurePasses, voxelGIFallback];
    try {
        for (const group of groups) {
            for (const make of Object.values(group)) {
                if (typeof make !== 'function') continue;
                for (const args of [[], [true], [1], [2], [3], [4]]) {
                    try { (make as (...a: unknown[]) => unknown)(...args); } catch { /* a factory that needs a device or other arguments */ }
                }
            }
        }
    } finally {
        (Material as unknown as { compileShader: typeof real }).compileShader = real;
    }

    it('found them', () => expect(sources.size).toBeGreaterThan(60));
    it.each(['PP AgX', 'PP Tonemap'])('checks the assembled %s view transform', (name) => {
        expect(sources.has(name)).toBe(true);
    });
    it('uses ascending GLSL smoothstep edges in the sky and fog shaders', () => {
        for (const name of ['PP Sky Atmosphere', 'PP Sky Clouds', 'PP Sky Clouds Bake', 'PP Height Fog', 'PP Height Fog Volume']) {
            const source = sources.get(name);
            expect(source, name).toBeDefined();
            const ramps = [...source!.matchAll(/\bsmoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g)];
            expect(ramps.length, name).toBeGreaterThan(0);
            for (const [call, low, high] of ramps) expect(Number(low), `${name}: ${call}`).toBeLessThan(Number(high));
        }
    });
    for (const [name, source] of sources) {
        it(`${name}: transpiles${name.startsWith('Sky ') ? '' : ', and carries no WGSL of its own'}`, () => {
            expect(sectionsBalance(source), name).toBe(true);
            // A sky made with defineSkyEffect carries the WGSL its author wrote (Starfield is one): that is its API.
            if (!name.startsWith('Sky ')) expect(source).not.toMatch(/^#pragma fragment wgsl/m);
            const bare = source.replace(/^#pragma fragment wgsl[^\n]*\n[\s\S]*?^#pragma end[^\n]*\n?/gm, '');
            expect(transpileFragment(bare, ENGINE_SHADER_API)).toContain('fn fs_main(');
        });
    }
});

it.each(['ssao', 'gtao'] as const)('keeps full-resolution AO behind a branch in the %s composite', (algorithm) => {
    const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(1);
    try {
        lightingEffects.createSsaoComposite(algorithm);
        const wgsl = transpileFragment(compile.mock.calls[0]![0], ENGINE_SHADER_API);
        const main = wgsl.slice(wgsl.indexOf('fn es_main('));
        expect(main.match(/\bestimateAO\(/g)).toHaveLength(1);
        expect(main).toMatch(/if\s*\(wsum > 1e-5\)\s*\{[^{}]*\}\s*else\s*\{\s*ao = estimateAO\(/);
    } finally {
        compile.mockRestore();
    }
});

it.each(['standalone', 'source', 'apply'] as const)('checks the assembled light shafts %s shader', (pass) => {
    const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(1);
    try {
        lightingEffects.createLightShafts(pass);
        expect(compile).toHaveBeenCalledOnce();
        const source = compile.mock.calls[0]![0];
        expect(sectionsBalance(source)).toBe(true);
        expect(transpileFragment(source, ENGINE_SHADER_API)).toContain('fn fs_main(');
    } finally {
        compile.mockRestore();
    }
});

// The staleness contract behind cook-time + editor twin (re)generation: a
// generated twin stores a hash of the authored GLSL, so `needsTwin` is true when
// the twin is missing OR the GLSL changed under it (stale) — but not when only
// the generated twin body changed. This is what makes "GLSL is the single source,
// WGSL is a derivative" hold — the derivative provably tracks the source.
const gen = (await import('../../tools/gen-shader-twins.mjs')) as unknown as {
    needsTwin(s: string): boolean;
    sourceHash(s: string): string;
    deriveTwin(module: unknown, source: string, opts?: object): Promise<{ status: string; text?: string }>;
};
describe('gen-shader-twins needsTwin / sourceHash (staleness)', () => {
    const glsl = '#pragma shader "T"\n#pragma fragment\nvoid main() { }\n#pragma end\n';
    const twin = (hash: string | null) =>
        `${glsl}\n#pragma fragment wgsl full\n` +
        (hash ? `// source-hash: ${hash}\n` : '') +
        '@fragment fn fs_main() { }\n#pragma end\n';

    it('no twin → needs one', () => expect(gen.needsTwin(glsl)).toBe(true));
    it('fresh generated twin (matching hash) → up to date', () =>
        expect(gen.needsTwin(twin(gen.sourceHash(glsl)))).toBe(false));
    it('stale generated twin (wrong hash) → needs regen', () =>
        expect(gen.needsTwin(twin('deadbeefdeadbeef'))).toBe(true));
    it('generated twin with no stored hash → needs regen (legacy)', () =>
        expect(gen.needsTwin(twin(null))).toBe(true));
    it('hand-authored (non-full) twin → left alone', () =>
        expect(gen.needsTwin(`${glsl}\n#pragma fragment wgsl\n@fragment fn fs_main() { }\n#pragma end\n`)).toBe(false));
    // Switched shaders were skipped once, which left a material compiling on one
    // backend and not the other. The generator emits every combination now, so
    // one without a twin is missing one like any other shader.
    it('#pragma switch shader → wants a twin like any other', () =>
        expect(gen.needsTwin(`${glsl}#pragma switch FOO default(off)\n`)).toBe(true));
    it('editing only the twin body does not stale it; editing the GLSL does', () => {
        const fresh = twin(gen.sourceHash(glsl));
        expect(gen.needsTwin(fresh.replace('fs_main', 'fs_main_x'))).toBe(false);
        expect(gen.needsTwin(fresh.replace('void main() { }', 'void main() { discard; }'))).toBe(true);
    });
});

describe('gen-shader-twins deriveTwin (reads and writes no file)', () => {
    const glsl = '#pragma shader "T"\n#pragma fragment\nvoid main() { }\n#pragma end\n';
    it('a hand-authored twin is left as it is, without touching the engine', async () => {
        const authored = `${glsl}\n#pragma fragment wgsl\n@fragment fn fs_main() { }\n#pragma end\n`;
        expect(await gen.deriveTwin(null, authored)).toEqual({ status: 'has-twin' });
    });
});
