// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { SCENE_FULL_COVERAGE_ALPHA } from '../render/shaderLib';
import { EXPOSURE_SKY_LAYER_GLSL, EXPOSURE_SKY_LAYER_PARAMS, FIT_HDR_TARGET_GLSL, SCENE_ALPHA_COVERAGE_PARAM } from './sources/shared';

export interface EffectStage {
    params: readonly string[];
    rendererParams?: readonly string[];
    glsl: string;
    fn: string;
    neighbours?: boolean;
    /** The stage can transform the straight colour of the sky and surface independently. */
    separatesSky?: boolean;
}

/**
 * An effect's part in a pass that finishes the picture (PassFusion's one-pass plan): bloom lays its light on (`add`, reading u_texture, the
 * light it gathered), an antialiasing filter reads the picture (`read`). `glsl` names the picture esBase.
 */
export interface FinishPart {
    kind: 'add' | 'read';
    params: readonly string[];
    glsl: string;
    fn: string;
}

export interface FusedStage {
    effect: string;
    stage: EffectStage;
}

const PIXEL = `precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

${FIT_HDR_TARGET_GLSL}

// Fit once when writing a pass, leaving fused stages free to combine in full precision.
vec4 esStageOutput(vec4 colour) {
    return vec4(esFitHDRTarget(colour.rgb), colour.a);
}`;

const TAP = `vec4 esTap(ivec2 p, ivec2 size) {
    return texelFetch(u_texture, clamp(p, ivec2(0), size - ivec2(1)), 0);
}`;

const NEIGHBOUR_MAIN = (fn: string, after: string): string => `void main() {
    ivec2 size = textureSize(u_texture, 0);
    ivec2 p = clamp(ivec2(v_texCoord * vec2(size)), ivec2(0), size - ivec2(1));
    vec4 c = ${fn}(p, size);
${after}    fragColor = esStageOutput(c);
}`;

// Sky separation only tests for clear depth (1.0), which both encodings share.
// Preserve precise distant geometry for standalone and fused colour passes.
const SKY_STAGE_PARAMS = ['#pragma feature ES_LOG_SCENE_DEPTH', SCENE_ALPHA_COVERAGE_PARAM, EXPOSURE_SKY_LAYER_PARAMS,
    '#pragma param u_skyGeometryOnly float default(0) ui(hidden)'];

function pointStageMain(apply: string, separatesSky: boolean): string {
    const main = `vec4 esApplyStages(vec4 c) {
${apply}    return c;
}`;
    if (!separatesSky) return `${main}

void main() {
    fragColor = esStageOutput(esApplyStages(texture(u_texture, v_texCoord)));
}`;
    return `${main}

uniform highp sampler2D u_sceneDepth;
${EXPOSURE_SKY_LAYER_GLSL}

void main() {
    vec4 scene = texture(u_texture, v_texCoord);
    vec4 surface;
    vec3 sky;
    bool keepSurface = u_skyGeometryOnly > 0.5;
    if (exposureSkyLayers(v_texCoord, scene, surface, sky)) {
        float skyCoverage = 1.0 - surface.a;
        vec3 foreground = esApplyStages(vec4(surface.rgb / surface.a, 1.0)).rgb * surface.a;
        vec3 background = esApplyStages(vec4(sky / skyCoverage, 1.0)).rgb * skyCoverage;
        vec3 combined = foreground + background;
        float scale = esHDRTargetScale(combined);
        fragColor = keepSurface ? vec4(foreground * scale, surface.a) : vec4(combined * scale, scene.a);
        return;
    }
    vec4 colour = esStageOutput(esApplyStages(scene));
    if (keepSurface) colour = surface.a > 0.0 ? vec4(colour.rgb, surface.a) : surface;
    fragColor = colour;
}`;
}

function shaderSource(name: string, params: readonly string[], body: string): string {
    return `#pragma shader "${name}"
#pragma version 300 es
#pragma domain PostProcess
${params.join('\n')}

#pragma fragment
${PIXEL}

${body}
#pragma end

`;
}

export function stageShaderSource(name: string, stage: EffectStage): string {
    const rendererParams = new Set(stage.rendererParams);
    const separatesSky = !stage.neighbours && stage.separatesSky === true;
    if (separatesSky) SKY_STAGE_PARAMS.forEach(param => rendererParams.add(param));
    const params = [...rendererParams, ...stage.params];
    if (stage.neighbours) return shaderSource(name, params, `${TAP}\n\n${stage.glsl}\n\n${NEIGHBOUR_MAIN(stage.fn, '')}`);
    return shaderSource(name, params, `${stage.glsl}\n\n${pointStageMain(`    c = ${stage.fn}(c, v_texCoord);\n`, separatesSky)}`);
}

/** Apply a scene-linear view transform to straight sky and surface colours. */
export function viewTransformShaderSource(name: string, params: readonly string[], glsl: string): string {
    return stageShaderSource(name, {
        params,
        fn: 'esMapView',
        separatesSky: true,
        glsl: `${glsl}

vec4 esMapView(vec4 src, vec2 at) {
    float coverage = u_sceneAlphaIsCoverage > 0.5 && src.a < ${SCENE_FULL_COVERAGE_ALPHA} ? src.a : 1.0;
    if (coverage <= 0.0) return src;
    vec3 c = src.rgb / coverage;
#ifndef ES_LINEAR
    c = srgbToLinear(c);
#endif
    c = esViewTransform(c);
#ifndef ES_LINEAR
    c = linearToSrgb(c);
#endif
    return vec4(c * coverage, src.a);
}`,
    });
}

const PARAM = /^#pragma\s+param\s+(\w+)/;

export function fusedParamName(effect: string, param: string): string {
    return `u_${effect}_${param.startsWith('u_') ? param.slice(2) : param}`;
}

function renamed({ effect, stage }: { effect: string; stage: Pick<EffectStage, 'params' | 'glsl'> }): { params: string[]; glsl: string } {
    let params = [...stage.params];
    let glsl = stage.glsl;
    for (const line of stage.params) {
        const name = PARAM.exec(line)?.[1];
        if (!name) continue;
        const word = new RegExp(`\\b${name}\\b`, 'g');
        const to = fusedParamName(effect, name);
        params = params.map((p) => p.replace(word, to));
        glsl = glsl.replace(word, to);
    }
    return { params, glsl };
}

export function fusedShaderSource(stages: readonly FusedStage[]): string {
    const k = stages.findIndex((s) => s.stage.neighbours);
    const parts = stages.map(renamed);
    const apply = (from: number, to: number, uv: string): string =>
        stages.slice(from, to).map((s) => `    c = ${s.stage.fn}(c, ${uv});\n`).join('');
    const body: string[] = [];
    for (const [i, part] of parts.entries()) {
        if (i === k) {
            body.push(k === 0 ? TAP : `vec4 esTap(ivec2 p, ivec2 size) {
    ivec2 q = clamp(p, ivec2(0), size - ivec2(1));
    vec4 c = texelFetch(u_texture, q, 0);
    vec2 uv = (vec2(q) + 0.5) / vec2(size);
${apply(0, k, 'uv')}    return c;
}`);
        }
        body.push(part.glsl);
    }
    const separatesSky = k < 0 && stages.every(({ stage }) => stage.separatesSky === true);
    body.push(k < 0 ? pointStageMain(apply(0, stages.length, 'v_texCoord'), separatesSky)
        : NEIGHBOUR_MAIN(stages[k]!.stage.fn, apply(k + 1, stages.length, 'v_texCoord')));
    const name = `PP ${stages.map((s) => s.effect).join(' + ')}`;
    // These uniforms are written by the renderer using their original names.
    const rendererParams = new Set(stages.flatMap(({ stage }) => stage.rendererParams ?? []));
    if (separatesSky) SKY_STAGE_PARAMS.forEach(param => rendererParams.add(param));
    return shaderSource(name, [...rendererParams, ...parts.flatMap((p) => p.params)], body.join('\n\n'));
}

/** The finishing pass: the picture read (through an antialiasing filter when there is one), the light added, then each stage on the pixel. */
export function finishShaderSource(parts: readonly { effect: string; part: FinishPart }[], stages: readonly FusedStage[]): string {
    const add = parts.find(({ part }) => part.kind === 'add');
    const read = parts.find(({ part }) => part.kind === 'read');
    const own = (one: { effect: string; part: FinishPart } | undefined): { params: string[]; glsl: string } => (one
        ? renamed({ effect: one.effect, stage: one.part }) : { params: [], glsl: '' });
    const pieces = [own(read), own(add), ...stages.map(renamed)];
    const name = `PP Finish ${[...parts, ...stages].map((s) => s.effect).join(' + ')}`;
    const rendererParams = new Set(stages.flatMap(({ stage }) => stage.rendererParams ?? []));
    // An effect that adds light gathers it in passes of its own, and its last one is handed the picture it began with beside it.
    const picture = add ? 'u_sceneTexture' : 'u_texture';
    return shaderSource(name, [...rendererParams, ...pieces.flatMap((p) => p.params)], [add ? 'uniform sampler2D u_sceneTexture;' : '',
        ...pieces.map((p) => p.glsl.replace(/\besBase\b/g, picture)), `void main() {
    vec4 c = ${read ? `${read.part.fn}(v_texCoord)` : `texture(${picture}, v_texCoord)`};
${add ? `    c.rgb += ${add.part.fn}(v_texCoord);\n` : ''}${stages.map(({ stage }) => `    c = ${stage.fn}(c, v_texCoord);\n`).join('')}    fragColor = esStageOutput(c);
}`].filter((s) => s !== '').join('\n\n'));
}
