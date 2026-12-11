// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Visit the texture slots shared by the terrain-layer loader, dependency scan and cook. */
export function mapTerrainLayerTextureRefs(document: unknown, map: (ref: string) => string): void {
    if (!document || typeof document !== 'object') return;
    const layer = document as Record<string, unknown>;
    for (const field of ['albedo', 'normal', 'mask']) {
        const ref = layer[field];
        if (typeof ref === 'string' && ref) layer[field] = map(ref);
    }
}
