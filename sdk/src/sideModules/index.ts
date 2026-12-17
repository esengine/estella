// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   The acquirer for Estella's optional native modules, one
 *          {@link SideModuleHost} per realm.
 */
export {
    SIDE_MODULES,
    SPINE_VERSIONS,
    spineModuleId,
    physics3dModuleId,
    registerSideModule,
    sideModuleDescriptor,
    projectSideModuleIds,
    clearProjectSideModules,
    type SideModuleId,
    type BuiltinSideModuleId,
    type SideModuleDescriptor,
    type SpineVersion,
    type Physics3DBackend,
} from './registry';
export {
    createSideModuleHost,
    instantiateWithBytes,
    instantiateFromGlueText,
    type SideModuleHost,
    type SideModule,
    type SideModuleInstantiator,
    type EmscriptenFactory,
} from './host';
export { createFetchSideModuleHost } from './fetchHost';
export {
    createEmbeddedSideModuleHost,
    type EmbeddedSideModuleEntry,
    type EmbeddedSideModuleRegistry,
} from './embeddedHost';
export { createMiniGameSideModuleHost, type MiniGameSideModuleFactories, type MiniGameSideModuleBinary } from './miniGameHost';
/** @deprecated Use `createMiniGameSideModuleHost` — this host never was
 *  WeChat-specific; it serves every mini-game vendor. */
export { createMiniGameSideModuleHost as createWeChatSideModuleHost } from './miniGameHost';
/** @deprecated Use `MiniGameSideModuleFactories`. */
export type { MiniGameSideModuleFactories as WeChatSideModuleFactories } from './miniGameHost';
