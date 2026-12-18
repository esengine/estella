// SPDX-License-Identifier: Apache-2.0
// Draw the masonry in metres. Only the mesh writer and the scene transforms convert to centimetres.
import { encodeMesh, MeshChannel, MeshChannelType, packChannels, unwrapLightmapUV } from '../../../sdk/dist/index.node.js';

export const TAU = 2 * Math.PI;
export const { sin, cos } = Math;
let seed = 1902;
export function rand() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
}
export const tint = (c, k) => c.map(v => v * k);
export const vary = (c, k = .12) => tint(c, 1 + (2 * rand() - 1) * k);
export const rgb = hex => [16, 8, 0].map(s => ((hex >> s & 255) / 255) ** 2.2);
export const sub = (a, b) => a.map((v, k) => v - b[k]);
const normal = (a, b, c) => {
    const [x,y,z] = sub(b, a), [u,v,w] = sub(c, a);
    const n = [y*w-z*v, z*u-x*w, x*v-y*u];
    return tint(n, 1 / Math.hypot(...n));
};

export class Mesh {
    positions = [];
    indices = [];
    colors = [];
    normals = [];

    // All faces have their own corners. Flat normals catch individual arch stones in the light.
    face(points, color) {
        const n = normal(...points);
        if (!Number.isFinite(n[0])) throw new Error(`Zero-area face: ${JSON.stringify(points)}`);
        const base = this.positions.length;
        for (const [i, p] of points.entries()) {
            this.positions.push(p);
            this.normals.push(n);
            this.colors.push(Array.isArray(color[0]) ? color[i] : color);
            if (i > 1) this.indices.push(base, base + i - 1, base + i);
        }
    }

    // A convex profile in the XY plane, with the show face towards the nave (+Z).
    slab(profile, z, depth, c) {
        let front = profile.map(([x,y]) => [x,y,z + depth / 2]);
        if (normal(...front)[2] < 0) front = front.reverse();
        this.face(front, c);
        if (!depth) return;
        const back = front.map(([x,y]) => [x,y,z - depth / 2]);
        for (let i = 0; i < front.length; i++) {
            const j = (i + 1) % front.length;
            this.face([front[i], back[i], back[j], front[j]], c);
        }
        this.face(back.reverse(), c);
    }
    box(x, y, z, w, h, d, c) {
        const a = x-w/2, b = x+w/2, f = y-h/2, g = y+h/2;
        this.slab([[a,f],[b,f],[b,g],[a,g]], z, d, c);
    }
    // Inlays sit on the floor. Projecting the same pattern onto a wall uses slab instead.
    inlay(outline, y, c) {
        const p = outline.map(([x,z]) => [x,y,z]);
        if (normal(...p)[1] < 0) p.reverse();
        this.face(p, c);
    }
    band(x, y, w, h, z, c) {
        this.slab([[x-w/2,y-h/2],[x+w/2,y-h/2],[x+w/2,y+h/2],[x-w/2,y+h/2]], z, 0, c);
    }
    beam(x1,y1,x2,y2, w,z,d,c) {
        const f = w / (2 * Math.hypot(x2-x1, y2-y1)), dx = (y2-y1)*f, dy = (x1-x2)*f;
        this.slab([[x1+dx,y1+dy],[x2+dx,y2+dy],[x2-dx,y2-dy],[x1-dx,y1-dy]],z,d,c);
    }
    // The rings of a turned shape are [height, radius]. Widen or taper individual courses.
    lathe(x, z, rings, sides, c, phase = Math.PI / sides) {
        let prev;
        for (const [j,[h,r]] of rings.entries()) {
            const rim = Array.from({length:sides}, (_,i) => {
                const t = phase + TAU * i / sides;
                return [x + r*cos(t), h, z + r*sin(t)];
            });
            if (!j) this.face(rim, c);
            else for (let i = 0; i < sides; i++) {
                const next = (i + 1) % sides;
                this.face([prev[i], rim[i], rim[next], prev[next]], c);
            }
            prev = rim;
        }
        this.face(prev.reverse(), c);
    }
    ring(x, y, z, r, width, depth, c, segments = 48, start = 0, arc = TAU, joint = 0) {
        const at = (a, radius) => [x + radius*cos(a), y + radius*sin(a)];
        for (let i = 0; i < segments; i++) {
            const a = start + (i + joint) * arc / segments;
            const b = start + (i + 1 - joint) * arc / segments;
            this.slab([at(a,r), at(a,r+width), at(b,r+width), at(b,r)], z, depth, joint ? vary(c) : c);
        }
    }
    // Two arcs strike a common peak. The offset radius meets the centre line at a higher angle.
    arch(x, spring, z, span, rise, w, d, c, cuts = 10, fraction = [1,1], gap = 0) {
        const half = span/2, offset = (rise*rise - half*half) / span;
        for (const side of [-1,1]) {
            const point = (t, extra) => {
                const r = half + offset + extra, a = t * Math.acos(offset/r);
                return [x + side*(r*cos(a) - offset), spring + r*sin(a)];
            };
            for (let i = 0; i < Math.floor(cuts * fraction[side < 0 ? 0 : 1]); i++) {
                const a = (i+gap)/cuts, b = (i+1-gap)/cuts;
                this.slab([point(a,0),point(a,w),point(b,w),point(b,0)], z, d, gap ? vary(c,.08) : c);
            }
        }
    }
    // Turn a set of parts together about their local origin (Z tilt, then Y heading).
    move(start, x,y,z, yaw = 0, tilt = 0) {
        const transform = ([u,v,w], a,b,c) => {
            const q = u*cos(tilt) - v*sin(tilt);
            return [a + q*cos(yaw) + w*sin(yaw), b + u*sin(tilt) + v*cos(tilt), c + w*cos(yaw) - q*sin(yaw)];
        };
        for (let i = start; i < this.positions.length; i++) {
            this.positions[i] = transform(this.positions[i], x,y,z);
            this.normals[i] = transform(this.normals[i], 0,0,0);
        }
    }
    get count() { return this.positions.length; }

    /** @param lightmapUV give it a second UV set a lightmap bake can lay it out by. */
    encode({ lightmapUV = false } = {}) {
        const f32 = MeshChannelType.Float32;
        const { channels, vertexStride } = packChannels([
            { semantic: MeshChannel.Position, components: 3, type: f32 },
            { semantic: MeshChannel.Normal, components: 3, type: f32 },
            { semantic: MeshChannel.TexCoord0, components: 2, type: f32 },
            { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
        ]);
        const vertices = new Uint8Array(this.count * vertexStride);
        const view = new DataView(vertices.buffer);
        const lo = [Infinity,Infinity,Infinity], hi = [-Infinity,-Infinity,-Infinity];
        for (let i = 0; i < this.count; i++) {
            const p = this.positions[i], n = this.normals[i], c = this.colors[i], at = i*vertexStride;
            for (let k = 0; k < 3; k++) {
                const v = p[k] * 100;
                if (!Number.isFinite(v + n[k] + c[k])) throw new Error(`Invalid vertex ${i}`);
                view.setFloat32(at + channels[0].offset + 4*k, v, true);
                view.setFloat32(at + channels[1].offset + 4*k, n[k], true);
                vertices[at + channels[3].offset + k] = Math.round(255 * Math.max(0, Math.min(1,c[k])));
                lo[k] = Math.min(lo[k], v);
                hi[k] = Math.max(hi[k], v);
            }
            vertices[at + channels[3].offset + 3] = Math.round(255 * (c[3] ?? 1));
            // Box projection gives constant grain size across a block, its returns and its neighbours.
            const [a,b,d] = n.map(Math.abs);
            const u = a > Math.max(b,d) ? p[2] : p[0];
            const v = b > Math.max(a,d) ? p[2] : p[1];
            view.setFloat32(at + channels[2].offset, u / 2.6, true);
            view.setFloat32(at + channels[2].offset + 4, v / 2.6, true);
        }
        const data = { channels, vertexStride, vertexCount: this.count, vertices,
            indices: new Uint32Array(this.indices), aabbMin: lo, aabbMax: hi };
        return encodeMesh(lightmapUV ? unwrapLightmapUV(data, { atlasSize: 2048 }).mesh : data);
    }
}
