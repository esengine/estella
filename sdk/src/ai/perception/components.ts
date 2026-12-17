// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    components.ts
 * @brief   Perception components: a `Perceiver` senses the nearest visible `PerceptionTarget` into `Perception`.
 */

import { defineComponent, defineTag } from '../../ecs/component';
import { defineEvent, type EventDef } from '../../ecs/event';
import type { Entity } from '../../types';
import type { FacingAxis } from './sense';

export interface PerceiverData {
    /** World units. */
    range: number;
    /** 360 = omnidirectional. */
    fovDegrees: number;
    facingAxis: FacingAxis;
    /**
     * Physics layers the 3D sight ray may hit; 0 = every layer. A ray from inside the observer's own body hits it
     * first and ends there, so a 3D scene casts only against the layers that block sight.
     */
    losLayers: number;
    /** A {@link Noise} is heard within `hearingRange * loudness` world units, through walls; 0 = deaf. */
    hearingRange: number;
}

export const Perceiver = defineComponent<PerceiverData>('Perceiver', {
    range: 220,
    fovDegrees: 360,
    facingAxis: 'x',
    losLayers: 0,
    hearingRange: 0,
}, {
    // Written at 100 units a metre, scaled to the project.
    worldUnitFields: ['range', 'hearingRange'],
    fields: {
        range: { min: 0, unit: 'px', category: 'Perception' },
        fovDegrees: { min: 0, max: 360, unit: '°', category: 'Perception' },
        facingAxis: { category: 'Perception', advanced: true, tooltip: "'x' is screen-right (a flat scene); '-z' is where an imported model faces." },
        losLayers: { min: 0, category: 'Perception', advanced: true, tooltip: '3D layer mask the sight ray may hit; 0 = every layer.' },
        hearingRange: { min: 0, category: 'Perception', tooltip: 'How far a noise of loudness 1 is heard, through walls; 0 = deaf.' },
    },
});

export interface PerceptionData {
    visible: boolean;
    /** 0 when none. */
    distance: number;
    /** World position. */
    targetX: number;
    targetY: number;
    targetZ: number;
    /** Unit direction observer→target. */
    dirX: number;
    dirY: number;
    dirZ: number;
    /** A noise was heard this step. */
    heard: boolean;
    noiseX: number;
    noiseY: number;
    noiseZ: number;
    /** Seconds since that noise; -1 = nothing heard yet. */
    sinceHeard: number;
}

export const Perception = defineComponent<PerceptionData>('Perception', {
    visible: false,
    distance: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    dirX: 0,
    dirY: 0,
    dirZ: 0,
    heard: false,
    noiseX: 0,
    noiseY: 0,
    noiseZ: 0,
    sinceHeard: -1,
}, {
    transient: true,
    fields: {
        visible: { advanced: true, tooltip: 'A target is seen (runtime, read-only).' },
    },
});

export const PerceptionTarget = defineTag('PerceptionTarget');

export interface NoisePayload {
    x: number;
    y: number;
    z: number;
    /** 1 = heard out to a Perceiver's `hearingRange`. */
    loudness: number;
    /** The entity that made it, which does not hear itself; 0 = no one. */
    source: Entity;
}

/** Send with `EventWriter(Noise)`; the perception step reads it the frame after, as every event is read. */
export const Noise: EventDef<NoisePayload> = defineEvent<NoisePayload>('Noise', { x: 0, y: 0, z: 0, loudness: 1, source: 0 as Entity });
