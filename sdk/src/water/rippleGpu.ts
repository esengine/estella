// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    rippleGpu.ts
 * @brief   {@link RippleField}'s wave equation stepped on the GPU in ping-pong RGBA16F passes.
 * @details Per frame: inject (window shift, disturbances, foam), fixed-length steps, then a packed readback for
 *          looks only, not physics. RippleField is the CPU reference.
 */
import { Material, type MaterialHandle, type ShaderHandle } from '../render/material';
import { Renderer } from '../render/renderer';
import { DeviceSource } from '../render/deviceSource';
import { Derived, readSource, Stamp } from '../render/derivedState';
import { RenderTexture, type RenderTextureHandle } from '../render/renderTexture';
import { nativeEngineApi, type EngineApi } from '../ecs/bridge/engineApi';
import { captureTargetPixels, canCaptureTargetPixels } from '../render/framePixels';
import { createTextureFromPixels, updateTextureSubregion } from '../runtime/runtimeAssets';
import { getResourceManager, provideTextureContent, withdrawTextureContent } from '../wasm/resourceManager';
import { TextureContent, type ESEngineModule } from '../wasm';
import { log } from '../util/logger';
import { WATER_ZONE_LAYER_GLSL } from '../render/waterCaustics';
import { RIPPLE_KERNEL_RADIUS, kernelIndex, rippleCoefficients, rippleKernel, rippleSubstep } from './rippleKernel';
import { waterGravity } from './waves';
import { worldUnitsPerMeter } from '../ecs/worldUnits';

/** The most disturbances one frame puts in; past it the weakest are left out. */
export const MAX_RIPPLE_DROPS = 128;
/** Texels a disturbance takes in the drop texture: centre, radius and strength, foam. */
const DROP_TEXELS = 3;
/** Strengths are written as a share of this many times the grid's limit. */
const STRENGTH_SPAN = 4;

const MODE_STEP = 0, MODE_INJECT = 1, MODE_PACK = 2, MODE_COPY = 3, MODE_DRIVE = 4;

/**
 * The |k| kernel's convolution of the drive (alpha) about p, written out from its weights (rippleKernel.ts): each weight once, times the
 * sum of the cells it stands for.
 */
function rippleConvolutionGlsl(): string {
    const kernel = rippleKernel(RIPPLE_KERNEL_RADIUS, 1);
    const terms: string[] = [];
    for (let j = 0; j <= kernel.radius; j++) {
        for (let i = 0; i <= j; i++) {
            const w = kernel.weights[kernelIndex(i, j)]!;
            if (Math.abs(w) < 1e-9) continue;
            const offsets = new Set<string>();
            for (const [a, b] of [[i, j], [j, i]] as const) for (const sa of [1, -1]) for (const sb of [1, -1]) offsets.add(`${a * sa},${b * sb}`);
            const reads = [...offsets].map((o) => `rippleDrive(p + ivec2(${o}), n)`).join(' + ');
            terms.push(`    s += ${w.toExponential(9)} * (${reads});`);
        }
    }
    return `float rippleDrive(ivec2 q, int n) {
    return (q.x < 0 || q.y < 0 || q.x >= n || q.y >= n) ? 0.0 : texelFetch(u_rippleState, q, 0).a;
}
float rippleConvolve(ivec2 p, int n) {
    float s = 0.0;
${terms.join(String.fromCharCode(10))}
    return s;
}
// rippleKernel.ts rippleSponge: what a cell keeps for being near the window's edge.
float rippleSponge(ivec2 p, int n) {
    int d = min(min(p.x, p.y), min(n - 1 - p.x, n - 1 - p.y));
    if (d <= 0) return 0.0;
    float band = float(max(min(8, n / 8), 1));
    float ramp = clamp((band - float(d)) / band, 0.0, 1.0);
    return 1.0 - 0.25 * ramp * ramp;
}`;
}

/**
 * The passes, one shader: u_bakeA = (shift i, shift j, drops, mode), u_bakeB = (k, keep, limit, foam keep). A substep is two passes: DRIVE
 * puts a h + b L h in alpha (a in u_bakeB.x, b in u_bakeA.x; L the five-point Laplacian), carried by the current first where there is one;
 * STEP takes h' = (2h - h_ - G * drive) keep, G the |k| kernel, damped toward the window's edge (RippleField.step is the same on the CPU).
 */
export const RIPPLE_SHADER = `#pragma shader "Water Ripples"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_rippleState texture default(black) texel(data)
#pragma param u_rippleDrops texture default(black) texel(data)
#pragma param u_bakeA vec4 default(0,0,0,0)
#pragma param u_bakeB vec4 default(0,1,1,1)
#pragma param u_zoneSurfaceData texture default(white) texel(data)
#pragma param u_zoneSize vec2 default(1,1)
#pragma param u_zoneRange vec4 default(0,0,0,0)
#pragma param u_rippleWindow vec4 default(0,0,1,0)
#pragma param u_rippleCurrent float default(0)
#pragma fragment
precision highp float;
in vec2 v_texCoord;
out vec4 fragColor;
${WATER_ZONE_LAYER_GLSL}
// The current at the middle of cell p, in cells a substep. The window starts in the zone's frame.
vec2 rippleDrift(ivec2 p) {
    if (u_rippleCurrent < 0.5) return vec2(0.0);
    vec2 point = u_rippleWindow.xy + (vec2(p) + 0.5) * u_rippleWindow.z;
    vec2 uv = point / max(u_zoneSize, vec2(1e-4));
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec2(0.0);
    vec2 flow = (waterZoneLayer(uv, 0.0).gb - 0.5) * 2.0 * u_zoneRange.z;
    return flow * u_rippleWindow.w / max(u_rippleWindow.z, 1e-6);
}
// The state that the current brings to cell p this substep: what was a drift upstream of it, read between cells.
vec4 rippleCarried(ivec2 p, vec2 drift, int n) {
    if (p.x <= 0 || p.y <= 0 || p.x >= n - 1 || p.y >= n - 1) return vec4(0.0);
    return textureLod(u_rippleState, (vec2(p) + 0.5 - drift) / float(n), 0.0);
}
vec4 rippleCell(ivec2 q, int n) {
    return (q.x < 0 || q.y < 0 || q.x >= n || q.y >= n) ? vec4(0.0) : texelFetch(u_rippleState, q, 0);
}
float rippleWord(vec2 bytes) { return (floor(bytes.x * 255.0 + 0.5) * 256.0 + floor(bytes.y * 255.0 + 0.5)) / 65535.0; }
${rippleConvolutionGlsl()}
void main() {
    int n = textureSize(u_rippleState, 0).x;
    ivec2 p = ivec2(gl_FragCoord.xy);
    float mode = u_bakeA.w;
    if (mode > 3.5) {
        // A substep's first pass: the drive the kernel spreads, a h + b L h, from the grid as the current carried it (so the rings spread
        // about a moving centre).
        vec2 drift = rippleDrift(p);
        vec4 c;
        float around;
        if (dot(drift, drift) > 1e-8) {
            c = rippleCarried(p, drift, n);
            around = rippleCarried(p - ivec2(1, 0), drift, n).r + rippleCarried(p + ivec2(1, 0), drift, n).r
                   + rippleCarried(p - ivec2(0, 1), drift, n).r + rippleCarried(p + ivec2(0, 1), drift, n).r;
        } else {
            c = rippleCell(p, n);
            around = rippleCell(p - ivec2(1, 0), n).r + rippleCell(p + ivec2(1, 0), n).r
                   + rippleCell(p - ivec2(0, 1), n).r + rippleCell(p + ivec2(0, 1), n).r;
        }
        fragColor = vec4(c.rgb, u_bakeB.x * c.r + u_bakeA.x * (4.0 * c.r - around));
        return;
    }
    if (mode > 2.5) {
        // Into the grid's column of a RippleAtlas, which starts u_bakeA.x texels across.
        fragColor = texelFetch(u_rippleState, p - ivec2(u_bakeA.xy), 0);
        return;
    }
    float limit = u_bakeB.z;
    if (mode > 1.5) {
        vec4 c = rippleCell(p, n);
        // 65534 steps, so rest is a code of its own (32767) and reads back as exactly 0.
        float code = floor(clamp(c.r / (2.0 * limit) + 0.5, 0.0, 1.0) * 65534.0 + 0.5);
        fragColor = vec4(floor(code / 256.0) / 255.0, mod(code, 256.0) / 255.0, clamp(c.g, 0.0, 1.0), 1.0);
        return;
    }
    if (mode > 0.5) {
        // The window moved by whole cells: what is at p now was at p + shift. Then the frame's disturbances, each a smooth bump.
        vec4 c = rippleCell(p + ivec2(u_bakeA.xy), n);
        vec2 at = vec2(p) + 0.5;
        float add = 0.0, foam = 0.0;
        int drops = int(u_bakeA.z + 0.5);
        for (int i = 0; i < ${MAX_RIPPLE_DROPS}; ++i) {
            if (i >= drops) break;
            vec4 a = texelFetch(u_rippleDrops, ivec2(${DROP_TEXELS} * i, 0), 0);
            vec4 b = texelFetch(u_rippleDrops, ivec2(${DROP_TEXELS} * i + 1, 0), 0);
            vec4 f = texelFetch(u_rippleDrops, ivec2(${DROP_TEXELS} * i + 2, 0), 0);
            vec2 centre = (vec2(rippleWord(a.rg), rippleWord(a.ba)) * 2.0 - 0.5) * float(n);
            float radius = max(rippleWord(b.rg) * float(n), 1.0);
            float strength = (rippleWord(b.ba) * 2.0 - 1.0) * ${STRENGTH_SPAN}.0 * limit;
            vec2 d = at - centre;
            float d2 = dot(d, d) / (radius * radius);
            if (d2 >= 1.0) continue;
            float falloff = (1.0 - d2) * (1.0 - d2);
            add += strength * falloff;
            foam += rippleWord(f.rg) * falloff;
        }
        fragColor = vec4(clamp(c.r + add, -limit, limit), min(c.g + foam, 1.0) * u_bakeB.w, clamp(c.b + add, -limit, limit), 1.0);
        return;
    }
    // A substep's second pass: the leapfrog of water's dispersion, h' = (2h - h_ - G * drive) keep. The band along the edge damps what
    // reaches it, so waves leave the window rather than reflect.
    vec4 c = rippleCell(p, n);
    float sponge = rippleSponge(p, n);
    if (sponge <= 0.0) { fragColor = vec4(0.0, c.g, c.r, 0.0); return; }
    fragColor = vec4((2.0 * c.r - c.b - rippleConvolve(p, n)) * u_bakeB.y * sponge, c.g, c.r, 0.0);
}
#pragma end
`;

/** A 16-bit fraction as two bytes. */
function word(v: number, out: Uint8Array, at: number): void {
    const code = Math.round(Math.min(Math.max(v, 0), 1) * 65535);
    out[at] = code >> 8;
    out[at + 1] = code & 255;
}

interface Drop { x: number; z: number; radius: number; strength: number }

/** A zone's current, as its Water shader reads it: the field texture (flow in green and blue), where it lies, and its flow range. */
export interface RippleCurrent { texture: number; origin: { x: number; y: number }; size: { x: number; y: number }; flowRange: number }

interface PackedRippleFrame { originX: number; originZ: number; limit: number; frame: number }
interface RippleReadback extends PackedRippleFrame { heights: Float32Array }

/** What a ripple grid's state lives in on one device. */
interface RippleGpu {
    shader: ShaderHandle;
    states: [RenderTextureHandle, RenderTextureHandle];
    pack: RenderTextureHandle | null;
    dropTexture: number;
    materials: [MaterialHandle, MaterialHandle];
}

/** The ripple grid on the GPU: one per water zone that keeps ripples. */
export class GpuRipples {
    readonly n: number;
    readonly size: number;
    readonly cell: number;
    /** Whether the heights are read back for {@link heightAt}: off for a grid only drawn (the rain's), which saves the pack and the copy. */
    readonly readable: boolean;
    originX = 0;
    originZ = 0;
    /** The most height a cell may hold either way (world units): disturbances that go on saturate here. */
    limit = 1;
    private readonly gpu = new Derived<RippleGpu | null>(() => this.make(), (g) => this.free(g));
    /** The targets and materials the state lives in now: new ones start still. */
    private g: RippleGpu | null = null;
    /** What the next make is asked of. */
    private makeWith: { module: ESEngineModule | null; api: EngineApi | null } = { module: null, api: null };
    private dropBytes: Uint8Array;
    private drops: Drop[] = [];
    private current = 0;
    private carry = 0;
    private shiftI = 0;
    private shiftJ = 0;
    /** A refusal holds for the device it was made on. */
    private readonly refused = new Stamp();
    private warned = false;
    /** The last height read back, and the window and limit it was packed with. */
    private readback: RippleReadback | null = null;
    private pending: RenderTextureHandle | null = null;
    private packed: { ticket: number; frame: PackedRippleFrame } | null = null;
    /** Frames stepped: which frame's state a read back holds. */
    private frame = 0;

    constructor(n: number, size: number, readable = true) {
        this.readable = readable;
        this.n = Math.max(8, Math.floor(n));
        this.size = Math.max(1e-3, size);
        this.cell = this.size / this.n;
        this.dropBytes = new Uint8Array(MAX_RIPPLE_DROPS * DROP_TEXELS * 4);
    }

    private get shader(): ShaderHandle { return this.g?.shader ?? 0; }
    private get states(): readonly [RenderTextureHandle | null, RenderTextureHandle | null] { return this.g?.states ?? [null, null]; }
    private get materials(): readonly [MaterialHandle, MaterialHandle] { return this.g?.materials ?? [0, 0]; }
    private get pack(): RenderTextureHandle | null { return this.g?.pack ?? null; }
    private get dropTexture(): number { return this.g?.dropTexture ?? 0; }

    /** The texture the Water shader reads: the state the last frame's passes ended on. 0 before the GPU holds one. */
    get texture(): number {
        return this.states[this.current]?.texture ?? 0;
    }

    /** How many frames have been queued: a disturbance made now goes in with frame `frames + 1`. */
    get frames(): number {
        return this.frame;
    }

    /** Whether the passes could be made on this device. */
    get usable(): boolean {
        return !this.refused.current();
    }

    /** Centres the window on (x, z), in whole cells; the contents move with it on the next frame's inject pass. */
    recenter(x: number, z: number): boolean {
        const wantX = Math.round((x - this.size / 2) / this.cell) * this.cell;
        const wantZ = Math.round((z - this.size / 2) / this.cell) * this.cell;
        const di = Math.round((wantX - this.originX) / this.cell), dj = Math.round((wantZ - this.originZ) / this.cell);
        if (di === 0 && dj === 0) return false;
        this.shiftI += di;
        this.shiftJ += dj;
        this.originX = wantX;
        this.originZ = wantZ;
        // Ripples move with the water, not the window: drops already queued keep their world place.
        return true;
    }

    /** A smooth bump of `strength` world units (negative a dip) over `radius`, put in on the next frame. */
    disturb(x: number, z: number, radius: number, strength: number): void {
        if (strength === 0 || !(radius > 0)) return;
        this.drops.push({ x, z, radius, strength });
    }

    /** The ripples' height at (x, z) as last read back from the GPU, 0 outside the window or before any. */
    heightAt(x: number, z: number): number {
        const r = this.readback;
        if (!r) return 0;
        const i = Math.floor((x - r.originX) / this.cell), j = Math.floor((z - r.originZ) / this.cell);
        return i < 0 || j < 0 || i >= this.n || j >= this.n ? 0 : r.heights[j * this.n + i]!;
    }

    /** Explicitly reads the latest packed frame after rendering, without advancing the simulation. @internal */
    async captureLatest(api: EngineApi): Promise<RippleReadback | null> {
        const pack = this.pack, drawn = this.readyPacked();
        if (!pack || !drawn || !canCaptureTargetPixels(api)) return this.readback;
        return await this.capturePacked(api, pack, drawn) ?? this.readback;
    }

    /**
     * Queues this frame's passes: `dt` seconds of waves at `speed` world units a second, losing `damping` of their height a second, the
     * foam fading by `foamFade` a second. False where the device cannot run them.
     */
    update(module: ESEngineModule | null, dt: number, speed: number, damping: number, foamFade: number, current: RippleCurrent | null = null): boolean {
        if (this.refused.current()) return false;
        const api = module ?? nativeEngineApi();
        if (!this.ensure(module, api)) return false;
        // Water's dispersion at the pace `speed` sets (rippleKernel.ts), in substeps as long as the scheme stays stable at.
        const { g, tension } = rippleCoefficients(this.cell, speed, waterGravity(), worldUnitsPerMeter());
        const h = rippleSubstep(this.cell, g, tension, RIPPLE_KERNEL_RADIUS);
        this.carry_(current, h);
        this.carry += Math.max(dt, 0);
        const substeps = Math.min(Math.floor(this.carry / h), Math.ceil(0.25 / h));
        this.carry = Math.min(this.carry - substeps * h, h);
        const gravityTerm = (g * h * h) / this.cell, tensionTerm = (tension * h * h) / this.cell ** 3;
        const keep = Math.max(1 - damping * h, 0);
        const foamKeep = Math.exp(-Math.max(foamFade, 0) * Math.max(dt, 0));
        this.frame++;
        const count = this.writeDrops(module);
        const b: [number, number, number, number] = [gravityTerm, keep, this.limit, foamKeep];
        let ok = this.pass([this.shiftI, this.shiftJ, count, MODE_INJECT], b);
        this.shiftI = this.shiftJ = 0;
        for (let s = 0; ok && s < substeps; s++) {
            ok = this.pass([tensionTerm, 0, 0, MODE_DRIVE], b);
            if (ok) ok = this.pass([0, 0, 0, MODE_STEP], b);
        }
        if (ok && this.pack && canCaptureTargetPixels(api)) this.packAndRead(api, this.pack, b);
        if (!ok) { this.refused.takeSources(DeviceSource); log.warn('water', 'ripples: the GPU passes could not be queued; the water keeps none'); }
        return ok;
    }

    /**
     * Queues a copy of the state the frame's passes ended on into `target`, its column starting `x` texels across (RippleAtlas).
     * False where it could not be queued.
     */
    copyInto(target: RenderTextureHandle, x: number): boolean {
        if (this.refused.current() || !this.shader || !target.target) return false;
        const ticket = Renderer.bakeMaterial(this.materials[this.current], this.shader, target.target, x, 0, this.n, this.n,
            [x, 0, 0, MODE_COPY], [0, 1, this.limit, 1]);
        if (!ticket) return false;
        void Renderer.bakeState(ticket);
        return true;
    }

    release(): void {
        if (this.packed?.ticket) void Renderer.bakeState(this.packed.ticket);
        this.gpu.release();
        this.refused.clear();
        this.forget();
    }

    /** Drops what was drawn into the targets now gone. */
    private forget(): void {
        this.g = null;
        this.current = 0;
        this.readback = null;
        this.pending = null;
        this.packed = null;
    }

    /** Makes the targets and materials, again after the device was lost (the ripples start still). */
    private ensure(module: ESEngineModule | null, api: EngineApi | null): boolean {
        this.makeWith = { module, api };
        const g = this.gpu.get();
        if (!g) {
            this.forget();
            this.refused.takeSources(DeviceSource);
            log.warn('water', 'ripples: this device cannot keep them on the GPU');
            return false;
        }
        if (g !== this.g) {
            if (this.packed?.ticket) void Renderer.bakeState(this.packed.ticket);
            this.forget();
            this.g = g;
        }
        return true;
    }

    private make(): RippleGpu | null {
        const { module, api } = this.makeWith;
        // What is drawn into it lasts as long as the device does.
        readSource(DeviceSource);
        const shader = Material.compileShader(RIPPLE_SHADER);
        const make = (floatColor: boolean) => RenderTexture.create({ width: this.n, height: this.n, depth: false, filter: floatColor ? 'linear' : 'nearest', floatColor });
        const states: [RenderTextureHandle, RenderTextureHandle] = [make(true), make(true)];
        const pack = this.readable && canCaptureTargetPixels(api) ? make(false) : null;
        const bytes = this.dropBytes;
        const drops = createTextureFromPixels(module, { width: MAX_RIPPLE_DROPS * DROP_TEXELS, height: 1, pixels: bytes }, TextureContent.Retained, false,
            { filterMode: 'nearest', wrapMode: 'clamp', srgb: false });
        if (drops) provideTextureContent(drops, () => { updateTextureSubregion(module, drops, 0, 0, MAX_RIPPLE_DROPS * DROP_TEXELS, 1, bytes); return true; });
        const g: RippleGpu = { shader, states, pack, dropTexture: drops, materials: [0, 0] };
        if (!shader || !states[0].texture || !states[1].texture || !drops) { this.free(g); return null; }
        for (const i of [0, 1] as const) {
            const m = Material.create({ shader });
            Material.setUniform(m, 'u_rippleState', Material.tex(states[i].texture));
            Material.setUniform(m, 'u_rippleDrops', Material.tex(drops));
            g.materials[i] = m;
        }
        return g;
    }

    private free(g: RippleGpu): void {
        for (const s of g.states) RenderTexture.release(s);
        if (g.pack) RenderTexture.release(g.pack);
        for (const m of g.materials) if (m) Material.release(m);
        if (g.shader) Material.releaseShader(g.shader);
        if (g.dropTexture) { withdrawTextureContent(g.dropTexture); getResourceManager()?.releaseTexture(g.dropTexture); }
    }

    /** Points both materials at the zone's current (or none) for this frame's passes. */
    private carry_(current: RippleCurrent | null, h: number): void {
        const on = !!current && current.flowRange > 0 && current.texture > 0;
        for (const m of this.materials) {
            Material.setUniform(m, 'u_rippleCurrent', on ? 1 : 0);
            if (!on) continue;
            Material.setUniform(m, 'u_zoneSurfaceData', Material.tex(current!.texture));
            Material.setUniform(m, 'u_zoneSize', current!.size);
            Material.setUniform(m, 'u_zoneRange', { x: 0, y: 0, z: current!.flowRange, w: 0 });
            Material.setUniform(m, 'u_rippleWindow', {
                x: this.originX - current!.origin.x, y: this.originZ - current!.origin.y, z: this.cell, w: h,
            });
        }
    }

    /** Writes the queued disturbances into the drop texture, in window coordinates; returns how many. */
    private writeDrops(module: ESEngineModule | null): number {
        let list = this.drops;
        this.drops = [];
        const size = this.size;
        list = list.filter((d) => d.x + d.radius > this.originX && d.z + d.radius > this.originZ
            && d.x - d.radius < this.originX + size && d.z - d.radius < this.originZ + size);
        if (list.length > MAX_RIPPLE_DROPS) {
            if (!this.warned) { this.warned = true; log.warn('water', `ripples: more than ${MAX_RIPPLE_DROPS} disturbances in a frame; the weakest are left out`); }
            list.sort((a, b) => Math.abs(b.strength) - Math.abs(a.strength));
            list.length = MAX_RIPPLE_DROPS;
        }
        if (list.length === 0) return 0;
        const out = this.dropBytes;
        list.forEach((d, i) => {
            const at = i * DROP_TEXELS * 4;
            // The centre as a share of the window, from -0.5 to 1.5 (a drop beside the window still reaches into it), in 16 bits each.
            word(((d.x - this.originX) / size + 0.5) / 2, out, at);
            word(((d.z - this.originZ) / size + 0.5) / 2, out, at + 2);
            const r = Math.max(d.radius, this.cell);
            word(r / size, out, at + 4);
            word(d.strength / (STRENGTH_SPAN * this.limit) / 2 + 0.5, out, at + 6);
            word(Math.min(Math.abs(d.strength) / Math.max(r * 0.25, 1e-6), 1), out, at + 8);
        });
        updateTextureSubregion(module, this.dropTexture, 0, 0, list.length * DROP_TEXELS, 1, out.subarray(0, list.length * DROP_TEXELS * 4));
        return list.length;
    }

    /** One pass from the current state into the other; the other is current after it. */
    private pass(a: [number, number, number, number], b: [number, number, number, number]): boolean {
        const from = this.current, to = 1 - this.current;
        const ticket = Renderer.bakeMaterial(this.materials[from], this.shader, this.states[to]!.target, 0, 0, this.n, this.n, a, b);
        if (!ticket) return false;
        // Asked once so the renderer forgets it: the passes are fire and forget, and a failed one shows in the next frame's queue.
        void Renderer.bakeState(ticket);
        this.current = to;
        return true;
    }

    /** Returns the metadata of the completed draw in the pack target. */
    private readyPacked(): PackedRippleFrame | null {
        const packed = this.packed;
        if (!packed) return null;
        if (packed.ticket) {
            const state = Renderer.bakeState(packed.ticket);
            if (state === 0) return null;
            if (state < 0) { this.packed = null; return null; }
            packed.ticket = 0;
        }
        return packed.frame;
    }

    /** Reads the completed pack and queues its replacement once a copy slot is available. */
    private packAndRead(api: EngineApi, pack: RenderTextureHandle, b: [number, number, number, number]): void {
        if (!pack.target || this.pending) return;
        const drawn = this.readyPacked();
        if (this.packed && !drawn) return;
        if (drawn) {
            // The copy is submitted now, before the next bake replaces the target.
            this.pending = pack;
            void this.capturePacked(api, pack, drawn).then((snapshot) => {
                if (snapshot && this.pack === pack) this.readback = snapshot;
            }, () => { /* A failed capture leaves the last good frame available. */ }).finally(() => {
                if (this.pending === pack) this.pending = null;
            });
        }
        const ticket = Renderer.bakeMaterial(this.materials[this.current], this.shader, pack.target, 0, 0, this.n, this.n, [0, 0, 0, MODE_PACK], b);
        this.packed = ticket ? {
            ticket, frame: { originX: this.originX, originZ: this.originZ, limit: this.limit, frame: this.frame },
        } : null;
    }

    private async capturePacked(api: EngineApi, pack: RenderTextureHandle, drawn: PackedRippleFrame): Promise<RippleReadback | null> {
        const pixels = await captureTargetPixels(api, pack.target, this.n, this.n);
        if (!pixels || this.pack !== pack || this.gpu.stale()) return null;
        const heights = new Float32Array(this.n * this.n);
        for (let q = 0; q < heights.length; q++) {
            const code = pixels.rgba[q * 4]! * 256 + pixels.rgba[q * 4 + 1]!;
            heights[q] = (code / 65534 - 0.5) * 2 * drawn.limit;
        }
        return { ...drawn, heights };
    }
}

/** Where a grid lies in a RippleAtlas, as the shader reads it: its uv offset (x, y) and size (z, w). */
export interface RippleRect { x: number; y: number; z: number; w: number }

/**
 * The ripple grids a surface reads, side by side in one texture: a Water material has room for one more texture, not two, so the
 * zone's ripples and the rain's are copied each frame into columns of this one (GpuRipples.copyInto), each read through its rect.
 */
/** What the surface atlas holds a column of: a square grid of `n` texels that copies itself in. */
export interface AtlasGrid {
    readonly n: number;
    copyInto(target: RenderTextureHandle, x: number): boolean;
}

export class RippleAtlas {
    private target: RenderTextureHandle | null = null;
    private width = 0;
    private height = 0;
    private readonly made = new Derived<RenderTextureHandle | null, string>(
        () => { readSource(DeviceSource); return RenderTexture.create({ width: this.width, height: this.height, depth: false, filter: 'linear', floatColor: true }); },
        (target) => RenderTexture.release(target));

    /** The texture the grids were last copied into, 0 before any. */
    get texture(): number {
        return this.target?.texture ?? 0;
    }

    /** What a pass draws into: the reserved columns are drawn this way (the wave field, waveField.ts). */
    get renderTarget(): number {
        return this.target?.target ?? 0;
    }

    /** The atlas's size in texels, 0 by 0 before any. */
    get size(): [number, number] {
        return [this.width, this.height];
    }

    /**
     * Copies `grids` into their columns, after `reserved` texels of columns `reservedHeight` high kept for another writer (made again when
     * the sizes change); the rect of each grid, or null where the atlas or a copy failed.
     */
    update(grids: readonly AtlasGrid[], reserved = 0, reservedHeight = 0): RippleRect[] | null {
        const width = reserved + grids.reduce((sum, g) => sum + g.n, 0), height = Math.max(reservedHeight, ...grids.map((g) => g.n));
        if (width === 0) return [];
        this.width = width;
        this.height = height;
        this.target = this.made.get(`${width}x${height}`);
        if (!this.target?.target) return null;
        const rects: RippleRect[] = [];
        let x = reserved;
        for (const g of grids) {
            if (!g.copyInto(this.target, x)) return null;
            rects.push({ x: x / width, y: 0, z: g.n / width, w: g.n / height });
            x += g.n;
        }
        return rects;
    }

    release(): void {
        this.made.release();
        this.target = null;
        this.width = this.height = 0;
    }
}
