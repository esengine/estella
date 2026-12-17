// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  index.ts
 * @brief Modeling: `.esmodel` sources, the steps they run, and the `.esmesh` they bake to.
 *        Pure: no filesystem and no engine instance, so the editor and a test run the same code.
 */
export {
    MODEL_OPS, MODEL_SOURCE_EXT, MODEL_SOURCE_VERSION, ModelBuildError, UNOFFERED_OPS, applyModelEdits, buildPolyMesh, describeModelOps, expandModelSource, validateModelSource,
    type ModelEdit, type ModelSource, type NormalBakeSource, type ModelStep, type StepReport,
} from './modelSource';
export { organic, ORGANIC_DEFAULT_RESOLUTION, ORGANIC_MAX_RESOLUTION, type OrganicParams, type OrganicPart } from './organic';
export { needsPreparing, prepareModeling } from './booleans';
export { withHandProperties } from './handProperties';
export { TREE_PICTURE_SIZE } from './treeLayout';
export { tree, treeLeafPicture, treeNormalPicture, treeLook, treeParts, TREE_BARKS, TREE_SHAPES, type TreeBark, type TreeParams, type TreeShape } from './tree';
export { rockGrainOf, rockGrainPicture, ROCK_GRAIN_IMPORT, ROCK_GRAIN_SIZE, type RockGrain } from './rockGrain';
export { outcrop, OUTCROP_FORMS, OUTCROP_HABITS, type OutcropForm, type OutcropParams } from './outcrop';
export { rock, describeRock, ROCK_HABITS, ROCK_KINDS, type RockKind, type RockParams } from './rock';
export { bakeTreeFar, type TreeFarCards } from './treeFar';
export { SPECIES as TREE_HABITS, TREE_LEAVES, TREE_SPECIES, describeSpecies, type TreeHabit, type TreeLeaf, type TreeLevel, type TreeSpecies } from './treeGrowth';
export { piecesPrefabOf, type FractureParams } from './fracture';
export { bakeModel, HAIR_CUTOFF, modelMaterialDoc, rockMaterialSource, treeFarMaterialDoc, treeMaterialSource, type BakedModel, type ModelReport } from './modelBake';
export { bakeNormalMap, planNormalBake, runProbes, startNormalBake, type BakeProbes, type NormalBakePlan, type NormalBakeReport, type NormalBakeStart, type NormalMap } from './normalBake';
export type { FaceSelector } from './polyMesh';
export { DEFAULT_MODEL_VIEWS, MODEL_VIEWS, renderModelSheet, renderRigSheet, type ModelSheet, type ModelViewName, type RigViewOptions } from './modelViews';
export { controllerOf, jointPositions, morphedPositions, posedPositions, prefabOf, timelineOf, type AnimationSource, type ControllerSource, type PoseSolve, type PreviewGround, type RigSource, type ShapeSource } from './rig';
export { EXPR_HELP } from './modelExpr';
