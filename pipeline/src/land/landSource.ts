// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  landSource.ts — a piece of country written as steps: what a `.esland` holds.
 *
 * A heightmap painted by hand is a picture nobody can read back; one made by a script is numbers nobody can look at. A land source
 * is the middle: the ground as the things it is made of (a plateau, a ridge, a river with the heights its water runs at, a road
 * that may not be steeper than it says), run in order over a grid of heights, with what each one did measured in the reply.
 * The same shape a `.esmodel` is for a mesh. Everything is in the scene's own world units; angles are degrees.
 */

import { COMBINE_MODES, type CombineMode } from './landBranch';

/** The file a land source is saved as; its heightmap and maps are written beside it. */
export const LAND_SOURCE_EXT = '.esland';

/** A place on the ground: [x, z]. */
export type Point2 = readonly [number, number];

/**
 * Where a step, a layer or a map applies, 0 to 1, every key given holding at once: by height, by slope, inside a circle or an
 * outline, by a noise of its own, by what it is near (or far from), by a layer's weight.
 */
export interface Where {
    /** Heights: only above, only below, each fading in over `feather` world units (default 2% of the land's height range). */
    above?: number;
    below?: number;
    feather?: number;
    /** Slopes, in degrees from level, each fading over 4 degrees. */
    steeper?: number;
    gentler?: number;
    /** Inside a circle, fading out over its `feather` beyond the radius. */
    within?: { at: Point2; radius: number; feather?: number };
    /** Inside a closed outline, fading out over `outlineFeather` beyond it. */
    outline?: readonly Point2[];
    outlineFeather?: number;
    /** Patches: a noise of blobs `scale` across covering about `cover` (0..1) of the ground, their edges `soft` (0..1). */
    noise?: { scale: number; cover?: number; soft?: number; seed?: number };
    /** Within `within` of the nearest river, road, lake or coast (inland of it), fading out over `fade` more. */
    near?: { what: 'river' | 'road' | 'lake' | 'coast'; within: number; fade?: number };
    /** The opposite: none of it within `within`, all of it `fade` further out. */
    far?: { what: 'river' | 'road' | 'lake' | 'coast'; within: number; fade?: number };
    /** By the weight an earlier layer has there (layers and maps only). */
    layer?: string;
    /**
     * By the water that gathers there, 0 to 1: 0 a crest, 1 where the whole land drains through, each 0.25 between sixteen times the
     * ground draining there of the one before. The foot of a long even slope is about 0.4, so `wetter: 0.5` is the gullies and
     * everything below them and `wetter: 0.7` the rivers; `drier` is the rest; each fades over 0.05. Worked out from the ground as it
     * lies, whatever made it.
     */
    wetter?: number;
    drier?: number;
    /**
     * Where the ground lies lower (`hollow`) or higher (`crest`) than the ground within `across` of it, by at least `by` (default 3% of
     * `across`): a gully, a dell and the foot of a slope are hollow; a ridge, a knoll and the lip of a cliff are crest. An even slope
     * is neither, however steep.
     */
    hollow?: { across: number; by?: number };
    crest?: { across: number; by?: number };
    /**
     * By how much of the sky the ground about a place hides from it, 0 to 1: `shaded: 0.2` is the gorges, the feet of cliffs and the
     * folds between hills, `open: 0.05` the tops and the plains; each fades over 0.04.
     */
    shaded?: number;
    open?: number;
    /**
     * By what the land's `erode`, `wear` and `crumble` steps did there, 0 to 1: `eroded` where they took ground away (1 the deepest
     * cuts, about the twentieth of the land worn most), `deposited` where they laid it down (the silt in a valley, the scree at the
     * foot of a face, the fan where a gully opens out); each fades over 0.05. Only those steps count: a river, a lake or a road
     * cut afterwards is not erosion. Rock on `eroded: 0.3` and scree or gravel on `deposited: 0.2` is how a worn land is painted.
     */
    eroded?: number;
    deposited?: number;
    /**
     * By how much snow the `snow` steps left there, 0 to 1: 0 where none lies, 1 from a quarter of the depth that fell; fades over
     * 0.1. Snow as a layer is `snowy: 0.5`, rock showing through it `not: { snowy: 0.5 }`.
     */
    snowy?: number;
    /**
     * By how hard the rock of a `wear` step's `strata` is at a place, 0 soft to 1 hard: hard and soft beds lie by turns, so
     * `hard: 0.5` is every other bed and `not: { hard: 0.5 }` the ones between. Fades over 0.1. A colour or a layer by it is
     * how beds are seen.
     */
    hard?: number;
    /**
     * None of it where this holds: a place to keep out (a town in a wood), or several, each a `where` of its own. Its edges fade as
     * its own keys say, so a clearing has as soft a rim as the circle or outline that makes it.
     */
    not?: Where | readonly Where[];
}

interface StepBase {
    id?: string;
    where?: Where;
    /**
     * The step whose ground this one works on, by its id: absent, the step before it; null, flat ground at 0, the start of a way of
     * its own.
     */
    input?: string | null;
    /**
     * What the step's chance is drawn by, in place of its place in the list: a step keeps what its seed gives it when others are
     * put in or taken out before it.
     */
    salt?: number;
    /** Kept in the source and not run: the ground passes through it, so what it does can be seen by its absence. */
    off?: boolean;
    /** Where a node editor keeps the step. */
    x?: number;
    y?: number;
}

/** A river's or a road's line: [x, z], or [x, z, y] where its height is said, or [x, z, y, width] for a river. */
export type LinePoint = readonly [number, number] | readonly [number, number, number] | readonly [number, number, number, number];

export type LandStep = StepBase & (
    | { op: 'fill'; height: number }
    | { op: 'combine'; with?: string; mode: CombineMode; amount?: number }
    | { op: 'noise'; amplitude: number; scale: number; octaves?: number; seed?: number; ridged?: number; warp?: number; worn?: number; craggy?: number }
    | { op: 'hill'; at: Point2; radius: number; height: number; flat?: number }
    | { op: 'ridge'; path: readonly Point2[]; height: number; width: number; peaks?: number; spurs?: number; straight?: boolean; seed?: number }
    | { op: 'plateau'; at?: Point2; radius?: number; outline?: readonly Point2[]; height: number; edge: number; ragged?: number; ledges?: number; tilt?: readonly [number, number]; seed?: number }
    | { op: 'lake'; name?: string; at: Point2; radius: number; level: number; depth: number; shore?: number; ragged?: number; seed?: number }
    | { op: 'river'; name?: string; path: readonly LinePoint[]; width: number; depth?: number; bank?: number; plain?: number; valley?: number; straight?: boolean; seed?: number }
    | { op: 'road'; name?: string; path: readonly LinePoint[]; width: number; grade?: number; side?: number; straight?: boolean }
    | { op: 'flatten'; at: Point2; radius: number; height?: number; falloff?: number }
    | { op: 'terrace'; step: number; sharp?: number; phase?: number; drift?: number; seed?: number }
    | { op: 'pillars'; at: Point2; radius: number; spacing: number; height: readonly [number, number]; width: readonly [number, number]; clearings?: number; ledges?: number; cluster?: number; tilt?: number; seed?: number }
    | { op: 'coast'; at?: Point2; radius?: number; outline?: readonly Point2[]; ragged?: number; beach: number; cliffs?: number; shelf?: readonly [number, number]; floor: number; seed?: number }
    | { op: 'smooth'; radius?: number; passes?: number }
    | { op: 'erode'; amount: number; fine?: boolean; seed?: number }
    | { op: 'crumble'; angle: number; amount?: number; seed?: number }
    | { op: 'snow'; above: number; depth: number; fade?: number; slide?: number }
    | { op: 'wear'; amount: number; repose?: number; silt?: number; floor?: number; deposit?: number; strata?: { thickness: number; contrast?: number; tilt?: readonly [number, number] }; seed?: number }
    | { op: 'valley'; path: readonly LinePoint[]; width: number; depth?: number; floor?: number; walls?: number; straight?: boolean; seed?: number }
    | { op: 'crater'; at: Point2; radius: number; depth: number; rim?: number }
    | { op: 'dunes'; height: number; length: number; heading?: number; seed?: number }
    | { op: 'talus'; angle: number; passes?: number }
    | { op: 'sculpt'; strokes: readonly SculptStroke[] }
    | { op: 'stream'; name?: string; from?: Point2; wetter?: number; most?: number; width: number; grow?: number; depth?: number; valley?: number; seed?: number }
    | { op: 'image'; file: string; low: number; high: number; at?: Point2; size?: readonly [number, number]; blend?: 'set' | 'add' | 'max' | 'min' }
    | { op: 'clamp'; min?: number; max?: number }
);

/** One stroke of a brush over the ground: what an author's hand does where no rule says it. */
export interface SculptStroke {
    brush: 'raise' | 'lower' | 'smooth' | 'flatten' | 'roughen';
    /** The places it passes, in order; one point is a dab. */
    points: readonly Point2[];
    radius: number;
    /** How far it moves the ground at its middle (raise, lower, roughen), or 0..1 how much of the way it goes (smooth, flatten). */
    by?: number;
    /** The height a flatten goes to; without one, the ground's own where the stroke begins. */
    height?: number;
    /** 0..1: how much of the brush's edge eases away. Default 0.7. */
    soft?: number;
}

export type LandOp = LandStep['op'];

/** One of the ground's layers: where it lies. The first is everywhere, and each later one is laid over those before it. */
export interface LandLayer { name: string; file?: string; where?: Where; amount?: number }

/**
 * A wash of colour over the ground, laid in order, each over those before it: sunlit yellow-green on the swells and a cooler green
 * in the hollows, a greyer turf up high. Written as one picture the Terrain mixes into its layers' colour (its Color Map), and a
 * Foliage can read too, so grass takes the colour of the ground it stands on. `color` is linear [r, g, b], 0 to 1.
 */
export interface LandTint { color: readonly [number, number, number]; where?: Where; amount?: number }

/** A map of numbers over the land (how many plants stand where): written as a grey picture, its Use Data. */
export interface LandMap { name: string; where?: Where; amount?: number }

/**
 * Things that stand on the land and are not ground: rock pillars, boulders, arches, ruins. A heightfield is one height at every place, so
 * it cannot hold an overhang, and on its grid a sheer face a few samples wide is a saw; what is sheer, thin or undercut is a model, and the
 * land says where each one stands. One to a cell of `spacing`, moved about in it, where `where` allows (its weight is the chance), a share
 * of `clearings` left empty; `at` adds places by hand, [x, z, scale?, turn?]. Each takes one of `models` (a mesh, with its material and colour texture if it
 * has one), a size from `scale`, a turn about upright, a lean of up to `lean` degrees, and is sunk `sink` world units (times its scale)
 * below the lowest ground within `foot` of it, so it stands in a slope and never on a corner of one.
 */
export interface LandStand {
    name: string;
    models: { mesh: string; material?: string; texture?: string }[];
    where?: Where;
    spacing?: number;
    at?: readonly (readonly number[])[];
    clearings?: number;
    scale?: readonly [number, number];
    sink?: number;
    foot?: number;
    lean?: number;
    /** Whether a body can stand on it and is stopped by it (a mesh collider each). Default true. */
    collide?: boolean;
    seed?: number;
}

/**
 * What grows on the land, a kind at a time (grass, flowers, bushes, trees): a field as thick as one of the land's `maps` says, drawn a
 * cell at a time (a Foliage). With a `mesh` it is that plant; without one it is grass of `blade` [height, width, lean?]. `count` stands in a
 * `cell` where the map is white; `near` is how far it is drawn whole, `reach` how far at all; `wash` (0..1) how much of the land's tints it takes.
 */
export interface LandPlant {
    name: string;
    /** The name of one of the land's maps: where it grows, and how thick. */
    map: string;
    mesh?: string;
    /**
     * The same plant in fewer triangles, nearest first (one or two): what stands in for it past `near`, and what a wood a kilometre off
     * is drawn from. With these the plants are placed one by one where the map lets them stand (a PlacedFoliage, each choosing its own
     * detail by how far off it is) and keep their own vertex colours; without, a mesh is drawn in whole cells by a Foliage.
     */
    lods?: string[];
    /**
     * The plant as it is drawn past its `reach`, out to three times as far: a tree's far cards, the `far.mesh` a model of a tree
     * answers. The picture they show and the material that draws them are the files written beside that mesh, unless named here.
     * Without cards a far wood is its cheapest mesh.
     */
    far?: string;
    farTexture?: string;
    farMaterial?: string;
    /** How far it is sunk in the ground, so it stands in a slope. */
    sink?: number;
    /** The picture a mesh's colours are in (a model's colour map). */
    texture?: string;
    /** A Foliage material of its own; without one a mesh with a texture gets one made for it. */
    material?: string;
    count: number;
    cell?: number;
    scale?: readonly [number, number];
    blade?: readonly number[];
    near?: number;
    reach?: number;
    wash?: number;
    /** The least a place may face up (0..1) and still grow one: lower lets plants onto slopes. */
    minUp?: number;
    shadows?: boolean;
    seed?: number;
}

export interface LandSource {
    version: 1;
    /**
     * How many world units one unit of this source's lengths is. A scene of 100 units to the metre is written in metres with `unit: 100`:
     * every length in the source (sizes, places, heights, widths, radii, the lengths inside a `where`) is multiplied by it, and nothing
     * that is not a length (a slope, a share, a count, an angle, a seed, a model's scale) is. Default 1: the source is in world units.
     * What the tools answer and ask for besides the source (a report's heights, a probe's points) is always world units.
     */
    unit?: number;
    /** The land's size along x and z, and where its middle is. */
    size: readonly [number, number];
    center?: Point2;
    /** Samples along each side: 129, 257, 513, 1025, 2049 or 4097. */
    resolution: number;
    /** The height of the sea, if the land has one: drawn in the pictures, and what a coast runs down to. */
    sea?: number;
    steps: LandStep[];
    /** The id of the step whose ground the land is; absent, the last step's. */
    output?: string;
    layers?: LandLayer[];
    maps?: LandMap[];
    tints?: LandTint[];
    /**
     * 0 to 1: how much the ground is darkened where the land about it hides the sky (a gorge, the foot of a cliff, the fold between
     * two hills). With it the bake writes how much sky every place sees as a picture, the Terrain's Occlusion Map, applied by this much.
     */
    occlusion?: number;
    /**
     * Whether the ground is written as tiles (a `.esterrain`) and not one heightmap: the Terrain then reads the tiles near where it
     * is looked at and lets go of those far off, with a coarse overview for the rest. For a land of 2049 samples a side and more.
     */
    tiles?: boolean;
    /**
     * How many times finer than the land's samples the ground is drawn close to: 2 or 4. The Terrain's cells are that much smaller
     * and the ground between samples is curved through them, so a land of 2 m samples is round at your feet where it was facets.
     * A land written as tiles is curved the same way, across its tiles.
     */
    refine?: number;
    stands?: LandStand[];
    plants?: LandPlant[];
}

/** What each op does, in the words the tool's description gives. */
export const LAND_OPS: Readonly<Record<LandOp, { fields: string; does: string }>> = {
    fill: { fields: 'height', does: 'sets the ground to one height: where a land starts' },
    combine: { fields: 'with, mode, amount?', does: 'merges step `with`\'s ground in: max, min, add, blend' },
    noise: { fields: 'amplitude, scale, octaves?, seed?, ridged?, warp?, worn?, craggy?', does: 'adds rolling ground, hills `scale` across and `amplitude` high from trough to crest; `ridged` 0..1 turns hills to sharp crests, `warp` 0..1 bends them into winding shapes, `worn` 0..1 keeps the finer hills off the steep slopes, `craggy` 0..1 sharp mountain crests' },
    hill: { fields: 'at, radius, height, flat?', does: 'adds one hill (or with a negative height a hollow), level over `flat` at its top' },
    ridge: { fields: 'path, height, width, peaks?, spurs?, straight?, seed?', does: 'raises a range along a line, `width` to each side, its crest broken into peaks (`peaks` 0..1) and its flanks into side ridges (`spurs` 0..1)' },
    plateau: { fields: 'at + radius | outline, height, edge, ragged?, ledges?, tilt?, seed?', does: 'sets a level top at `height` with a cliff `edge` wide round it; `ragged` world units bends the rim, `ledges` cuts the face into that many steps, `tilt` [per x, per z] slopes the top' },
    lake: { fields: 'name?, at, radius, level, depth, shore?, ragged?, seed?', does: 'cuts a bowl whose water stands at `level`, `depth` deep, with a rim raised to hold it' },
    river: { fields: 'name?, path, width, depth?, bank?, plain?, valley?, straight?, seed?', does: 'cuts a river along [x, z, y?, width?] points, y the height its water runs at (given at least at its ends, and never rising); a bed, banks, a flood plain `plain` wide, then walls rising `valley` per unit out, so high ground becomes a valley or a gorge. Its line is rounded through its points, as water bends (`straight: true` keeps the corners; so for a road, a valley and a ridge). Two points close together with a drop between them are a fall, and the valley below opens round its foot' },
    road: { fields: 'name?, path, width, grade?, side?, straight?', does: 'lays a way along [x, z] points no steeper than `grade` (rise over run, default 0.18, about 10 degrees), cutting and filling the ground to it with sides of slope `side`; the reply says how steep it came out and where' },
    flatten: { fields: 'at, radius, height?, falloff?', does: 'levels a round site, at the ground\'s own height there unless one is given, easing out over `falloff`' },
    terrace: { fields: 'step, sharp?, phase?, drift?, seed?', does: 'cuts slopes into ledges `step` high with faces as sheer as `sharp` (0..1); `drift` lets a ledge\'s height wander so one runs into the next' },
    pillars: { fields: 'at, radius, spacing, height, width, clearings?, ledges?, cluster?, tilt?, seed?', does: 'stands rock pillars in a round region, one a cell of `spacing`, each [lo, hi] high and wide, with a share of `clearings` left empty: a stone forest. A pillar is a sheer shaft with a level top; `ledges` (0..4) gives each that many shoulders on the way down, broken round it, so it steps out to its foot instead of standing as one tube; `cluster` (0..1) stands lower, thinner pillars against that share of them, as a massif and its splinters; `tilt` (0..1) cants the tops, each its own way. Stand them after any smoothing of the whole land, or their tops are worn to domes' },
    coast: { fields: 'at + radius | outline, ragged?, beach, cliffs?, shelf?, floor, seed?', does: 'ends the land at a shore: inside it the last `beach` units run down to the sea (ground higher than `cliffs` above the sea stays as a cliff), outside a `shelf` [width, depth] of shallows and then the bed at `floor` below the sea' },
    smooth: { fields: 'radius?, passes?', does: 'rounds the ground off: every crease and corner narrower than `radius` world units is worn to a curve that wide (default three samples), `passes` times over. Painted and stylised country is round: run it after what cuts hard edges (plateau, terrace, river, road, pillars), wide over meadow and hills, and with a `where` (gentler than 40 degrees, say) to leave the cliffs their faces' },
    erode: { fields: 'amount, fine?, seed?', does: 'lets rain wear it: gullies down the slopes and silt in the hollows, 0..1. Past 513 samples a side the rain falls on a 513 grid and the cut is laid over the whole, so a land keeps its gullies when its resolution changes; `fine: true` rains on the land\'s own grid instead, each drop running as far in world units, for gullies a few samples wide (slower: about 6 s at 1025, 25 s at 2049)' },
    snow: { fields: 'above, depth, fade?, slide?', does: 'snow above `above`, last (topic `mountains`)' },
    crumble: { fields: 'angle, amount?, seed?', does: 'loose rock falls from ground steeper than `angle` degrees and gathers below, round after round: the face is cut back and a scree cone grows at its foot, steepest at the top. `amount` (default 1) is how long it goes on, 2 about as far as it can; unlike `talus` it moves ground and keeps it, and what it lays down is `deposited`. After `wear` and `erode`' },
    wear: { fields: 'amount, repose?, silt?, floor?, deposit?, strata?, seed?', does: 'running water wears the whole land into valleys that branch: sides at `repose` degrees (38), hollows silted by `silt` (1), river valleys floored by `floor` (0.5); `deposit`, `strata`: topic `mountains`; `amount` 0.3 scores the slopes, 1 cuts deep. Before rivers and roads' },
    valley: { fields: 'path, width, depth?, floor?, walls?, straight?, seed?', does: 'cuts a dry valley or a canyon along [x, z, y?] points: a floor `floor` wide at the heights given (or `depth` under the ground as it lay), then walls rising `walls` per unit out; 3 and more is a slot canyon, 0.4 a broad dale' },
    crater: { fields: 'at, radius, depth, rim?', does: 'a bowl with a raised rim: a crater, a caldera on a hill, a sinkhole with rim 0' },
    dunes: { fields: 'height, length, heading?, seed?', does: 'lays dunes `length` from crest to crest, their gentle side to the wind from `heading` degrees and their steep side away' },
    talus: { fields: 'angle, passes?', does: 'brings ground steeper than `angle` degrees down to it: the top of a face is cut back and its foot filled, as rock that falls gathers below, so a wall becomes a scree slope a character can climb. With a `where` it tames one place and leaves the cliffs elsewhere' },
    sculpt: { fields: 'strokes', does: 'brush strokes where one particular place wants a hand: { brush: raise | lower | smooth | flatten | roughen, points: [[x, z], ...], radius, by?, height?, soft? } in order' },
    stream: { fields: 'name?, from?, wetter?, most?, width, grow?, depth?, valley?, seed?', does: 'lets water find its own way down from `from` to the sea, a lake or the edge, cutting its bed as a river does and widening by `grow` per unit run; where a hollow stops it, it cuts through. The reply gives the line it took. Without `from`: a river in every bed gathering water past `wetter` (0.7), the longest `most` (8); after `wear`' },
    image: { fields: 'file, low, high, at?, size?, blend?', does: 'lays a heightmap picture from the project over the land (or over `size` about `at`), black at `low` and white at `high`: set, add, max or min with what is there' },
    clamp: { fields: 'min?, max?', does: 'holds the ground between two heights' },
};

/** The ops as the tool's description lists them. */
export function describeLandOps(): string {
    return (Object.entries(LAND_OPS) as [LandOp, { fields: string; does: string }][]).map(([op, d]) => `${op}(${d.fields}): ${d.does}`).join('; ');
}

const RESOLUTIONS = [129, 257, 513, 1025, 2049, 4097];

/**
 * Which fields of each op are lengths: the whole of what `unit` multiplies in a step. A field not named here is a slope, a share, a count,
 * an angle or a name, and is left as written; a new field of an op is a length only once it is listed. Kept beside the ops because only
 * the kernel knows which of two fields called `scale` is a distance.
 */
const STEP_LENGTHS: Readonly<Record<LandOp, readonly string[]>> = {
    fill: ['height'],
    combine: [],
    noise: ['amplitude', 'scale'],
    hill: ['at', 'radius', 'height', 'flat'],
    ridge: ['path', 'height', 'width'],
    plateau: ['at', 'radius', 'outline', 'height', 'edge', 'ragged'],
    lake: ['at', 'radius', 'level', 'depth', 'shore', 'ragged'],
    river: ['path', 'width', 'depth', 'bank', 'plain'],
    road: ['path', 'width'],
    flatten: ['at', 'radius', 'height', 'falloff'],
    terrace: ['step'],
    pillars: ['at', 'radius', 'spacing', 'height', 'width'],
    coast: ['at', 'radius', 'outline', 'ragged', 'beach', 'cliffs', 'shelf', 'floor'],
    smooth: ['radius'],
    erode: [],
    crumble: [],
    wear: [],
    snow: ['above', 'depth', 'fade'],
    valley: ['path', 'width', 'depth', 'floor'],
    crater: ['at', 'radius', 'depth', 'rim'],
    dunes: ['height', 'length'],
    talus: [],
    sculpt: [],
    stream: ['from', 'width', 'depth'],
    image: ['low', 'high', 'at', 'size'],
    clamp: ['min', 'max'],
};

/** A number, or numbers however nested (a point, a path of points), times `k`. */
function scaled<T>(value: T, k: number): T {
    if (typeof value === 'number') return +(value * k).toFixed(6) as unknown as T;
    if (Array.isArray(value)) return value.map((v) => scaled(v, k)) as unknown as T;
    return value;
}

function whereInWorld(where: Where | undefined, k: number): Where | undefined {
    if (!where) return where;
    const w = { ...where } as Record<string, unknown>;
    for (const key of ['above', 'below', 'feather', 'outline', 'outlineFeather']) if (w[key] !== undefined) w[key] = scaled(w[key], k);
    if (where.within) w.within = { ...where.within, at: scaled(where.within.at, k), radius: scaled(where.within.radius, k), ...(where.within.feather !== undefined ? { feather: scaled(where.within.feather, k) } : {}) };
    if (where.noise) w.noise = { ...where.noise, scale: scaled(where.noise.scale, k) };
    for (const key of ['hollow', 'crest'] as const) {
        const by = where[key];
        if (by) w[key] = { across: scaled(by.across, k), ...(by.by !== undefined ? { by: scaled(by.by, k) } : {}) };
    }
    for (const key of ['near', 'far'] as const) {
        const by = where[key];
        if (by) w[key] = { ...by, within: scaled(by.within, k), ...(by.fade !== undefined ? { fade: scaled(by.fade, k) } : {}) };
    }
    if (where.not) w.not = Array.isArray(where.not) ? where.not.map((n) => whereInWorld(n, k)) : whereInWorld(where.not as Where, k);
    return w as Where;
}

/**
 * The source with every length in world units and no `unit` left: what the bake works from. The source as it was written is what is
 * saved and edited; this is worked out from it each time.
 */
export function landInWorldUnits(source: LandSource): LandSource {
    const k = source.unit ?? 1;
    if (k === 1) return source;
    const { unit: _unit, ...rest } = source;
    const steps = source.steps.map((step) => {
        const out = { ...step } as Record<string, unknown>;
        for (const key of STEP_LENGTHS[step.op] ?? []) if (out[key] !== undefined) out[key] = scaled(out[key], k);
        if (step.op === 'sculpt') {
            out.strokes = step.strokes.map((stroke) => ({
                ...stroke, points: scaled(stroke.points, k), radius: scaled(stroke.radius, k),
                // How far a raise, a lower or a roughen moves the ground is a length; how much of the way a smooth or a flatten goes is a share.
                ...(stroke.by !== undefined && (stroke.brush === 'raise' || stroke.brush === 'lower' || stroke.brush === 'roughen') ? { by: scaled(stroke.by, k) } : {}),
                ...(stroke.height !== undefined ? { height: scaled(stroke.height, k) } : {}),
            }));
        }
        // A bed's height is a length; its tilt is a rise over a run and stays.
        if (step.op === 'wear' && step.strata) out.strata = { ...step.strata, thickness: scaled(step.strata.thickness, k) };
        const where = (step as { where?: Where }).where;
        if (where) out.where = whereInWorld(where, k);
        return out as unknown as LandStep;
    });
    return {
        ...rest,
        size: scaled(source.size, k),
        ...(source.center ? { center: scaled(source.center, k) } : {}),
        ...(source.sea !== undefined ? { sea: scaled(source.sea, k) } : {}),
        steps,
        ...(source.layers ? { layers: source.layers.map((layer) => ({ ...layer, ...(layer.where ? { where: whereInWorld(layer.where, k) } : {}) })) } : {}),
        ...(source.maps ? { maps: source.maps.map((map) => ({ ...map, ...(map.where ? { where: whereInWorld(map.where, k) } : {}) })) } : {}),
        ...(source.tints ? { tints: source.tints.map((tint) => ({ ...tint, ...(tint.where ? { where: whereInWorld(tint.where, k) } : {}) })) } : {}),
        ...(source.plants ? {
            plants: source.plants.map((plant) => ({
                ...plant,
                ...(plant.cell !== undefined ? { cell: scaled(plant.cell, k) } : {}),
                ...(plant.near !== undefined ? { near: scaled(plant.near, k) } : {}),
                ...(plant.reach !== undefined ? { reach: scaled(plant.reach, k) } : {}),
                ...(plant.sink !== undefined ? { sink: scaled(plant.sink, k) } : {}),
                // A blade is [height, width, lean]: its height and width are lengths, its lean a share of its height.
                ...(plant.blade ? { blade: [scaled(plant.blade[0]!, k), scaled(plant.blade[1]!, k), ...plant.blade.slice(2)] } : {}),
            })),
        } : {}),
        ...(source.stands ? {
            stands: source.stands.map((stand) => ({
                ...stand,
                ...(stand.where ? { where: whereInWorld(stand.where, k) } : {}),
                ...(stand.spacing !== undefined ? { spacing: scaled(stand.spacing, k) } : {}),
                ...(stand.sink !== undefined ? { sink: scaled(stand.sink, k) } : {}),
                ...(stand.foot !== undefined ? { foot: scaled(stand.foot, k) } : {}),
                // A place is [x, z, scale?, turn?]: where it is is a length, how large and how turned are not.
                ...(stand.at ? { at: stand.at.map((p) => [scaled(p[0]!, k), scaled(p[1]!, k), ...p.slice(2)]) } : {}),
            })),
        } : {}),
    };
}

/** A source that cannot be built: which step, and what is wrong with it. */
export class LandBuildError extends Error {
    constructor(message: string, readonly stepIndex: number | null = null, readonly stepId: string | null = null, readonly op: string | null = null) {
        super(message);
    }
}

const isPoint = (v: unknown, least = 2): boolean => Array.isArray(v) && v.length >= least && v.every((n) => typeof n === 'number' && Number.isFinite(n));

/** Checks the shape of a land source, naming what is wrong in the terms it was written in. */
export function validateLandSource(raw: unknown): LandSource {
    if (!raw || typeof raw !== 'object') throw new LandBuildError('a land source is an object: { version: 1, size, resolution, steps }');
    const s = raw as Partial<LandSource>;
    if (s.version !== 1) throw new LandBuildError('version must be 1');
    if (s.unit !== undefined && !(typeof s.unit === 'number' && Number.isFinite(s.unit) && s.unit > 0)) throw new LandBuildError('unit is how many world units one unit of the source is: a number above 0 (100 for metres in a scene of 100 to the metre)');
    if (!isPoint(s.size) || !(s.size![0] > 0) || !(s.size![1] > 0)) throw new LandBuildError('size is [along x, along z] in world units, both above 0');
    if (s.center !== undefined && !isPoint(s.center)) throw new LandBuildError('center is [x, z]');
    if (!RESOLUTIONS.includes(s.resolution as number)) throw new LandBuildError(`resolution ${String(s.resolution)} must be one of ${RESOLUTIONS.join(', ')}`);
    if (s.refine !== undefined && ![1, 2, 4].includes(s.refine as number)) throw new LandBuildError(`refine ${String(s.refine)} must be 1, 2 or 4: how many times finer than its samples the ground is drawn close to`);
    if (!Array.isArray(s.steps) || s.steps.length === 0) throw new LandBuildError('steps must hold at least one step');
    s.steps.forEach((step, i) => {
        const at = (message: string): LandBuildError => new LandBuildError(message, i, (step as { id?: string })?.id ?? null, (step as { op?: string })?.op ?? null);
        if (!step || typeof step !== 'object') throw at(`step ${i} is not an object`);
        if (!(step.op in LAND_OPS)) throw at(`step ${i} has no op "${String((step as { op?: unknown }).op)}"; there are ${Object.keys(LAND_OPS).join(', ')}`);
        if ((step.op === 'river' || step.op === 'road' || step.op === 'ridge' || step.op === 'valley') && (!Array.isArray(step.path) || step.path.length < 2 || !step.path.every((p) => isPoint(p)))) {
            throw at(`${step.op} wants a path of at least two [x, z] points`);
        }
    });
    const made = new Set<string>();
    (s.steps as readonly LandStep[]).forEach((step, i) => {
        const at = (why: string): LandBuildError => new LandBuildError(`step ${i} (${step.op}): ${why}`, i, step.id ?? null, step.op);
        const earlier = (id: unknown, field: string): void => {
            if (typeof id !== 'string' || !made.has(id)) throw at(`\`${field}\` names "${String(id)}", which is not the id of a step before it${made.size ? ` (${[...made].join(', ')})` : ''}`);
        };
        if (step.input !== undefined && step.input !== null) earlier(step.input, 'input');
        if (step.op === 'combine') {
            if (step.with !== undefined) earlier(step.with, 'with');
            if (!COMBINE_MODES.includes(step.mode)) throw at(`\`mode\` is ${COMBINE_MODES.join(', ')}, not "${String(step.mode)}"`);
        }
        if (step.id !== undefined) {
            if (made.has(step.id)) throw at(`two steps have the id "${step.id}"`);
            made.add(step.id);
        }
    });
    if (s.output !== undefined && !made.has(s.output)) throw new LandBuildError(`\`output\` names "${String(s.output)}", which is not the id of a step`);
    const names = new Set<string>();
    for (const layer of s.layers ?? []) {
        if (!layer || typeof layer.name !== 'string' || !layer.name) throw new LandBuildError('every layer has a name');
        if (names.has(layer.name)) throw new LandBuildError(`two layers are named "${layer.name}"`);
        names.add(layer.name);
    }
    if ((s.layers?.length ?? 0) > 8) throw new LandBuildError(`a ground draws 8 layers at most; this names ${s.layers!.length}`);
    for (const map of s.maps ?? []) {
        if (!map || typeof map.name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(map.name)) throw new LandBuildError('every map has a name of lower-case letters, digits and dashes: it names a file');
    }
    const grown = new Set<string>(), mapped = new Set((s.maps ?? []).map((m) => m.name));
    for (const plant of s.plants ?? []) {
        if (!plant || typeof plant.name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(plant.name)) throw new LandBuildError('every plant has a name of lower-case letters, digits and dashes');
        if (grown.has(plant.name)) throw new LandBuildError(`two plants are named "${plant.name}"`);
        grown.add(plant.name);
        if (typeof plant.map !== 'string' || !mapped.has(plant.map)) throw new LandBuildError(`plant "${plant.name}" grows by the map "${String(plant.map)}", which the land does not have: \`maps\` names ${[...mapped].join(', ') || 'none'}`);
        if (!(Number(plant.count) > 0)) throw new LandBuildError(`plant "${plant.name}" wants a \`count\`: how many stand in a cell where its map is white`);
        if (plant.mesh === undefined && !(Array.isArray(plant.blade) && plant.blade.length >= 2)) throw new LandBuildError(`plant "${plant.name}" is a \`mesh\` (a model), or grass of \`blade\`: [height, width, lean?]`);
    }
    const stood = new Set<string>();
    for (const stand of s.stands ?? []) {
        if (!stand || typeof stand.name !== 'string' || !stand.name) throw new LandBuildError('every stand has a name');
        if (stood.has(stand.name)) throw new LandBuildError(`two stands are named "${stand.name}"`);
        stood.add(stand.name);
        if (!Array.isArray(stand.models) || stand.models.length === 0 || stand.models.some((m) => !m || typeof m.mesh !== 'string' || !m.mesh)) {
            throw new LandBuildError(`stand "${stand.name}" wants \`models\`: [{ mesh, material?, texture? }], the meshes it stands (a model_write answers mesh, material and colorMap: the last is its texture)`);
        }
        if (!(Number(stand.spacing) > 0) && !(Array.isArray(stand.at) && stand.at.length > 0)) throw new LandBuildError(`stand "${stand.name}" wants a \`spacing\` (one to a cell that wide) or places \`at\`: [[x, z], ...]`);
    }
    return s as LandSource;
}

export type LandEdit =
    | { op: 'set'; step: number | string; fields: Record<string, unknown> }
    | { op: 'insert'; step: LandStep; before?: number | string; after?: number | string }
    | { op: 'remove'; step: number | string }
    | { op: 'settings'; fields: Partial<Pick<LandSource, 'size' | 'center' | 'resolution' | 'sea' | 'unit' | 'layers' | 'maps' | 'tints' | 'occlusion' | 'tiles' | 'refine' | 'stands' | 'plants'>> };

/** A source with edits applied, in order: what land_edit does. A step is named by its id or its index. */
export function applyLandEdits(source: LandSource, edits: readonly LandEdit[]): LandSource {
    const out: LandSource = { ...source, steps: source.steps.map((s) => ({ ...s })) };
    const find = (ref: number | string): number => {
        const i = typeof ref === 'number' ? ref : out.steps.findIndex((s) => s.id === ref);
        if (!Number.isInteger(i) || i < 0 || i >= out.steps.length) throw new LandBuildError(`there is no step ${JSON.stringify(ref)}; there are ${out.steps.length}${out.steps.some((s) => s.id) ? ` (ids: ${out.steps.map((s) => s.id).filter(Boolean).join(', ')})` : ''}`);
        return i;
    };
    for (const edit of edits) {
        if (edit.op === 'set') {
            const i = find(edit.step);
            const next = { ...out.steps[i] } as Record<string, unknown>;
            for (const [key, value] of Object.entries(edit.fields)) {
                if (value === null) delete next[key];
                else next[key] = value;
            }
            out.steps[i] = next as unknown as LandStep;
        } else if (edit.op === 'insert') {
            const at = edit.before !== undefined ? find(edit.before) : edit.after !== undefined ? find(edit.after) + 1 : out.steps.length;
            out.steps.splice(at, 0, edit.step);
        } else if (edit.op === 'remove') {
            out.steps.splice(find(edit.step), 1);
        } else if (edit.op === 'settings') {
            for (const [key, value] of Object.entries(edit.fields)) {
                if (value === null) delete (out as unknown as Record<string, unknown>)[key];
                else (out as unknown as Record<string, unknown>)[key] = value;
            }
        } else {
            throw new LandBuildError(`an edit's op is set, insert, remove or settings, not "${String((edit as { op?: unknown }).op)}"`);
        }
    }
    return out;
}
