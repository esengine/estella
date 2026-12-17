// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics2DPlugin.ts
 * @brief   2D physics plugin: loads the Box2D wasm module, wires resources and registers the systems.
 */

import type { Plugin, App } from '../app/app';
import { PluginInstallations } from '../app/pluginInstallations';
import {
    loadPhysicsModule,
    type PhysicsWasmModule,
    type PhysicsModuleFactory,
} from './PhysicsModuleLoader';
import { setupPhysics2DDebugDraw } from './Physics2DDebugDraw';
import { PhysicsBridge } from './PhysicsBridge';
import { Physics2DRuntime, type Physics2DRuntimeData } from './Physics2DRuntime';
import { Physics2DAPI, Physics2D } from './Physics2D';
import { registerPhysics2DSystem } from './PhysicsSystem';
import { registerCharacterController2DSystem } from './CharacterController2DSystem';
import { registerPhysics2DEventBridge } from './PhysicsEventBridge';
import { Schedule, defineSystem } from '../ecs/system';
import { Res } from '../ecs/resource';
import { playModeOnly } from '../ecs/env';
import { playContactImpacts2D } from '../surface/surfaceImpact';
import {
    Physics2DEvents,
    type Physics2DEventsData,
    type Physics2DPluginConfig,
    type ResolvedPhysics2DConfig,
} from './PhysicsTypes';
import { handleWasmError } from '../wasm/wasmError';

export {
    Physics2DEvents,
    Physics2D,
    Physics2DAPI,
};
export type {
    Physics2DPluginConfig,
    Physics2DEventsData,
    CollisionEnterEvent,
    CollisionHitEvent,
    SensorEvent,
    RaycastHit,
    ShapeCastHit,
    MassData,
} from './PhysicsTypes';

// =============================================================================
// Config defaults
// =============================================================================

function resolveConfig(config: Physics2DPluginConfig): ResolvedPhysics2DConfig {
    return {
        gravity: config.gravity ?? { x: 0, y: -9.81 },
        fixedTimestep: config.fixedTimestep ?? 1 / 30,
        subStepCount: config.subStepCount ?? 4,
        contactHertz: config.contactHertz ?? 30,
        contactDampingRatio: config.contactDampingRatio ?? 10,
        contactSpeed: config.contactSpeed ?? 3,
        collisionLayerMasks: config.collisionLayerMasks,
        enableSleep: config.enableSleep ?? true,
        enableContinuous: config.enableContinuous ?? true,
        // <= 0 keeps Box2D's default.
        restitutionThreshold: config.restitutionThreshold ?? 0,
        maxLinearSpeed: config.maxLinearSpeed ?? 0,
    };
}

// =============================================================================
// Plugin
// =============================================================================

/**
 * The per-frame exports, checked at load: a stale `physics.wasm` would otherwise install and then throw
 * every frame. A missing export means the module was built before the JS that drives it.
 */
const REQUIRED_EXPORTS = [
    '_physics_init', '_physics_setWorldConfig', '_physics_step',
    '_physics_capturePoses', '_physics_getInterpolatedCount', '_physics_getInterpolatedTransforms',
    '_physics_collectEvents', '_physics_getDynamicBodyCount', '_physics_getDynamicBodyTransforms',
    '_physics_setBodyTransform',
    '_physics_setOneWayPlatformLocal',
] as const;

function assertModuleContract(module: PhysicsWasmModule): void {
    const missing = REQUIRED_EXPORTS.filter(
        (name) => typeof (module as unknown as Record<string, unknown>)[name] !== 'function',
    );
    if (missing.length === 0) return;
    // Thrown so no system is registered: the game runs without physics and reports it once.
    throw new Error(
        `physics.wasm is out of date — it does not export ${missing.join(', ')}. `
        + 'It was built before the engine code that calls it; rebuild the physics module '
        + '(the WASM build is a separate step from the editor build). Physics is not installed.',
    );
}

interface Physics2DInstance {
    released: boolean;
    module: PhysicsWasmModule | null;
    runtime: Physics2DRuntimeData;
    disposeSystems: (() => void) | null;
    disposeOverlay?: () => void;
}

export class Physics2DPlugin implements Plugin {
    name = 'physics';
    private config_: ResolvedPhysics2DConfig;
    private wasmUrl_: string;
    private factory_?: PhysicsModuleFactory;
    private readonly instances_ = new PluginInstallations<Physics2DInstance>();

    constructor(wasmUrl: string, config: Physics2DPluginConfig = {}, factory?: PhysicsModuleFactory) {
        this.wasmUrl_ = wasmUrl;
        this.factory_ = factory;
        this.config_ = resolveConfig(config);
    }

    build(app: App): void {
        this.cleanup(app);
        const runtime = { module: null as PhysicsWasmModule | null, initPromise: null as Promise<void> | null };
        const instance: Physics2DInstance = { released: false, module: null, runtime, disposeSystems: null };
        this.instances_.set(app, instance);
        const bridge = new PhysicsBridge();
        app.insertResource(Physics2DEvents, {
            collisionEnters: [],
            collisionExits: [],
            collisionHits: [],
            sensorEnters: [],
            sensorExits: [],
        });
        app.insertResource(Physics2DRuntime, runtime);
        app.subsystems.transition('physics', 'initializing');

        const initPromise = loadPhysicsModule(this.wasmUrl_, this.factory_).then(
            (loaded: PhysicsWasmModule) => {
                if (instance.released) return;
                // Set before connect() so the bridge's abort guard chains this handler.
                (loaded as { onAbort?: (what: unknown) => void }).onAbort = () =>
                    app.subsystems.markError('physics', 'Box2D wasm module aborted');

                assertModuleContract(loaded);

                // The guarded view short-circuits every `_physics_*` call after an abort.
                bridge.connect(loaded);
                const module = bridge.module;
                instance.module = module;

                module._physics_init(
                    this.config_.gravity.x,
                    this.config_.gravity.y,
                    this.config_.fixedTimestep,
                    this.config_.subStepCount,
                    this.config_.contactHertz,
                    this.config_.contactDampingRatio,
                    this.config_.contactSpeed,
                );
                module._physics_setWorldConfig(
                    this.config_.enableSleep ? 1 : 0,
                    this.config_.enableContinuous ? 1 : 0,
                    this.config_.restitutionThreshold,
                    this.config_.maxLinearSpeed,
                );

                instance.disposeSystems = registerPhysics2DSystem(app, module, this.config_);

                app.getResource(Physics2DRuntime).module = module;
                app.insertResource(Physics2D, Physics2DAPI._fromModule(module, app));
                registerCharacterController2DSystem(app);
                registerPhysics2DEventBridge(app);
                app.addSystemToSchedule(
                    Schedule.Update,
                    defineSystem([Res(Physics2DEvents)], (physics: Physics2DEventsData) => {
                        playContactImpacts2D(app, physics.collisionHits);
                    }, { name: 'SurfaceImpact2DSystem' }),
                    { runIf: playModeOnly, profileDomain: 'physics' },
                );
                instance.disposeOverlay = setupPhysics2DDebugDraw(app, Physics2D, Physics2DEvents);
                app.setFixedTimestep(this.config_.fixedTimestep);
                app.subsystems.transition('physics', 'ready');
            },
        );

        initPromise.catch((e) => {
            if (instance.released) return;
            app.subsystems.markError('physics', e instanceof Error ? e.message : String(e));
            handleWasmError(e, 'Physics2DPlugin.init');
        });
        app.getResource(Physics2DRuntime).initPromise = initPromise;
    }

    /** Shuts the native Box2D world down so it does not leak across an engine re-init. Safe to call twice. */
    cleanup(app?: App): void {
        const instance = this.instances_.take(app);
        if (!instance) return;
        instance.released = true;
        const module = instance.module;
        instance.module = null;
        instance.runtime.module = null;
        try {
            instance.disposeOverlay?.();
            instance.disposeSystems?.();
        } finally {
            module?._physics_shutdown();
        }
    }
}

export function physics2dPlugin(
    wasmUrl: string, config: Physics2DPluginConfig = {}, factory?: PhysicsModuleFactory,
): Physics2DPlugin {
    return new Physics2DPlugin(wasmUrl, config, factory);
}
