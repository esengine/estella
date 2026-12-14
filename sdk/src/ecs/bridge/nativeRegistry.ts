// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nativeRegistry.ts
 * @brief   The CppRegistry surface over a native host's bindings, so World runs on the native ECS unchanged.
 * @details Components without a zero-copy buffer cross through generated accessors; colours convert per
 *          COMPONENT_META.colorFields.
 */

import type { CppRegistry } from '../../wasm';
import type { Entity } from '../../types';
import { PTR_ACCESSORS } from './ptrAccessors.generated';
import { REGISTRY_BINDINGS, REGISTRY_OPS, SCENE_QUERY_BINDINGS, INSPECTION_BINDINGS } from './nativeBindings';
import { OPTIONAL_REGISTRY_OPS } from './registryOps.generated';
import { COMPONENT_META } from '../component.generated';
import { convertForWasm, convertFromWasm } from './BuiltinBridge';
import {
    NativeMemoryProvider, nativeComponentSource, createComponentHeap, resolveNativeProjectionSource,
    type NativeComponentGetter,
} from './memoryProvider';

type HasFn = (entity: number) => boolean;
type RemoveFn = (entity: number) => void;
/** The generated pair a list field crosses by — see COMPONENT_META.listFields. */
interface ListFieldBinding {
    field: string;
    get: (entity: number) => unknown;
    set: (entity: number, value: unknown) => void;
}

/** Invoke a host-provided global by name (throws a clear error if the host did not
 *  bind it — these are part of the native registry contract, not optional). */
function hostCall(scope: Record<string, unknown>, name: string, args: unknown[]): unknown {
    const fn = scope[name];
    if (typeof fn !== 'function') {
        throw new Error(`native host binding "${name}" is missing`);
    }
    return (fn as (...a: unknown[]) => unknown)(...args);
}

/** Optional host global — undefined (and no call) when unbound, for the queries a
 *  minimal host may not answer yet. */
function hostCallOpt(scope: Record<string, unknown>, name: string, args: unknown[]): unknown {
    const fn = scope[name];
    if (typeof fn !== 'function') return undefined;
    return (fn as (...a: unknown[]) => unknown)(...args);
}

/** A JS array as embind's VectorEntity (size/get/delete), also iterable since consumers use for-of. */
function vectorEntity(
    arr: readonly Entity[],
): { size(): number; get(i: number): Entity; delete(): void; [Symbol.iterator](): Iterator<Entity> } {
    return {
        size: () => arr.length,
        get: (i: number) => arr[i],
        delete: () => { /* nothing to free */ },
        [Symbol.iterator]: () => arr[Symbol.iterator](),
    };
}

/** The CppRegistry over the host bindings; a component gets methods only when all three of its bindings exist. */
export function createNativeRegistry(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): CppRegistry {
    const reg: Record<string, unknown> = {};
    const memory = new NativeMemoryProvider(scope);
    for (const [method, binding] of Object.entries(INSPECTION_BINDINGS)) {
        if (typeof scope[binding] === 'function') reg[method] = (...args: unknown[]) => hostCall(scope, binding, args);
    }
    // Every web Registry entity op, generated and required at boot.
    for (const [method, binding] of Object.entries(REGISTRY_OPS)) {
        reg[method] = (...args: unknown[]) => hostCall(scope, binding, args);
    }
    for (const [method, binding] of Object.entries(OPTIONAL_REGISTRY_OPS)) {
        if (typeof scope[binding] === 'function') reg[method] = (...args: unknown[]) => hostCall(scope, binding, args);
    }

    // Hierarchy reads and module epochs, required at boot so layout changes are dated.
    reg.layoutEpoch = (): number => hostCall(scope, REGISTRY_BINDINGS.layoutEpoch, []) as number;
    reg.hasParent = (e: Entity): boolean => !!hostCall(scope, REGISTRY_BINDINGS.hasParent, [e]);
    reg.removeParent = (e: Entity): void => { hostCall(scope, REGISTRY_BINDINGS.removeParent, [e]); };
    reg.hasChildren = (e: Entity): boolean => !!hostCall(scope, REGISTRY_BINDINGS.hasChildren, [e]);
    reg.getChildren = (e: Entity) => ({
        entities: vectorEntity((hostCall(scope, REGISTRY_BINDINGS.getChildren, [e]) as Entity[] | undefined) ?? []),
    });

    // Present Parent/Children in the component form (add/get/has/remove) that BuiltinBridge expects.
    reg.getParent = (e: Entity): { entity: Entity } => ({
        entity: (hostCall(scope, REGISTRY_BINDINGS.getParent, [e]) as Entity),
    });
    reg.addParent = (child: Entity, data: { entity: Entity }): void => {
        hostCall(scope, REGISTRY_OPS.setParent, [child, data.entity]);
    };
    // Children is the reverse index of Parent; write it by re-parenting each listed
    // child. Rarely called (scenes rebuild the tree with setParent), but a complete
    // surface keeps the two registries interchangeable.
    reg.addChildren = (parent: Entity, data: { entities: Iterable<Entity> }): void => {
        for (const child of data.entities ?? []) {
            hostCall(scope, REGISTRY_OPS.setParent, [child, parent]);
        }
    };
    reg.removeChildren = (parent: Entity): void => {
        if (typeof reg.detachChildren === 'function') {
            reg.detachChildren(parent);
            return;
        }
        const kids = (hostCall(scope, REGISTRY_BINDINGS.getChildren, [parent]) as Entity[] | undefined) ?? [];
        for (const child of kids) hostCall(scope, REGISTRY_BINDINGS.removeParent, [child]);
    };
    // Compatibility for hosts that predate the generated MeshSkin joint bindings.
    reg.hasMeshSkin = (e: Entity): boolean =>
        !!hostCallOpt(scope, `es_MeshSkin_has`, [e]);
    reg.removeMeshSkin = (e: Entity): void => { hostCallOpt(scope, `es_MeshSkin_remove`, [e]); };
    reg.getMeshSkin = (e: Entity) => ({
        skinCache: (hostCallOpt(scope, 'es_get_MeshSkin', [e]) as { skinCache?: number } | undefined)?.skinCache ?? 0,
        joints: (hostCall(scope, REGISTRY_BINDINGS.getMeshSkinJoints, [e]) as Entity[] | undefined) ?? [],
    });
    reg.addMeshSkin = (e: Entity, data: { joints?: Iterable<Entity>; skinCache?: number }): void => {
        hostCall(scope, REGISTRY_BINDINGS.setMeshSkinJoints, [e, [...(data.joints ?? [])]]);
        hostCallOpt(scope, 'es_set_MeshSkin', [e, { skinCache: data.skinCache ?? 0 }]);
    };

    // The rest of the components a variable-length field keeps out of the buffer
    // loop below. Driven by the metadata rather than named one at a time: their
    // accessors are GENERATED, so a new number list needs no edit here.
    for (const [cppName, meta] of Object.entries(COMPONENT_META)) {
        const fields = (meta?.numberListFields ?? []) as readonly string[];
        if (!fields.length || PTR_ACCESSORS[cppName]) continue;
        reg[`has${cppName}`] = (e: Entity): boolean =>
            !!hostCallOpt(scope, `es_${cppName}_has`, [e]);
        reg[`remove${cppName}`] = (e: Entity): void => {
            hostCallOpt(scope, `es_${cppName}_remove`, [e]);
        };
        reg[`get${cppName}`] = (e: Entity): Record<string, unknown> => {
            const out: Record<string, unknown> = {};
            for (const f of fields) {
                out[f] = hostCallOpt(scope, `es_${cppName}_${f}_get`, [e]) ?? [];
            }
            return out;
        };
        reg[`add${cppName}`] = (e: Entity, data: Record<string, unknown>): void => {
            for (const f of fields) {
                hostCallOpt(scope, `es_${cppName}_${f}_set`,
                            [e, [...((data[f] as Iterable<number>) ?? [])]]);
            }
        };
    }

    reg.delete = (): void => {};

    // A native std::string/std::vector (and even POD with different alignment)
    // cannot be addressed with wasm32 offsets. The host deliberately withholds
    // its buffer; use actual C++ members instead. Lists retain their own bindings.
    for (const [cppName, meta] of Object.entries(COMPONENT_META)) {
        if (cppName === 'Parent' || cppName === 'Children') continue;
        if (cppName === 'MeshSkin' && (typeof scope.es_MeshSkin_joints_get !== 'function'
            || typeof scope.es_MeshSkin_joints_set !== 'function')) continue;
        if (typeof scope[`es_${cppName}_buffer`] === 'function') continue;
        const get = scope[`es_get_${cppName}`] as ((e: Entity) => Record<string, unknown>) | undefined;
        const set = scope[`es_set_${cppName}`] as ((e: Entity, data: unknown) => void) | undefined;
        const has = scope[`es_${cppName}_has`] as HasFn | undefined;
        const remove = scope[`es_${cppName}_remove`] as RemoveFn | undefined;
        if (typeof get !== 'function' || typeof set !== 'function'
            || typeof has !== 'function' || typeof remove !== 'function') continue;
        const fields = [...new Set([...(meta.listFields ?? []), ...(meta.numberListFields ?? [])])];
        reg[`add${cppName}`] = (e: Entity, data: Record<string, unknown>): void => {
            set(e, data);
            for (const field of fields) {
                if (field in data) hostCall(scope, `es_${cppName}_${field}_set`, [e, data[field]]);
            }
        };
        reg[`get${cppName}`] = (e: Entity): Record<string, unknown> => {
            const out = has(e) ? get(e) : {};
            for (const field of fields) out[field] = has(e)
                ? hostCall(scope, `es_${cppName}_${field}_get`, [e]) : [];
            return out;
        };
        reg[`has${cppName}`] = has;
        reg[`remove${cppName}`] = remove;
    }

    // Scene queries the wasm module answers as free functions; a host binding none has no cameras.
    reg.getCanvasEntity = (): number =>
        (hostCallOpt(scope, SCENE_QUERY_BINDINGS.canvasEntity, []) as number | undefined) ?? -1;
    reg.getCameraEntities = (): number[] =>
        (hostCallOpt(scope, SCENE_QUERY_BINDINGS.cameraEntities, []) as number[] | undefined) ?? [];
    reg.getCanvasEntities = (): number[] =>
        (hostCallOpt(scope, SCENE_QUERY_BINDINGS.canvasEntities, []) as number[] | undefined) ?? [];

    for (const cppName of Object.keys(PTR_ACCESSORS)) {
        const accessor = PTR_ACCESSORS[cppName];
        const storage = memory.resolveComponentHeap(cppName);
        const hasFn = scope[`es_${cppName}_has`] as HasFn | undefined;
        const removeFn = scope[`es_${cppName}_remove`] as RemoveFn | undefined;
        if (!storage || typeof hasFn !== 'function'
            || typeof removeFn !== 'function') {
            continue;
        }
        const heap = createComponentHeap();
        const colorFields = (COMPONENT_META[cppName]?.colorFields ?? []) as readonly string[];
        // A list field's storage is a pointer, so it is absent from the buffer the
        // accessors write through: it crosses as its own generated pair, and a host
        // without them keeps none of the field rather than half of it.
        const listFields = ((COMPONENT_META[cppName]?.listFields ?? []) as readonly string[])
            .map((field) => ({
                field,
                get: scope[`es_${cppName}_${field}_get`] as ((e: Entity) => unknown) | undefined,
                set: scope[`es_${cppName}_${field}_set`] as
                    ((e: Entity, v: unknown) => void) | undefined,
            }))
            .filter((l): l is ListFieldBinding =>
                typeof l.get === 'function' && typeof l.set === 'function');

        // add: emplace (the buffer binding getOrEmplaces) + write every field. The
        // SDK hands embind-shape data ({x,y,z,w} colors); ptrAccessors want
        // {r,g,b,a}, so bridge colors back before writing.
        reg[`add${cppName}`] = (entity: Entity, data: Record<string, unknown>): void => {
            if (!storage(entity, heap)) return;
            const { f32, u32, u8, ptr } = heap;
            const ptrData = colorFields.length ? convertFromWasm(data, colorFields) : data;
            accessor.write(f32, u32, u8, ptr, ptrData);
            for (const l of listFields) l.set(entity, (data as Record<string, unknown>)[l.field] ?? []);
        };

        // get: read into a fresh object (embind returns fresh, so callers may
        // retain it), then present colors in embind {x,y,z,w} shape for the SDK,
        // which converts them back. Never creates: checks has first.
        const get: NativeComponentGetter = (entity): unknown => {
            const out = accessor.create() as Record<string, unknown>;
            if (hasFn(entity) && storage(entity, heap)) accessor.fill(heap.f32, heap.u32, heap.u8, heap.ptr, out);
            for (const l of listFields) out[l.field] = l.get(entity);
            return colorFields.length ? convertForWasm(out, colorFields) : out;
        };
        if (accessor.project && !listFields.length) {
            get[nativeComponentSource] = resolveNativeProjectionSource(scope, cppName,
                (e) => hasFn(e) && storage(e, heap) ? heap : null);
        }
        reg[`get${cppName}`] = get;

        reg[`has${cppName}`] = (entity: Entity): boolean => hasFn(entity);
        reg[`remove${cppName}`] = (entity: Entity): void => { removeFn(entity); };
    }

    return reg as unknown as CppRegistry;
}
