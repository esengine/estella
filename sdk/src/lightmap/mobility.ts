// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    mobility.ts
 * @brief   Whether a bake can hold an object still.
 *
 * A baked object that moves keeps the light of where it started. The physics
 * components decide what moves; both collectors read the rule from here.
 */

import { BodyType } from '../wasm/wasm.generated';

/** What an entity's physics components say about whether it stays put. */
export interface BakeMobility {
    /** It carries a CharacterController3D, which exists to walk. */
    characterController?: boolean;
    /** Its RigidBody3D's `bodyType`, when it has one. */
    bodyType?: BodyType;
}

/** True where a bake may light this object, false where a probe volume must. No physics means static. */
export function bakeHoldsStill(mobility: BakeMobility): boolean {
    if (mobility.characterController) return false;
    return mobility.bodyType === undefined || mobility.bodyType === BodyType.Static;
}

/** A component as a scene document states it. */
export interface BakeComponentLike {
    type: string;
    data?: unknown;
}

/** What a bake takes a mesh-drawing entity to be, read off its components. */
export interface BakeReceiver {
    /** False where the simulation moves it: a probe volume lights it rather than an atlas patch. */
    holdsStill: boolean;
    /** Its renderer is lit, so the frame adds lamps to it and its patch holds what the frame does not add. */
    realtimeDirect: boolean;
    /** Its renderer draws both faces. */
    twoSided: boolean;
    /** Its renderer casts shadows; one that does not stops no light in a bake either, as it stops none in the frame. */
    castsShadows: boolean;
}

/**
 * The one reading of an entity as a lightmap receiver, for every collector (the editor's and the command line's).
 * A RigidBody3D with no bodyType stated takes the component's default, dynamic.
 */
export function bakeReceiverOf(components: readonly BakeComponentLike[]): BakeReceiver {
    const data = (type: string): Record<string, unknown> | undefined =>
        components.find((c) => c.type === type)?.data as Record<string, unknown> | undefined;
    const mesh = data('MeshRenderer');
    const body = components.some((c) => c.type === 'RigidBody3D') ? data('RigidBody3D') ?? {} : undefined;
    return {
        holdsStill: bakeHoldsStill({
            characterController: components.some((c) => c.type === 'CharacterController3D'),
            bodyType: body ? (typeof body.bodyType === 'number' ? body.bodyType : BodyType.Dynamic) : undefined,
        }),
        realtimeDirect: mesh?.lit === true,
        twoSided: mesh?.cullBackfaces === false,
        castsShadows: mesh?.castShadows !== false,
    };
}
