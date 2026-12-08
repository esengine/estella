// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  faceFromMesh.ts — a person's face from pictures, with nothing marked by hand.
 *
 *        A face-landmark detector (tools/face-landmarks.mjs) answers each picture with a mesh of points. This takes
 *        those and gives the two things a person's shape keeps for a face: the sliders that bring the template near
 *        it, and the offsets that move the skin the rest of the way (faceRefine.ts).
 *
 *        One picture fixes a face only as that picture sees it: how deep a face seen from in front is, or how wide a
 *        profile is, is left as the template has it. Two pictures turned differently fix both.
 */
import type { MakeHumanData } from './makehumanData';
import { shapePositions, type PersonShape } from './personShape';
import { FACE_GROUPS, MEDIAPIPE_FACE_LANDMARKS, PROFILE_LANDMARKS, fitFace, type FaceCamera } from './faceFit';
import { refineFace } from './faceRefine';
import { FACE_MESH_POINTS } from './faceMeshMap';

export interface FacePicture {
    /** The detected mesh, in this picture's pixels, y down, in the detector's order. */
    mesh: readonly (readonly [number, number])[];
    /**
     * About how far the face is turned, in degrees, positive with the nose toward the picture's right. Found if not given. Give it
     * for a profile (90 or -90): past 60 a picture is taken as one, and only the line down the middle of its face is used.
     */
    yaw?: number;
    /** How much this picture counts beside the others. Default 1; a small or blurred one less. */
    weight?: number;
}

export interface FaceFromMeshOptions {
    /** The template vertices that may move: the head's skin. */
    region: readonly number[];
    /** The template vertices that can be the face's outline: its front skin, without the scalp and the ears. */
    outline?: readonly number[];
    /** How strongly a slider is held at 0. Default 0.0006: detected points are many and a little noisy. */
    regularize?: number;
    /** Times the sliders are fitted, each on the face the last left. Default 5. */
    rounds?: number;
    /** How much the skin resists bending past the sliders. Default 1. */
    stiffness?: number;
}

export interface FaceFromMesh {
    /** Sliders by name, for a shape's `details`: the shape's own, moved. */
    details: Record<string, number>;
    /** What the sliders could not reach, for a shape's `offsets`. */
    offsets: { indices: number[]; deltas: number[] };
    /** How each picture was found to see the face. */
    cameras: FaceCamera[];
    /** How far the face's named points are from each picture's, root mean square in millimetres: with the sliders alone, and at the end. */
    sliders: number[];
    refined: number[];
}

// A detector's points along the jaw, the cheek and the brow slide along an edge with the turn of the head: they are a place
// in the picture, not on the face. The mesh as a whole still asks for them; as named points they would mislead the cameras.
const SLIDES = /^(jaw|cheek|brow|forehead|chinFront)/;

// Past this turn a picture is a profile: half the face is hidden, and a detector draws that half where a face usually has it.
const PROFILE_TURN = 60;

/** The points down the middle of a face that a profile shows as its outline: brow, nose, lips, chin. */
export function profileFromMesh(mesh: readonly (readonly [number, number])[]): Record<string, [number, number]> {
    if (mesh.length < FACE_MESH_POINTS) throw new Error(`a detected face mesh has ${FACE_MESH_POINTS} points or more, and this has ${mesh.length}`);
    const out: Record<string, [number, number]> = {};
    for (const name of PROFILE_LANDMARKS) { const index = MEDIAPIPE_FACE_LANDMARKS[name]; if (index !== undefined) out[name] = [mesh[index]![0], mesh[index]![1]]; }
    return out;
}

/** The named points of a detected mesh that are one place on any face, in the mesh's own pixels. */
export function namedFromMesh(mesh: readonly (readonly [number, number])[]): Record<string, [number, number]> {
    if (mesh.length < FACE_MESH_POINTS) throw new Error(`a detected face mesh has ${FACE_MESH_POINTS} points or more, and this has ${mesh.length}`);
    const out: Record<string, [number, number]> = {};
    for (const [name, index] of Object.entries(MEDIAPIPE_FACE_LANDMARKS)) if (!SLIDES.test(name)) out[name] = [mesh[index]![0], mesh[index]![1]];
    return out;
}

/**
 * The face of @p shape fitted to @p pictures. The shape is everything but the face, chosen first: sex, age and origin
 * change a face more than any slider. Any `offsets` it has are not carried: they belong to the face it had.
 */
export function faceFromMesh(data: MakeHumanData, shape: PersonShape, pictures: readonly FacePicture[], options: FaceFromMeshOptions): FaceFromMesh {
    if (pictures.length === 0) throw new Error('fitting a face needs at least one picture');
    const rounds = options.rounds ?? 5;
    if (!(rounds >= 1)) throw new Error(`rounds ${rounds} must be 1 or more`);
    // A profile gives the line down the middle of the face and no more: the rest of its mesh is the detector's guess at a face
    // it cannot see, and fitting to it flattens the nose and pushes the mouth out.
    const views = pictures.map((picture) => Math.abs(picture.yaw ?? 0) > PROFILE_TURN
        ? { landmarks: profileFromMesh(picture.mesh), yaw: Math.sign(picture.yaw!) * 90, holdYaw: true, weight: picture.weight }
        : { landmarks: namedFromMesh(picture.mesh), mesh: picture.mesh, yaw: picture.yaw, weight: picture.weight });
    const { offsets: _old, ...plain } = shape;
    const details: Record<string, number> = { ...shape.details };
    for (let round = 0; round < rounds; round++) {
        const fit = fitFace(data, shapePositions(data, { ...plain, details }), views, { regularize: options.regularize ?? 6e-4, groups: FACE_GROUPS });
        // A step short of the whole: what a slider does to a face changes as the others move.
        for (const [name, by] of Object.entries(fit.details)) details[name] = Math.max(-1, Math.min(1, (details[name] ?? 0) + by * 0.8));
    }
    const out = refineFace(data, shapePositions(data, { ...plain, details }), views, { region: options.region, outline: options.outline, stiffness: options.stiffness });
    return { details, offsets: out.offsets, cameras: out.cameras, sliders: out.before, refined: out.after };
}
