// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    EditorView.ts
 * @brief   The editor-only viewport camera, never serialized or part of the scene.
 *
 * While `active` it replaces the scene's cameras for drawing and screen/world queries. All angles zero is the
 * head-on 2D view.
 */
import { defineResource } from '../ecs/resource';
import { invertViewOrbit } from '../math/mat4';
import type { Entity, Vec3 } from '../types';

/** What the editor's own view shows where nothing is drawn. Straight RGB, 0..1. */
export interface EditorViewBackdrop {
  /** The ground the scene is laid on, as authored (sRGB). */
  color: [number, number, number];
  /** What it lifts toward at the horizon of a perspective view, in the frame's own colour space as the grid's colours are. */
  horizon: [number, number, number];
}

export interface EditorViewData {
  /** When true, the framebuffer + screen<->world use this view, not scene cameras. */
  active: boolean;
  /** World-space point the view looks at and turns around. */
  x: number;
  y: number;
  /** Depth of that point. Zero is the 2D plane, where a project that never
   *  leaves it stays. */
  z: number;
  /** Half-height of the view in world units (zoom; smaller = more zoomed in). */
  orthoSize: number;
  /**
   * `false` (default) is the 2D view: orthographic, zoom is `orthoSize`, depth unseen. `true` previews the scene as
   * a perspective game camera would, the only way to see 2.5D content while authoring it. The view keeps its OWN
   * projection rather than following the scene's camera: an orthographic view of a perspective scene is a working
   * mode (a top-down or side elevation); what the game will look like is the Game view's job.
   */
  perspective: boolean;
  /** Vertical field of view in degrees, used only when `perspective`. */
  fov: number;
  /**
   * Camera distance along +z, used only when `perspective`. This is what zoom
   * moves in that mode — a perspective view cannot zoom by widening a box, and
   * changing the fov instead would alter the projection the user is previewing.
   */
  distance: number;
  /**
   * Where the eye stands relative to the focus (x, y): yaw about world +Y, pitch
   * above the xz plane, in DEGREES like `fov`. Both zero is the head-on 2D view,
   * and every 2D projection stays exactly what it was there — orbiting is what a
   * 3D scene needs to be looked at, not a different camera.
   */
  yaw: number;
  pitch: number;
  /**
   * Aspect ratio the editor lays UI out against, so the editor previews how UI adapts
   * on a simulated device: `> 0` fits the design resolution into this aspect (the device
   * simulator), `0` uses the authored design aspect — WYSIWYG at the design resolution.
   * Editor-only; scene cameras (shipped games) ignore it. See uiLayoutRect.
   */
  uiPreviewAspect: number;
  /**
   * Where parallax layers sit in this view. `true` (default) places them as the scene's game camera would: panning
   * or zooming the view leaves them still, and moving the game camera moves them as play will. `false` shows them
   * where they were authored, as if that camera stood at the world origin. Either way the view's own eye has no say.
   */
  parallaxPreview: boolean;
  /**
   * `false` leaves the screen's UI out of this view. The editor shows a screen Canvas in the scene, at its design box, so
   * it can be laid out over what it covers; a still of the world itself (a view from a place, a sheet of sides) is not
   * that, and a HUD there is a board floating in the sky. Absent is shown.
   */
  screenUi?: boolean;
  /**
   * Drawn in place of an empty canvas's black, so an empty scene is not a void. A Canvas with a background colour of its
   * own keeps it, and a sky covers it. Absent clears to the canvas's colour, as a game camera does.
   */
  backdrop?: EditorViewBackdrop;
}

export const DEFAULT_EDITOR_VIEW: EditorViewData = {
  active: false, x: 0, y: 0, z: 0, orthoSize: 360, uiPreviewAspect: 0, parallaxPreview: true,
  // Off by default so existing projects open on the same view.
  perspective: false, fov: 60, distance: 1000, yaw: 0, pitch: 0,
};

type ClearColor = { x: number; y: number; z: number; w: number };

/** The view's backdrop when it is what shows behind the scene: null when there is none, or the canvas has a colour of its own. @internal */
export function editorViewShownBackdrop(view: EditorViewData, canvas: ClearColor | undefined): EditorViewBackdrop | null {
  if (!view.active || !view.backdrop) return null;
  return canvas && (canvas.x > 0 || canvas.y > 0 || canvas.z > 0) ? null : view.backdrop;
}

/**
 * Half-height in world units of what the view sees on the z = 0 plane: `orthoSize` when orthographic, the
 * frustum cross-section at the focus in perspective. Use this rather than `orthoSize`.
 */
export function editorViewHalfHeight(view: EditorViewData): number {
  return view.perspective
    ? Math.tan((view.fov * Math.PI) / 180 / 2) * view.distance
    : view.orthoSize;
}

/** {@link editorViewHalfHeight} with the panel aspect applied — the visible world rect. */
export function editorViewHalfExtent(
  view: EditorViewData, aspect: number,
): { halfW: number; halfH: number } {
  const halfH = editorViewHalfHeight(view);
  return { halfW: halfH * (aspect > 0 ? aspect : 1), halfH };
}

/**
 * World units per screen pixel at @p at — what a thing drawn at a fixed number of
 * pixels measures in the world where it stands. Orthographically the same
 * everywhere; in perspective it grows with the distance along the view axis, which
 * is the axis the projection divides by. Without @p at, the focus answers.
 */
export function editorViewWorldPerPixel(
  view: EditorViewData, heightPx: number, at?: Vec3,
): number {
  const base = heightPx > 0 ? (2 * editorViewHalfHeight(view)) / heightPx : 0;
  const standoff = editorViewStandoff(view);
  if (!view.perspective || !at || standoff <= 0) return base;
  const eye = editorViewEye(view);
  const f = editorViewBasis(view).forward;
  const along = (at.x - eye.x) * f.x + (at.y - eye.y) * f.y + (at.z - eye.z) * f.z;
  // Behind the eye, fall back to the focus's scale so a marker stays clickable.
  return along > 0 ? base * (along / standoff) : base;
}

/**
 * Zoom the view until it sees @p halfH world units of height, writing whichever
 * field this projection zooms with. The inverse of {@link editorViewHalfHeight},
 * so "frame this" and "how big is what I see" cannot disagree.
 */
export function setEditorViewHalfHeight(view: EditorViewData, halfH: number): void {
  if (view.perspective) {
    const t = Math.tan((view.fov * Math.PI) / 180 / 2);
    view.distance = t > 0 ? halfH / t : halfH;
  } else {
    view.orthoSize = halfH;
  }
}

export const EditorView = defineResource<EditorViewData>({ ...DEFAULT_EDITOR_VIEW }, 'EditorView');

/** Effective editor-eye state for owners of generated visuals. The edit host supplies
 * runtime handles from the current scene, including owners hidden by an ancestor. */
export const EditorHiddenEntities = defineResource<ReadonlySet<Entity> | null>(null, 'EditorHiddenEntities');

/**
 * True when the view is turned away from the head-on 2D one. Absent angles read
 * as zero: a workspace saved before this existed, or a partial view an embedder
 * hands in, is the 2D view — not an orbit by NaN.
 */
export function editorViewIsOrbited(view: EditorViewData): boolean {
  return (view.yaw ?? 0) !== 0 || (view.pitch ?? 0) !== 0;
}

/** A world axis as it points on screen: a unit direction (y down, as screens are)
 *  plus how far it leans toward the eye — `1` straight at it, `-1` straight away. */
export interface ScreenAxis {
  dx: number;
  dy: number;
  depth: number;
}

/**
 * Where the world axes point on screen for this view. Read off the very basis the
 * camera is built from, so an indicator drawn from it cannot disagree with what is
 * rendered — a second copy of the rotation is exactly how those two drift apart.
 */
export function editorViewAxes(view: EditorViewData): { x: ScreenAxis; y: ScreenAxis; z: ScreenAxis } {
  const m = orbitMatrix(view);
  // Column c of the view matrix is a world axis in view space.
  const axis = (c: number): ScreenAxis => ({ dx: m[c], dy: -m[c + 1], depth: m[c + 2] });
  return { x: axis(0), y: axis(4), z: axis(8) };
}

// The one place yaw/pitch become a basis; everything below reads its rows.
function orbitMatrix(view: EditorViewData): Float32Array {
  const rad = Math.PI / 180;
  return invertViewOrbit(0, 0, 0, (view.yaw ?? 0) * rad, (view.pitch ?? 0) * rad, 0);
}

/** The view's own axes as world directions — unit, and right-handed with forward. */
export interface EditorViewBasis {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

/**
 * Where the view's right / up / forward point in the world.
 *
 * A drag is a screen direction, and this is what it means in world terms. Read
 * off the very matrix the camera is built from, so navigation cannot move along
 * axes the picture was not drawn with.
 */
export function editorViewBasis(view: EditorViewData): EditorViewBasis {
  const m = orbitMatrix(view);
  return {
    right: { x: m[0], y: m[4], z: m[8] },
    up: { x: m[1], y: m[5], z: m[9] },
    forward: { x: -m[2], y: -m[6], z: -m[10] },
  };
}

/**
 * How far the eye stands off the focus. A perspective eye has to stand
 * somewhere, and so does an orbited orthographic one; head-on 2D does not.
 */
export function editorViewStandoff(view: EditorViewData): number {
  return view.perspective || editorViewIsOrbited(view) ? view.distance : 0;
}

/**
 * How far the view's volume reaches, from the EYE — which stands off what it is
 * looking at, and spends that stand-off before the scene begins. So the reach past
 * the focus is constant and the stand-off is added to it; a head-on orthographic
 * eye, which has none, is left with exactly the reach it always had.
 */
export function editorViewClipFar(view: EditorViewData): number {
  return editorViewStandoff(view) + EDITOR_VIEW_REACH;
}

/**
 * Where the volume begins, from the eye. Zero orthographically — that projection
 * builds a symmetric box and ignores it. Depth resolution goes as distance² over
 * near, and the stand-off IS the distance, so how close the near plane may sit is
 * a question about the zoom. The floor is what answers at a close-up eye.
 */
export function editorViewClipNear(view: EditorViewData): number {
  return view.perspective
    ? Math.max(EDITOR_VIEW_NEAR_FLOOR, editorViewStandoff(view) * EDITOR_VIEW_NEAR_FRACTION)
    : 0;
}

/** How far past what the view is looking at its volume extends. */
const EDITOR_VIEW_REACH = 100000;
/** The near plane as a fraction of the stand-off, and the closest it ever sits. */
const EDITOR_VIEW_NEAR_FRACTION = 1e-3;
const EDITOR_VIEW_NEAR_FLOOR = 0.1;

/** Where the eye stands in world space. */
export function editorViewEye(view: EditorViewData): Vec3 {
  const m = orbitMatrix(view);
  const d = editorViewStandoff(view);
  return {
    x: view.x + m[2] * d,
    y: view.y + m[6] * d,
    z: (view.z ?? 0) + m[10] * d,
  };
}

export function editorViewpoint(view: EditorViewData): Vec3 | null {
  if (!view.active) return null;
  return view.perspective ? editorViewEye(view) : { x: view.x, y: view.y, z: view.z ?? 0 };
}

/**
 * Move the focus by an offset in the view's OWN axes, in world units.
 *
 * Every navigation that is not a turn is this: a drag, a zoom about the cursor,
 * a dolly. Expressing them here is what keeps them from each picking a world
 * plane of their own, which is only the same answer while the eye is head-on.
 */
export function moveEditorViewFocus(
  view: EditorViewData, right: number, up: number, forward = 0,
): void {
  const b = editorViewBasis(view);
  view.x += b.right.x * right + b.up.x * up + b.forward.x * forward;
  view.y += b.right.y * right + b.up.y * up + b.forward.y * forward;
  view.z = (view.z ?? 0) + b.right.z * right + b.up.z * up + b.forward.z * forward;
}

/**
 * How much of the screen's two axes an axis-aligned box of half-size @p half
 * covers, in world units — what "fit this in the frame" has to measure.
 */
export function editorViewBoxExtent(
  view: EditorViewData, half: Vec3,
): { right: number; up: number } {
  const b = editorViewBasis(view);
  const along = (a: Vec3): number =>
    Math.abs(a.x) * half.x + Math.abs(a.y) * half.y + Math.abs(a.z) * half.z;
  return { right: along(b.right), up: along(b.up) };
}

/** A world axis, as an index into (x, y, z). */
export type WorldAxis = 0 | 1 | 2;

/** The world plane a view works on, through the origin: the two axes that run in
 *  it, and the one it is normal to. */
export interface EditorWorkPlane {
  u: WorldAxis;
  v: WorldAxis;
  normal: WorldAxis;
}

/**
 * The plane the grid is drawn on: ground for a perspective view, the 2D content plane otherwise. It depends on the
 * view mode only, so it never changes during an orbit.
 */
export function editorViewGridPlane(view: EditorViewData): EditorWorkPlane {
  return view.perspective
    ? { u: 0, v: 2, normal: 1 }
    : { u: 0, v: 1, normal: 2 };
}

/**
 * The plane a GESTURE acts on: {@link editorViewGridPlane}, handed over to the
 * plane the eye most faces where it would otherwise look along it — a drag on a
 * plane seen edge-on turns a pixel of cursor travel into unbounded world motion.
 * Input only; the grid asks the other one.
 */
export function editorViewWorkPlane(view: EditorViewData): EditorWorkPlane {
  const nominal = editorViewGridPlane(view);
  const screen = editorViewAxes(view);
  const depth = (a: WorldAxis): number =>
    Math.abs((a === 0 ? screen.x : a === 1 ? screen.y : screen.z).depth);
  if (depth(nominal.normal) >= PLANE_SEEN_MIN) return nominal;
  const normal = ([0, 1, 2] as WorldAxis[]).reduce((best, a) => (depth(a) > depth(best) ? a : best), 0);
  const [u, v] = ([0, 1, 2] as WorldAxis[]).filter((a) => a !== normal);
  return { u: u!, v: v!, normal };
}

/** How square-on a plane must be to be the one worked on — about 6° off edge-on. */
const PLANE_SEEN_MIN = 0.1;

/**
 * The work-plane axis a screen direction names, with the sign pointing that way —
 * what "right" and "up" mean for a gesture on that plane. `right` resolves first
 * and `up` takes the plane's other axis, so the pair is never one axis twice.
 * Head-on: +X right, +Y up.
 */
export function screenWorkAxes(
  view: EditorViewData,
): { right: { axis: WorldAxis; sign: number }; up: { axis: WorldAxis; sign: number } } {
  const plane = editorViewWorkPlane(view);
  const screen = editorViewAxes(view);
  const of = (a: WorldAxis): ScreenAxis => (a === 0 ? screen.x : a === 1 ? screen.y : screen.z);
  const candidates: WorldAxis[] = [plane.u, plane.v];
  // Screen y runs down: up is negative dy.
  const score = (a: WorldAxis, sign: number, dir: 'right' | 'up'): number =>
    sign * (dir === 'right' ? of(a).dx : -of(a).dy);
  const best = (axes: WorldAxis[], dir: 'right' | 'up'): { axis: WorldAxis; sign: number } => {
    let out = { axis: axes[0]!, sign: 1 };
    let top = -Infinity;
    for (const a of axes) {
      for (const sign of [1, -1]) {
        const v = score(a, sign, dir);
        if (v > top) { top = v; out = { axis: a, sign }; }
      }
    }
    return out;
  };
  const right = best(candidates, 'right');
  const up = best(candidates.filter((a) => a !== right.axis), 'up');
  return { right, up };
}

/** A world axis as a unit vector. */
export function worldAxisVector(axis: WorldAxis): Vec3 {
  return { x: axis === 0 ? 1 : 0, y: axis === 1 ? 1 : 0, z: axis === 2 ? 1 : 0 };
}

/**
 * Yaw/pitch that put the eye on a world axis, looking back down it — the standard
 * views (front, side, top) every DCC offers. `sign` picks which end of the axis the
 * eye stands on.
 */
export function editorViewAxisAngles(axis: 'x' | 'y' | 'z', sign: 1 | -1): { yaw: number; pitch: number } {
  if (axis === 'y') return { yaw: 0, pitch: 90 * sign };
  if (axis === 'x') return { yaw: 90 * sign, pitch: 0 };
  return { yaw: sign > 0 ? 0 : 180, pitch: 0 };
}
