// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    plantLevels.ts
 * @brief   Generated levels of detail for world-rule plant parts that name no `lod1Mesh`, the same in Play and a build.
 *
 * @details The editor lends `makePlantLevels` to Play; a build bakes the same levels beside the mesh and names them on the
 *          part (`builtLevels`), so the package draws what Play drew.
 */
import { encodeMesh, decodeMesh, meshTriangleCount, type MeshData } from 'esengine';
import { PLANT_LEVELS, type PlantLevel, type PlantLevelMaker } from '../../../sdk/src/foliage/plantLevels';
import { generatedLodLevel, LOD_MIN_TRIANGLES } from './modelImport';

/**
 * The `PLANT_LEVELS` an import would make, each kept only where it sheds enough of the one before. None for a mesh that
 * cannot be simplified, is drawn by its clusters or is too small.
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

/** `level` 0 is the first generated level; the file sits beside `mesh`. */
export function plantLevelPath(mesh: string, level: number): string {
    return `${mesh.replace(/\.esmesh$/i, '')}.level${level + 1}.esmesh`;
}

/**
 * Bakes levels for every plant part without a cheaper mesh and names them on the part. `rules` is the staged document,
 * refs already package paths. `made` shares one mesh's levels across a build's rules files.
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
