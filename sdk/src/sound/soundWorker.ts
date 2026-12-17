// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    soundWorker.ts
 * @brief   Renders a sound or music source, on a job-pool worker or in place where the host has none.
 *
 * A minute of music takes seconds to render, which on the game thread would be one frame that long.
 */
import { validateMusicSource, musicSampleFiles, type MusicSource } from './musicSource';
import { renderMusic } from './musicRender';
import { decodeWav, encodeWav, renderSound, type SoundRecording } from './soundRender';
import { soundSampleFiles, validateSoundSource, type SoundSource } from './soundSource';

export interface SoundJob {
    /** The text of the `.essound` or `.esmusic`. */
    source: string;
    /** Project path; its extension says which of the two it is. */
    path: string;
    /** Recordings it plays, file bytes by project path. */
    files: Record<string, ArrayBuffer>;
}

const isMusic = (path: string): boolean => /\.esmusic(\?|$)/i.test(path);

function parsed(job: Pick<SoundJob, 'source' | 'path'>): { music: MusicSource } | { sound: SoundSource } {
    let raw: unknown;
    try { raw = JSON.parse(job.source); } catch { throw new Error(`${job.path} is not JSON`); }
    return isMusic(job.path) ? { music: validateMusicSource(raw) } : { sound: validateSoundSource(raw) };
}

/** The recordings a source plays, by project path: a sampled instrument's notes, a sample layer's file. */
export function soundNeeds(source: string, path: string): string[] {
    const made = parsed({ source, path });
    if ('sound' in made) return soundSampleFiles(made.sound);
    const files = new Set(musicSampleFiles(made.music));
    for (const instrument of Object.values(made.music.instruments)) for (const file of soundSampleFiles({ layers: instrument.layers ?? [] })) files.add(file);
    return [...files];
}

/** A 16-bit `.wav`. A sound with variants renders its first; the others belong to the sound event. */
export function makeSound(job: SoundJob): ArrayBuffer {
    const given: Record<string, SoundRecording> = {};
    for (const [file, bytes] of Object.entries(job.files)) {
        if (!/\.wav$/i.test(file)) throw new Error(`${job.path} plays ${file}, and a recipe plays .wav recordings only`);
        const read = decodeWav(new Uint8Array(bytes));
        given[file] = { rate: read.rate, channels: read.channels };
    }
    const made = parsed(job);
    const out = 'sound' in made ? renderSound(made.sound, 0, { given }) : renderMusic(made.music, given);
    const wav = encodeWav({ rate: out.rate, channels: out.channels });
    return (wav.byteOffset === 0 && wav.byteLength === wav.buffer.byteLength ? wav.buffer : wav.slice().buffer) as ArrayBuffer;
}

interface WorkerScope {
    document?: unknown;
    onmessage: ((e: { data: SoundJob & { id: number } }) => void) | null;
    postMessage(m: unknown, transfer?: ArrayBuffer[]): void;
}
declare const self: WorkerScope | undefined;

if (typeof self !== 'undefined' && typeof self.document === 'undefined') {
    const scope = self;
    scope.onmessage = (e) => {
        const job = e.data;
        try {
            const wav = makeSound(job);
            scope.postMessage({ id: job.id, result: wav }, [wav]);
        } catch (err) {
            scope.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) });
        }
    };
}
