// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    inputRouter.ts
 * @brief   Chain-of-responsibility input routing (editor → UI → game)
 *
 * The game tier is the InputState resource itself: it sees only events no handler consumed. Consumed releases
 * clear held gameplay state without release edges. Per-event consumption (rather than an editor-is-active flag)
 * lets a marquee drag claim pointer moves while the wheel still reaches the viewport camera.
 */

// =============================================================================
// Types
// =============================================================================

export interface Modifiers {
    readonly shift: boolean;
    readonly ctrl: boolean;
    readonly alt: boolean;
    readonly meta: boolean;
}

const NO_MODS: Modifiers = Object.freeze({ shift: false, ctrl: false, alt: false, meta: false });

/** Return `true` to consume an event (stops later tiers and InputState); anything else falls through. */
export interface InputHandler {
    onKeyDown?(code: string, mods: Modifiers): boolean | void;
    onKeyUp?(code: string, mods: Modifiers): boolean | void;
    onPointerMove?(x: number, y: number, mods: Modifiers): boolean | void;
    onPointerDown?(button: number, x: number, y: number, mods: Modifiers): boolean | void;
    onPointerUp?(button: number, mods: Modifiers): boolean | void;
    onWheel?(deltaX: number, deltaY: number, mods: Modifiers): boolean | void;
    onTouchStart?(id: number, x: number, y: number): boolean | void;
    onTouchMove?(id: number, x: number, y: number): boolean | void;
    onTouchEnd?(id: number): boolean | void;
    onTouchCancel?(id: number): boolean | void;
}

// =============================================================================
// Router
// =============================================================================

export class InputRouter {
    private editorHandler_: InputHandler | null = null;
    private uiHandler_: InputHandler | null = null;
    private mods_: Modifiers = NO_MODS;

    /** Returns an unregister thunk. */
    setEditorHandler(handler: InputHandler | null): () => void {
        this.editorHandler_ = handler;
        return () => {
            if (this.editorHandler_ === handler) this.editorHandler_ = null;
        };
    }

    /** Returns an unregister thunk. */
    setUIHandler(handler: InputHandler | null): () => void {
        this.uiHandler_ = handler;
        return () => {
            if (this.uiHandler_ === handler) this.uiHandler_ = null;
        };
    }

    get currentMods(): Modifiers {
        return this.mods_;
    }

    /** Clear cancelled key chords without delivering input to handlers. */
    resetModifiers(): void { this.mods_ = NO_MODS; }

    dispatchKeyDown(code: string): boolean {
        this.updateModsFromKey(code, true);
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onKeyDown), this.editorHandler_, code, this.mods_) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onKeyDown), this.uiHandler_, code, this.mods_)
        );
    }

    dispatchKeyUp(code: string): boolean {
        const consumed =
            invokeBool(asHandlerFn(this.editorHandler_?.onKeyUp), this.editorHandler_, code, this.mods_) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onKeyUp), this.uiHandler_, code, this.mods_);
        // After dispatch, so handlers see the modifier still held on its own key-up, as DOM keyup events do.
        this.updateModsFromKey(code, false);
        return consumed;
    }

    dispatchPointerMove(x: number, y: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onPointerMove), this.editorHandler_, x, y, this.mods_) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onPointerMove), this.uiHandler_, x, y, this.mods_)
        );
    }

    dispatchPointerDown(button: number, x: number, y: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onPointerDown), this.editorHandler_, button, x, y, this.mods_) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onPointerDown), this.uiHandler_, button, x, y, this.mods_)
        );
    }

    dispatchPointerUp(button: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onPointerUp), this.editorHandler_, button, this.mods_) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onPointerUp), this.uiHandler_, button, this.mods_)
        );
    }

    dispatchWheel(deltaX: number, deltaY: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onWheel), this.editorHandler_, deltaX, deltaY, this.mods_) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onWheel), this.uiHandler_, deltaX, deltaY, this.mods_)
        );
    }

    dispatchTouchStart(id: number, x: number, y: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onTouchStart), this.editorHandler_, id, x, y) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onTouchStart), this.uiHandler_, id, x, y)
        );
    }

    dispatchTouchMove(id: number, x: number, y: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onTouchMove), this.editorHandler_, id, x, y) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onTouchMove), this.uiHandler_, id, x, y)
        );
    }

    dispatchTouchEnd(id: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onTouchEnd), this.editorHandler_, id) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onTouchEnd), this.uiHandler_, id)
        );
    }

    dispatchTouchCancel(id: number): boolean {
        return (
            invokeBool(asHandlerFn(this.editorHandler_?.onTouchCancel), this.editorHandler_, id) ||
            invokeBool(asHandlerFn(this.uiHandler_?.onTouchCancel), this.uiHandler_, id)
        );
    }

    private updateModsFromKey(code: string, pressed: boolean): void {
        let { shift, ctrl, alt, meta } = this.mods_;
        if (code === 'ShiftLeft' || code === 'ShiftRight') shift = pressed;
        else if (code === 'ControlLeft' || code === 'ControlRight') ctrl = pressed;
        else if (code === 'AltLeft' || code === 'AltRight') alt = pressed;
        else if (code === 'MetaLeft' || code === 'MetaRight' || code === 'OSLeft' || code === 'OSRight')
            meta = pressed;
        else return;
        this.mods_ = { shift, ctrl, alt, meta };
    }
}

// Editors attach their handler once at startup regardless of how many Apps exist.
export const inputRouter = new InputRouter();

// =============================================================================
// Helpers
// =============================================================================

// A handler that throws counts as not consuming: a broken handler must not stop dispatch.
function invokeBool(
    fn: ((...args: unknown[]) => boolean | void) | undefined,
    thisArg: unknown,
    ...args: unknown[]
): boolean {
    if (typeof fn !== 'function') return false;
    try {
        return fn.apply(thisArg, args) === true;
    } catch {
        return false;
    }
}

// Safe: each call site passes exactly the method's own parameters.
type HandlerFn = ((...args: unknown[]) => boolean | void) | undefined;
function asHandlerFn(fn: unknown): HandlerFn {
    return fn as HandlerFn;
}
