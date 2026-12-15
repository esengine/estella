// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    effectSources.ts
 * @brief   Registry of effect shader sources, installed by subpath groups so unused shaders are not shipped.
 */

import { shaderParameters, type ShaderHandle } from '../render/material';
import type { PassConfig } from './PostProcessStack';

const linearGrades = new WeakSet<object>();

export function noteLinearGrade(shader: ShaderHandle): void {
    const token = shaderParameters(shader);
    if (token) linearGrades.add(token);
}

// Exposure in linear light is a positive scale. It commutes with reconstruction
// and its min/max clamp. A curve, a spatial effect or a custom shader may not.
export function canGradeBeforeUpscale(pass: PassConfig): boolean {
    const params = shaderParameters(pass.shader);
    if (!params || !linearGrades.has(params)) return false;
    // A saved grade can include every default. Compare the values at shader
    // precision so a float32 round trip does not change the rendering path.
    for (const [name, value] of pass.floatUniforms) {
        if (name === 'u_exposure') continue;
        const param = params.get(name);
        if (param?.type !== 'float' || param.ui === 'hidden' || Math.fround(value) !== Math.fround(param.default[0])) return false;
    }
    for (const [name, value] of pass.vec4Uniforms) {
        const param = params.get(name);
        if (param?.type !== 'color') return false;
        const [r, g, b, a] = param.default;
        if (value.x !== r || value.y !== g || value.z !== b || value.w !== a) return false;
    }
    return true;
}

type Factory = (...args: never[]) => unknown;
type EffectSourceGroup = 'agx' | 'atmosphere' | 'basic' | 'froxelFog' | 'gtao' | 'lens' | 'lighting' | 'localExposure' | 'starfield' | 'subsurface' | 'voxelGI';

const sourceGroups = new Map<EffectSourceGroup, Map<string, Factory>>();

/** Called by an installer with the factories belonging to one source group. */
export function registerEffectSources(group: EffectSourceGroup, sources: object): void {
    const factories = new Map<string, Factory>();
    for (const [name, fn] of Object.entries(sources)) {
        if (typeof fn === 'function') factories.set(name, fn as Factory);
    }
    sourceGroups.set(group, factories);
}

const computeSources = new Map<string, string>();

/** A compute effect's WGSL, installed with its group. */
export function registerComputeSource(name: string, source: string): void {
    computeSources.set(name, source);
}

/** The WGSL of a compute effect, read when its pass is compiled. */
export function computeSourceOf(name: string): string {
    const source = computeSources.get(name);
    if (source === undefined) {
        throw new Error(`The "${name}" compute effect is not in this package. Import esengine/fx-basic, or set the module to Include in Project Settings.`);
    }
    return source;
}

/**
 * A stand-in for one of the source objects an effect definition calls into. Typed as the real object (a type-only import, which
 * costs nothing), resolved within its source group when a method is called. The public facade can expose several groups.
 */
export function effectSourcesOf<T extends object>(...groups: EffectSourceGroup[]): T {
    return new Proxy({}, {
        get(_target, key): unknown {
            if (typeof key !== 'string') return undefined;
            return (...args: unknown[]) => {
                let fn: Factory | undefined;
                for (const group of groups) {
                    const candidate = sourceGroups.get(group)?.get(key);
                    if (!candidate) continue;
                    if (fn) throw new Error(`The post-process factory "${key}" is ambiguous across ${groups.join(', ')}.`);
                    fn = candidate;
                }
                if (!fn) {
                    throw new Error(`The post-process effect needs "${key}" from ${groups.join(', ')}, which this package does not carry. `
                        + 'Import the effect group that has it (esengine/fx-basic, esengine/fx-atmosphere, esengine/fx-lighting or esengine/fx-agx), '
                        + 'or set the module to Include in Project Settings.');
                }
                return (fn as (...a: unknown[]) => unknown)(...args);
            };
        },
    }) as T;
}
