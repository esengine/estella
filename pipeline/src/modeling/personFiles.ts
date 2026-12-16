// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  personFiles.ts — a person as the files a project holds: from a build and, where there are any, pictures of a face.
 *
 *        A person is not one mesh under one material. Skin scatters light, an eye is a ball behind a clear dome, teeth sit in
 *        the dark: each is drawn by its own shader (sdk character shaders), so each is a mesh of its own. This makes them
 *        all from one description and says how they go together: the body with its skin's pictures, the eyes, the mouth,
 *        the lashes, the materials that draw them, and a prefab that stands them in one place.
 *
 *        With pictures, the face is fitted to them first (people/faceFromMesh.ts) and the skin's colour is taken from them
 *        (people/faceProject.ts). A picture comes as its pixels and the mesh a face-landmark detector found in it: finding
 *        that mesh needs a browser, and is the caller's to do (tools/face-landmarks.mjs, or the editor).
 *
 *        Node only, as the bake it runs is.
 */
import { PREFAB_FORMAT_VERSION } from 'esengine';
import { PNG } from 'pngjs';
import { bakeModelFiles, type ModelFile, type ModelFileOptions } from './modelFiles';
import { PERSON_TAGS, personData, personFaceVertices, personHeadVertices, personScalpFaces, personShapeOf, type PersonParams } from './person';
import { shapePositions } from '../people/personShape';
import { paintSkin, poreNormals, type SkinPaint } from '../people/facePaint';
import { eyeMaps } from '../people/eyeMaps';
import { lashPicture } from '../people/lashPicture';
import { faceFromMesh } from '../people/faceFromMesh';
import { projectSkin } from '../people/faceProject';
import { faceShadowMap } from '../people/faceShadow';

export interface PersonFacePicture {
    /** Four bytes a pixel, rows from the top, as a picture stores colour. */
    rgba: Uint8Array;
    width: number;
    height: number;
    /** The face mesh a detector found in it, in its pixels: 468 points or more, in the detector's order. */
    mesh: readonly (readonly [number, number])[];
    /** About how far the face is turned, in degrees, positive with the nose toward the picture's right. */
    yaw?: number;
    /** How much this picture counts beside the others. Default 1. */
    weight?: number;
}

export interface PersonFilesInput {
    /** How the person is drawn. `realistic` (default) shades skin as skin; `toon` draws it in the Toon shader with an outline and a face shadow worked out from this head. */
    style?: 'realistic' | 'toon';
    /** The body, as a `person` step's own fields: sex, age, build, origin, and any face sliders set by hand. */
    body: PersonParams;
    /** Pictures of the face to fit and to take the skin from. Two turned differently fix a face; one fixes it as that one sees it. */
    faces?: readonly PersonFacePicture[];
    /** What is drawn on the skin: its tone, and brows, lids, blush and lips. With pictures, those come from the pictures unless set here. */
    paint?: SkinPaint;
    /** With pictures: whether the skin's colour is taken from them. Default true. */
    project?: boolean;
    /** The iris, two colours from its rim to its middle. Default a mid brown. */
    iris?: readonly [number, number, number];
}

export interface PersonFiles {
    files: ModelFile[];
    /** The prefab that stands the parts together, by its file name. */
    prefab: string;
    /** How each picture was found to see the face, and how far the fitted face is from it, in millimetres. */
    fit: { yaw: number; sliders: number; refined: number }[];
    notes: string[];
}

const png = (width: number, height: number, rgba: Uint8Array): Uint8Array => {
    const out = new PNG({ width, height });
    out.data.set(rgba);
    return PNG.sync.write(out);
};
const json = (doc: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`);
const DATA_MAP = { sRGB: false };

/**
 * The files of a person named @p stem. `assetDir` in @p options is where in the project they will lie: materials and the
 * prefab name their pictures and meshes from there.
 */
export async function personFiles(input: PersonFilesInput, stem: string, options: ModelFileOptions = {}): Promise<PersonFiles> {
    const dir = options.assetDir ? `${options.assetDir.replace(/\/+$/, '')}/` : '';
    const placed = (name: string): string => `${dir}${name}`;
    const data = personData(input.body.data);
    const base = data.base();
    const notes: string[] = [];
    const faces = input.faces ?? [];

    let body: PersonParams = input.body;
    const fit: PersonFiles['fit'] = [];
    let cameras: ReturnType<typeof faceFromMesh>['cameras'] = [];
    if (faces.length > 0) {
        const found = faceFromMesh(data, personShapeOf(body), faces, { region: personHeadVertices(data), outline: personFaceVertices(data) });
        body = { ...body, details: found.details, offsets: found.offsets };
        cameras = found.cameras;
        found.cameras.forEach((camera, i) => fit.push({ yaw: camera.yaw, sliders: found.sliders[i]!, refined: found.refined[i]! }));
        if (faces.length === 1) notes.push('one picture fixes the face as that picture sees it: how deep a face seen from in front is, or how wide a profile, stays the template\'s. A second picture turned differently fixes both');
    }
    const positions = shapePositions(data, personShapeOf(body));
    const scalpFaces = personScalpFaces(data);
    const projecting = faces.length > 0 && (input.project ?? true);
    // What a picture shows of a brow, a lid or the lips is that face's own: the drawn ones stand aside for it unless asked for.
    const off = { strength: 0 };
    const painted = paintSkin(base, positions, { ...(projecting ? { brows: off, liner: off, shadow: off, blush: off, lips: off } : {}), ...input.paint, scalpFaces });
    let skin = painted.rgba;
    if (projecting) {
        const made = projectSkin(base, positions, painted, faces.map((face, i) => ({ rgba: face.rgba, width: face.width, height: face.height, mesh: face.mesh, weight: face.weight, camera: cameras[i]! })), { region: personHeadVertices(data) });
        skin = made.rgba;
        notes.push('the skin\'s colour is the pictures\': hair lying over the face in a picture is on the skin too, and a small face in a picture gives a soft skin');
    }
    const eye = eyeMaps(256, 0.21);

    const files: ModelFile[] = [
        { name: `${stem}_skin.png`, bytes: png(painted.size, painted.size, skin) },
        { name: `${stem}_skin_surface.png`, bytes: png(painted.size, painted.size, painted.surface), importer: DATA_MAP },
        { name: `${stem}_pores.png`, bytes: png(256, 256, poreNormals(256)), importer: DATA_MAP },
        { name: `${stem}_eye_depth.png`, bytes: png(256, 256, eye.depth), importer: DATA_MAP },
        { name: `${stem}_eye_normal.png`, bytes: png(256, 256, eye.normal), importer: DATA_MAP },
    ];
    // The upper lashes are cards cut into hairs by this picture's alpha, not a solid strip.
    const lashes = lashPicture(input.body.lashes?.density ?? 120);
    files.push({ name: `${stem}_lashes.png`, bytes: png(lashes.width, lashes.height, lashes.rgba) });

    // The parts, each the whole person with all but its own faces taken away, so each is the same shape in the same place.
    const person = { op: 'person', ...body, painted: true };
    const only = (keep: readonly string[]): unknown => ({ op: 'delete', faces: { tag: PERSON_TAGS.filter((tag) => !keep.includes(tag)) } });
    const BALL = ['eye', 'iris', 'pupil'], MOUTH = ['teeth', 'tongue'];
    const parts: [string, unknown][] = [
        [stem, { version: 1, smoothAngle: 180, steps: [person, { op: 'delete', faces: { tag: [...BALL, ...MOUTH, 'lashes', 'lowerLashes'] } }] }],
        [`${stem}_eyes`, { version: 1, smoothAngle: 180, steps: [person, only(BALL)] }],
        [`${stem}_mouth`, { version: 1, smoothAngle: 180, material: { roughness: 0.35 }, steps: [{ op: 'person', ...body }, only(MOUTH)] }],
        [`${stem}_lashes`, { version: 1, smoothAngle: 180, material: { roughness: 0.6, alpha: 'cutout', cutoff: 0.35 }, steps: [{ op: 'person', ...body }, only(['lashes'])] }],
    ];
    for (const [name, source] of parts) {
        const made = await bakeModelFiles(source, name, options);
        files.push(...made.files);
        files.push({ name: `${name}.esmodel`, bytes: json(source) });
    }

    const material = (shader: string, properties: Record<string, unknown>): Uint8Array => json({ version: '1.0', type: 'material', shader, blendMode: 0, depthTest: true, depthWrite: true, properties });
    const toon = input.style === 'toon';
    if (toon) {
        const shadow = faceShadowMap(base, positions, personFaceVertices(data));
        files.push({ name: `${stem}_face_shadow.png`, bytes: png(shadow.size, shadow.size, shadow.rgba), importer: DATA_MAP });
    }
    // The wrap past the terminator adds light, so a little goes a long way: more than this and pale skin reads as orange wax.
    files.push({ name: `${stem}_skin.esmaterial`, bytes: toon ? material('builtin:toon', {
        u_faceMap: placed(`${stem}_face_shadow.png`), u_faceSides: 1, u_faceStrength: 1, u_bands: 1, u_specThreshold: 1,
        u_shadeColor: { r: 0.8, g: 0.56, b: 0.56, a: 1 }, u_outlineWidth: 2, u_outlineColor: { r: 0.12, g: 0.06, b: 0.05, a: 1 },
    }) : material('builtin:skin', {
        u_ormMap: placed(`${stem}_skin_surface.png`), u_detailMap: placed(`${stem}_pores.png`), u_detailStrength: 0.55, u_detailTile: 110,
        u_roughness: 1.15, u_specular: 0.45, u_lobe2: 0.1, u_lobe2Roughness: 0.35, u_sssWrap: 0.1, u_translucency: 0.12, u_fuzz: 0.06, u_sssColor: { r: 0.9, g: 0.6, b: 0.55, a: 1 },
    }) });
    const iris = input.iris ?? [0.46, 0.36, 0.24];
    files.push({ name: `${stem}_eye.esmaterial`, bytes: material('builtin:eye', {
        u_depthMap: placed(`${stem}_eye_depth.png`), u_irisNormalMap: placed(`${stem}_eye_normal.png`), u_scleraColor: { r: 0.86, g: 0.85, b: 0.83, a: 1 },
        u_irisColor: { r: iris[0], g: iris[1], b: iris[2], a: 1 }, u_irisColor2: { r: iris[0] * 0.35, g: iris[1] * 0.3, b: iris[2] * 0.3, a: 1 },
        u_irisSize: 0.21, u_pupilSize: 0.32, u_limbal: 0.75, u_irisDepth: 0.04, u_lidShadow: 0.5, u_lidStart: 0.25,
    }) });

    const white = { r: 1, g: 1, b: 1, a: 1 };
    const part = (id: string, name: string, mesh: string, materialFile: string, more: Record<string, unknown> = {}): unknown => ({
        prefabEntityId: id, name, parent: 'root', children: [], visible: true,
        components: [
            { type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } },
            { type: 'MeshRenderer', data: { mesh: placed(`${mesh}.esmesh`), material: placed(materialFile), color: white, lit: true, opaque: true, cullBackfaces: false, enabled: true, ...more } },
        ],
    });
    const prefab = `${stem}.esprefab`;
    files.push({ name: prefab, bytes: json({
        version: PREFAB_FORMAT_VERSION, name: stem, rootEntityId: 'root',
        entities: [
            { prefabEntityId: 'root', name: stem, parent: null, children: ['body', 'eyes', 'mouth', 'lashes'], visible: true, components: [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } }] },
            part('body', 'Body', stem, `${stem}_skin.esmaterial`, { texture: placed(`${stem}_skin.png`) }),
            part('eyes', 'Eyes', `${stem}_eyes`, `${stem}_eye.esmaterial`),
            // Shaded as the inside of a closed mouth is: lit as the face, teeth read as a white line between the lips.
            part('mouth', 'Mouth', `${stem}_mouth`, `${stem}_mouth.esmaterial`, { color: { r: 0.4, g: 0.36, b: 0.34, a: 1 } }),
            part('lashes', 'Lashes', `${stem}_lashes`, `${stem}_lashes.esmaterial`, { color: { r: 0.12, g: 0.09, b: 0.08, a: 1 }, texture: placed(`${stem}_lashes.png`) }),
        ],
    }) });
    notes.push('the person is in metres, 1.5 to 1.9 tall: in a scene whose unit is a centimetre, scale the prefab by 100. A light that shadows it wants a `shadowExtent` near the head\'s size for a portrait, or the nose\'s shadow breaks into blocks');
    return { files, prefab, fit, notes };
}
