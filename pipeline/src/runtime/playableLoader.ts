// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    playableLoader.ts
 * @brief   Inflates the deflated game bundle (`__GAME_BUNDLE__`) and runs it.
 *
 * Deflating the page's largest span matters under a 5 MB cap. It runs as a blob script like the engine module, so no eval
 * and nothing new for the page to allow.
 */
import { inflateRaw } from './inflate';

interface PackedBytes { z: string; n: number }
declare const __GAME_BUNDLE__: PackedBytes;

const packed = atob(__GAME_BUNDLE__.z);
const bytes = new Uint8Array(packed.length);
for (let i = 0; i < packed.length; i++) bytes[i] = packed.charCodeAt(i);

const script = document.createElement('script');
script.src = URL.createObjectURL(new Blob(
  [new TextDecoder().decode(inflateRaw(bytes, __GAME_BUNDLE__.n))],
  { type: 'text/javascript' },
));
document.body.appendChild(script);
