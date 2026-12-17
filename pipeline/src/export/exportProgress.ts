// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    exportProgress.ts
 * @brief   Export progress events: one `phase` per major step, for the Package Project dialog's build log.
 */
export interface ExportProgress {
  /** Shown in the build log. */
  phase: string;
  /** A count, a path, a size. */
  detail?: string;
}

export type OnExportProgress = (p: ExportProgress) => void;
