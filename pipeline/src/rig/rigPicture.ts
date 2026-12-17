// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    rigPicture.ts
 * @brief   Pictures of a 2D rig for whoever cannot watch it move: pose and bones, part ownership, a bend test, a clip as frames.
 *
 * Drawn on the CPU with the shader's own skinning, so a fault in the picture is a fault in the rig, not a renderer. Text is
 * not drawn here: each sheet lists its labels for the caller to draw.
 */
import type { RigSource } from 'esengine/rig2d';
import { bentPose, bindPose, boneTip, poseWorlds, sampleRigPose, skinRig, type Affine, type RigLocalPose, type RigTimeline } from './rigClip';

export interface RigBitmap { width: number; height: number; rgba: Uint8Array }
export interface RigLabel { x: number; y: number; text: string; color: string; size: number }
export interface RigSheet extends RigBitmap { labels: RigLabel[] }

/** A bone's colour is its index into this, wrapping. */
const PALETTE = [
  [230, 80, 70], [70, 160, 235], [250, 190, 50], [90, 200, 110], [200, 100, 220], [60, 210, 200],
  [245, 130, 40], [150, 120, 240], [235, 100, 160], [170, 210, 70], [120, 160, 190], [220, 160, 120],
];
export const boneColor = (i: number): [number, number, number] => PALETTE[i % PALETTE.length] as [number, number, number];
const hex = (c: readonly number[]): string => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

const GROUND = [58, 60, 66], GROUND_DARK = [50, 52, 57];

function canvas(width: number, height: number): RigBitmap {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    // A faint check, so a hole in a part is never mistaken for a dark colour.
    const g = ((x >> 3) + (y >> 3)) & 1 ? GROUND : GROUND_DARK, at = (y * width + x) * 4;
    rgba[at] = g[0]!; rgba[at + 1] = g[1]!; rgba[at + 2] = g[2]!; rgba[at + 3] = 255;
  }
  return { width, height, rgba };
}

function blend(target: RigBitmap, x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= target.width || y >= target.height || a <= 0) return;
  const at = (y * target.width + x) * 4, k = Math.min(1, a);
  target.rgba[at] = target.rgba[at]! + (r - target.rgba[at]!) * k;
  target.rgba[at + 1] = target.rgba[at + 1]! + (g - target.rgba[at + 1]!) * k;
  target.rgba[at + 2] = target.rgba[at + 2]! + (b - target.rgba[at + 2]!) * k;
}

/** Rig space to a panel: x right, y up, scaled and moved. */
interface Frame { scale: number; ox: number; oy: number; px: number; py: number; w: number; h: number }
const toScreen = (f: Frame, x: number, y: number): [number, number] => [f.px + f.ox + x * f.scale, f.py + f.oy - y * f.scale];

/** [minX, minY, maxX, maxY] in rig space. */
type Bounds = [number, number, number, number];
function grow(b: Bounds, x: number, y: number): void {
  if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
}

function fit(bounds: Bounds, px: number, py: number, w: number, h: number, top = 18): Frame {
  const pad = 10, bw = Math.max(bounds[2] - bounds[0], 1e-6), bh = Math.max(bounds[3] - bounds[1], 1e-6);
  const scale = Math.min((w - pad * 2) / bw, (h - top - pad * 2) / bh);
  return { scale, ox: (w - bw * scale) / 2 - bounds[0] * scale, oy: top + (h - top - bh * scale) / 2 + bounds[3] * scale, px, py, w, h };
}

/** Draws the rig's parts as posed. `tint` colours each vertex by the bones it follows instead of the picture's colour. */
function drawParts(target: RigBitmap, rig: RigSource, tex: RigBitmap, skinned: Float32Array[], f: Frame, opts: { alpha?: number; tint?: boolean } = {}): void {
  const alpha = opts.alpha ?? 1;
  const clipX0 = Math.max(0, Math.floor(f.px)), clipY0 = Math.max(0, Math.floor(f.py));
  const clipX1 = Math.min(target.width, Math.floor(f.px + f.w)), clipY1 = Math.min(target.height, Math.floor(f.py + f.h));
  rig.parts.forEach((part, p) => {
    const verts = skinned[p]!, n = part.vertices.length / 2;
    const sx = new Float32Array(n), sy = new Float32Array(n);
    for (let v = 0; v < n; v++) [sx[v], sy[v]] = toScreen(f, verts[v * 2]!, verts[v * 2 + 1]!);
    const tint = opts.tint ? Array.from({ length: n }, (_, v) => {
      const w = part.weights[v]!, c = [0, 0, 0];
      for (let k = 0; k < w.length; k += 2) { const col = boneColor(w[k]!); c[0] += col[0] * w[k + 1]!; c[1] += col[1] * w[k + 1]!; c[2] += col[2] * w[k + 1]!; }
      return c;
    }) : null;
    for (let t = 0; t < part.triangles.length; t += 3) {
      const i0 = part.triangles[t]!, i1 = part.triangles[t + 1]!, i2 = part.triangles[t + 2]!;
      const x0 = sx[i0]!, y0 = sy[i0]!, x1 = sx[i1]!, y1 = sy[i1]!, x2 = sx[i2]!, y2 = sy[i2]!;
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 1e-9) continue;
      const minX = Math.max(clipX0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(clipX1 - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(clipY0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(clipY1 - 1, Math.ceil(Math.max(y0, y1, y2)));
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const cx = x + 0.5, cy = y + 0.5;
        const w0 = ((x1 - cx) * (y2 - cy) - (x2 - cx) * (y1 - cy)) / area;
        const w1 = ((x2 - cx) * (y0 - cy) - (x0 - cx) * (y2 - cy)) / area;
        const w2 = 1 - w0 - w1;
        // Slack, so triangles sharing an edge leave no crack.
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        const u = part.rect.x + part.vertices[i0 * 2]! * w0 + part.vertices[i1 * 2]! * w1 + part.vertices[i2 * 2]! * w2;
        const v = part.rect.y + part.vertices[i0 * 2 + 1]! * w0 + part.vertices[i1 * 2 + 1]! * w1 + part.vertices[i2 * 2 + 1]! * w2;
        const tx = Math.min(tex.width - 1, Math.max(0, Math.floor(u))), ty = Math.min(tex.height - 1, Math.max(0, Math.floor(v)));
        // Clipped to the part's own box: a grid cell's corner can reach a neighbour's paint.
        if (tx < part.rect.x || ty < part.rect.y || tx >= part.rect.x + part.rect.w || ty >= part.rect.y + part.rect.h) continue;
        const at = (ty * tex.width + tx) * 4, a = tex.rgba[at + 3]! / 255;
        if (a <= 0) continue;
        if (tint) {
          const lum = (tex.rgba[at]! * 0.3 + tex.rgba[at + 1]! * 0.59 + tex.rgba[at + 2]! * 0.11) / 255, k = 0.6 + 0.4 * lum;
          const c0 = tint[i0]!, c1 = tint[i1]!, c2 = tint[i2]!;
          blend(target, x, y, (c0[0]! * w0 + c1[0]! * w1 + c2[0]! * w2) * k, (c0[1]! * w0 + c1[1]! * w1 + c2[1]! * w2) * k, (c0[2]! * w0 + c1[2]! * w1 + c2[2]! * w2) * k, a * alpha);
        } else blend(target, x, y, tex.rgba[at]!, tex.rgba[at + 1]!, tex.rgba[at + 2]!, a * alpha);
      }
    }
  });
}

function line(target: RigBitmap, x0: number, y0: number, x1: number, y1: number, color: readonly number[], width = 1, alpha = 1): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2)), r = width / 2;
  for (let s = 0; s <= steps; s++) {
    const x = x0 + ((x1 - x0) * s) / steps, y = y0 + ((y1 - y0) * s) / steps;
    for (let dy = Math.floor(-r); dy <= Math.ceil(r); dy++) for (let dx = Math.floor(-r); dx <= Math.ceil(r); dx++) {
      if (dx * dx + dy * dy > r * r + 0.25) continue;
      blend(target, Math.round(x + dx), Math.round(y + dy), color[0]!, color[1]!, color[2]!, alpha);
    }
  }
}

function dot(target: RigBitmap, x: number, y: number, radius: number, color: readonly number[], alpha = 1): void {
  for (let dy = -Math.ceil(radius); dy <= Math.ceil(radius); dy++) for (let dx = -Math.ceil(radius); dx <= Math.ceil(radius); dx++) {
    if (dx * dx + dy * dy <= radius * radius) blend(target, Math.round(x + dx), Math.round(y + dy), color[0]!, color[1]!, color[2]!, alpha);
  }
}

function drawBones(target: RigBitmap, rig: RigSource, worlds: readonly Affine[], f: Frame, alpha = 1): void {
  rig.bones.forEach((_, i) => {
    const m = worlds[i]!, [ax, ay] = toScreen(f, m[4], m[5]), [bx, by] = toScreen(f, ...boneTip(rig, worlds, i)), c = boneColor(i);
    line(target, ax, ay, bx, by, [20, 20, 24], 4, alpha * 0.8);
    line(target, ax, ay, bx, by, c, 2, alpha);
    dot(target, ax, ay, 3.5, [20, 20, 24], alpha);
    dot(target, ax, ay, 2.5, c, alpha);
  });
}

/** The ground line (rig y 0) and the origin. */
function drawGround(target: RigBitmap, f: Frame): void {
  const [, gy] = toScreen(f, 0, 0), [ox] = toScreen(f, 0, 0);
  for (let x = Math.floor(f.px); x < f.px + f.w; x += 6) line(target, x, gy, Math.min(x + 3, f.px + f.w - 1), gy, [150, 150, 160], 1, 0.7);
  line(target, ox, gy - 4, ox, gy + 4, [150, 150, 160], 1, 0.7);
}

function boundsOf(rig: RigSource, poses: { skinned: Float32Array[]; worlds: Affine[] }[]): Bounds {
  const b: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { skinned, worlds } of poses) {
    for (const verts of skinned) for (let i = 0; i < verts.length; i += 2) grow(b, verts[i]!, verts[i + 1]!);
    rig.bones.forEach((_, i) => { grow(b, worlds[i]![4], worlds[i]![5]); grow(b, ...boneTip(rig, worlds, i)); });
  }
  grow(b, 0, 0);
  return b;
}

const posed = (rig: RigSource, pose: RigLocalPose): { skinned: Float32Array[]; worlds: Affine[] } => {
  const worlds = poseWorlds(rig, pose);
  return { worlds, skinned: skinRig(rig, worlds) };
};

const title = (f: Frame, text: string): RigLabel => ({ x: f.px + 6, y: f.py + 13, text, color: '#d8d8de', size: 12 });

/**
 * The rig's pose with bones, each part coloured by the bones it follows, and every joint bent both ways (alternating down
 * each chain): shows a joint that opens, a weight that pulls the wrong part, or a part on the wrong bone.
 */
export function rigSheet(rig: RigSource, tex: RigBitmap, size = 300, bend = 30): RigSheet {
  const poses = [posed(rig, bindPose(rig)), posed(rig, bentPose(rig, bend)), posed(rig, bentPose(rig, -bend))];
  const bounds = boundsOf(rig, poses);
  const panels = 4, out = canvas(size * panels, size + 22 + 16 * Math.ceil(rig.bones.length / 6)), labels: RigLabel[] = [];
  const frames = Array.from({ length: panels }, (_, k) => fit(bounds, k * size, 0, size, size));
  const names = ['pose and bones', 'who each part follows', `every joint bent ${bend}°`, 'bent the other way'];
  frames.forEach((f, k) => {
    const p = k === 0 || k === 1 ? poses[0]! : poses[k - 1]!;
    drawGround(out, f);
    drawParts(out, rig, tex, p.skinned, f, { tint: k === 1 });
    drawBones(out, rig, p.worlds, f, k === 1 ? 0.6 : 1);
    labels.push(title(f, names[k]!));
  });
  rig.bones.forEach((b, i) => {
    const m = poses[0]!.worlds[i]!, [x, y] = toScreen(frames[0]!, m[4], m[5]);
    labels.push({ x: x + 5, y: y - 4, text: b.name, color: hex(boneColor(i)), size: 10 });
  });
  // A key of bone colours under the panels.
  rig.bones.forEach((b, i) => {
    labels.push({ x: 8 + (i % 6) * (out.width / 6), y: size + 16 + Math.floor(i / 6) * 16, text: `■ ${b.name}`, color: hex(boneColor(i)), size: 11 });
  });
  return { ...out, labels };
}

export interface RigClipFrame {
  time: number;
  /** The lowest point drawn, 0 being the ground. */
  low: number;
  lowPart?: string;
  tips: Record<string, [number, number]>;
}

/** A point on a part's drawn edge, held barycentrically between three vertices so it follows the skin. */
interface EdgePoint { part: number; a: number; b: number; c: number; wa: number; wb: number; wc: number }

/**
 * Points round the outline of every part's drawing, a couple of pixels apart. The mesh grid reaches past the drawing, so
 * its vertices do not mark where the drawing ends.
 */
export function rigEdgePoints(rig: RigSource, tex: RigBitmap, threshold = 8): EdgePoint[] {
  const out: EdgePoint[] = [];
  const drawn = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < tex.width && y < tex.height && tex.rgba[(y * tex.width + x) * 4 + 3]! >= threshold;
  rig.parts.forEach((part, p) => {
    const { x: rx, y: ry, w, h } = part.rect, v = part.vertices;
    // Every other pixel, and the last row and column always: the sole is the last row.
    const steps = (n: number): number[] => [...Array.from({ length: Math.ceil(n / 2) }, (_, k) => k * 2), ...(n % 2 === 0 ? [n - 1] : [])];
    for (const y of steps(h)) for (const x of steps(w)) {
      const px = rx + x, py = ry + y;
      if (!drawn(px, py) || (drawn(px - 1, py) && drawn(px + 1, py) && drawn(px, py - 1) && drawn(px, py + 1))) continue;
      // On the pixel's outer edge, toward the empty side.
      const cx = x + 0.5 + (!drawn(px - 1, py) ? -0.49 : !drawn(px + 1, py) ? 0.49 : 0);
      const cy = y + 0.5 + (!drawn(px, py + 1) ? 0.49 : !drawn(px, py - 1) ? -0.49 : 0);
      for (let t = 0; t < part.triangles.length; t += 3) {
        const a = part.triangles[t]!, b = part.triangles[t + 1]!, c = part.triangles[t + 2]!;
        const ax = v[a * 2]!, ay = v[a * 2 + 1]!, bx = v[b * 2]!, by = v[b * 2 + 1]!, qx = v[c * 2]!, qy = v[c * 2 + 1]!;
        const area = (bx - ax) * (qy - ay) - (qx - ax) * (by - ay);
        if (Math.abs(area) < 1e-9) continue;
        const wa = ((bx - cx) * (qy - cy) - (qx - cx) * (by - cy)) / area, wb = ((qx - cx) * (ay - cy) - (ax - cx) * (qy - cy)) / area, wc = 1 - wa - wb;
        if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
        out.push({ part: p, a, b, c, wa, wb, wc });
        break;
      }
    }
  });
  return out;
}

/** What a clip's frames measure, in character pixels: the lowest point drawn and where each traced bone's tip is. */
export interface RigClipMeasure {
  frames: RigClipFrame[];
  /**
   * By traced bone, over the longest stretch its tip is down (within 3 px of lowest): `speed` px/s sideways, `wobble` px
   * strayed from that speed, `share` of the clip down. In an in-place walk a planted foot moves back steadily, so wobble
   * near 0 marks a planted foot either way.
   */
  planted: Record<string, { speed: number; wobble: number; share: number }>;
  /** Degrees: the most any bone's turn differs between the first frame and the end. A loop that does not close pops. */
  loopGap: number;
}

/** `count` even steps from 0; a loop leaves out its end, which is its first frame again. */
export function clipTimes(duration: number, count: number, loop: boolean): number[] {
  const n = Math.max(2, Math.min(24, Math.round(count)));
  return Array.from({ length: n }, (_, i) => (loop ? (duration * i) / n : (duration * i) / (n - 1)));
}

/** What a trace follows when none is named. */
export const leafBones = (rig: RigSource): number[] => rig.bones.flatMap((_, i) => (rig.bones.some((b) => b.parent === i) ? [] : [i]));

export function measureClip(rig: RigSource, timeline: RigTimeline, times: readonly number[], traced: readonly number[], tex?: RigBitmap): RigClipMeasure {
  const upp = rig.unitsPerPixel;
  const edge = tex ? rigEdgePoints(rig, tex) : null;
  const frames: RigClipFrame[] = times.map((time) => {
    const p = posed(rig, sampleRigPose(rig, timeline, time));
    let low = Infinity, lowPart: string | undefined;
    if (edge?.length) {
      for (const e of edge) {
        const s = p.skinned[e.part]!, y = s[e.a * 2 + 1]! * e.wa + s[e.b * 2 + 1]! * e.wb + s[e.c * 2 + 1]! * e.wc;
        if (y < low) { low = y; lowPart = rig.parts[e.part]!.name; }
      }
    } else for (const verts of p.skinned) for (let i = 1; i < verts.length; i += 2) low = Math.min(low, verts[i]!);
    const tips: Record<string, [number, number]> = {};
    for (const b of traced) { const [x, y] = boneTip(rig, p.worlds, b); tips[rig.bones[b]!.name] = [r1(x / upp), r1(y / upp)]; }
    return { time: Math.round(time * 1000) / 1000, low: r1(low / upp), ...(lowPart ? { lowPart } : {}), tips };
  });
  // A fine step of its own: the frames shown are too few to tell a slide from a step.
  const loop = timeline.wrapMode === 'loop', n = 60;
  const fine = Array.from({ length: n }, (_, k) => {
    const time = loop ? (timeline.duration * k) / n : (timeline.duration * k) / (n - 1);
    const worlds = poseWorlds(rig, sampleRigPose(rig, timeline, time));
    return { time, tips: traced.map((b) => boneTip(rig, worlds, b).map((v) => v / upp)) };
  });
  const planted: RigClipMeasure['planted'] = {};
  traced.forEach((b, j) => {
    const ys = fine.map((f) => f.tips[j]![1]), floor = Math.min(...ys), down = ys.map((y) => y - floor <= 3);
    // The longest run down, wrapping round a loop.
    let best: number[] = [];
    for (let start = 0; start < n; start++) {
      if (!down[start] || (loop ? down[(start - 1 + n) % n] && down.some((d) => !d) : start > 0 && down[start - 1])) continue;
      const run: number[] = [];
      for (let k = start; run.length < n && down[k % n] && (loop || k < n); k++) run.push(k);
      if (run.length > best.length) best = run;
    }
    if (best.length < 3) return;
    const ts = best.map((k) => (k < n ? fine[k]!.time : fine[k % n]!.time + timeline.duration)), xs = best.map((k) => fine[k % n]!.tips[j]![0]);
    const mt = ts.reduce((a, v) => a + v, 0) / ts.length, mx = xs.reduce((a, v) => a + v, 0) / xs.length;
    let num = 0, den = 0;
    ts.forEach((t, k) => { num += (t - mt) * (xs[k]! - mx); den += (t - mt) ** 2; });
    const speed = den > 0 ? num / den : 0;
    const wobble = Math.max(...ts.map((t, k) => Math.abs(xs[k]! - (mx + speed * (t - mt)))));
    planted[rig.bones[b]!.name] = { speed: r1(speed), wobble: r1(wobble), share: Math.round((best.length / n) * 100) / 100 };
  });
  const first = sampleRigPose(rig, timeline, 0), end = sampleRigPose(rig, timeline, timeline.duration);
  const loopGap = Math.max(0, ...first.rotation.map((v, i) => Math.abs(v - end.rotation[i]!) * 180 / Math.PI));
  return { frames, planted, loopGap: r1(loopGap) };
}

const r1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * A clip as frames at one scale, then all frames overlaid faint to strong with each traced tip's path and the ground line:
 * where a sliding foot, a pop, or a weightless motion shows.
 */
export function clipSheet(rig: RigSource, tex: RigBitmap, timeline: RigTimeline, times: readonly number[], traced: readonly number[], cell = 170): RigSheet {
  const poses = times.map((t) => posed(rig, sampleRigPose(rig, timeline, t)));
  const bounds = boundsOf(rig, poses);
  const perRow = Math.min(times.length, Math.max(2, Math.floor(1100 / cell))), rows = Math.ceil(times.length / perRow);
  const onionH = Math.round(cell * 2.2), width = cell * perRow;
  const out = canvas(width, cell * rows + onionH), labels: RigLabel[] = [];
  poses.forEach((p, k) => {
    const f = fit(bounds, (k % perRow) * cell, Math.floor(k / perRow) * cell, cell, cell);
    drawGround(out, f);
    drawParts(out, rig, tex, p.skinned, f);
    drawBones(out, rig, p.worlds, f, 0.45);
    labels.push(title(f, `${Math.round(times[k]! * 1000) / 1000}s`));
  });
  const f = fit(bounds, 0, cell * rows, width, onionH, 20);
  drawGround(out, f);
  poses.forEach((p, k) => drawParts(out, rig, tex, p.skinned, f, { alpha: 0.18 + (0.5 * k) / Math.max(1, poses.length - 1) }));
  for (const b of traced) {
    const c = boneColor(b), pts = poses.map((p) => toScreen(f, ...boneTip(rig, p.worlds, b)));
    for (let k = 1; k < pts.length; k++) line(out, pts[k - 1]![0], pts[k - 1]![1], pts[k]![0], pts[k]![1], c, 2);
    pts.forEach(([x, y], k) => dot(out, x, y, k === 0 ? 4 : 2.5, c));
    labels.push({ x: pts[0]![0] + 6, y: pts[0]![1] - 4, text: rig.bones[b]!.name, color: hex(c), size: 10 });
  }
  labels.push(title(f, 'all frames over each other, with the paths of the traced tips (big dot = first frame) and the ground'));
  return { ...out, labels };
}
