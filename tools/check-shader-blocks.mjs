// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  check-shader-blocks.mjs — the engine's uniform blocks and lighting
 *        helpers say the same thing in all three languages they are written in.
 *
 * A block like LightConstants exists three times: the C++ struct that fills it,
 * the GLSL declaration injected into a shader, and the WGSL twin injected into
 * the other backend's. They are laid out by OFFSET, so a field added to two of
 * them and forgotten in the third is not an error anywhere — every later field
 * is simply read from the wrong bytes, on one backend, and the picture is
 * merely wrong. The lighting helpers around them are written twice for the same
 * reason, and have already drifted in ways only a pixel told anyone about (an
 * RGBM decode missing one multiply; a texture one twin never declared).
 *
 * This holds the shapes together — field order, array lengths, the set of
 * helpers and how many arguments each takes. It cannot prove two expressions
 * compute the same thing; it does catch every drift that is a missing or
 * misplaced NAME, which is what the ones found so far have been.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/repo.mjs';
import { sceneDepthShaderSource } from './lib/sceneDepthShaderSource.mjs';
import { shaderParserSource } from './lib/engineSources.mjs';

const PARSER = path.join('src', 'esengine', 'resource', 'ShaderParser.cpp');

/** Blocks that exist in all three languages, and the C++ header that owns each. */
const BLOCKS = {
    FrameConstants: 'src/esengine/renderer/frame/FrameConstants.hpp',
    TimeConstants: 'src/esengine/renderer/frame/FrameConstants.hpp',
    LightConstants: 'src/esengine/renderer/store/LightConstants.hpp',
    PlanarConstants: 'src/esengine/renderer/store/PlanarConstants.hpp',
};

const parser = shaderParserSource();

/**
 * The headers this compares. Everything else in the parser is a fragment for one
 * shader rather than a face both backends present, and pulling those in would
 * ask a vertex entry point to have a GLSL twin.
 */
const HEADERS = ['kColorHelpers', 'kFrameHeader', 'kTimeHeader', 'kLightConstants', 'kLitHeader', 'kLightmapHeader'];

/** Headers whose GLSL face carries a suffix too: the light block is injected on its own, ahead of kLitHeader. */
const GLSL_NAMES = { kLightConstants: 'kLightConstantsGLSL' };

/**
 * One header's text as the shader receives it: raw strings taken whole,
 * concatenated literals unescaped, so both spellings read the same way.
 */
function headerText(symbol) {
    const at = parser.indexOf(`${symbol} =`);
    if (at < 0) return '';
    const raw = /^\s*R"\(([\s\S]*?)\)";/.exec(parser.slice(at + symbol.length + 2));
    if (raw) return raw[1];

    // Where the DEFINITION ends, not where the first `;` is: these headers are
    // shader source, and half their lines end in one inside a string literal.
    let i = at;
    const out = [];
    while (i < parser.length) {
        const c = parser[i];
        if (c === ';') break;
        if (c === '/' && parser[i + 1] === '/') { i = parser.indexOf('\n', i) + 1 || parser.length; continue; }
        if (c === '"') {
            let j = i + 1;
            let literal = '';
            while (j < parser.length && parser[j] !== '"') {
                if (parser[j] === '\\') { literal += parser[j] + parser[j + 1]; j += 2; continue; }
                literal += parser[j]; j++;
            }
            out.push(literal.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
            i = j + 1;
            continue;
        }
        i++;
    }
    return out.join('');
}

const glslText = HEADERS.map((h) => headerText(GLSL_NAMES[h] ?? h)).join('\n');
const wgslText = [...HEADERS.map((h) => headerText(`${h}WGSL`)), sceneDepthShaderSource()].join('\n');
const text = `${glslText}\n${wgslText}`;
/**
 * Names that differ on purpose, and why. Each entry is one field the languages
 * spell differently; the POSITION is still compared, so a field added to one
 * side and not the other is still caught. Keep this list short — an entry is a
 * disagreement someone decided to keep, not permission to add more.
 */
const ALIASES = {
    // The block holds view * projection; the shaders have called it u_projection
    // since before there was a view, and `.esshader` is a format users write.
    'FrameConstants.viewProjection': 'projection',
    'FrameConstants.range': 'sceneDistanceFogRange',
    'FrameConstants.color': 'sceneDistanceFogColor',
    'FrameConstants.rasterRect': 'sceneDistanceFogRect',
    'PlanarConstants.projection': 'planarProjection',
    'PlanarConstants.params': 'planarParams',
};

/**
 * Helpers whose signatures cannot match, and why. A WGSL texture and its sampler
 * are separate arguments; GLSL has one combined sampler. Nothing can close this.
 */
const SIGNATURE_GAPS = {
    sampleNormal: 'WGSL takes the texture and its sampler apart; GLSL has one combined type',
    sampleNormalGrad: 'WGSL takes the texture and its sampler apart; GLSL has one combined type',
    shadeLight: 'WGSL returns the light, gloss and extra light it adds (a struct); GLSL accumulates them in three inout arguments',
    shadeLight2D: 'WGSL returns the light it adds; GLSL accumulates it in an inout argument, as shadeLight does',
};

/** Helpers only GLSL has, and why the WGSL twin does without. */
const GLSL_ONLY = {
    tentWeight: 'ANGLE compiles a computed vector index into an emulated lookup on D3D; WGSL indexes the vector directly',
    // lighting: mobile (ES_LIGHT_MOBILE) is WebGL and OpenGL ES only so far; the WGSL backend draws it as Direct.
    mobileSunShadow: 'lighting: mobile is GLSL only (ES_LIGHT_MOBILE); the WGSL backend draws that level as Direct',
    mobileEnvRadiance: 'lighting: mobile is GLSL only (ES_LIGHT_MOBILE); the WGSL backend draws that level as Direct',
    mobileEnvIrradiance: 'lighting: mobile is GLSL only (ES_LIGHT_MOBILE); the WGSL backend draws that level as Direct',
};

/** A field name as the comparison sees it: the `u_` a shader adds is not part of it. */
const bare = (name) => name.replace(/^u_/, '');

/** GLSL: `layout(std140) uniform Name { highp vec4 u_a; Light u_b[16]; };` */
function glslBlock(name) {
    const m = new RegExp(`layout\\(std140\\)\\s+uniform\\s+${name}\\s*\\{([^}]*)\\}`, 'm').exec(text);
    if (!m) return null;
    // Declarations may share their type, e.g. highp vec4 u_waterRect, u_waterDepth, u_waterSun;
    const body = m[1].replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
    return [...body.matchAll(/(\w+)\s*(?:\[(\d+)\])?\s*[,;]/g)]
        .map((f) => `${bare(f[1])}${f[2] ? `[${f[2]}]` : ''}`);
}

/**
 * Commas BETWEEN things, which the ones inside `array<T, N>` are not. One rule
 * for the two readers that need it: a struct's fields, and a function's
 * arguments — where counting an array's length as an argument makes the same
 * helper look like it takes one more on WGSL than it does on GLSL.
 */
const BETWEEN = /,(?![^<]*>)/;

/** WGSL: `struct Name { a : vec4f, b : array<T, 16> };` */
function wgslBlock(name) {
    const m = new RegExp(`struct\\s+${name}\\s*\\{([^}]*)\\}`, 'm').exec(text);
    if (!m) return null;
    return m[1].split(BETWEEN).map((f) => f.trim()).filter(Boolean).map((f) => {
        const [, name, type] = /^(\w+)\s*:\s*([\s\S]+)$/.exec(f) ?? [];
        if (!name) return '';
        const count = /array\s*<[^,>]+,\s*(\d+)\s*>/.exec(type);
        return `${bare(name)}${count ? `[${count[1]}]` : ''}`;
    }).filter(Boolean);
}

/** C++ fields in layout order, including the contiguous per-frame prefix of TimeConstants. */
function cppBlock(name, file) {
    const source = readFileSync(path.join(ROOT, file), 'utf8');
    const m = new RegExp(`struct\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\};`, 'm').exec(source);
    if (!m) return null;
    const body = m[1].replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    return [...body.matchAll(/^\s*([\w:]+)(?:<[^,>]+,\s*([^>]+)>)?\s+(\w+)\s*(?:\[([^\]]+)\])?\s*(?:\{[^}]*\}|=[^;]+)?\s*;/gm)]
        .flatMap(([, type, templateLength, field, nativeLength]) => {
            if (type === 'FrameTimeValues' || type === 'SceneDistanceFog') return cppBlock(type, file) ?? [field];
            const length = templateLength ?? nativeLength;
            return [`${bare(field)}${length ? `[${length}]` : ''}`];
        });
}

/** `MAX_LIGHTS` and friends, so a C++ array length compares as a number. */
function constants() {
    const out = new Map();
    // The tile grid's size is TiledLights.hpp's, which the lighting block's array bounds are written in.
    for (const file of new Set([...Object.values(BLOCKS), 'src/esengine/renderer/store/TiledLights.hpp',
        'src/esengine/renderer/store/ShadowFilterOffsets.hpp'])) {
        const source = readFileSync(path.join(ROOT, file), 'utf8');
        for (const [, k, v] of source.matchAll(/constexpr\s+\w+\s+(\w+)\s*=\s*(\d+)/g)) {
            out.set(k, v);
        }
        for (const [, size, name] of source.matchAll(/constexpr\s+std::array<[^,>]+,\s*(\d+)>\s+(\w+)/g)) {
            out.set(`${name}.size()`, size);
        }
    }
    return out;
}

const CONSTS = constants();
/**
 * A C++ array length as a NUMBER: `[MAX_LIGHTS]`, and the products a block writes
 * when one constant bounds two of something — `[2 * MAX_REFLECTION_PROBES]` is a
 * box per column, low corner and high. Left unresolved the comparison would fail
 * on the spelling and say nothing about the length, which is what it is here for.
 */
const resolve = (field) => field.replace(/\[([^\]]+)\]/, (m, expr) => {
    const parts = expr.split('*').map((t) => t.trim());
    let product = 1;
    for (const part of parts) {
        const value = /^\d+$/.test(part) ? Number(part)
            : CONSTS.has(part) ? Number(CONSTS.get(part)) : NaN;
        if (!Number.isFinite(value)) return m;
        product *= value;
    }
    return `[${product}]`;
});

const problems = [];
let checked = 0;

for (const [name, file] of Object.entries(BLOCKS)) {
    const sides = {
        [`${PARSER} (GLSL)`]: glslBlock(name),
        [`${PARSER} (WGSL)`]: wgslBlock(name),
        [file]: cppBlock(name, file)?.map(resolve)
            .map((f) => ALIASES[`${name}.${f.replace(/\[.*/, '')}`]
                ? f.replace(/^[^[]+/, ALIASES[`${name}.${f.replace(/\[.*/, '')}`]) : f),
    };
    const missing = Object.entries(sides).filter(([, v]) => !v || v.length === 0);
    if (missing.length > 0) {
        for (const [where] of missing) problems.push(`${name}: not found in ${where}`);
        continue;
    }
    const [reference, ...rest] = Object.entries(sides);
    for (const [where, fields] of rest) {
        if (fields.join(' ') !== reference[1].join(' ')) {
            problems.push(`${name} differs between ${reference[0]} and ${where}:`
                + `\n      ${reference[1].join(', ')}`
                + `\n      ${fields.join(', ')}`);
        }
    }
    checked += reference[1].length;
}

/**
 * GLSL `highp vec3 name(args)` / WGSL `fn name(args) -> t` → name → the argument
 * count of EVERY definition, since several helpers are defined once per feature
 * branch. Keeping only the last would hide a branch that drifted, and a branch
 * present on one backend and not the other.
 */
function helpers(pattern) {
    const out = new Map();
    for (const m of text.matchAll(pattern)) {
        const args = m[2].trim();
        const counts = out.get(m[1]) ?? [];
        counts.push(args === '' ? 0 : args.split(BETWEEN).length);
        out.set(m[1], counts.sort());
    }
    return out;
}

const glslFns = helpers(/^\s*(?:highp\s+)?(?:void|bool|vec[234]|float|mat[234]|SurfaceExt)\s+(\w+)\s*\(([^)]*)\)\s*\{/gm);
const wgslFns = helpers(/\bfn\s+(\w+)\s*\(([^)]*)\)\s*->/g);

const shape = (counts) => counts.length === 1 ? `${counts[0]} argument(s)`
    : `${counts.length} definitions taking ${counts.join('/')} argument(s)`;

for (const [name, args] of glslFns) {
    if (!wgslFns.has(name) && GLSL_ONLY[name]) continue;
    if (!wgslFns.has(name)) problems.push(`the helper ${name}() is GLSL-only — the WGSL twin has none`);
    else if (wgslFns.get(name).join() !== args.join() && !SIGNATURE_GAPS[name]) {
        problems.push(`${name}(): ${shape(args)} in GLSL, ${shape(wgslFns.get(name))} in WGSL`);
    }
    checked++;
}
for (const name of wgslFns.keys()) {
    if (!glslFns.has(name)) problems.push(`the helper ${name}() is WGSL-only — the GLSL twin has none`);
}

/**
 * ANGLE on D3D11 compiles a block whose only member is an array of fifty or more into a
 * StructuredBuffer, placed after the stage's texture registers. These headers are the
 * fragment stage's, where a lit material already uses all sixteen: the register is out
 * of range and Chrome's GPU process aborts on the first draw.
 */
const ANGLE_STRUCTURED_BUFFER_MIN = 50;
for (const [, name, body] of glslText.matchAll(/layout\(std140\)\s+uniform\s+(\w+)\s*\{([^}]*)\}/g)) {
    const fields = body.split(';').map((f) => f.trim()).filter(Boolean);
    const array = fields.length === 1 ? /\[([^\]]+)\]$/.exec(fields[0]) : null;
    const length = array ? Number(resolve(`[${array[1]}]`).slice(1, -1)) : 0;
    if (length >= ANGLE_STRUCTURED_BUFFER_MIN) {
        problems.push(`${name}: its only member is an array of ${length}, which ANGLE turns into a`
            + ' StructuredBuffer on D3D11 — give the block a second member (see PROBE_BLOCK_BYTES)');
    }
}

if (problems.length > 0) {
    console.error('check-shader-blocks: the injected shader headers disagree:');
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
}

const declared = Object.keys(ALIASES).length + Object.keys(SIGNATURE_GAPS).length;
console.log(`check-shader-blocks: ${Object.keys(BLOCKS).length} uniform block(s) and`
    + ` ${glslFns.size} lighting helper(s) agree across C++, GLSL and WGSL`
    + ` (${checked} name(s), ${declared} declared difference(s))`);
