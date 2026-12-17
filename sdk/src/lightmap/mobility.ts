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
