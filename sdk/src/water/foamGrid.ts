// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    foamGrid.ts
 * @brief   The foam the swell leaves where it loses its energy, on the GPU in the live wavelet window.
 *
 * @details Foam is what is left of a wave's energy where the wave gave it up: where it broke in the shallows, where a beach or anything
 *          else that stands in the water took it. The wavelet grid (waveletGrid.ts) carries the swell's energy by place and heading, and
 *          it travels conserved, through shoaling, turning and spreading alike; so where the energy flux of all its bands and headings
 *          converges (minus its divergence) is where it is lost, and how much. That, over the open sea's energy, is a rate (a share of the
 *          open sea's energy given up a second) and the foam's source; a cliff, which gives the swell back, loses none and leaves none.
 *
 *          The foam is a concentration on the cells of the live grid, stepped once a frame: carried by the zone's current, gone
 *          by half every u_foamSettings.x seconds, and fed by that source, the more the taller the waves are (full from u_foamSettings.z
 *          world units). A steep shore, which loses none of the swell's energy, still churns foam at its foot where the swell strikes it,
 *          wave by wave (u_foamSettings.w). Out on the open sea a crest the chop squeezes white (the Water shader's whitecaps, waves.ts
 *          waveChopAt) leaves its foam behind it as it runs on (u_whitecapTrail), so a broken crest trails white water. Land keeps the foam its water neighbours hold, so it lies up to the shoreline. The Water shader reads it from the
 *          surface atlas beside the ripples (RippleAtlas) and lays it as foam, through the same breakup and foam texture as the rest.
 */
import { Material } from '../render/material';
import { Renderer } from '../render/renderer';
import { RenderTexture, type RenderTextureHandle } from '../render/renderTexture';
import { WATER_ZONE_LAYER_GLSL } from '../render/waterCaustics';
import { WATER_BEND_GLSL, WATER_SURF_GLSL, WATER_ZONE_SURF_GLSL } from './waterShader';
import { WAVE_SET_SIZE } from './waves';
import {
    WAVELET_COLUMNS, WAVELET_DIRECTIONS, WAVELET_READ_GLSL, WAVELET_SHORE_GLSL, setSettled, waveletExtent,
    type WaveletInputState, type WaveletPlan,
} from './waveletGrid';

/** How long the foam takes to fade by half, in seconds. */
export const FOAM_HALF_LIFE = 2.5;

/**
 * One frame of the foam, or a copy of it into the surface atlas. u_bakeA = (atlas column to copy to, dt, 0, 1 to copy); u_bakeB the window
 * the foam read was stepped on (corner x, z, cell, cells). The window is the live wavelet grid's (u_waveletAt), which the swell is read from.
 */
const FOAM_SHADER = `#pragma shader "Water Foam"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_foamState texture default(black) texel(data)
#pragma param u_foamSettings vec4 default(${FOAM_HALF_LIFE},1,50,1)
#pragma param u_waveletState texture default(black) texel(data)
#pragma param u_waveletAt vec4 default(0,0,1,128)
#pragma param u_waveletTiles vec4 default(1024,512,8,8)
#pragma param u_waveletFar texture default(black) texel(data)
#pragma param u_waveletFarAt vec4 default(0,0,1,128)
#pragma param u_waveletFarTiles vec4 default(1,1,0,8)
#pragma param u_waveLength float default(1600)
#pragma param u_waveHeight float default(1)
#pragma param u_waveDirection float default(0)
#pragma param u_waveSpeed float default(1)
#pragma param u_waveGravity float default(981)
#pragma param u_zoneSurfaceData texture default(white) texel(data)
#pragma param u_zoneHeights texture default(white) texel(data)
#pragma param u_zoneExposure texture default(white) texel(data)
#pragma param u_zoneOrigin vec2 default(0,0)
#pragma param u_zoneSize vec2 default(1,1)
#pragma param u_zoneRange vec4 default(16,1,1,16)
#pragma param u_zoneOn float default(0)
#pragma param u_oceanOn float default(1)
#pragma param u_waveCount float default(${WAVE_SET_SIZE})
#pragma param u_waveChop float default(0)
#pragma param u_whitecaps float default(1)
#pragma param u_whitecapSqueeze float default(0.2)
#pragma param u_whitecapTrail float default(1)
#pragma param u_surfHeight float default(0)
#pragma param u_surfSpeed float default(1)
#pragma param u_surfLength float default(1000)
#pragma param u_surfTransport float default(0)
#pragma param u_bakeA vec4 default(0,0,0,0)
#pragma param u_bakeB vec4 default(0,0,1,128)
#pragma fragment
precision highp float;
out vec4 fragColor;
${WAVELET_READ_GLSL}
${WATER_ZONE_LAYER_GLSL}
${WAVELET_SHORE_GLSL}
${WATER_BEND_GLSL}
${WATER_ZONE_SURF_GLSL}
${WATER_SURF_GLSL}
// The energy flux of every band and heading at p (per unit of the waves' height squared): each heading's amplitude squared, along it, at its
// band's group velocity where the water is as deep as it is there.
vec2 foamFlux(vec2 p) {
    float depth = waveletWaterDepth(p);
    vec2 flux = vec2(0.0);
    for (int b = 0; b < ${WAVE_SET_SIZE}; ++b) {
        if (float(b) >= u_waveletTiles.z) break;
        float k = 6.2831853 / (u_waveLength * WAVELET_SET[b].y);
        float group = 0.5 * sqrt(u_waveGravity / k) * u_waveSpeed * WAVELET_SET[b].w;
        float kHere = waveletLocalK(k, depth);
        group *= 2.0 * k / kHere * waveletGroupShare(kHere, depth);
        for (int q = 0; q < ${WAVELET_DIRECTIONS / 4}; ++q) {
            vec4 a = waveletRead4(u_waveletAt, b, q, p);
            vec4 e = a * a * group;
            for (int c = 0; c < 4; ++c) flux += waveletHeading(b, q * 4 + c) * e[c];
        }
    }
    return flux;
}
// The energy flux of every band and heading at p carried into a shore whose normal (toward the water) is n.
float foamIncoming(vec2 p, vec2 n) {
    float depth = waveletWaterDepth(p);
    float into = 0.0;
    for (int b = 0; b < ${WAVE_SET_SIZE}; ++b) {
        if (float(b) >= u_waveletTiles.z) break;
        float k = 6.2831853 / (u_waveLength * WAVELET_SET[b].y);
        float group = 0.5 * sqrt(u_waveGravity / k) * u_waveSpeed * WAVELET_SET[b].w;
        float kHere = waveletLocalK(k, depth);
        group *= 2.0 * k / kHere * waveletGroupShare(kHere, depth);
        for (int q = 0; q < ${WAVELET_DIRECTIONS / 4}; ++q) {
            vec4 a = waveletRead4(u_waveletAt, b, q, p);
            vec4 e = a * a * group;
            for (int c = 0; c < 4; ++c) into += e[c] * max(-dot(waveletHeading(b, q * 4 + c), n), 0.0);
        }
    }
    return into;
}
// The open sea's energy (per unit of the waves' height squared): what the rate the swell gives up is a share of.
float foamOpenEnergy() {
    float energy = 0.0;
    for (int b = 0; b < ${WAVE_SET_SIZE}; ++b) {
        if (float(b) >= u_waveletTiles.z) break;
        energy += WAVELET_SET[b].z * WAVELET_SET[b].z;
    }
    return max(energy, 1e-6);
}
// How much of its area the chop leaves the surface at p, the waves amp times u_waveHeight's: the determinant of the move's Jacobian
// (waves.ts waveChopAt; the Water shader's waveSlopeFold and waterChopSlope), below 1 where it squeezes the water toward a crest.
float foamChopArea(vec2 p, float amp) {
    vec4 bend = waterBend(p, u_waveLength);
    float base = radians(u_waveDirection);
    vec3 sq = vec3(0.0);
    for (int i = 0; i < ${WAVE_SET_SIZE}; ++i) {
        if (float(i) >= u_waveCount) break;
        float k = 6.2831853 / (u_waveLength * WAVELET_SET[i].y);
        float a = base + radians(WAVELET_SET[i].x);
        vec2 d = vec2(sin(a), cos(a));
        float theta = k * dot(d, bend.xy) - sqrt(u_waveGravity * k) * u_waveSpeed * WAVELET_SET[i].w * u_time.x;
        float s = sin(theta), c = cos(theta);
        sq += vec3(d.x * d.x, d.x * d.y, d.y * d.y) * (WAVELET_SET[i].z * k * exp(s - 1.0) * (c * c - s));
    }
    sq *= u_waveHeight * u_waveChop * amp;
    float a = 1.0 + sq.x + sq.y * bend.w, b = sq.x * bend.z + sq.y, c = sq.y + sq.z * bend.w, d = 1.0 + sq.y * bend.z + sq.z;
    return a * d - b * c;
}
// How tall the swell stands at p over the open sea's, 0 to 1: what stands in its way shelters the water behind it (the Water shader's
// wavelet.z, from the wave field).
float foamShelter(vec2 p) {
    float energy = 0.0;
    for (int b = 0; b < ${WAVE_SET_SIZE}; ++b) {
        if (float(b) >= u_waveletTiles.z) break;
        for (int q = 0; q < ${WAVELET_DIRECTIONS / 4}; ++q) {
            vec4 a = waveletRead4(u_waveletAt, b, q, p);
            energy += dot(a, a);
        }
    }
    return clamp(sqrt(energy / foamOpenEnergy()), 0.0, 1.0);
}
// The white water the crests break into at p (the Water shader's whitecaps), over the cell about p: four reads a quarter cell off its
// middle, so a crest narrower than a cell still leaves its share.
float foamWhitecap(vec2 p, float cell) {
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    float calm = u_zoneOn > 0.5 && all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))) ? waterZoneLayer(uv, 0.0).a : 1.0;
    float sheltered = calm * foamShelter(p);
    if (sheltered <= 0.0) return 0.0;
    float amp = waveletWaveHeightAt(p) / max(u_waveHeight, 1e-6) * calm;
    float white = 0.0;
    for (int i = 0; i < 4; ++i) {
        vec2 off = (vec2(float(i & 1), float(i >> 1)) - 0.5) * (0.5 * cell);
        float area = 1.0 - (1.0 - foamChopArea(p + off, amp)) * sheltered;
        // smoothstep(1 - squeeze, 1 - 2 squeeze, area), written out: smoothstep's edges falling is undefined.
        float t = clamp((1.0 - u_whitecapSqueeze - area) / max(u_whitecapSqueeze, 1e-3), 0.0, 1.0);
        white += t * t * (3.0 - 2.0 * t);
    }
    return 0.25 * white * u_whitecaps;
}
// The foam a step before at p, in the window it was stepped on; none past it.
vec3 foamStateBefore(vec2 p) {
    float n = u_bakeB.w;
    vec2 f = (p - u_bakeB.xy) / u_bakeB.z;
    if (any(lessThan(f, vec2(0.5))) || any(greaterThan(f, vec2(n - 0.5)))) return vec3(0.0);
    return textureLod(u_foamState, f / n, 0.0).rba;
}
float foamBefore(vec2 p) {
    return foamStateBefore(p).x;
}
// Transport along the resolved shore, including the leading bore, its return flow
// and the longshore component of oblique swell. xy in world units/s, z of the
// result is freshly entrained foam/s. The rendered breaker supplies the phase.
vec3 foamSurge(vec2 p, vec2 uv, float shore, vec2 n, float cell, float height) {
    vec4 exposure = textureLod(u_zoneExposure, waterZoneTexelUv(uv, vec2(textureSize(u_zoneExposure, 0))), 0.0);
    float h = u_surfHeight * height * exposure.r * exposure.b;
    if (h <= 0.0 || u_surfSpeed <= 0.0) return vec3(0.0);
    float phase = waterZoneSurf(p - u_zoneOrigin);
    float depth = waveletWaterDepth(p);
    vec3 breaker = waterSurf(phase, shore, h, u_time.x, depth);
    float c = sqrt(u_waveGravity * u_surfLength / 6.2831853) * u_surfSpeed;
    float cycle = fract((phase + c * u_time.x) / u_surfLength);
    float crest = smoothstep(0.5, 0.95, cos(6.2831853 * (cycle - 0.06)));
    float draw = smoothstep(0.12, 0.42, cycle) * (1.0 - smoothstep(0.62, 0.88, cycle));
    float weight = u_surfTransport * (1.0 - smoothstep(u_surfLength, 3.0 * u_surfLength, shore));
    float wall = max(exposure.a, depth < 1e5 ? smoothstep(0.25, 0.85, depth / max(shore, cell)) : 0.0);
    float strike = wall * (1.0 - smoothstep(0.0, 0.65 * u_surfLength, shore));
    vec2 wind = waveletHeading(0, 0);
    float incidence = dot(wind, n);
    vec2 drift = (wind - incidence * n) * (0.24 + 0.27 * strike);
    float speed = min(c, sqrt(u_waveGravity * max(h, min(depth, 2.0 * h))) * u_surfSpeed);
    float churning = max(breaker.z, strike) * smoothstep(0.01, 0.05, h / u_surfLength);
    float normal = draw * (0.29 + strike * 0.44) - crest * (0.64 - strike * 0.44);
    vec2 velocity = (drift + n * normal) * speed * churning;
    float aerate = (breaker.y * breaker.z + strike * crest * max(0.0, -incidence)) * c / u_surfLength;
    return vec3(velocity, aerate * 3.2) * weight;
}
void main() {
    ivec2 texel = ivec2(gl_FragCoord.xy);
    if (u_bakeA.w > 0.5) {
        fragColor = texelFetch(u_foamState, texel - ivec2(int(u_bakeA.x), 0), 0);
        return;
    }
    float cell = u_waveletAt.z;
    vec2 p = u_waveletAt.xy + (vec2(texel) + 0.5) * cell;
    float dt = u_bakeA.y;
    float keep = exp2(-dt / max(u_foamSettings.x, 1e-3));
    float shore = waveletDepth(p);
    if (shore <= 0.0) {
        // Land holds the foam its water neighbours do, so the foam lies up to the shoreline rather than fading out a cell short of it.
        float edge = max(max(foamBefore(p + vec2(cell, 0.0)), foamBefore(p - vec2(cell, 0.0))),
                         max(foamBefore(p + vec2(0.0, cell)), foamBefore(p - vec2(0.0, cell))));
        fragColor = vec4(edge * keep, 0.0, 0.0, 0.0);
        return;
    }
    // Carried by the zone's current from where it was a step ago.
    vec2 flow = vec2(0.0);
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    if (u_zoneOn > 0.5 && all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
        flow = (waterZoneLayer(uv, 0.0).gb - 0.5) * 2.0 * u_zoneRange.z;
    }
    float height = waveletWaveHeightAt(p);
    bool transport = u_surfTransport > 0.0 && u_surfHeight > 0.0 && u_zoneOn > 0.5
        && shore + cell * 0.5 < 3.0 * u_surfLength && all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)));
    bool impact = u_foamSettings.w > 0.0 && shore < 1.5 * cell;
    vec2 n = vec2(0.0);
    if (transport || impact) {
        vec2 g = vec2(waveletDepth(p + vec2(cell, 0.0)) - waveletDepth(p - vec2(cell, 0.0)),
                      waveletDepth(p + vec2(0.0, cell)) - waveletDepth(p - vec2(0.0, cell)));
        if (dot(g, g) > 1e-12) n = normalize(g);
    }
    vec3 surge = vec3(0.0);
    if (transport && dot(n,n) > 0.0) surge = foamSurge(p, uv, shore + 0.5 * cell, n, cell, height);
    vec2 offset = (flow + surge.xy) * dt;
    // A backtrace can go no further into the bank than the last wet point.
    if (transport) offset -= n * max(dot(offset, n) - shore, 0.0);
    vec3 carried = foamStateBefore(p - offset);
    float foam = carried.x * keep + dt * surge.z;
    // The other two channels carry a bounded material displacement. Let fresh
    // bubbles displace old ones without ever accumulating an unbounded UV.
    vec2 travel = transport ? (carried.yz + surge.xy * dt) * exp(-dt * (1.35 + surge.z)) : vec2(0.0);
    // Where the swell's energy is lost: the flux converging, over the open sea's energy, a share of it given up a second.
    float div = (foamFlux(p + vec2(cell, 0.0)).x - foamFlux(p - vec2(cell, 0.0)).x
               + foamFlux(p + vec2(0.0, cell)).y - foamFlux(p - vec2(0.0, cell)).y) / (2.0 * cell);
    float lost = max(-div, 0.0) / foamOpenEnergy();
    float tall = clamp(height / max(u_foamSettings.z, 1e-3), 0.0, 1.0);
    foam += dt * lost * tall * u_foamSettings.y;
    // Where a crest breaks white it leaves its foam behind as it runs on: u_whitecapTrail a second it stays wholly white.
    if (u_whitecapTrail > 0.0 && u_waveChop > 0.0 && u_whitecaps > 0.0) foam += dt * u_whitecapTrail * foamWhitecap(p, cell);
    // Where the swell strikes a steep shore: a cliff gives the energy back, so none is lost and the flux leaves no foam, but the blow churns
    // the water at its foot. The flux carried into the face, as much as the face is steep, within a cell and a half of it; and it comes as
    // each crest arrives (the longest wave's crest at p, squared so the blow is sharp), so the foam heaves up wave by wave.
    if (impact && dot(n,n) > 0.0) {
        vec2 shoreline = p - n * (shore + 0.5 * cell);
        float seaward = waveletWaterDepth(shoreline + n * cell);
        float steep = max(waveletShore(shoreline), seaward < 1e5 ? smoothstep(0.25, 0.8, seaward / cell) : 0.0);
        if (steep > 0.0) {
            float k0 = 6.2831853 / (u_waveLength * WAVELET_SET[0].y);
            float theta = k0 * dot(waveletHeading(0, 0), waterBend(p, u_waveLength).xy) - sqrt(u_waveGravity * k0) * u_waveSpeed * WAVELET_SET[0].w * u_time.x;
            float crest = exp(sin(theta) - 1.0);
            float near = 1.0 - smoothstep(0.0, 1.5 * cell, shore);
            foam += dt * steep * near * foamIncoming(p, n) / (foamOpenEnergy() * cell) * crest * crest * 3.0 * tall * u_foamSettings.w;
        }
    }
    fragColor = vec4(min(foam, 4.0), lost, travel);
}
#pragma end
`;

/** The names the foam reads from the zone's Water instance, as the wavelet step does (the Water material has no texture unit to spare). */
const COPIED = ['u_waveLength', 'u_waveHeight', 'u_waveDirection', 'u_waveSpeed', 'u_waveGravity', 'u_zoneSurfaceData', 'u_zoneHeights', 'u_zoneExposure',
    'u_zoneOrigin', 'u_zoneSize', 'u_zoneRange', 'u_zoneOn', 'u_oceanOn', 'u_waveCount', 'u_waveChop', 'u_whitecaps', 'u_whitecapSqueeze', 'u_whitecapTrail',
    'u_surfHeight', 'u_surfLength', 'u_surfSpeed', 'u_surfTransport'] as const;

/** Alternate two foam states on the live wavelet grid's window. */
export class FoamGrid {
    private shader = 0;
    private materials: [number, number] = [0, 0];
    private states: [RenderTextureHandle | null, RenderTextureHandle | null] = [null, null];
    private current = 0;
    private side = 0;
    private before: WaveletPlan | null = null;
    private failed = false;

    /** Texels along the side: the wavelet grid's cells. 0 before the first step. */
    get n(): number {
        return this.side;
    }

    /** The window the foam was last stepped on. */
    get plan(): WaveletPlan | null {
        return this.before;
    }

    /** Start the foam program alongside the wavelet programs. Defer allocating
     * either state texture until there is a complete first wavelet frame. */
    prepare(): boolean {
        if (this.failed) return false;
        if (!this.shader) this.shader = Material.compileShader(FOAM_SHADER);
        this.failed = !this.shader;
        return !this.failed;
    }

    /**
     * Steps the foam a frame over the window of `wavelets` (the live grid, stepped this frame), what lies past it from `settled`.
     * `settings`: half-life in seconds, strength, the waves' height (world units) from which the foam is full, and how strongly a
     * blow against a steep shore churns foam at its foot.
     */
    step(water: number, wavelets: WaveletInputState, settled: WaveletInputState | null, dt: number, settings: [number, number, number, number]): boolean {
        if (!water || !wavelets.texture || !this.prepare()) return false;
        const plan = wavelets.plan;
        if (plan.cells !== this.side || !this.states[0]) {
            this.releaseTargets();
            this.states = [0, 1].map(() => RenderTexture.create({ width: plan.cells, height: plan.cells, depth: false, filter: 'linear', floatColor: true })) as
                [RenderTextureHandle | null, RenderTextureHandle | null];
            if (!this.states[0]?.texture || !this.states[1]?.texture) { this.failed = true; this.releaseTargets(); return false; }
            this.side = plan.cells;
            this.before = null;
            for (let i = 0; i < 2; i++) {
                if (!this.materials[i]) this.materials[i] = Material.create({ shader: this.shader });
                Material.setUniform(this.materials[i]!, 'u_foamState', Material.tex(this.states[i]!.texture));
            }
        }
        const material = this.materials[this.current]!;
        for (const name of COPIED) {
            const value = Material.getUniform(water, name);
            if (value !== undefined) Material.setUniform(material, name, value);
            else if (name === 'u_surfTransport') Material.setUniform(material, name, 0);
        }
        const [w, h] = waveletExtent(plan);
        Material.setUniform(material, 'u_waveletState', Material.tex(wavelets.texture));
        Material.setUniform(material, 'u_waveletAt', { x: plan.x, y: plan.z, z: plan.cell, w: plan.cells });
        Material.setUniform(material, 'u_waveletTiles', { x: w, y: h, z: plan.bands, w: WAVELET_COLUMNS });
        Material.setUniform(material, 'u_foamSettings', { x: settings[0], y: settings[1], z: settings[2], w: settings[3] });
        setSettled(material, settled);
        // The window the state read was stepped on: a new grid starts from no foam, its first source window far away.
        const source: [number, number, number, number] = this.before
            ? [this.before.x, this.before.z, this.before.cell, this.before.cells]
            : [plan.x + 1e9, plan.z + 1e9, plan.cell, plan.cells];
        const to = 1 - this.current;
        const ticket = Renderer.bakeMaterial(material, this.shader, this.states[to]!.target, 0, 0, plan.cells, plan.cells,
            [0, Math.min(Math.max(dt, 0), 0.1), 0, 0], source);
        if (!ticket) { this.failed = true; return false; }
        void Renderer.bakeState(ticket);
        this.current = to;
        this.before = plan;
        return true;
    }

    /** Queues a copy of the foam the frame's step ended on into `target`, its column starting `x` texels across (RippleAtlas). */
    copyInto(target: RenderTextureHandle, x: number): boolean {
        const material = this.materials[this.current];
        if (this.failed || !this.shader || !material || !target.target || !this.side) return false;
        const ticket = Renderer.bakeMaterial(material, this.shader, target.target, x, 0, this.side, this.side, [x, 0, 0, 1], [0, 0, 1, this.side]);
        if (!ticket) return false;
        void Renderer.bakeState(ticket);
        return true;
    }

    private releaseTargets(): void {
        for (const s of this.states) if (s) RenderTexture.release(s);
        this.states = [null, null];
        this.side = 0;
    }

    release(): void {
        this.releaseTargets();
        for (const m of this.materials) if (m) Material.release(m);
        this.materials = [0, 0];
        if (this.shader) Material.releaseShader(this.shader);
        this.shader = 0;
        this.before = null;
        this.failed = false;
    }
}

