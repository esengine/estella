// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nativeModuleRegistry.ts
 * @brief   The `esengine/*` subpath namespaces a native game script resolves against.
 *
 * A native build has no module loader, so the exporter binds subpath imports here. It must
 * be this module graph, not a second copy: resources like `Physics3D` are JS identities,
 * and a separate bundle would mint tokens the runtime never installed. Not public API.
 */
import * as Physics2DModule from '../physics';
import * as Physics3DModule from '../physics3d';
import * as SpineModule from '../spine';
import * as DragonBonesModule from '../dragonbones';
import * as TilemapModule from '../tilemap';
import * as TerrainModule from '../terrain';
import * as TimelineModule from '../timeline/api';
import * as FxBasicModule from '../postprocess/fxBasic';
import * as FxAtmosphereModule from '../postprocess/fxAtmosphere';
import * as FxLightingModule from '../postprocess/fxLighting';
import * as FxAgxModule from '../postprocess/fxAgx';
import * as FoliageModule from '../foliage';
import * as GroomModule from '../groom';
import * as SplatModule from '../splat';
import * as WorldGenModule from '../worldgen';
import * as WaterModule from '../water';
import * as ImageModule from '../image';
import * as SoundModule from '../sound';
import * as SplineModule from '../spline';
import * as VoxelModule from '../voxel';
import * as Rig2DModule from '../rig2d';
import * as ImportedSceneModule from '../imported-scene';
import * as SkeletalAnimationModule from '../skeletal-animation';
import * as CharacterShadersModule from '../character';
import * as ScriptGraphModule from '../logic';
import * as AiModule from '../ai';
import * as ReplicationModule from '../net/replication';
import * as SessionModule from '../net/session';
import * as GameplayModule from '../gameplay';

/** Must equal NATIVE_MODULE_REGISTRY in tools/nativeScriptModules.mjs, which is
 *  what the exporter emits and what check-native-script-modules reads. */
export const NATIVE_MODULE_REGISTRY = '__ESTELLA_NATIVE_MODULES__';

/** Keyed by the specifiers a project writes, as the exporter looks them up. */
export const NATIVE_MODULE_NAMESPACES: Readonly<Record<string, unknown>> = {
    'esengine/physics': Physics2DModule,
    'esengine/physics3d': Physics3DModule,
    'esengine/spine': SpineModule,
    'esengine/dragonbones': DragonBonesModule,
    'esengine/tilemap': TilemapModule,
    'esengine/terrain': TerrainModule,
    'esengine/timeline': TimelineModule,
    'esengine/fx-basic': FxBasicModule,
    'esengine/fx-atmosphere': FxAtmosphereModule,
    'esengine/fx-lighting': FxLightingModule,
    'esengine/fx-agx': FxAgxModule,
    'esengine/foliage': FoliageModule,
    'esengine/groom': GroomModule,
    'esengine/splat': SplatModule,
    'esengine/worldgen': WorldGenModule,
    'esengine/water': WaterModule,
    'esengine/image': ImageModule,
    'esengine/sound': SoundModule,
    'esengine/spline': SplineModule,
    'esengine/voxel': VoxelModule,
    'esengine/rig2d': Rig2DModule,
    'esengine/imported-scene': ImportedSceneModule,
    'esengine/skeletal-animation': SkeletalAnimationModule,
    'esengine/character-shaders': CharacterShadersModule,
    'esengine/logic': ScriptGraphModule,
    'esengine/ai': AiModule,
    'esengine/replication': ReplicationModule,
    'esengine/session': SessionModule,
    'esengine/gameplay': GameplayModule,
};

/** Non-enumerable to stay out of globalThis walks; idempotent because a host may
 *  evaluate the bundle more than once. */
export function installNativeModuleRegistry(target: object = globalThis): void {
    const holder = target as Record<string, unknown>;
    if (holder[NATIVE_MODULE_REGISTRY]) return;
    Object.defineProperty(holder, NATIVE_MODULE_REGISTRY, {
        value: NATIVE_MODULE_NAMESPACES,
        enumerable: false,
        writable: false,
        configurable: true,
    });
}
