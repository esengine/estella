// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  modelSource.ts — `.esmodel`: a model as the steps that build it.
 *
 *        The file a person or an agent edits. The `.esmesh` beside it is what a scene
 *        draws, and it can always be made again from this. Steps rather than vertices
 *        because that is what can be changed afterwards: making a door wider is one
 *        number here, and everything built on top of the door follows it.
 *
 *        Every step is checked against the table below before anything runs. An
 *        unknown field is an error, not a thing ignored: a misspelt `widht` that
 *        builds without complaint is a shape quietly using the default.
 */
import * as ops from './modelOps';
import { organic } from './organic';
import { booleanOp } from './booleans';
import { fractureOp } from './fracture';
import { uvStep } from './modelUv';
import { lathe, loft } from './surfaces';
import { checkRows, checkTurnaround, turnaround } from './turnaround';
import { cage, checkColors, checkLoops } from './cage';
import { checkFabric, checkGrid, fabric } from './fabric';
import { checkPortrait, portrait } from './portrait';
import { subdivide } from './subdivide';
import { decimate, triangleCount } from './decimate';
import { displace, DISPLACE_PATTERNS } from './displace';
import { checkStain, stain, type StainParams } from './stain';
import { panels } from './panels';
import { tree } from './tree';
import { rock, type RockParams } from './rock';
import { outcrop, type OutcropParams } from './outcrop';
import { sculpt } from './sculpt';
import { garment } from './garment';
import { cloth } from './cloth';
import { poseStep } from './pose';
import { HUMANOID_TAGS, humanoid, humanoidJoints, type HumanoidBuild } from './humanoid';
import { PERSON_TAGS, person, personRigJoints, type PersonParams } from './person';
import { VIEW_NAMES } from './surfaceLine';
import { cardsOnly, hair, hasCards, type HairSway } from './hair';
import { scatter } from './scatter';
import { strip } from './strip';
import { expandSteps, ModelExpandError, needsExpanding } from './modelExpand';
import { checkAnimations, checkController, checkRig, checkShapes, resolveJoints, type AnimationSource, type ControllerSource, type RigSource, type ShapeSource } from './rig';
import { compact, selectFaces, type Face, type FaceSelector, type PolyMesh, type Vec3 } from './polyMesh';
import { isTextureRecipePath } from '../../../sdk/src/asset/textureRecipePath';

export const MODEL_SOURCE_VERSION = 1;
export const MODEL_SOURCE_EXT = '.esmodel';

export interface ModelStep {
    /** What later edits call this step. Optional, and unique when given. */
    id?: string;
    op: string;
    [param: string]: unknown;
}

export interface ModelSource {
    version: number;
    /** Faces meeting flatter than this (degrees) share a smooth normal; 0 draws every face flat. Default 30. */
    smoothAngle?: number;
    /** World units one texture repeat covers. Default 1. */
    uvScale?: number;
    /** Lay the base UV out so no two triangles share texels: for a texture painted for this one model, where tiling is not wanted. */
    uvAtlas?: boolean;
    /** Other models this one wears: each a prefab, carried at a joint. */
    attach?: ModelAttachment[];
    /** Bones through a hair model's cards, which swing as the game runs. */
    hairSway?: HairSway;
    /** What every face is made of until a `paint` or `stain` says otherwise. */
    material?: ModelMaterial;
    /** Carries a denser state of the steps onto the final surface as a normal map. It lays the base UV out as uvAtlas does. */
    normalBake?: NormalBakeSource;
    /** Joints: the mesh is skinned to them, with weights found from the surface. */
    rig?: RigSource;
    /** Clips moving the rig's joints, each written as an `.estimeline`. */
    animations?: AnimationSource[];
    /** Shapes the mesh can blend toward: expressions, a mouth. */
    shapes?: ShapeSource[];
    /** Which clip plays when: an `.esanimator` the prefab's Animator runs. */
    controller?: ControllerSource;
    /**
     * Numbers and points named once, for the sums in the steps: `{ "length": 1.9, "tip": [0, 2, 0] }`. A value written
     * `"=length * 0.4"` is worked out from them, and a later name may use an earlier one.
     */
    params?: Record<string, unknown>;
    /** As well as the ops, a step may be `repeat` (its `steps` once for each row of `over`, or `count` times) or `let` (names for the steps after it). */
    steps: ModelStep[];
}

export interface ModelMaterial {
    /** 0 is a mirror, 1 is chalk. Default 1. */
    roughness?: number;
    /** 0 is anything else, 1 is metal. Default 0. */
    metallic?: number;
    /** What a colour's alpha means. `cutout` is solid or nothing, by `cutoff`: leaves, lace, torn edges. `blend` lets through what is behind: glass, gauze. Default neither. */
    alpha?: 'cutout' | 'blend';
    /** Below this a `cutout` is a hole. Default 0.5. */
    cutoff?: number;
    /** How much light comes through from behind, 0..1: a leaf, a petal, paper, a tent. What is thin glows where the sun is beyond it. Default 0. */
    translucency?: number;
    /** How much of the wind a tree takes, 0..1: 1 (default) sways as the weather blows, 0 stands still and keeps a lightmap's uv. */
    wind?: number;
    coat?: number;
    coatRoughness?: number;
    /** Light it gives off, linear [r, g, b], past 1 for what glows and blooms: fire, a lit window. With a colour bake, multiplied by the paint. */
    emissive?: readonly number[];
    /**
     * A picture the faces read where their mapping puts it, by project path: a leaf drawn with image_write, its alpha
     * the leaf's outline under `alpha: "cutout"`. A `strip` lays it from root to tip; other faces take it by their `uv`.
     */
    texture?: string;
    /**
     * Grain that repeats, for what is large: a grey picture of a surface by project path, laid over the model again every `size` units of
     * the scene from the three sides of the world. A model has one picture of its own, and on a rock the size of a house that is a blur
     * from beside it. `strength` (0..1, default 0.5) is how much it varies the colour, `bump` (0..2, default 0.5) how much it tilts the light.
     * On a rock, `strength` and `bump` alone (no `texture`, no `size`) tune the grain the rock is given instead of laying another.
     */
    detail?: { texture?: string; size?: number; strength?: number; bump?: number };
    /**
     * Fades the model into the ground it stands on, as the Ground Blend shader does: up to `blend` scene units above where it meets
     * what is behind it, its colour turns to that ground's, so a rock or a wall does not end in a hard line round its foot. `noise`
     * (0..1, default 0.5) is how far the edge of the fade wanders, `noiseScale` (scene units, default 40) the size of its wander. On a
     * tree it is the Tree Ground shader, and the far cards go without it. Not on hair or a blended material.
     */
    ground?: { blend: number; noise?: number; noiseScale?: number };
}

export interface ModelAttachment {
    /** The joint it follows. */
    joint: string;
    /** The prefab, by project path, built in this model's own space. */
    prefab: string;
}

export interface NormalBakeOcclusion {
    /** How far a ray looks, in model units. Default about 6% of the model's diagonal. */
    reach?: number;
    /** Rays a texel, more for less noise. Default 25. */
    samples?: number;
    /** Pixels along a side of the map. Default a quarter of `size`, 128 to 512. */
    size?: number;
    /** How much it darkens, 0..1. Default 1. */
    strength?: number;
}

export interface NormalBakeSource {
    /** The step whose result holds the detail. Default: what the last `decimate` started from. */
    from?: string;
    /** Pixels along a side of the map, a power of two from 64 to 4096. Default 1024. */
    size?: number;
    /** How far from the final surface to look for the dense one, in model units. Default a twentieth of the diagonal. */
    distance?: number;
    /** Also writes the dense surface's paint as a base colour map, leaving the mesh's own vertex colours white. */
    color?: boolean;
    /** Also writes the dense surface's roughness and metal as a map. */
    surface?: boolean;
    /** Also works out how much of the sky each place on the dense surface sees: dark in creases, where ambient light does not reach. */
    occlusion?: boolean | NormalBakeOcclusion;
}

type Kind = 'grid' | 'rows' | 'loops' | 'colors' | 'number' | 'integer' | 'boolean' | 'string' | 'vec3' | 'number|vec3' | 'number|vec2' | 'number|numbers'
    | 'color' | 'points' | 'faces' | 'edges' | 'axis' | 'pivot' | 'parts' | 'noise' | 'sections' | 'section' | 'vec3s' | 'numbers' | 'operation' | 'uvmode' | 'number|vec2only' | 'vec2' | 'pattern' | 'near' | 'where' | 'guides' | 'line' | 'view' | 'strokes' | 'loose' | 'cuts' | 'build' | 'angles' | 'reaches' | 'levels' | 'sliders' | 'lashes' | 'clothPanels' | 'clothSeams' | 'clothTacks' | 'clothTies' | 'offsets';

interface OpSpec {
    params: Record<string, Kind>;
    required: readonly string[];
    run: (mesh: PolyMesh, params: never) => PolyMesh;
    /** One line on what it does, for the catalog a tool description quotes. */
    says: string;
}

/** A rock is one stone, and with a `form` an outcrop of several (outcrop.ts): one step to a caller, as both are rock. */
function rockStep(mesh: PolyMesh, p: RockParams & Partial<OutcropParams>): PolyMesh {
    if (p.form !== undefined) {
        for (const key of ['flat', 'chipSize'] as const) if (p[key] !== undefined) throw new Error(`${key} is one stone's, and a ${p.form} is several: leave it out`);
        return outcrop(mesh, p as OutcropParams);
    }
    for (const key of ['count', 'opening', 'merge'] as const) if (p[key] !== undefined) throw new Error(`${key} goes with \`form\`: a pile, an arch, an overhang, a stack or a wall`);
    return rock(mesh, p);
}

const PLACED = { at: 'vec3', tag: 'string', color: 'color' } as const;

/** Every op a step may name. Add one here and validation, the docs line and the build all know it. */
export const MODEL_OPS: Record<string, OpSpec> = {
    box: { params: { size: 'number|vec3', ...PLACED }, required: ['size'], run: ops.box as OpSpec['run'], says: 'adds a box centred on `at`' },
    turnaround: { params: { origin: 'vec3', unitsPerPixel: 'number', rows: 'rows', sides: 'integer', cap: 'boolean', ...PLACED }, required: ['origin', 'unitsPerPixel', 'rows'], run: turnaround as OpSpec['run'], says: 'traces level rings from front and right-facing profile drawings using pixel origin [front centre, floor, side centre] and top-down rows [y, left, right, back, front], sides a multiple of four, cap false for cloth' },
    cage: { params: { vertices: 'vec3s', loops: 'loops', colors: 'colors', smooth: 'boolean', smoothColor: 'boolean', ...PLACED }, required: ['vertices', 'loops'], run: cage as OpSpec['run'], says: 'adds a control mesh of [x, y, z] vertices and outward counterclockwise index loops, one linear RGB(A) a face if coloured; smoothColor blends it at shared vertices' },
    fabric: { params: { grid: 'grid', divisions: 'vec2', closed: 'boolean', thickness: 'number', lining: 'color', endColor: 'color', smoothColor: 'boolean', hem: 'number', trim: 'color', ...PLACED }, required: ['grid'], run: fabric as OpSpec['run'], says: 'a cloth panel through rows of [x, y, z] points, with optional wrap, lining and hem; smoothColor blends the endColor gradient' },
    portrait: { params: { at: 'vec3', height: 'number', neck: 'number', realism: 'number', tag: 'string', skin: 'color', irisColor: 'color', eyeWidth: 'number', eyeHeight: 'number', eyeTilt: 'number', eyeSpacing: 'number', iris: 'number', pupil: 'number', brow: 'number', cheeks: 'number', jaw: 'number', chin: 'number', nose: 'number', mouthWidth: 'number', smile: 'number', blush: 'number', lipColor: 'number', irisTone: 'number', eyeArc: 'number', lowerLid: 'number', gazeX: 'number', gazeY: 'number', eyeliner: 'number', glint: 'number', noseBridge: 'number', noseWidth: 'number', noseLength: 'number', tipWidth: 'number', nostril: 'number', faceSoftness: 'number', mouthY: 'number', upperLip: 'number', lowerLip: 'number', cupidBow: 'number', lipDepth: 'number', lipPart: 'number', smileBias: 'number', lipEdge: 'number', lipGloss: 'number', lipLine: 'number', neckWidth: 'number', browArch: 'number', skinGloss: 'number', eyeballs: 'number', makeup: 'number' }, required: [], run: portrait as OpSpec['run'], says: 'sculpts a head around the eyes, controls -1..1' },
    plane: { params: { size: 'number|vec2', ...PLACED }, required: ['size'], run: ops.plane as OpSpec['run'], says: 'adds a flat XZ rectangle facing up' },
    cylinder: { params: { radius: 'number', height: 'number', radiusTop: 'number', sides: 'integer', ...PLACED }, required: ['radius', 'height'], run: ops.cylinder as OpSpec['run'], says: 'adds an upright cylinder; `radiusTop` tapers it' },
    cone: { params: { radius: 'number', height: 'number', sides: 'integer', ...PLACED }, required: ['radius', 'height'], run: ops.cone as OpSpec['run'], says: 'adds an upright cone' },
    sphere: { params: { radius: 'number', rings: 'integer', sides: 'integer', ...PLACED }, required: ['radius'], run: ops.sphere as OpSpec['run'], says: 'adds a sphere' },
    prism: { params: { points: 'points', height: 'number', ...PLACED }, required: ['points', 'height'], run: ops.prism as OpSpec['run'], says: 'stands a floor plan of [x, z] points up to `height`' },
    lathe: { params: { profile: 'points', sides: 'integer', arc: 'number', closed: 'boolean', curve: 'integer', axis: 'axis', ...PLACED }, required: ['profile'], run: lathe as unknown as OpSpec['run'], says: 'turns a half-outline of [distance from axis, height] round an axis: a vase, a glass, a column' },
    loft: { params: { sections: 'sections', path: 'vec3s', section: 'section', scales: 'numbers', sides: 'integer', closed: 'boolean', curve: 'integer', up: 'vec3', ...PLACED }, required: [], run: loft as unknown as OpSpec['run'], says: 'joins cross-sections along a path: a pipe, a handle, a bottle, a hull; `up` says which way a section stands where the path starts' },
    strip: { params: { path: 'vec3s', width: 'number', widths: 'numbers', up: 'vec3', cup: 'number', twist: 'number', curve: 'integer', region: 'numbers', ...PLACED }, required: ['path', 'width'], run: strip as unknown as OpSpec['run'], says: 'carries a flat band along a `path`, `width` wide and shaped by `widths` from root to tip, its face to `up`, folded by `cup`: a leaf, a blade of grass, a ribbon. It has no thickness and both sides draw; a picture lies along it root to tip (`region` for one of a sheet), which with `material.texture` and `alpha` gives it the picture\'s outline' },
    organic: { params: { parts: 'parts', resolution: 'integer', blend: 'number', noise: 'noise', at: 'vec3', tag: 'string', color: 'color' }, required: ['parts'], run: organic as unknown as OpSpec['run'], says: 'adds one continuous skin over a body of parts that melt into each other' },
    tree: { params: { height: 'number', shape: 'string', species: 'string', levels: 'levels', fork: 'number', taper: 'number', flare: 'number', leafShape: 'string', trunk: 'number', lean: 'number', limbs: 'integer', spread: 'number', crown: 'number', detail: 'integer', leaves: 'string', seed: 'integer', bark: 'color', barkStyle: 'string', leaf: 'color', at: 'vec3' }, required: ['height'], run: tree as unknown as OpSpec['run'], says: 'grows a whole tree `height` tall, its foot at y 0, by `species` or by `levels` of its own, tagged `bark` and `leaf`; `detail` 2, 1 and 0 are the same tree coarser. The tree guide has the rest' },
    rock: { params: { size: 'number|vec3', kind: 'string', form: 'string', count: 'integer', opening: 'number', merge: 'number', cuts: 'integer', blocky: 'number', wear: 'number', strata: 'number', layers: 'number', tilt: 'number', chips: 'number', chipSize: 'number', lumps: 'number', rough: 'number', flat: 'number', sink: 'number', detail: 'integer', seed: 'integer', color: 'color', tones: 'number', moss: 'number', mossColor: 'color', at: 'vec3', tag: 'string' }, required: ['size'], run: rockStep as unknown as OpSpec['run'], says: 'makes a rock `size` across, part under y 0: one stone of a `kind` or, with `form`, several as a pile, arch, overhang, stack or wall. The rock guide has the rest' },
    humanoid: { params: { height: 'number', head: 'number', shoulders: 'number', chest: 'number', waist: 'number', hips: 'number', limbs: 'number', resolution: 'integer', eyes: 'string', skin: 'color', sclera: 'color', iris: 'color', lips: 'color', tag: 'string' }, required: [], run: humanoid as unknown as OpSpec['run'], says: 'adds a whole person standing in an A-pose, facing +z with feet on y 0, whole from every side, with fingers, a face and ears; `rig: { humanoid: {...} }` gives bones that fit the same build' },
    person: { params: { data: 'string', gender: 'number', age: 'number', muscle: 'number', weight: 'number', height: 'number', proportions: 'number', cup: 'number', firmness: 'number', african: 'number', asian: 'number', caucasian: 'number', details: 'sliders', strokes: 'strokes', offsets: 'offsets', skin: 'color', sclera: 'color', iris: 'color', lips: 'color', painted: 'boolean', lashes: 'lashes', tag: 'string' }, required: [], run: person as unknown as OpSpec['run'], says: 'adds a real person\'s body from the MakeHuman template, standing in an A-pose facing +z with feet on y 0: sex, age in years, build and origin as numbers, and the face\'s sliders in `details`; `rig: { person: {...} }` gives bones that fit the same body, under a humanoid\'s names' },
    garment: { params: { faces: 'faces', ease: 'number', relax: 'number', loose: 'loose', cut: 'cuts', thickness: 'number', hide: 'boolean', color: 'color', tag: 'string' }, required: ['faces'], run: garment as unknown as OpSpec['run'], says: 'makes clothes from a piece of the surface already there: relaxed, stood off by `ease`, `loose` for a bell sleeve, `cut` for a hem, with a thickness; they fit from every side and move with the same bones' },
    cloth: { params: { panels: 'clothPanels', seams: 'clothSeams', tacks: 'clothTacks', ties: 'clothTies', over: 'faces', cell: 'number', steps: 'integer', gap: 'number', soft: 'number', grip: 'number', thickness: 'number', color: 'color', tag: 'string' }, required: ['panels'], run: cloth as unknown as OpSpec['run'], says: 'makes loose clothes the way they are made: flat `panels` drawn as outlines and stood in front of or behind the body, `seams` naming the edges sewn together, then let fall onto what is there, with `ties` for a belt or a cuff; folds and hang come from the cloth' },
    pose: { params: { humanoid: 'build', rotate: 'angles', move: 'angles', reach: 'reaches', rigid: 'string' }, required: ['humanoid'], run: poseStep as unknown as OpSpec['run'], says: 'holds what is there in a pose, by a humanoid\'s bones: for a still, as a character in a game takes hers from a clip' },
    transform: { params: { faces: 'faces', translate: 'vec3', rotate: 'vec3', scale: 'number|vec3', pivot: 'pivot' }, required: [], run: ops.transform as OpSpec['run'], says: 'moves the vertices of the faces (default all): scaling a top face in makes a roof' },
    array: { params: { faces: 'faces', count: 'integer', offset: 'vec3', rotate: 'vec3', pivot: 'pivot', tag: 'string' }, required: ['count'], run: ops.array as OpSpec['run'], says: 'repeats the faces, `count` including the original' },
    mirror: { params: { faces: 'faces', axis: 'axis', at: 'number', keep: 'boolean', tag: 'string' }, required: ['axis'], run: ops.mirror as OpSpec['run'], says: 'adds a reflection across `axis` = `at`' },
    extrude: { params: { faces: 'faces', distance: 'number', direction: 'vec3', individual: 'boolean', tag: 'string', sideTag: 'string' }, required: ['faces', 'distance'], run: ops.extrude as OpSpec['run'], says: 'pushes faces out along their normals, walls joining them to where they were; negative recesses' },
    inset: { params: { faces: 'faces', amount: 'number', tag: 'string' }, required: ['faces', 'amount'], run: ops.inset as OpSpec['run'], says: 'adds a smaller copy inside each face; `tag` names that copy' },
    bevel: { params: { edges: 'edges', width: 'number', round: 'integer', tag: 'string' }, required: ['edges', 'width'], run: ops.bevel as OpSpec['run'], says: 'chamfers edges, mitring where they meet; `round` 1..3 rounds them off' },
    slice: { params: { faces: 'faces', axis: 'axis', at: 'number|numbers' }, required: ['axis', 'at'], run: ops.slice as OpSpec['run'], says: 'cuts faces across planes, making the seams a window sits between' },
    boolean: { params: { operation: 'operation', with: 'faces', from: 'faces', keep: 'boolean', tag: 'string', color: 'color' }, required: ['operation', 'with'], run: booleanOp as unknown as OpSpec['run'], says: 'cuts or joins closed solids: subtract `with` from `from` makes a real hole' },
    fracture: { params: { faces: 'faces', pieces: 'integer', seed: 'integer', at: 'vec3', focus: 'number', tag: 'string', color: 'color' }, required: ['pieces'], run: fractureOp as unknown as OpSpec['run'], says: 'cuts a closed solid into `pieces` (2..64) that fit together with no gap, smaller round `at` by `focus`; the cut faces are tagged `tag` (default "inside"). It is still drawn whole; each piece is also written as a mesh of its own, for a game to let go when the thing breaks' },
    subdivide: { params: { faces: 'faces', levels: 'integer', crease: 'number' }, required: [], run: subdivide as unknown as OpSpec['run'], says: 'rounds whole shells into smooth surfaces, keeping edges sharper than `crease` degrees' },
    displace: { params: { faces: 'faces', near: 'near', pattern: 'pattern', amplitude: 'number', scale: 'number', octaves: 'integer', seed: 'integer', stretch: 'vec3', warp: 'number', width: 'number', count: 'integer', axis: 'axis', mirror: 'axis', detail: 'number', along: 'vec3', long: 'number' }, required: ['pattern', 'amplitude', 'scale'], run: ((mesh: PolyMesh, params: never) => displace(mesh, params)) as OpSpec['run'], says: 'pushes fine detail along the surface normal, splitting faces as far as the pattern needs: bumps, wrinkles, cracks, scales, pores, ribs, weave, scratches, pleats or folds' },
    hair: { params: { faces: 'faces', count: 'integer', length: 'number', guides: 'guides', gather: 'number', width: 'number', segments: 'integer', droop: 'number', comb: 'vec3', spread: 'number', uneven: 'number', wave: 'number', taper: 'number', seed: 'integer', color: 'color', tipColor: 'color', tag: 'string' }, required: ['faces'], run: hair as unknown as OpSpec['run'], says: 'grows cards of hair from these faces, falling around what is there, or along `guides` for a ponytail or a fringe; run it again for another layer, and only the cards are kept' },
    scatter: { params: { source: 'faces', count: 'integer', faces: 'faces', path: 'vec3s', within: 'vec3s', scale: 'number|numbers', taper: 'number', sizes: 'numbers', rows: 'integer', sweep: 'number|numbers', lift: 'number|numbers', up: 'vec3', spin: 'number', tilt: 'number', colors: 'vec3s', keep: 'boolean', seed: 'integer', tag: 'string' }, required: ['source', 'count'], run: scatter as unknown as OpSpec['run'], says: 'puts copies of the `source` faces across `faces`, along a `path` or through a box `within`, each sized, turned and coloured at random: feathers, rivets, the lights of a far city. Along a `path`, `rows` 1 or 2 stands them off it in a row or in pairs, `sweep` degrees from the way it runs and `lift` out of the plane, their +z facing `up`, sized by `sizes` from start to end: the leaflets of a frond, the barbs of a feather' },
    stain: { params: { faces: 'faces', near: 'near', line: 'line', hard: 'boolean', color: 'color', roughness: 'number', metallic: 'number', alpha: 'number', amount: 'number', pattern: 'pattern', scale: 'number', octaves: 'integer', seed: 'integer', stretch: 'vec3', warp: 'number', width: 'number', axis: 'axis', mirror: 'axis', threshold: 'number', softness: 'number', where: 'where', reach: 'number', facing: 'vec3', detail: 'number', texel: 'boolean', fray: 'number', glow: 'number' }, required: [], run: ((mesh: PolyMesh, params: never) => stain(mesh, params)) as OpSpec['run'], says: 'lays colour, `roughness`, `metallic` or `alpha` over the surface by a pattern, by shape (`where`: cavity for dirt in what is sunken, edges for wear on what stands out), by which way it faces, around a spot, or along a `line`: pupils, eyelids, seams, moss, grime. `texel` lays it texel by texel on the map a normalBake with `color` or `surface` writes. With `where` and a `pattern`, `fray` 0..1 moves the worn line by the pattern instead of cutting holes in it' },
    panels: { params: { faces: 'faces', size: 'number', uneven: 'number', gap: 'number', height: 'number|vec2only', bevel: 'number', tones: 'number', along: 'vec3', seed: 'integer', tag: 'string' }, required: ['faces', 'size'], run: panels as unknown as OpSpec['run'], says: 'cuts flat faces into plates about `size` across (`uneven` 0..1), a `gap` between them, each stood `height` out (or [lowest, highest]; negative sinks), a `bevel` round its top, `tones` 0..1 apart in paint. Plates are tagged `tag` (default "panel"), their sides `tag`Side, and seams keep the tag of the face. Goes before a `decimate`; `normalBake` carries it' },
    sculpt: { params: { faces: 'faces', from: 'view', strokes: 'strokes', detail: 'number', mirror: 'string', carry: 'faces' }, required: ['strokes'], run: sculpt as unknown as OpSpec['run'], says: 'works a surface stroke by stroke where one particular fold or hollow goes: `press` along a line, `move`, `inflate`, `smooth`, `flatten` to a plane, `pinch` to a line; `from` takes places in the two axes of a view, as read off a picture; `mirror` "x" makes each stroke on both sides; `carry` faces ride on the worked surface' },
    decimate: { params: { from: 'string', faces: 'faces', ratio: 'number', triangles: 'integer', error: 'number' }, required: [], run: decimate as unknown as OpSpec['run'], says: 'leaves fewer triangles over the same surface: `ratio` to keep or `triangles` to end with, stopping sooner if the surface would move more than `error` (default 0.02) of its size; `from` thins the surface as it stood after that step, before its fine detail' },
    uv: { params: { faces: 'faces', mode: 'uvmode', axis: 'string', at: 'vec3', scale: 'number|vec2only', repeat: 'number|vec2only', offset: 'vec2', rotate: 'number' }, required: ['mode'], run: uvStep as unknown as OpSpec['run'], says: 'sets how faces take a texture: box, planar, cylinder or sphere' },
    delete: { params: { faces: 'faces' }, required: ['faces'], run: ops.deleteFaces as OpSpec['run'], says: 'removes faces, leaving a hole' },
    paint: { params: { faces: 'faces', color: 'color', roughness: 'number', metallic: 'number', glow: 'number' }, required: ['faces'], run: ops.paint as OpSpec['run'], says: 'sets vertex colour: linear [r, g, b] in 0..1, multiplied into the material; and how `roughness` and `metallic` a surface is, 0..1; `glow` 0..1 is the share of the material `emissive` they give off, baked as a map by a normalBake with `color`' },
    tag: { params: { faces: 'faces', tag: 'string' }, required: ['faces', 'tag'], run: ops.tagFaces as OpSpec['run'], says: 'names faces for later steps' },
    weld: { params: { distance: 'number' }, required: [], run: ops.weld as OpSpec['run'], says: 'merges coincident vertices and removes the back-to-back faces that leaves' },
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNums = (v: unknown, n?: number): boolean => Array.isArray(v) && (n === undefined || v.length === n) && v.every(isNum);

const FACE_KEYS = new Set(['tag', 'facing', 'tolerance', 'within', 'extreme', 'any', 'not']);
const EDGE_KEYS = new Set(['of', 'between', 'along', 'within', 'sharp']);
const AXIS_NAMES = new Set(['+x', '-x', '+y', '-y', '+z', '-z']);

function checkBox(box: unknown): string | null {
    if (typeof box !== 'object' || box === null) return 'must be { min?, max? }';
    for (const [key, value] of Object.entries(box)) {
        if (key !== 'min' && key !== 'max') return `has an unknown key "${key}"; it takes min and max`;
        if (!Array.isArray(value) || value.length !== 3 || !value.every((v) => v === null || isNum(v))) return `${key} must be [x, y, z], null for an open axis`;
    }
    return null;
}

/** What is wrong with a face selector, or null. */
function checkFaces(sel: unknown): string | null {
    if (typeof sel === 'string') return null;
    if (typeof sel !== 'object' || sel === null || Array.isArray(sel)) return 'must be "all", an axis like "+y", a tag, or an object';
    const s = sel as Record<string, unknown>;
    for (const key of Object.keys(s)) if (!FACE_KEYS.has(key)) return `has an unknown key "${key}"; it takes ${[...FACE_KEYS].join(', ')}`;
    if (s.facing !== undefined && !(typeof s.facing === 'string' && AXIS_NAMES.has(s.facing)) && !isNums(s.facing, 3)) return 'facing must be an axis like "+y" or a direction [x, y, z]';
    if (s.extreme !== undefined && !(typeof s.extreme === 'string' && AXIS_NAMES.has(s.extreme))) return 'extreme must be an axis like "+y"';
    if (s.tolerance !== undefined && !isNum(s.tolerance)) return 'tolerance must be degrees';
    if (s.tag !== undefined && typeof s.tag !== 'string' && !(Array.isArray(s.tag) && s.tag.every((t) => typeof t === 'string'))) return 'tag must be a string or strings';
    if (s.within !== undefined) { const bad = checkBox(s.within); if (bad) return `within ${bad}`; }
    if (s.any !== undefined) {
        if (!Array.isArray(s.any)) return 'any must be an array of selectors';
        for (const part of s.any) { const bad = checkFaces(part); if (bad) return `any: ${bad}`; }
    }
    if (s.not !== undefined) { const bad = checkFaces(s.not); if (bad) return `not: ${bad}`; }
    return null;
}

function checkEdges(sel: unknown): string | null {
    if (sel === 'all') return null;
    if (typeof sel !== 'object' || sel === null || Array.isArray(sel)) return 'must be "all" or an object';
    const s = sel as Record<string, unknown>;
    for (const key of Object.keys(s)) if (!EDGE_KEYS.has(key)) return `has an unknown key "${key}"; it takes ${[...EDGE_KEYS].join(', ')}`;
    if (s.of !== undefined) { const bad = checkFaces(s.of); if (bad) return `of: ${bad}`; }
    if (s.between !== undefined) {
        if (!Array.isArray(s.between) || s.between.length !== 2) return 'between must be two face selectors';
        for (const part of s.between) { const bad = checkFaces(part); if (bad) return `between: ${bad}`; }
    }
    if (s.along !== undefined && !['x', 'y', 'z'].includes(s.along as string)) return 'along must be x, y or z';
    if (s.sharp !== undefined && !isNum(s.sharp)) return 'sharp must be degrees';
    if (s.within !== undefined) { const bad = checkBox(s.within); if (bad) return `within ${bad}`; }
    return null;
}

const NOISE_KEYS = new Set(['amplitude', 'scale', 'octaves', 'seed']);
function checkNoise(v: unknown): string | null {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'must be { amplitude, scale, octaves?, seed? }';
    const n = v as Record<string, unknown>;
    for (const key of Object.keys(n)) if (!NOISE_KEYS.has(key)) return `has an unknown key "${key}"; it takes ${[...NOISE_KEYS].join(', ')}`;
    if (!isNum(n.amplitude) || !isNum(n.scale) || n.scale <= 0) return 'needs a number amplitude and a positive scale';
    if (n.octaves !== undefined && !(Number.isInteger(n.octaves) && (n.octaves as number) >= 1 && (n.octaves as number) <= 6)) return 'octaves must be 1..6';
    if (n.seed !== undefined && !Number.isInteger(n.seed)) return 'seed must be a whole number';
    return null;
}

const PART_FIELDS: Record<string, (v: unknown) => string | null> = {
    shape: (v) => (['sphere', 'ellipsoid', 'box', 'torus', 'chain', 'outline', 'limb', 'rock'].includes(v as string) ? null : 'must be sphere, ellipsoid, box, torus, chain, outline, limb or rock'),
    kind: (v) => (typeof v === 'string' ? null : 'must be a kind of rock'),
    seed: (v) => (Number.isInteger(v) ? null : 'must be a whole number'),
    sections: (v) => (Array.isArray(v) && v.every((q) => typeof q === 'object' && q !== null && isNums((q as Record<string, unknown>).at, 3) && isNum((q as Record<string, unknown>).across) && isNum((q as Record<string, unknown>).front)) ? null : 'must be an array of { at: [x, y, z], across, front, back? }'),
    side: (v) => (isNums(v, 3) ? null : 'must be [x, y, z]'),
    power: (v) => (isNum(v) ? null : 'must be a number'),
    tag: (v) => (typeof v === 'string' ? null : 'must be a string'),
    at: (v) => (isNums(v, 3) ? null : 'must be [x, y, z]'),
    rotate: (v) => (isNums(v, 3) ? null : 'must be [x, y, z] degrees'),
    radius: (v) => (isNum(v) ? null : 'must be a number'),
    radii: (v) => (isNums(v, 3) ? null : 'must be [x, y, z]'),
    size: (v) => (isNums(v, 3) ? null : 'must be [x, y, z]'),
    rounding: (v) => (isNum(v) ? null : 'must be a number'),
    tube: (v) => (isNum(v) ? null : 'must be a number'),
    points: (v) => (Array.isArray(v) && (v.every((q) => isNums(q, 4)) || v.every((q) => isNums(q, 2))) ? null : 'must be an array of [x, y, z, radius] for a chain, or [x, y] for an outline'),
    depth: (v) => (isNum(v) ? null : 'must be a number'),
    round: (v) => (isNum(v) ? null : 'must be a number'),
    curve: (v) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 32 ? null : 'must be a whole number, 1..32'),
    blend: (v) => (isNum(v) ? null : 'must be a number'),
    subtract: (v) => (typeof v === 'boolean' ? null : 'must be true or false'),
    mirror: (v) => (v === 'x' || v === 'y' || v === 'z' ? null : 'must be x, y or z'),
    color: (v) => (isNums(v) ? null : 'must be [r, g, b] or [r, g, b, a]'),
    noise: checkNoise,
    // rock: its stone, as the `rock` step takes it (organic.ts STONE_KEYS), so a stone joined by hand is bedded and chipped as one a form lays.
    cuts: (v) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 64 ? null : 'must be a whole number, 0..64'),
    blocky: (v) => (isNum(v) ? null : 'must be a number, 0..1'),
    wear: (v) => (isNum(v) ? null : 'must be a number, 0..1'),
    strata: (v) => (isNum(v) ? null : 'must be a number, 0..1'),
    layers: (v) => (isNum(v) ? null : 'must be a number'),
    tilt: (v) => (isNum(v) ? null : 'must be degrees'),
    chips: (v) => (isNum(v) ? null : 'must be a number, 0..1'),
    chipSize: (v) => (isNum(v) ? null : 'must be a number'),
    lumps: (v) => (isNum(v) ? null : 'must be a number'),
    rough: (v) => (isNum(v) ? null : 'must be a number'),
};

const SECTION_FIELDS: Record<string, (v: unknown) => string | null> = {
    at: (v) => (isNums(v, 3) ? null : 'must be [x, y, z]'),
    radius: (v) => (isNum(v) ? null : 'must be a number'),
    radii: (v) => (isNums(v, 2) ? null : 'must be [across, up]'),
    size: (v) => (isNums(v, 2) ? null : 'must be [across, up]'),
    points: (v) => (Array.isArray(v) && v.every((q) => isNums(q, 2)) ? null : 'must be an array of [across, up]'),
    twist: (v) => (isNum(v) ? null : 'must be degrees'),
    scale: (v) => (isNum(v) ? null : 'must be a number'),
};

function checkSection(v: unknown): string | null {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'must be an object';
    for (const [key, value] of Object.entries(v)) {
        const check = SECTION_FIELDS[key];
        if (!check) return `has an unknown field "${key}"; a section takes ${Object.keys(SECTION_FIELDS).join(', ')}`;
        const bad = check(value);
        if (bad) return `.${key} ${bad}`;
    }
    return null;
}

function checkSections(v: unknown): string | null {
    if (!Array.isArray(v)) return 'must be an array of sections';
    for (let i = 0; i < v.length; i++) {
        const bad = checkSection(v[i]);
        if (bad) return `[${i}] ${bad}`;
    }
    return null;
}

function checkParts(v: unknown): string | null {
    if (!Array.isArray(v) || v.length === 0) return 'must be a non-empty array of parts';
    for (let i = 0; i < v.length; i++) {
        const part = v[i] as Record<string, unknown> | null;
        if (typeof part !== 'object' || part === null) return `[${i}] must be an object`;
        if (part.shape === undefined) return `[${i}] needs a shape`;
        for (const [key, value] of Object.entries(part)) {
            const check = PART_FIELDS[key];
            if (!check) return `[${i}] has an unknown field "${key}"; a part takes ${Object.keys(PART_FIELDS).join(', ')}`;
            const bad = check(value);
            if (bad) return `[${i}].${key} ${bad}`;
        }
    }
    return null;
}

const LEVEL_FIELDS: Record<string, (v: unknown) => string | null> = {
    count: (v) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 200 ? null : 'must be a whole number, 1..200'),
    from: (v) => (isNum(v) && v >= 0 && v <= 1 ? null : "must be 0..1, a share of the parent's length"),
    to: (v) => (isNum(v) && v >= 0 && v <= 1 ? null : "must be 0..1, a share of the parent's length"),
    angle: (v) => (isNum(v) || isNums(v, 2) ? null : 'must be degrees, or [at `from`, at `to`]'),
    length: (v) => ((isNum(v) && v > 0) || (isNums(v, 2) && (v as number[]).every((n) => n > 0)) ? null : 'must be a share above 0, or [at `from`, at `to`]'),
    thickness: (v) => (isNum(v) && v > 0 && v <= 1 ? null : 'must be above 0 and up to 1, a share of the parent where it leaves'),
    droop: (v) => (isNum(v) && Math.abs(v) <= 360 ? null : 'must be degrees, negative to lift'),
    wander: (v) => (isNum(v) && v >= 0 && v <= 90 ? null : 'must be degrees, 0..90'),
    whorl: (v) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 12 ? null : 'must be a whole number, 1..12'),
    flat: (v) => (isNum(v) && v >= 0 && v <= 1 ? null : 'must be 0..1'),
    leaves: (v) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 12 ? null : 'must be a whole number, 0..12'),
};

function checkLevels(v: unknown): string | null {
    if (!Array.isArray(v) || v.length < 1 || v.length > 4) return 'must be 1 to 4 levels, the first for what leaves the trunk';
    for (let i = 0; i < v.length; i++) {
        const level = v[i] as Record<string, unknown> | null;
        if (typeof level !== 'object' || level === null || Array.isArray(level)) return `[${i}] must be an object`;
        for (const [key, value] of Object.entries(level)) {
            const check = LEVEL_FIELDS[key];
            if (!check) return `[${i}] has an unknown field "${key}"; a level takes ${Object.keys(LEVEL_FIELDS).join(', ')}`;
            const bad = check(value);
            if (bad) return `[${i}].${key} ${bad}`;
        }
    }
    return null;
}

const KIND_CHECK: Record<Kind, (v: unknown) => string | null> = {
    rows: checkRows,
    grid: checkGrid,
    loops: checkLoops,
    colors: checkColors,
    number: (v) => (isNum(v) ? null : 'must be a number'),
    integer: (v) => (Number.isInteger(v) ? null : 'must be a whole number'),
    boolean: (v) => (typeof v === 'boolean' ? null : 'must be true or false'),
    string: (v) => (typeof v === 'string' ? null : 'must be a string'),
    vec3: (v) => (isNums(v, 3) ? null : 'must be [x, y, z]'),
    'number|vec3': (v) => (isNum(v) || isNums(v, 3) ? null : 'must be a number or [x, y, z]'),
    'number|vec2': (v) => (isNum(v) || isNums(v, 2) ? null : 'must be a number or [x, z]'),
    'number|numbers': (v) => (isNum(v) || isNums(v) ? null : 'must be a number or an array of them'),
    color: (v) => (isNums(v) ? null : 'must be [r, g, b] or [r, g, b, a]'),
    points: (v) => (Array.isArray(v) && v.every((q) => isNums(q, 2)) ? null : 'must be an array of [x, z]'),
    faces: checkFaces,
    edges: checkEdges,
    axis: (v) => (v === 'x' || v === 'y' || v === 'z' ? null : 'must be x, y or z'),
    parts: checkParts,
    sections: checkSections,
    section: checkSection,
    vec3s: (v) => (Array.isArray(v) && v.every((q) => isNums(q, 3)) ? null : 'must be an array of [x, y, z]'),
    numbers: (v) => (isNums(v) ? null : 'must be an array of numbers'),
    operation: (v) => (v === 'subtract' || v === 'union' || v === 'intersect' ? null : 'must be subtract, union or intersect'),
    uvmode: (v) => (['box', 'planar', 'cylinder', 'sphere'].includes(v as string) ? null : 'must be box, planar, cylinder or sphere'),
    'number|vec2only': (v) => (isNum(v) || isNums(v, 2) ? null : 'must be a number or [u, v]'),
    vec2: (v) => (isNums(v, 2) ? null : 'must be [u, v]'),
    line: (v) => {
        const n = v as { points?: unknown; width?: unknown } | null;
        const line = n as { points?: unknown; width?: unknown; from?: unknown; curve?: unknown } | null;
        if (line?.curve !== undefined && !(Number.isInteger(line.curve) && (line.curve as number) >= 1 && (line.curve as number) <= 32)) return 'curve must be a whole number, 1..32';
        if (line?.from !== undefined && !VIEW_NAMES.includes(line.from as string)) return `from must be one of ${VIEW_NAMES.join(', ')}`;
        const size = line?.from !== undefined ? 2 : 3;
        return typeof n === 'object' && n !== null && Array.isArray(n.points) && n.points.length >= 2 && n.points.every((q) => isNums(q, size)) && isNum(n.width) && Object.keys(n).every((k) => k === 'points' || k === 'width' || k === 'from' || k === 'curve') ? null : (size === 2 ? 'must be { points: [[a, b], ...], width, from }, the points in the two axes of the view' : 'must be { points: [[x, y, z], ...], width }');
    },
    loose: (v) => (Array.isArray(v) && v.every((q) => typeof q === 'object' && q !== null && isNums((q as Record<string, unknown>).from, 3) && isNums((q as Record<string, unknown>).to, 3)) ? null : 'must be an array of { from, to, ease?: [..], hang?: [..], mirror? }'),
    cuts: (v) => (Array.isArray(v) && v.every((q) => typeof q === 'object' && q !== null && isNums((q as Record<string, unknown>).at, 3) && isNums((q as Record<string, unknown>).keep, 3)) ? null : 'must be an array of { at: [x, y, z], keep: [x, y, z], mirror? }'),
    reaches: (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((q) => typeof q === 'object' && q !== null && isNums((q as Record<string, unknown>).at, 3)) ? null : 'must be { jointName: { at: [x, y, z], pole? } }'),
    clothPanels: (v) => (Array.isArray(v) && v.length > 0 && v.every((q) => typeof q === 'object' && q !== null && typeof (q as Record<string, unknown>).name === 'string' && Array.isArray((q as Record<string, unknown>).points) && ((q as Record<string, unknown>).points as unknown[]).every((c) => isNums(c, 2)) && (isNums((q as Record<string, unknown>).at, 3) || Array.isArray((q as Record<string, unknown>).along))) ? null : 'must be an array of { name, points: [[across, up], ...], at: [x, y, z] }'),
    clothSeams: (v) => (Array.isArray(v) && v.every((q) => typeof q === 'object' && q !== null && ['a', 'b'].every((k) => { const run = (q as Record<string, unknown>)[k] as Record<string, unknown> | undefined; return typeof run === 'object' && run !== null && typeof run.panel === 'string' && Number.isInteger(run.from) && Number.isInteger(run.to); })) ? null : 'must be an array of { a: { panel, from, to }, b: { panel, from, to } }'),
    clothTacks: (v) => (Array.isArray(v) && v.every((q) => typeof q === 'object' && q !== null && ['a', 'b'].every((k) => { const end = (q as Record<string, unknown>)[k] as Record<string, unknown> | undefined; return typeof end === 'object' && end !== null && typeof end.panel === 'string' && Number.isInteger(end.point); })) ? null : 'must be an array of { a: { panel, point }, b: { panel, point } }'),
    clothTies: (v) => (Array.isArray(v) && v.every((q) => typeof q === 'object' && q !== null && isNums((q as Record<string, unknown>).at, 3)) ? null : 'must be an array of { at: [x, y, z], width? }'),
    offsets: (v) => { const o = v as { indices?: unknown; deltas?: unknown } | null; return typeof o === 'object' && o !== null && isNums(o.indices) && isNums(o.deltas) ? null : 'must be { indices: [...], deltas: [...] }'; },
    lashes: (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.entries(v).every(([k, q]) => ['length', 'lift', 'flare', 'density'].includes(k) && isNum(q)) ? null : 'must be { length?, lift?, flare?, density? }'),
    sliders: (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((q) => isNum(q) && (q as number) >= -1 && (q as number) <= 1) ? null : 'must be { sliderName: -1..1 }'),
    build: (v) => (v === true || (typeof v === 'object' && v !== null && !Array.isArray(v)) ? null : 'must be true or the build the humanoid step was given'),
    angles: (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((q) => isNums(q, 3)) ? null : 'must be { jointName: [x, y, z] }'),
    view: (v) => (VIEW_NAMES.includes(v as string) ? null : `must be one of ${VIEW_NAMES.join(', ')}`),
    strokes: (v) => (Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'object' && s !== null) ? null : 'must be a non-empty array of strokes, each { brush, ... }'),
    levels: checkLevels,
    guides: (v) => (Array.isArray(v) && v.every((line) => Array.isArray(line) && line.length >= 2 && line.every((q) => isNums(q, 3))) ? null : 'must be an array of lines, each two or more [x, y, z]'),
    pattern: (v) => (DISPLACE_PATTERNS.includes(v as never) ? null : `must be one of ${DISPLACE_PATTERNS.join(', ')}`),
    where: (v) => (v === 'cavity' || v === 'edges' ? null : 'must be cavity or edges'),
    near: (v) => {
        const n = v as { at?: unknown; radius?: unknown } | null;
        return typeof n === 'object' && n !== null && isNums(n.at, 3) && isNum(n.radius) && Object.keys(n).every((k) => k === 'at' || k === 'radius') ? null : 'must be { at: [x, y, z], radius }';
    },
    noise: checkNoise,
    pivot: (v) => (v === 'center' || v === 'base' || isNums(v, 3) ? null : 'must be "center", "base" or [x, y, z]'),
};

export class ModelBuildError extends Error {
    constructor(message: string, readonly stepIndex: number | null, readonly stepId: string | null, readonly op: string | null) {
        super(message);
        this.name = 'ModelBuildError';
    }
}

function checkNormalBake(v: unknown, steps: readonly Partial<ModelStep>[]): string | null {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'must be { from?, size?, distance?, color?, surface?, occlusion? }';
    const bake = v as Record<string, unknown>;
    for (const key of Object.keys(bake)) if (!['from', 'size', 'distance', 'color', 'surface', 'occlusion'].includes(key)) return `has an unknown field "${key}"; it takes from, size, distance, color, surface, occlusion`;
    const { size, distance, from } = bake;
    if (size !== undefined && !(Number.isInteger(size) && (size as number) >= 64 && (size as number) <= 4096 && ((size as number) & ((size as number) - 1)) === 0)) return 'size must be a power of two, 64..4096';
    if (distance !== undefined && !(isNum(distance) && distance > 0)) return 'distance must be a positive number';
    if (bake.color !== undefined && typeof bake.color !== 'boolean') return 'color must be true or false';
    if (bake.surface !== undefined && typeof bake.surface !== 'boolean') return 'surface must be true or false';
    if (bake.occlusion !== undefined && typeof bake.occlusion !== 'boolean') {
        const o = bake.occlusion as Record<string, unknown> | null;
        if (typeof o !== 'object' || o === null || Array.isArray(o)) return 'occlusion must be true, false or { reach?, samples?, size?, strength? }';
        for (const key of Object.keys(o)) if (!['reach', 'samples', 'size', 'strength'].includes(key)) return `occlusion has an unknown field "${key}"; it takes reach, samples, size, strength`;
        if (o.reach !== undefined && !(isNum(o.reach) && o.reach > 0)) return 'occlusion.reach must be a positive number';
        if (o.samples !== undefined && !(Number.isInteger(o.samples) && (o.samples as number) >= 1 && (o.samples as number) <= 256)) return 'occlusion.samples must be 1..256';
        if (o.size !== undefined && !(Number.isInteger(o.size) && (o.size as number) >= 16 && (o.size as number) <= 2048 && ((o.size as number) & ((o.size as number) - 1)) === 0)) return 'occlusion.size must be a power of two, 16..2048';
        if (o.strength !== undefined && !(isNum(o.strength) && o.strength >= 0 && o.strength <= 1)) return 'occlusion.strength must be 0..1';
    }
    if (from !== undefined) {
        if (typeof from !== 'string') return 'from must be a step id';
        if (!steps.some((s) => s?.id === from)) return `from "${from}" is no step's id`;
        return null;
    }
    const last = steps.map((s) => s?.op).lastIndexOf('decimate');
    if (last < 0) return 'needs a surface to carry: a decimate step, or `from` naming a step';
    return last === 0 ? 'has nothing to carry: the decimate is the first step' : null;
}

/** Where each step that came out of a repeat or a sum was written, and the step of the source it belongs to. */
const WRITTEN = new WeakMap<object, { where: string; index: number }>();
const stepLabel = (step: Partial<ModelStep> | null, index: number): string =>
    (step && WRITTEN.get(step)?.where) || `step ${index}${step?.id ? ` "${step.id}"` : ''}${step?.op ? ` (${step.op})` : ''}`;
/** The step of the source as written that @p step belongs to: what an edit would name. */
const writtenIndex = (step: Partial<ModelStep> | null, index: number): number => (step && WRITTEN.get(step)?.index) ?? index;

/**
 * The source as plain steps: its names, sums and repeats worked out (modelExpand.ts). A source with none is itself.
 * What a build runs and what a report counts; what is saved and edited is the source as written.
 */
export function expandModelSource(source: ModelSource): ModelSource {
    if (!Array.isArray(source.steps) || !needsExpanding(source)) return source;
    let expanded;
    try {
        expanded = expandSteps(source);
    } catch (e) {
        if (e instanceof ModelExpandError) throw new ModelBuildError(e.message, e.index, null, null);
        throw e;
    }
    const { params: _params, ...rest } = source;
    return {
        ...rest,
        steps: expanded.steps.map(({ step, where, index }) => {
            if (typeof step === 'object' && step !== null) WRITTEN.set(step, { where, index });
            return step as ModelStep;
        }),
    };
}

/**
 * The source if it is well formed; otherwise throws, naming the step and the field. A source with names, sums or
 * repeats is checked as the plain steps it comes to and handed back as written, since that is what is saved.
 */
export function validateModelSource(raw: unknown): ModelSource {
    const written = raw as { steps?: unknown; params?: unknown } | null;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !Array.isArray(written!.steps) || !needsExpanding(written!)) return validatePlain(raw);
    const checked = validatePlain(expandModelSource(raw as ModelSource));
    return { ...checked, ...(written!.params !== undefined ? { params: written!.params as Record<string, unknown> } : {}), steps: written!.steps as ModelStep[] };
}

function validatePlain(raw: unknown): ModelSource {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ModelBuildError('a model source must be an object with `steps`', null, null, null);
    const source = raw as Record<string, unknown>;
    for (const key of Object.keys(source)) {
        if (!['version', 'smoothAngle', 'uvScale', 'uvAtlas', 'material', 'hairSway', 'attach', 'normalBake', 'rig', 'shapes', 'animations', 'controller', 'params', 'steps'].includes(key)) {
            throw new ModelBuildError(`unknown field "${key}"; a model source has version, smoothAngle, uvScale, uvAtlas, material, hairSway, attach, normalBake, rig, shapes, animations, controller, params, steps`, null, null, null);
        }
    }
    if (source.version !== undefined && source.version !== MODEL_SOURCE_VERSION) {
        throw new ModelBuildError(`version ${String(source.version)} is not one this editor reads (${MODEL_SOURCE_VERSION})`, null, null, null);
    }
    if (source.smoothAngle !== undefined && !(isNum(source.smoothAngle) && source.smoothAngle >= 0 && source.smoothAngle <= 180)) {
        throw new ModelBuildError('smoothAngle must be degrees, 0..180', null, null, null);
    }
    if (source.uvScale !== undefined && !(isNum(source.uvScale) && source.uvScale > 0)) {
        throw new ModelBuildError('uvScale must be a positive number', null, null, null);
    }
    if (source.uvAtlas !== undefined && typeof source.uvAtlas !== 'boolean') {
        throw new ModelBuildError('uvAtlas must be true or false', null, null, null);
    }
    // A humanoid's bones, from the build they fit, before anything looks at the joints.
    const rigged = source.rig as { humanoid?: HumanoidBuild | true; joints?: unknown[] } | undefined;
    if (rigged && typeof rigged === 'object' && rigged.humanoid !== undefined) {
        const build = rigged.humanoid === true ? {} : rigged.humanoid;
        if (typeof build !== 'object' || build === null) throw new ModelBuildError('rig.humanoid must be true or the build the humanoid step was given', null, null, null);
        const { humanoid: _given, ...rest } = rigged;
        source.rig = { ...rest, joints: [...humanoidJoints(build), ...(rigged.joints ?? [])], worn: HUMANOID_TAGS };
    }
    // A person's bones the same way, from the body the person step was given.
    const peopled = source.rig as { person?: PersonParams | true; joints?: unknown[] } | undefined;
    if (peopled && typeof peopled === 'object' && peopled.person !== undefined) {
        const body = peopled.person === true ? {} : peopled.person;
        if (typeof body !== 'object' || body === null) throw new ModelBuildError('rig.person must be true or what the person step was given', null, null, null);
        const { person: _given, ...rest } = peopled;
        let joints;
        try { joints = personRigJoints(body); } catch (e) { throw new ModelBuildError(`rig.person: ${(e as Error).message}`, null, null, null); }
        source.rig = { ...rest, joints: [...joints, ...(peopled.joints ?? [])], worn: PERSON_TAGS };
    }
    if (source.rig !== undefined) {
        const bad = checkRig(source.rig);
        if (bad) throw new ModelBuildError(bad, null, null, null);
        if (source.uvAtlas) throw new ModelBuildError('uvAtlas lays out with the lightmap unwrap, which a rigged mesh does not have: bones move it. Use uv steps', null, null, null);
    }
    if (source.shapes !== undefined) {
        const bad = checkShapes(source.shapes);
        if (bad) throw new ModelBuildError(bad, null, null, null);
        if (source.uvAtlas) throw new ModelBuildError('uvAtlas lays out with the lightmap unwrap, which a morphing mesh does not have. Use uv steps', null, null, null);
    }
    if (source.animations !== undefined) {
        const bad = checkAnimations(source.animations, source.rig, source.shapes);
        if (bad) throw new ModelBuildError(bad, null, null, null);
    }
    if (source.controller !== undefined) {
        const bad = checkController(source.controller, source.animations, source.rig as RigSource | undefined);
        if (bad) throw new ModelBuildError(bad, null, null, null);
    }
    if (!Array.isArray(source.steps)) throw new ModelBuildError('`steps` must be an array', null, null, null);
    if (source.material !== undefined) {
        const m = source.material as Record<string, unknown> | null;
        if (typeof m !== 'object' || m === null || Array.isArray(m)) throw new ModelBuildError('material must be { roughness?, metallic?, alpha?, cutoff?, translucency?, wind?, coat?, coatRoughness?, emissive?, texture?, detail?, ground? }', null, null, null);
        for (const [key, value] of Object.entries(m)) {
            if (key === 'alpha') {
                if (value !== 'cutout' && value !== 'blend') throw new ModelBuildError('material.alpha must be cutout or blend', null, null, null);
                continue;
            }
            if (key === 'emissive') {
                if (!(isNums(value, 3) && (value as number[]).every((c) => c >= 0))) throw new ModelBuildError('material.emissive must be [r, g, b], none below 0', null, null, null);
                continue;
            }
            if (key === 'texture') {
                // A picture, or the recipe one is drawn from: a recipe is read wherever an image is, and a model that could only name
                // the .png shipped pixels where its scene shipped layers.
                if (typeof value !== 'string' || !(/\.(png|jpg|jpeg|webp)$/i.test(value) || isTextureRecipePath(value))) {
                    throw new ModelBuildError('material.texture must be a project path to a picture (.png, .jpg, .webp) or to the recipe of one (.esimage)', null, null, null);
                }
                continue;
            }
            if (key === 'detail') {
                const d = value as { texture?: unknown; size?: unknown; strength?: unknown; bump?: unknown } | null;
                // Without a texture and a size it only tunes the grain a rock is given (modelBake.ts says where there is none).
                const tuning = !!d && typeof d === 'object' && d.texture === undefined && d.size === undefined;
                if (!d || typeof d !== 'object' || (!tuning && (typeof d.texture !== 'string' || !(/\.(png|jpg|jpeg|webp)$/i.test(d.texture) || isTextureRecipePath(d.texture)) || !(isNum(d.size) && d.size > 0)))
                    || (d.strength !== undefined && !(isNum(d.strength) && d.strength >= 0 && d.strength <= 1)) || (d.bump !== undefined && !(isNum(d.bump) && d.bump >= 0 && d.bump <= 2))) {
                    throw new ModelBuildError('material.detail must be { texture: a project path to a grey picture or its recipe, size: scene units one repeat covers, strength?: 0..1, bump?: 0..2 }, or on a rock { strength?, bump? } alone to tune its grain', null, null, null);
                }
                continue;
            }
            if (key === 'ground') {
                const g = value as { blend?: unknown; noise?: unknown; noiseScale?: unknown } | null;
                if (!g || typeof g !== 'object' || Array.isArray(g) || !(isNum(g.blend) && g.blend > 0)
                    || (g.noise !== undefined && !(isNum(g.noise) && g.noise >= 0 && g.noise <= 1)) || (g.noiseScale !== undefined && !(isNum(g.noiseScale) && g.noiseScale > 0))
                    || Object.keys(g).some((k) => !['blend', 'noise', 'noiseScale'].includes(k))) {
                    throw new ModelBuildError('material.ground must be { blend: scene units above the ground the fade reaches, noise?: 0..1, noiseScale?: scene units }', null, null, null);
                }
                if (m.alpha === 'blend') throw new ModelBuildError('material.ground fades an opaque surface into the ground behind it, and a blended one shows that ground already: leave one out', null, null, null);
                continue;
            }
            if (!['roughness', 'metallic', 'cutoff', 'translucency', 'wind', 'coat', 'coatRoughness'].includes(key)) throw new ModelBuildError(`material has an unknown field "${key}"; it takes roughness, metallic, alpha, cutoff, translucency, wind, coat, coatRoughness, emissive, texture, detail, ground`, null, null, null);
            if (!(isNum(value) && value >= 0 && value <= 1)) throw new ModelBuildError(`material.${key} must be 0..1`, null, null, null);
        }
    }
    (source.steps as Partial<ModelStep>[]).forEach((s, i) => {
        if (s?.op === 'hair' && s.length === undefined && s.guides === undefined) throw new ModelBuildError(`${stepLabel(s, i)}: needs \`length\` or \`guides\``, i, s.id ?? null, 'hair');
    });
    if (Array.isArray(source.steps) && (source.steps as Partial<ModelStep>[]).some((s) => s?.op === 'hair')) {
        if (source.normalBake !== undefined || source.uvAtlas) throw new ModelBuildError('a hair model\'s cards take their texture where the step puts them, so it has no normalBake or uvAtlas', null, null, null);
        if (source.rig !== undefined || source.shapes !== undefined) throw new ModelBuildError('a hair model has no rig or shapes of its own: `hairSway` gives it bones, and placed under a head joint it follows that', null, null, null);
    }
    if (source.attach !== undefined) {
        const fail = (what: string): never => { throw new ModelBuildError(`attach ${what}`, null, null, null); };
        if (!Array.isArray(source.attach)) fail('must be an array of { joint, prefab }');
        if (source.rig === undefined) fail('needs a rig: it is carried by a joint');
        const names = new Set(resolveJoints(source.rig as RigSource).map((j) => j.name));
        (source.attach as Record<string, unknown>[]).forEach((a, i) => {
            if (typeof a !== 'object' || a === null) fail(`[${i}] must be { joint, prefab }`);
            for (const key of Object.keys(a)) if (key !== 'joint' && key !== 'prefab') fail(`[${i}] has an unknown field "${key}"; it takes joint, prefab`);
            if (typeof a.joint !== 'string' || !names.has(a.joint)) fail(`[${i}].joint ${JSON.stringify(a.joint)} is no joint of the rig`);
            if (typeof a.prefab !== 'string' || !a.prefab.endsWith('.esprefab')) fail(`[${i}].prefab must be a project path to an .esprefab`);
        });
    }
    if (source.hairSway !== undefined) {
        const sway = source.hairSway as Record<string, unknown> | null;
        const fail = (what: string): never => { throw new ModelBuildError(`hairSway ${what}`, null, null, null); };
        if (typeof sway !== 'object' || sway === null || Array.isArray(sway)) fail('must be { chains?, bones?, stiffness?, drag?, collider? }');
        for (const key of Object.keys(sway!)) if (!['chains', 'bones', 'stiffness', 'drag', 'collider'].includes(key)) fail(`has an unknown field "${key}"; it takes chains, bones, stiffness, drag, collider`);
        const { chains, bones, stiffness, drag, collider } = sway!;
        if (chains !== undefined && !(Number.isInteger(chains) && (chains as number) >= 1 && (chains as number) <= 60)) fail('chains must be 1..60');
        if (bones !== undefined && !(Number.isInteger(bones) && (bones as number) >= 1 && (bones as number) <= 4)) fail('bones must be 1..4');
        for (const [name, v] of [['stiffness', stiffness], ['drag', drag]] as const) if (v !== undefined && !(isNum(v) && v >= 0 && v <= 1)) fail(`${name} must be 0..1`);
        if (collider !== undefined && KIND_CHECK.near(collider)) fail('collider must be { at: [x, y, z], radius }');
        if (!(Array.isArray(source.steps) && (source.steps as Partial<ModelStep>[]).some((s) => s?.op === 'hair'))) fail('needs a hair step to swing');
    }
    if (source.normalBake !== undefined) {
        const bad = checkNormalBake(source.normalBake, source.steps as Partial<ModelStep>[]);
        if (bad) throw new ModelBuildError(`normalBake ${bad}`, null, null, null);
    }
    const ids = new Set<string>();
    source.steps.forEach((step: Partial<ModelStep> | null, index: number) => {
        const refuse = (what: string): never => {
            throw new ModelBuildError(`${stepLabel(step, index)}: ${what}`, writtenIndex(step, index), step?.id ?? null, step?.op ?? null);
        };
        if (typeof step !== 'object' || step === null) return refuse('must be an object');
        if (typeof step.id === 'string') {
            if (ids.has(step.id)) refuse(`the id "${step.id}" is already used by an earlier step${WRITTEN.has(step) ? '; a step inside a repeat is made once for each row, so it cannot have an id' : ''}`);
            ids.add(step.id);
        } else if (step.id !== undefined) refuse('id must be a string');
        const spec = typeof step.op === 'string' ? MODEL_OPS[step.op] : undefined;
        if (!spec) return refuse(`unknown op ${JSON.stringify(step.op)}; there are ${Object.keys(MODEL_OPS).join(', ')}, and repeat and let`);
        for (const [key, value] of Object.entries(step)) {
            if (key === 'id' || key === 'op') continue;
            const kind = spec.params[key];
            if (!kind) refuse(`unknown field "${key}"; ${step.op} takes ${Object.keys(spec.params).join(', ')}`);
            const bad = KIND_CHECK[kind!](value);
            if (bad) refuse(`${key} ${bad}`);
        }
        for (const need of spec.required) if (step[need] === undefined) refuse(`${need} is required`);
        if (step.op === 'portrait') {
            const issue = checkPortrait(step as unknown as Parameters<typeof checkPortrait>[0]);
            if (issue) refuse(issue);
        }
        if (step.op === 'fabric') {
            const issue = checkFabric(step as unknown as Parameters<typeof checkFabric>[0]);
            if (issue) refuse(issue);
        }
        if (step.op === 'turnaround') {
            const issue = checkTurnaround(step as unknown as Parameters<typeof checkTurnaround>[0]);
            if (issue) refuse(issue);
        }
        if (step.op === 'decimate' && step.from !== undefined && !(source.steps as Partial<ModelStep>[]).slice(0, index).some((s) => s?.id === step.from)) refuse(`from "${String(step.from)}" is no earlier step's id`);
        return undefined;
    });
    return { version: MODEL_SOURCE_VERSION, ...(source as unknown as Omit<ModelSource, 'version'>) };
}

/** What one step of the source as written did: a repeat is one step, however many plain steps its rows came to. */
export interface StepReport {
    /** Its place in the source as written, which is what an edit names. */
    index: number;
    id?: string;
    op: string;
    /** The plain steps it came to, where that is more than one: a repeat's rows times its steps. */
    made?: number;
    /** Faces in the mesh after it ran. */
    faces: number;
    /** Triangles in the mesh after it ran: what a step cost is this against the step before. */
    triangles: number;
    /** A decimate: triangles it was given, and triangles it left. */
    trianglesBefore?: number;
    trianglesAfter?: number;
}

/** What one plain step did: a step of the source with its names, sums and repeats worked out, by its index among those. */
export interface PlainStepReport extends Omit<StepReport, 'made'> {
    /** The step of the source as written that it came from. */
    written: number;
    /** How it is named when something is said of it: where it was written, a repeat's row included. */
    label: string;
}

/**
 * The plain steps' reports as the source was written: the steps a repeat made are one entry, counted, with the mesh as its last
 * left it. A tree of thirteen rows of branches reported a hundred and thirty-eight steps, most of them the same line.
 */
export function writtenStepReports(plain: readonly PlainStepReport[], written: ModelSource): StepReport[] {
    const out: StepReport[] = [];
    let last = -1, made = 0;
    for (const s of plain) {
        const { written: at, label: _label, index: _index, ...rest } = s;
        if (at === last) {
            const entry = out[out.length - 1]!;
            entry.made = ++made;
            entry.faces = s.faces;
            entry.triangles = s.triangles;
            continue;
        }
        last = at; made = 1;
        const step = written.steps[at] as Partial<ModelStep> | undefined;
        const op = (step?.op as string | undefined) ?? s.op;
        // A repeat's own entry is the repeat: the op and id of one of the steps inside it would name a step no edit can reach.
        out.push(op === s.op ? { index: at, ...rest } : { index: at, ...(step?.id ? { id: step.id as string } : {}), op, faces: s.faces, triangles: s.triangles });
    }
    return out;
}

export interface ModelBuild {
    mesh: PolyMesh;
    /** One for each plain step, in order. */
    steps: PlainStepReport[];
    /** The surface `normalBake` carries, as the steps stood then. */
    high?: PolyMesh;
    /** What steps wanted said, in their order. */
    notes: string[];
    stains?: StainParams[];
}

/** Runs the steps in order. A step that cannot run throws a {@link ModelBuildError} naming it. `onStep` hears each as it starts. */
export function buildPolyMesh(written: ModelSource, onStep?: (index: number, total: number, op: string) => void): ModelBuild {
    const source = expandModelSource(written);
    let mesh: PolyMesh = { positions: [], faces: [] };
    const steps: PlainStepReport[] = [];
    const bake = source.normalBake;
    // After this step, the surface is the one to carry: the one named, or the one before the last decimate.
    const highAfter = !bake ? -2 : bake.from !== undefined ? source.steps.findIndex((s) => s.id === bake.from) : source.steps.map((s) => s.op).lastIndexOf('decimate') - 1;
    let high: PolyMesh | undefined;
    const notes: string[] = [];
    // The states a later decimate starts from instead of the one it finds, and only those: a dense model is a lot to keep.
    const wanted = new Set(source.steps.flatMap((s) => (s.op === 'decimate' && typeof s.from === 'string' ? [s.from] : [])));
    const kept = new Map<string, PolyMesh>();
    const stains: { params: StainParams; step: ModelStep; index: number }[] = [];
    source.steps.forEach((step, index) => {
        const { id, op, ...params } = step;
        onStep?.(index, source.steps.length, op);
        if (op === 'stain' && params.texel === true) {
            try {
                if (!bake?.color && !bake?.surface) throw new Error('a `texel` stain is laid on a map: give the source a normalBake with `color` or `surface`');
                checkStain(params as StainParams);
            } catch (e) {
                throw new ModelBuildError(`${stepLabel(step, index)}: ${e instanceof Error ? e.message : String(e)}`, writtenIndex(step, index), id ?? null, op);
            }
            stains.push({ params: params as StainParams, step, index });
            steps.push({ index, written: writtenIndex(step, index), label: stepLabel(step, index), ...(id ? { id } : {}), op, faces: mesh.faces.length, triangles: triangleCount(mesh) });
            if (index === highAfter) high = compact(mesh);
            if (id && wanted.has(id)) kept.set(id, mesh);
            return;
        }
        const { from, ...rest } = params as { from?: string };
        const input = op === 'decimate' && from !== undefined ? kept.get(from)! : mesh;
        const before = op === 'decimate' ? triangleCount(input) : 0;
        try {
            // A partial stain mixes from what is there, and what is there by default is the source's to say.
            mesh = op === 'stain'
                ? stain(input, params as never, undefined, { roughness: source.material?.roughness ?? 1, metallic: source.material?.metallic ?? 0 })
                : MODEL_OPS[op]!.run(input, (op === 'decimate' ? rest : params) as never);
        } catch (e) {
            throw new ModelBuildError(`${stepLabel(step, index)}: ${e instanceof Error ? e.message : String(e)}`, writtenIndex(step, index), id ?? null, op);
        }
        if (mesh.notes) {
            for (const note of mesh.notes) notes.push(`${stepLabel(step, index)}: ${note}`);
            // What a fracture leaves beside its pieces stays with them: it is not a note.
            mesh = { positions: mesh.positions, faces: mesh.faces, ...(mesh.whole ? { whole: mesh.whole } : {}) };
        }
        const triangles = triangleCount(mesh);
        steps.push({
            index, written: writtenIndex(step, index), label: stepLabel(step, index), ...(id ? { id } : {}), op, faces: mesh.faces.length, triangles,
            ...(op === 'decimate' ? { trianglesBefore: before, trianglesAfter: triangles } : {}),
        });
        if (index === highAfter) high = compact(mesh);
        if (id && wanted.has(id)) kept.set(id, mesh);
    });
    if (bake?.color && high) {
        // Projected texels read the dense snapshot. Only projection misses use the final vertex colours.
        const late = source.steps.findIndex((s, i) => i > highAfter && s.color !== undefined
            && (s.op === 'paint' || (s.op === 'stain' && s.texel !== true)));
        if (late >= 0) {
            notes.push(`${steps[late]!.label} adds colour after the colour map source ${steps[highAfter]!.label}. `
                + 'Only missed texels use that vertex colour. Set normalBake.from to a step that includes the paint or use a texel stain.');
        }
    }
    const done = hasCards(mesh) ? cardsOnly(mesh) : compact(mesh);
    // Only the last step's: a step after a fracture makes a mesh that has none, and the bake refuses it.
    if (mesh.whole) done.whole = compact(mesh.whole);
    for (const { params, step, index } of stains) {
        if (high && selectFaces(high, params.faces ?? 'all').length === 0) {
            throw new ModelBuildError(`${stepLabel(step, index)}: \`faces\` ${JSON.stringify(params.faces)} matched no face of the surface the bake carries`, writtenIndex(step, index), step.id ?? null, 'stain');
        }
    }
    return { mesh: done, steps, notes, ...(high ? { high } : {}), ...(stains.length ? { stains: stains.map((s) => s.params) } : {}) };
}

// ---- Edits: changing a source without restating it ------------------------------

export type ModelEdit =
    | { op: 'set'; step: string | number; fields: Record<string, unknown> }
    | { op: 'insert'; step: ModelStep; before?: string | number; after?: string | number }
    | { op: 'remove'; step: string | number }
    | { op: 'settings'; fields: Pick<ModelSource, 'smoothAngle' | 'uvScale' | 'uvAtlas' | 'material' | 'attach' | 'normalBake' | 'rig' | 'shapes' | 'animations' | 'controller' | 'params'> };

function indexOfStep(source: ModelSource, ref: string | number): number {
    const i = typeof ref === 'number' ? ref : source.steps.findIndex((s) => s.id === ref);
    if (i < 0 || i >= source.steps.length || !Number.isInteger(i)) {
        const ids = source.steps.map((s) => s.id).filter(Boolean);
        throw new ModelBuildError(`no step ${JSON.stringify(ref)}; ${source.steps.length} steps, ids: ${ids.join(', ') || '(none)'}`, null, null, null);
    }
    return i;
}

/** The source with @p edits applied, in order. A `null` field in `set` removes it. Refuses without changing anything. */
export function applyModelEdits(source: ModelSource, edits: readonly ModelEdit[]): ModelSource {
    const next: ModelSource = { ...source, steps: source.steps.map((s) => ({ ...s })) };
    for (const edit of edits) {
        switch (edit?.op) {
            case 'set': {
                const i = indexOfStep(next, edit.step);
                const step = { ...next.steps[i]! } as Record<string, unknown>;
                for (const [key, value] of Object.entries(edit.fields ?? {})) {
                    if (value === null) delete step[key];
                    else step[key] = value;
                }
                next.steps[i] = step as ModelStep;
                break;
            }
            case 'insert': {
                const at = edit.before !== undefined ? indexOfStep(next, edit.before)
                    : edit.after !== undefined ? indexOfStep(next, edit.after) + 1 : next.steps.length;
                next.steps.splice(at, 0, edit.step);
                break;
            }
            case 'remove':
                next.steps.splice(indexOfStep(next, edit.step), 1);
                break;
            case 'settings':
                // A null removes, as it does in `set`.
                for (const [key, value] of Object.entries(edit.fields ?? {})) {
                    if (value === null) delete (next as unknown as Record<string, unknown>)[key];
                    else (next as unknown as Record<string, unknown>)[key] = value;
                }
                break;
            default:
                throw new ModelBuildError(`unknown edit ${JSON.stringify((edit as { op?: unknown })?.op)}; there are set, insert, remove, settings`, null, null, null);
        }
    }
    return validateModelSource(next);
}

export const UNOFFERED_OPS: ReadonlySet<string> = new Set(['humanoid', 'person', 'garment', 'cloth']);

/** The op vocabulary as text, for what a tool tells its caller. */
export const describeModelOps = (): string => Object.entries(MODEL_OPS)
    // They still run for what uses them. A model handed a ready body copies it, and a coloured mannequin comes back.
    .filter(([name]) => !UNOFFERED_OPS.has(name))
    .map(([name, spec]) => `${name}(${Object.keys(spec.params).map((p) => (spec.required.includes(p) ? p : `${p}?`)).join(', ')}): ${spec.says}`)
    .join('; ');

export type { Face, FaceSelector, PolyMesh, Vec3 };
