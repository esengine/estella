// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Entity } from '../../types';
import type { World } from '../../ecs/world';
import type { UICameraData } from '../core/ui-camera-info';
import type { ScreenOverlayData } from '../core/screen-overlay';
import { worldEngineApi } from '../../ecs/bridge/engineApi';
import { screenToWorld, projectWorldPoint, createInvVPCache, screenRay,
  cameraScreenToWorld, cameraScreenRay, clipRayToProjection, projectCameraPoint, type WorldRay } from './math';

const NO_HIT = 0xffffffff;
const INACTIVE_RAY: WorldRay = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 0 } };
const vpCache = createInvVPCache();
const overlayCache = createInvVPCache();

export function screenToUiWorld(camera: UICameraData, screenGLX: number, screenGLY: number): { x: number; y: number } {
  return cameraScreenToWorld(camera, vpCache, screenGLX, screenGLY);
}

/**
 * The world ray a screen point names, through the UI camera.
 *
 * @details {@link screenToUiWorld} answers with this ray meeting ONE plane, which
 *          picking cannot use: a mesh is a solid and a sprite stands at any depth.
 */
export function uiPointerRay(camera: UICameraData, screenGLX: number, screenGLY: number): WorldRay {
  return cameraScreenRay(camera, vpCache, screenGLX, screenGLY);
}

/**
 * The LAYOUT point a screen pixel names, through the same matrix the overlay
 * draws with — the same one, not an equivalent one. Two derivations agree until
 * either gains a case, and the symptom then is a HUD that looks right and clicks
 * somewhere else.
 */
export function screenToUiLayout(
  overlay: ScreenOverlayData, screenGLX: number, screenGLY: number,
): { x: number; y: number } {
  overlayCache.update(overlay.projection);
  const invVP = overlayCache.getInverse(overlay.projection);
  return screenToWorld(screenGLX, screenGLY, invVP,
                       overlay.vpX, overlay.vpY, overlay.vpW, overlay.vpH);
}

/** The layout-domain ray a screen point names — {@link screenToUiLayout}'s
 *  answer as the ray a pick needs, since a UI node stands at its own z. */
export function uiLayoutRay(
  overlay: ScreenOverlayData, screenGLX: number, screenGLY: number,
): WorldRay {
  overlayCache.update(overlay.projection);
  const invVP = overlayCache.getInverse(overlay.projection);
  return clipRayToProjection(screenRay(screenGLX, screenGLY, invVP,
    overlay.vpX, overlay.vpY, overlay.vpW, overlay.vpH), overlay.projection);
}

/**
 * The pointer, in the coordinates @p entity's own transform lives in.
 *
 * A UI system that subtracts a pointer from a transform — a drag, a slider's
 * fraction, a caret — needs the two in one domain, and which domain that is
 * depends on the entity.
 */
export function uiPointerFor(
  world: PickableWorld,
  entity: Entity,
  camera: UICameraData,
  overlay: ScreenOverlayData,
): { x: number; y: number } {
  return isScreenEntity(world, entity)
    ? { x: overlay.pointerX, y: overlay.pointerY }
    : { x: camera.worldMouseX, y: camera.worldMouseY };
}

/** Ray through a sampled framebuffer point in the entity's draw domain. */
export function uiPointerRayFor(
  world: PickableWorld, entity: Entity, camera: UICameraData, overlay: ScreenOverlayData,
  { screenX, screenY }: { screenX: number; screenY: number },
): WorldRay | null {
  if (isScreenEntity(world, entity)) return overlay.active ? uiLayoutRay(overlay, screenX, screenY) : null;
  return camera.valid ? uiPointerRay(camera, screenX, screenY) : null;
}

/** Resolve a sampled framebuffer point at an entity's depth in its draw domain. */
export function uiPointerAtDepth(
  world: PickableWorld, entity: Entity, camera: UICameraData, overlay: ScreenOverlayData,
  z: number, sample?: { screenX: number; screenY: number },
): { x: number; y: number } | null {
  if (!sample) return uiPointerFor(world, entity, camera, overlay);
  const ray = uiPointerRayFor(world, entity, camera, overlay, sample);
  if (!ray || Math.abs(ray.dir.z) <= 1e-9) return null;
  const distance = (z - ray.origin.z) / ray.dir.z;
  if (!Number.isFinite(distance) || distance < 0 || distance > (ray.maxDistance ?? Infinity)) return null;
  return { x: ray.origin.x + distance * ray.dir.x, y: ray.origin.y + distance * ray.dir.y };
}

/** Whether @p entity is laid out on the screen rather than in the world — the
 *  engine's own answer (UISystem::screenDomain), never a second derivation. */
export function isScreenEntity(world: PickableWorld, entity: Entity): boolean {
  const c = core(world);
  return c?.engine.ui_isScreenDomain?.(c.registry, entity as number) ?? false;
}

/** A layout point's pixel on the surface, through the overlay's own projection —
 *  the forward of {@link screenToUiLayout}, for anchoring something the OS draws
 *  (an IME candidate window) under something the engine drew. */
export function uiLayoutToScreen(
  overlay: ScreenOverlayData, x: number, y: number,
): { x: number; y: number } {
  const p = projectWorldPoint(x, y, 0, overlay.projection,
                              overlay.vpX, overlay.vpY, overlay.vpW, overlay.vpH);
  return { x: p.x, y: p.y };
}

export function uiWorldToScreen(camera: UICameraData, worldX: number, worldY: number): { x: number; y: number } {
  const p = projectCameraPoint(camera, worldX, worldY, 0);
  return { x: p.x, y: p.y };
}

/**
 * What picking asks of a world: the two accessors that reach the engine core.
 * Named as a subset so a host holding a narrowed view of the world can still
 * pick, without the helpers claiming to need the rest of it.
 */
export type PickableWorld = Pick<World, 'getCppRegistry' | 'getWasmModule'>;

/** The engine and the registry behind a world, or null when either is absent. */
function core(world: PickableWorld) {
  const engine = worldEngineApi(world);
  const registry = world.getCppRegistry();
  return engine && registry ? { engine, registry } : null;
}

/**
 * The topmost **interactable** entity along a pointer ray — the same raycast the
 * interaction system runs, so a custom cursor agrees with the built-in one.
 * A query: what a press or a hover MEANS is the interaction system's business.
 */
export function uiHitTestWorld(
  world: PickableWorld, ray: WorldRay, screenRay?: WorldRay,
): Entity | null {
  return hitWithRays(world, ray, screenRay);
}

function hitWithRays(world: PickableWorld, ray: WorldRay | null, screenRay?: WorldRay | null): Entity | null {
  const activeRay = ray ?? screenRay;
  if (!activeRay) return null;
  const c = core(world);
  if (!c || !(c.engine.uiHitTest_getHitEntityInWorld || c.engine.uiHitTest_getHitEntity)) return null;
  // Two rays when the caller has a screen: each entity is tested through the
  // projection it was drawn with. One ray is the older core's only question, and
  // the right answer to it while the two domains coincide.
  const updateDomains = c.engine.uiHitTest_updateDomains;
  const clipped = !!c.engine.uiHitTest_updateClippedDomains
    && (ray?.maxDistance !== undefined || screenRay?.maxDistance !== undefined);
  if (clipped) {
    const worldRay = ray ?? INACTIVE_RAY;
    const screen = (screenRay === undefined ? ray : screenRay) ?? INACTIVE_RAY;
    c.engine.uiHitTest_updateClippedDomains!(c.registry,
      worldRay.origin.x, worldRay.origin.y, worldRay.origin.z, worldRay.dir.x, worldRay.dir.y, worldRay.dir.z, worldRay.maxDistance ?? -1,
      screen.origin.x, screen.origin.y, screen.origin.z, screen.dir.x, screen.dir.y, screen.dir.z, screen.maxDistance ?? -1);
  } else if (screenRay !== undefined && updateDomains) {
    const worldRay = ray ?? INACTIVE_RAY;
    const screen = screenRay ?? INACTIVE_RAY;
    c.engine.uiHitTest_updateDomains!(c.registry,
                                      worldRay.origin.x, worldRay.origin.y, worldRay.origin.z,
                                      worldRay.dir.x, worldRay.dir.y, worldRay.dir.z,
                                      screen.origin.x, screen.origin.y, screen.origin.z,
                                      screen.dir.x, screen.dir.y, screen.dir.z);
  } else if (c.engine.uiHitTest_update) {
    c.engine.uiHitTest_update(c.registry,
                              activeRay.origin.x, activeRay.origin.y, activeRay.origin.z,
                              activeRay.dir.x, activeRay.dir.y, activeRay.dir.z);
  } else {
    return null;
  }
  const hit = c.engine.uiHitTest_getHitEntityInWorld
    ? c.engine.uiHitTest_getHitEntityInWorld(c.registry)
    : c.engine.uiHitTest_getHitEntity!();
  if (hit === NO_HIT) return null;
  // Older cores can still report a hit in an inactive domain. Check their answer when they expose domain membership.
  if (!clipped && screenRay !== undefined && (!ray || (!screenRay && !updateDomains)) && c.engine.ui_isScreenDomain
    && c.engine.ui_isScreenDomain(c.registry, hit) !== Boolean(screenRay)) return null;
  return hit;
}

function containsPixel(viewport: Pick<UICameraData, 'vpX' | 'vpY' | 'vpW' | 'vpH'>, x: number, y: number): boolean {
  return x >= viewport.vpX && x < viewport.vpX + viewport.vpW
    && y >= viewport.vpY && y < viewport.vpY + viewport.vpH;
}

/**
 * What the GAME's pointer would hit at framebuffer pixel (@p screenGLX, @p screenGLY)
 * — the interaction system's own question, so anything that synthesises a click
 * (an automation driver) is refused exactly where a player's would land
 * elsewhere: a subtree under `pointerEvents: None` passes the pointer through.
 * Unlike {@link uiPickWorld}, the editor's selection pick, which sees everything.
 */
export function uiHitAtScreen(
  world: PickableWorld, camera: UICameraData, overlay: ScreenOverlayData,
  screenGLX: number, screenGLY: number,
): Entity | null {
  const worldRay = camera.valid && containsPixel(camera, screenGLX, screenGLY)
    ? uiPointerRay(camera, screenGLX, screenGLY) : null;
  const screenRay = overlay.active && containsPixel(overlay, screenGLX, screenGLY)
    ? uiLayoutRay(overlay, screenGLX, screenGLY) : null;
  return hitWithRays(world, worldRay, screenRay);
}

/** Editor pick: topmost UI entity under the point, regardless of Interactable. */
export function uiPickWorld(world: PickableWorld, worldX: number, worldY: number): Entity | null {
  const c = core(world);
  if (!c?.engine.uiHitTest_pick) return null;
  const hit = c.engine.uiHitTest_pick(c.registry, worldX, worldY);
  return hit === NO_HIT ? null : hit;
}

/** All editor-pickable UI entities under the point, most specific first. */
export function uiPickAllWorld(world: PickableWorld, worldX: number, worldY: number): Entity[] {
  const c = core(world);
  if (!c?.engine.uiHitTest_pickAll || !(c.engine.uiHitTest_pickResultInWorld || c.engine.uiHitTest_pickResult)) return [];
  return readPickResults(c, c.engine.uiHitTest_pickAll(c.registry, worldX, worldY));
}

function readPickResults(c: NonNullable<ReturnType<typeof core>>, count: number): Entity[] {
  const out: Entity[] = [];
  for (let i = 0; i < count; i++) {
    const e = c.engine.uiHitTest_pickResultInWorld
      ? c.engine.uiHitTest_pickResultInWorld(c.registry, i)
      : c.engine.uiHitTest_pickResult!(i);
    if (e !== NO_HIT) out.push(e);
  }
  return out;
}

function pickUiDomain(world: PickableWorld, view: UICameraData | ScreenOverlayData, x: number, y: number): Entity[] {
  const c = core(world);
  if (!c || !(c.engine.uiHitTest_pickResultInWorld || c.engine.uiHitTest_pickResult)) return [];
  const screen = 'projection' in view;
  if (c.engine.uiHitTest_pickAllRay) {
    const ray = screen ? uiLayoutRay(view, x, y) : uiPointerRay(view, x, y);
    const count = c.engine.uiHitTest_pickAllRay(c.registry, screen, ray.origin.x, ray.origin.y, ray.origin.z,
      ray.dir.x, ray.dir.y, ray.dir.z, ray.maxDistance ?? -1);
    return readPickResults(c, count);
  }
  if (!c.engine.uiHitTest_pickAll) return [];
  const point = screen ? screenToUiLayout(view, x, y) : screenToUiWorld(view, x, y);
  return readPickResults(c, c.engine.uiHitTest_pickAll(c.registry, point.x, point.y))
    .filter(hit => (c.engine.ui_isScreenDomain?.(c.registry, hit) ?? false) === screen);
}

/** Selectable UI at a framebuffer pixel, with screen controls before world controls. */
export function* uiPickAllAtScreen(
  world: PickableWorld, x: number, y: number,
  camera: UICameraData | null | undefined, overlay: ScreenOverlayData | undefined,
): IterableIterator<Entity> {
  if (overlay?.active && containsPixel(overlay, x, y)) yield* pickUiDomain(world, overlay, x, y);
  if (camera?.valid && containsPixel(camera, x, y)) yield* pickUiDomain(world, camera, x, y);
}
