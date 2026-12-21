// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    editorGridRenderer.ts
 * @brief   Infinite editor grid drawn on the view's grid plane, before the scene.
 *
 * The ray comes from the view basis (four vec4 params), so one shader path serves both projections; fading uses
 * `fwidth`. The same pass lifts the view's backdrop toward its horizon. Call `installEditorGrid(app)` once and toggle the `EditorGrid` resource.
 */
import type { App } from '../app/app';
import { Draw } from '../render/draw';
import { Geometry, type GeometryHandle } from '../render/geometry';
import { Material, shaderDeclaresUniform, type MaterialHandle } from '../render/material';
import { BlendMode } from '../render/blend';
import { registerPreSceneDrawCallback } from '../render/customDraw';
import {
  EditorView, editorViewHalfHeight, editorViewBasis, editorViewEye,
  editorViewStandoff, editorViewGridPlane, worldAxisVector,
} from './EditorView';
import { EditorGrid, DEFAULT_EDITOR_GRID } from './EditorGrid';
import { EDITOR_VIEW_ENTITY } from './uiLayoutRect';
import { PostProcess } from '../postprocess/PostProcessAPI';
import type { Entity } from '../types';

/** The grid's dual-language material shader (exported for the twins structure guard). */
export const GRID_ESSHADER = `#pragma shader "EditorGrid"
#pragma version 300 es

#pragma param u_planeU vec4 default(1,0,0,0)
#pragma param u_planeV vec4 default(0,1,0,0)
#pragma param u_rayOrigin vec4 default(0,0,0,1)
#pragma param u_rayRight vec4 default(1,0,0,0)
#pragma param u_rayUp vec4 default(0,1,0,0)
#pragma param u_rayForward vec4 default(0,0,-1,0)
#pragma param u_gridParams vec4 default(32,10,0,0)
#pragma param u_horizon vec4 default(0,0,0,0)
#pragma param u_minorColor color default(1,1,1,0.05)
#pragma param u_majorColor color default(1,1,1,0.1)
#pragma param u_axisUColor color default(0.812,0.357,0.325,0.55)
#pragma param u_axisVColor color default(0.502,0.725,0.29,0.55)

#pragma vertex
layout(location = 0) in vec2 a_position;

out vec2 v_ndc;

void main() {
    // The quad is the screen in clip space.
    v_ndc = a_position;
    gl_Position = vec4(a_position, 1.0, 1.0);
}
#pragma end

#pragma fragment
precision highp float;

in vec2 v_ndc;
out vec4 fragColor;

// How legible lines of this spacing still are, given world units per pixel.
float fade(float wpp, float sp) {
    return smoothstep(3.0, 9.0, sp / max(wpp, 1e-8));
}

float lineCov(float coord, float wpp, float sp) {
    float d = abs(mod(coord + sp * 0.5, sp) - sp * 0.5) / max(wpp, 1e-8);
    return 1.0 - smoothstep(0.5, 1.5, d);
}

float axisCov(float coord, float wpp) {
    return 1.0 - smoothstep(0.5, 1.5, abs(coord) / max(wpp, 1e-8));
}

// How much of the horizon's colour shows along a ray: most at eye level, gone overhead, and less of it below, so the
// ground and the sky meet at a line.
float horizonCov(vec3 dir) {
    float e = normalize(dir).y;
    return e >= 0.0 ? 1.0 - smoothstep(0.0, 0.5, e) : 0.45 * (1.0 - smoothstep(0.0, 0.35, -e));
}

vec4 over(vec4 top, vec4 bot) {
    float a = top.a + bot.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    vec3 rgb = (top.rgb * top.a + bot.rgb * bot.a * (1.0 - top.a)) / a;
    return vec4(rgb, a);
}

void main() {
    // The w flags choose which projection the screen offset belongs to.
    vec3 off = u_rayRight.xyz * v_ndc.x + u_rayUp.xyz * v_ndc.y;
    vec3 ro = u_rayOrigin.xyz + off * u_rayOrigin.w;
    vec3 rd = u_rayForward.xyz + off * u_rayForward.w;

    vec3 n = cross(u_planeU.xyz, u_planeV.xyz);
    float denom = dot(rd, n);
    // A parallel ray gets a huge finite t for the fade to remove, not a NaN.
    float t = -dot(ro, n) / (abs(denom) < 1e-6 ? 1e-6 : denom);
    vec3 hit = ro + rd * t;

    vec2 p = vec2(dot(hit, u_planeU.xyz), dot(hit, u_planeV.xyz));
    vec2 wpp = fwidth(p);

    // Perspective sees only in front of the eye; an eye lying in the plane (t = 0) sees nothing.
    float inFront = max(t > 0.0 ? 1.0 : 0.0, 1.0 - u_rayForward.w);

    float sp = u_gridParams.x;
    float major = sp * u_gridParams.y;
    float minorC = max(lineCov(p.x, wpp.x, sp) * fade(wpp.x, sp),
                       lineCov(p.y, wpp.y, sp) * fade(wpp.y, sp)) * inFront;
    float majorC = max(lineCov(p.x, wpp.x, major) * fade(wpp.x, major),
                       lineCov(p.y, wpp.y, major) * fade(wpp.y, major)) * inFront;
    float axisUC = axisCov(p.y, wpp.y) * fade(wpp.y, major) * inFront;
    float axisVC = axisCov(p.x, wpp.x) * fade(wpp.x, major) * inFront;

    vec4 c = vec4(u_horizon.rgb, u_horizon.a * horizonCov(rd));
    c = over(vec4(u_minorColor.rgb, u_minorColor.a * minorC), c);
    c = over(vec4(u_majorColor.rgb, u_majorColor.a * majorC), c);
    c = over(vec4(u_axisUColor.rgb, u_axisUColor.a * axisUC), c);
    c = over(vec4(u_axisVColor.rgb, u_axisVColor.a * axisVC), c);
    if (c.a <= 0.0) discard;
    fragColor = c;
}
#pragma end

#pragma vertex wgsl
struct VSIn { @location(0) a_position : vec2f };
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_ndc : vec2f,
};

@vertex fn vs_main(v : VSIn) -> VSOut {
    var out : VSOut;
    out.v_ndc = v.a_position;
    out.pos = vec4f(v.a_position, 1.0, 1.0);
    // Flip clip y: target rows land bottom-up as in GL (see WebGPUDevice::ensurePipeline).
    out.pos.y = -out.pos.y;
    return out;
}
#pragma end

#pragma fragment wgsl
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_ndc : vec2f,
};

// GLSL mod(): floor-based remainder (result follows the divisor's sign) — WGSL's
// % is trunc-based, which would misplace grid lines on the negative world half.
fn gmod(x : f32, y : f32) -> f32 { return x - y * floor(x / y); }

fn fade(wpp : f32, sp : f32) -> f32 {
    return smoothstep(3.0, 9.0, sp / max(wpp, 1e-8));
}

fn lineCov(coord : f32, wpp : f32, sp : f32) -> f32 {
    let d = abs(gmod(coord + sp * 0.5, sp) - sp * 0.5) / max(wpp, 1e-8);
    return 1.0 - smoothstep(0.5, 1.5, d);
}

fn axisCov(coord : f32, wpp : f32) -> f32 {
    return 1.0 - smoothstep(0.5, 1.5, abs(coord) / max(wpp, 1e-8));
}

fn horizonCov(dir : vec3f) -> f32 {
    let e = normalize(dir).y;
    return select(0.45 * (1.0 - smoothstep(0.0, 0.35, -e)), 1.0 - smoothstep(0.0, 0.5, e), e >= 0.0);
}

fn over(top : vec4f, bot : vec4f) -> vec4f {
    let a = top.a + bot.a * (1.0 - top.a);
    if (a <= 0.0) { return vec4f(0.0, 0.0, 0.0, 0.0); }
    let rgb = (top.rgb * top.a + bot.rgb * bot.a * (1.0 - top.a)) / a;
    return vec4f(rgb, a);
}

@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    let off = mc.u_rayRight.xyz * v.v_ndc.x + mc.u_rayUp.xyz * v.v_ndc.y;
    let ro = mc.u_rayOrigin.xyz + off * mc.u_rayOrigin.w;
    let rd = mc.u_rayForward.xyz + off * mc.u_rayForward.w;

    let n = cross(mc.u_planeU.xyz, mc.u_planeV.xyz);
    let denom = dot(rd, n);
    let t = -dot(ro, n) / select(denom, 1e-6, abs(denom) < 1e-6);
    let hit = ro + rd * t;

    let p = vec2f(dot(hit, mc.u_planeU.xyz), dot(hit, mc.u_planeV.xyz));
    let wpp = fwidth(p);

    let inFront = max(select(0.0, 1.0, t > 0.0), 1.0 - mc.u_rayForward.w);

    let sp = mc.u_gridParams.x;
    let major = sp * mc.u_gridParams.y;
    let minorC = max(lineCov(p.x, wpp.x, sp) * fade(wpp.x, sp),
                     lineCov(p.y, wpp.y, sp) * fade(wpp.y, sp)) * inFront;
    let majorC = max(lineCov(p.x, wpp.x, major) * fade(wpp.x, major),
                     lineCov(p.y, wpp.y, major) * fade(wpp.y, major)) * inFront;
    let axisUC = axisCov(p.y, wpp.y) * fade(wpp.y, major) * inFront;
    let axisVC = axisCov(p.x, wpp.x) * fade(wpp.x, major) * inFront;

    var c = vec4f(mc.u_horizon.rgb, mc.u_horizon.a * horizonCov(rd));
    c = over(vec4f(mc.u_minorColor.rgb, mc.u_minorColor.a * minorC), c);
    c = over(vec4f(mc.u_majorColor.rgb, mc.u_majorColor.a * majorC), c);
    c = over(vec4f(mc.u_axisUColor.rgb, mc.u_axisUColor.a * axisUC), c);
    c = over(vec4f(mc.u_axisVColor.rgb, mc.u_axisVColor.a * axisVC), c);
    if (c.a <= 0.0) { discard; }
    return c;
}
#pragma end
`;

let quad_: GeometryHandle = 0;
let material_: MaterialHandle = 0;

// Per-param last-set cache: Material.setUniform re-flushes the whole material on
// every call, so skipping unchanged values keeps an idle frame at zero pushes.
const lastSet_ = new Map<string, [number, number, number, number]>();

function setParam(name: string, x: number, y: number, z: number, w: number): void {
  const prev = lastSet_.get(name);
  if (prev && prev[0] === x && prev[1] === y && prev[2] === z && prev[3] === w) return;
  lastSet_.set(name, [x, y, z, w]);
  Material.setUniform(material_, name, { x, y, z, w });
}

function ensureResources(): boolean {
  if (material_) return true;
  const shader = Material.compileShader(GRID_ESSHADER);
  if (!shader) return false;
  quad_ = Geometry.createQuad(2, 2); // [-1, 1] unit quad
  material_ = Material.create({ shader, blendMode: BlendMode.Normal, depthTest: false });
  return true;
}

/** Whether the view's effects lay a sky under the scene: that sky reads the scene's alpha as its coverage, which nothing may paint. */
function skyCovers(app: App): boolean {
  const stack = app.hasResource(PostProcess) ? app.getResource(PostProcess).getStack(EDITOR_VIEW_ENTITY as Entity) : null;
  return !!stack && !stack.isDestroyed
    && stack.passes.some((pass) => pass.enabled && shaderDeclaresUniform(pass.shader, 'u_sceneCoverage'));
}

/**
 * Register the editor grid renderer on this App. Idempotent per App: inserts the
 * default `EditorGrid` resource if absent and registers the pre-scene draw pass.
 * The grid only draws when the resource is `enabled` and the `EditorView` active.
 */
export function installEditorGrid(app: App): void {
  if (!app.hasResource(EditorGrid)) {
    app.insertResource(EditorGrid, { ...DEFAULT_EDITOR_GRID });
  }
  registerPreSceneDrawCallback('editor:grid', ({ width, height }) => {
    if (height <= 0 || !app.hasResource(EditorGrid) || !app.hasResource(EditorView)) return;
    const grid = app.getResource(EditorGrid);
    const view = app.getResource(EditorView);
    if (!view.active) return;
    const lines = grid.enabled && grid.spacing > 0;
    const horizon = view.perspective && grid.horizon && !skyCovers(app) ? grid.horizon : null;
    if (!lines && !horizon) return;
    if (!ensureResources()) return;

    const plane = editorViewGridPlane(view);
    const u = worldAxisVector(plane.u);
    const v = worldAxisVector(plane.v);
    const basis = editorViewBasis(view);
    const eye = editorViewEye(view);

    // Half-extent of the view at the focus, which bounds the screen axes.
    const halfH = editorViewHalfHeight(view);
    const halfW = halfH * (width / height);
    const perspective = view.perspective ? 1 : 0;
    const reach = view.perspective ? editorViewStandoff(view) : 1;

    setParam('u_planeU', u.x, u.y, u.z, 0);
    setParam('u_planeV', v.x, v.y, v.z, 0);
    setParam('u_rayOrigin', eye.x, eye.y, eye.z, 1 - perspective);
    setParam('u_rayRight', basis.right.x * halfW, basis.right.y * halfW, basis.right.z * halfW, 0);
    setParam('u_rayUp', basis.up.x * halfH, basis.up.y * halfH, basis.up.z * halfH, 0);
    setParam('u_rayForward', basis.forward.x * reach, basis.forward.y * reach,
             basis.forward.z * reach, perspective);
    setParam('u_gridParams', lines ? grid.spacing : 1, grid.majorEvery, 0, 0);
    setParam('u_horizon', horizon?.[0] ?? 0, horizon?.[1] ?? 0, horizon?.[2] ?? 0, horizon ? 1 : 0);

    const minor = grid.color;
    const major = grid.majorColor;
    const axisU = grid.axisColors[plane.u];
    const axisV = grid.axisColors[plane.v];
    const shown = lines ? 1 : 0;
    setParam('u_minorColor', minor[0], minor[1], minor[2], minor[3] * shown);
    setParam('u_majorColor', major[0], major[1], major[2], major[3] * shown);
    setParam('u_axisUColor', axisU[0], axisU[1], axisU[2], axisU[3] * shown);
    setParam('u_axisVColor', axisV[0], axisV[1], axisV[2], axisV[3] * shown);

    Draw.drawMeshWithMaterial(quad_, material_);
  }, { world: app.world });
}
