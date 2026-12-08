// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  face-landmarks.mjs — the points of the face in a picture, for fitting a person's face to it.
 *
 *   node tools/face-landmarks.mjs <picture> [--box x0,y0,x1,y1] [--out file.json] [--fetch]
 *
 * Answers JSON: `picture` [width, height], `box` looked in, `points` — 478 [x, y] in the picture's own pixels, the
 * first 468 in the order pipeline/src/people/faceMeshMap.ts places on the template — and `yaw`, degrees the face is
 * turned, positive with the nose toward the picture's right. With no face found it says so and exits 1.
 *
 * The detector is MediaPipe's Face Landmarker (the @mediapipe/tasks-vision package). Its model file is not in the
 * repository or the package: it is looked for at ESTELLA_FACE_MODEL, then in the machine's cache folder, and `--fetch`
 * downloads it there (3.8 MB, from Google's model store) and checks it is the file this was written against.
 * pipeline/src/people/faceModel.ts keeps the same file in the same place by the same digest, for the editor.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runElectron } from './lib/electronRun.mjs';
import { ROOT } from './lib/repo.mjs';

export const FACE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const FACE_MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';

/** Where the model file is kept on this machine when nothing names another place. */
export function faceModelCache() {
    const base = process.platform === 'win32' ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
        : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches')
        : process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache');
    return path.join(base, 'estella', 'models', 'face', 'face_landmarker.task');
}

/** The model file to use, downloaded first when @p fetchIt and it is not there. Throws saying how to get it otherwise. */
export async function faceModel({ fetch: fetchIt = false } = {}) {
    const named = process.env.ESTELLA_FACE_MODEL;
    if (named) {
        if (!existsSync(named)) throw new Error(`ESTELLA_FACE_MODEL names ${named}, which is not there`);
        return named;
    }
    const file = faceModelCache();
    if (existsSync(file)) return file;
    if (!fetchIt) throw new Error(`the face detector's model is not on this machine. Run again with --fetch to download it (3.8 MB) from\n  ${FACE_MODEL_URL}\nto ${file}, or put the file there, or name one with ESTELLA_FACE_MODEL.`);
    const answer = await fetch(FACE_MODEL_URL);
    if (!answer.ok) throw new Error(`downloading the face model: HTTP ${answer.status} from ${FACE_MODEL_URL}`);
    const bytes = Buffer.from(await answer.arrayBuffer());
    const sum = createHash('sha256').update(bytes).digest('hex');
    if (sum !== FACE_MODEL_SHA256) throw new Error(`the downloaded face model is not the file expected (sha256 ${sum}, wanted ${FACE_MODEL_SHA256}): not kept`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
}

/**
 * How far a face is turned, in degrees, from the detector's pose matrix (4x4, column by column). Positive with the nose
 * toward the picture's right, which is how the face fit counts it.
 */
export function yawOf(turn) {
    return Math.atan2(turn[8], turn[10]) * 180 / Math.PI;
}

/** The face in @p picture: see the file's head for what comes back. `box` is [x0, y0, x1, y1] in the picture's pixels. */
export async function faceLandmarks(picture, { box, fetch: fetchIt = false } = {}) {
    if (!existsSync(picture)) throw new Error(`no picture at ${picture}`);
    if (box && !(box.length === 4 && box.every(Number.isFinite))) throw new Error('a box is four numbers: x0,y0,x1,y1');
    const model = await faceModel({ fetch: fetchIt });
    const folder = mkdtempSync(path.join(os.tmpdir(), 'estella-face-'));
    try {
        const out = path.join(folder, 'face.json');
        const run = runElectron([path.join(ROOT, 'tools', 'face-landmarks', 'run.mjs')], {
            encoding: 'utf8', cwd: ROOT,
            env: { ESTELLA_FACE_PICTURE: path.resolve(picture), ESTELLA_FACE_MODEL: model, ESTELLA_FACE_OUT: out, ESTELLA_FACE_BOX: box ? box.join(',') : '' },
        });
        if (run.status !== 0 || !existsSync(out)) throw new Error(`the detector did not answer: ${`${run.stderr ?? ''}`.trim().split('\n').filter((l) => l.includes('face-landmarks:')).join(' ') || `exit ${run.status}`}`);
        const got = JSON.parse(readFileSync(out, 'utf8'));
        if (got.faces === 0) throw new Error(`no face found in ${picture}${box ? ` inside ${box.join(',')}` : ''}: a small face in a large picture needs --box round it`);
        return { picture: got.picture, box: got.box, points: got.points, yaw: got.turn ? yawOf(got.turn) : null };
    } finally { rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const args = process.argv.slice(2);
    const take = (flag) => { const i = args.indexOf(flag); if (i < 0) return undefined; const [, value] = args.splice(i, 2); return value; };
    const box = take('--box'), out = take('--out');
    const fetchIt = args.includes('--fetch');
    const picture = args.find((a) => !a.startsWith('--'));
    if (!picture) { console.error('usage: node tools/face-landmarks.mjs <picture> [--box x0,y0,x1,y1] [--out file.json] [--fetch]'); process.exit(2); }
    try {
        const face = await faceLandmarks(picture, { box: box ? box.split(',').map(Number) : undefined, fetch: fetchIt });
        const text = JSON.stringify(face);
        if (out) { writeFileSync(out, text); console.log(`face: ${face.points.length} points, turned ${face.yaw === null ? 'unknown' : `${face.yaw.toFixed(0)} degrees`}, written to ${out}`); }
        else console.log(text);
    } catch (e) { console.error(`face-landmarks: ${e.message}`); process.exit(1); }
}
