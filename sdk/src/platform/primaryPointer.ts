// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    primaryPointer.ts
 * @brief   The primary-pointer synthesis every touch host shares. The first
 *          active touch drives pointer 0 (down / move / up); a concurrent second
 *          touch is still forwarded as a raw touch but does not move the pointer.
 *          The primary touch's end releases the pointer and a cancellation
 *          ends it without a click. Adapters (web / native /
 *          mini-game) feed it already-extracted `(id, x, y)`; the state machine
 *          lives here once instead of being copied per adapter.
 */
import type { InputEventCallbacks } from './types';

export interface PrimaryPointer {
    start(id: number, x: number, y: number): void;
    move(id: number, x: number, y: number): void;
    end(id: number, x?: number, y?: number): void;
    cancel(id: number): void;
    cancelAll(retire?: boolean): void;
}

export function cancelPointer(callbacks: InputEventCallbacks, button: number): void {
    if (callbacks.onPointerCancel) callbacks.onPointerCancel(button);
    else callbacks.onPointerUp(button);
}

export function createPrimaryPointer(callbacks: InputEventCallbacks): PrimaryPointer {
    const contacts = new Map<number, symbol>();
    let primary: symbol | undefined;
    let cancelling = false;
    let retired = false;

    const releasePrimary = () => {
        primary = undefined;
        cancelPointer(callbacks, 0);
    };
    const cancel = (id: number) => {
        const contact = contacts.get(id);
        if (contact === undefined) return;
        contacts.delete(id);
        callbacks.onTouchCancel?.(id, contact === primary);
        if (contact === primary) releasePrimary();
    };

    return {
        start(id, x, y) {
            if (retired || cancelling || contacts.has(id)) return;
            // Raw callbacks can cancel, rebind, or reuse the same identifier.
            const contact = Symbol();
            contacts.set(id, contact);
            callbacks.onTouchStart?.(id, x, y);
            if (primary === undefined && contacts.get(id) === contact) {
                primary = contact;
                callbacks.onPointerDown(0, x, y);
            }
        },
        move(id, x, y) {
            const contact = contacts.get(id);
            if (contact === undefined) return;
            callbacks.onTouchMove?.(id, x, y);
            if (contact === primary && contacts.get(id) === contact) callbacks.onPointerMove(x, y);
        },
        end(id, x, y) {
            const contact = contacts.get(id);
            if (contact === undefined) return;
            contacts.delete(id);
            const positioned = x !== undefined && y !== undefined;
            if (positioned) callbacks.onTouchEnd?.(id, x, y);
            else callbacks.onTouchEnd?.(id);
            if (contact === primary) {
                primary = undefined;
                if (positioned) callbacks.onPointerUp(0, x, y);
                else callbacks.onPointerUp(0);
            }
        },
        cancel,
        cancelAll(retire = false) {
            if (retire) retired = true;
            if (cancelling) return;
            cancelling = true;
            try {
                for (const id of contacts.keys()) cancel(id);
                // A raw end callback may have removed the primary contact
                // while its synthesized pointer is still held.
                if (primary !== undefined) releasePrimary();
            } finally {
                cancelling = false;
            }
        },
    };
}
