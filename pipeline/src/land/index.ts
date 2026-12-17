// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  index.ts
 * @brief The land kernel: `.esland` sources baked to heights, layer weights and maps, and views of the result.
 */
export {
    applyLandEdits, describeLandOps, LAND_OPS, LAND_SOURCE_EXT, LandBuildError, landInWorldUnits, validateLandSource,
    type LandEdit, type LandLayer, type LandMap, type LandOp, type LandPlant, type LandStand, type LandSource, type LandStep, type LinePoint, type Point2, type SculptStroke, type Where,
} from './landSource';
export {
    bakeLand, landHeightAt, landNoise, landPictures, landWorked,
    type BakedLake, type BakedLand, type BakedRiver, type BakedGrove, type BakedRoad, type BakedStand, type StandPlace, type LandPicture, type LandReport,
} from './landBake';
export {
    gridStepFor, LAND_VIEWS, landProfile, probeLand, renderLandProfile, renderLandSheet,
    type LandPictureOut, type LandProbe, type LandProfile, type LandViewName, type LandViewOptions,
} from './landViews';
export {
    addLandStep, connectLand, disconnectLand, explicitLand, landInputsOf, landOutputOf, landPreviewSource, landUpstream, orderLand, removeLandStep, copyLandSteps, pasteLandSteps, landShapesOf, withLandShape, type NewLandStep, type LandShape,
} from './landGraph';
export { COMBINE_MODES, type CombineMode } from './landBranch';
