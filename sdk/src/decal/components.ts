// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    components.ts
 * @brief   What a project AUTHORS about a decal: how squarely it prints.
 *
 * The engine never reads it (the geometry is cut at creation time), so it is a
 * TypeScript component. Where it prints is the entity's Transform: its unit cube is the box.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import { DEFAULT_FACING_COSINE } from './clip';

/** The fields of the `DecalProjector` component. @experimental */
export interface DecalProjectorData {
    /** How far from facing the projector a surface may be, as a cosine: 1 accepts only
     *  what squarely faces it, 0 anything not turned away. */
    facing: number;
    /** What the last cut read, written by the baker; differing from the scene now
     *  means the decal is out of date. */
    bakedFrom: string;
}

/**
 * Declares that the entity carrying it prints its material onto what it covers,
 * as an ordinary mesh on this entity's MeshRenderer.
 *
 * @experimental
 */
export const DecalProjector: ComponentDef<DecalProjectorData> = defineComponent<DecalProjectorData>(
    'DecalProjector',
    { facing: DEFAULT_FACING_COSINE, bakedFrom: '' },
    {
        fields: {
            facing: { min: -1, max: 1, step: 0.05,
                      tooltip: 'How squarely a surface must face the projector to take the decal.' },
            bakedFrom: { advanced: true, tooltip: 'What the last cut read.' },
        },
    },
);
