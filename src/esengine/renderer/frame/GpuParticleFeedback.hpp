// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    GpuParticleFeedback.hpp
 * @brief   The particle kernel as WebGL2 runs it: two vertex stages whose outputs are kept (transform feedback).
 *
 * @details GpuParticles.cpp's WGSL kernel advances a particle and writes its instance in one invocation. A vertex stage
 *          can write one record into one buffer, so here it is two: the step reads a particle's state and writes its
 *          next state into the other buffer of a pair, then the look reads that state and writes the instance the
 *          particle draw reads. Both read the same Params block, laid out as the WGSL one (vec4s only, std140).
 *
 *          What the step leaves out is what a vertex stage cannot do: append an event (child emitters, collision
 *          reports), keep a trail of earlier points, and read the depth a frame left. An emitter that needs one of
 *          those is simulated on the CPU on such a device (ParticleSystem::gpuSimulates).
 *
 *          Size and colour over life are read at the age after a collision's lifetime loss, where the WGSL kernel
 *          reads them at the age before it: the frame a particle bounces, it may look one step older.
 */
#pragma once

namespace esengine::gpu_particle_feedback {

// In pieces: MSVC refuses one string literal past 16 KB.
inline constexpr const char* kCommon = R"GLSL(#version 300 es
precision highp float;
precision highp int;

layout(std140) uniform Params {
    uvec4 p0; uvec4 p1;
    vec4 p2; vec4 p3; vec4 p4; vec4 p5; vec4 p6; vec4 p7;
    vec4 p8; vec4 p9; vec4 p10;
    uvec4 p11;
    vec4 startColor; vec4 endColor;
    vec4 origin; vec4 scale;
    vec4 rot0; vec4 rot1; vec4 rot2;
    vec4 local;
    vec4 shift;
    vec4 localDrawOrigin;
    vec4 fields[24];
    vec4 colorLut[32];
    vec4 sizeLut[8];
    vec4 speedLut[8];
    uvec4 p12; vec4 p13; uvec4 p14; vec4 p15;
    vec4 camera;
    mat4 depthClip; mat4 depthWorld;
    vec4 depthOrigin;
    vec4 p16; vec4 p17;
} P;

layout(location = 0) in vec4 a_pa;
layout(location = 1) in vec4 a_vl;
layout(location = 2) in vec4 a_ms;

uint rng;

uint pcg(uint v) {
    uint s = v * 747796405u + 2891336453u;
    uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
    return (w >> 22u) ^ w;
}
float rand() {
    rng = pcg(rng);
    return float(rng) * 2.3283064365386963e-10;
}
float rr(float a, float b) {
    if (a >= b) return a;
    return a + (b - a) * rand();
}

float ease(float kind, float t) {
    if (kind > 2.5) return t < 0.5 ? 2.0 * t * t : -1.0 + (4.0 - 2.0 * t) * t;
    if (kind > 1.5) return t * (2.0 - t);
    if (kind > 0.5) return t * t;
    return t;
}
float lutF(uint which, float t) {
    float f = clamp(t, 0.0, 1.0) * 31.0;
    uint i = uint(f);
    uint j = min(i + 1u, 31u);
    float a;
    float b;
    if (which == 0u) {
        a = P.sizeLut[i >> 2u][i & 3u];
        b = P.sizeLut[j >> 2u][j & 3u];
    } else {
        a = P.speedLut[i >> 2u][i & 3u];
        b = P.speedLut[j >> 2u][j & 3u];
    }
    return mix(a, b, f - float(i));
}
vec4 lutC(float t) {
    float f = clamp(t, 0.0, 1.0) * 31.0;
    uint i = uint(f);
    uint j = min(i + 1u, 31u);
    return mix(P.colorLut[i], P.colorLut[j], f - float(i));
}
mat3 emitterRotation() { return mat3(P.rot0.xyz, P.rot1.xyz, P.rot2.xyz); }
)GLSL";

inline constexpr const char* kStep = R"GLSL(
layout(std140) uniform Colliders { uvec4 c[256]; } C;

out vec4 o_pa;
out vec4 o_vl;
out vec4 o_ms;

vec3 hitPoint;
vec3 hitNormal;

vec3 coneDir(float halfAngle) {
    float cosT = rr(cos(halfAngle), 1.0);
    float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
    float phi = rr(0.0, P.p17.x);
    return vec3(sinT * cos(phi), cosT, sinT * sin(phi));
}
vec3 planarAim() {
    float a = rr(P.p9.x, P.p9.y);
    return vec3(cos(a), sin(a), 0.0);
}

float hash2(int x, int y) {
    uint h = uint(x) * 374761393u + uint(y) * 668265263u;
    h = (h ^ (h >> 13u)) * 1274126177u;
    h = h ^ (h >> 16u);
    return float(h) * (1.0 / 4294967295.0);
}
vec2 grad2(int x, int y) {
    float a = hash2(x, y) * 6.283185307179586;
    return vec2(cos(a), sin(a));
}
float fade(float t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }
float perlin2(vec2 p) {
    vec2 pi = floor(p);
    vec2 pf = p - pi;
    int x0 = int(pi.x);
    int y0 = int(pi.y);
    float n00 = dot(grad2(x0, y0), pf);
    float n10 = dot(grad2(x0 + 1, y0), pf - vec2(1.0, 0.0));
    float n01 = dot(grad2(x0, y0 + 1), pf - vec2(0.0, 1.0));
    float n11 = dot(grad2(x0 + 1, y0 + 1), pf - vec2(1.0, 1.0));
    float ux = fade(pf.x);
    float uy = fade(pf.y);
    return mix(mix(n00, n10, ux), mix(n01, n11, ux), uy);
}
float fbm2(vec2 p, uint octaves) {
    float sum = 0.0;
    float amp = 1.0;
    float freq = 1.0;
    float norm = 0.0;
    uint n = clamp(octaves, 1u, 8u);
    for (uint i = 0u; i < 8u; ++i) {
        if (i >= n) break;
        sum += amp * perlin2(p * freq);
        norm += amp;
        freq *= 2.0;
        amp *= 0.5;
    }
    return norm > 0.0 ? sum / norm : 0.0;
}
vec2 curl(vec2 p, uint octaves) {
    float e = 0.1;
    float dpdx = fbm2(p + vec2(e, 0.0), octaves) - fbm2(p - vec2(e, 0.0), octaves);
    float dpdy = fbm2(p + vec2(0.0, e), octaves) - fbm2(p - vec2(0.0, e), octaves);
    return vec2(dpdy, -dpdx) * (0.25 / (2.0 * e));
}

vec3 applyField(uint k, vec3 pos, vec3 vel, float dt) {
    vec4 a = P.fields[k * 3u];
    vec4 b = P.fields[k * 3u + 1u];
    vec4 c = P.fields[k * 3u + 2u];
    vec3 toField = a.xyz - pos;
    float distSq = dot(toField, toField);
    float factor = 1.0;
    if (c.x > 0.0) {
        if (distSq > c.x * c.x) return vel;
        if (c.y > 0.5) factor = 1.0 - sqrt(distSq) / c.x;
    }
    float strength = b.w;
    vec3 v = vel;
    uint kind = uint(a.w + 0.5);
    if (kind == 0u) {
        v += b.xyz * (strength * factor * dt);
    } else if (kind == 1u) {
        float d = sqrt(distSq);
        if (d > 1e-4) v += (toField / d) * (strength * factor * dt);
    } else if (kind == 2u) {
        float d = sqrt(distSq);
        if (d > 1e-4) {
            vec3 radial = -toField / d;
            vec3 axis = length(b.xyz) > 1e-6 ? normalize(b.xyz) : vec3(0.0, 0.0, 1.0);
            vec3 perp = cross(axis, radial);
            float pl = length(perp);
            if (pl > 1e-6) v += (perp / pl) * (strength * factor * dt);
        }
    } else {
        v *= 1.0 - min(strength * factor * dt, 1.0);
    }
    return v;
}

vec3 turnBack(vec4 q, vec3 v) {
    vec3 u = -q.xyz;
    return v + 2.0 * cross(u, cross(u, v) + q.w * v);
}
float sdfOne(uint k, vec3 point) {
    vec4 at = uintBitsToFloat(C.c[k * 4u]);
    vec4 rot = uintBitsToFloat(C.c[k * 4u + 1u]);
    vec4 ext = uintBitsToFloat(C.c[k * 4u + 2u]);
    vec3 q = turnBack(rot, point - at.xyz);
    float d;
    if (at.w > 1.5) {
        float along = clamp(q.y, -ext.y, ext.y);
        d = length(vec3(q.x, q.y - along, q.z)) - ext.x;
    } else if (at.w > 0.5) {
        vec3 over = abs(q) - ext.xyz;
        d = length(max(over, vec3(0.0))) + min(max(over.x, max(over.y, over.z)), 0.0);
    } else {
        d = length(q) - ext.x;
    }
    return ext.w > 0.5 ? -d : d;
}
bool sdfHit(vec3 point, vec3 vel) {
    float least = 0.0;
    uint count = min(P.p12.w, 64u);
    uint found = count;
    for (uint k = 0u; k < 64u; ++k) {
        if (k >= count) break;
        if ((C.c[k * 4u + 3u].x & P.p14.y) == 0u) continue;
        float d = sdfOne(k, point);
        if (d < least) { least = d; found = k; }
    }
    if (found == count) return false;
    float e = max(0.01, -least * 0.1);
    vec3 g = vec3(
        sdfOne(found, point + vec3(e, 0.0, 0.0)) - sdfOne(found, point - vec3(e, 0.0, 0.0)),
        sdfOne(found, point + vec3(0.0, e, 0.0)) - sdfOne(found, point - vec3(0.0, e, 0.0)),
        sdfOne(found, point + vec3(0.0, 0.0, e)) - sdfOne(found, point - vec3(0.0, 0.0, e)));
    float size = length(g);
    if (size < 1e-6) return false;
    vec3 normal = g / size;
    if (dot(vel, normal) >= 0.0) return false;
    hitNormal = normal;
    hitPoint = point - normal * least;
    return true;
}
)GLSL";

inline constexpr const char* kStepMain = R"GLSL(
void bornState(vec3 origin, bool world) {
    float life = rr(P.p2.z, P.p2.w);
    float startSize = rr(P.p3.z, P.p3.w);
    float endSize = rr(P.p4.x, P.p4.y);
    float rot = rr(P.p4.z, P.p4.w);
    float angVel = rr(P.p5.x, P.p5.y);

    vec3 pos = vec3(0.0);
    vec3 dir = vec3(0.0, 1.0, 0.0);
    uint shape = P.p1.z;
    if (shape == 1u) {
        float angle = rr(0.0, P.p17.x);
        float radius = rr(P.p17.y * P.p7.z, P.p7.z);
        pos = vec3(cos(angle) * radius, sin(angle) * radius, 0.0);
        dir = radius > 0.001 ? pos / radius : planarAim();
    } else if (shape == 2u) {
        vec3 h = P.p8.xyz * 0.5;
        float x = rr(-h.x, h.x);
        float y = rr(-h.y, h.y);
        float z = 0.0;
        if (P.p8.z > 0.0) z = rr(-h.z, h.z);
        pos = vec3(x, y, z);
        dir = planarAim();
    } else if (shape == 3u) {
        dir = coneDir(P.p7.w);
        pos = coneDir(P.p7.w) * rr(P.p17.y * P.p7.z, P.p7.z);
    } else if (shape == 4u || shape == 5u) {
        float cap2 = shape == 5u ? 1.5707963267948966 : 3.141592653589793;
        dir = coneDir(cap2);
        pos = coneDir(cap2) * (P.p7.z * pow(rr(P.p17.y * P.p17.y * P.p17.y, 1.0), 1.0 / 3.0));
    } else {
        dir = planarAim();
    }
    float speed = rr(P.p3.x, P.p3.y);
    mat3 R = emitterRotation();
    vec3 wpos;
    vec3 wdir;
    if (!world) {
        wpos = origin + pos * P.scale.xyz;
        wdir = dir;
    } else {
        wpos = origin + R * (pos * P.scale.xyz);
        wdir = R * dir;
    }
    o_pa = vec4(wpos, 0.0);
    o_vl = vec4(wdir * speed, max(life, 1e-4));
    o_ms = vec4(startSize, endSize, rot, angVel);
}

void main() {
    uint cap = P.p0.x;
    uint i = uint(gl_VertexID);
    uint flags = P.p1.y;
    o_pa = a_pa;
    o_vl = a_vl;
    o_ms = a_ms;
    // A reset and a new burst can reach the device in one step: the old slots are cleared, the births overwrite theirs.
    uint first = P.p0.y % cap;
    uint rel = (i + cap - first) % cap;
    if ((flags & 1u) != 0u && rel >= P.p0.z) {
        o_pa = vec4(0.0);
        o_vl = vec4(0.0);
        o_ms = vec4(0.0);
        return;
    }
    bool isLocal = (flags & 2u) != 0u;
    mat3 R = emitterRotation();
    float dt = P.p2.x;
    float stepDt = dt;
    bool born = false;
    rng = pcg(P.p1.x ^ (i * 2654435761u) ^ (P.p12.x * 40503u));

    if (rel < P.p0.z) {
        rng = pcg(P.p1.x ^ ((P.p0.y + rel) * 2654435761u));
        bornState(isLocal ? vec3(0.0) : P.origin.xyz, !isLocal);
        born = true;
        // Rate-born particles are spread across the step they were born in, so a fast emitter draws a line, not a row of clumps.
        if (rel < P.p0.w) stepDt = dt * (1.0 - (float(rel) + 0.5) / float(P.p0.w));
    }
    vec4 pa = o_pa;
    vec4 vl = o_vl;
    vec4 ms = o_ms;
    if (!born && pa.w >= vl.w) return;

    float life = vl.w;
    float age = pa.w + stepDt;
    if (age >= life) {
        o_pa.w = life;
        return;
    }
    vec3 pos = pa.xyz;
    vec3 vel = vl.xyz;
    float t = age / life;

    vel += vec3(P.p5.z, P.p5.w, P.p6.x) * stepDt;
    if (!isLocal) {
        for (uint k = 0u; k < 8u; ++k) {
            if (k >= P.p11.w) break;
            vel = applyField(k, pos, vel, stepDt);
        }
    }
    if (P.p6.y > 0.0) vel *= max(0.0, 1.0 - P.p6.y * stepDt);
    float speedMul = (flags & 32u) != 0u ? lutF(1u, t) : 1.0;
    pos += vel * speedMul * stepDt;
    // Orbital and radial velocity (ParticleOrbit.hpp): the position turns about the emitter and moves along the line from it.
    if ((flags & 16384u) != 0u) {
        vec3 centre = isLocal ? vec3(0.0) : P.origin.xyz;
        mat3 turnAxes = isLocal ? mat3(1.0) : R;
        vec3 off = pos - centre;
        vec3 turn = P.p16.xyz * stepDt;
        float angle = length(turn);
        if (angle > 1e-7) {
            vec3 k = turnAxes * (turn / angle);
            float c = cos(angle);
            off = off * c + cross(k, off) * sin(angle) + k * dot(k, off) * (1.0 - c);
        }
        float reach = length(off);
        if (P.p16.w != 0.0 && reach > 1e-5) off *= max(reach + P.p16.w * stepDt, 0.0) / reach;
        pos = centre + off;
    }

    if ((flags & 4u) != 0u) {
        vec2 flow = curl(pos.xy * P.p6.w + P.p7.xy, P.p1.w);
        pos += vec3(flow, 0.0) * P.p6.z * stepDt;
    }

    if ((flags & (64u | 256u)) != 0u) {
        vec3 point = isLocal ? P.origin.xyz + R * pos : pos;
        vec3 velW = isLocal ? R * vel : vel;
        bool collided = false;
        if ((flags & 64u) != 0u && point.y < P.p9.w && velW.y < 0.0) {
            hitPoint = vec3(point.x, P.p9.w, point.z);
            hitNormal = vec3(0.0, 1.0, 0.0);
            collided = true;
        } else if ((flags & 256u) != 0u) {
            collided = sdfHit(point, velW);
        }
        if (collided) {
            float approach = dot(velW, hitNormal);
            float fr = clamp(P.p10.y, 0.0, 1.0);
            float bounce = clamp(P.p10.x, 0.0, 1.0);
            velW = (velW - hitNormal * approach) * (1.0 - fr) - hitNormal * approach * bounce;
            point = hitPoint;
            if (isLocal) {
                pos = transpose(R) * (point - P.origin.xyz);
                vel = transpose(R) * velW;
            } else {
                pos = point;
                vel = velW;
            }
            age += clamp(P.p10.z, 0.0, 1.0) * life;
            if (age >= life) {
                o_pa.w = life;
                return;
            }
        }
    }

    float rotation = ms.z + ms.w * stepDt;
    o_pa = vec4(pos, age);
    o_vl = vec4(vel, life);
    o_ms = vec4(ms.x, ms.y, rotation, ms.w);
}
)GLSL";

inline constexpr const char* kLookMain = R"GLSL(
out vec4 o_at;        // px, py, pz, sx
out vec3 o_turn;      // sy, rotation, align
flat out uint o_color;
out vec4 o_uv;        // u0, v0, us, vs
out vec4 o_extra;     // age / life, random, intensity, life

uint pack4x8(vec4 c) {
    uvec4 b = uvec4(floor(clamp(c, 0.0, 1.0) * 255.0 + 0.5));
    return b.x | (b.y << 8u) | (b.z << 16u) | (b.w << 24u);
}

void main() {
    uint i = uint(gl_VertexID);
    float age = a_pa.w;
    float life = a_vl.w;
    if (life <= 0.0 || age >= life) {
        o_at = vec4(0.0);
        o_turn = vec3(0.0);
        o_color = 0u;
        o_uv = vec4(0.0, 0.0, 1.0, 1.0);
        o_extra = vec4(1.0, 0.0, 0.0, 0.0);
        return;
    }
    uint flags = P.p1.y;
    bool isLocal = (flags & 2u) != 0u;
    float t = age / life;
    vec3 pos = a_pa.xyz;
    float rotation = a_ms.z;

    float size = mix(a_ms.x, a_ms.y, ease(P.p8.w, t));
    if ((flags & 8u) != 0u) size = a_ms.x * lutF(0u, t);
    vec4 color = mix(P.startColor, P.endColor, ease(P.p9.z, t));
    if ((flags & 16u) != 0u) color = lutC(t);

    float u0 = 0.0;
    float v0 = 0.0;
    float us = 1.0;
    float vs = 1.0;
    uint cols = max(P.p11.x, 1u);
    uint rows = max(P.p11.y, 1u);
    float total = float(cols * rows);
    if (total > 1.0) {
        us = 1.0 / float(cols);
        vs = 1.0 / float(rows);
        if (P.p10.w > 0.0) {
            float raw = age * P.p10.w;
            float frameF = min(raw, total - 1.0);
            if (P.p11.z != 0u) frameF = raw - total * floor(raw / total);
            uint fi = uint(frameF);
            u0 = float(fi % cols) * us;
            v0 = float(fi / cols) * vs;
        }
    }

    vec3 renderPos = pos - P.shift.xyz;
    vec2 worldSize = vec2(size);
    if (isLocal) {
        vec3 rel3 = pos * vec3(P.local.z, P.local.w, 1.0);
        renderPos = P.localDrawOrigin.xyz + vec3(rel3.x * P.local.x - rel3.y * P.local.y, rel3.x * P.local.y + rel3.y * P.local.x, rel3.z);
        worldSize *= vec2(P.local.z, P.local.w);
    }
    o_at = vec4(renderPos, worldSize.x);
    o_turn = vec3(worldSize.y, rotation, P.p17.z);
    o_color = pack4x8(color);
    o_uv = vec4(u0, v0, us, vs);
    o_extra = vec4(clamp(age / life, 0.0, 1.0), float(pcg(i) >> 8u) / 16777216.0, P.p15.z, life);
}
)GLSL";

}  // namespace esengine::gpu_particle_feedback
