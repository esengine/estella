// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   `esengine/sound`: sounds and music rendered from their sources, in the editor and on the device.
 *
 * Importing it installs the audio recipe maker: an `.essound` or `.esmusic` clip is rendered where it is loaded,
 * so the package carries the source instead of the samples.
 */
import { makeSound, soundNeeds, type SoundJob } from './soundWorker';
import { SOUND_WORKER_SOURCE } from './soundWorkerBundle.generated';
import { setAudioRecipeMaker, type AudioRecipeMaker } from '../asset/audioRecipe';
import { createJobs, type Jobs } from '../runtime/jobs';

export * from './soundSource';
export * from './soundRender';
export * from './musicSource';
export * from './musicRender';
export { fft } from './fft';
export { makeSound, soundNeeds, type SoundJob } from './soundWorker';

/** Bump whenever the same source would render other samples: cached clips are keyed by it. */
export const SOUND_RENDER_REVISION = '4';

let jobs: Jobs<SoundJob, ArrayBuffer> | undefined;
/** Music takes seconds and a sound a fraction of one; separate workers keep a footstep from queueing behind a theme. */
const MUSIC_WORKER = 0, SOUND_WORKER = 1;
const SAMPLE_DECODE_RATE = 44100;

const isWav = (bytes: ArrayBuffer): boolean => {
    const head = new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength));
    return head.length === 12 && String.fromCharCode(...head.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...head.subarray(8, 12)) === 'WAVE';
};

/**
 * A recipe's sample as the `.wav` the synthesis reads. A package may carry it compressed; it is decoded here, where an
 * audio context exists, and what cannot be decoded passes through for the synthesis to reject by name.
 */
async function asWav(bytes: ArrayBuffer): Promise<ArrayBuffer> {
    if (isWav(bytes) || typeof OfflineAudioContext === 'undefined') return bytes;
    let decoded: AudioBuffer;
    try {
        decoded = await new OfflineAudioContext(1, 1, SAMPLE_DECODE_RATE).decodeAudioData(bytes.slice(0));
    } catch {
        return bytes;
    }
    const channels = decoded.numberOfChannels, frames = decoded.length;
    const out = new DataView(new ArrayBuffer(44 + frames * channels * 2));
    const text = (at: number, value: string): void => { for (let i = 0; i < value.length; i++) out.setUint8(at + i, value.charCodeAt(i)); };
    text(0, 'RIFF'); out.setUint32(4, 36 + frames * channels * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, channels, true);
    out.setUint32(24, decoded.sampleRate, true); out.setUint32(28, decoded.sampleRate * channels * 2, true);
    out.setUint16(32, channels * 2, true); out.setUint16(34, 16, true); text(36, 'data'); out.setUint32(40, frames * channels * 2, true);
    const data = Array.from({ length: channels }, (_, channel) => decoded.getChannelData(channel));
    for (let frame = 0, at = 44; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++, at += 2) out.setInt16(at, Math.round(Math.max(-1, Math.min(1, data[channel]![frame]!)) * 32767), true);
    }
    return out.buffer;
}

// Rendered on a worker so the game keeps drawing; without workers (or after they fail) it runs here, one clip per frame budget.
const MAKER: AudioRecipeMaker = {
    revision: SOUND_RENDER_REVISION,
    needs: soundNeeds,
    async make(source, files, path): Promise<ArrayBuffer> {
        const job: SoundJob = { source, path, files: {} };
        for (const [file, bytes] of files) job.files[file] = await asWav(bytes);
        jobs ??= createJobs<SoundJob, ArrayBuffer>({ name: 'sound', script: SOUND_WORKER_SOURCE, size: 2, here: makeSound });
        return jobs.run(job, { affinity: /\.esmusic(\?|$)/i.test(path) ? MUSIC_WORKER : SOUND_WORKER });
    },
};

/** Importing the module already does this; call it to reinstall after something replaced the maker. */
export function installAudioRecipes(): void {
    setAudioRecipeMaker(MAKER);
}

installAudioRecipes();
