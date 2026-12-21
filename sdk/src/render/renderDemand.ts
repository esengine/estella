// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  renderDemand.ts
 * @brief Render-on-demand: draw only frames that can look different.
 * @details A frame draws on request or hold, input, resize, a view change, a write to any engine component, texture, mesh or
 *          material, a shader on screen that reads the clock, and pending shaders and bakes, then for `tailFrames` more.
 */
import type { InputState } from '../input/input';
import type { CppRegistry } from '../wasm';
import { flushEngineStamps } from '../ecs/engineStamps';
import { getResourceManager } from '../wasm/resourceManager';

/**
 * What the engine held when the frame on screen was drawn. Taken after the draw, so what drawing itself writes (a render target, a
 * lazily filled field) is not a reason to draw again; whatever is written later is, whoever wrote it.
 */
export class DrawnContent {
    private registry_: CppRegistry | null = null;
    private tick_ = 0;
    private resources_ = 0;
    private clockReads_ = 0;
    private moves_ = false;
    private elapsed_ = 0;

    /** Before the frame is drawn: what it draws from the clock is counted from here. */
    begin(): void {
        this.clockReads_ = getResourceManager()?.getClockReads?.() ?? 0;
    }

    /** After it is, with the seconds it was drawn at. */
    take(registry: CppRegistry, elapsed: number): void {
        this.moves_ = (getResourceManager()?.getClockReads?.() ?? 0) !== this.clockReads_;
        this.elapsed_ = elapsed;
        flushEngineStamps(registry);
        this.registry_ = registry;
        this.tick_ = registry.beginChangeRead?.() ?? 0;
        this.resources_ = getResourceManager()?.getContentRevision?.() ?? 0;
    }

    /** Whether a component, texture or mesh was written since the last take, or what it drew moves by a clock that has moved. */
    changed(registry: CppRegistry, elapsed: number): boolean {
        if (registry !== this.registry_) return true;
        if (this.moves_ && elapsed !== this.elapsed_) return true;
        flushEngineStamps(registry);
        return registry.anyChangedSince?.(this.tick_) === true
            || (getResourceManager()?.getContentRevision?.() ?? 0) !== this.resources_;
    }
}

/** @experimental */
export interface RenderOnDemandOptions {
    /** Frames still drawn after the last reason to draw. Default 30: a half second, enough for an exposure or a fade to settle. */
    tailFrames?: number;
}

/** What one frame is asked about. */
export interface RenderDemandProbe {
    width: number;
    height: number;
    /** The world's structural version (entities and components added or removed). */
    worldVersion: number;
    /** The frame on screen is out of date: something in it was written, or moves by the clock (see DrawnContent). */
    contentChanged?: boolean;
    /** Shaders still compiling in the background. */
    pendingShaders: number;
    /** Material bakes waiting for the renderer to run them. */
    materialBaking?: boolean;
    /** A scene producer is still preparing renderable data. */
    scenePreparing?: boolean;
    input: InputState | null;
}

/** Everything about the player's hands that can show in a picture, folded into one number that changes when any of it does. */
export function inputSignature(input: InputState): number {
    let h = 17;
    const mix = (v: number): void => { h = (Math.imul(h, 31) + (v | 0) + ((v * 1024) | 0)) | 0; };
    mix(input.mouseX); mix(input.mouseY);
    mix(input.scrollDeltaX); mix(input.scrollDeltaY);
    mix(input.keysDown.size); mix(input.keysPressed.size); mix(input.keysReleased.size);
    mix(input.mouseButtons.size); mix(input.mouseButtonsPressed.size); mix(input.mouseButtonsReleased.size);
    mix(input.touches.size); mix(input.touchesStarted.size); mix(input.touchesEnded.size);
    for (const touch of input.touches.values()) { mix(touch.x); mix(touch.y); }
    return h;
}

/** @experimental */
export class RenderDemand {
    private enabled_ = false;
    private tailFrames_ = 30;
    private remaining_ = 0;
    private requested_ = false;
    private holds_ = 0;
    private lastWidth_ = -1;
    private lastHeight_ = -1;
    private lastWorldVersion_ = -1;
    private lastInput_ = 0;
    private drawn_ = 0;
    private skipped_ = 0;

    get enabled(): boolean { return this.enabled_; }
    /** Frames drawn and frames left out since this was turned on. */
    get stats(): { drawn: number; skipped: number } { return { drawn: this.drawn_, skipped: this.skipped_ }; }

    enable(options: RenderOnDemandOptions = {}): void {
        this.enabled_ = true;
        this.tailFrames_ = Math.max(1, Math.floor(options.tailFrames ?? 30));
        this.remaining_ = this.tailFrames_;
        this.drawn_ = this.skipped_ = 0;
    }

    disable(): void {
        this.enabled_ = false;
    }

    /** Draw the next frame (and the tail after it): something changed that the engine could not see. */
    request(): void {
        this.requested_ = true;
    }

    /**
     * Draw every frame until the returned function is called: for what moves on its own (a tween, a video, an animation). Holds add up, so two
     * owners do not release each other's.
     */
    hold(): () => void {
        ++this.holds_;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.holds_ = Math.max(0, this.holds_ - 1);
            this.requested_ = true;
        };
    }

    /** Asked once per frame, by the frame that would draw. False leaves the frame out; the screen keeps the last picture. */
    shouldRender(probe: RenderDemandProbe): boolean {
        if (!this.enabled_) return true;
        let reason = this.requested_ || this.holds_ > 0 || probe.contentChanged === true || probe.pendingShaders > 0 || probe.materialBaking === true
            || probe.scenePreparing === true;
        this.requested_ = false;
        if (probe.width !== this.lastWidth_ || probe.height !== this.lastHeight_) reason = true;
        if (probe.worldVersion !== this.lastWorldVersion_) reason = true;
        if (probe.input) {
            // A held key, button or finger is a player steering something the engine cannot see move: it draws for as long as it is down.
            if (probe.input.keysDown.size > 0 || probe.input.mouseButtons.size > 0 || probe.input.touches.size > 0) reason = true;
            const signature = inputSignature(probe.input);
            if (signature !== this.lastInput_) reason = true;
            this.lastInput_ = signature;
        }
        this.lastWidth_ = probe.width;
        this.lastHeight_ = probe.height;
        this.lastWorldVersion_ = probe.worldVersion;
        if (reason) this.remaining_ = this.tailFrames_;
        else if (this.remaining_ > 0) --this.remaining_;
        else {
            ++this.skipped_;
            return false;
        }
        ++this.drawn_;
        return true;
    }
}
