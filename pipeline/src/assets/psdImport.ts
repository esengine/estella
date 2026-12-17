// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    psdImport.ts
 * @brief   Turns a `.psd` (parsed by ag-psd) into one PNG per layer and a prefab that reassembles them.
 */
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { bindPsdLayers, type PsdLayerContext, type PsdLayerHistory } from './psdLayerIdentity';
import { readPsd, initializeCanvas } from 'ag-psd';
import {
    PREFAB_FORMAT_VERSION,
    type PrefabData, type PrefabEntityData, type PrefabComponentData,
} from 'esengine';

/**
 * With `useImageData` ag-psd only needs an allocator, not a canvas library.
 * `createCanvas` throws rather than stubs, so a path that truly wants one is loud.
 */
initializeCanvas(
    () => { throw new Error('the PSD import decodes to image data and has no canvas'); },
    (width: number, height: number) => ({
        data: new Uint8ClampedArray(Math.max(0, width) * Math.max(0, height) * 4),
        width, height,
    }) as unknown as ImageData,
);

export interface PsdLayerImage {
    /** `<stem>_<layer>` plus `.png`, unique within the import. */
    file: string;
    bytes: Uint8Array;
}

export interface PsdImportResult {
    /** Every layer image to write, bottom of the stack first. */
    images: PsdLayerImage[];
    prefab: PrefabData;
    /** What the document says that the products cannot carry. Never dropped. */
    warnings: string[];
    /** Authoring identities written only to the prefab sidecar. */
    history: PsdLayerHistory;
}

function entity(id: string, name: string, parent: string | null,
                components: PrefabComponentData[], visible: boolean): PrefabEntityData {
    return { prefabEntityId: id, name, parent, children: [], visible, components };
}

/**
 * `stem` names the products and the prefab. `refPrefix` resolves a texture ref from
 * the project root: the destination folder, since images sit beside the prefab.
 */
export function importPsd(bytes: Uint8Array, stem: string, refPrefix = '', context: PsdLayerContext = {}): PsdImportResult {
    const psd = readPsd(bytes, {
        useImageData: true,
        // Skipping the flattened composite and thumbnail is most of the read.
        skipCompositeImageData: true,
        skipThumbnail: true,
    });

    const digest = createHash('sha256').update(bytes).digest('hex');
    const { nodes, leaves, warnings, history } = bindPsdLayers(psd.children ?? [], stem, digest, context);
    const images: PsdLayerImage[] = [];
    const entities: PrefabEntityData[] = [];

    const root = entity('root', stem, null,
                        [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } }], true);
    entities.push(root);

    // Sprite.order is a signed byte: a taller stack pins its top layers to one value,
    // which is subtly wrong, so it is warned about.
    if (leaves > 128) {
        warnings.push(`${leaves} layers: only the lowest 128 keep a distinct draw order `
            + '(Sprite.order is -128..127) — merge layers in Photoshop, or split the document');
    }

    const byId = new Map<string, PrefabEntityData>([['root', root]]);
    for (const { layer, record, image, depth } of nodes) {
        const { entityId: id, parent } = record;
        const name = layer.name ?? id;
        const holder = byId.get(parent)!;
        // A group's rectangle is its contents' union; children are already placed in
        // document space, so the group gets an identity Transform.
        if (layer.children !== undefined) {
            holder.children.push(id);
            const group = entity(id, name, parent,
                                 [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } }],
                                 layer.hidden !== true);
            entities.push(group);
            byId.set(id, group);
            continue;
        }

        if (!image) {
            // An adjustment or effect layer has no pixels; the warning tells the artist
            // which part of the document did not come across.
            warnings.push(`"${name}" has no pixels of its own (an adjustment, effect or empty layer) — not imported`);
            continue;
        }
        if (layer.blendMode !== undefined && layer.blendMode !== 'normal') {
            warnings.push(`"${name}" uses the "${layer.blendMode}" blend mode, which a Sprite cannot carry `
                + '— assign it a material with that blend mode');
        }

        const file = record.file!;
        const { x, y, w, h, data } = image;

        const png = new PNG({ width: data.width, height: data.height });
        Buffer.from(data.data.buffer, data.data.byteOffset, data.data.byteLength).copy(png.data);
        images.push({ file, bytes: new Uint8Array(PNG.sync.write(png)) });

        // PSD is top-left with Y down; the engine is Y up and places sprites by centre.
        // The document's centre becomes the prefab origin.
        holder.children.push(id);
        entities.push(entity(id, name, parent, [
            { type: 'Transform', data: { position: {
                x: x + w / 2 - psd.width / 2,
                y: psd.height / 2 - (y + h / 2),
                z: 0,
            } } },
            { type: 'Sprite', data: {
                texture: `${refPrefix}${file}`,
                size: { x: w, y: h },
                color: { r: 1, g: 1, b: 1, a: layer.opacity ?? 1 },
                // The file stores layers bottom-to-top, so the index is the draw order.
                order: Math.min(127, depth),
            } },
        ], layer.hidden !== true));
    }

    return {
        images,
        prefab: { version: PREFAB_FORMAT_VERSION, name: stem, rootEntityId: 'root', entities },
        warnings, history,
    };
}

export const PSD_EXTENSIONS = ['.psd', '.psb'];

export function isPsdSource(file: string): boolean {
    const dot = file.lastIndexOf('.');
    return dot >= 0 && PSD_EXTENSIONS.includes(file.slice(dot).toLowerCase());
}
