// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  groundBlendShader.ts
 * @brief The Model shader, for a rock, a kerb or a foundation that has to stand in the ground rather than on it.
 *
 * @details Where the surface comes close to what stands behind it, it gives way to the picture of that very pixel, so whatever
 *          the ground is drawn with, its layers, its light and its shadows are what the seam fades into, with nothing baked and
 *          nothing to keep in step. The same closeness can bring a second layer up the surface (dirt climbing a rock), and a
 *          vertex colour's red can paint that layer by hand. How close is measured as height above what is behind, not along the
 *          view, so the band does not widen and narrow as the camera tilts. Height is along the world's up, or away from the
 *          centre of the planet the camera is nearest to.
 *
 *          Derived from Model, so a material moved onto it keeps every map and param it had. Such a material is drawn after a copy
 *          of the opaque scene is taken, which is the whole of its cost.
 */
import { modelWithoutDetail, modelLine } from './modelDetail';
import { PERIODIC_NOISE2D_GLSL, SCENE_COPY_GLSL } from './shaderLib';

/** The fade and the second layer, added to Model's params. */
const PARAMS = `// How high above what stands behind it the surface has fully arrived, in world units. 0 leaves a hard edge.
#pragma param u_blendDistance float default(30) range(0,100000) ui(slider)
// How much the edge of that fade wanders, and the world size of its wander.
#pragma param u_blendNoise float default(0.5) range(0,1) ui(slider)
#pragma param u_blendNoiseScale float default(40) range(0.01,100000) ui(slider)
#pragma param u_groundBlendNoisePhase vec4 default(0,0,0,0) ui(hidden)
// A second layer: its picture, its colour, how rough it is, and how long one repeat is in the world (0 reads the mesh's own uv).
#pragma param u_layer2 texture default(white)
#pragma param u_layer2Tint color default(1,1,1,1)
#pragma param u_layer2Roughness float default(1) range(0,1) ui(slider)
#pragma param u_layer2Tile float default(0) range(0,100000) ui(slider)
#pragma param u_groundBlendLayerPhase vec4 default(0,0,0,0) ui(hidden)
// The centre of the planet stood on, from the render origin; w is 1 on one and 0 where up is the world's.
#pragma param u_groundBlendPlanet vec4 default(0,0,0,0) ui(hidden)
// 1 lets a vertex colour's red paint the second layer, and stops the colour tinting the surface.
#pragma param u_vertexBlend float default(0) range(0,1) ui(slider)
// How far up from what stands behind it the second layer reaches, as a distance field does. 0 keeps it off.
#pragma param u_layerReach float default(0) range(0,100000) ui(slider)
#pragma param u_sceneDepthMap texture default(white) texel(data)
`;

const GLSL_HELPERS = `
${SCENE_COPY_GLSL}
${PERIODIC_NOISE2D_GLSL}
highp vec3 groundBlendUp(highp vec3 at) {
    return u_groundBlendPlanet.w > 0.5 ? normalize(at - u_groundBlendPlanet.xyz) : vec3(0.0, 1.0, 0.0);
}
// The two world axes lying nearest across up: what is laid along the ground is read by them.
highp vec2 groundBlendPlane(highp vec3 v, highp vec3 up) {
    highp vec3 a = abs(up);
    if (a.y >= a.x && a.y >= a.z) return v.xz;
    return a.x >= a.z ? v.yz : v.xy;
}
`;


const GLSL_SURFACE = `    float groundFade = 1.0;
    float layerWeight = u_vertexBlend > 0.5 ? v_color.r : 0.0;
    vec3 groundBehind = vec3(0.0);
#ifdef MESH_NORMALS
    highp vec3 W = v_worldXYZ;
    highp vec3 groundUp = groundBlendUp(W);
    vec2 groundUv = sceneCopyUv(W);
    highp vec4 behindAt = sceneDepthAt(groundUv);
    if (behindAt.a < 0.75 && behindAt.g < 0.5 && texture(u_sceneColor, vec2(0.5)).a < 0.75) {
        highp float along = sceneDistance(behindAt) - distanceToEye(W);
        // Height above what is behind, which is the ray's fall: it does not change as the camera tilts. Past a dozen times the
        // band along the ray, what is behind is some other surface beyond, however level with this one it happens to be.
        highp float above = abs(dot(viewDirection(W), groundUp)) * max(along, 0.0);
        float reach = max(u_blendDistance, u_layerReach);
        float near = 1.0 - smoothstep(8.0, 12.0, along / max(reach, 1e-3));
        float wander = (periodicNoise2d(groundBlendPlane(W / max(u_blendNoiseScale, 0.01) + u_groundBlendNoisePhase.xyz, groundUp)) - 0.5) * u_blendNoise;
        if (u_blendDistance > 0.0) {
            groundFade = mix(1.0, smoothstep(0.0, 1.0, above / u_blendDistance + wander), near);
            groundBehind = texture(u_sceneColor, groundUv).rgb;
        }
        if (u_layerReach > 0.0) layerWeight = max(layerWeight, near * (1.0 - smoothstep(0.0, 1.0, above / u_layerReach + wander)));
    }
#endif
    vec4 base = texture(u_textures[0], uv) * u_tint;
    if (u_vertexBlend <= 0.5) base *= v_color;
    if (layerWeight > 0.0) {
#ifdef MESH_NORMALS
        vec2 layerUv = u_layer2Tile > 0.0 ? groundBlendPlane(v_worldXYZ / u_layer2Tile + u_groundBlendLayerPhase.xyz, groundUp) : v_texCoord;
#else
        vec2 layerUv = v_texCoord;
#endif
        base = mix(base, texture(u_layer2, layerUv) * u_layer2Tint, layerWeight);
    }
`;


function swap(source: string, from: string | RegExp, to: string): string {
    if (typeof from === 'string' ? !source.includes(from) : !from.test(source)) {
        throw new Error(`the Model shader no longer has what Ground Blend is made from: ${String(from).slice(0, 60)}`);
    }
    return source.replace(from, () => to);
}

/** Ground Blend from the Model shader's source. A refraction reads the same picture, and the two would fight over it, so it is taken out. */
export function deriveGroundBlend(model: string): string {
    let s = swap(modelWithoutDetail(model), '#pragma shader "Model"', '#pragma shader "Ground Blend"');
    s = swap(s, '#pragma feature ES_MODEL_STANDARD\n', '');
    s = swap(s, '#pragma param u_transmission float default(0) range(0,1) ui(slider)\n', '');
    // With no such param the engine knows this always wants the copy (MaterialStore::usesSceneColor), and the branch below is never taken.
    s = s.replace(/mc\.u_transmission/g, '0.0').replace(/u_transmission/g, '0.0');
    s = swap(s, '#pragma param u_iridescence float', `${PARAMS}#pragma param u_iridescence float`);
    s = swap(s, 'float specularAA(highp vec3', `${GLSL_HELPERS}float specularAA(highp vec3`);
    s = swap(s, modelLine('vec4 base = texture(u_textures[0], uv, cutoutMipBias(u_alphaCutoff)) * v_color * u_tint;'), GLSL_SURFACE);
    s = swap(s, 'float roughness = u_roughness * mr.g;', 'float roughness = mix(u_roughness * mr.g, u_layer2Roughness, layerWeight);');
    s = swap(s, 'fragColor = vec4(lit + seen + emission, alpha);',
             'fragColor = vec4(mix(groundBehind, lit + seen + emission, groundFade), alpha);');
    return s;
}
