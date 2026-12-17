// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    types.ts
 * @brief   Core type definitions for ESEngine SDK
 */

import { ENTITY_INDEX_BITS, ENTITY_GEN_BITS } from './wasm/entityLayout.generated';

// =============================================================================
// Entity
// =============================================================================

/**
 * Entity identifier: a packed u32 `[generation(10) | index(22)]`, the C++ `Entity`
 * in `src/esengine/core/Types.hpp`. The generation is bumped when an index is
 * recycled, so comparing raw values detects stale handles; the value is used
 * directly as a Map/Set key.
 *
 * @public
 */
export type Entity = number;

/**
 * Generated from the C++ `Entity::Layout`. The split is in the ABI layout hash, so a
 * WASM binary and an SDK bundle built with different ones refuse each other.
 */
export { ENTITY_INDEX_BITS, ENTITY_GEN_BITS };
const ENTITY_INDEX_COUNT = 2 ** ENTITY_INDEX_BITS;
export const ENTITY_INDEX_MASK = ENTITY_INDEX_COUNT - 1;
export const ENTITY_GEN_MASK = (1 << ENTITY_GEN_BITS) - 1;

export function entityIndex(e: Entity): number {
    // Correct even for e > 2^31: the low bits survive the int32 coercion.
    return e & ENTITY_INDEX_MASK;
}

export function entityGeneration(e: Entity): number {
    return (e >>> ENTITY_INDEX_BITS) & ENTITY_GEN_MASK;
}

export function makeEntity(index: number, generation: number): Entity {
    // Multiply rather than `<<`: `gen << 22` goes negative in int32 for high generations.
    return (((generation & ENTITY_GEN_MASK) * ENTITY_INDEX_COUNT + (index & ENTITY_INDEX_MASK)) >>> 0) as Entity;
}

/**
 * JS-side invalid-entity sentinel. It is `0` because saved scenes use `0` for "no
 * entity"; C++ uses `0xFFFFFFFF`, so the WASM boundary translates. Prefer
 * `isValidEntity()`, which rejects both.
 */
export const INVALID_ENTITY = 0 as Entity;

export function isValidEntity(e: Entity): boolean {
    return e !== INVALID_ENTITY && e !== 0xFFFFFFFF;
}

export type TextureHandle = number;
export const INVALID_TEXTURE = 0 as TextureHandle;

export type FontHandle = number;
export const INVALID_FONT = 0 as FontHandle;

export const INVALID_MATERIAL = 0;

// =============================================================================
// Math Types
// =============================================================================

/**
 * A 2D vector in world units. Plain data, so it is what a component field holds
 * and what crosses to the engine — `v2` builds one, and `scalar`/`v2` carry the
 * operations rather than the value.
 *
 * @public
 */
export interface Vec2 {
    x: number;
    y: number;
}

/**
 * A 3D vector.
 *
 * @public
 */
export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

/**
 * Four components, for a shader uniform or a rect passed as one value.
 *
 * @public
 */
export interface Vec4 {
    x: number;
    y: number;
    z: number;
    w: number;
}

/**
 * A rotation. Stored as a quaternion because the engine composes transforms
 * with it; for 2D work, `quat`'s helpers and `quaternionToAngle2D` are the way
 * in and out of an angle.
 *
 * @public
 */
export interface Quat {
    w: number;
    x: number;
    y: number;
    z: number;
}

/**
 * A colour with straight (non-premultiplied) alpha, each channel 0..1.
 *
 * @public
 */
export interface Color {
    r: number;
    g: number;
    b: number;
    a: number;
}

// =============================================================================
// Factory Functions
// =============================================================================

export const vec2 = (x = 0, y = 0): Vec2 => ({ x, y });
export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const vec4 = (x = 0, y = 0, z = 0, w = 1): Vec4 => ({ x, y, z, w });
export const color = (r = 1, g = 1, b = 1, a = 1): Color => ({ r, g, b, a });
export const quat = (w = 1, x = 0, y = 0, z = 0): Quat => ({ w, x, y, z });
