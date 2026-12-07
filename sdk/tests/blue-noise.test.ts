import { describe, expect, it } from 'vitest';
import { BLUE_NOISE_GLSL, BLUE_NOISE_PARAMS, blueNoiseTexture } from '../src/postprocess/blueNoise';
import { BLUE_NOISE_FRAMES, BLUE_NOISE_SIZE } from '../src/postprocess/blueNoise.generated';

/** The mask's values, [frame][y][x], in 0..1. */
function frames(): number[][][] {
    const { width, pixels } = blueNoiseTexture();
    const out: number[][][] = [];
    for (let t = 0; t < BLUE_NOISE_FRAMES; t++) {
        const frame: number[][] = [];
        for (let y = 0; y < BLUE_NOISE_SIZE; y++) {
            const row: number[] = [];
            for (let x = 0; x < BLUE_NOISE_SIZE; x++) row.push(pixels[(y * width + t * BLUE_NOISE_SIZE + x) * 4]! / 255);
            frame.push(row);
        }
        out.push(frame);
    }
    return out;
}

const variance = (values: number[]): number => {
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
};

describe('the spatiotemporal blue-noise mask', () => {
    it('is an atlas of its frames side by side, every value in all three channels', () => {
        const { width, height, pixels, wrap } = blueNoiseTexture();
        expect([width, height, wrap]).toEqual([BLUE_NOISE_SIZE * BLUE_NOISE_FRAMES, BLUE_NOISE_SIZE, 'repeat']);
        expect(pixels.length).toBe(width * height * 4);
        for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i] !== pixels[i + 1] || pixels[i] !== pixels[i + 2] || pixels[i + 3] !== 255) throw new Error(`texel ${i / 4} is not grey and opaque`);
        }
    });

    it('holds every value equally often: a threshold cuts the share of texels it names', () => {
        const counts = new Array<number>(256).fill(0);
        const { pixels } = blueNoiseTexture();
        for (let i = 0; i < pixels.length; i += 4) counts[pixels[i]!]!++;
        const each = (BLUE_NOISE_SIZE * BLUE_NOISE_SIZE * BLUE_NOISE_FRAMES) / 256;
        expect(Math.min(...counts)).toBe(each);
        expect(Math.max(...counts)).toBe(each);
    });

    it('is blue within a frame: the mean of a 4 x 4 block varies far less than that of sixteen independent values', () => {
        const blocks: number[] = [];
        for (const frame of frames()) {
            for (let y = 0; y < BLUE_NOISE_SIZE; y += 4) for (let x = 0; x < BLUE_NOISE_SIZE; x += 4) {
                let sum = 0;
                for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) sum += frame[y + j]![x + i]!;
                blocks.push(sum / 16);
            }
        }
        // Independent uniform values: 1/12 a value, a sixteenth of it for a mean of sixteen. Measured 0.18 of that.
        expect(variance(blocks)).toBeLessThan((1 / 12 / 16) * 0.3);
    });

    it('is even along time: a texel averaged over the frames varies far less than eight independent values would', () => {
        const all = frames();
        const means: number[] = [];
        for (let y = 0; y < BLUE_NOISE_SIZE; y++) for (let x = 0; x < BLUE_NOISE_SIZE; x++) {
            means.push(all.reduce((sum, frame) => sum + frame[y]![x]!, 0) / BLUE_NOISE_FRAMES);
        }
        // Measured 0.018 of the variance independent values leave (0.133 of their error).
        expect(variance(means)).toBeLessThan((1 / 12 / BLUE_NOISE_FRAMES) * 0.1);
    });

    it('reads the atlas by the generated size, and moves only while a temporal pass averages frames', () => {
        expect(BLUE_NOISE_GLSL).toContain(`${BLUE_NOISE_SIZE} * (f & ${BLUE_NOISE_FRAMES - 1})`);
        expect(BLUE_NOISE_GLSL).toContain(`textureSize(u_blueNoise, 0).x >= ${BLUE_NOISE_SIZE * BLUE_NOISE_FRAMES}`);
        expect(BLUE_NOISE_GLSL).toContain('u_temporalActive > 0.5 ?');
        expect(BLUE_NOISE_PARAMS).toContain('#pragma param u_temporalActive float default(0)');
    });
});
