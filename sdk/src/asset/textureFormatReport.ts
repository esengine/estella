// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  textureFormatReport.ts
 * @brief What this realm's textures became on the GPU, including fallbacks to RGBA.
 * @details `deviceProbed` false means the device has not been asked, not that it supports no format.
 */
import type { CompressedTextureFormat, TextureUploadDecision } from './compressed';

export interface TextureFormatRecord extends TextureUploadDecision {
    /** The residency key the texture was loaded under. */
    readonly path: string;
}

export interface TextureFormatReport {
    /** Compressed formats this device samples, best first. */
    readonly deviceFormats: readonly CompressedTextureFormat[];
    /** Whether anything was in a position to answer the question. */
    readonly deviceProbed: boolean;
    readonly textures: readonly TextureFormatRecord[];
    /** Compressed payloads that stayed compressed. */
    readonly compressed: number;
    /** Compressed payloads decoded to RGBA — the ones that cost 4x their VRAM. */
    readonly decoded: number;
}

/**
 * The per-realm ledger. One record per residency key: a texture revived from the
 * pool under the same key made the same decision, and a second row would count
 * one texture's memory twice.
 */
export class TextureFormatLog {
    private readonly rows_ = new Map<string, TextureFormatRecord>();

    record(key: string, decision: TextureUploadDecision, path = key): void {
        this.rows_.set(key, { path, ...decision });
    }

    report(deviceFormats: readonly CompressedTextureFormat[], deviceProbed: boolean): TextureFormatReport {
        const textures = [...this.rows_.values()];
        let compressed = 0;
        let decoded = 0;
        for (const r of textures) {
            if (r.payload !== 'ktx2') continue;
            if (r.reason === 'compressed') compressed++;
            else decoded++;
        }
        return { deviceFormats, deviceProbed, textures, compressed, decoded };
    }

    clear(): void {
        this.rows_.clear();
    }
}

/**
 * The record for one asset path, whichever flip orientation it loaded under.
 *
 * Rows are keyed by residency key (path + flip), so a caller holding a plain
 * asset path cannot look one up — and a caller that reconstructed the key would
 * own a copy of a shape that is not its to know.
 */
export function textureFormatOf(
    report: TextureFormatReport | null, path: string,
): TextureFormatRecord | null {
    return report?.textures.find((t) => t.path.startsWith(`${path}:`)) ?? null;
}
