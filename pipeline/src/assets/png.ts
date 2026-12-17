// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    png.ts
 * @brief   Raw pixels to PNG bytes, for the imports that compute an image.
 */
import { PNG } from 'pngjs';

/** Row 0 is the top. */
export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
    const png = new PNG({ width, height });
    png.data = Buffer.from(rgba);
    return new Uint8Array(PNG.sync.write(png));
}
