// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    VideoBindings.hpp
 * @brief   The MPEG-1 decoder's entry points, declared once for web and native.
 *
 * The engine decodes video itself (pl_mpeg) so a cooked `.esv` plays the same on
 * every platform. A native host reaches these through the QuickJS wrappers EHT
 * generates from this header. Bulk data crosses as an offset into the caller's
 * heap; nothing owns anything across the boundary.
 */
#pragma once

#include <cstdint>

extern "C" {

/**
 * The bytes are copied, so the caller keeps and frees its buffer: the two sides do
 * not share an allocator in a native app (the caller writes into the host arena).
 * Returns a handle >= 1, or 0.
 */
int es_video_open(uintptr_t dataPtr, uint32_t size);
/** Safe on a stale handle. */
void es_video_close(int handle);

uint32_t es_video_width(int handle);
uint32_t es_video_height(int handle);
double es_video_duration(int handle);
double es_video_framerate(int handle);
/** Playhead in seconds; wraps on loop and reads the duration once ended. */
double es_video_time(int handle);
/** With looping on, the stream rewinds seamlessly and never reports ended. */
void es_video_set_loop(int handle, int loop);
int es_video_has_ended(int handle);

/** Decodes every frame now due (MPEG-1 P/B frames cannot be skipped); returns 1 when a new frame is pending. */
int es_video_advance(int handle, double dt);
/**
 * Writes the pending frame as bottom-first RGBA rows, the orientation the engine's
 * flipY-off upload samples upright. `outSize` >= width*height*4.
 */
int es_video_frame_rgba(int handle, uintptr_t outPtr, uint32_t outSize);
/** Exact seek; decodes forward from the previous intra frame and leaves the target frame pending. */
int es_video_seek(int handle, double time);

}  // extern "C"
