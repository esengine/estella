// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LoadContext } from '../src/asset/AssetLoader';
import { Catalog } from '../src/asset/Catalog';
import { AnimClipAssetLoader } from '../src/asset/loaders/AnimClipAssetLoader';
import { TimelineAssetLoader } from '../src/asset/loaders/TimelineAssetLoader';
import { RuntimeConfig } from '../src/defaults';
import { serializeTimelineToJson } from '../src/timeline/TimelineSerializer';
import { TrackType, WrapMode, type PublishedTimeline } from '../src/timeline/TimelineTypes';

const names = Array.from({ length: 20 }, (_, i) => `frame_${i}.png`);

const documents = {
    clip: {
        loader: new AnimClipAssetLoader(),
        text: JSON.stringify({ version: '1.0', type: 'animation-clip', fps: 12, loop: true,
            frames: names.map(texture => ({ texture })) }),
    },
    timeline: {
        loader: new TimelineAssetLoader(),
        text: serializeTimelineToJson({ version: '1.3', type: 'timeline', duration: 2, wrapMode: WrapMode.Once,
            tracks: [{ type: TrackType.AnimFrames, name: '', childPath: '', frames: names.map(texture => ({ texture })) }] }),
    },
};

function slowTextures(text: string, missing: string) {
    let active = 0;
    const seen = { peak: 0, started: 0, settled: 0 };
    const context = {
        catalog: Catalog.empty(),
        loadText: async () => text,
        acquireTexture: async (ref: string) => {
            const order = seen.started++;
            seen.peak = Math.max(seen.peak, ++active);
            await new Promise(resolve => setTimeout(resolve, (names.length - order) % 7));
            active--;
            seen.settled++;
            if (ref.endsWith(missing)) throw new Error('missing');
            const handle = Number(/(\d+)\.png$/.exec(ref)![1]) + 1;
            return { value: { handle, width: 8, height: 8 } };
        },
    } as unknown as LoadContext;
    return { context, seen };
}

describe.each(Object.entries(documents))('%s frame textures', (kind, { loader, text }) => {
    const limit = RuntimeConfig.preloadConcurrency;
    afterEach(() => { RuntimeConfig.preloadConcurrency = limit; vi.restoreAllMocks(); });

    it.each([6, 3, 1])('load %i at a time and keep every frame in its place', async slots => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        RuntimeConfig.preloadConcurrency = slots;
        const { context, seen } = slowTextures(text, 'frame_4.png');
        const era = await loader.registry.prepare(`a.${kind}`, context);
        expect(seen).toEqual({ peak: slots, started: names.length, settled: names.length });

        const expected = names.map((_, i) => i === 4 ? 0 : i + 1);
        const handles = kind === 'clip'
            ? (era.published as { frames: { texture: number }[] }).frames.map(frame => frame.texture)
            : names.map(name => (era.published as PublishedTimeline).textureHandles.get(name));
        expect(handles).toEqual(expected);
    });
});
