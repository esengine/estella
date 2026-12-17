// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    embeddedHost.ts
 * @brief   The single-file (playable-ad) transport: side modules are inlined by
 *          the exporter, so nothing is fetched.
 *
 * The exporter picks modules from a scene scan, so a missing one is an export
 * bug. Bytes arrive decoded: the HTML encoding is the host page's business.
 */
import { createSideModuleHost, instantiateFromGlueText, type SideModuleHost } from './host';
import type { SideModuleId } from './registry';

export interface EmbeddedSideModuleEntry {
    glue: string;
    wasm: Uint8Array;
}

/** Inlined by the playable exporter as a window global, keyed by {@link SideModuleId}. */
export type EmbeddedSideModuleRegistry = Partial<Record<SideModuleId, EmbeddedSideModuleEntry>>;

export function createEmbeddedSideModuleHost(registry: EmbeddedSideModuleRegistry): SideModuleHost {
    return createSideModuleHost(async (descriptor, id) => {
        const entry = registry[id];
        if (!entry) throw new Error(`side module "${id}" (${descriptor.file}) not embedded in this playable`);
        return instantiateFromGlueText(entry.glue, entry.wasm.buffer as ArrayBuffer, descriptor);
    }, { requiresWebAssembly: true });
}
