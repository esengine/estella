// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cacheEntryName.ts
 * @brief   The file name a content cache key is stored under.
 */
import { contentHashHex } from '../asset/contentHash';
import { encodeUtf8 } from '../util/utf8';

/** The key's XXH64 as 16 hex digits: a url is no valid file name, and the native host
 *  refuses names outside `[A-Za-z0-9._-]`. */
export function cacheEntryName(key: string): string {
    return contentHashHex(encodeUtf8(key));
}
