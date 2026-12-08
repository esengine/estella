// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spray.ts
 * @brief   The spray a breaking wave throws: the water shed from its lip as it goes over, and what the lip's fall throws up.
 *
 * @details The surf is a function of place and time (waterShader.ts waterSurf): at any place a crest passes once a beat, and how hard
 *          it breaks there is known from the depth, and so is the shape of its lip (the Water shader's waterCurl). So a drop needs
 *          no state. Each place on a grid round the eye throws its drops at the moment the lip's tip is over it: water shed from
 *          the tip, with the lip's speed, falling from the tip's height; and, where the lip has come down, water thrown up from
 *          the surface. A drop's place a time later is where a body so thrown would be: the vertex stage works that out from the zone's own bake,
 *          and a drop that has fallen back into the water is not drawn. Nothing is simulated or kept, and what is drawn is the same
 *          from the same clock.
 */
import type { MeshData } from '../asset/meshFormat';
import { MeshChannel, MeshChannelType, packChannels } from '../asset/meshFormat';
import { WATER_ZONE_LAYER_GLSL, WATER_ZONE_LAYER_WGSL } from '../render/waterCaustics';
import { SUN_MESH_SHADOW_GLSL } from '../render/shaderLib';
import {
    WATER_SURF_GLSL, WATER_SURF_WGSL, WATER_ZONE_FIELD_GLSL, WATER_ZONE_FIELD_WGSL, WATER_ZONE_STILL_GLSL, WATER_ZONE_STILL_WGSL,
    WATER_ZONE_SURF_GLSL, WATER_ZONE_SURF_WGSL,
} from './waterShader';

/** Places along a side of the grid round the eye, and how many drops each can have in the air. */
export const SPRAY_SIDE = 128, SPRAY_PER_PLACE = 4;
/** How far apart the places are, metres: the grid reaches half its side times this from the eye. */
export const SPRAY_STEP_METRES = 0.75;
/** A drop's width, metres; how long the shutter is open on a drop, seconds; and the longest a drop is in the air, seconds. */
export const SPRAY_DROP_METRES = 0.06, SPRAY_MIST_METRES = 0.9, SPRAY_SHUTTER = 0.016, SPRAY_LIFE = 1.6;

export const WATER_SPRAY_SHADER = `#pragma shader "Water Spray"
#pragma version 300 es
#pragma domain Lit
#pragma lighting direct
#pragma param u_sprayColor color default(0.95,0.97,1,1)
// x the eye's place, y its height, z its place, w how far the grid reaches from it.
#pragma param u_sprayEye vec4 default(0,0,0,4800) ui(hidden)
// x how far apart the places are, y places along a side, z drops a place, w how much is thrown (the zone's spray).
#pragma param u_sprayGrid vec4 default(75,128,2,1) ui(hidden)
// x a drop's width, y the shutter's seconds, z the mist's width as it leaves, w the longest a drop flies, seconds.
#pragma param u_sprayShape vec4 default(7,0.012,110,1.3) ui(hidden)
// x 0 the drops, 1 the mist; y how opaque one is; zw the texels of the zone's height map.
#pragma param u_sprayLook vec4 default(0,0.8,256,256) ui(hidden)
#pragma param u_zoneOn float default(0) range(0,1) ui(hidden)
#pragma param u_zoneHeights texture default(white) texel(data) ui(hidden)
#pragma param u_zoneSurfaceData texture default(white) texel(data) ui(hidden)
#pragma param u_zoneExposure texture default(white) texel(data) ui(hidden)
#pragma param u_zoneOrigin vec2 default(0,0) ui(hidden)
#pragma param u_zoneSize vec2 default(1,1) ui(hidden)
#pragma param u_zoneHeight vec2 default(0,1) ui(hidden)
#pragma param u_zoneRange vec4 default(16,1,1,16) ui(hidden)
#pragma param u_oceanOn float default(0) range(0,1) ui(hidden)
#pragma param u_waveHeight float default(30) ui(hidden)
#pragma param u_waveGravity float default(981) ui(hidden)
#pragma param u_surfHeight float default(0) ui(hidden)
#pragma param u_surfLength float default(1000) ui(hidden)
#pragma param u_surfSpeed float default(1) ui(hidden)

#pragma vertexoffset
${WATER_ZONE_LAYER_GLSL}
${WATER_ZONE_FIELD_GLSL}
${WATER_ZONE_SURF_GLSL}
${WATER_ZONE_STILL_GLSL}
${WATER_SURF_GLSL}
vec3 sprayHash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
}
// The zone's water at p (waterShader.ts waterZoneAt, read with a sampler: a vertex stage of the mesh's own has no texel fetch in every
// backend): its rest height, its depth, how high its waves stand, and the share of them the place keeps.
vec4 sprayZoneAt(vec2 uv) {
    vec2 size = u_sprayLook.zw;
    vec2 f = clamp(uv, 0.0, 1.0) * (size - 1.0);
    vec2 i = min(floor(f), max(size - 2.0, vec2(0.0)));
    vec2 t = f - i;
    vec4 a = textureLod(u_zoneHeights, (i + vec2(0.5, 0.5)) / size, 0.0), b = textureLod(u_zoneHeights, (i + vec2(1.5, 0.5)) / size, 0.0);
    vec4 c = textureLod(u_zoneHeights, (i + vec2(0.5, 1.5)) / size, 0.0), d = textureLod(u_zoneHeights, (i + vec2(1.5, 1.5)) / size, 0.0);
    vec4 ha = vec4(a.r * 65280.0 + a.g * 255.0, b.r * 65280.0 + b.g * 255.0, c.r * 65280.0 + c.g * 255.0, d.r * 65280.0 + d.g * 255.0) / 65535.0;
    float h = mix(mix(ha.x, ha.y, t.x), mix(ha.z, ha.w, t.x), t.y);
    vec2 da = mix(mix(a.ba * vec2(a.b, 1.0), b.ba * vec2(b.b, 1.0), t.x), mix(c.ba * vec2(c.b, 1.0), d.ba * vec2(d.b, 1.0), t.x), t.y);
    float e = textureLod(u_zoneExposure, clamp(uv, 0.0, 1.0), 0.0).r;
    return vec4(u_zoneHeight.x + h * u_zoneHeight.y, da.x * u_zoneRange.w, da.y * u_zoneRange.y * mix(1.0, u_waveHeight, e) / max(u_waveHeight, 1e-3), e);
}
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    float id = local.x;
    vec3 eye = u_sprayEye.xyz;
    // A drop not in the air is a quad of no size at the eye.
    local = eye;
    localNormal = vec3(0.0, 1.0, 0.0);
    if (u_zoneOn < 0.5 || u_surfHeight <= 0.0 || u_sprayGrid.w <= 0.0) return;
    float step_ = u_sprayGrid.x, side = u_sprayGrid.y, per = u_sprayGrid.z;
    float place = floor(id / per), j = id - place * per;
    // The grid is the world's own, so a place keeps its drops as the eye moves over it.
    vec2 cell = floor(eye.xz / step_) + vec2(mod(place, side), floor(place / side)) - 0.5 * side;
    vec3 own = sprayHash(vec3(cell, j));
    vec2 p = (cell + own.xy) * step_;
    vec2 zuv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    if (zuv.x < 0.0 || zuv.x > 1.0 || zuv.y < 0.0 || zuv.y > 1.0) return;
    float length_ = u_surfLength, celerity = sqrt(u_waveGravity * length_ / 6.2831853) * u_surfSpeed;
    if (celerity <= 0.0) return;
    bool mist = u_sprayLook.x > 0.5;
    // Most places have nothing in the air, and are told so by what costs least to ask: half the mist's are never used (a patch is
    // a metre across, and as many patches as drops is twice the cloud for twice the price); a place further from the shore than
    // the surf reaches has no breaker; and a place the lip is nowhere near in time has had its drops fall back. (The lip leads the
    // crest by no more than its lean and its curl add to the tallest crest the zone could stand: a share of a length, lead.)
    if (mist && j > 1.5) return;
    vec4 field = waterZoneField(p);
    if (field.x <= 0.0 || field.x > 4.0 * length_) return;
    float period = length_ / celerity;
    float beat = waterZoneSurf(p) / length_ + celerity * u_time.x / length_;
    float since = fract(beat);
    float tallest = 1.5 * u_surfHeight * u_zoneRange.y * max(u_waveHeight, 1.0);
    float lead = (min(tallest, 0.09 * length_) + 0.65 * tallest) / length_;
    if (since > u_sprayShape.w / period + 0.06 && since < 1.0 - lead) return;
    // The breaker as it is when its crest is over this place (waterShader.ts: the lean and the curl of the vertex stage, the same
    // numbers): how tall it stands against what the depth will carry, how far its lip has gone over, and where the lip's tip is.
    vec4 zone = sprayZoneAt(zuv);
    float most = u_surfHeight * u_waveHeight * zone.z * zone.w * waterZoneStill(p);
    if (most <= 0.0 || zone.y >= u_zoneRange.w * 0.99) return;
    vec3 crest = waterSurf(0.0, field.x, most, 0.0, zone.y);
    float top = crest.x;
    if (top <= 0.0) return;
    float deep = max(zone.y, 1e-4 * length_);
    float stands = most * clamp(pow(length_ / (2.0 * deep), 0.25), 1.0, 1.5), held = 0.78 * deep;
    float over = smoothstep(0.85, 1.0, stands / held) * (1.0 - smoothstep(0.12, 0.4, 1.0 - held / max(stands, 1e-6)));
    float skin = 0.15 * top, r = (top - 0.94 * skin) / 1.94, turn = 1.9199 - 2.4435 * over;
    // x how far ahead of the crest the tip is, y how high.
    vec2 tip = vec2(min(1.0, 0.09 * length_ / top) * smoothstep(0.5, 1.0, stands / held) * top - (r + skin) * cos(1.9199) + r * cos(turn),
                    top - (r + skin) * sin(1.9199) + r * sin(turn));
    // Two kinds of drop, turn about: water shed from the lip's tip as it goes over, which falls as a curtain in front of the face; and
    // the water thrown up where the lip comes down on the water ahead, and after that by the bore's front as it runs in.
    bool splash = mod(j, 2.0) > 0.5;
    float thrown = (splash ? max(smoothstep(0.6, 1.0, over), 0.5 * crest.y * crest.z) : smoothstep(0.12, 0.6, over)) * u_sprayGrid.w;
    if (thrown <= 0.0) return;
    // The tip is over this place before the crest is, by as long as the wave takes to cover the distance between them: a drop's
    // clock starts then.
    beat += max(tip.x, 0.0) / length_;
    float wave = floor(beat);
    vec3 thisWave = sprayHash(vec3(cell + 17.0 * j, wave));
    if (thisWave.z >= thrown) return;
    float age = fract(beat) * period - thisWave.x * 0.06 * period;
    if (age < 0.0 || age > u_sprayShape.w) return;
    float e = max(step_, length_ * 0.05);
    vec2 toSea = vec2(waterZoneSurf(p + vec2(e, 0.0)) - waterZoneSurf(p - vec2(e, 0.0)), waterZoneSurf(p + vec2(0.0, e)) - waterZoneSurf(p - vec2(0.0, e)));
    float run = length(toSea);
    if (run < 1e-6) return;
    vec2 ashore = -toSea / run, along = vec2(-ashore.y, ashore.x);
    vec3 way = sprayHash(vec3(cell.yx + 31.0, wave + 7.0 * j));
    float g = u_waveGravity, leap = sqrt(2.0 * g * top);
    // Shed from the tip, a drop has the lip's own speed and falls from the tip's height; thrown up by the lip's fall, it leaves the
    // water at about the speed a body falling the wave's height would hit it, and is carried on slower than the wave.
    float up = splash ? leap * (0.35 + 0.75 * way.x) : leap * (0.25 * way.x - 0.1);
    vec2 on = (ashore * (splash ? 0.35 + 0.45 * way.y : 0.95 + 0.25 * way.y) + along * (0.25 * (way.z - 0.5))) * celerity;
    vec3 start = vec3(p.x, zone.x + (splash ? 0.05 * top : max(tip.y, 0.1 * top) * (0.85 + 0.3 * own.z)), p.y);
    // The mist is the same water broken too fine to fall: it leaves as the drops do, is stopped by the air within a couple of
    // metres, and hangs there thinning while the drops go on. carried is how long it has in effect been moving.
    float life = mist ? u_sprayShape.w * (0.45 + 0.35 * thisWave.y) : u_sprayShape.w;
    if (age > life) return;
    float carried = mist ? (1.0 - exp(-2.6 * age)) / 2.6 : age, weight = mist ? 0.18 : 1.0;
    vec3 head = start + vec3(on.x * carried, up * carried - 0.5 * g * weight * age * age, on.y * carried);
    if (head.y < zone.x) return;
    vec3 velocity = mist ? vec3(0.0, 1.0, 0.0) : vec3(on.x, up - g * age, on.y);
    // The edge of the grid: drops come in over the last fifth of its reach.
    vec2 off = abs(head.xz - eye.xz) / u_sprayEye.w;
    float k = age / life;
    float w = (mist ? u_sprayShape.z * (0.5 + 0.9 * k) : u_sprayShape.x) * (0.6 + 0.8 * own.z) * (1.0 - smoothstep(0.8, 1.0, max(off.x, off.y)));
    if (w <= 0.0) return;
    // Two things go to the pixels in the normal (a quad has nothing else of its own to carry them in): in y how much of it is left,
    // and in x how much spray stands between it and the sun, which is more the lower in the cloud it is and the more is thrown here.
    float under = mist ? min(thrown, 1.0) * (1.0 - clamp((head.y - zone.x) / (1.3 * top), 0.0, 1.0)) : 0.0;
    localNormal = vec3(under, mist ? smoothstep(0.0, 0.12, k) * (1.0 - k) * (1.0 - k) : 1.0, 0.0);
    float speed = length(velocity);
    vec3 dir = speed > 1e-4 ? velocity / speed : vec3(0.0, 1.0, 0.0);
    vec3 tail = head - dir * (mist ? 0.0 : speed * u_sprayShape.y);
    vec3 view = normalize((head + tail) * 0.5 - eye);
    vec3 across = cross(dir, view);
    float lean = length(across);
    across = lean > 1e-3 ? across / lean : normalize(cross(view, abs(view.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 upward = normalize(cross(view, across));
    local = mix(tail, head, uv.y) + across * ((uv.x - 0.5) * w) + upward * ((uv.y - 0.5) * w);
    // And in z how far over the water this corner is, in the patch's own widths: a patch of mist that dips into the water thins
    // out toward it, where a flat quad would be cut off along a line.
    localNormal.z = mist ? (local.y - zone.x) / w : 1.0;
}
#pragma end

#pragma vertexoffset wgsl
${WATER_ZONE_LAYER_WGSL}
${WATER_ZONE_FIELD_WGSL}
${WATER_ZONE_SURF_WGSL}
${WATER_ZONE_STILL_WGSL}
${WATER_SURF_WGSL}
fn sprayHash(q : vec3f) -> vec3f {
    var p = fract(q * vec3f(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
}
fn sprayZoneAt(uv : vec2f) -> vec4f {
    let size = mc.u_sprayLook.zw;
    let f = clamp(uv, vec2f(0.0), vec2f(1.0)) * (size - vec2f(1.0));
    let i = min(floor(f), max(size - vec2f(2.0), vec2f(0.0)));
    let t = f - i;
    let a = textureSampleLevel(u_zoneHeights, u_zoneHeights_s, (i + vec2f(0.5, 0.5)) / size, 0.0);
    let b = textureSampleLevel(u_zoneHeights, u_zoneHeights_s, (i + vec2f(1.5, 0.5)) / size, 0.0);
    let c = textureSampleLevel(u_zoneHeights, u_zoneHeights_s, (i + vec2f(0.5, 1.5)) / size, 0.0);
    let d = textureSampleLevel(u_zoneHeights, u_zoneHeights_s, (i + vec2f(1.5, 1.5)) / size, 0.0);
    let ha = vec4f(a.r * 65280.0 + a.g * 255.0, b.r * 65280.0 + b.g * 255.0, c.r * 65280.0 + c.g * 255.0, d.r * 65280.0 + d.g * 255.0) / 65535.0;
    let h = mix(mix(ha.x, ha.y, t.x), mix(ha.z, ha.w, t.x), t.y);
    let da = mix(mix(a.ba * vec2f(a.b, 1.0), b.ba * vec2f(b.b, 1.0), t.x), mix(c.ba * vec2f(c.b, 1.0), d.ba * vec2f(d.b, 1.0), t.x), t.y);
    let e = textureSampleLevel(u_zoneExposure, u_zoneExposure_s, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0).r;
    return vec4f(mc.u_zoneHeight.x + h * mc.u_zoneHeight.y, da.x * mc.u_zoneRange.w,
                 da.y * mc.u_zoneRange.y * mix(1.0, mc.u_waveHeight, e) / max(mc.u_waveHeight, 1e-3), e);
}
fn esMaterialVertex(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, uv : vec2f) {
    let id = (*local).x;
    let eye = mc.u_sprayEye.xyz;
    *local = eye;
    *localNormal = vec3f(0.0, 1.0, 0.0);
    if (mc.u_zoneOn < 0.5 || mc.u_surfHeight <= 0.0 || mc.u_sprayGrid.w <= 0.0) { return; }
    let step_ = mc.u_sprayGrid.x;
    let side = mc.u_sprayGrid.y;
    let per = mc.u_sprayGrid.z;
    let place = floor(id / per);
    let j = id - place * per;
    let cell = floor(eye.xz / step_) + vec2f(place - side * floor(place / side), floor(place / side)) - vec2f(0.5 * side);
    let own = sprayHash(vec3f(cell, j));
    let p = (cell + own.xy) * step_;
    let zuv = (p - mc.u_zoneOrigin) / max(mc.u_zoneSize, vec2f(1e-4));
    if (zuv.x < 0.0 || zuv.x > 1.0 || zuv.y < 0.0 || zuv.y > 1.0) { return; }
    let length_ = mc.u_surfLength;
    let celerity = sqrt(mc.u_waveGravity * length_ / 6.2831853) * mc.u_surfSpeed;
    if (celerity <= 0.0) { return; }
    let mist = mc.u_sprayLook.x > 0.5;
    if (mist && j > 1.5) { return; }
    let field = waterZoneField(p);
    if (field.x <= 0.0 || field.x > 4.0 * length_) { return; }
    let period = length_ / celerity;
    var beat = waterZoneSurf(p) / length_ + celerity * tc.u_time.x / length_;
    let since = fract(beat);
    let tallest = 1.5 * mc.u_surfHeight * mc.u_zoneRange.y * max(mc.u_waveHeight, 1.0);
    let lead = (min(tallest, 0.09 * length_) + 0.65 * tallest) / length_;
    if (since > mc.u_sprayShape.w / period + 0.06 && since < 1.0 - lead) { return; }
    let zone = sprayZoneAt(zuv);
    let most = mc.u_surfHeight * mc.u_waveHeight * zone.z * zone.w * waterZoneStill(p);
    if (most <= 0.0 || zone.y >= mc.u_zoneRange.w * 0.99) { return; }
    let crest = waterSurf(0.0, field.x, most, 0.0, zone.y);
    let top = crest.x;
    if (top <= 0.0) { return; }
    let deep = max(zone.y, 1e-4 * length_);
    let stands = most * clamp(pow(length_ / (2.0 * deep), 0.25), 1.0, 1.5);
    let held = 0.78 * deep;
    let over = smoothstep(0.85, 1.0, stands / held) * (1.0 - smoothstep(0.12, 0.4, 1.0 - held / max(stands, 1e-6)));
    let skin = 0.15 * top;
    let r = (top - 0.94 * skin) / 1.94;
    let turn = 1.9199 - 2.4435 * over;
    let tip = vec2f(min(1.0, 0.09 * length_ / top) * smoothstep(0.5, 1.0, stands / held) * top - (r + skin) * cos(1.9199) + r * cos(turn),
                    top - (r + skin) * sin(1.9199) + r * sin(turn));
    let splash = (j - 2.0 * floor(j / 2.0)) > 0.5;
    var thrown = smoothstep(0.12, 0.6, over) * mc.u_sprayGrid.w;
    if (splash) { thrown = max(smoothstep(0.6, 1.0, over), 0.5 * crest.y * crest.z) * mc.u_sprayGrid.w; }
    if (thrown <= 0.0) { return; }
    beat = beat + max(tip.x, 0.0) / length_;
    let wave = floor(beat);
    let thisWave = sprayHash(vec3f(cell + vec2f(17.0 * j), wave));
    if (thisWave.z >= thrown) { return; }
    let age = fract(beat) * period - thisWave.x * 0.06 * period;
    if (age < 0.0 || age > mc.u_sprayShape.w) { return; }
    let e = max(step_, length_ * 0.05);
    let toSea = vec2f(waterZoneSurf(p + vec2f(e, 0.0)) - waterZoneSurf(p - vec2f(e, 0.0)), waterZoneSurf(p + vec2f(0.0, e)) - waterZoneSurf(p - vec2f(0.0, e)));
    let run = length(toSea);
    if (run < 1e-6) { return; }
    let ashore = -toSea / run;
    let along = vec2f(-ashore.y, ashore.x);
    let way = sprayHash(vec3f(cell.yx + vec2f(31.0), wave + 7.0 * j));
    let g = mc.u_waveGravity;
    let leap = sqrt(2.0 * g * top);
    var up = leap * (0.25 * way.x - 0.1);
    var on = (ashore * (0.95 + 0.25 * way.y) + along * (0.25 * (way.z - 0.5))) * celerity;
    var start = vec3f(p.x, zone.x + max(tip.y, 0.1 * top) * (0.85 + 0.3 * own.z), p.y);
    if (splash) {
        up = leap * (0.35 + 0.75 * way.x);
        on = (ashore * (0.35 + 0.45 * way.y) + along * (0.25 * (way.z - 0.5))) * celerity;
        start = vec3f(p.x, zone.x + 0.05 * top, p.y);
    }
    var life = mc.u_sprayShape.w;
    var carried = age;
    var weight = 1.0;
    if (mist) {
        life = mc.u_sprayShape.w * (0.45 + 0.35 * thisWave.y);
        carried = (1.0 - exp(-2.6 * age)) / 2.6;
        weight = 0.18;
    }
    if (age > life) { return; }
    let head = start + vec3f(on.x * carried, up * carried - 0.5 * g * weight * age * age, on.y * carried);
    if (head.y < zone.x) { return; }
    var velocity = vec3f(on.x, up - g * age, on.y);
    if (mist) { velocity = vec3f(0.0, 1.0, 0.0); }
    let off = abs(head.xz - eye.xz) / mc.u_sprayEye.w;
    let k = age / life;
    var w = mc.u_sprayShape.x * (0.6 + 0.8 * own.z) * (1.0 - smoothstep(0.8, 1.0, max(off.x, off.y)));
    var left = 1.0;
    var streak = mc.u_sprayShape.y;
    if (mist) {
        w = mc.u_sprayShape.z * (0.5 + 0.9 * k) * (0.6 + 0.8 * own.z) * (1.0 - smoothstep(0.8, 1.0, max(off.x, off.y)));
        left = smoothstep(0.0, 0.12, k) * (1.0 - k) * (1.0 - k);
        streak = 0.0;
    }
    if (w <= 0.0) { return; }
    var under = 0.0;
    if (mist) { under = min(thrown, 1.0) * (1.0 - clamp((head.y - zone.x) / (1.3 * top), 0.0, 1.0)); }
    *localNormal = vec3f(under, left, 0.0);
    let speed = length(velocity);
    var dir = vec3f(0.0, 1.0, 0.0);
    if (speed > 1e-4) { dir = velocity / speed; }
    let tail = head - dir * (speed * streak);
    let view = normalize((head + tail) * 0.5 - eye);
    var across = cross(dir, view);
    let lean = length(across);
    if (lean > 1e-3) { across = across / lean; }
    else if (abs(view.y) < 0.9) { across = normalize(cross(view, vec3f(0.0, 1.0, 0.0))); }
    else { across = normalize(cross(view, vec3f(1.0, 0.0, 0.0))); }
    let upward = normalize(cross(view, across));
    *local = mix(tail, head, uv.y) + across * ((uv.x - 0.5) * w) + upward * ((uv.y - 0.5) * w);
    if (mist) { (*localNormal).z = ((*local).y - zone.x) / w; } else { (*localNormal).z = 1.0; }
}
#pragma end

#pragma fragment
precision highp float;

in vec4 v_color;
in vec2 v_texCoord;
in highp vec2 v_worldPos;
#ifdef MESH_NORMALS
in highp vec3 v_worldNormal;
in highp vec3 v_worldXYZ;
#endif

#ifdef ES_GBUFFER
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragSurface;
layout(location = 2) out vec4 fragAlbedo;
#else
out vec4 fragColor;
#endif

${SUN_MESH_SHADOW_GLSL}
/// The share of the sun's light that reaches a point, by one tap of its shadow map (the Water shader's own way of asking).
float spraySunVisibility(vec3 worldPos, ivec2 tiles) {
#ifdef ES_RECEIVE_SHADOW
    float strength = sunMeshShadowStrength(tiles);
    if (strength <= 0.0) return 1.0;
    for (int k = 0; k < 16; ++k) {
        if (k >= tiles.y) break;
        int t = tiles.x + k;
        vec4 c = u_shadowMatrix[t] * vec4(worldPos, 1.0);
        if (c.w <= 0.0) continue;
        vec3 proj = c.xyz / c.w;
        vec2 uv = proj.xy * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || proj.z < 0.0 || proj.z > 1.0) continue;
        vec4 rect = u_shadowTile[t];
        vec2 lo = rect.xy + u_shadowParams.y * 0.5, hi = rect.xy + rect.z - u_shadowParams.y * 0.5;
        float d = unpackDepth(textureLod(u_shadowMap, clamp(rect.xy + uv * rect.z, lo, hi), 0.0).rgb);
        return d < clamp(proj.z * 0.5 + 0.5, 0.0, 1.0) - 0.0025 ? 1.0 - strength : 1.0;
    }
#endif
    return 1.0;
}

void main() {
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
    float left = clamp(v_worldNormal.y, 0.0, 1.0), under = clamp(v_worldNormal.x, 0.0, 1.0), above = v_worldNormal.z;
#else
    highp vec3 P = vec3(v_worldPos.x, 0.0, v_worldPos.y);
    float left = 1.0, under = 0.0, above = 1.0;
#endif
    highp vec3 V = viewDirection(P);
    // A drop is a bead; the mist a patch with no edge to it, thin enough that it is many of them one over another that make a
    // cloud: each takes a little of the light behind it, and what gets through a depth of them falls off as it does through a mist.
    float r = length(v_texCoord * 2.0 - 1.0);
    float soft = 1.0 - smoothstep(0.0, 1.0, r);
    float alpha = (u_sprayLook.x > 0.5 ? soft * soft * smoothstep(-0.3, 0.1, above) : 1.0 - smoothstep(0.35, 1.0, r)) * u_sprayLook.y * left;
    if (alpha < 0.004) discard;
    // Where the sun stands, and what it gives.
    vec3 toSun = vec3(0.0, 1.0, 0.0), sun = vec3(0.0);
    int slot = int(u_shadowParams.z) - 1;
    if (slot >= 0) {
        Light l = u_lights[slot];
        toSun = -normalize(vec3(l.posDir.x, l.posDir.y, l.posDir.w));
        // Spray in the shadow of a headland or a hull has the sky's light and none of the sun's.
        sun = l.color.rgb * l.color.a * spraySunVisibility(P, ivec2(int(l.shadowMap.x), int(mod(l.shadowMap.y, 8.0))));
    }
    // The sky's light, as a white thing turned just away from the sun takes it: all the engine gives a surface but the sun itself.
    vec3 away = normalize(vec3(0.0, 1.0, 0.0) - toSun * (toSun.y + 0.02));
    vec3 sky = applyLightingSurface(u_sprayColor.rgb, away, P, V, 0.0, 1.0, 0.5, 1.0, surfaceExtNone(away));
    // The sun's, as drops of water scatter it: most of it on nearly the way it was going, so spray between the eye and the sun is
    // far brighter than spray the sun is behind the eye of, and a little of it back (two lobes of Henyey and Greenstein's, 0.7
    // forward and 0.2 back, the forward one held where the sun itself would be). And less of it the more spray it came through.
    float c = dot(-toSun, V);
    float forward = min(0.51 / pow(1.49 - 1.4 * c, 1.5), 3.0), back = 0.96 / pow(1.04 + 0.4 * c, 1.5);
    float through = exp(-2.5 * under / max(toSun.y, 0.25));
    vec3 lit = sky + u_sprayColor.rgb * sun * (mix(back, forward, 0.5) * 1.5 * mix(0.2, 1.0, through));
    fragColor = vec4(lit, alpha);
#ifdef ES_GBUFFER
    fragSurface = vec4(0.5, 0.5, 1.0, 0.0);
    fragAlbedo = vec4(u_sprayColor.rgb, 1.0);
#endif
}
#pragma end
`;

/** The spray's mesh: one quad a drop, its number in each corner's x (the vertex stage puts it in the world). */
export function buildSprayDrops(count: number): MeshData {
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
    ]);
    const at = (semantic: number): number => channels.find((c) => c.semantic === semantic)!.offset;
    const posAt = at(MeshChannel.Position), uvAt = at(MeshChannel.TexCoord0), normalAt = at(MeshChannel.Normal);
    const vertices = new Uint8Array(count * 4 * vertexStride);
    const view = new DataView(vertices.buffer);
    const indices = new Uint32Array(count * 6);
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
    for (let d = 0; d < count; d++) {
        for (let k = 0; k < 4; k++) {
            const o = (d * 4 + k) * vertexStride;
            view.setFloat32(o + posAt, d, true);
            view.setFloat32(o + uvAt, corners[k]![0], true);
            view.setFloat32(o + uvAt + 4, corners[k]![1], true);
            view.setFloat32(o + normalAt + 4, 1, true);
        }
        indices.set([d * 4, d * 4 + 1, d * 4 + 2, d * 4, d * 4 + 2, d * 4 + 3], d * 6);
    }
    return { vertices, vertexStride, vertexCount: count * 4, channels, indices, aabbMin: [-1e9, -1e9, -1e9], aabbMax: [1e9, 1e9, 1e9] };
}
