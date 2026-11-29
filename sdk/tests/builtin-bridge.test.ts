// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    builtin-bridge.test.ts
 * @brief   Ensure BuiltinBridge eagerly verifies all component bindings at
 *          connect time and surfaces drift between the C++ Registry and the
 *          generated component metadata in one diagnostic.
 */
import { describe, expect, it } from 'vitest';
import { BuiltinBridge, snapshotVectors } from '../src/ecs/bridge/BuiltinBridge';
import { Transform } from '../src/ecs/component';
import { COMPONENT_META, ABI_LAYOUT_HASH } from '../src/ecs/component.generated';
import type { CppRegistry, ESEngineModule } from '../src/wasm';

function stubMethod() { return undefined; }

/** Build a fake CppRegistry that satisfies COMPONENT_META. */
function makeCompleteRegistry(): Record<string, (...args: unknown[]) => unknown> {
    const reg: Record<string, (...args: unknown[]) => unknown> = {};
    for (const name of Object.keys(COMPONENT_META)) {
        for (const prefix of ['add', 'get', 'has', 'remove']) {
            reg[`${prefix}${name}`] = stubMethod;
        }
    }
    return reg;
}

describe('BuiltinBridge', () => {
    it('copies vector values in order and preserves arrays returned by native hosts', () => {
        const ids = [42, 0, 12, 42];
        const weights = [0.25, 0.75];
        let released = 0;
        const vector = {
            size: () => ids.length,
            get: (index: number) => ids[index]!,
            delete: () => { released++; },
        };
        const data = snapshotVectors({ joints: vector, weights }, ['joints', 'weights']);

        expect(data.joints).toEqual(ids);
        expect(data.joints).not.toBe(ids);
        expect(data.weights).toBe(weights);
        expect(released).toBe(1);
    });

    it('releases the vector when reading an element throws', () => {
        const error = new Error('vector read failed');
        let released = 0;
        const vector = {
            size: () => 2,
            get: () => { throw error; },
            delete: () => { released++; },
        };

        expect(() => snapshotVectors({ joints: vector }, ['joints'])).toThrow(error);
        expect(released).toBe(1);
    });

    it('keeps explicitly authored non-enumerable defaults and isolates empty inserts', () => {
        const bridge = new BuiltinBridge();
        const defaults = Object.defineProperty({ ...Transform._default }, 'legacy', { value: 1 });
        const component = { ...Transform, _default: defaults };
        const first = bridge.insert(1 as never, component, {}).merged;
        const second = bridge.insert(2 as never, component, { legacy: 2 } as never).merged;
        first.position.x = 7;

        expect(second.position.x).toBe(defaults.position.x);
        expect(first).not.toHaveProperty('legacy');
        expect(second).toHaveProperty('legacy', 2);
    });

    it('validates and completes the same snapshot of authored component fields', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry();
        const writes: unknown[] = [];
        reg.addTransform = (_entity, value) => writes.push(value);
        bridge.connect(reg as unknown as CppRegistry);

        let reads = 0;
        const data = {
            get position() { return { x: ++reads, y: 5 }; },
            scale: undefined,
            ignored: 100,
        };
        const entity = 1 as never;
        const { merged } = bridge.insert(entity, Transform, data as never);

        expect(reads).toBe(1);
        expect(writes).toEqual([merged]);
        expect(merged.position).toEqual({ x: 1, y: 5, z: 0 });
        expect(merged.scale).toEqual({ x: 1, y: 1, z: 1 });
        expect(merged).not.toHaveProperty('ignored');
        expect(() => bridge.insert(entity, Transform, { position: { x: 'invalid' } } as never))
            .toThrow(/position\.x/);
        expect(writes).toHaveLength(1);
    });

    it('connects successfully in strict mode when every component has all four methods', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;

        expect(() => { bridge.connect(reg, undefined, { strict: true }); }).not.toThrow();
        expect(bridge.hasCpp).toBe(true);
        expect(bridge.verify().ok).toBe(true);
    });

    it('throws an aggregated error in strict mode listing every missing method', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry();
        const firstName = Object.keys(COMPONENT_META)[0];
        const secondName = Object.keys(COMPONENT_META)[1];
        if (!firstName || !secondName) {
            throw new Error('COMPONENT_META fixture is empty — test cannot run');
        }

        delete reg[`add${firstName}`];
        delete reg[`remove${firstName}`];
        delete reg[`get${secondName}`];

        let caught: Error | null = null;
        try {
            bridge.connect(reg as unknown as CppRegistry, undefined, { strict: true });
        } catch (e) {
            caught = e as Error;
        }

        expect(caught).not.toBeNull();
        expect(caught!.message).toContain(firstName);
        expect(caught!.message).toContain(`add${firstName}`);
        expect(caught!.message).toContain(`remove${firstName}`);
        expect(caught!.message).toContain(secondName);
        expect(caught!.message).toContain(`get${secondName}`);
        expect(caught!.message).not.toContain(`has${firstName}`);
    });

    it('does not throw on missing bindings in non-strict mode (default)', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry();
        const firstName = Object.keys(COMPONENT_META)[0];
        if (!firstName) throw new Error('COMPONENT_META fixture is empty');
        delete reg[`add${firstName}`];

        expect(() => { bridge.connect(reg as unknown as CppRegistry); }).not.toThrow();
        expect(bridge.hasCpp).toBe(true);
        expect(bridge.verify().ok).toBe(false);
    });

    it('leaves the bridge disconnected after a failed strict connect', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry();
        const firstName = Object.keys(COMPONENT_META)[0];
        if (!firstName) throw new Error('COMPONENT_META fixture is empty');
        delete reg[`add${firstName}`];

        expect(() => { bridge.connect(reg as unknown as CppRegistry, undefined, { strict: true }); }).toThrow();
        expect(bridge.hasCpp).toBe(false);
        expect(bridge.getCppRegistry()).toBeNull();
    });

    it('resets cached state on disconnect', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        bridge.connect(reg, undefined, { strict: true });

        bridge.disconnect();

        expect(bridge.hasCpp).toBe(false);
        expect(bridge.getCppRegistry()).toBeNull();
        expect(bridge.verify().ok).toBe(false);
    });

    it('caches bound methods so getBuiltinMethods returns the same handle', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        bridge.connect(reg, undefined, { strict: true });

        const firstName = Object.keys(COMPONENT_META)[0];
        if (!firstName) throw new Error('COMPONENT_META fixture is empty');

        const m1 = bridge.getBuiltinMethods(firstName);
        const m2 = bridge.getBuiltinMethods(firstName);
        expect(m1).toBe(m2);
    });

    it('throws a descriptive error when getBuiltinMethods is called before connect', () => {
        const bridge = new BuiltinBridge();
        expect(() => bridge.getBuiltinMethods('Transform')).toThrow(/before connect/);
    });

    // -------------------------------------------------------------------------
    // Reflection-table drift detection (requires the WASM module to expose
    // getBuiltinComponentNames() — absent on older builds; present on all
    // builds produced by the current EHT generator).
    // -------------------------------------------------------------------------

    it('verify().ok is true when WASM reflection matches COMPONENT_META', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        const module = {
            getBuiltinComponentNames: () => Object.keys(COMPONENT_META),
        } as unknown as ESEngineModule;

        bridge.connect(reg, module, { strict: true });
        const v = bridge.verify();
        expect(v.ok).toBe(true);
        expect(v.wasmOnly).toEqual([]);
        expect(v.sdkOnly).toEqual([]);
    });

    it('reports wasmOnly components when WASM exposes one the SDK does not know', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry();
        // Add a hypothetical component the SDK hasn't heard of. The registry must
        // expose its four methods too or strict verification of SDK components
        // wouldn't be the source of the drift report.
        for (const p of ['add', 'get', 'has', 'remove']) {
            reg[`${p}FutureThing`] = stubMethod;
        }
        const module = {
            getBuiltinComponentNames: () => [...Object.keys(COMPONENT_META), 'FutureThing'],
        } as unknown as ESEngineModule;

        const caught = (() => {
            try {
                bridge.connect(reg as unknown as CppRegistry, module, { strict: true });
                return null;
            } catch (e) { return e as Error; }
        })();

        expect(caught).not.toBeNull();
        expect(caught!.message).toContain('WASM exposes components not in');
        expect(caught!.message).toContain('FutureThing');
    });

    it('reports sdkOnly components when COMPONENT_META has one the WASM does not', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        const firstName = Object.keys(COMPONENT_META)[0];
        if (!firstName) throw new Error('COMPONENT_META fixture is empty');
        const module = {
            // WASM reports everything except the first name.
            getBuiltinComponentNames: () => Object.keys(COMPONENT_META).slice(1),
        } as unknown as ESEngineModule;

        const caught = (() => {
            try {
                bridge.connect(reg, module, { strict: true });
                return null;
            } catch (e) { return e as Error; }
        })();

        expect(caught).not.toBeNull();
        expect(caught!.message).toContain('SDK\'s COMPONENT_META lists components the WASM does not');
        expect(caught!.message).toContain(firstName);
    });

    it('skips reflection cross-check when the module lacks getBuiltinComponentNames', () => {
        // Older WASM builds won't have the reflection export. The bridge must
        // still connect successfully as long as method-level verification passes.
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        const module = {} as unknown as ESEngineModule;

        expect(() => { bridge.connect(reg, module, { strict: true }); }).not.toThrow();
        const v = bridge.verify();
        expect(v.ok).toBe(true);
        expect(v.wasmOnly).toEqual([]);
        expect(v.sdkOnly).toEqual([]);
    });

    // -------------------------------------------------------------------------
    // ABI layout-hash handshake. The WASM module exposes getAbiLayoutHash();
    // a mismatch means the loaded binary and this SDK were generated from
    // different component schemas, so pointer offsets read the wrong bytes.
    // This is ALWAYS fatal — even in non-strict mode.
    // -------------------------------------------------------------------------

    it('connects when the module ABI hash matches the SDK bundle', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        const module = {
            getBuiltinComponentNames: () => Object.keys(COMPONENT_META),
            getAbiLayoutHash: () => ABI_LAYOUT_HASH,
        } as unknown as ESEngineModule;

        expect(() => { bridge.connect(reg, module, { strict: true }); }).not.toThrow();
        expect(bridge.verify().abiMismatch).toBeNull();
    });

    it('refuses to connect on ABI hash mismatch even in non-strict mode', () => {
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        const module = {
            getBuiltinComponentNames: () => Object.keys(COMPONENT_META),
            getAbiLayoutHash: () => 'deadbeefdeadbeef',
        } as unknown as ESEngineModule;

        let caught: Error | null = null;
        try {
            // No { strict: true } — a hash mismatch must be fatal regardless.
            bridge.connect(reg, module);
        } catch (e) {
            caught = e as Error;
        }

        expect(caught).not.toBeNull();
        expect(caught!.message).toContain('ABI layout hash mismatch');
        expect(caught!.message).toContain(ABI_LAYOUT_HASH);
        expect(caught!.message).toContain('deadbeefdeadbeef');
        // Fatal connect must leave the bridge disconnected.
        expect(bridge.hasCpp).toBe(false);
    });

    it('skips the hash handshake when the module lacks getAbiLayoutHash', () => {
        // Older WASM builds predate the handshake — connect must still succeed.
        const bridge = new BuiltinBridge();
        const reg = makeCompleteRegistry() as unknown as CppRegistry;
        const module = {
            getBuiltinComponentNames: () => Object.keys(COMPONENT_META),
        } as unknown as ESEngineModule;

        expect(() => { bridge.connect(reg, module, { strict: true }); }).not.toThrow();
        expect(bridge.verify().abiMismatch).toBeNull();
    });
});
