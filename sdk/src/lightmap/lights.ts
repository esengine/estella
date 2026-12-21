// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    lights.ts
 * @brief   What a bake makes of one authored Light.
 *
 * Fills unset fields with the component's defaults; every collector reads lights through here.
 */

import { LightMobility, LightPulse, LightType } from '../wasm/wasm.generated';
import { COMPONENT_META } from './metaAccess';
import type { BakeLight } from './solve';
import { worldUnitsPerMeter } from '../ecs/worldUnits';
import { spotConeCosines } from '../render/lightAim';

/** A Light's authored fields, as loosely as a document may state them. */
export interface AuthoredLight {
    type?: number;
    color?: { r?: number; g?: number; b?: number };
    intensity?: number;
    radius?: number;
    innerRadius?: number;
    falloff?: number;
    inverseSquare?: boolean;
    innerAngle?: number;
    outerAngle?: number;
    followEnvironmentSun?: boolean;
    pulse?: number;
    mobility?: number;
    enabled?: boolean;
}

/** Why a light set Stationary or Static changes while the scene runs after all, so a bake cannot hold it still. */
export type BakeLightProblem = 'pulse' | 'environmentSun';

/**
 * What stops a light from being as still as its mobility says, or null where nothing does. The editor shows it on the
 * light and the bake reports it; either way the light is taken as realtime, so nothing it changes is frozen into a bake.
 */
export function bakeLightProblem(authored: AuthoredLight | undefined): BakeLightProblem | null {
    const v = withLightDefaults(authored);
    if ((v.mobility ?? LightMobility.Realtime) === LightMobility.Realtime || v.type === LightType.Ambient) return null;
    // A Stationary light may change its brightness: that is what the bake leaves to the frame.
    if (v.mobility === LightMobility.Static && (v.pulse ?? LightPulse.None) !== LightPulse.None) return 'pulse';
    if (v.type === LightType.Directional && v.followEnvironmentSun) return 'environmentSun';
    return null;
}

/** The bake's report of a {@link BakeLightProblem}, one sentence every collector prints alike. */
export function bakeLightProblemText(problem: BakeLightProblem): string {
    return problem === 'pulse'
        ? 'its brightness pulses, so it is baked as Realtime; set Mobility to Stationary, or Pulse to None'
        : 'it follows the environment\'s sun, which can move, so it is baked as Realtime; set Mobility to Realtime';
}

function withLightDefaults(authored: AuthoredLight | undefined): AuthoredLight {
    const meta = COMPONENT_META['Light'];
    return { ...(meta?.defaults as AuthoredLight | undefined), ...(meta?.editorDefaults as AuthoredLight | undefined), ...authored };
}

function bakeMobilityOf(v: AuthoredLight): BakeLight['mobility'] {
    if (bakeLightProblem(v)) return undefined;
    const m = v.mobility ?? LightMobility.Realtime;
    return m === LightMobility.Static ? 'static' : m === LightMobility.Stationary ? 'stationary' : undefined;
}

/** A lamp the bake places, or a contribution to the light from no direction. */
export type BakeLightContribution =
    | { lamp: BakeLight; ambient?: undefined }
    | { ambient: [number, number, number]; lamp?: undefined };

/** Where a light aims: -Z under its rotation, as the renderer reads it. */
export function bakeLightForward(q: { x: number; y: number; z: number; w: number }):
    [number, number, number] {
    const { x, y, z, w } = q;
    return [-2 * (x * z + y * w), -2 * (y * z - x * w), -(1 - 2 * (x * x + y * y))];
}

/**
 * One authored Light as the bake takes it, or null where it contributes nothing.
 * An Ambient light comes back as the term every surface receives, not a lamp.
 */
export function bakeLightOf(authored: AuthoredLight | undefined,
                            position: readonly [number, number, number],
                            rotation: { x: number; y: number; z: number; w: number },
                            linearColor = false):
    BakeLightContribution | null {
    const v = withLightDefaults(authored);
    const intensity = v.intensity ?? 1;
    if (v.enabled === false || !(intensity > 0)) return null;

    // A linear project linearizes the colour, as the frame does.
    const channel = (c: number): number => (!linearColor ? c
        : c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const rgb: [number, number, number] = [channel(v.color?.r ?? 1), channel(v.color?.g ?? 1),
                                           channel(v.color?.b ?? 1)];
    if ((v.type ?? 0) === LightType.Ambient) {
        return { ambient: [rgb[0] * intensity, rgb[1] * intensity, rgb[2] * intensity] };
    }

    const mobility = bakeMobilityOf(v);
    const kind: BakeLight['kind'] = (v.type ?? 0) === LightType.Directional ? 'directional'
        : (v.type ?? 0) === LightType.Spot ? 'spot' : 'point';
    return {
        lamp: {
            kind,
            position: [position[0], position[1], position[2]],
            direction: bakeLightForward(rotation),
            color: rgb,
            intensity,
            radius: kind === 'directional' ? undefined : (v.radius ?? 200),
            // Falloff must match the frame's.
            ...(kind === 'directional' ? {} : v.inverseSquare
                ? { metre: worldUnitsPerMeter() }
                : { innerRadius: v.innerRadius ?? 0, falloff: v.falloff ?? 1 }),
            ...spotConeCosines(v.innerAngle ?? 30, v.outerAngle ?? 45),
            ...(kind === 'directional' && v.followEnvironmentSun ? { followsEnvironmentSun: true } : {}),
            ...(mobility ? { mobility } : {}),
        },
    };
}
