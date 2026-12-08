// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A packed sprite sheet in a project, taken apart into `<sheet>.atlas/`: one image per sprite and one clip per run.
 *
 * The folder's name is the one a build packs by, so what came in as a page ships as a page again, packed and cut by the build.
 * Importing again writes the same files: an image keeps its id and settings, a clip keeps what was set on it.
 */
import { existsSync } from 'node:fs';
import { mkdir, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { AnimClipAssetData } from 'esengine';
import { resolveInside } from '../fs/pathSandbox';
import { writeImportFile } from './importMeta';
import { isPackedSheetHead, PACKED_SHEET_EXTENSIONS, parsePackedSheetPages, settleSheet, sheetAnimations, sheetClip, spriteFileName, unpackSprite, type PackedSprite } from './packedSheetImport';
import { sourceProductWriter, type SourceFileLocation } from './sourceProducts';
import type { SourceProducts } from './sourceImportTypes';

/** How much of a file says whether it is a sheet: `frames` opens it and the first sprite follows. */
const HEAD_BYTES = 4096;

/** Whether a file is a packed sheet's description, by its name and its opening. */
export async function isPackedSheetFile(absSource: string): Promise<boolean> {
    if (!PACKED_SHEET_EXTENSIONS.some(ext => absSource.toLowerCase().endsWith(ext))) return false;
    let file;
    try {
        file = await open(absSource, 'r');
        const buffer = Buffer.alloc(HEAD_BYTES);
        const { bytesRead } = await file.read(buffer, 0, HEAD_BYTES, 0);
        return isPackedSheetHead(buffer.subarray(0, bytesRead).toString('utf8'), absSource);
    } catch { return false; } finally { await file?.close(); }
}

async function readPage(dir: string, sheetFile: string, image: string | undefined): Promise<{ width: number; height: number; data: Uint8Array }> {
    const named = image ? path.resolve(dir, image) : undefined;
    const beside = path.join(dir, path.parse(sheetFile).name + '.png');
    const file = named && existsSync(named) ? named : beside;
    if (!existsSync(file)) throw new Error(`${sheetFile} names the image ${image ?? path.basename(beside)}, which is not beside it.`);
    if (path.extname(file).toLowerCase() !== '.png') {
        throw new Error(`${path.basename(file)} is not a PNG. Export the sheet's image as PNG to import it.`);
    }
    const page = PNG.sync.read(await readFile(file));
    return { width: page.width, height: page.height, data: new Uint8Array(page.data) };
}

export async function importPackedSheetFile(location: SourceFileLocation): Promise<SourceProducts> {
    const dir = path.dirname(location.absSource), sheetFile = path.basename(location.absSource);
    const pages = parsePackedSheetPages(sheetFile, await readFile(location.absSource, 'utf8'));
    const first = pages[0];
    const warnings: string[] = [];
    // A pack that ran over one page names its other sheets; they are one set of sprites.
    const sheets = pages.map(sheet => ({ file: sheetFile, sheet }));
    for (const name of first.related) {
        const abs = path.join(dir, path.basename(name));
        if (abs === location.absSource) continue;
        if (!existsSync(abs)) { warnings.push(`${name}, another page of this pack, is not beside ${sheetFile}; its sprites were left out.`); continue; }
        for (const sheet of parsePackedSheetPages(name, await readFile(abs, 'utf8'))) sheets.push({ file: path.basename(name), sheet });
    }
    const stem = path.parse(sheetFile).name.replace(first.related.length ? /[-_ ]?\d+$/ : /$^/, '') || path.parse(sheetFile).name;
    const folder = stem + '.atlas';
    const destDir = location.destDir ? location.destDir + '/' + folder : folder;
    const writer = await sourceProductWriter({ ...location, destDir }, writeImportFile);
    const prepare = (abs: string) => mkdir(path.dirname(abs), { recursive: true }).then(() => undefined);

    const sprites = new Map<string, PackedSprite>(), files = new Map<string, string>(), taken = new Set<string>();
    for (const { file, sheet: read } of sheets) {
        const page = await readPage(dir, file, read.image);
        const sheet = settleSheet(read, page.height);
        for (const sprite of sheet.sprites) {
            if (sprites.has(sprite.name)) { warnings.push(`"${sprite.name}" is in more than one page; the first was kept.`); continue; }
            let name = spriteFileName(sprite.name);
            // Two names that differ only in what a file name cannot hold, or in case on a disk that ignores it.
            for (let n = 2; taken.has(name.toLowerCase()); n++) name = spriteFileName(sprite.name).replace(/\.png$/, `-${n}.png`);
            taken.add(name.toLowerCase());
            sprites.set(sprite.name, sprite);
            files.set(sprite.name, name);
            await writer.write(name, unpackSprite(page, sprite), undefined, prepare);
        }
    }

    const all = { sprites: [...sprites.values()], related: [], animations: sheets.flatMap(({ sheet }) => sheet.animations) };
    const textureOf = (name: string) => destDir + '/' + files.get(name)!;
    for (const run of sheetAnimations(all)) {
        const file = run.name + '.esanim';
        const abs = resolveInside(writer.absDir, file, 'product directory');
        let previous: AnimClipAssetData | null = null;
        if (existsSync(abs)) {
            try { previous = JSON.parse(await readFile(abs, 'utf8')) as AnimClipAssetData; }
            catch { warnings.push(`${file} could not be read and was written anew.`); }
        }
        await writer.write(file, JSON.stringify(sheetClip(run, sprites, textureOf, previous), null, 2) + '\n', undefined, prepare);
    }
    return { products: writer.products, warnings };
}
