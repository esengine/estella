// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    readback.ts
 * @brief   Polling loop for the engine's async GPU readback seam.
 *
 * The engine exposes readbacks as a poll contract (0 = pending, 1 = ready,
 * 2 = none/failed). Neither backend waits for the GPU when asked: WebGL2 reads
 * into a buffer behind a fence that passes once the frame is drawn, and WebGPU
 * maps a staging buffer — both answer on a later event-loop turn, so the loop
 * below yields a macrotask between polls. (A native GL host reads at once and
 * reports 1 on the first poll.) One awaited loop serves every backend.
 */

/** Poll result: the readback landed and the engine buffers serve the pixels. */
export const READBACK_READY = 1;
/** Poll result: no readback in flight, or it failed. */
export const READBACK_FAILED = 2;

/** RGBA dimensions and their byte count are represented as u32 by the core. */
export function isRgbaImageSize(width: number, height: number): boolean {
    return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
        && width * height * 4 <= 0xffff_ffff;
}

/** Copy a bottom-up RGBA readback to an upright image owned by its caller. */
export function imageFromRgbaReadback(pixels: Uint8Array, width: number, height: number): ImageData | null {
    if (!isRgbaImageSize(width, height) || pixels.byteLength !== width * height * 4) return null;
    const rowBytes = width * 4;
    const flipped = new Uint8ClampedArray(pixels.byteLength);
    for (let y = 0; y < height; y++) {
        flipped.set(pixels.subarray(y * rowBytes, (y + 1) * rowBytes), (height - 1 - y) * rowBytes);
    }
    // Mini-game hosts do not expose the browser constructor.
    return typeof ImageData === 'function'
        ? new ImageData(flipped, width, height)
        : { width, height, data: flipped, colorSpace: 'srgb' } as ImageData;
}

/** Read a core-owned buffer through the current heap view. Zero is the null pointer. */
export function imageFromHeapReadback(
    heap: Uint8Array, ptr: number, size: number, width: number, height: number,
): ImageData | null {
    if (!Number.isSafeInteger(ptr) || ptr <= 0 || !Number.isSafeInteger(size) || size <= 0
        || size > heap.byteLength - ptr) return null;
    return imageFromRgbaReadback(heap.subarray(ptr, ptr + size), width, height);
}

/**
 * Awaits an engine readback poll until it reports ready (1) or failed (2),
 * yielding a macrotask between pending polls. Returns the terminal status.
 *
 * @param timeoutMs A backstop for a queue that never drains (a lost device fails the poll itself). A WebGL2 read
 *   waits behind every frame queued before it, as a blocking glReadPixels did: on a CPU rasterizer that passed 15 s.
 */
export async function awaitReadback(
    poll: () => number,
    timeoutMs = 120_000,
): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const status = poll();
        if (status !== 0) return status;
        if (Date.now() >= deadline) return READBACK_FAILED;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
}
