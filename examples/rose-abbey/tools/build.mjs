// SPDX-License-Identifier: Apache-2.0
// Run from the engine checkout with a built SDK. All scene geometry is generated here.
import { lighting, save } from './scene.mjs';
import { sanctuary } from './sanctuary.mjs';
import { arcade } from './arcade.mjs';
import { pavement } from './pavement.mjs';
import { benches, ruins, dawn } from './ruins.mjs';

lighting();
sanctuary();
pavement();
arcade();
benches();
ruins();
dawn();
save();
