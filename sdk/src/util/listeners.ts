// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    listeners.ts
 * @brief   Host event listeners, counted — because nothing else can count them.
 *
 * A target cannot list its listeners, so a leaked one per Play/Stop is invisible.
 * The resource census reads this count: drift across Play/Stop is the leak.
 */

type Target = {
    addEventListener(type: string, handler: (ev: never) => void, options?: unknown): void;
    removeEventListener(type: string, handler: (ev: never) => void, options?: unknown): void;
};

let live = 0;

/** Host listeners attached through {@link addTrackedListener} and not yet removed. */
export function liveDomListeners(): number {
    return live;
}

/**
 * Returns an idempotent detach; call it instead of `removeEventListener` so the
 * count stays honest.
 */
export function addTrackedListener<E>(
    target: Target,
    type: string,
    handler: (ev: E) => void,
    options?: AddEventListenerOptions | boolean,
): () => void {
    target.addEventListener(type, handler as (ev: never) => void, options);
    live++;
    let detached = false;
    return () => {
        if (detached) return;
        detached = true;
        live--;
        target.removeEventListener(type, handler as (ev: never) => void, options);
    };
}
