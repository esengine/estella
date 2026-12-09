// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * FX edit preview: particle and trail simulations stay frozen in editor edit
 * mode by default (the playModeOnly contract), and the editor-only FX-preview
 * flag (env.ts) is the one authoring exception — flipping it advances BOTH
 * sims live while effects are being tuned. Outside an editor the flag is
 * irrelevant.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { App } from '../src/app/app';
import { setEditorMode, setPlayMode, setFxEditPreview, isFxEditPreview } from '../src/ecs/env';
import { particlePlugin, Particle } from '../src/particle';
import { trailPlugin, Trail } from '../src/trail';
import { ParticleEmitter, TrailRenderer } from '../src/ecs/component';
import { createMockModule } from './mocks/wasm';

const STEP = 1 / 60;

afterEach(() => {
    setEditorMode(false);
    setPlayMode(false);
    setFxEditPreview(false);
});

/** An app with the two FX plugins and, unless asked not to, an emitter and a trail for them to advance. */
function makeApp(withEffects = true): { app: App; particleUpdates: () => number; trailUpdates: () => number } {
    const app = App.new();
    const module = createMockModule();
    app.world.connectCpp(module.getRegistry(), module);
    app.addPlugin(particlePlugin);
    app.addPlugin(trailPlugin);
    if (withEffects) {
        const effect = app.world.spawn();
        app.world.insert(effect, ParticleEmitter, {});
        app.world.insert(effect, TrailRenderer, {});
    }
    let particles = 0;
    let trails = 0;
    app.getResource(Particle).update = () => { particles++; };
    app.getResource(Trail).update = () => { trails++; };
    return { app, particleUpdates: () => particles, trailUpdates: () => trails };
}

describe('FX edit preview (particles + trails share the env flag)', () => {
    it('edit mode: frozen by default, both sims live while the preview flag is on', async () => {
        setEditorMode(true);
        const { app, particleUpdates, trailUpdates } = makeApp();

        await app.tick(STEP);
        expect(particleUpdates()).toBe(0); // edit mode → gameplay frozen (unchanged)
        expect(trailUpdates()).toBe(0);

        setFxEditPreview(true);
        expect(isFxEditPreview()).toBe(true);
        await app.tick(STEP);
        expect(particleUpdates()).toBe(1); // the preview unfreezes the FX sims only
        expect(trailUpdates()).toBe(1);

        setFxEditPreview(false);
        await app.tick(STEP);
        expect(particleUpdates()).toBe(1); // re-freezes
        expect(trailUpdates()).toBe(1);
    });

    it('play mode and standalone runtime are untouched by the flag', async () => {
        const { app, particleUpdates, trailUpdates } = makeApp();
        await app.tick(STEP);
        expect(particleUpdates()).toBe(1); // standalone: playModeOnly already passes
        expect(trailUpdates()).toBe(1);

        setEditorMode(true);
        setPlayMode(true);
        await app.tick(STEP);
        expect(particleUpdates()).toBe(2); // editor play mode: runs regardless of the flag
        expect(trailUpdates()).toBe(2);
    });

    it('a world with no emitter and no trail skips both sims after its first frame', async () => {
        const { app, particleUpdates, trailUpdates } = makeApp(false);
        await app.tick(STEP);
        await app.tick(STEP);
        await app.tick(STEP);
        expect(particleUpdates()).toBe(1);
        expect(trailUpdates()).toBe(1);
    });
});
