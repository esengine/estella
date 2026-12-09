// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  staticServer.mjs — fixture resource resolution and loopback file serving for verification hosts.
 *
 * The scene fixtures behind the pixel gates live in `fixtures/`, engine-side, and
 * outlive any one host: the engine's own verification host and the editor's both
 * mount them. Everything else comes from the host's own build output, so a host
 * is a build directory plus this.
 *
 * The host's own files win. A fixture tree is a project root — its scenes name
 * `/assets/…` — and so is a Vite build, whose chunks land in `assets/` too;
 * routing that prefix to the fixtures by name takes the page's own scripts away
 * from it, which reads as "the engine never booted".
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { withDerivedTwin } from './derivedTwin.mjs';
import { ROOT } from './repo.mjs';

const FIXTURES = path.join(ROOT, 'fixtures');
/** Published assets tools/corpora.mjs fetched and imported, addressed `/corpora/<id>/…`. */
const CORPORA_ROOT = process.env.ESTELLA_CACHE_DIR || path.join(ROOT, '.cache');

const MIME = {
    '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.css': 'text/css', '.json': 'application/json', '.esscene': 'application/json',
    '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.ktx2': 'image/ktx2', '.svg': 'image/svg+xml',
    '.woff': 'font/woff', '.woff2': 'font/woff2',
    '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4', '.esv': 'video/mp4', '.webm': 'video/webm',
    '.atlas': 'text/plain', '.txt': 'text/plain', '.skel': 'application/octet-stream',
};

export const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

/** Reads `rel` under `root`, or null when it is absent or would escape the root. */
async function readUnder(root, rel) {
    const abs = path.resolve(root, rel);
    const relative = path.relative(root, abs);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
    try {
        return await readFile(abs);
    } catch {
        return null;
    }
}

/** The same response for both loopback HTTP and Chromium's in-process fixture route. */
export async function hostResponse(dist, url) {
    const missing = { status: 404, contentType: 'text/plain', body: 'not found' };
    let rel;
    try {
        rel = decodeURIComponent(new URL(url, 'http://127.0.0.1').pathname).replace(/^\/+/, '') || 'index.html';
    } catch {
        return missing;
    }
    let body = (await readUnder(dist, rel)) ?? (await readUnder(FIXTURES, rel))
        ?? (rel.startsWith('corpora/') ? await readUnder(CORPORA_ROOT, rel) : null);
    if (!body) return missing;
    // Derive the same WGSL twin from a fixture's GLSL source on either transport.
    if (rel.endsWith('.esshader')) body = Buffer.from(await withDerivedTwin(body.toString('utf8')), 'utf8');
    return { status: 200, contentType: mimeOf(rel), body };
}

/**
 * Serves `dist` on an ephemeral loopback port, falling back to `fixtures/`.
 * Resolves to the listening server; the caller owns closing it.
 */
export function serveHost(dist) {
    const server = http.createServer(async (req, res) => {
        const { status, contentType, body } = await hostResponse(dist, req.url);
        res.writeHead(status, { 'content-type': contentType }).end(body);
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

export function serveDir(root, { port = 0, route = null, shape = null } = {}) {
    const server = http.createServer(async (req, res) => {
        try {
            let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
            let dir = root;
            const routed = route ? await route(rel, req) : null;
            if (routed?.body !== undefined) {
                res.writeHead(200, { 'content-type': routed.type ?? 'text/html' }).end(routed.body);
                return;
            }
            if (routed?.root) ({ root: dir, rel } = routed);
            if (rel === '') rel = 'index.html';
            const abs = path.join(dir, rel);
            if (!abs.startsWith(dir)) {
                res.writeHead(403).end();
                return;
            }
            const read = await readFile(abs);
            const type = mimeOf(abs);
            const shaped = shape ? await shape({ rel, abs, type, bytes: read, req }) : null;
            res.writeHead(200, { 'content-type': type, ...shaped?.headers }).end(shaped?.bytes ?? read);
        } catch {
            if (!res.headersSent) res.writeHead(404);
            res.end();
        }
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server));
    });
}

export { FIXTURES, MIME };
