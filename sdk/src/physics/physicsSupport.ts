// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    physicsSupport.ts
 * @brief   Registers 2D physics with the core; an explicit call, not an import side effect.
 *
 * No entry plugin: scene load builds it with the project's world config.
 */
import { setSceneOptionals } from '../runtime/sceneOptionals';
import { Physics2DPlugin as Physics2DPluginCtor } from './Physics2DPlugin';

export function registerPhysics2DSupport(): void {
    setSceneOptionals({
        physics: {
            installed: (app) => !!app.getPlugin(Physics2DPluginCtor),
            install: (app, config, module) =>
                app.addPlugin(new Physics2DPluginCtor('', config, () => Promise.resolve(module))),
        },
    });
}
