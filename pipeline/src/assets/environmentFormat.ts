// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    environmentFormat.ts
 * @brief   What an `.esenv` names beside it, split from the importer so a package loads only this.
 */

/** Fields naming a sibling image, which a package moves and re-points. */
export const ENV_IMAGE_FIELDS = ['specular', 'sky'] as const;
