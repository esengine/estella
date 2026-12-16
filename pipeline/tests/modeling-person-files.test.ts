// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A person as the files a project holds: the parts, their pictures and materials, and the prefab that stands them together. */
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { findMakeHumanData } from '../src/people/makehumanData';
import { shapePositions } from '../src/people/personShape';
import { FACE_MESH_MAP } from '../src/people/faceMeshMap';
import { personData } from '../src/modeling/person';
import { personFiles } from '../src/modeling/personFiles';

// The template is MakeHuman's, which is not in the repository: these run where it is installed or has been fetched.
describe.skipIf(!findMakeHumanData())('a person\'s files', () => {
    const text = (files: { name: string; bytes: Uint8Array }[], name: string): string => new TextDecoder().decode(files.find((f) => f.name === name)!.bytes);

    it('makes the parts, their pictures and materials, and a prefab that names them where they will lie', async () => {
        const made = await personFiles({ body: { gender: 0, age: 25 }, paint: { size: 256 } }, 'mei', { assetDir: 'assets/people' });
        const names = made.files.map((f) => f.name);
        for (const name of ['mei.esmesh', 'mei_eyes.esmesh', 'mei_mouth.esmesh', 'mei_lashes.esmesh', 'mei.esmodel', 'mei_skin.png', 'mei_skin_surface.png', 'mei_pores.png', 'mei_eye_depth.png', 'mei_eye_normal.png', 'mei_skin.esmaterial', 'mei_eye.esmaterial', 'mei_mouth.esmaterial', 'mei_lashes.esmaterial', 'mei.esprefab']) expect(names).toContain(name);
        expect(new Set(names).size).toBe(names.length);
        expect(made.prefab).toBe('mei.esprefab');
        expect(made.fit).toEqual([]);
        // The skin's picture is the size asked, and a data map says it is not colour.
        const skin = PNG.sync.read(Buffer.from(made.files.find((f) => f.name === 'mei_skin.png')!.bytes));
        expect([skin.width, skin.height]).toEqual([256, 256]);
        expect(made.files.find((f) => f.name === 'mei_skin_surface.png')!.importer).toEqual({ sRGB: false });
        expect(made.files.find((f) => f.name === 'mei_skin.png')!.importer).toBeUndefined();
        // The prefab draws each part with its own mesh and material, from the folder they were said to lie in.
        const prefab = JSON.parse(text(made.files, 'mei.esprefab')) as { entities: { name: string; components: { type: string; data: Record<string, unknown> }[] }[] };
        const renderer = (name: string): Record<string, unknown> => prefab.entities.find((e) => e.name === name)!.components.find((c) => c.type === 'MeshRenderer')!.data;
        expect(renderer('Body')).toMatchObject({ mesh: 'assets/people/mei.esmesh', material: 'assets/people/mei_skin.esmaterial', texture: 'assets/people/mei_skin.png', opaque: true });
        expect(renderer('Eyes')).toMatchObject({ mesh: 'assets/people/mei_eyes.esmesh', material: 'assets/people/mei_eye.esmaterial' });
        expect(renderer('Mouth').mesh).toBe('assets/people/mei_mouth.esmesh');
        expect(renderer('Lashes')).toMatchObject({ mesh: 'assets/people/mei_lashes.esmesh', texture: 'assets/people/mei_lashes.png' });
        // The lashes are cut into hairs by their picture's alpha.
        expect(JSON.parse(text(made.files, 'mei_lashes.esmaterial')).properties.u_alphaCutoff).toBeGreaterThan(0);
        const lashes = PNG.sync.read(Buffer.from(made.files.find((f) => f.name === 'mei_lashes.png')!.bytes));
        expect(lashes.width).toBeGreaterThan(lashes.height);
        const skinMaterial = JSON.parse(text(made.files, 'mei_skin.esmaterial')) as { shader: string; properties: Record<string, unknown> };
        expect(skinMaterial.shader).toBe('builtin:skin');
        expect(skinMaterial.properties.u_ormMap).toBe('assets/people/mei_skin_surface.png');
        expect(JSON.parse(text(made.files, 'mei_eye.esmaterial')).shader).toBe('builtin:eye');
        // The body's own source can be baked again as it stands.
        expect(JSON.parse(text(made.files, 'mei.esmodel')).steps[0]).toMatchObject({ op: 'person', gender: 0, age: 25, painted: true });
        expect(made.notes.join(' ')).toContain('in metres');
    }, 240000);

    it('fits the face to a picture and takes the skin from it, and says what one picture cannot fix', async () => {
        const data = personData();
        const wanted = shapePositions(data, { gender: 0, age: 25, details: { 'chin/chin-height-decr-incr': 0.7 } });
        const W = 400, H = 500, v0 = FACE_MESH_MAP[1]!;
        // A camera square on the face with the nose's tip at the middle of the picture, and every pixel one warm colour.
        const tip = [0, 1, 2].map((k) => v0[3] * wanted[v0[0] * 3 + k]! + v0[4] * wanted[v0[1] * 3 + k]! + v0[5] * wanted[v0[2] * 3 + k]!);
        const mesh = FACE_MESH_MAP.map((place): [number, number] => {
            let x = 0, y = 0;
            for (let k = 0; k < 3; k++) { x += wanted[place[k]! * 3]! * place[3 + k]!; y += wanted[place[k]! * 3 + 1]! * place[3 + k]!; }
            return [W / 2 + 1500 * (x - tip[0]!), H / 2 - 1500 * (y - tip[1]!)];
        });
        const rgba = new Uint8Array(W * H * 4);
        for (let i = 0; i < W * H; i++) rgba.set([210, 170, 150, 255], i * 4);
        const made = await personFiles({ body: { gender: 0, age: 25 }, faces: [{ rgba, width: W, height: H, mesh, yaw: 0 }], paint: { size: 256 } }, 'lan');
        expect(made.fit.length).toBe(1);
        expect(Math.abs(made.fit[0]!.yaw)).toBeLessThan(5);
        expect(made.fit[0]!.refined).toBeLessThan(1.5);
        expect(made.notes.join(' ')).toContain('one picture');
        // The fitted face went into the body's source, and the middle of the face took the picture's colour.
        const step = JSON.parse(new TextDecoder().decode(made.files.find((f) => f.name === 'lan.esmodel')!.bytes)).steps[0] as { details: Record<string, number>; offsets: { indices: number[] } };
        expect(Object.keys(step.details).length).toBeGreaterThan(0);
        expect(step.offsets.indices.length).toBeGreaterThan(100);
        const skin = PNG.sync.read(Buffer.from(made.files.find((f) => f.name === 'lan_skin.png')!.bytes));
        let near = 0;
        for (let i = 0; i < skin.width * skin.height; i++) if (Math.abs(skin.data[i * 4]! - 210) < 6 && Math.abs(skin.data[i * 4 + 1]! - 170) < 6 && Math.abs(skin.data[i * 4 + 2]! - 150) < 6) near++;
        expect(near).toBeGreaterThan(200);
    }, 240000);
});
