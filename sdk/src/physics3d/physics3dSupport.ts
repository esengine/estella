// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    physics3dSupport.ts
 * @brief   Registers 3D physics with the core; an explicit call, not an import side effect.
 */
import { setSceneOptionals } from '../runtime/sceneOptionals';
import { Physics3DPlugin as Physics3DPluginCtor } from './Physics3DPlugin';

export function registerPhysics3DSupport(): void {
    setSceneOptionals({
        physics3d: {
            installed: (app) => !!app.getPlugin(Physics3DPluginCtor),
            install: (app, module, config) =>
                app.addPlugin(new Physics3DPluginCtor('', config ?? {}, () => Promise.resolve(module))),
        },
    });
}
