// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { createRequire } from 'node:module';
import { encodeMesh } from 'esengine';
import { encodeRgbaPng } from '../assets/png';
import { bakeModel, HAIR_CUTOFF, modelMaterialDoc, needsPreparing, prepareModeling, renderModelSheet, rockGrainPicture, rockMaterialSource, ROCK_GRAIN_IMPORT, ROCK_GRAIN_SIZE, TREE_PICTURE_SIZE, treeFarMaterialDoc, treeLeafPicture, treeMaterialSource, treeNormalPicture, validateModelSource, type ModelReport } from './index';
import { piecesPrefabOf } from './fracture';
import { controllerOf, prefabOf, timelineOf } from './rig';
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
    /** Project-relative entry point for the mesh, skeleton and playback components of a moving model. */
    prefab?: string;
    /** A tree as it is drawn past a plant's reach: the names of its cards' mesh, of the picture they show and of the material that draws them. */
    far?: { mesh: string; texture: string; material: string };
    sheet?: Uint8Array;
    probes?: { computed: number; reused: number; jobs: number };
}

export interface ModelFileOptions {
    sheet?: boolean;
    jobs?: number;
    cacheDir?: string;
    /** Where in the project the files will lie (`assets/models`), used by prefabs that reference them. */
    assetDir?: string;
}

const dataMap = (size: number): Record<string, unknown> => ({ sRGB: false, maxSize: size });

export async function bakeModelFiles(raw: unknown, stem: string, options: ModelFileOptions = {}): Promise<ModelFiles> {
    const source = validateModelSource(raw);
    if (needsPreparing(source.steps)) await prepareModeling(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm'));
    const baked = bakeModel(source);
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
        hair: baked.hair ? { strands: `${stem}_strands.png`, flow: `${stem}_flow.png`, shift: `${stem}_shift.png` } : null,
        packed: normal?.packed ?? null,
        sway: baked.sway ?? null,
    };
    const closed = baked.report.openEdges === 0;
    // A tree reads a picture written beside it (its leaves' cut-out and its bark), and is a cutout for it.
    const treed = (!!baked.leaves || !!baked.bare) && !source.material?.texture && !normal?.colorRgba;
    // A rock reads the grain of its stone from a picture written beside it.
    const grain = `${stem}_grain.png`;
    const dressed = treed ? treeMaterialSource(source, baked) : baked.grain ? rockMaterialSource(source, baked.grain, grain) : source;
    // A tree holds the frame its picture's relief is read in: the bark's ridges and cracks, and each leaf's fold.
    const relief = treed && baked.relief ? `${stem}_leaves_normal.png` : null;
    const material = modelMaterialDoc(dressed, closed, relief ? { ...names, normal: relief } : names);
    const files: ModelFile[] = [{ name: names.mesh, bytes: encodeMesh(baked.data) }];
    const addDocument = (name: string, doc: unknown): void => {
        files.push({ name, bytes: new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`) });
    };
    if (baked.hair && names.hair) {
        for (const key of ['strands', 'flow', 'shift'] as const) {
            const map = baked.hair.maps[key];
            const importer = { sRGB: false, ...(key === 'strands' ? { mipCoverage: HAIR_CUTOFF } : {}) };
            files.push({ name: names.hair[key], bytes: encodeRgbaPng(map.size, map.size, map.rgba), importer });
        }
    }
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
        addDocument(far.material, treeFarMaterialDoc(source, baked, `${stem}_far_normal.png`));
    }
    if (material) addDocument(names.material, material);
    const blended = dressed.material?.alpha === 'blend';
    // Generated files are siblings on disk. A prefab addresses them from the project
    // root. A texture supplied by the source already has a project path.
    const dir = options.assetDir?.replace(/\\/g, '/').replace(/\/+$/, '');
    const placed = (name: string): string => dir ? `${dir}/${name}` : name;
    const texture = names.color ?? names.hair?.strands ?? (treed ? leaves : null);
    const surface = (ref: (name: string) => string) => ({
        ...(material ? { material: ref(names.material) } : names.normal ? { normalMap: ref(names.normal) } : {}),
        ...(texture ? { texture: ref(texture) } : source.material?.texture ? { texture: source.material.texture } : {}),
    });
    const renderer = {
        mesh: names.mesh,
        ...surface((name) => name),
        lit: true,
        opaque: !blended,
        cullBackfaces: closed && !dressed.material?.alpha,
    };
    // A fractured model's pieces, as the editor writes them: a mesh each and the prefab a `Breakable` lets go, which
    // names its files as it is told they will lie (`assetDir`), since a prefab finds a mesh by its place in the project.
    const shards = baked.shards ?? [];
    shards.forEach((shard, k) => files.push({ name: `${stem}_piece_${k + 1}.esmesh`, bytes: encodeMesh(shard.data) }));
    if (shards.length) {
        const prefab = piecesPrefabOf(stem, shards.map((shard, k) => ({ mesh: placed(`${stem}_piece_${k + 1}.esmesh`), center: shard.center })), surface(placed));
        addDocument(`${stem}_pieces.esprefab`, prefab);
    }
    const result: ModelFiles = { report: baked.report, files, renderer, ...(far ? { far } : {}), ...(probes ? { probes } : {}) };
    if (baked.rig || baked.shapes) {
        const joints = baked.rig?.joints ?? [];
        const shapes = baked.shapes?.names ?? [];
        const clips = source.animations ?? [];
        const clipName = (name: string): string => `${stem}_${name}.estimeline`;
        for (const clip of clips) addDocument(clipName(clip.name), timelineOf(clip, joints, shapes));
        // An animator resolves timelines from its own folder.
        const controller = `${stem}.esanimator`;
        if (source.controller) addDocument(controller, controllerOf(source.controller, clips, clipName, source.rig));
        const prefab = `${stem}.esprefab`;
        addDocument(prefab, prefabOf(stem, placed(names.mesh), joints, renderer.cullBackfaces,
            clips[0] ? placed(clipName(clips[0].name)) : null, source.controller ? placed(controller) : null, {
                ...surface(placed), opaque: renderer.opaque, shapes: shapes.length, goals: source.rig?.goals,
                attach: source.attach, springs: baked.rig?.springs, colliders: source.rig?.colliders,
                ...(baked.hair?.chainRoots ? { sway: { ...source.hairSway, chainRoots: baked.hair.chainRoots } } : {}),
            }));
        result.prefab = placed(prefab);
    }
    if (!options.sheet) return result;
    // The left camera gives a right-facing profile, aligned with turnaround rows.
    const sheet = renderModelSheet(baked, baked.rig || baked.shapes
        ? ['front', 'left', 'back', 'iso']
        : ['front', 'right', 'top', 'iso'], 512);
    return { ...result, sheet: encodeRgbaPng(sheet.width, sheet.height, sheet.rgba) };
}
