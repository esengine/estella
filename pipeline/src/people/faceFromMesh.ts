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
import { headProfile, profileLine, profilePlaces } from './profileLine';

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
    /**
     * The picture's own pixels, four bytes each, rows from the top. With them a profile is read off the picture itself: the edge
     * of the face against a plain background, which is truer than a detector's points on a face it sees half of.
     */
    rgba?: Uint8Array;
    width?: number;
    height?: number;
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
    // The head's skin as triangles, for reading its own profile.
    const inHead = new Set(options.region), headTriangles: number[] = [];
    for (const face of data.base().faces) {
        if (face.group !== 'body' || !face.v.every((v) => inHead.has(v))) continue;
        for (let k = 1; k + 1 < face.v.length; k++) headTriangles.push(face.v[0]!, face.v[k]!, face.v[k + 1]!);
    }
    const views = pictures.map((picture) => {
        if (Math.abs(picture.yaw ?? 0) <= PROFILE_TURN) return { landmarks: namedFromMesh(picture.mesh), mesh: picture.mesh, yaw: picture.yaw, weight: picture.weight };
        const facing = picture.yaw! < 0 ? -1 : 1;
        const held = { yaw: facing * 90, holdYaw: true, weight: picture.weight };
        if (picture.rgba && picture.width && picture.height) {
            // The detector's mesh still says where the head is: the box is that, and room before the face for the background.
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const q of picture.mesh.slice(0, FACE_MESH_POINTS)) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
            const w = x1 - x0, h = y1 - y0;
            const box = facing < 0 ? [x0 - w * 0.5, y0 - h * 0.1, x1, y1 + h * 0.3] : [x0, y0 - h * 0.1, x1 + w * 0.5, y1 + h * 0.3];
            try {
                // The skin's colour here: the middle value of the picture under the mesh's points, most of which lie on a cheek.
                const tones: number[][] = [[], [], []];
                for (const q of picture.mesh.slice(0, FACE_MESH_POINTS)) {
                    const px = Math.round(q[0]), py = Math.round(q[1]);
                    if (px < 0 || py < 0 || px >= picture.width || py >= picture.height) continue;
                    for (let k = 0; k < 3; k++) tones[k]!.push(picture.rgba[(py * picture.width + px) * 4 + k]!);
                }
                const skin = tones.map((values) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0);
                const read = profileLine(picture.rgba, picture.width, picture.height, box, facing, skin);
                // A nose and a chin fix the camera; fewer, and the detector's points stand in.
                // The same reading is made of the head's own profile, so the tip of the nose, the dips above and under it and the
                // end of the chin are the same four places on the picture and on the head: laid one on the other, they say how
                // large the head is in the picture and where. A vertex named for a chin is not where an edge says a chin ends.
                const marks = read.landmarks;
                if (marks.nasion && marks.subnasale && marks.chinBottom) {
                    const cameraOn = (positions: Float32Array): FaceCamera => {
                        const own = headProfile(positions, headTriangles);
                        const places = profilePlaces(own.forward);
                        const pairs: [number[], readonly number[]][] = [];
                        const pair = (row: number, mark: readonly number[] | undefined): void => {
                            if (row >= 0 && mark) pairs.push([[facing * own.forward[row]! * own.step, -(own.top - row * own.step)], mark]);
                        };
                        if (places) { pair(places.tip, marks.noseTip); pair(places.nasion, marks.nasion); pair(places.under, marks.subnasale); pair(places.chin, marks.chinBottom); }
                        if (pairs.length < 3) throw new Error('the profile of the head itself has no nose and chin to lay those of the picture on');
                        let mx = 0, my = 0, qx = 0, qy = 0;
                        for (const [m, q] of pairs) { mx += m[0]!; my += m[1]!; qx += q[0]!; qy += q[1]!; }
                        mx /= pairs.length; my /= pairs.length; qx /= pairs.length; qy /= pairs.length;
                        let dot = 0, size = 0;
                        for (const [m, q] of pairs) { dot += (m[0]! - mx) * (q[0]! - qx) + (m[1]! - my) * (q[1]! - qy); size += (m[0]! - mx) ** 2 + (m[1]! - my) ** 2; }
                        const scale = dot / size;
                        return { scale, yaw: facing * 90, pitch: 0, roll: 0, offset: [qx - scale * mx, qy - scale * my], error: 0 };
                    };
                    // No point of it is held to a vertex: the vertex named for a nose's tip is near where an edge says the tip is, not
                    // at it, and held to it the nose is dragged. The line is what the skin is asked to follow.
                    return { landmarks: {}, outline: read.line.filter((_, k) => k % 2 === 0), ...held, cameraOn };
                }
            } catch { /* no plain background to read an edge against: the detector's points, below */ }
        }
        return { landmarks: profileFromMesh(picture.mesh), ...held };
    });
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
