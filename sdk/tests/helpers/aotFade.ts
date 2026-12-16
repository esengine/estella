// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aotFade.ts
 * @brief   One compiled system, in the shape the compiler emits it.
 *
 * @details `Fade` is the smallest thing that exercises the whole path: an
 *          all-scalar script component, so its rows live in the pool a module
 *          can address, and a body that only reads and writes them. Shared so
 *          the runner-level gate and the App-level one run the same artifact.
 */
import { existsSync, mkdtempSync, mkdirSync, renameSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CFLAGS, WASM_LINK_FLAGS } from '../../../compiler/src/index';
import { engineAbiDigest, projectShapeDigest } from '../../src/ecs/aot/abiDigest';
import { resourceMethodBit } from '../../src/ecs/resourceShapes';
import type { AotManifest } from '../../src/ecs/aot/AotSystems';
import { setPlatform } from '../../src/platform/base';
import type { PlatformAdapter, WasmInstantiateResult } from '../../src/platform/types';

/** `Fade`: alpha -= step, addressed the way the ABI lays a call out. */
export const FADE_C = `#include <stdint.h>
#include <string.h>
typedef uint32_t es_addr_t;
#define ES_PTR(a) ((unsigned char *)(a))
typedef struct { es_addr_t rows, count; } EsQueryRows;
typedef struct { es_addr_t queries, resources, cmdBuf, cmdCap, cmdCount, events; } EsSysCtx;
static double ld(const unsigned char *p) { double v; memcpy(&v, p, 8); return v; }
static void st(unsigned char *p, double v) { memcpy(p, &v, 8); }

void es_sys_Fade(es_addr_t ctx) {
    const EsSysCtx *c = (const EsSysCtx *)ES_PTR(ctx);
    const EsQueryRows *q = (const EsQueryRows *)ES_PTR(c->queries);
    const es_addr_t *rows = (const es_addr_t *)ES_PTR(q[0].rows);
    for (es_addr_t i = 0; i < q[0].count; ++i) {
        unsigned char *f = ES_PTR(rows[i * 2u + 1u]);
        st(f, ld(f) - ld(f + 8));           /* alpha -= step */
    }
}
`;

/**
 * The same system, writing a value the author's closure cannot produce. A
 * differential proves a twin computes the right thing; it cannot prove the
 * twin RAN, because an interpreter that ran instead agrees with it. This can:
 * see the sentinel and dispatch happened.
 */
export const FADE_PROBE_C = FADE_C.replace(
    'st(f, ld(f) - ld(f + 8));           /* alpha -= step */',
    'st(f, -1.0);                        /* only a twin writes this */');

/** What the probe writes. No closure here produces a negative alpha. */
export const FADE_PROBE_ALPHA = -1;

export const FADE_FIELDS = ['alpha', 'step'];

/**
 * How the emitted C is compiled here: the BUILD's flags, plus a test's warnings.
 *
 * Four copies of this list had drifted from `CFLAGS`, all four missing
 * `-fexcess-precision=standard`: a differential that compiles the C differently
 * from a shipped project is a differential about another binary.
 */
const TEST_CFLAGS: readonly string[] = [...CFLAGS, '-Wall', '-Wextra'];

/** A built module and where it landed, for a host that takes only a path. */
export interface AotModuleFile {
    bytes: Uint8Array;
    path: string;
}

/**
 * Compile one C source into a side module. `headers` are written beside it, for
 * a source the compiler emitted with `#include`s of its own.
 */
export function buildAotModuleFile(
    emcc: string,
    source: string,
    symbols: string | readonly string[],
    headers: Readonly<Record<string, string>> = {},
): AotModuleFile {
    // The same source, flags and compiler make the same module: a compile costs seconds, and the AOT suites ask for the same
    // few modules hundreds of times across their files. ESTELLA_AOT_TEST_CACHE=0 compiles every time.
    const cached = process.env.ESTELLA_AOT_TEST_CACHE === '0' ? null : cachedModulePath(emcc, source, symbols, headers);
    if (cached && existsSync(cached)) return { bytes: readFileSync(cached), path: cached };
    const made = compileAotModule(emcc, source, symbols, headers);
    if (!cached) return made;
    // Written beside and renamed into place: suites in other workers may be asking for the same module at once.
    const staging = `${cached}.${process.pid}.tmp`;
    writeFileSync(staging, made.bytes);
    try { renameSync(staging, cached); } catch { /* another worker put the same bytes there first */ }
    return { bytes: made.bytes, path: existsSync(cached) ? cached : made.path };
}

/** Where a module built from these inputs is kept between runs. */
function cachedModulePath(emcc: string, source: string, symbols: string | readonly string[],
    headers: Readonly<Record<string, string>>): string {
    let compiler = emcc;
    try { compiler += `@${statSync(emcc).mtimeMs}`; } catch { /* a name on PATH: the flags and sources still key it */ }
    const key = createHash('sha256').update(JSON.stringify([compiler, TEST_CFLAGS, WASM_LINK_FLAGS, symbols, source,
        Object.entries(headers).sort(([a], [b]) => a.localeCompare(b))])).digest('hex').slice(0, 32);
    const dir = path.join(tmpdir(), 'estella-aot-test-cache');
    mkdirSync(dir, { recursive: true });
    return path.join(dir, `${key}.wasm`);
}

function compileAotModule(
    emcc: string,
    source: string,
    symbols: string | readonly string[],
    headers: Readonly<Record<string, string>>,
): AotModuleFile {
    const dir = mkdtempSync(path.join(tmpdir(), 'estella-aot-'));
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(headers)) writeFileSync(path.join(dir, name), text);
    writeFileSync(path.join(dir, 'sys.c'), source);
    const out = path.join(dir, 'sys.wasm');
    const exported = (typeof symbols === 'string' ? [symbols] : symbols).map((s) => `_${s}`);
    const built = spawnSync(emcc, [
        ...TEST_CFLAGS,
        ...WASM_LINK_FLAGS, `-sEXPORTED_FUNCTIONS=${exported.join(',')}`,
        '-o', out, path.join(dir, 'sys.c'),
    ], { encoding: 'utf8', cwd: dir, shell: process.platform === 'win32' });
    if (built.status !== 0) throw new Error(`emcc failed:\n${built.stderr}`);
    return { bytes: readFileSync(out), path: out };
}

export function buildAotModule(
    emcc: string,
    source: string,
    symbols: string | readonly string[],
    headers: Readonly<Record<string, string>> = {},
): Uint8Array {
    return buildAotModuleFile(emcc, source, symbols, headers).bytes;
}

export function buildFadeModule(emcc: string, source: string = FADE_C): Uint8Array {
    return buildAotModule(emcc, source, 'es_sys_Fade');
}

/**
 * A system that writes a RESOURCE: `Time.scale = 2`. Time is the resource with
 * a layout, and `scale` is slot 6 of it — the order in `resourceShapes.ts` IS
 * the layout, which is why both sides read that one file.
 */
export const TIME_SCALE_C = `#include <stdint.h>
#include <string.h>
typedef uint32_t es_addr_t;
#define ES_PTR(a) ((unsigned char *)(a))
typedef struct { es_addr_t queries, resources, cmdBuf, cmdCap, cmdCount, events; } EsSysCtx;
static void st(unsigned char *p, double v) { memcpy(p, &v, 8); }

void es_sys_Speed(es_addr_t ctx) {
    const EsSysCtx *c = (const EsSysCtx *)ES_PTR(ctx);
    const es_addr_t *res = (const es_addr_t *)ES_PTR(c->resources);
    st(ES_PTR(res[0]) + 6u * 8u, 2.0);      /* Time.scale = 2 */
}
`;

/**
 * A system that asks a SERVICE: `alpha = input.isKeyDown('KeyW') ? 1 : 0`. The
 * bit offsets come from the shared layout rather than being written down here,
 * because a third opinion about where the bit is would pass while the runtime
 * and the compiler disagreed.
 */
export function keyProbeC(): string {
    const at = resourceMethodBit('Input', 'isKeyDown', 'KeyW');
    if (!at) throw new Error('Input.isKeyDown(KeyW) is not a declared service question');
    return `#include <stdint.h>
#include <string.h>
typedef uint32_t es_addr_t;
#define ES_PTR(a) ((unsigned char *)(a))
typedef struct { es_addr_t rows, count; } EsQueryRows;
typedef struct { es_addr_t queries, resources, cmdBuf, cmdCap, cmdCount, events; } EsSysCtx;
static void st(unsigned char *p, double v) { memcpy(p, &v, 8); }

void es_sys_KeyProbe(es_addr_t ctx) {
    const EsSysCtx *c = (const EsSysCtx *)ES_PTR(ctx);
    const EsQueryRows *q = (const EsQueryRows *)ES_PTR(c->queries);
    const es_addr_t *rows = (const es_addr_t *)ES_PTR(q[0].rows);
    const es_addr_t *res = (const es_addr_t *)ES_PTR(c->resources);
    const int down = (ES_PTR(res[0])[${at.offset}u] >> ${at.bit}u) & 1u;
    for (es_addr_t i = 0; i < q[0].count; ++i) {
        st(ES_PTR(rows[i * 2u + 1u]), down ? 1.0 : 0.0);
    }
}
`;
}

/**
 * The same fade, but the query also filters on a TAG. A tag has no bytes, so
 * its row slot carries a filler the code never reads — and a host that treated
 * a missing address as a missing row would drop every row instead.
 */
export const FADE_TAGGED_C = FADE_C
    .replace('void es_sys_Fade', 'void es_sys_FadeTagged')
    .replace('rows[i * 2u + 1u]', 'rows[i * 3u + 1u]');

export function fadeTaggedManifest(): AotManifest {
    return {
        engineAbi: engineAbiDigest(4),
        projectShapes: projectShapeDigest([{ name: 'Fade', fields: FADE_FIELDS }, { name: 'Lit', fields: [] }]),
        systems: [{
            name: 'FadeTagged', symbol: 'es_sys_FadeTagged',
            queries: [[{ comp: 'Fade', mut: true }, { comp: 'Lit', mut: false }]], resources: [],
        }],
    };
}

/**
 * Two halves of one loop: `Absorb` reads a `Hit` payload and writes what it saw
 * onto every Fade; `Emit` sends one `Hit` per Fade. Together they say whether a
 * payload survives the round trip through memory in both directions.
 */
export const EVENT_C = `#include <stdint.h>
#include <string.h>
typedef uint32_t es_addr_t;
#define ES_PTR(a) ((unsigned char *)(a))
typedef struct { es_addr_t rows, count; } EsQueryRows;
typedef struct { es_addr_t buf, cap, count; } EsEventOut;
typedef struct { es_addr_t queries, resources, cmdBuf, cmdCap, cmdCount, events; } EsSysCtx;
static double ld(const unsigned char *p) { double v; memcpy(&v, p, 8); return v; }
static void st(unsigned char *p, double v) { memcpy(p, &v, 8); }

/* [EventReader(Hit), Query(Mut(Fade))] */
void es_sys_Absorb(es_addr_t ctx) {
    const EsSysCtx *c = (const EsSysCtx *)ES_PTR(ctx);
    const EsQueryRows *q = (const EsQueryRows *)ES_PTR(c->queries);
    const es_addr_t *hits = (const es_addr_t *)ES_PTR(q[0].rows);
    double total = 0.0;
    for (es_addr_t i = 0; i < q[0].count; ++i) total += ld(ES_PTR(hits[i * 2u + 1u]));
    const es_addr_t *fades = (const es_addr_t *)ES_PTR(q[1].rows);
    for (es_addr_t j = 0; j < q[1].count; ++j) st(ES_PTR(fades[j * 2u + 1u]), total);
}

/* [Query(Fade), EventWriter(Hit)] — one payload per row, writer slot 0 */
void es_sys_Emit(es_addr_t ctx) {
    const EsSysCtx *c = (const EsSysCtx *)ES_PTR(ctx);
    const EsQueryRows *q = (const EsQueryRows *)ES_PTR(c->queries);
    const es_addr_t *fades = (const es_addr_t *)ES_PTR(q[0].rows);
    const EsEventOut *ev = (const EsEventOut *)ES_PTR(c->events);
    double *buf = (double *)ES_PTR(ev->buf);
    uint32_t *at = (uint32_t *)ES_PTR(ev->count);
    uint32_t n = *at;
    for (es_addr_t j = 0; j < q[0].count; ++j) {
        if (n + 2u > (uint32_t)ev->cap) break;
        buf[n] = 0.0;                                   /* writer slot */
        buf[n + 1u] = ld(ES_PTR(fades[j * 2u + 1u]));   /* amount = alpha */
        n += 2u;
    }
    *at = n;
}
`;

/**
 * A system over a resource the PROJECT declared: `score.value += 1`. Nothing in
 * the engine knows this resource's layout — the build derived it from the
 * declaration and put it in the manifest, which is the point of the fixture.
 */
export const USER_RES_C = `#include <stdint.h>
#include <string.h>
typedef uint32_t es_addr_t;
#define ES_PTR(a) ((unsigned char *)(a))
typedef struct { es_addr_t queries, resources, cmdBuf, cmdCap, cmdCount, events; } EsSysCtx;
static double ld(const unsigned char *p) { double v; memcpy(&v, p, 8); return v; }
static void st(unsigned char *p, double v) { memcpy(p, &v, 8); }

void es_sys_Tally(es_addr_t ctx) {
    const EsSysCtx *c = (const EsSysCtx *)ES_PTR(ctx);
    const es_addr_t *res = (const es_addr_t *)ES_PTR(c->resources);
    unsigned char *score = ES_PTR(res[0]);
    st(score + 8u, ld(score + 8u) + ld(score));   /* total += step, slot 1 += slot 0 */
}
`;

/** What a build writes for it: the field ORDER is the layout, and it travels. */
export function userResManifest(fields: readonly string[]): AotManifest {
    return {
        engineAbi: engineAbiDigest(4),
        projectShapes: projectShapeDigest([{ name: 'Score', fields: [...fields] }]),
        systems: [{
            name: 'Tally', symbol: 'es_sys_Tally', queries: [],
            resources: [{ name: 'Score', mut: true, fields: [...fields] }],
        }],
    };
}

/** The manifest for whichever half is being run. */
export function eventManifest(which: 'Absorb' | 'Emit'): AotManifest {
    // The payload is a project shape too: the compiled code baked its field
    // order in, and this side reads the same order off what `defineEvent` was
    // given. The two events differ, so the digests do.
    const shapesFor = (event: string) => projectShapeDigest([
        { name: 'Fade', fields: FADE_FIELDS },
        { name: event, fields: ['amount'] },
    ]);
    return which === 'Absorb'
        ? {
            engineAbi: engineAbiDigest(4), projectShapes: shapesFor('Hit'),
            systems: [{
                name: 'Absorb', symbol: 'es_sys_Absorb', resources: [],
                queries: [[{ comp: 'Hit', mut: false }], [{ comp: 'Fade', mut: true }]],
                readers: [{ slot: 0, event: 'Hit', fields: ['amount'] }],
            }],
        }
        : {
            engineAbi: engineAbiDigest(4), projectShapes: shapesFor('Sent'),
            systems: [{
                name: 'Emit', symbol: 'es_sys_Emit', resources: [],
                queries: [[{ comp: 'Fade', mut: false }]],
                writers: [{ slot: 0, event: 'Sent', fields: ['amount'] }],
            }],
        };
}

/** What a build writes for the probe above. */
export function keyProbeManifest(): AotManifest {
    return {
        engineAbi: engineAbiDigest(4),
        projectShapes: projectShapeDigest([{ name: 'Fade', fields: FADE_FIELDS }]),
        systems: [{
            name: 'KeyProbe', symbol: 'es_sys_KeyProbe',
            queries: [[{ comp: 'Fade', mut: true }]], resources: [{ name: 'Input', mut: false }],
        }],
    };
}

/** What a build writes for that one, with Time declared writable or not. */
export function timeScaleManifest(mut: boolean): AotManifest {
    return {
        engineAbi: engineAbiDigest(4),
        projectShapes: projectShapeDigest([]),
        systems: [{ name: 'Speed', symbol: 'es_sys_Speed', queries: [], resources: [{ name: 'Time', mut }] }],
    };
}

/** What a build would have written beside that module, for THIS engine. */
export function fadeManifest(
    shapes = projectShapeDigest([{ name: 'Fade', fields: FADE_FIELDS }]),
): AotManifest {
    return {
        engineAbi: engineAbiDigest(4),
        projectShapes: shapes,
        systems: [{
            name: 'Fade', symbol: 'es_sys_Fade',
            queries: [[{ comp: 'Fade', mut: true }]], resources: [],
        }],
    };
}

/**
 * A platform that instantiates from BYTES, which every install goes through now.
 * A test building its own module has no package to name, so the path form these
 * helpers cannot produce is the one WeChat takes — `aot-install.test.ts` is where
 * both shapes are held to their refusals.
 */
export function useBytesPlatform(): void {
    setPlatform({
        instantiateWasm: (src: string | ArrayBuffer, imports: WebAssembly.Imports) => {
            if (typeof src === 'string') throw new Error('these helpers hand over bytes');
            return WebAssembly.instantiate(src, imports) as Promise<WasmInstantiateResult>;
        },
    } as unknown as PlatformAdapter);
}
