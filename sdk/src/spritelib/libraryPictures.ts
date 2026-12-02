// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    libraryPictures.ts
 * @brief   What a sprite library's labels draw, held in memory: one answer for a SpriteResolver and for a clip's sheet.
 *
 * @details A library in use is resident. The first ask for any of its pictures reads the file and loads every texture it names, so a
 *          swap later is a lookup and never a hitch, and the pictures are held until the app quits or {@link releaseSpriteLibraries}.
 *          Until a library has loaded, an ask answers `undefined` ("not yet"); after it, a picture it has, or `null` for one it has not.
 */
import type { App } from '../app/app';
import { Assets } from '../asset/AssetPlugin';
import type { AssetLease } from '../asset/AssetLease';
import type { TextureResult } from '../asset/AssetLoader';
import { log } from '../util/logger';
import { parseSpriteLibrary, type SpriteLibraryData } from './spriteLibrary';

/** A label's picture, ready to draw. @experimental */
export interface LibraryPicture {
    texture: number;
    /** The rectangle of the texture, where the label is cut from a sheet; absent is the whole of it. */
    uvOffset?: { x: number; y: number };
    uvScale?: { x: number; y: number };
    /** The picture's own size in pixels: the texture's (as the file has it), or the rectangle of it a label cuts. What a frame that owns its size draws at. */
    width: number;
    height: number;
}

interface State {
    status: 'loading' | 'ready';
    data: SpriteLibraryData | null;
    pictures: Map<string, LibraryPicture>;
    leases: AssetLease<TextureResult>[];
    ready: Promise<void>;
}

const states = new WeakMap<App, Map<string, State>>();

const keyOf = (category: string, label: string): string => `${category}\u0000${label}`;

function load(app: App, ref: string): State {
    let byRef = states.get(app);
    if (!byRef) states.set(app, byRef = new Map());
    const known = byRef.get(ref);
    if (known) return known;
    const state: State = { status: 'loading', data: null, pictures: new Map(), leases: [], ready: Promise.resolve() };
    // A game's first frames can come before its assets do: that is "not yet", asked again later, and must not be remembered as "no".
    if (!app.hasResource(Assets)) return state;
    byRef.set(ref, state);
    const assets = app.getResource(Assets);
    state.ready = (async () => {
        try {
            state.data = parseSpriteLibrary(JSON.parse(await assets.fetchText(ref)));
        } catch (error) {
            log.warn('spriteLibrary', `sprite library ${ref} cannot be read: ${String(error)}`);
            return;
        }
        const textures = new Map<string, AssetLease<TextureResult> | null>();
        await Promise.all([...new Set(state.data.categories.flatMap(c => c.labels.map(l => l.texture)))].map(async texture => {
            try {
                const lease = await assets.acquireTexture(texture);
                // The app quit while this loaded: nothing is left to hold it.
                if (states.get(app)?.get(ref) !== state) { lease.release(); textures.set(texture, null); return; }
                state.leases.push(lease);
                textures.set(texture, lease);
            } catch (error) {
                log.warn('spriteLibrary', `the texture ${texture} of ${ref} cannot be loaded: ${String(error)}`);
                textures.set(texture, null);
            }
        }));
        for (const category of state.data.categories) {
            for (const label of category.labels) {
                const lease = textures.get(label.texture);
                if (!lease) continue;
                const { handle, width, height, fullWidth, fullHeight } = lease.value;
                const w = fullWidth ?? width, h = fullHeight ?? height;
                state.pictures.set(keyOf(category.name, label.name), {
                    texture: handle,
                    ...(label.uvOffset && label.uvScale ? { uvOffset: { ...label.uvOffset }, uvScale: { ...label.uvScale } } : {}),
                    width: label.uvScale ? w * label.uvScale.x : w,
                    height: label.uvScale ? h * label.uvScale.y : h,
                });
            }
        }
    })().finally(() => { state.status = 'ready'; });
    return state;
}

/**
 * The picture a library names for a category and a label: the picture, `null` when the library has none (or could not be read), and
 * `undefined` while it is still loading, when the next frame asks again. The first ask starts the load.
 * @experimental
 */
export function spriteLibraryPicture(app: App, ref: string, category: string, label: string): LibraryPicture | null | undefined {
    const state = load(app, ref);
    if (state.status === 'loading') return undefined;
    return state.pictures.get(keyOf(category, label)) ?? null;
}

/** Load a sprite library by reference, once: its file, and every texture it names. Resolves null for a file that is no library. @experimental */
export async function loadSpriteLibrary(app: App, ref: string): Promise<SpriteLibraryData | null> {
    const state = load(app, ref);
    await state.ready;
    return state.data;
}

/**
 * Forget a library, so the next ask reads its file again: what an editor does when the file was edited. Any spelling of the reference
 * that was asked with (a path, `@uuid:…`) names it; each is let go of, with the textures it holds.
 * @experimental
 */
export function releaseSpriteLibrary(app: App, ...refs: string[]): void {
    const byRef = states.get(app);
    if (!byRef) return;
    for (const ref of refs) {
        const state = byRef.get(ref);
        if (!state) continue;
        byRef.delete(ref);
        for (const lease of state.leases.splice(0)) lease.release();
    }
}

/** Let go of every library the app holds, and the textures they name. @experimental */
export function releaseSpriteLibraries(app: App): void {
    const byRef = states.get(app);
    if (!byRef) return;
    states.delete(app);
    for (const state of byRef.values()) for (const lease of state.leases.splice(0)) lease.release();
}
