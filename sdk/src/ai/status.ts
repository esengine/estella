// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    status.ts
 * @brief   Task status shared by FSM actions and behavior-tree nodes.
 *
 * An action may return a Status (a BT leaf running across frames) or nothing. BT treats a `void` return as
 * `Success`; FSM ignores the return.
 */

export enum Status {
    Success = 'success',
    Failure = 'failure',
    Running = 'running',
}
