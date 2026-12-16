// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    engine.ts
 * @brief   What the compiler needs to know about the engine it compiles for.
 *
 * @details The compiler owns the language: the TypeScript subset, EIR, the
 *          verifier, the interpreter and the C it emits. It owns NO engine data.
 *          Component layouts, resource blocks, the ABI's struct sizes and the
 *          digests a loader compares all have one author on the engine side, and
 *          a second copy here is exactly the drift the handshake exists to catch.
 *
 *          So the engine hands them over once, with `installEngine`, before
 *          anything is lowered. Everything in this package reads them through
 *          `engine()`, which refuses to answer rather than guess when nothing
 *          was installed.
 */

/** A leaf type as EHT writes it. */
export type EngineFieldType =
    'f32' | 'i32' | 'u32' | 'bool' | 'u8' | 'vec2' | 'uvec2' | 'vec3' | 'vec4' | 'quat' | 'color' | 'struct';

/** One member of a registered POD struct field, at an offset relative to the field. */
export interface EngineStructMember {
    readonly name: string;
    readonly type: EngineFieldType;
    readonly offset: number;
}

/** One field of an engine component, at the offset the C++ struct puts it. */
export interface EngineField {
    readonly name: string;
    readonly type: EngineFieldType;
    readonly offset: number;
    readonly members?: readonly EngineStructMember[];
}

/** An engine component's layout: EHT's table entry. */
export interface EngineComponentLayout {
    readonly ptrFn?: string;
    readonly fields: readonly EngineField[];
}

/** One member of a resource's block, in layout order. */
export type EngineResourceMember =
    | { readonly kind: 'scalar'; readonly name: string; readonly offset: number }
    | { readonly kind: 'bits'; readonly name: string; readonly offset: number; readonly bits: number };

/** A project shape as the shape digest reads it: its name and field order. */
export interface ShapeDigestInput {
    readonly name: string;
    readonly fields: readonly string[];
}

export interface EngineResources {
    /** Every resource with a layout, which is what tells a host shape from a component. */
    readonly names: readonly string[];
    /** A resource's declared scalar fields and their defaults, in declaration order. */
    declared(name: string): Readonly<Record<string, number | boolean>> | null;
    /** A resource's block, member by member, or null if it has no layout. */
    layout(name: string): readonly EngineResourceMember[] | null;
    /** How many bytes a resource's block takes, bit sets included. */
    blockBytes(name: string): number;
    /** Where `resource.method(key)` reads: a byte offset and a bit, or null. */
    methodBit(resource: string, method: string, key: string | number): { readonly offset: number; readonly bit: number } | null;
}

/** The ABI's struct sizes and command kinds, which the emitted header lays out. */
export interface EngineAbi {
    readonly SYSCTX_WORDS: number;
    readonly QUERYROWS_WORDS: number;
    readonly EVENT_OUT_WORDS: number;
    readonly CMD_WORDS: number;
    readonly CMD_DESPAWN: number;
    readonly CMD_REMOVE: number;
    /** Everything about the engine a module bakes in, at one address width. */
    engineAbiDigest(addressBytes: 4 | 8): string;
    /** The project shapes a module names. */
    projectShapeDigest(shapes: readonly ShapeDigestInput[]): string;
    /** The hash both digests use, so a third value built here agrees with them. */
    fnv1a64(text: string): string;
}

/** The polynomial `exact.sin` / `exact.cos` evaluate, coefficient by coefficient. */
export interface EngineExactCoefficients {
    readonly PIO2_HI: number;
    readonly PIO2_LO: number;
    readonly TWO_OVER_PI: number;
    readonly S1: number; readonly S2: number; readonly S3: number;
    readonly S4: number; readonly S5: number; readonly S6: number;
    readonly C1: number; readonly C2: number; readonly C3: number;
    readonly C4: number; readonly C5: number; readonly C6: number;
}

export interface EngineExact {
    readonly coefficients: EngineExactCoefficients;
    /** The interpreted answer the emitted C must match bit for bit. */
    sin(x: number): number;
    cos(x: number): number;
}

export interface EngineFacts {
    /** Every engine component, by name. */
    readonly components: Readonly<Record<string, EngineComponentLayout>>;
    readonly resources: EngineResources;
    readonly abi: EngineAbi;
    readonly exact: EngineExact;
}

let installed: EngineFacts | null = null;

/** Hand the compiler its engine. Call once, before lowering anything. */
export function installEngine(facts: EngineFacts): void {
    installed = facts;
}

/** The installed engine; throws if none was installed. */
export function engine(): EngineFacts {
    if (!installed) {
        throw new Error('compiler: no engine installed. Call installEngine(...) first: '
            + 'the compiler has no component layouts, resources or ABI of its own.');
    }
    return installed;
}
