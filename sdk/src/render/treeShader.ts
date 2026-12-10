// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  treeShader.ts
 * @brief The Model shader, for a tree that stands in the wind.
 *
 * @details A tree moves three ways at once: the whole of it leans with a gust, most at its top; each limb rides up and down in its own
 *          time; and its leaves flutter. A mesh says which of these a vertex takes in its second uv, where a tree holds no lightmap:
 *          x is how high up the tree it is (0..1, and 2 more on what flutters), y which limb off the trunk it is on (a whole number)
 *          plus how far along that limb's swing it is (under 1). The `tree` step of a model writes both.
 *
 *          Every amount is a share of the tree's own height, so one material sways a sapling and an oak alike, at any scale a scene is
 *          built in. A tree's place in the world sets its time, so a wood does not nod as one. Derived from Model: a material moved
 *          onto it keeps every map and param it had.
 */
import { modelWithoutDetail } from './modelDetail';
import { TREE_GUST_SCALE, TREE_TIMING_WAVES, VEGETATION_WIND_PARAMS } from './vegetationWind';

const PARAMS = `// The wind: how much of it the tree takes, how fast it moves, where it comes from (degrees) and how long a gust is across the ground (the
// lower, the longer). u_swayWind is the weather's wind, written by the engine each frame (1 with none). The same names as Foliage, and the
// same strength, speed and direction, so a wood and the grass under it move to one wind. The gust is a rate per length, as long in metres
// whatever a world unit is, and ten times a meadow's: grass shows a ripple three metres long, a wood the gust thirty metres long.
#pragma param u_windStrength float default(1) range(0,4) ui(slider) group(Wind)
#pragma param u_swayWind float default(1) range(0,4) group(Wind)
#pragma param u_windSpeed float default(1.2) range(0,6) ui(slider) group(Wind)
#pragma param u_windDirection float default(40) range(0,360) ui(slider) group(Wind)
#pragma param u_gustScale float default(${TREE_GUST_SCALE}) range(0.0001,0.5) ui(slider) unit(perLength) group(Wind)
${VEGETATION_WIND_PARAMS}
#pragma param u_treeWindSeedOrigin vec2 default(0,0) ui(hidden)
// How far the top leans in a full gust, how far a limb's tip rides, and how far a leaf flutters, each as a share of the tree's height.
#pragma param u_trunkSway float default(0.02) range(0,0.2) ui(slider) group(Wind)
#pragma param u_branchSway float default(0.012) range(0,0.2) ui(slider) group(Wind)
// How much of a limb's ride is up and down, against along the wind: a limb swings with the wind and bobs a little.
#pragma param u_branchLift float default(0.35) range(0,1) ui(slider) group(Wind)
#pragma param u_leafFlutter float default(0.004) range(0,0.05) ui(slider) group(Wind)
// How fast the leaves flutter against how fast the limbs ride.
#pragma param u_flutterSpeed float default(1.8) range(0,6) ui(slider) group(Wind)
// How tall the tree stands, in its mesh's own units (0 holds it still), and the furthest any vertex of it is moved, which is also what
// culling grows its box by. A model's bake writes both.
#pragma param u_treeHeight float default(0) range(0,1000000) group(Wind)
#pragma param u_vertexReach float default(0) range(0,1000000) group(Wind)
#pragma vertexoffset
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    highp vec2 held = es_vertexUv1;
    float wind = u_windStrength * u_swayWind;
    if (wind <= 0.0 || u_treeHeight <= 0.0 || dot(held, held) <= 0.0) return;
    float leafy = step(1.5, held.x);
    float up = held.x - 2.0 * leafy;
    float rides = fract(held.y);
    float own = floor(held.y) * 2.39996;
    highp mat4 placed = esInstanceModel();
    highp vec2 foot = placed[3].xz;
    bool windInFrame = u_vegetationWindFrame > 0.5;
    highp vec2 seedAt = windInFrame ? foot : foot + u_renderOrigin.xz;
    highp vec2 cycles = vec2(dot(seedAt, vec2(${TREE_TIMING_WAVES[0].join(', ')})),
        dot(seedAt, vec2(${TREE_TIMING_WAVES[1].join(', ')}))) + u_treeWindSeedOrigin;
    float self = 3.1415927 + dot(sin(fract(cycles) * 6.2831853), vec2(1.7, 1.4));
    float angle = radians(u_windDirection);
    vec2 dir = vec2(sin(angle), cos(angle));
    float t = u_time.x * u_windSpeed;
    float gustAt = windInFrame ? dot(foot, u_vegetationWindPhase.zw) + u_vegetationWindPhase.x
        : dot(foot + u_renderOrigin.xz, dir) * u_gustScale;
    float gust = sin(gustAt - t * 1.3) * 0.5 + 0.5;
    float lean = (0.35 + 0.65 * gust + 0.15 * sin(t * 0.9 + self)) * up * up * u_trunkSway;
    float ride = sin(t * 1.7 + own + self) * rides * u_branchSway * (0.5 + 0.5 * gust);
    vec3 push = vec3(dir.x * (lean + ride), ride * u_branchLift, dir.y * (lean + ride));
    // A leaf's own place on the tree gives it its own flutter, the same wherever the tree is put.
    vec3 spot = local / u_treeHeight * 37.0;
    float quick = t * u_flutterSpeed + self;
    push += leafy * u_leafFlutter * (0.4 + 0.6 * gust)
        * vec3(sin(quick * 5.3 + spot.x + own), sin(quick * 6.1 + spot.z), sin(quick * 4.7 + spot.y + own));
    vec3 moved = push * wind * u_treeHeight;
    float gone = length(moved);
    if (gone > u_vertexReach) moved *= u_vertexReach / max(gone, 1e-6);
    // The push is along the world's axes and as long as the tree's own units say: turned into its space, and not scaled by it.
    local += (moved * mat3(placed)) / sqrt(max(dot(placed[0].xyz, placed[0].xyz), 1e-12));
}
#pragma end

`;

/** Tree from the Model shader's source. The detail layer is laid by where a surface is in the world, which is for what stands still. */
export function deriveTree(model: string): string {
    const source = modelWithoutDetail(model);
    for (const from of ['#pragma shader "Model"', '\n#pragma fragment\n']) {
        if (!source.includes(from)) throw new Error(`the Model shader no longer has what Tree is made from: ${from.trim()}`);
    }
    return source.replace('#pragma shader "Model"', () => '#pragma shader "Tree"').replace('\n#pragma fragment\n', () => `\n${PARAMS}\n#pragma fragment\n`);
}
