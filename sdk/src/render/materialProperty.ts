// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Vec2, Vec3, Vec4 } from '../types';

/**
 * A material property supplies either a texture reference or a uniform value. Unsupported values leave the parent in effect.
 * A vector or a colour is an object ({x, y, z, w} or {r, g, b, a}) or a list of two to four numbers, as a centre is most often
 * written: `[x, y, z]`. `kind` is the parameter's declared type where known: three numbers for a `color` are an opaque one.
 */
export function readMaterialProperty(value: unknown, kind?: string): string | number | Vec2 | Vec3 | Vec4 | undefined {
    if (typeof value === 'string' || typeof value === 'number') return value;
    if (Array.isArray(value)) {
        if (value.length < 2 || value.length > 4 || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
        const [x, y, z, w] = value as number[];
        if (value.length === 2) return { x: x!, y: y! };
        if (value.length === 3) return kind === 'color' ? { x: x!, y: y!, z: z!, w: 1 } : { x: x!, y: y!, z: z! };
        return { x: x!, y: y!, z: z!, w: w! };
    }
    if (!value || typeof value !== 'object') return;
    const obj = value as Record<string, number>;
    if ('r' in obj) return { x: obj.r ?? 0, y: obj.g ?? 0, z: obj.b ?? 0, w: obj.a ?? 1 };
    if ('w' in obj) return { x: obj.x ?? 0, y: obj.y ?? 0, z: obj.z ?? 0, w: obj.w ?? 0 };
    if ('z' in obj) return { x: obj.x ?? 0, y: obj.y ?? 0, z: obj.z ?? 0 };
    if ('y' in obj) return { x: obj.x ?? 0, y: obj.y ?? 0 };
    return undefined;
}
