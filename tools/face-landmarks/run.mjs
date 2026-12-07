// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The Electron side of tools/face-landmarks.mjs: one picture in, the points of the face in it out.
 *
 * The detector is MediaPipe's Face Landmarker, which runs in a page. So this opens a window nobody sees, serves the
 * page, the detector and the picture to it over loopback, and writes what the page answers. It is told what to do by
 * environment, not arguments: Electron on Windows reads an argument with a colon in it as a protocol to open.
 *   ESTELLA_FACE_PICTURE  the picture
 *   ESTELLA_FACE_MODEL    the detector's model file (face_landmarker.task)
 *   ESTELLA_FACE_OUT      where the answer is written, as JSON
 *   ESTELLA_FACE_BOX      "x0,y0,x1,y1" in the picture's pixels: look only there (a face small in a sheet)
 */
import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VISION = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision');
const { ESTELLA_FACE_PICTURE: picture, ESTELLA_FACE_MODEL: model, ESTELLA_FACE_OUT: out, ESTELLA_FACE_BOX: box = '' } = process.env;
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

// A face the detector is sure of is a few hundred pixels across: a smaller piece of a picture is enlarged to this before it looks.
const SHORT_SIDE = 640;
const PAGE = `<!doctype html><meta charset="utf-8"><script type="module">
import { FaceLandmarker, FilesetResolver } from '/vision/vision_bundle.mjs';
window.run = async (box) => {
  const files = await FilesetResolver.forVisionTasks('/vision/wasm');
  const finder = await FaceLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: '/model', delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 1, minFaceDetectionConfidence: 0.2, minFacePresenceConfidence: 0.2, outputFacialTransformationMatrixes: true });
  const blob = await (await fetch('/picture')).blob();
  const whole = await createImageBitmap(blob);
  const [x0, y0, x1, y1] = box ?? [0, 0, whole.width, whole.height];
  const w = x1 - x0, h = y1 - y0;
  if (!(w > 0 && h > 0 && x0 >= 0 && y0 >= 0 && x1 <= whole.width && y1 <= whole.height)) throw new Error('the box ' + [x0, y0, x1, y1] + ' is not inside the picture, which is ' + whole.width + 'x' + whole.height);
  const grow = Math.max(1, ${SHORT_SIDE} / Math.min(w, h));
  const piece = await createImageBitmap(blob, x0, y0, w, h, { resizeWidth: Math.round(w * grow), resizeHeight: Math.round(h * grow), resizeQuality: 'high' });
  const found = finder.detect(piece);
  const face = found.faceLandmarks[0];
  const turn = found.facialTransformationMatrixes?.[0]?.data;
  return JSON.stringify({
    picture: [whole.width, whole.height], box: [x0, y0, x1, y1], faces: found.faceLandmarks.length,
    points: face ? face.map((p) => [x0 + p.x * w, y0 + p.y * h]) : [],
    turn: turn ? Array.from(turn) : null,
  });
};
window.ready = true;
</script>`;

const server = createServer(async (req, res) => {
    try {
        const url = req.url.split('?')[0];
        let body, type = 'application/octet-stream';
        if (url === '/') { body = PAGE; type = 'text/html'; }
        else if (url === '/model') body = await readFile(model);
        else if (url === '/picture') { body = await readFile(picture); type = TYPES[path.extname(picture).toLowerCase()] ?? type; }
        else if (url.startsWith('/vision/')) {
            const file = path.join(VISION, url.slice('/vision/'.length));
            if (!file.startsWith(VISION)) { res.writeHead(403); res.end(); return; }
            body = await readFile(file); type = TYPES[path.extname(file)] ?? type;
        } else { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': type });
        res.end(body);
    } catch (e) { res.writeHead(500); res.end(String(e)); }
});

// A parent that stopped reading must not turn the last line written into a crash.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => app.exit(0));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
    let status = 1;
    try {
        if (!picture || !model || !out) throw new Error('ESTELLA_FACE_PICTURE, ESTELLA_FACE_MODEL and ESTELLA_FACE_OUT must all be set');
        await new Promise((done) => server.listen(0, '127.0.0.1', done));
        const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
        await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
        for (let i = 0; i < 400 && !(await win.webContents.executeJavaScript('window.ready === true')); i++) await new Promise((r) => setTimeout(r, 50));
        const text = await win.webContents.executeJavaScript(`window.run(${box ? JSON.stringify(box.split(',').map(Number)) : 'null'})`);
        await writeFile(out, text);
        status = 0;
    } catch (e) { console.error(`face-landmarks: ${String(e?.message ?? e).slice(0, 600)}`); }
    server.close();
    app.exit(status);
});
