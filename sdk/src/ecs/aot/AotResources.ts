// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotResources.ts
 * @brief   Copies each resource a twin declares into engine memory, one small record per call.
 * @details Layout is resourceShapes.ts, shared with the compiler.
 */

import { POOL_SLOT_BYTES, type PoolBlock, type PoolMemory } from '../ScriptPool';
import { disposeAll } from '../../util/disposeAll';
import type { AotManifest } from './AotSystems';
import { scriptStrings } from '../scriptStrings';
import {
    resourceBitSource, resourceBlockBytes, resourceLayout, type ResourceMember,
} from '../resourceShapes';

/** Reads the live value of a named resource, or undefined if the world has none. */
export type ResourceReader = (name: string) => Readonly<Record<string, unknown>> | undefined;

/** The live resource's field order for the module handshake. */
export function resourceFieldNames(value: unknown): string[] | undefined {
    if (value === undefined) return undefined;
    return value !== null && typeof value === 'object' ? Object.keys(value) : [];
}

/** A project resource's block as the compiler laid it out: its fields in order, and which of them hold a string. */
export interface DeclaredResource {
    readonly fields: readonly string[];
    readonly strings: ReadonlySet<string>;
}

/** Project resource layouts in the field order emitted by the compiler. */
export function declaredResourceLayouts(manifest: AotManifest): Map<string, DeclaredResource> {
    const layouts = new Map<string, DeclaredResource>();
    for (const system of manifest.systems) {
        for (const resource of system.resources) {
            if (resource.fields) layouts.set(resource.name, { fields: resource.fields, strings: new Set(resource.strings ?? []) });
        }
    }
    return layouts;
}

/** A member of a mirror: an engine resource's, or a project string field, its slot the text's `stringId`. */
type MirrorMember = ResourceMember | { readonly kind: 'string'; readonly name: string; readonly offset: number };

/** The id a string field's value is stored as: 0, which no literal has, for anything that is not a string. */
function stringSlot(value: unknown): number {
    return typeof value === 'string' ? scriptStrings.intern(value) : 0;
}

interface ResourceMirror {
    readonly layout: readonly MirrorMember[];
    readonly bytes: number;
    block?: PoolBlock;
    scratch?: Uint8Array;
}

/**
 * Blocks for the resources compiled systems read, refreshed on demand. One per
 * world; a resource with no declared shape simply has no address, and a system
 * naming it did not compile.
 */
export class AotResources {
    private readonly mirrors = new Map<string, ResourceMirror>();
    private disposed = false;

    constructor(
        private readonly memory: PoolMemory,
        private readonly read: ResourceReader,
        /**
         * Layouts for the resources the PROJECT declared, from the manifest.
         * The engine's own come from `resourceShapes.ts`; a project's cannot,
         * and a build is the only thing that knows the order it compiled for.
         */
        private readonly declared: ReadonlyMap<string, DeclaredResource> = new Map(),
    ) {}

    private mirrorFor(name: string): ResourceMirror | undefined {
        const known = this.mirrors.get(name);
        if (known) return known;
        const declared = this.declared.get(name);
        const fields = declared?.fields;
        const layout: readonly MirrorMember[] | undefined = resourceLayout(name) ?? fields?.map((field, i): MirrorMember =>
            ({ kind: declared!.strings.has(field) ? 'string' : 'scalar', name: field, offset: i * POOL_SLOT_BYTES }));
        if (!layout) return undefined;
        const bytes = fields ? fields.length * POOL_SLOT_BYTES : resourceBlockBytes(name);
        const mirror = { layout, bytes };
        this.mirrors.set(name, mirror);
        return mirror;
    }

    /** How many bytes `name`'s mirror is, for a host that must be given a range. */
    bytesOf(name: string): number {
        return this.mirrorFor(name)?.bytes ?? 0;
    }

    /**
     * The address of `name`'s bytes, with this frame's values in them, or
     * undefined when the resource has no layout or the world has no value.
     */
    addressOf(name: string): number | undefined {
        if (this.disposed) throw new Error('AotResources is disposed');
        const mirror = this.mirrorFor(name);
        if (!mirror) return undefined;
        const value = this.read(name);
        if (!value || this.disposed) return undefined;

        // A field getter or input service can grow the engine heap. Take its answers
        // in JS memory, then publish them in one copy into the current engine buffer.
        const view = mirror.scratch ?? new Uint8Array(mirror.bytes);
        mirror.scratch = undefined; // A nested read needs its own in-progress snapshot.
        try {
            const f64 = new Float64Array(view.buffer);
            for (const member of mirror.layout) {
                if (member.kind === 'scalar') {
                    const v = value[member.name];
                    f64[member.offset / POOL_SLOT_BYTES] =
                        typeof v === 'boolean' ? (v ? 1 : 0) : (typeof v === 'number' ? v : 0);
                } else if (member.kind === 'string') {
                    f64[member.offset / POOL_SLOT_BYTES] = stringSlot(value[member.name]);
                } else {
                    this.fillBits(name, member.name, member.offset, member.bits, view, value);
                }
            }
            if (this.disposed) return undefined;
            const block = mirror.block ??= this.memory.alloc(mirror.bytes);
            const buffer = this.memory.current?.(block) ?? block.buffer;
            new Uint8Array(buffer, block.byteOffset, mirror.bytes).set(view);
            return block.byteOffset;
        } finally {
            mirror.scratch = view;
        }
    }

    /**
     * One bit per key, from the resource's OWN method. That is a call per key
     * per system call — bounded by the declared table, and paid only by a system
     * that named the resource. Reading the state behind the method instead would
     * be cheaper and would answer a different question inside a fixed step.
     */
    private fillBits(
        resource: string, set: string, offset: number, bits: number,
        view: Uint8Array, value: Readonly<Record<string, unknown>>,
    ): void {
        const bytes = Math.ceil(bits / 8);
        view.fill(0, offset, offset + bytes);
        const source = resourceBitSource(resource, set);
        const ask = source && value[source.method];
        if (!source || typeof ask !== 'function') return;
        source.keys.forEach((key, i) => {
            if ((ask as (k: unknown) => unknown).call(value, key) === true) {
                view[offset + (i >> 3)]! |= 1 << (i & 7);
            }
        });
    }

    /**
     * Copy `name`'s block back onto the live resource, for a system that
     * declared `ResMut`: a mirror nobody reads back is a write that did not
     * happen. A field the resource does not hold as a number or a boolean is
     * skipped, because the block never carried it.
     */
    writeBack(name: string): void {
        const mirror = this.mirrors.get(name);
        if (!mirror?.block) return;
        const { block, layout, bytes } = mirror;
        // Read the whole result before calling user getters or setters. Both can grow the heap.
        const buffer = this.memory.current?.(block) ?? block.buffer;
        const f64 = new Float64Array(buffer, block.byteOffset, bytes / POOL_SLOT_BYTES).slice();
        const value = this.read(name) as Record<string, unknown> | undefined;
        if (!value || this.disposed) return;
        for (const member of layout) {
            const was = value[member.name];
            const now = f64[member.offset / POOL_SLOT_BYTES]!;
            // Compiled code only stores a literal, whose text is pinned: an id it left alone keeps the value it came
            // from, which may be no string at all, or one that shares another's id.
            if (member.kind === 'string') {
                if (now !== stringSlot(was)) value[member.name] = scriptStrings.text(now);
                continue;
            }
            // Bit sets are a service's answers, not its state: there is nothing
            // on the other side to assign back to.
            if (member.kind !== 'scalar') continue;
            if (typeof was === 'boolean') value[member.name] = now !== 0;
            else if (typeof was === 'number') value[member.name] = now;
        }
    }

    dispose(): void {
        this.disposed = true;
        const mirrors = [...this.mirrors.values()];
        this.mirrors.clear();
        disposeAll(mirrors, mirror => { if (mirror.block) this.memory.release(mirror.block); });
    }
}
