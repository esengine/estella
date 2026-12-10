// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetResources } from '../src/asset/Assets';
import type { Backend } from '../src/asset/Backend';
import { Audio } from '../src/audio/Audio';
import { AudioListener, AudioSource } from '../src/audio/AudioComponents';
import { AudioPlugin } from '../src/audio/AudioPlugin';
import type { AudioHandle, PlatformAudioBackend } from '../src/audio/PlatformAudioBackend';
import { SoundEvents } from '../src/audio/SoundEventPlayback';
import { AttenuationModel } from '../src/audio/SpatialAudio';
import { Transform } from '../src/ecs/component';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { followRenderOrigin, resetRenderOrigin, setRenderOriginStep } from '../src/render/renderOrigin';
import type { ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

let backend: PlatformAudioBackend;

vi.mock('../src/platform/base', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/platform/base')>()),
    platformCreateAudioBackend: () => backend,
    platformOnMemoryWarning: () => () => {},
}));

describe.skipIf(!HAS_WASM)('spatial audio through the composed scene', () => {
    let engine: ESEngineModule;
    beforeAll(async () => { engine = await loadWasmModule(); });

    it('keeps clip and event voices at the same distance and pan after translating their hierarchy', async () => {
        setDefaultContext(new AppContext());
        const voices: AudioHandle[] = [];
        const load = async () => ({ id: 1, duration: 1 });
        backend = {
            name: 'spatial-test', mixer: null, isReady: true, delivery: 'bytes',
            initialize: vi.fn(async () => {}), ensureResumed: vi.fn(async () => {}),
            loadBuffer: vi.fn(load), loadBufferFromData: vi.fn(load), unloadBuffer: vi.fn(),
            suspend: vi.fn(), resume: vi.fn(), dispose: vi.fn(),
            play() {
                const handle: AudioHandle = {
                    id: voices.length + 1, currentTime: 0, duration: 1, isPlaying: true,
                    stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), setVolume: vi.fn(),
                    setPan: vi.fn(), setLoop: vi.fn(), setPlaybackRate: vi.fn(),
                };
                voices.push(handle);
                return handle;
            },
        };
        const registry = new engine.Registry();
        const app = App.new();
        app.connectCpp(registry, engine);
        try {
            setRenderOriginStep(128);
            app.addPlugin(new AudioPlugin());
            const audio = app.getResource(Audio);
            const spatial = { model: AttenuationModel.Linear, refDistance: 1, maxDistance: 5, rolloff: 1 };
            const assets = AssetResources.create({ module: null, getAudio: () => audio, backend: {
                fetchText: async () => JSON.stringify({ version: 1, clips: [{ clip: 'event.wav' }], spatial }),
                fetchBinary: async () => new ArrayBuffer(4), resolveUrl: (ref: string) => ref, setBaseUrl() {},
            } as unknown as Backend });
            app.insertResource(Assets, assets);
            await audio.preload('loop.wav');

            const world = app.world;
            const anchor = world.spawn(), ear = world.spawn(), source = world.spawn();
            world.insert(anchor, Transform);
            world.insert(ear, Transform, { position: { x: 1.25, y: 0, z: 0 } });
            world.insert(source, Transform, { position: { x: 3.25, y: 0, z: 0 } });
            world.setParent(ear, anchor);
            world.setParent(source, anchor);
            world.insert(ear, AudioListener);
            world.insert(source, AudioSource, {
                clip: 'loop.wav', playOnAwake: true, loop: true, spatial: true,
                attenuationModel: spatial.model, minDistance: spatial.refDistance,
                maxDistance: spatial.maxDistance, rolloff: spatial.rolloff,
            });
            world.ensureTransformsComposed();
            await app.tick(1 / 60);
            const event = await app.getResource(SoundEvents).load('nearby.esaudioevent', { owner: source });
            expect(event).not.toBeNull();
            expect(await event!.trigger().ready).toBe('playing');
            world.ensureTransformsComposed();
            await app.tick(1 / 60);
            expect(voices).toHaveLength(2);
            for (const voice of voices) {
                expect(voice.setVolume).toHaveBeenLastCalledWith(0.75);
                expect(voice.setPan).toHaveBeenLastCalledWith(0.4);
            }

            world.update(anchor, Transform, pose => { pose.position.x = 100_000_000; });
            expect(followRenderOrigin(100_000_000, 0, 0)).toBe(true);
            world.ensureTransformsComposed();
            await app.tick(1 / 60);
            for (const voice of voices) {
                expect(voice.setVolume).toHaveBeenLastCalledWith(0.75);
                expect(voice.setPan).toHaveBeenLastCalledWith(0.4);
            }

            // Move only the listener, while both rounded absolute positions are still 100,000,000.
            world.update(ear, Transform, pose => { pose.position.x = 2.75; });
            world.ensureTransformsComposed();
            await app.tick(1 / 60);
            for (const voice of voices) {
                expect(voice.setVolume).toHaveBeenLastCalledWith(1);
                expect(voice.setPan).toHaveBeenLastCalledWith(0.1);
            }
        } finally {
            app.quit({ keepRenderer: true });
            registry.delete();
            resetRenderOrigin();
        }
    });
});
