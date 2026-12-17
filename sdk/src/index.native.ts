// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.native.ts
 * @brief   ESEngine SDK — native entry point (embedded Dawn + JS engine on
 *          iOS/Android; not a WebView).
 *
 *          It installs no platform: there is none until the native shell injects
 *          its {@link NativeBridge}. Boot shape:
 *
 *            import { installNativePlatform, createWebApp } from 'esengine/native';
 *            installNativePlatform(bridge);   // shell provides fs/fetch/input/…
 *            const module = await instantiateEngineWasm(bridge);   // shell-owned
 *            const app = createWebApp(module, {
 *              renderSurface: { kind: 'webgpu' },   // Dawn device set on the module factory
 *            });
 *
 * @beta   Pre-1.0: the native host is unshipped; this entry's shape (and the
 *         NativeBridge contract) will change as the shell lands.
 */
import { ensureBuiltinComponentsRegistered, markEngineComponentBaseline } from './ecs/component';
import { ensureBuiltinAiRegistrations } from './ai/builtins';
import { installNativeModuleRegistry } from './platform/nativeModuleRegistry';

// Registered up front so a scene can never silently drop one; the baseline is
// what a later project hot reload is measured against.
ensureBuiltinComponentsRegistered();
ensureBuiltinAiRegistrations();
markEngineComponentBaseline();

// The public subpath namespaces, from this graph, so `Res(Physics3D)` in a game
// names the token the runtime installed.
installNativeModuleRegistry();

export * from './core';
// Installs every optional subsystem on the apps this entry builds; a lean entry
// does not call it and ships without their code.
import { installOptionalPlugins } from './runtime/optionalPlugins';

installOptionalPlugins();
// The native host draws through WebGPU (Dawn): shaders written only in GLSL are given their WGSL as they compile.
import { installWgslTranspiler } from './shaders/wgsl/install';

installWgslTranspiler();
export * from './runtime/webAppFactory';

export { NativePlatformAdapter, installNativePlatform, createHostBridge, assertHostEnvironment, assertNativeHost } from './platform/native';
export type { NativeBridge, NativeInputListener, NativeFetchResult, NativeHostBindings } from './platform/native';

// Built by the shell over its `es_<Component>_buffer` bindings and passed as
// BuiltinBridge.connect's `memory`, so components read native ECS memory through
// the same generated ptrAccessors as web.
export { NativeMemoryProvider } from './ecs/bridge/memoryProvider';
export type { MemoryProvider, ComponentHeap, NativeComponentBufferFn } from './ecs/bridge/memoryProvider';

// The embind-Registry sibling over the host's es_<Component> bindings; pass it to
// BuiltinBridge.connect as the cppRegistry.
export { createNativeRegistry } from './ecs/bridge/nativeRegistry';

// The es_* names a host binds, declared once and checked at boot.
export { REGISTRY_BINDINGS, REGISTRY_OPS, RESOURCE_BINDINGS, PLATFORM_BINDINGS, assertNativeBindings } from './ecs/bridge/nativeBindings';

// The embind-ResourceManager sibling over the host's es_* texture bindings; it uploads
// bytes directly (no wasm heap). createNativeApp installs one.
export { createNativeResourceManager } from './ecs/bridge/nativeResourceManager';

export { createNativeWorld } from './ecs/bridge/nativeRuntime';

export { createNativeApp } from './ecs/bridge/nativeRuntime';

// Boots an exported project (cooked assets, scenes and game.config.json read off
// the device): the native sibling of the WeChat runtime and the web game host.
export { initNativeGame } from './runtime/nativeGameRuntime';
export type { NativeGame, NativeGameOptions } from './runtime/nativeGameRuntime';

// The native shell compares it against the wasm build it loads.
export { ABI_LAYOUT_HASH } from './ecs/component.generated';
