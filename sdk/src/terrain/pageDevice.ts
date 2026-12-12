// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    pageDevice.ts
 * @brief   When a ground's pages have to be made again because of the device they were made on.
 */

/** The device a ground's pages were made on: its generation, and whether it was whole then. */
export interface PageDevice {
    atlasGeneration: number;
    atlasWhole?: boolean;
}

/** A failed draw preparation can be retried once its allocation conditions change. */
export interface PageDrawFailure {
    generation: number;
    size: number;
    reason: string;
}

export function currentPageDrawFailure(failure: PageDrawFailure | undefined, generation: number, size: number): string | undefined {
    return failure && failure.generation === generation && failure.size === size ? failure.reason : undefined;
}

/**
 * Whether the pages are to be forgotten and made again: on a rebuilt device (its render targets come back blank), and once more when
 * that device is whole. A device after a loss is drawn on while the content it is owed comes back, so a page made in between is made
 * from sources not yet back: the field the GPU bakes heights and paint from is blank until it is sent again, and such a page is a flat,
 * unpainted ground that nothing would make again. Notes the device on `pages` when it answers yes.
 */
export function pagesOutlivedDevice(pages: PageDevice, generation: number, whole: boolean): boolean {
    if (pages.atlasGeneration === generation && (pages.atlasWhole || !whole)) return false;
    pages.atlasGeneration = generation;
    pages.atlasWhole = whole;
    return true;
}
