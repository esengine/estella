// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

// Keep a representable zero for the horizontal axes and the same precision to either side.
// Ground atlases and packed material normals use the same layout, including octahedral normals.
const NORMAL_CENTER = 128;
const NORMAL_SCALE = 127;

export function encodeGroundNormalAxis(axis: number): number {
    return NORMAL_CENTER + Math.round(axis * NORMAL_SCALE);
}

/** Read an authored byte, whose full negative endpoint can be 0. */
export function decodeGroundNormalAxis(byte: number): number {
    return Math.max(-1, (byte - NORMAL_CENTER) / NORMAL_SCALE);
}

export const GROUND_NORMAL_ENCODE_GLSL = `vec2 encodeGroundNormalAxes(vec2 axes) {
    return floor(axes * ${NORMAL_SCALE}.0 + ${NORMAL_CENTER}.5) / 255.0;
}`;

export const GROUND_NORMAL_DECODE_GLSL = `vec2 decodeGroundNormalAxes(vec2 encoded) {
    return (encoded * 255.0 - ${NORMAL_CENTER}.0) / ${NORMAL_SCALE}.0;
}
vec3 decodeGroundNormal(vec3 encoded) {
    return (encoded * 255.0 - ${NORMAL_CENTER}.0) / ${NORMAL_SCALE}.0;
}`;

export const GROUND_NORMAL_DECODE_WGSL = `fn decodeGroundNormalAxes(encoded : vec2f) -> vec2f {
    return (encoded * 255.0 - ${NORMAL_CENTER}.0) / ${NORMAL_SCALE}.0;
}
fn decodeGroundNormal(encoded : vec3f) -> vec3f {
    return (encoded * 255.0 - ${NORMAL_CENTER}.0) / ${NORMAL_SCALE}.0;
}`;
