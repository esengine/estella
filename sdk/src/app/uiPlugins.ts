// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { uiPlugin } from '../ui/ui-plugin';
import type { Plugin } from './app';

// The concept plugins stay exported from their own modules for granular wiring.
export const uiPlugins: Plugin[] = [uiPlugin];
