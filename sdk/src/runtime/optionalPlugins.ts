// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    optionalPlugins.ts
 * @brief   Registers every optional subsystem, for an entry that wants all of them.
 *
 * Registration is a call, not a bare side-effect import: bundlers drop those unless
 * every layer marks the file impure. A lean entry calls only the ones its project uses.
 */
import { VideoPlayer } from '../video/VideoAPI';
import { setSceneOptionals } from './sceneOptionals';
import { registerSpineSupport } from '../spine/spineSupport';
import { registerDragonBonesSupport } from '../dragonbones/dragonBonesSupport';
import { registerPhysics2DSupport } from '../physics/physicsSupport';
import { registerPhysics3DSupport } from '../physics3d/physics3dSupport';
import { registerTilemapSupport } from '../tilemap/tilemapSupport';
import { registerBasicEffectSources } from '../postprocess/sources/basic';
import { registerAtmosphereEffectSources } from '../postprocess/sources/atmosphere';
import { registerLightingEffectSources } from '../postprocess/sources/lighting';
import { registerAgxEffectSources } from '../postprocess/sources/agx';
import { registerSkeletalAnimationSupport } from '../animation/skeletalAnimationSupport';
import { registerTimelineSupport } from '../timeline/timelineSupport';
import { registerTerrainSupport } from '../terrain/terrainSupport';
import { registerFoliageSupport } from '../foliage/foliageSupport';
import { registerGroomSupport } from '../groom/groomSupport';
import { registerSplatSupport } from '../splat/splatSupport';
import { registerWorldGenSupport } from '../worldgen/worldgenSupport';
import { registerWaterSupport } from '../water/waterSupport';
import { registerSplineSupport } from '../spline/splineSupport';
import { registerVoxelSupport } from '../voxel/voxelSupport';
import { registerRig2DSupport } from '../rig2d/rig2dSupport';
import { registerImportedSceneSupport } from '../imported-scene/importedSceneSupport';
import { registerCharacterShaders } from '../character/characterSupport';
import { registerScriptGraphSupport } from '../logic/logicSupport';
import { registerAiSupport } from '../ai/aiSupport';
import { registerReplicationSupport } from '../net/replication/replicationSupport';
import { registerGameplaySupport } from '../gameplay/gameplaySupport';
import { registerDebugChannelSupport } from '../debug-channel/debugChannelSupport';

export function installOptionalPlugins(): void {
    registerSpineSupport();
    registerDragonBonesSupport();
    registerPhysics2DSupport();
    registerPhysics3DSupport();
    registerTilemapSupport();
    registerSkeletalAnimationSupport();
    registerTimelineSupport();
    registerBasicEffectSources();
    registerAtmosphereEffectSources();
    registerLightingEffectSources();
    registerAgxEffectSources();
    registerTerrainSupport();
    registerFoliageSupport();
    registerGroomSupport();
    registerSplatSupport();
    registerWorldGenSupport();
    registerWaterSupport();
    registerSplineSupport();
    registerVoxelSupport();
    registerRig2DSupport();
    registerImportedSceneSupport();
    registerCharacterShaders();
    registerScriptGraphSupport();
    registerAiSupport();
    registerReplicationSupport();
    registerGameplaySupport();
    registerDebugChannelSupport();
    // Video has no subpath of its own to be installed from, so it registers here.
    setSceneOptionals({
        video: {
            setRefResolver: (app, resolve, backend) => {
                if (!app.hasResource(VideoPlayer)) return false;
                app.getResource(VideoPlayer).setRefResolver(resolve, backend);
                return true;
            },
        },
    });
}
