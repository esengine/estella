// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Reads back the engine's own pixels on both backends, unaffected by display colour management.
 * WebGL reads the canvas at once; WebGPU copies at the end of a frame, so the caller passes `advance`.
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
 * Engine pixels from the canvas or the next swapchain frame. WebGL reads immediately, so draw first; a swapchain
 * capture waits for the draw `advance` provides. Null when unavailable.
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
