// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  faceModel.ts
 * @brief Locates or fetches the MediaPipe Face Landmarker model file on this machine.
 *
 * The model ships in neither @mediapipe/tasks-vision nor this repository. tools/face-landmarks.mjs uses the same path and digest.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const FACE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
export const FACE_MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';

/** The default cache path of the model file. */
export function faceModelCache(): string {
    const base = process.platform === 'win32' ? process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
        : process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches')
        : process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache');
    return join(base, 'estella', 'models', 'face', 'face_landmarker.task');
}

/** The model file to use: the one ESTELLA_FACE_MODEL names, the one in the cache, or fetched into the cache (3.8 MB) and checked. */
export async function fetchFaceModel(): Promise<string> {
    const named = process.env.ESTELLA_FACE_MODEL;
    if (named) {
        if (!existsSync(named)) throw new Error(`ESTELLA_FACE_MODEL names ${named}, which is not there`);
        return named;
    }
    const file = faceModelCache();
    if (existsSync(file)) return file;
    const answer = await fetch(FACE_MODEL_URL);
    if (!answer.ok) throw new Error(`fetching the face detector's model: HTTP ${answer.status} from ${FACE_MODEL_URL}`);
    const bytes = Buffer.from(await answer.arrayBuffer());
    const sum = createHash('sha256').update(bytes).digest('hex');
    if (sum !== FACE_MODEL_SHA256) throw new Error(`what came from ${FACE_MODEL_URL} is not the face model expected (sha256 ${sum}, wanted ${FACE_MODEL_SHA256}): not kept`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
}
