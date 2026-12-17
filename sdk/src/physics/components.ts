// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    components.ts
 * @brief   2D physics declarations (components, shapes, pure helpers), no solver.
 *
 * Not a build entry: rolldown would copy the shared declarations into a second chunk. check-core-carries-options
 * reads this list to tell a declaration from a solver.
 */
export * from './PhysicsComponents';
export * from './ColliderShape2D';
export * from './polygonHull2D';
export * from './polygonDecompose2D';
export {
    CharacterController2D, moveAndSlide,
    type CharacterController2DData, type SlideHit, type SlideCast,
    type MoveAndSlideParams, type MoveAndSlideResult,
} from './CharacterController2D';
export { PlatformerController2D, type PlatformerController2DData } from './PlatformerController2D';
