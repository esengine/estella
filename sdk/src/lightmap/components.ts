// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    components.ts
 * @brief   The authored bake settings of a scene, and the fingerprint of its last bake.
 *
 * A TypeScript component: the engine never reads it, since baking happens at authoring time.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import { BAKE_DEFAULTS } from './bake';

/** The fields of the `BakedLighting` component. @experimental */
export interface BakedLightingData {
    /** Side of the square atlas, in texels. */
    atlasSize: number;
    /** Texels per world unit; a unit is a design pixel. */
    texelsPerUnit: number;
    /** How many times light is allowed to reflect. Zero is direct light only. */
    bounces: number;
    /** Rays each lumel gathers per bounce. */
    samples: number;
    /** Directions each probe gathers, over the whole sphere. */
    probeSamples: number;
    /** Bake probes without the sky, plus how much sky each sees, so the frame's live sky lights them. */
    skyOcclusion: boolean;
    /** Brick sizes a probe volume may use: 1 is dense; 2 to 4 keep the spacing only near geometry and
     *  space the air at 2, 4 or 8 times it. */
    probeLevels: number;
    /** Fingerprint of what the last bake was of; empty until one runs. A mismatch means
     *  the light is stale. Not `readonly`: the baker writes it, not the engine. */
    bakedFrom: string;
}

/**
 * Declares how the scene is baked and what its light was baked from. Presence is
 * not a switch; it gives the settings one home and makes staleness checkable.
 *
 * @experimental
 */
export const BakedLighting: ComponentDef<BakedLightingData> = defineComponent<BakedLightingData>(
    'BakedLighting',
    {
        atlasSize: BAKE_DEFAULTS.atlasSize,
        texelsPerUnit: BAKE_DEFAULTS.texelsPerUnit,
        bounces: BAKE_DEFAULTS.bounces,
        samples: BAKE_DEFAULTS.samples,
        probeSamples: BAKE_DEFAULTS.probeSamples,
        skyOcclusion: BAKE_DEFAULTS.skyOcclusion,
        probeLevels: BAKE_DEFAULTS.probeLevels,
        bakedFrom: '',
    },
    {
        fields: {
            atlasSize: { min: 64, step: 64, tooltip: 'Side of the square atlas, in texels.' },
            texelsPerUnit: { min: 0.01, step: 0.05, unit: 'tx/wu',
                             tooltip: 'How finely a surface is lit. A world unit is a design pixel.' },
            bounces: { min: 0, max: 16, tooltip: 'How many times light may reflect. 0 = direct only. An enclosed room of light walls needs 8 or more, or it bakes too dark.' },
            samples: { min: 1, tooltip: 'Rays each lumel gathers per bounce.' },
            probeSamples: { min: 1, tooltip: 'Directions each probe gathers, over the whole sphere.' },
            skyOcclusion: { tooltip: 'Probes keep how much sky they see, not the sky itself: the sky in play (a live Sky Atmosphere, a weather) lights them through it, so rooms stay dark.' },
            probeLevels: { min: 1, max: 4, step: 1, tooltip: 'Brick sizes a probe volume may use. 1 = a probe at every spacing; more keeps that spacing near geometry only and samples the open air coarser, with far fewer probes.' },
            bakedFrom: { advanced: true, tooltip: 'Fingerprint of the inputs the last bake read.' },
        },
    },
);
