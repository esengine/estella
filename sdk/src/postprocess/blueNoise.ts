// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    blueNoise.ts
 * @brief   The spatiotemporal blue-noise mask as a texture, and the GLSL that reads it.
 *
 * @details An effect that takes a few samples a pixel has to vary them from pixel to pixel, or its error is bands. What it varies them
 *          by decides where the error goes. A hash puts it at every frequency, a blur's low ones among them, which is blotches. An
 *          ordered pattern puts it in a grid. A blue-noise mask puts it at the high frequencies only, where a blur removes it; and
 *          this one (tools/gen-blue-noise.py has the measurements) is also even along time at each texel, so a temporal pass that
 *          averages eight frames is left an eighth of the error independent draws would leave it.
 *
 *          The texture is the mask's frames side by side: BLUE_NOISE_FRAMES tiles of BLUE_NOISE_SIZE texels, read by texel.
 *          An effect declares `u_blueNoise` and `u_temporalActive` (see BLUE_NOISE_PARAMS) and names `blueNoiseTexture` among its
 *          `builtinTextures`. The frame stands still unless a pass of the chain averages frames (`u_temporalActive`, which the
 *          engine sets for whoever declares it): noise that moves with nothing to average it is a picture that boils.
 */
import type { BuiltinTexture } from './effects';
import { BLUE_NOISE_DATA, BLUE_NOISE_FRAMES, BLUE_NOISE_SIZE } from './blueNoise.generated';

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** The mask, as the atlas an effect reads: its frames left to right, each value in all of r, g and b. */
export function blueNoiseTexture(): BuiltinTexture {
    const width = BLUE_NOISE_SIZE * BLUE_NOISE_FRAMES, height = BLUE_NOISE_SIZE;
    const pixels = new Uint8Array(width * height * 4);
    // Base64 by hand: not every runtime has `atob`.
    let bits = 0, held = 0, n = 0;
    for (let i = 0; i < BLUE_NOISE_DATA.length && n < BLUE_NOISE_SIZE * BLUE_NOISE_SIZE * BLUE_NOISE_FRAMES; i++) {
        const v = BASE64.indexOf(BLUE_NOISE_DATA[i]!);
        if (v < 0) continue;
        held = ((held << 6) | v) & 0xffffff;
        bits += 6;
        if (bits < 8) continue;
        bits -= 8;
        const value = (held >> bits) & 0xff;
        const frame = Math.floor(n / (BLUE_NOISE_SIZE * BLUE_NOISE_SIZE)), within = n % (BLUE_NOISE_SIZE * BLUE_NOISE_SIZE);
        const to = (Math.floor(within / BLUE_NOISE_SIZE) * width + frame * BLUE_NOISE_SIZE + (within % BLUE_NOISE_SIZE)) * 4;
        pixels[to] = value; pixels[to + 1] = value; pixels[to + 2] = value; pixels[to + 3] = 255;
        n++;
    }
    return { width, height, pixels, wrap: 'repeat' };
}

/** The two params a pass that reads the mask declares. */
export const BLUE_NOISE_PARAMS = `#pragma param u_blueNoise texture default(black)
#pragma param u_temporalActive float default(0) range(0,1)`;

/**
 * Reading the mask. `blueNoiseBound` is false where no texture was handed over (the default is one black texel): a caller keeps a
 * pattern of its own for that. `stream` picks one of several values a pixel needs at once, each the mask moved in space and time.
 */
export const BLUE_NOISE_GLSL = `
bool blueNoiseBound() { return textureSize(u_blueNoise, 0).x >= ${BLUE_NOISE_SIZE * BLUE_NOISE_FRAMES}; }

/// Which frame of the mask this is: the time at sixty a second while a temporal pass averages frames, and the first one otherwise.
int blueNoiseFrame() { return u_temporalActive > 0.5 ? int(mod(floor(u_time.x * 60.0), 512.0)) : 0; }

/// A value in (0, 1) for a texel and a frame. Past the mask's own frames it starts again, moved on by the golden ratio.
float blueNoise(ivec2 p, int frame, int stream) {
    ivec2 at = p + ivec2(stream * 23, stream * 41);
    int f = frame + stream * 3;
    float v = texelFetch(u_blueNoise, ivec2((at.x & ${BLUE_NOISE_SIZE - 1}) + ${BLUE_NOISE_SIZE} * (f & ${BLUE_NOISE_FRAMES - 1}), at.y & ${BLUE_NOISE_SIZE - 1}), 0).r;
    return fract((v * 255.0 + 0.5) / 256.0 + float(frame >> ${Math.log2(BLUE_NOISE_FRAMES)}) * 0.6180340);
}
`;
