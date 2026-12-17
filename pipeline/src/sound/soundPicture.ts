// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    soundPicture.ts
 * @brief   A sound drawn for whoever cannot hear it: the wave on top, a spectrogram (low pitch at the bottom) under it.
 */
import type { RenderedSound } from './soundRender';
import { fft } from '../../../sdk/src/sound/fft';

export interface SoundPicture { width: number; height: number; rgba: Uint8Array }

// The transform lives in the engine, beside the synthesis that uses it.
export { fft } from '../../../sdk/src/sound/fft';

const LOW = 40;
const HIGH = 20000;
/** Dark through violet and orange to white, so a little shows and a lot is not all one colour. */
const HEAT: readonly (readonly [number, number, number])[] = [[8, 8, 14], [48, 18, 92], [140, 32, 110], [226, 84, 58], [250, 182, 60], [255, 250, 228]];

function heat(t: number): [number, number, number] {
    const f = Math.max(0, Math.min(1, t)) * (HEAT.length - 1);
    const i = Math.min(HEAT.length - 2, Math.floor(f));
    return [0, 1, 2].map((k) => Math.round(HEAT[i]![k]! + (HEAT[i + 1]![k]! - HEAT[i]![k]!) * (f - i))) as [number, number, number];
}

/** Energy shares under 200 Hz, 200 Hz to 2 kHz, and above, each 0..1. */
export function soundBands(sound: RenderedSound): { low: number; mid: number; high: number } {
    const size = 2048;
    const mono = sound.channels[0]!.map((v, i) => (sound.channels.length === 2 ? (v + sound.channels[1]![i]!) / 2 : v));
    const sums = [0, 0, 0];
    for (let start = 0; start < mono.length; start += size) {
        const [re, im] = [new Float64Array(size), new Float64Array(size)];
        for (let i = 0; i < size && start + i < mono.length; i++) re[i] = mono[start + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
        fft(re, im);
        for (let k = 1; k < size / 2; k++) {
            const hz = (k * sound.rate) / size;
            sums[hz < 200 ? 0 : hz < 2000 ? 1 : 2]! += re[k]! * re[k]! + im[k]! * im[k]!;
        }
    }
    const all = sums[0]! + sums[1]! + sums[2]! || 1;
    const share = (v: number): number => Math.round((v / all) * 100) / 100;
    return { low: share(sums[0]!), mid: share(sums[1]!), high: share(sums[2]!) };
}

export function soundPicture(sound: RenderedSound, width = 768): SoundPicture {
    const [waveH, specH] = [120, 264];
    const height = waveH + specH;
    const rgba = new Uint8Array(width * height * 4);
    const put = (x: number, y: number, r: number, g: number, b: number, a = 1): void => {
        if (x < 0 || x >= width || y < 0 || y >= height) return;
        const o = (y * width + x) * 4;
        rgba[o] = Math.round(rgba[o]! * (1 - a) + r * a);
        rgba[o + 1] = Math.round(rgba[o + 1]! * (1 - a) + g * a);
        rgba[o + 2] = Math.round(rgba[o + 2]! * (1 - a) + b * a);
        rgba[o + 3] = 255;
    };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(x, y, y < waveH ? 22 : 8, y < waveH ? 24 : 8, y < waveH ? 30 : 14);

    const frames = sound.channels[0]!.length;
    const mono = sound.channels[0]!.map((v, i) => (sound.channels.length === 2 ? (v + sound.channels[1]![i]!) / 2 : v));

    const mid = waveH / 2;
    for (let x = 0; x < width; x++) put(x, mid, 60, 66, 80);
    for (let x = 0; x < width; x++) {
        const [from, to] = [Math.floor((x / width) * frames), Math.max(Math.floor((x / width) * frames) + 1, Math.floor(((x + 1) / width) * frames))];
        let [lo, hi] = [0, 0];
        for (let n = from; n < to && n < frames; n++) { if (mono[n]! < lo) lo = mono[n]!; if (mono[n]! > hi) hi = mono[n]!; }
        for (let y = Math.round(mid - hi * (mid - 4)); y <= Math.round(mid - lo * (mid - 4)); y++) put(x, y, 120, 214, 255);
    }

    // A window per column, sampled at each row's frequency.
    const size = 2048;
    const [re, im] = [new Float64Array(size), new Float64Array(size)];
    const column = new Float32Array(size / 2);
    for (let x = 0; x < width; x++) {
        const centre = Math.floor(((x + 0.5) / width) * frames);
        re.fill(0); im.fill(0);
        for (let i = 0; i < size; i++) {
            const n = centre - size / 2 + i;
            if (n >= 0 && n < frames) re[i] = mono[n]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
        }
        fft(re, im);
        for (let k = 0; k < size / 2; k++) column[k] = Math.hypot(re[k]!, im[k]!) / (size / 4);
        for (let y = 0; y < specH; y++) {
            const hz = LOW * Math.pow(HIGH / LOW, 1 - y / (specH - 1));
            const bin = (hz * size) / sound.rate;
            // Interpolated between bins, and across all the bins one row covers where they pack close.
            const next = (LOW * Math.pow(HIGH / LOW, 1 - (y - 1) / (specH - 1)) * size) / sound.rate;
            let v = 0;
            for (let k = Math.max(1, Math.floor(bin)); k <= Math.min(size / 2 - 1, Math.max(Math.ceil(bin), Math.floor(next))); k++) v = Math.max(v, column[k]!);
            const db = 20 * Math.log10(v + 1e-9);
            const [r, g, b] = heat((db + 78) / 72);
            put(x, waveH + y, r, g, b);
        }
    }

    // Guide lines at 100 Hz, 1 kHz and 10 kHz, and down the time axis.
    for (const hz of [100, 1000, 10000]) {
        const y = waveH + Math.round((1 - Math.log(hz / LOW) / Math.log(HIGH / LOW)) * (specH - 1));
        for (let x = 0; x < width; x += 2) put(x, y, 255, 255, 255, 0.28);
    }
    const tick = sound.seconds > 3 ? 1 : 0.1;
    for (let t = tick; t < sound.seconds - 1e-6; t += tick) {
        const x = Math.round((t / sound.seconds) * width);
        for (let y = 0; y < height; y += y < waveH ? 1 : 3) put(x, y, 255, 255, 255, y < waveH ? 0.1 : 0.22);
    }
    for (let x = 0; x < width; x++) put(x, waveH, 90, 96, 110);
    return { width, height, rgba };
}

/**
 * A reference recording above the sound made to match it, on one time scale, so a slow attack, a short tail or a missing
 * band shows as a difference in shape. The reference sits under a pale bar, the made sound under a blue one.
 */
export function comparePicture(reference: RenderedSound, made: RenderedSound, width = 768): SoundPicture {
    const longest = Math.max(reference.seconds, made.seconds, 1e-6);
    const drawn = [reference, made].map((s) => soundPicture(s, Math.max(48, Math.round((width * s.seconds) / longest))));
    const [bar, gap] = [6, 10];
    const height = drawn[0]!.height + drawn[1]!.height + bar * 2 + gap;
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) rgba.set([8, 8, 14, 255], i * 4);
    let top = 0;
    drawn.forEach((p, k) => {
        const [r, g, b] = k === 0 ? [236, 226, 196] : [120, 214, 255];
        for (let y = 0; y < bar; y++) for (let x = 0; x < p.width; x++) rgba.set([r, g, b, 255], ((top + y) * width + x) * 4);
        for (let y = 0; y < p.height; y++) rgba.set(p.rgba.subarray(y * p.width * 4, (y + 1) * p.width * 4), ((top + bar + y) * width) * 4);
        top += bar + p.height + gap;
    });
    return { width, height, rgba };
}
