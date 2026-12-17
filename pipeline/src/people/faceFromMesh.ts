// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  faceFromMesh.ts
 * @brief Fits a person's face to detected landmark meshes (tools/face-landmarks.mjs): sliders, then skin offsets (faceRefine.ts).
 *
 * One picture fixes only what it sees (a front view leaves depth, a profile leaves width as the template has it); two
 * pictures at different turns fix both.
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
     * Approximate turn in degrees, positive with the nose toward the picture's right; estimated if absent. Give ±90 for a
     * profile: past 60 only the midline of the face is used.
     */
    yaw?: number;
    /** Relative weight among the pictures. Default 1; less for a small or blurred one. */
    weight?: number;
    /** RGBA pixels, rows from the top. With them a profile is read from the face's edge against a plain background, which is
     *  more accurate than the detector's points on a half-seen face. */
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
    /** Per-picture RMS landmark error in millimetres: after the sliders alone, and after refinement. */
    sliders: number[];
    refined: number[];
}

// Jaw, cheek and brow points slide along the silhouette as the head turns: places in the picture, not on the face. The
// mesh still uses them, but as named points they would mislead the camera fit.
const SLIDES = /^(jaw|cheek|brow|forehead|chinFront)/;

// Past this turn a picture is a profile: the detector invents the hidden half of the face.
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
 * The face of @p shape fitted to @p pictures. Choose the rest of the shape first: sex, age and origin change a face more
 * than any slider. Existing `offsets` are dropped, since they belong to the old face.
 */
export function faceFromMesh(data: MakeHumanData, shape: PersonShape, pictures: readonly FacePicture[], options: FaceFromMeshOptions): FaceFromMesh {
    if (pictures.length === 0) throw new Error('fitting a face needs at least one picture');
    const rounds = options.rounds ?? 5;
    if (!(rounds >= 1)) throw new Error(`rounds ${rounds} must be 1 or more`);
    // The head's skin as triangles, for reading its own profile.
    const inHead = new Set(options.region), headTriangles: number[] = [];
    for (const face of data.base().faces) {
        if (face.group !== 'body' || !face.v.every((v) => inHead.has(v))) continue;
        for (let k = 1; k + 1 < face.v.length; k++) headTriangles.push(face.v[0]!, face.v[k]!, face.v[k + 1]!);
    }
    const views = pictures.map((picture) => {
        if (Math.abs(picture.yaw ?? 0) <= PROFILE_TURN) return { landmarks: namedFromMesh(picture.mesh), mesh: picture.mesh, yaw: picture.yaw, weight: picture.weight };
        // A profile contributes only the midline: the rest of its mesh is the detector's guess, and fitting to it flattens
        // the nose and pushes the mouth out.
        const facing = picture.yaw! < 0 ? -1 : 1;
        const held = { yaw: facing * 90, holdYaw: true, weight: picture.weight };
        if (picture.rgba && picture.width && picture.height) {
            // The mesh bounds the head; the box adds room before the face for background.
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const q of picture.mesh.slice(0, FACE_MESH_POINTS)) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
            const w = x1 - x0, h = y1 - y0;
            const box = facing < 0 ? [x0 - w * 0.5, y0 - h * 0.1, x1, y1 + h * 0.3] : [x0, y0 - h * 0.1, x1 + w * 0.5, y1 + h * 0.3];
            try {
                // Skin colour: the median under the mesh points, most of which lie on a cheek.
                const tones: number[][] = [[], [], []];
                for (const q of picture.mesh.slice(0, FACE_MESH_POINTS)) {
                    const px = Math.round(q[0]), py = Math.round(q[1]);
                    if (px < 0 || py < 0 || px >= picture.width || py >= picture.height) continue;
                    for (let k = 0; k < 3; k++) tones[k]!.push(picture.rgba[(py * picture.width + px) * 4 + k]!);
                }
                const skin = tones.map((values) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0);
                const read = profileLine(picture.rgba, picture.width, picture.height, box, facing, skin);
                // Nose and chin fix the camera (else the detector's points stand in). The head's own profile is read the same
                // way, so nose tip, nasion, subnasale and chin match on both and give the head's scale and offset; a named
                // vertex is not where an edge says a chin ends.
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
                    // No point is pinned to a vertex (that would drag the nose); the skin follows the line instead.
                    return { landmarks: {}, outline: read.line.filter((_, k) => k % 2 === 0), ...held, cameraOn };
                }
            } catch { /* no plain background: fall back to the detector's points */ }
        }
        return { landmarks: profileFromMesh(picture.mesh), ...held };
    });
    const { offsets: _old, ...plain } = shape;
    const details: Record<string, number> = { ...shape.details };
    for (let round = 0; round < rounds; round++) {
        const fit = fitFace(data, shapePositions(data, { ...plain, details }), views, { regularize: options.regularize ?? 6e-4, groups: FACE_GROUPS });
        // Damped step: each slider's effect changes as the others move.
        for (const [name, by] of Object.entries(fit.details)) details[name] = Math.max(-1, Math.min(1, (details[name] ?? 0) + by * 0.8));
    }
    const out = refineFace(data, shapePositions(data, { ...plain, details }), views, { region: options.region, outline: options.outline, stiffness: options.stiffness });
    return { details, offsets: out.offsets, cameras: out.cameras, sliders: out.before, refined: out.after };
}
