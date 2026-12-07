// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { createRequire } from 'node:module';
import { encodeMesh } from 'esengine';
import { encodeRgbaPng } from '../assets/png';
import { bakeModel, modelMaterialDoc, needsPreparing, prepareModeling, renderModelSheet, rockGrainPicture, rockMaterialSource, ROCK_GRAIN_IMPORT, ROCK_GRAIN_SIZE, TREE_PICTURE_SIZE, treeFarMaterialDoc, treeLeafPicture, treeMaterialSource, treeNormalPicture, validateModelSource, type ModelReport } from './index';
import { piecesPrefabOf } from './fracture';
import { startNormalBake, type NormalMap } from './normalBake';
import { openProbeCache } from './probeCache';
import { probeCount, runBakeAcross, shadeAcross } from './probeWorkers';

export interface ModelFile {
    name: string;
    bytes: Uint8Array;
    importer?: Record<string, unknown>;
}

export interface ModelFiles {
    report: ModelReport;
    files: ModelFile[];
    renderer: Record<string, unknown>;
    /** A tree as it is drawn past a plant's reach: the names of its cards' mesh, of the picture they show and of the material that draws them. */
    far?: { mesh: string; texture: string; material: string };
    sheet?: Uint8Array;
    probes?: { computed: number; reused: number; jobs: number };
}

export interface ModelFileOptions {
    sheet?: boolean;
    jobs?: number;
    cacheDir?: string;
    /** Where in the project the files will lie (`assets/models`): a fractured model's prefab names its pieces' meshes from there. */
    assetDir?: string;
}

const dataMap = (size: number): Record<string, unknown> => ({ sRGB: false, maxSize: size });

export async function bakeModelFiles(raw: unknown, stem: string, options: ModelFileOptions = {}): Promise<ModelFiles> {
    const source = validateModelSource(raw);
    if (needsPreparing(source.steps)) await prepareModeling(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm'));
    const baked = bakeModel(source);
    for (const [what, has] of [['a rig', baked.rig], ['shapes', baked.shapes], ['hair cards', baked.hair]] as const) {
        if (has) throw new Error(`bake-model writes a still model's mesh, maps and material; this one has ${what}, which the editor writes`);
    }
    let normal: NormalMap | null = null;
    let probes: ModelFiles['probes'];
    if (baked.detail) {
        const start = startNormalBake(baked);
        await shadeAcross(start, options.jobs ?? 1);
        const plan = start.plan();
        const cache = options.cacheDir ? openProbeCache(options.cacheDir, stem, baked.detail.size, plan.probes) : null;
        const computed = probeCount(plan.probes);
        const jobs = await runBakeAcross(plan, options.jobs ?? 1);
        cache?.save();
        probes = { computed, reused: cache?.reused ?? 0, jobs };
        normal = plan.finish();
    }
    if (normal) {
        baked.report.normalBake = normal.report;
        baked.report.warnings.push(...normal.warnings);
    }
    const names = {
        mesh: `${stem}.esmesh`,
        normal: normal ? `${stem}_normal.png` : null,
        color: normal?.colorRgba ? `${stem}_color.png` : null,
        surface: normal?.surfaceRgba ? `${stem}_surface.png` : null,
        occlusion: normal?.occlusion ? `${stem}_occlusion.png` : null,
        emissive: normal?.emissiveRgba ? `${stem}_emissive.png` : null,
        material: `${stem}.esmaterial`,
        packed: normal?.packed ?? null,
        sway: baked.sway ?? null,
    };
    const closed = baked.report.openEdges === 0;
    // A tree reads a picture written beside it (its leaves' cut-out and its bark), and is a cutout for it.
    const treed = (!!baked.leaves || !!baked.bare) && !source.material?.texture && !normal?.colorRgba;
    // A rock reads the grain of its stone from a picture written beside it.
    const grain = `${stem}_grain.png`;
    const dressed = treed ? treeMaterialSource(source, baked) : baked.grain ? rockMaterialSource(source, baked.grain, grain) : source;
    // A tree that sways holds the frame its picture's relief is read in: the bark's ridges and cracks, and each leaf's fold.
    const relief = treed && baked.sway ? `${stem}_leaves_normal.png` : null;
    const material = modelMaterialDoc(dressed, closed, relief ? { ...names, normal: relief } : names);
    const files: ModelFile[] = [{ name: names.mesh, bytes: encodeMesh(baked.data) }];
    if (normal && names.normal) files.push({ name: names.normal, bytes: encodeRgbaPng(normal.size, normal.size, normal.rgba), importer: dataMap(normal.size) });
    if (normal?.colorRgba && names.color) files.push({ name: names.color, bytes: encodeRgbaPng(normal.size, normal.size, normal.colorRgba), importer: dataMap(normal.size) });
    if (normal?.surfaceRgba && names.surface) files.push({ name: names.surface, bytes: encodeRgbaPng(normal.size, normal.size, normal.surfaceRgba), importer: dataMap(normal.size) });
    if (normal?.emissiveRgba && names.emissive) files.push({ name: names.emissive, bytes: encodeRgbaPng(normal.size, normal.size, normal.emissiveRgba), importer: dataMap(normal.size) });
    if (normal?.occlusion && names.occlusion) files.push({ name: names.occlusion, bytes: encodeRgbaPng(normal.occlusion.size, normal.occlusion.size, normal.occlusion.rgba), importer: dataMap(normal.occlusion.size) });
    const leaves = `${stem}_leaves.png`, far = treed && baked.far ? { mesh: `${stem}_far.esmesh`, texture: `${stem}_far.png`, material: `${stem}_far.esmaterial` } : null;
    if (baked.grain) files.push({ name: grain, bytes: encodeRgbaPng(ROCK_GRAIN_SIZE, ROCK_GRAIN_SIZE, rockGrainPicture(ROCK_GRAIN_SIZE, baked.grain)), importer: ROCK_GRAIN_IMPORT });
    // The bark runs on past the picture's side, so the picture says it repeats.
    if (treed) files.push({ name: leaves, bytes: encodeRgbaPng(TREE_PICTURE_SIZE, TREE_PICTURE_SIZE, treeLeafPicture(TREE_PICTURE_SIZE, baked.bark, baked.leafShape)), importer: { wrapMode: 'repeat' } });
    if (relief) files.push({ name: relief, bytes: encodeRgbaPng(TREE_PICTURE_SIZE, TREE_PICTURE_SIZE, treeNormalPicture(TREE_PICTURE_SIZE, baked.bark, baked.leafShape)), importer: { sRGB: false, wrapMode: 'repeat' } });
    if (far) {
        files.push({ name: far.mesh, bytes: encodeMesh(baked.far!.data) });
        // Colours as the material multiplies them, linear: read as numbers.
        files.push({ name: far.texture, bytes: encodeRgbaPng(baked.far!.width, baked.far!.height, baked.far!.rgba), importer: { sRGB: false } });
        files.push({ name: `${stem}_far_normal.png`, bytes: encodeRgbaPng(baked.far!.width, baked.far!.height, baked.far!.normal), importer: { sRGB: false } });
        files.push({ name: far.material, bytes: new TextEncoder().encode(`${JSON.stringify(treeFarMaterialDoc(source, baked, `${stem}_far_normal.png`), null, 2)}\n`) });
    }
    if (material) files.push({ name: names.material, bytes: new TextEncoder().encode(`${JSON.stringify(material, null, 2)}\n`) });
    const blended = dressed.material?.alpha === 'blend';
    const renderer = {
        mesh: names.mesh,
        ...(material ? { material: names.material } : names.normal ? { normalMap: names.normal } : {}),
        ...(names.color ? { texture: names.color } : source.material?.texture ? { texture: source.material.texture } : treed ? { texture: leaves } : {}),
        lit: true,
        opaque: !blended,
        cullBackfaces: closed && !dressed.material?.alpha,
    };
    // A fractured model's pieces, as the editor writes them: a mesh each and the prefab a `Breakable` lets go, which
    // names its files as it is told they will lie (`assetDir`), since a prefab finds a mesh by its place in the project.
    const shards = baked.shards ?? [];
    const placed = (name: string): string => `${options.assetDir ? `${options.assetDir.replace(/\/+$/, '')}/` : ''}${name}`;
    shards.forEach((shard, k) => files.push({ name: `${stem}_piece_${k + 1}.esmesh`, bytes: encodeMesh(shard.data) }));
    if (shards.length) {
        const prefab = piecesPrefabOf(stem, shards.map((shard, k) => ({ mesh: placed(`${stem}_piece_${k + 1}.esmesh`), center: shard.center })), {
            material: material ? placed(names.material) : null, normalMap: !material && names.normal ? placed(names.normal) : null,
            texture: names.color ? placed(names.color) : source.material?.texture ?? null,
        });
        files.push({ name: `${stem}_pieces.esprefab`, bytes: new TextEncoder().encode(`${JSON.stringify(prefab, null, 2)}\n`) });
    }
    if (!options.sheet) return { report: baked.report, files, renderer, ...(far ? { far } : {}), ...(probes ? { probes } : {}) };
    const sheet = renderModelSheet(baked, ['front', 'right', 'top', 'iso'], 512);
    return { report: baked.report, files, renderer, ...(far ? { far } : {}), sheet: encodeRgbaPng(sheet.width, sheet.height, sheet.rgba), ...(probes ? { probes } : {}) };
}
