// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    deviceSource.ts
 * @brief   The GPU device as a source of kept state (derivedState.ts), apart from the renderer so a cache needs only this.
 */
import { defineSource, Stamp } from './derivedState';

let readGeneration: () => number = () => 0;

/** @internal The renderer says where the device generation is read from (renderer.ts, when it is given an engine). */
export function setDeviceGenerationReader(read: () => number): void {
    readGeneration = read;
}

/**
 * The GPU device as a source of kept state: what was drawn into a target or made on the GPU is gone once the device is lost and
 * rebuilt. Creating a render target reads it.
 */
export const DeviceSource = defineSource('GPU device', () => readGeneration());

/** A {@link Stamp} taken on the device now: current until the device is rebuilt. For work started on it, or a refusal it gave. */
export function deviceStamp(): Stamp {
    const stamp = new Stamp();
    stamp.takeSources(DeviceSource);
    return stamp;
}
