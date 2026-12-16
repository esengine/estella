// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    fixtureEngine.ts
 * @brief   A small engine for this package's own tests.
 *
 * @details The compiler owns no engine data, so its tests bring an engine of
 *          their own: two components, a record resource and a service, enough
 *          for every fixture to lower and run both ways. The layouts copy
 *          Estella's for the two components the fixtures name; nothing here is
 *          read by a real engine, and a real engine's facts are installed by
 *          that engine, never from this file.
 */
import { installEngine, type EngineFacts, type EngineResourceMember, type ShapeDigestInput } from '../src/engine';

const KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'];

interface ResourceSpec {
    readonly fields: Readonly<Record<string, number | boolean>>;
    readonly bits?: Readonly<Record<string, readonly string[]>>;
    readonly methods?: Readonly<Record<string, string>>;
}

const RESOURCES: Readonly<Record<string, ResourceSpec>> = {
    Time: {
        fields: { delta: 0, elapsed: 0, frameCount: 0 },
    },
    Input: {
        fields: { mouseX: 0, mouseY: 0 },
        bits: { keyDown: KEYS, keyPressed: KEYS },
        methods: { isKeyDown: 'keyDown', isKeyPressed: 'keyPressed' },
    },
};

const SLOT = 8;

function layout(name: string): readonly EngineResourceMember[] | null {
    const spec = RESOURCES[name];
    if (!spec) return null;
    const out: EngineResourceMember[] = [];
    let at = 0;
    for (const field of Object.keys(spec.fields)) {
        out.push({ kind: 'scalar', name: field, offset: at });
        at += SLOT;
    }
    for (const [set, keys] of Object.entries(spec.bits ?? {})) {
        out.push({ kind: 'bits', name: set, offset: at, bits: keys.length });
        at += Math.ceil(keys.length / 8 / SLOT) * SLOT;
    }
    return out;
}

function blockBytes(name: string): number {
    const members = layout(name);
    const last = members?.[members.length - 1];
    if (!last) return 0;
    return last.kind === 'scalar' ? last.offset + SLOT : last.offset + Math.ceil(last.bits / 8 / SLOT) * SLOT;
}

function methodBit(resource: string, method: string, key: string | number): { offset: number; bit: number } | null {
    const spec = RESOURCES[resource];
    const set = spec?.methods?.[method];
    const keys = set ? spec?.bits?.[set] : undefined;
    const member = set ? layout(resource)?.find((m) => m.kind === 'bits' && m.name === set) : undefined;
    if (!keys || !member || typeof key !== 'string') return null;
    const index = keys.indexOf(key);
    if (index < 0) return null;
    return { offset: member.offset + (index >> 3), bit: index & 7 };
}

function fnv1a64(text: string): string {
    const MASK = (1n << 64n) - 1n;
    let h = 0xcbf29ce484222325n;
    for (let i = 0; i < text.length; i++) {
        h = (h ^ BigInt(text.charCodeAt(i) & 0xff)) & MASK;
        h = (h * 0x100000001b3n) & MASK;
    }
    return h.toString(16).padStart(16, '0');
}

const COEFFICIENTS = {
    PIO2_HI: 1.5707963267341256,
    PIO2_LO: 6.077100506506192e-11,
    TWO_OVER_PI: 0.6366197723675814,
    S1: -1.6666666666666632e-01, S2: 8.333333333324894e-03, S3: -1.984126982985795e-04,
    S4: 2.755731370707007e-06, S5: -2.505076025340686e-08, S6: 1.5896909952115501e-10,
    C1: 4.1666666666666602e-02, C2: -1.3888888888874109e-03, C3: 2.4801587289476730e-05,
    C4: -2.7557314351390663e-07, C5: 2.0875723212981748e-09, C6: -1.1359647557788195e-11,
} as const;

/** The same reduction and polynomial, in the same order, as the emitted C. */
function trig(x: number, wantCos: boolean): number {
    const c = COEFFICIENTS;
    if (!Number.isFinite(x)) return NaN;
    const n = Math.floor(x * c.TWO_OVER_PI + 0.5);
    const r = (x - n * c.PIO2_HI) - n * c.PIO2_LO;
    const z = r * r;
    const s = r + r * z * (c.S1 + z * (c.S2 + z * (c.S3 + z * (c.S4 + z * (c.S5 + z * c.S6)))));
    const k = 1.0 - 0.5 * z + z * z * (c.C1 + z * (c.C2 + z * (c.C3 + z * (c.C4 + z * (c.C5 + z * c.C6)))));
    const q = (((n % 4) + 4) % 4 + (wantCos ? 1 : 0)) % 4;
    return q === 0 ? s : q === 1 ? k : q === 2 ? -s : -k;
}

export const fixtureEngine: EngineFacts = {
    components: {
        Transform: {
            fields: [
                { name: 'position', type: 'vec3', offset: 0 },
                { name: 'rotation', type: 'quat', offset: 12 },
                { name: 'scale', type: 'vec3', offset: 28 },
                { name: 'worldPosition', type: 'vec3', offset: 40 },
                { name: 'worldRotation', type: 'quat', offset: 52 },
                { name: 'worldScale', type: 'vec3', offset: 68 },
            ],
        },
        Camera: {
            fields: [
                { name: 'projectionType', type: 'u8', offset: 0 },
                { name: 'fov', type: 'f32', offset: 4 },
                { name: 'orthoSize', type: 'f32', offset: 8 },
                { name: 'nearPlane', type: 'f32', offset: 12 },
                { name: 'farPlane', type: 'f32', offset: 16 },
                { name: 'aspectRatio', type: 'f32', offset: 20 },
                { name: 'isActive', type: 'bool', offset: 24 },
                { name: 'priority', type: 'i32', offset: 28 },
                { name: 'viewport', type: 'vec4', offset: 32 },
            ],
        },
        // Twelve bytes the engine keeps to itself in front of the first field.
        Gapped: {
            fields: [
                { name: 'value', type: 'f32', offset: 12 },
                { name: 'tint', type: 'color', offset: 16 },
            ],
        },
    },
    resources: {
        names: Object.keys(RESOURCES),
        declared: (name) => RESOURCES[name]?.fields ?? null,
        layout,
        blockBytes,
        methodBit,
    },
    abi: {
        SYSCTX_WORDS: 6, QUERYROWS_WORDS: 2, EVENT_OUT_WORDS: 3, CMD_WORDS: 4, CMD_DESPAWN: 1, CMD_REMOVE: 2,
        engineAbiDigest: (addressBytes) => fnv1a64(`fixture-engine addr=${addressBytes}`),
        projectShapeDigest: (shapes: readonly ShapeDigestInput[]) => fnv1a64(
            [...shapes].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
                .map((s) => `${s.name}=${s.fields.join(',')}`).join('\n')),
        fnv1a64,
    },
    exact: {
        coefficients: COEFFICIENTS,
        sin: (x) => trig(x, false),
        cos: (x) => trig(x, true),
    },
};

installEngine(fixtureEngine);
