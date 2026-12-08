// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Catalog atlas fields — the cook-manifest → CatalogEntry derivation the
 *        cooked hosts (web gameHost / wechatRuntime) share.
 */
import { describe, it, expect } from 'vitest';
import { Catalog, applyAtlasFrame, atlasCatalogFields, atlasFrameImageRect, atlasFrameSourceSize } from '../src/asset/Catalog';
import { ManifestModel } from '../src/asset/AddressableManifest';

describe('atlasCatalogFields', () => {
    it('derives flipY-space uv from an image-space frame (AnimClipLoader convention)', () => {
        const fields = atlasCatalogFields(
            { frame: { x: 8, y: 4, width: 16, height: 8 }, pageWidth: 64, pageHeight: 32 },
            './assets/page0.png',
        );
        expect(fields.atlas).toBe('./assets/page0.png');
        expect(fields.frame).toEqual({ x: 8, y: 4, w: 16, h: 8 });
        // u = x/pageW; v = 1 - (y+h)/pageH — identical to the sprite-sheet math
        // AnimClipLoader has always used for per-frame uvOffset.
        expect(fields.uv).toEqual({
            offset: [8 / 64, 1 - (4 + 8) / 32],
            scale: [16 / 64, 8 / 32],
        });
    });

    it('produces entries Catalog.getAtlasFrame serves back', () => {
        const fields = atlasCatalogFields(
            { frame: { x: 0, y: 0, width: 4, height: 4 }, pageWidth: 8, pageHeight: 8 },
            'page.ktx2',
        );
        const catalog = Catalog.fromJson({
            version: 1,
            entries: { '@uuid:abc': { type: 'texture', buildPath: 'page.ktx2', ...fields } },
        });
        const frame = catalog.getAtlasFrame('@uuid:abc')!;
        expect(catalog.getAtlasFrame('@uuid:ABC')).toEqual(frame);
        expect(frame.atlas).toBe('page.ktx2');
        expect(frame.uvOffset).toEqual([0, 0.5]);
        expect(frame.uvScale).toEqual([0.5, 0.5]);
    });

    // A mini-game scene named its sprites by bare uuid, and every packed sprite
    // drew as the whole atlas page.
    it('serves a frame to any spelling of its uuid', () => {
        const uuid = '92f1ab5f-28f4-4b95-bb82-7182fdb33494';
        const fields = atlasCatalogFields(
            { frame: { x: 0, y: 0, width: 4, height: 4 }, pageWidth: 8, pageHeight: 8 },
            'page.png',
        );
        const catalog = Catalog.fromJson({
            version: 1,
            entries: { [`@uuid:${uuid}`]: { type: 'texture', buildPath: 'page.png', ...fields } },
        });
        for (const ref of [`@uuid:${uuid}`, uuid, uuid.toUpperCase(), `@uuid:${uuid.toUpperCase()}`]) {
            expect(catalog.getAtlasFrame(ref)?.uvScale, ref).toEqual([0.5, 0.5]);
        }
        expect(catalog.getAtlasFrame('page.png')).toBeNull();
    });

    it('resolves catalog aliases with metadata and keeps a literal alias distinct', () => {
        const fields = atlasCatalogFields(
            { frame: { x: 2, y: 0, width: 2, height: 4 }, pageWidth: 4, pageHeight: 4 }, 'page.png',
        );
        const catalog = Catalog.fromJson({ version: 1, entries: {
            'sprites/hero.png': { type: 'texture', ...fields },
        }, addresses: { hero: 'sprites/hero.png', 'sprites/hero.png#night': 'sprites/night.png' } });

        expect(catalog.getAtlasFrame('hero')?.uvOffset).toEqual([0.5, 0]);
        expect(catalog.getAtlasFrame('sprites/hero.png#night')).toBeNull();
    });

    it('resolves clip siblings and preserves existing project refs, aliases and external URLs', () => {
        const doc = 'assets/anims/hero.esanim';
        const entry = { type: 'texture' };
        const catalog = Catalog.fromJson({ version: 1, addresses: { badge: 'frames/badge.png' },
            entries: { 'frames/badge.png': entry, 'assets/anims/frames/badge.png': entry, 'assets/anims/run.png': entry } });
        for (const [ref, expected] of [
            ['frames/badge.png', 'frames/badge.png'], ['badge', 'frames/badge.png'], ['run.png', 'assets/anims/run.png'],
            ['../art/step.png', 'assets/art/step.png'], ['./new.png', 'assets/anims/new.png'],
            ['..\\art\\step.png', 'assets/art/step.png'],
            ['legacy/image.png', 'legacy/image.png'], ['https://art.test/eye.png', 'https://art.test/eye.png'],
        ]) expect(catalog.resolveDocumentRef(doc, ref)).toBe(expected);
    });

    it('checks a literal sibling before stripping a suffix to find a project file', () => {
        const doc = 'assets/anims/hero.esanim';
        const sibling = 'assets/anims/frame.png#night.png';
        const root = 'frame.png';
        const manifest = ManifestModel.fromJson({ version: '2.0', groups: { main: { bundleMode: 'local', labels: [], assets: {
            project: { type: 'texture', address: root, path: 'cooked/day.png', size: 1, labels: [] },
            sibling: { type: 'texture', address: sibling, path: 'cooked/night.png', size: 1, labels: [] },
        } } } });
        const catalog = Catalog.empty().withManifestLabels(manifest);
        expect(catalog.resolveDocumentRef(doc, 'frame.png#night.png')).toBe(sibling);
        expect(catalog.resolveDocumentRef(doc, 'frame.png?v=2')).toBe(root);
        expect(manifest.recordForRef('frame.png?v=2')?.asset.path).toBe('cooked/day.png');
    });
});

describe('a packed image cut to what is drawn in it', () => {
    // A 64x64 picture whose drawn part is 20 wide and 30 tall, 10 from its left and 4 from its top, packed at (2, 2) of a 128x64 page.
    const fields = atlasCatalogFields(
        { frame: { x: 2, y: 2, width: 20, height: 30 }, pageWidth: 128, pageHeight: 64, trim: { x: 10, y: 4, sourceWidth: 64, sourceHeight: 64 } },
        'page.png',
    );
    const catalog = Catalog.fromJson({ version: 1, entries: { 'hero.png': { type: 'texture', buildPath: 'page.png', ...fields } } });
    const frame = catalog.getAtlasFrame('hero.png')!;

    it('keeps the size of the whole picture and where the cut part stood in it', () => {
        expect(frame.trim).toEqual({ sourceW: 64, sourceH: 64, offsetX: 10, offsetY: 4 });
        expect(atlasFrameSourceSize(frame)).toEqual({ w: 64, h: 64 });
        // From the bottom-left of the box: 10 in from the left, and 64 - 4 - 30 = 30 up from the bottom.
        expect(atlasFrameImageRect(frame)).toEqual({ imageOffset: { x: 10 / 64, y: 30 / 64 }, imageScale: { x: 20 / 64, y: 30 / 64 } });
    });

    it('gives a Sprite row the cut part and its place together', () => {
        const row: Record<string, unknown> = { texture: 7, size: { x: 64, y: 64 } };
        applyAtlasFrame(frame, row);
        expect(row.uvOffset).toEqual({ x: 2 / 128, y: 1 - 32 / 64 });
        expect(row.uvScale).toEqual({ x: 20 / 128, y: 30 / 64 });
        expect(row.imageOffset).toEqual({ x: 10 / 64, y: 30 / 64 });
        expect(row.imageScale).toEqual({ x: 20 / 64, y: 30 / 64 });
        expect(row.size).toEqual({ x: 64, y: 64 });
    });

    it('says nothing of the box for an image packed whole', () => {
        const whole = atlasCatalogFields({ frame: { x: 0, y: 0, width: 4, height: 4 }, pageWidth: 8, pageHeight: 8 }, 'page.png');
        expect(whole.trim).toBeUndefined();
        const plain = Catalog.fromJson({ version: 1, entries: { 'a.png': { type: 'texture', buildPath: 'page.png', ...whole } } }).getAtlasFrame('a.png')!;
        expect(atlasFrameImageRect(plain)).toBeUndefined();
        expect(atlasFrameSourceSize(plain)).toEqual({ w: 4, h: 4 });
        const row: Record<string, unknown> = {};
        applyAtlasFrame(plain, row);
        expect('imageOffset' in row).toBe(false);
    });
});
