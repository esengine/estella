// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Asking the engine what it drew.
 *
 *        One answer for both backends, from the side that holds the pixels — a
 *        host that reads the page instead gets the DISPLAY's answer, colour
 *        managed on a wide-gamut machine, so a frame painting rgb(0,255,0) reads
 *        back as rgb(58,254,32) with nothing rendered wrong.
 *
 *        GL reads what is on the canvas now, at once. WebGPU books the copy for the
 *        end of its own frame, so the caller has to let a frame happen: that is what
 *        `advance` is for, and it is the whole difference between the backends. A
 *        render target's read ({@link captureTargetPixels}) lands later on both.
 */
import { awaitReadback, READBACK_READY } from './readback';
import { withScratch } from '../wasm/wasmScratch';
import type { ESEngineModule } from '../wasm';
import type { EngineApi } from '../ecs/bridge/engineApi';
import type { NativeHeap } from '../ecs/bridge/nativeHeap';

/** Pixels as every capture consumer expects them: RGBA, rows bottom-up. */
export interface FramePixels {
    rgba: Uint8Array;
    width: number;
    height: number;
}

type CaptureModule = ESEngineModule & {
    renderer_captureFrame?(w: number, h: number): number;
    renderer_pollFrameCapture?(handle: number): number;
    renderer_takeFrameCapture?(handle: number, dest: number, destSize: number): boolean;
};

type PixelHeap = Pick<NativeHeap, '_malloc' | '_free' | 'HEAPU8'>;
type PixelPoll = Pick<EngineApi, 'renderer_pollFrameCapture'>;
type TargetReadback = PixelPoll & Pick<EngineApi, 'renderer_captureTarget' | 'renderer_takeTargetCapture'>;
type TargetPixelSource = TargetReadback & Partial<PixelHeap>;

/** Whether this build can return its own pixels — an older wasm cannot. */
export function canCaptureFramePixels(module: ESEngineModule): boolean {
    const m = module as CaptureModule;
    return typeof m.renderer_captureFrame === 'function'
        && typeof m.renderer_pollFrameCapture === 'function'
        && typeof m.renderer_takeFrameCapture === 'function';
}

/**
 * Engine pixels from the WebGL canvas or the next completed swapchain frame.
 *
 * The request is issued before `advance` runs. For a WebGL canvas the request
 * reads immediately, so draw the desired frame before calling this function.
 * A swapchain capture waits for the next draw, which `advance` can provide.
 * Returns null when readback is unavailable, refused, or does not complete.
 *
 * @beta
 */
export async function captureFramePixels(
    module: ESEngineModule,
    width: number,
    height: number,
    advance?: () => void | Promise<void>,
): Promise<FramePixels | null> {
    const m = module as CaptureModule;
    if (!canCaptureFramePixels(module) || width <= 0 || height <= 0) return null;

    const handle = m.renderer_captureFrame!(width, height);
    if (!handle) return null;

    if (advance) await advance();
    return landPixels(m, handle, width, height, m.renderer_takeFrameCapture!);
}

/** Whether this build can read a render target back — an older wasm cannot. */
export function canCaptureTargetPixels(source: TargetPixelSource | null): source is Required<TargetReadback> & PixelHeap {
    return typeof source?.renderer_captureTarget === 'function'
        && typeof source.renderer_pollFrameCapture === 'function'
        && typeof source.renderer_takeTargetCapture === 'function'
        && typeof source._malloc === 'function'
        && typeof source._free === 'function'
        && source.HEAPU8 !== undefined;
}

/**
 * What a render target holds, read from the engine once the GPU has drawn it (rows bottom-up, as a frame).
 *
 * The draw happened before this is called; nothing here waits for it on the page's thread. Null when the build cannot
 * capture a target, the target is gone, or the readback never lands.
 *
 * @beta
 */
export async function captureTargetPixels(
    source: TargetPixelSource,
    target: number,
    width: number,
    height: number,
): Promise<FramePixels | null> {
    if (!canCaptureTargetPixels(source) || width <= 0 || height <= 0) return null;

    const handle = source.renderer_captureTarget(target, width, height);
    if (!handle) return null;
    return landPixels(source, handle, width, height, source.renderer_takeTargetCapture);
}

/** Waits for a booked readback and copies it out of the engine. */
async function landPixels(
    m: PixelPoll & PixelHeap, handle: number, width: number, height: number,
    take: (handle: number, dest: number, destSize: number) => boolean,
): Promise<FramePixels | null> {
    if (await awaitReadback(() => m.renderer_pollFrameCapture!(handle)) !== READBACK_READY) return null;
    const size = width * height * 4;
    const rgba = new Uint8Array(size);
    const ok = withScratch(m, (alloc) => {
        const ptr = alloc(size);
        if (!ptr) return false;
        if (!take(handle, ptr, size)) return false;
        rgba.set(m.HEAPU8.subarray(ptr, ptr + size));
        return true;
    });
    return ok ? { rgba, width, height } : null;
}
