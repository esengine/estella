// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    globalSetup.ts — the C differentials need a host C compiler, and a
 *          run without one must say so rather than report a smaller suite.
 */
import { proveHostCC } from '../src/hostCC';

export default async function setup(): Promise<void> {
    proveHostCC('compiler-core-tests');
}
