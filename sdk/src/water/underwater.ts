// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    underwater.ts
 * @brief   Seeing from under the water: the effect that fogs the world by how much water the light crossed, lights it with the sun through the waves, and the system that says when.
 *
 * @details The effect is the water's own: its definition and shader are registered here, with the rest of the water module, so a build with no water carries
 *          none of it. For each pixel it asks whether the pixel's place on the camera's near plane is under the surface (so a lens half in the water
 *          has a waterline across it, soft by `u_band`), and for those that are:
 *            - the light has crossed the submerged part of the distance from the eye to what it came from, and
 *              the water takes it out colour by colour (red first: the same absorption and density the surface's material draws with) and gives back
 *              its own colour, which dims with the depth where the ray starts;
 *            - what the camera sees is lit by the sun through the waves: a web of bright threads on what faces the sun and is not in shadow, from the
 *              pattern the surface draws (render/waterCaustics.ts), less the further the sun's light went through the water to reach it;
 *            - and the water between the camera and what it sees scatters the sun toward it: the same pattern marched along the ray, 24 steps, each
 *              step in light where the shadow map says the sun reaches it, which is what makes shafts.
 *          The post-process volumes ask the world's water module for each view's optical state at its eye.
 */
import type { App, Plugin } from '../app/app';
import type { Entity, Vec3 } from '../types';
import { worldUnitScale, worldUnitsPerMeter } from '../ecs/worldUnits';
import { WATER_DENSITY } from './waterShader';
import { Material } from '../render/material';
import { CAUSTICS_GLSL, CAUSTIC_PARAMS, CAUSTIC_FIELD_PARAMS, WATER_ZONE_LAYER_GLSL, WATER_CAUSTICS,
    waterReceiverNormalGlsl } from '../render/waterCaustics';
import { registerEffect } from '../postprocess/effects';
import { setUnderwaterResolver, lensReach, type UnderwaterState } from '../postprocess/underwater';
import { UnderwaterLook, WaterBody, WatersRes, type WaterBodyData, type WaterSample, type Waters } from './waterPlugin';
import { PlanetRegistryRes } from '../terrain/planetQuery';
import { IGN_GLSL, PHASE_HG_GLSL, SUN_MESH_SHADOW_GLSL } from '../render/shaderLib';
import { FOG_VIEW_DEPTH_GLSL, RAY_START_GLSL, SKY_FOG_LAYERS_GLSL, SKY_FOG_LAYERS_PARAMS,
    VIEW_RAY_DIRECTION_GLSL } from '../postprocess/sources/shared';
import { MOST_WATER_CAUSTIC_LAYERS, MOST_WATER_SHAFT_STEPS } from '../render/qualitySettings/water';

export const UNDERWATER_SHADER = `#pragma shader "PP Underwater"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_absorption color default(0.45,0.09,0.05,1)
#pragma param u_scatterColor color default(0.03,0.2,0.28,1)
#pragma param u_density float default(${WATER_DENSITY}) range(0,0.04)
#pragma param u_bedShade float default(1) range(0,1)
#pragma param u_amount float default(1) range(0,1)
#pragma param u_cameraDepth float default(0) range(0,100000)
#pragma param u_lightFalloff float default(0) range(0,1) unit(perLength)
#pragma param u_range float default(40000) range(10,1000000) unit(length)
#pragma param u_planeNx float default(0) range(-1,1)
#pragma param u_planeNy float default(1) range(-1,1)
#pragma param u_planeNz float default(0) range(-1,1)
#pragma param u_planeD float default(0) range(-1000000,1000000)
#pragma param u_waterPlaneAnchor vec4 default(0,0,0,0) ui(hidden)
#pragma param u_waterPlaneAnchorLow vec4 default(0,0,0,0) ui(hidden)
#pragma param u_band float default(0.25) range(0,1000) unit(length)
${CAUSTIC_PARAMS}
${CAUSTIC_FIELD_PARAMS}
#pragma param u_zoneSurfaceData texture default(white) texel(data)
#pragma param u_causticLevel float default(0)
#pragma param u_causticLevelLow float default(0) ui(hidden)
#pragma param u_lensSurface texture default(black) texel(data)
#pragma param u_managedSurface float default(0)
#pragma param u_hasSceneDepth float default(1) ui(hidden)
${SKY_FOG_LAYERS_PARAMS}
#pragma param u_shaftStrength float default(0.5) range(0,4)
#pragma param u_shaftRange float default(2000) range(10,100000) unit(length)
#pragma param u_shaftSteps float default(${MOST_WATER_SHAFT_STEPS}) range(1,${MOST_WATER_SHAFT_STEPS})
#pragma param u_shaftWalk float default(1) range(0,1)
#pragma param u_causticLayers float default(${MOST_WATER_CAUSTIC_LAYERS}) range(1,${MOST_WATER_CAUSTIC_LAYERS})
#pragma lights

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

const int SHAFT_STEPS = ${MOST_WATER_SHAFT_STEPS};

${WATER_ZONE_LAYER_GLSL}
${CAUSTICS_GLSL}
${RAY_START_GLSL}
${SUN_MESH_SHADOW_GLSL}
${VIEW_RAY_DIRECTION_GLSL}
${FOG_VIEW_DEPTH_GLSL}
${SKY_FOG_LAYERS_GLSL}
${IGN_GLSL}
/// How much of a ray's light a particle scatters toward the viewer: forward, the way water glows around the sun.
${PHASE_HG_GLSL}

// Integral of a unit exponential ramp, divided by its length. The limit at
// zero avoids cancellation when the total change in optical depth is small.
vec3 averageTransmission(vec3 thickness) {
    return mix(1.0 - 0.5 * thickness, (1.0 - exp(-thickness)) / max(thickness, vec3(0.01)),
        step(vec3(0.01), thickness));
}

vec2 readUnderwaterReceiverDepth(ivec2 pixel) {
    float depth = texelFetch(u_sceneDepth, pixel, 0).r;
    return vec2(depth, float(depth < 1.0 && (u_camera.w > 0.5 || depth > rayStartDepth())));
}

${waterReceiverNormalGlsl('readUnderwaterReceiverDepth', 'worldFromDepth')}

vec3 underwaterLayer(vec3 src, float coverage, float depth, bool sky) {
    vec3 lens = rayStart(v_texCoord);
    vec3 entry = viewRayOrigin(v_texCoord);
    vec3 target = sky ? entry : worldFromDepth(v_texCoord, depth);
    vec3 dir = sky ? esViewRayDirection(v_texCoord) : normalize(target - entry);
    bool ortho = u_camera.w <= 0.5;
    // Orthographic views can draw layers behind the plane their view rays start on.
    if (ortho && depth <= rayStartDepth()) return src;

    // The waterline: this pixel is under water where its place on the camera's near plane is below the surface at the camera.
    vec3 up = normalize(vec3(u_planeNx, u_planeNy, u_planeNz));
    // Move the surface into the frame before comparing any part of the ray to it.
    float planeOffset;
    if (u_waterPlaneAnchor.w > 0.5) {
        vec3 anchor = (u_waterPlaneAnchor.xyz - u_renderOrigin.xyz)
            + (u_waterPlaneAnchorLow.xyz - u_renderOriginLow.xyz);
        planeOffset = u_waterPlaneAnchorLow.w + dot(up, anchor);
    } else {
        planeOffset = u_planeD - dot(up, u_renderOrigin.xyz);
    }
    float immersion = planeOffset - dot(up, lens);
    float lensDepth = immersion;
    if (u_managedSurface > 0.5 && u_causticRect.z > 0.0) {
        vec2 fieldCorner = causticCornerInFrame(u_causticRect.xy, u_causticRectLow);
        vec2 lensUv = (lens.xz - fieldCorner) / u_causticRect.z;
        if (all(greaterThanEqual(lensUv, vec2(0.0))) && all(lessThanEqual(lensUv, vec2(1.0)))) {
            vec4 sampleAtLens = textureLod(u_lensSurface, lensUv, 0.0);
            vec2 horizontal = (sampleAtLens.rg * 255.0 - 128.0) / 127.0;
            if (dot(horizontal, horizontal) <= 1.001) {
                float elevation = causticHeightInFrame(u_causticElevation.x)
                    + dot(sampleAtLens.ba, vec2(256.0, 1.0) / 257.0) * u_causticElevation.y;
                immersion = elevation - lens.y;
                lensDepth = immersion * up.y;
            }
        }
    }
    float descent = -dot(up, dir);
    float entryDepth = planeOffset - dot(up, entry);
    bool managed = u_managedSurface > 0.5;
    // An emerging ray still crosses water when its near-plane sample is dry.
    bool risingFromWater = managed ? !ortho && entryDepth > 0.0 && lensDepth < entryDepth : descent < 0.0;
    float maskDepth = risingFromWater ? max(immersion, entryDepth) : immersion;
    float wet = smoothstep(-u_band, u_band, maskDepth);
    if (wet <= 0.0 || u_amount <= 0.0) return src;

    // The lens mask lives at the near plane, but light also crossed the water in
    // front of that plane. Keep any part of that interval that lies under water.
    if (!risingFromWater && descent > 0.0 && lensDepth < length(lens - entry) * descent) {
        entry = lens - dir * (max(lensDepth, 0.0) / descent);
    }
    // The water between the eye and what it sees, as far as that is: only the sky, which is nowhere, is given a length (u_range).
    // What is seen was cut off at that length too, and past it the water took nothing more out: the far surface and the far bed
    // kept half their light whatever lay between, and met at the horizon in a line.
    float len = sky ? u_range : length(target - entry);
    // The displaced mesh supplies the exit depth unless the exit itself was clipped.
    // In that case, interpolate between the sampled heights at the eye and the near plane.
    if (managed && risingFromWater && lensDepth <= 0.0) {
        len = min(len, length(lens - entry) * (entryDepth / (entryDepth - lensDepth)));
    } else if (!managed && risingFromWater) {
        len = min(len, max(entryDepth, 0.0) / -descent);
    }
    vec3 sigma = u_absorption.rgb * u_density;
    vec3 transmit = exp(-sigma * len);
    float extinction = max(dot(u_absorption.rgb, vec3(1.0 / 3.0)) * u_density, 1e-5);

    vec4 sunDir, sunColor;
    ivec2 tiles;
    findSun(sunDir, sunColor, tiles);
    float shadowStrength = sunMeshShadowStrength(tiles);
    vec3 lightUp = u_managedSurface > 0.5 ? vec3(0.0, 1.0, 0.0) : up;
    float restSurface = (u_causticLevel - u_renderOrigin.y) + (u_causticLevelLow - u_renderOriginLow.y);
    float lightSurface = u_managedSurface > 0.5 ? restSurface : planeOffset;
    float cosUp = dot(sunDir.xyz, lightUp);
    bool sunny = sunDir.w > 0.5 && cosUp > 0.0;
    vec3 sunWater = waterSunRay(sunDir.xyz, lightUp);
    float slant = max(dot(sunWater, lightUp), 0.08);

    // Managed surfaces arrive already lit. The standalone procedural effect has no world-space field.
    vec3 colour = src;
    if (u_causticRect.z == 0.0 && !sky && sunny && (u_causticStrength > 0.0 || u_causticBodyOcean.w > 0.5)) {
        ivec2 size = textureSize(u_sceneDepth, 0);
        vec3 fallback = dot(up, dir) > 0.0 ? -up : up;
        vec3 receiverDx, receiverDy;
        vec3 normal = waterReceiverNormal(fogDepthTexel(v_texCoord, size), size, depth, fallback, receiverDx, receiverDy);
        float below = lightSurface - dot(lightUp, target);
        vec3 light = waterReceiverLight(target, normal, lightUp, below, sunDir.xyz, sunColor, u_absorption.rgb * u_density,
                                        u_causticStrength, u_time.x, receiverDx, receiverDy);
        if (any(greaterThan(light, vec3(0.0)))) {
            float visibility = shadowStrength > 0.0 ? sunVisibility(target, tiles.x, tiles.y) : 1.0;
            colour *= 1.0 + light * mix(1.0, visibility, shadowStrength);
        }
    }
    // What lies under the water was lit through the water above it, colour by colour: the Water material dims the bed it is seen
    // through by the same law from above (its u_bedShade), and without this a bed seen from beside it was as bright as dry ground.
    if (!sky) colour *= exp(-sigma * (max(lightSurface - dot(lightUp, target), 0.0) * u_bedShade));

    // The water gives back its own colour, less of it the deeper the camera is: the light it scatters is what reached it from above.
    vec3 scatter = u_scatterColor.rgb;
#ifdef ES_LINEAR
    scatter = srgbToLinear(scatter);
#endif
    // A medium scatters incident radiance. In an unlit scene it contributes no light
    // of its own. The environment's DC coefficient is its mean incident radiance.
    vec3 skyLight = max(u_ambient.rgb + 0.282095 * u_envIrradiance[0].rgb * u_envTint.rgb, vec3(0.0));
    vec3 direct = sunny ? sunColor.rgb * sunColor.a * max(cosUp,0.0) : vec3(0.0);
    // The light a place in the water has to scatter came down through the water above it, colour by colour, on a slant (0.8: the
    // sky's light comes from all over it); u_lightFalloff is murk on top of that.
    vec3 dim = sigma / 0.8 + u_lightFalloff;
    float scatterDepth = u_cameraDepth;
    if (ortho) {
        // Parallel rays start at different heights. Authored volumes keep their centre-depth setting;
        // water bodies already measured the local surface for each ray at the waterline.
        scatterDepth = max(u_managedSurface > 0.5 ? lensDepth
            : u_cameraDepth + dot(up, rayStart(vec2(0.5)) - lens), 0.0);
    }
    // Integrate the light coming down to each point and traveling back to the eye.
    // The authored lighting depth can reach zero before the ray ends. Beyond that
    // point the incident light stays at its surface value, with view absorption.
    float dimmedLength = descent < 0.0 ? min(len, scatterDepth / -descent) : len;
    vec3 start = dim * scatterDepth;
    vec3 end = sigma * dimmedLength + dim * max(scatterDepth + descent * dimmedLength, 0.0);
    vec3 change = (sigma + dim * descent) * dimmedLength;
    vec3 gathered = sigma * dimmedLength * exp(-min(start, end)) * averageTransmission(abs(change));
    if (dimmedLength < len) {
        vec3 remaining = sigma * (len - dimmedLength);
        gathered += exp(-sigma * dimmedLength) * remaining * averageTransmission(remaining);
    }
    vec3 col = colour * transmit + coverage * scatter * (skyLight + direct) * gathered;

    // Shafts: the sun scattered toward the eye by the water along the ray, wherever the shadow map says it gets in and in the pattern the waves throw.
    // The light of open, even water has an answer without walking the ray: what reaches a point s along it came down through
    // (depth + s * descent) / slant of water and comes back through s of it, colour by colour, so the sum is one exponential's
    // integral. The walk is only asked how much of that the shadows and the waves' pattern leave (the same weights with and without
    // them), so water with nothing in it has no grain from the walk's jitter, and the light goes blue with depth as the rest of the
    // water does: summed with one extinction for all three colours it stayed the sun's own colour, and deep water looked brown.
    if (sunny && u_shaftStrength > 0.0) {
        float span = min(len, u_shaftRange);
        float sink = -dot(lightUp, dir);
        float depth0 = lightSurface - dot(lightUp, entry);
        // The stretch of the ray that is under the surface: all of it, as the sum has no need of a range (the walk has: u_shaftRange).
        float s0 = depth0 < 0.0 && sink > 0.0 ? min(len, -depth0 / sink) : 0.0;
        float s1 = sink < 0.0 ? min(len, max(depth0, 0.0) / -sink) : len;
        s1 = depth0 < 0.0 && sink <= 0.0 ? s0 : max(s1, s0);
        float segment = s1 - s0;
        float pathSlope = 1.0 + sink / slant;
        // Anchor the exponential at the less attenuated endpoint. Its exponent
        // stays nonpositive even for rays rising steeply from deep water.
        float endpoint = pathSlope < 0.0 ? s1 : s0;
        float path = endpoint + max(depth0 + sink * endpoint, 0.0) / slant;
        vec3 thickness = sigma * (segment * abs(pathSlope));
        vec3 open = segment * exp(-sigma * path) * averageTransmission(thickness);
        float phase = phaseHG(dot(dir, sunWater));
        // Where the water's light is switched off for its cost (u_shaftWalk 0: no shadow or pattern is asked for) the sum stands as
        // it is, the light of open water: the water keeps its colour at every level, and only the shafts in it are left out.
        float kept = 1.0;
        if (u_shaftWalk > 0.5) {
            // The step a ray through the whole range takes: a shorter ray (the bed a metre off) takes as many of them as it needs, not all of
            // them, so the water near the eye is sampled as finely as far off and the pixels that see something close are cheap.
            float most = clamp(floor(u_shaftSteps + 0.5), 1.0, float(SHAFT_STEPS));
            float steps = clamp(ceil(span / (u_shaftRange / most)), min(4.0, most), most);
            float ds = span / steps;
            float jitter = ign(gl_FragCoord.xy);
            float through = 1.0;
            float lit = 0.0, even = 0.0;
            for (int i = 0; i < SHAFT_STEPS; ++i) {
                if (float(i) >= steps) break;
                vec3 p = entry + dir * ((float(i) + jitter) * ds);
                float below = lightSurface - dot(lightUp, p);
                if (below > 0.0) {
                    vec3 beam;
                    float travel, focus;
                    bool visible = waterSunBundle(p, below, lightUp, sunWater, u_time.x, false, 0.0, beam, travel, focus);
                    // The waves' pattern is a web of thin bright sheets, which a walk of this many steps finds or misses a pixel at a time:
                    // it is kept where it is near enough to be seen as shafts and to be walked finely (the first quarter of the range), and
                    // further off the water has the light the pattern holds on average, which is all of it.
                    float near = exp(-(float(i) + jitter) * ds / max(0.25 * u_shaftRange, 1e-4));
                    float shaft = mix(1.0, 0.3 + min(focus, 3.0) * 0.7, near);
                    float weight = through * exp(-extinction * travel);
                    even += weight * phase;
                    if (visible) {
                        float visibility = shadowStrength > 0.0 ? sunVisibilityInMedium(p, tiles.x, tiles.y) : 1.0;
                        lit += weight * mix(1.0, visibility, shadowStrength) * shaft * phaseHG(dot(dir, beam));
                    }
                }
                through *= exp(-extinction * ds);
            }
            kept = even > 1e-6 ? lit / even : 1.0;
        }
        vec3 sunTint = sunColor.rgb / max(max(sunColor.r, sunColor.g), max(sunColor.b, 1e-3));
        col += coverage * sunTint * open * (phase * kept) * extinction * 0.5 * waterSunFlux(max(cosUp, 0.0), slant) * u_shaftStrength * clamp(sunColor.a, 0.0, 8.0) * 8.0;
    }
    return mix(src, col, u_amount * wet);
}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    float depth = readFogDepth(v_texCoord);
    vec4 geometry;
    float surfaceDepth;
    bool split = skyFogLayers(v_texCoord, depth, geometry, surfaceDepth);
    bool keepGeometry = u_skyGeometryOnly > 0.5;
    if (keepGeometry && !split) { fragColor = geometry; return; }

    // Only mixed pixels walk a second ray. Keep one shading call so inlining
    // backends do not get a copy of the underwater shaft loop for each layer.
    vec3 surface = vec3(0.0);
    vec3 skyColor = vec3(0.0);
    for (int layer = 0; layer < (split ? 2 : 1); ++layer) {
        bool skyLayer = layer == 1;
        vec3 base = !split ? src.rgb : skyLayer ? max(src.rgb - geometry.rgb, vec3(0.0)) : geometry.rgb;
        float coverage = !split ? 1.0 : skyLayer ? 1.0 - geometry.a : geometry.a;
        float layerDepth = !split ? depth : skyLayer ? 1.0 : surfaceDepth;
        vec3 shaded = split && !skyLayer && surfaceDepth >= 1.0 ? base
            : underwaterLayer(base, coverage, layerDepth, layerDepth >= 1.0);
        if (skyLayer) skyColor = shaded;
        else surface = shaded;
    }
    fragColor = split ? compositeSkyFog(surface, geometry.a, skyColor, src.a) : vec4(surface, src.a);
}
#pragma end

`;

let registered = false;

/** Registers the effect with the post-process registry, once. */
export function registerUnderwaterEffect(): void {
    if (registered) return;
    registered = true;
    registerEffect({
        type: 'underwater',
        label: 'Underwater',
        labelZh: '水下',
        category: 'atmosphere',
        qualityGroup: 'water',
        factory: () => Material.compileShader(UNDERWATER_SHADER),
        uniforms: [
            // Per WORLD unit of water: how much of the light a unit takes out (times each colour's absorption). The Water shader's own default.
            { name: 'u_density', label: 'Density', min: 0, max: 0.04, step: 0.0001, defaultValue: WATER_DENSITY, neutralValue: 0 },
            // How much what is under the water is dimmed by the water above it (the surface material's own), 1 what water does.
            { name: 'u_bedShade', label: 'Bed Shade', min: 0, max: 1, step: 0.01, defaultValue: 1 },
            { name: 'u_amount', label: 'Amount', min: 0, max: 1, step: 0.01, defaultValue: 1, neutralValue: 0 },
            // The lengths below are in the reference's centimetres and follow the project's unit, as the Water material's do: in a metre
            // project they stayed as written, so the shafts were walked two kilometres in 24 steps and the sky was fogged by four.
            // How far under the surface the camera is; the water module sets it.
            { name: 'u_cameraDepth', label: 'Camera Depth', min: 0, max: 100000, step: 1, defaultValue: 0 },
            // How much faster the water's own light dims with depth than the water itself takes it out, per world unit: murk. The
            // water's absorption already dims it, colour by colour, as it dims the sun's shafts; 0.004 was a second, far steeper law
            // laid over that, which left water four metres down black wherever the shafts were switched off.
            { name: 'u_lightFalloff', label: 'Light Falloff', min: 0, max: 1, step: 0.0005, defaultValue: 0, worldUnits: -1 },
            // What the sky, which is nowhere, is fogged by: far enough that none of it shows through clear water (400 m; at 40 the
            // stars showed under the sea). What is seen is fogged by how far off it is, however far.
            { name: 'u_range', label: 'Range', min: 10, max: 1000000, step: 10, defaultValue: 40000, worldUnits: 1 },
            // The surface at the camera, which the water module sets: its normal and offset, and how soft the line it makes across the lens is.
            { name: 'u_planeNx', label: 'Surface Normal X', min: -1, max: 1, step: 0.01, defaultValue: 0 },
            { name: 'u_planeNy', label: 'Surface Normal Y', min: -1, max: 1, step: 0.01, defaultValue: 1 },
            { name: 'u_planeNz', label: 'Surface Normal Z', min: -1, max: 1, step: 0.01, defaultValue: 0 },
            { name: 'u_planeD', label: 'Surface Offset', min: -1000000, max: 1000000, step: 1, defaultValue: 0 },
            { name: 'u_band', label: 'Waterline Softness', min: 0, max: 1000, step: 0.05, defaultValue: 0.25 },
            // The web of light on what faces the sun, as the Water material draws it from above: how strong, how large a cell (world units), how fast it swims.
            { name: 'u_causticStrength', label: 'Caustics', min: 0, max: WATER_CAUSTICS.strength.max, step: 0.01, defaultValue: WATER_CAUSTICS.strength.value, neutralValue: 0 },
            { name: 'u_causticScale', label: 'Caustic Scale', min: WATER_CAUSTICS.scale.min, max: WATER_CAUSTICS.scale.max, step: 5, defaultValue: WATER_CAUSTICS.scale.value, worldUnits: 1 },
            { name: 'u_causticSpeed', label: 'Fine Caustic Speed', min: 0, max: WATER_CAUSTICS.speed.max, step: 0.01, defaultValue: WATER_CAUSTICS.speed.value },
            // The sun scattered toward the camera by the water along each ray: how strong the shafts are, and how far from the camera they are walked.
            { name: 'u_shaftStrength', label: 'Light Shafts', min: 0, max: 4, step: 0.01, defaultValue: 0.5, neutralValue: 0 },
            // Whether the ray is walked for shadows and the waves' pattern (1), or the water has only its open light (0): the water module sets it.
            { name: 'u_shaftWalk', label: 'Shaft Walk', min: 0, max: 1, step: 1, defaultValue: 1 },
            { name: 'u_shaftRange', label: 'Shaft Range', min: 10, max: 100000, step: 10, defaultValue: 2000, worldUnits: 1 },
        ],
        colors: [
            { name: 'u_absorption', label: 'Absorption', defaultValue: { r: 0.45, g: 0.09, b: 0.05, a: 1 } },
            { name: 'u_scatterColor', label: 'Colour', defaultValue: { r: 0.03, g: 0.2, b: 0.28, a: 1 } },
        ] });
}

type Triple = [number, number, number];

/** A colour or vector uniform of a material as three numbers, or the fallback where it says nothing readable. */
function triple(instance: number, name: string, fallback: Triple): Triple {
    if (!instance) return fallback;
    const v = Material.getUniform(instance, name) as unknown;
    if (Array.isArray(v) && v.length >= 3) return [Number(v[0]), Number(v[1]), Number(v[2])];
    if (v && typeof v === 'object') {
        const o = v as Record<string, number>;
        if ('r' in o) return [o.r!, o.g!, o.b!];
        if ('x' in o) return [o.x!, o.y!, o.z!];
    }
    return fallback;
}

function single(instance: number, name: string, fallback: number): number {
    if (!instance) return fallback;
    const v = Material.getUniform(instance, name);
    return typeof v === 'number' ? v : fallback;
}

/** What the world looks like from under one body's water. */
interface UnderLook { absorption: [number, number, number]; density: number; shallow: [number, number, number]; deep: [number, number, number]; caustics: number; bedShade: number }

/** A body's look from under its water: its own, or the zone material's, as its surface is drawn. */
function lookOf(body: WaterBodyData | null, instance: number): UnderLook {
    instance = body?.waterMaterial || instance;
    const own = body && body.underwaterLook === UnderwaterLook.Own ? body : null;
    if (!own) {
        return { absorption: triple(instance, 'u_absorption', [0.45, 0.09, 0.05]), density: single(instance, 'u_density', WATER_DENSITY / worldUnitScale()),
            shallow: triple(instance, 'u_shallowColor', [0.10, 0.42, 0.46]), deep: triple(instance, 'u_deepColor', [0.01, 0.08, 0.15]),
            caustics: single(instance, 'u_causticStrength', WATER_CAUSTICS.strength.value), bedShade: single(instance, 'u_bedShade', 1) };
    }
    const shallow: [number, number, number] = [own.underwaterColor.r, own.underwaterColor.g, own.underwaterColor.b];
    return { absorption: [own.underwaterAbsorption.r, own.underwaterAbsorption.g, own.underwaterAbsorption.b], density: own.underwaterDensity / worldUnitsPerMeter(),
        shallow, deep: [shallow[0] * 0.15, shallow[1] * 0.3, shallow[2] * 0.45], caustics: own.underwaterCaustics, bedShade: 1 };
}

/** One look laid over another by `t`. */
function mixLook(a: UnderLook, b: UnderLook, t: number): UnderLook {
    const m = (p: number, q: number): number => p + (q - p) * t;
    const m3 = (p: [number, number, number], q: [number, number, number]): [number, number, number] => [m(p[0], q[0]), m(p[1], q[1]), m(p[2], q[2])];
    return { absorption: m3(a.absorption, b.absorption), density: m(a.density, b.density), shallow: m3(a.shallow, b.shallow), deep: m3(a.deep, b.deep), caustics: m(a.caustics, b.caustics), bedShade: m(a.bedShade, b.bedShade) };
}

function smoothstep(t: number): number {
    const c = Math.min(Math.max(t, 0), 1);
    return c * c * (3 - 2 * c);
}

/** The water's optical state at a specific view's eye. */
function sampleUnderwater(app: App, eye: Vec3, near: number, orthographicHalfSpan?: number): UnderwaterState | null {
    if (!app.hasResource(WatersRes)) return null;
    const waters = app.getResource(WatersRes);
    if (waters.meshView > 0) return null;
    const reach = orthographicHalfSpan ?? lensReach(near);
    const sample = waters.sample(eye.x, eye.y, eye.z);
    if (!sample || !(sample.depth < reach)) return null;
    const instance = waters.instance_;
    const depth = Math.max(-sample.depth, 0);
    const planetSea = !app.world.has(sample.entity, WaterBody) && app.hasResource(PlanetRegistryRes) ? app.getResource(PlanetRegistryRes).planets.get(sample.entity)?.sea : undefined;
    if (planetSea) return planetUnderwater(waters, instance, sample, planetSea.color, depth, near);
    const bodyOf = (e: Entity): WaterBodyData | null =>
        app.world.valid(e) && app.world.has(e, WaterBody) ? app.world.get(e, WaterBody) as WaterBodyData : null;
    // Every body the camera is under (within its blend radius of its outline), lowest priority first, each laid over the ones
    // before by its blend weight. The body the water there is drawn from goes last among equals, so one body alone is as it was.
    const under = waters.bodiesAt(eye.x, eye.z, (e) => bodyOf(e)?.underwaterBlendRadius ?? 0)
        .filter((b) => eye.y < b.level + reach && !waters.isExcludedAt(eye.x, eye.y, eye.z, b.entity));
    if (!under.some((b) => b.entity === sample.entity)) under.push({ entity: sample.entity, inside: 0, level: sample.surface[1] });
    const layers = under.map((b) => {
        const body = bodyOf(b.entity);
        if (body && body.underwaterEnabled === false) return null;
        const radius = body?.underwaterBlendRadius ?? 0;
        const fade = b.inside >= 0 ? 1 : radius > 0 ? smoothstep(1 + b.inside / radius) : 0;
        return { look: lookOf(body, instance), material: body?.underwaterMaterial ?? 0, weight: Math.min(Math.max(body?.underwaterBlendWeight ?? 1, 0), 1) * fade,
            priority: body?.underwaterPriority ?? 0, last: b.entity === sample.entity ? 1 : 0 };
    }).filter((l): l is NonNullable<typeof l> => l !== null && l.weight > 0)
        .sort((p, q) => p.priority - q.priority || p.last - q.last);
    if (layers.length === 0) return null;
    let look = layers[0]!.look, amount = layers[0]!.weight;
    for (let i = 1; i < layers.length; i++) {
        look = mixLook(look, layers[i]!.look, layers[i]!.weight);
        amount += (1 - amount) * layers[i]!.weight;
    }
    const { density, shallow, deep } = look;
    // Deeper, the water gives back more of its deep colour: the same blend the surface draws.
    const toDeep = 1 - Math.exp(-depth * density * 0.5);
    const n = sample.normal;
    return {
        amount,
        depth,
        absorption: look.absorption,
        density,
        bedShade: look.bedShade,
        scatter: [shallow[0] + (deep[0] - shallow[0]) * toDeep, shallow[1] + (deep[1] - shallow[1]) * toDeep, shallow[2] + (deep[2] - shallow[2]) * toDeep],
        plane: [n[0], n[1], n[2], n[0] * sample.surface[0] + n[1] * sample.surface[1] + n[2] * sample.surface[2]],
        band: Math.max(near * 0.08, 0.05),
        causticStrength: waters.causticBodies_ ? single(instance, 'u_causticStrength', WATER_CAUSTICS.strength.value) : look.caustics,
        causticBodies: waters.causticBodies_,
        causticScale: single(instance, 'u_causticScale', WATER_CAUSTICS.scale.value * worldUnitScale()),
        causticSpeed: single(instance, 'u_causticSpeed', WATER_CAUSTICS.speed.value),
        level: waters.depthAt(eye.x, eye.z, 0) ?? sample.surface[1],
        material: layers[layers.length - 1]!.material,
        opticalField: waters.opticalField_,
        waveCaustics: waters.opticalFieldPending_,
        light: waters.quality.caustics,
    };
}

/**
 * Under a planet's sea: the water of the zone material (or the default water) coloured by the sea's own colour, shallow as it is drawn and deep as
 * a tenth of it, with its surface the plane that touches the sphere over the camera. A sea of a few kilometres' radius curves away from that plane
 * by a metre in a hundred, far less than the water lets the camera see.
 */
function planetUnderwater(waters: Waters, instance: number, sample: WaterSample, color: readonly [number, number, number], depth: number, near: number): UnderwaterState {
    const base = lookOf(null, instance);
    const shallow: [number, number, number] = [color[0], color[1], color[2]];
    const deep: [number, number, number] = [color[0] * 0.12, color[1] * 0.25, color[2] * 0.35];
    const toDeep = 1 - Math.exp(-depth * base.density * 0.5);
    const n = sample.normal;
    return {
        amount: 1,
        depth,
        absorption: base.absorption,
        density: base.density,
        bedShade: base.bedShade,
        scatter: [shallow[0] + (deep[0] - shallow[0]) * toDeep, shallow[1] + (deep[1] - shallow[1]) * toDeep, shallow[2] + (deep[2] - shallow[2]) * toDeep],
        plane: [n[0], n[1], n[2], n[0] * sample.surface[0] + n[1] * sample.surface[1] + n[2] * sample.surface[2]],
        band: Math.max(near * 0.08, 0.05),
        causticStrength: base.caustics,
        causticScale: single(instance, 'u_causticScale', WATER_CAUSTICS.scale.value * worldUnitScale()),
        causticSpeed: single(instance, 'u_causticSpeed', WATER_CAUSTICS.speed.value),
        light: waters.quality.caustics,
    };
}

/** Gives the post-process volumes a water query for each view in this world. */
export class UnderwaterPlugin implements Plugin {
    name = 'underwater';
    build(app: App): void {
        setUnderwaterResolver(app.world, (eye, near, orthographicHalfSpan) => sampleUnderwater(app, eye, near, orthographicHalfSpan));
    }

    cleanup(app?: App): void {
        if (app) setUnderwaterResolver(app.world, null);
    }
}
