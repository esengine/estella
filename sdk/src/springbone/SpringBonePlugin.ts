// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import { fxPreviewOrPlayMode } from '../ecs/env';
import { SpringBone } from '../ecs/component';
import type { CppRegistry } from '../wasm';
import { engineApi } from '../ecs/bridge/engineApi';
import { SpringBoneRes, SpringBoneAPI } from './SpringBoneAPI';

/**
 * Runs spring-bone chains in PostUpdate, after animators pose the skeleton in
 * Update. Frozen in editor edit mode except under FX preview.
 */
export class SpringBonePlugin implements Plugin {
    name = 'springBone';

    build(app: App): void {
        // Without an engine core (a test) the resource still exists and every call no-ops.
        const engine = engineApi(app) ?? {};
        const registry = app.world.getCppRegistry() as CppRegistry;
        app.insertResource(SpringBoneRes, new SpringBoneAPI(engine, registry));
        app.addSystemToSchedule(Schedule.PostUpdate, defineSystem(
            [Res(Time), Res(SpringBoneRes)],
            (time: TimeData, springBone: SpringBoneAPI) => { springBone.update(time.delta); },
            { name: 'SpringBoneSystem' },
        ), { runIf: fxPreviewOrPlayMode, activeWhen: [SpringBone] });
    }
}

export const springBonePlugin = new SpringBonePlugin();
