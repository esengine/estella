// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { addPlugin, Camera, defineSystem, Input, Mut, Playthrough, Quality, Query, Res, Time, Transform } from 'esengine';
import { previewClock } from './preview';

// Camera positions and look targets are metres. The first view is authored in the scene.
const views = [
    [0, 100, 122, 0, 0, 0],
    [61, 44, 53, -27, 20, -15],
    [-28, 3.2, 48, -14, 3.7, 5],
] as const;
addPlugin({
    name: 'headland-tour',
    build(app) {
        const waiting = previewClock(app);
        const preview = typeof window !== 'undefined' && window.name === 'estella-coast-preview';
        let view = 0, flying = false, elapsed = 0;
        const facts = { view, flying, mode: '', waves: 0, wavelets: false };
        app.insertResource(Playthrough, { facts });
        app.addSystem(defineSystem([Res(Input), Res(Time), Res(Quality), Query(Mut(Transform), Camera)],
            (input, time, quality, cameras) => {
                if (waiting()) return;
                if (!preview) for (const [i, mode] of (['low', 'medium', 'high'] as const).entries()) {
                    if (input.isKeyPressed('Digit' + (i + 1))) quality?.setMode(mode);
                }
                const next = input.isKeyPressed('KeyC');
                if (next) { view = (view + 1) % views.length; flying = false; elapsed = 0; }
                if (input.isKeyPressed('Space')) flying = !flying;
                if (quality) Object.assign(facts, { view, flying, mode: quality.report().level,
                    waves: quality.profile.waterWaves, wavelets: quality.profile.waterWavelets });
                if (!next && !flying) return;
                if (flying) elapsed += time.delta;
                const a = views[view]!;
                const shift = flying ? Math.sin(elapsed * .24) * [13, 10, 3][view]! : 0;
                const x = a[0] + shift, y = a[1], z = a[2];
                const dx = a[3] - x, dy = a[4] - y, dz = a[5] - z;
                const yaw = Math.atan2(-dx, -dz) / 2, pitch = Math.atan2(dy, Math.hypot(dx, dz)) / 2;
                const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
                for (const [, t] of cameras) {
                    t.position = { x: x * 100, y: y * 100, z: z * 100 };
                    t.rotation = { x: cy * sp, y: sy * cp, z: -sy * sp, w: cy * cp };
                }
            }, { name: 'CoastCamera' }));
    },
});
