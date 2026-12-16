// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    pageDevice.ts
 * @brief   When a ground's pages have to be made again because of the device they were made on.
 */

import type { Stamp } from '../render/derivedState';
import { deviceStamp } from '../render/deviceSource';

/** The device a ground's pages were made on, and whether it was whole then. */
export interface PageDevice {
    atlasMadeOn?: Stamp;
    atlasWhole?: boolean;
}

/** A failed draw preparation, retried on another device or at another atlas size. */
export interface PageDrawFailure {
    on: Stamp;
    size: number;
    reason: string;
}

/** A failure taken on the device now. */
export function pageDrawFailure(size: number, error: unknown): PageDrawFailure {
    return { on: deviceStamp(), size, reason: error instanceof Error ? error.message : String(error) };
}

export function currentPageDrawFailure(failure: PageDrawFailure | undefined, size: number): string | undefined {
    return failure && failure.on.current() && failure.size === size ? failure.reason : undefined;
}

/**
 * Whether the pages are to be forgotten and made again: on a rebuilt device (its render targets come back blank), and once more when
 * that device is whole. A device after a loss is drawn on while the content it is owed comes back, so a page made in between is made
 * from sources not yet back: the field the GPU bakes heights and paint from is blank until it is sent again, and such a page is a flat,
 * unpainted ground that nothing would make again. Notes the device on `pages` when it answers yes.
 */
export function pagesOutlivedDevice(pages: PageDevice, whole: boolean): boolean {
    if (pages.atlasMadeOn?.current() && (pages.atlasWhole || !whole)) return false;
    pages.atlasMadeOn = deviceStamp();
    pages.atlasWhole = whole;
    return true;
}
