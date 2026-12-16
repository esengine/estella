// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    textureSource.ts
 * @brief   A texture's content as a source of kept state (derivedState.ts): its revision moves whenever the texture is written.
 */
import { defineSource, readSource, type Source } from './derivedState';
import { getResourceManager } from '../wasm/resourceManager';

const sources = new Map<number, Source>();

/** The texture `handle` as a source: what was baked from it is stale once it is written again. */
export function textureSource(handle: number): Source {
    let source = sources.get(handle);
    if (!source) {
        source = defineSource(`texture ${handle}`, () => getResourceManager()?.getTextureRevision?.(handle) ?? 0);
        sources.set(handle, source);
    }
    return source;
}

/** Reads texture `handle` into the state being made and returns its revision now, for a key that folds it in. 0 for no texture. */
export function textureRevision(handle: number): number {
    if (!handle) return 0;
    const source = textureSource(handle);
    readSource(source);
    return source.revision();
}
