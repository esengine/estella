// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    plantLevels.ts
 * @brief   The cheaper meshes of a world's plant that names none: made as a model import makes its levels, in Play and in a build alike.
 *
 * @details A plant of a world's rules is drawn by the thousand, and one whose part names no `lod1Mesh` was drawn whole at every distance:
 *          a boulder of twenty thousand triangles six hundred metres off covers a few pixels. The editor lends `makePlantLevels` to Play,
 *          where the rules are read as written; a build bakes the same levels beside the package's other files and names them on the part
 *          (`builtLevels`), so a game draws in its package what it drew in Play.
 */
import { encodeMesh, decodeMesh, meshTriangleCount, type MeshData } from 'esengine';
import { PLANT_LEVELS, type PlantLevel, type PlantLevelMaker } from '../../../sdk/src/foliage/plantLevels';
import { generatedLodLevel, LOD_MIN_TRIANGLES } from './modelImport';

/**
 * The levels `PLANT_LEVELS` of `data` an import would make, each collapsed from the original and kept only where it sheds enough of the one
 * before it: none where it cannot be simplified (skinned, morphing), is drawn by its clusters or is too small to be worth it.
 */
export const makePlantLevels: PlantLevelMaker = async (data: MeshData) => {
    let above = meshTriangleCount(data);
    if (above < LOD_MIN_TRIANGLES || data.clusters) return [];
    const levels: PlantLevel[] = [];
    for (const level of PLANT_LEVELS) {
        const made = await generatedLodLevel(data, level, above);
        if (!made) continue;
        levels.push({ mesh: made.data, level });
        above = made.triangles;
    }
    return levels;
};

/** Where a build writes level `level` (0 the first an import makes) of the mesh at package path `mesh`: beside it, named for it. */
export function plantLevelPath(mesh: string, level: number): string {
    return `${mesh.replace(/\.esmesh$/i, '')}.level${level + 1}.esmesh`;
}

/**
 * Bakes the levels of every part of a world's plants that names no cheaper mesh, and names them on the part: `rules` is the staged
 * document, with its refs already package paths. `readMesh` reads a mesh the rules name (null where it cannot); `write` puts level
 * `level` of `mesh` in the package as an asset of its own. `made` shares the levels of one mesh between the rules files of one build. Says what it left alone.
 */
export async function bakePlantLevels(
    rules: unknown,
    readMesh: (ref: string) => Promise<Uint8Array | null>,
    write: (path: string, bytes: Uint8Array, mesh: string, level: number) => Promise<void>,
    made: Map<string, Promise<{ mesh: string; level: number }[]>>,
): Promise<{ changed: boolean; warnings: string[] }> {
    const warnings: string[] = [];
    let changed = false;
    const plants = typeof rules === 'object' && rules !== null ? (rules as { plants?: unknown }).plants : undefined;
    if (typeof plants !== 'object' || plants === null) return { changed, warnings };
    for (const [name, value] of Object.entries(plants as Record<string, unknown>)) {
        const parts = typeof value === 'object' && value !== null ? (value as { parts?: unknown }).parts : undefined;
        if (!Array.isArray(parts)) continue;
        for (const part of parts as Record<string, unknown>[]) {
            if (typeof part !== 'object' || part === null || typeof part.mesh !== 'string' || !part.mesh) continue;
            if (typeof part.lod1Mesh === 'string' && part.lod1Mesh) continue;
            const mesh = part.mesh;
            let levels = made.get(mesh);
            if (!levels) {
                levels = (async () => {
                    const bytes = await readMesh(mesh);
                    if (!bytes) return [];
                    const built: { mesh: string; level: number }[] = [];
                    for (const { mesh: data, level } of await makePlantLevels(decodeMesh(bytes))) {
                        const at = plantLevelPath(mesh, level);
                        await write(at, encodeMesh(data), mesh, level);
                        built.push({ mesh: at, level });
                    }
                    return built;
                })().catch((error: unknown) => {
                    warnings.push(`plant "${name}": the cheaper meshes of ${mesh} were not made: ${error instanceof Error ? error.message : String(error)}`);
                    return [];
                });
                made.set(mesh, levels);
            }
            const paths = await levels;
            if (paths.length === 0) continue;
            part.builtLevels = paths;
            changed = true;
        }
    }
    return { changed, warnings };
}
