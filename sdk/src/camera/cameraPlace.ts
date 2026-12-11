// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cameraPlace.ts
 * @brief   Where a camera pipeline stage puts a camera, said in the world and written through its parent.
 *
 * @details Every stage of CameraRig.ts decides in world space (a target is where it is in the world) and a camera under a parent
 *          holds its own transform in the parent's. These turn the one into the other, and write the world value beside it, so the
 *          stage after reads where this frame put the camera rather than where the transform system last left it.
 */
import { Transform, type TransformData } from '../ecs/component';
import { parentEntity } from '../ecs/hierarchy';
import { q } from '../math/quat';
import { renderWorldPosition } from '../render/renderWorldPosition';
import type { World } from '../ecs/world';
import type { Entity } from '../types';

type Vec3 = { x: number; y: number; z: number };
/** Puts camera `e` at the world point `p`: its own position through its parent's, and its world position beside it. */
export function placeCamera(world: World, e: Entity, camT: TransformData, p: Vec3): void {
  let parent = parentEntity(world, e);
  while (parent !== undefined && world.valid(parent) && !world.has(parent, Transform)) {
    parent = parentEntity(world, parent);
  }
  let local = p;
  if (parent !== undefined && world.valid(parent)) {
    const transform = world.get(parent, Transform);
    const at = renderWorldPosition(world, parent, transform);
    const s = transform.worldScale;
    const rotation = q.conjugate(transform.worldRotation);
    const r = q.rotate(rotation, { x: p.x - at.x, y: p.y - at.y, z: p.z - at.z });
    local = { x: r.x / (s.x || 1), y: r.y / (s.y || 1), z: r.z / (s.z || 1) };
  }
  const same = local.x === camT.position.x && local.y === camT.position.y && local.z === camT.position.z;
  if (same) return;
  world.set(e, Transform, { ...camT, position: { ...local }, worldPosition: { ...p } });
}

export interface CameraCorrection {
  parent: Entity | undefined;
  local: Vec3;
  written: Vec3;
  at: Vec3;
}

/** Remember the local pose a temporary camera stage replaces, since its parent can move before the next frame. */
export function applyCameraCorrection(world: World, e: Entity, camera: TransformData, at: Vec3, corrected: Vec3): CameraCorrection {
  const local = { ...camera.position };
  placeCamera(world, e, camera, corrected);
  return { parent: parentEntity(world, e), local, written: { ...world.get(e, Transform).position }, at: { ...at } };
}

/** Undo only a correction that still owns the camera's local translation. */
export function restoreCameraCorrection(world: World, e: Entity, correction: CameraCorrection): void {
  if (parentEntity(world, e) !== correction.parent) return;
  const camera = world.get(e, Transform);
  const same = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z;
  if (!same(camera.position, correction.written) || same(correction.local, correction.written)) return;
  world.set(e, Transform, { ...camera, position: { ...correction.local }, worldPosition: { ...correction.at } });
}
