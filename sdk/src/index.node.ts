// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.node.ts
 * @brief   ESEngine SDK — Node entry point (authoritative game servers,
 *          headless tooling). Same engine wasm, same gameplay code, no
 *          presentation. Boot shape:
 *
 *            import { loadEsengineModule, createHeadlessApp, runHeadless, Net } from 'esengine/node';
 *            const module = await loadEsengineModule('./wasm');
 *            const app = createHeadlessApp(module);
 *            const server = app.getResource(Net).startServer();
 *            // accept sockets however the host likes → server.attachConnection(transport)
 *            runHeadless(app);
 */
import { setPlatform } from './platform';
import { nodeAdapter } from './platform/node';
import { ensureBuiltinComponentsRegistered, markEngineComponentBaseline } from './ecs/component';
import { ensureBuiltinAiRegistrations } from './ai/builtins';
import type { ESEngineModule } from './wasm';

setPlatform(nodeAdapter);

// Registered up front so a scene never silently drops a component that lacks a typed const.
ensureBuiltinComponentsRegistered();
ensureBuiltinAiRegistrations();
markEngineComponentBaseline();

export * from './core';
import { installOptionalPlugins } from './runtime/optionalPlugins';

installOptionalPlugins();
export * from './runtime/webAppFactory';
export { nodeAdapter } from './platform/node';
export { createPrefabRootResolver, createStreamedWorldDetector } from './residency/cutWorld';
export { startSocketWorker, type SocketWorker, type SocketWorkerOptions, type WorkerSocketTransport } from './net/socketWorker';

/**
 * Load the engine wasm module from a directory holding the web build (esengine.js
 * and esengine.wasm), relative to the process cwd.
 *
 * @beta Pre-1.0: the node/headless entry is young; the loading shape may change.
 */
export async function loadEsengineModule(dir: string): Promise<ESEngineModule> {
    const { readFile } = await import('node:fs/promises');
    const { join, resolve } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const wasmBinary = await readFile(join(dir, 'esengine.wasm'));
    const glueUrl = pathToFileURL(resolve(join(dir, 'esengine.js'))).href;
    const factory = (await import(/* @vite-ignore */ glueUrl)).default;
    return await factory({ wasmBinary }) as ESEngineModule;
}
