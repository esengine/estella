// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Entity, Vec3 } from '../types';
import { shaderDeclaresUniform, type ShaderHandle } from '../render/material';
import { periodicRenderPhase, renderOrigin } from '../render/renderOrigin';
import { PRECIPITATION_PERIOD_CELLS, precipitationCellSize } from '../render/precipitation';
import { PERIODIC_NOISE2D_CELLS } from '../render/shaderLib';
import type { EngineApi } from '../ecs/bridge/engineApi';
import { defineResource } from '../ecs/resource';
import { handleWasmError } from '../wasm/wasmError';
import { WasmBridge } from '../wasm/WasmBridge';
import { withMalloc } from '../wasm/wasmScratch';
import { PostProcessStack, PostProcessState, type PassConfig, type SceneCameraBinding } from './PostProcessStack';
import type { QualityProfile } from '../render/quality';
import { qualitySettingDefaults, type QualitySettingValues } from '../render/qualitySettings/index';
import { qualityPassAllowed, qualityPassScale, qualityPassUniforms } from './qualityFilter';
import { canGradeBeforeUpscale } from './effectSources';
import { effectPassNames } from './effects';
import { linearColorSpace } from '../ecs/env';
import { PassFusion, isFusedPass, type FusedPass } from './passFusion';
import { SURFACE_NOISE_FIELDS, surfaceNoisePhaseParam } from './surfaceNoise';
import { depthSampleOffset } from './depthSample';
import { RIVULET_PHASE_UNIFORM, rivuletOriginUniforms } from './wallRivulets';

/**
 * The post-process entry points as a core that HAS them answers them. Named, not
 * re-declared: the signatures come from the generated engine surface, so this
 * cannot drift from the C++ (PostProcessBindings.hpp) that produced it.
 */
type PostProcessCore = Required<Pick<NonNullable<EngineApi>,
    'postprocess_init' | 'postprocess_shutdown' | 'postprocess_resize'
    | 'postprocess_isInitialized' | 'postprocess_begin' | 'postprocess_end'
    | 'postprocess_clearPasses' | 'postprocess_addPass' | 'postprocess_setPassScale'
    | 'postprocess_setPassContinuesEffect'
    | 'postprocess_setPassTexture'
    | 'postprocess_setUniformFloat' | 'postprocess_setUniformVec4'
    | 'postprocess_setBypass' | 'postprocess_setOutputTransform' | 'postprocess_setMsaaSamples'
    | 'postprocess_setPresentRequired' | 'postprocess_setPresentPixelArt'
    | 'postprocess_setOutputViewport'
    | 'postprocess_beginScreenCapture' | 'postprocess_endScreenCapture'
    | 'postprocess_executeScreenPasses' | 'postprocess_addScreenPass'
    | 'postprocess_clearScreenPasses' | 'postprocess_setScreenUniformFloat'
    | 'postprocess_setScreenUniformVec4'>>
    & Pick<NonNullable<EngineApi>, 'postprocess_effectiveMsaaSamples' | 'postprocess_setPassDisplay' | 'renderer_deviceGeneration' | 'postprocess_addComputePass' | 'postprocess_supportsCompute' | 'postprocess_addNativePass' | 'postprocess_setDisplayLut'
        | 'postprocess_setUniformFloats' | 'renderer_getPendingShaders' | 'renderer_shaderReady' | 'HEAPF32' | '_malloc' | '_free'>;

/** Guarded view of the core: after a wasm abort a call throws instead of reaching
 *  a dead module; a native host's bindings never abort. */
class PostProcessBridge extends WasmBridge<NonNullable<EngineApi>> {
    protected readonly label = 'postprocess';
}

const bridge = new PostProcessBridge();
let module: PostProcessCore | null = null;
const HIGHEST_LEVEL: Readonly<QualitySettingValues> = qualitySettingDefaults('high');

/** Four floats the committed format decision is read back through. */
let hdrPtr = 0;

/**
 * The format one frame committed its intermediates to. @experimental
 *
 * `fellBack` is `requested !== effective`, stated so a reader does not have to
 * compare two strings to learn whether anything gave way — and `linear` is what
 * separates a granted ask from no ask at all, which the pair alone cannot say.
 */
export interface HdrFormat {
    requested: string;
    effective: string;
    /** Why they differ; `none` when they do not. */
    reason: string;
    /** Whether the project asked for a linear pipeline this frame. */
    linear: boolean;
    fellBack: boolean;
}

/**
 * @internal Wired by the engine plugins — not part of the public API.
 * Takes whichever core is present (see ecs/engineApi.ts). A core built without
 * ES_ENABLE_POSTPROCESS answers none of these entry points; the plugin checks that
 * before calling, which is what makes the narrowing here sound.
 */
/** Whether the last App shut the pipeline down under a renderer that may have outlived it. */
let restartOwed = false;

export function initPostProcessAPI(engine: NonNullable<EngineApi>): void {
    bridge.connect(engine);
    module = bridge.module as PostProcessCore;
    const heap = engine as unknown as { _malloc?(n: number): number };
    if (!hdrPtr && typeof heap._malloc === 'function') hdrPtr = heap._malloc(4 * 4);
    // The renderer outlives an App on a warm restart, and the last App shut this down. A linear frame is encoded here,
    // so waiting for a camera with effects to bring it back left every scene without one showing raw linear values.
    // Only then: on a first boot the renderer starts its own, and starting one before it exists would make a second.
    const core = module as PostProcessCore;
    if (restartOwed && hasPostProcessCore(core) && !core.postprocess_isInitialized()) core.postprocess_init(1, 1);
    restartOwed = false;
}

/** A core built without ES_ENABLE_POSTPROCESS (the lite mini-game engine) has none of these entry points: no chain, nothing to ask. */
function hasPostProcessCore(core: PostProcessCore): boolean {
    return typeof core.postprocess_isInitialized === 'function';
}

/** @internal Wired by the engine plugins — not part of the public API. */
export function shutdownPostProcessAPI(): void {
    // Per-App state dies with its App; here we only tear down the shared module.
    if (module) {
        try {
            if (hasPostProcessCore(module) && module.postprocess_isInitialized()) {
                module.postprocess_shutdown();
                restartOwed = true;
            }
        } catch (e) {
            handleWasmError(e, 'PostProcess.shutdown');
        }
    }
    if (hdrPtr && module) {
        (module as unknown as { _free?(p: number): void })._free?.(hdrPtr);
        hdrPtr = 0;
    }
    bridge.disconnect();
    module = null;
}

/**
 * Whether the device the chain runs on has a compute stage (WebGPU). False before the chain is up, and on WebGL2.
 * An effect that has a compute version and a fragment one asks which to build.
 */
export function deviceHasCompute(): boolean {
    try {
        return getModule().postprocess_supportsCompute?.() === true;
    } catch {
        return false;
    }
}

function getModule(): PostProcessCore {
    if (!module) {
        throw new Error('PostProcess API not initialized. Call initPostProcessAPI() first.');
    }
    return module;
}

/**
 * Push a stack's enabled passes to the engine. `force` re-pushes a stack that has
 * not been edited — needed because the engine's pass list is torn down after every
 * camera (see {@link PostProcessAPI._resetAfterCamera}), so "not dirty" says the
 * stack is unchanged, NOT that the engine still holds it.
 */
export function syncStackToWasm(stack: PostProcessStack, force = false,
    allow: (name: string) => boolean = () => true): void {
    pushStack(stack, force, allow, null, { scaleOf: (pass) => pass.scale, uniformsOf: () => [], onePass: () => false, colorTable: () => false });
}

// The engine uploads uniforms as float32. Keep the remainder of authored world coordinates in the shader's low part.
const WORLD_POSITION_LOW_PARTS: ReadonlyMap<string, readonly string[]> = new Map([
    ['u_snowLine', ['u_snowLineLow']],
    ['u_baseHeight', ['u_fogBaseHeightLow']],
    ['u_planetX', ['u_planetXLow', 'u_fogPlanetXLow']],
    ['u_planetY', ['u_planetYLow', 'u_fogPlanetYLow']],
    ['u_planetZ', ['u_planetZLow', 'u_fogPlanetZLow']],
    ['u_planetRadius', ['u_fogPlanetRadiusLow']],
    ['u_skyPlanetX', ['u_skyPlanetXLow']],
    ['u_skyPlanetY', ['u_skyPlanetYLow']],
    ['u_skyPlanetZ', ['u_skyPlanetZLow']],
]);

function passFloats(pass: PassConfig, levelUniforms: [string, number][] = [], origin: Readonly<Vec3> = renderOrigin()): [string, number][] {
    const floats = [...pass.floatUniforms, ...levelUniforms];
    for (const [name, value] of pass.floatUniforms) {
        const targets = WORLD_POSITION_LOW_PARTS.get(name);
        if (!targets) continue;
        const high = Math.fround(value);
        if (!Number.isFinite(high)) continue;
        for (const low of targets) {
            if (!pass.floatUniforms.has(low) && shaderDeclaresUniform(pass.shader, low)) floats.push([low, value - high]);
        }
    }
    // The camera has selected its render origin by the time its passes are submitted.
    const { x, y, z } = origin;
    if ((pass.floatUniforms.get('u_planetRadius') ?? 0) > 0 && shaderDeclaresUniform(pass.shader, 'u_fogAnchorLength')) {
        // Match the frame's subtraction of the two high parts. The shader still applies all three low offsets per ray.
        const ax = Math.fround(Math.fround(x) - Math.fround(pass.floatUniforms.get('u_planetX') ?? 0));
        const ay = Math.fround(Math.fround(y) - Math.fround(pass.floatUniforms.get('u_planetY') ?? 0));
        const az = Math.fround(Math.fround(z) - Math.fround(pass.floatUniforms.get('u_planetZ') ?? 0));
        const radial = Math.hypot(ax, ay, az);
        const high = Math.fround(radial);
        if (Number.isFinite(high)) floats.push(['u_fogAnchorLength', high], ['u_fogAnchorLengthLow', radial - high]);
    }
    if ((x !== 0 || y !== 0 || z !== 0) && shaderDeclaresUniform(pass.shader, RIVULET_PHASE_UNIFORM)) {
        floats.push(...rivuletOriginUniforms({ x, y, z }, pass.floatUniforms.get('u_metre') ?? 100, pass.floatUniforms.get('u_rivuletSpacing') ?? 0.06));
    }
    if ((x !== 0 || z !== 0) && shaderDeclaresUniform(pass.shader, 'u_precipPhaseX')) {
        const cell = precipitationCellSize(pass.floatUniforms.get('u_metre') ?? 100);
        if (cell > 0 && Number.isFinite(cell)) {
            floats.push(['u_precipPhaseX', periodicRenderPhase(x, cell, PRECIPITATION_PERIOD_CELLS)]);
            floats.push(['u_precipPhaseZ', periodicRenderPhase(z, cell, PRECIPITATION_PERIOD_CELLS)]);
        }
    }
    const wetMapSize = pass.floatUniforms.get('u_wetMapSize') ?? 0;
    if ((x !== 0 || z !== 0) && wetMapSize > 0 && shaderDeclaresUniform(pass.shader, 'u_wetMapX')) {
        floats.push(['u_wetMapX', (pass.floatUniforms.get('u_wetMapX') ?? 0) - x]);
        floats.push(['u_wetMapZ', (pass.floatUniforms.get('u_wetMapZ') ?? 0) - z]);
    }
    if (x === 0 && y === 0 && z === 0) return floats;
    for (const field of SURFACE_NOISE_FIELDS) {
        const second = field.plane === 'xy' ? y : z;
        if (x === 0 && second === 0) continue;
        if (!shaderDeclaresUniform(pass.shader, surfaceNoisePhaseParam(field, 0, 0))) continue;
        const size = Math.max(Math.fround(field.minSize), Math.fround(pass.floatUniforms.get(field.size) ?? field.defaultSize));
        if (!Number.isFinite(size)) continue;
        for (const [i, layer] of field.layers.entries()) {
            const cell = Math.fround(size * Math.fround(layer.scale));
            floats.push([surfaceNoisePhaseParam(field, i, 0), periodicRenderPhase(x, cell, PERIODIC_NOISE2D_CELLS)]);
            floats.push([surfaceNoisePhaseParam(field, i, 1), periodicRenderPhase(second, cell, PERIODIC_NOISE2D_CELLS)]);
        }
    }
    return floats;
}

function pushPass(m: PostProcessCore, pass: PassConfig, scale: number, levelUniforms: [string, number][], origin: Readonly<Vec3>, requestFrame?: () => void): void {
    try {
        if (pass.native) {
            if (!m.postprocess_addNativePass) return;
            m.postprocess_addNativePass(pass.name, pass.native);
        } else if (pass.compute) {
            if (!m.postprocess_addComputePass) return;
            m.postprocess_addComputePass(pass.name, pass.compute.source, pass.compute.params.join(','),
                pass.compute.workgroupSize[0], pass.compute.workgroupSize[1]);
        } else {
            m.postprocess_addPass(pass.name, pass.shader);
        }
        if (scale !== 1) m.postprocess_setPassScale(pass.name, scale);
        if (pass.continuesEffect) m.postprocess_setPassContinuesEffect(pass.name);
    } catch (e) {
        handleWasmError(e, `PostProcess._applyForCamera:addPass("${pass.name}")`);
        return;
    }

    const floats = passFloats(pass, levelUniforms, origin);
    if (shaderDeclaresUniform(pass.shader, 'u_depthSampleX')) {
        const [x, y] = depthSampleOffset(m, requestFrame);
        floats.push(['u_depthSampleX', x], ['u_depthSampleY', y]);
    }
    if (!pushFloatBatch(m, pass.name, floats)) {
        for (const [name, value] of floats) {
            try {
                m.postprocess_setUniformFloat(pass.name, name, value);
            } catch (e) {
                handleWasmError(e, `PostProcess._applyForCamera:setUniform("${pass.name}", "${name}")`);
            }
        }
    }

    for (const [name, value] of pass.vec4Uniforms) {
        try {
            m.postprocess_setUniformVec4(pass.name, name, value.x, value.y, value.z, value.w);
        } catch (e) {
            handleWasmError(e, `PostProcess._applyForCamera:setUniformVec4("${pass.name}", "${name}")`);
        }
    }

    for (const [name, handle] of pass.textureUniforms) {
        try {
            m.postprocess_setPassTexture(pass.name, name, handle);
        } catch (e) {
            handleWasmError(e, `PostProcess._applyForCamera:setPassTexture("${pass.name}", "${name}")`);
        }
    }
}

function pushFloatBatch(m: PostProcessCore, passName: string, floats: [string, number][]): boolean {
    if (floats.length < 4 || !m.postprocess_setUniformFloats || !m.HEAPF32 || !m._malloc || !m._free
        || floats.some(([name]) => name.includes('\n') || name.includes('\0'))) return false;
    const names = floats.map(([name]) => name).join('\n');
    try {
        return withMalloc({ _malloc: m._malloc, _free: m._free }, floats.length * 4, ptr => {
            if (!ptr) return false;
            const heap = m.HEAPF32!;
            for (let i = 0; i < floats.length; ++i) heap[ptr / 4 + i] = floats[i]![1];
            return m.postprocess_setUniformFloats!(passName, names, ptr, floats.length);
        });
    } catch (e) {
        handleWasmError(e, `PostProcess._applyForCamera:setUniformFloats("${passName}")`);
        return false;
    }
}

function pushFused(m: PostProcessCore, pass: FusedPass, fusion: PassFusion, uniformsOf: (name: string) => [string, number][]): void {
    try {
        m.postprocess_addPass(pass.name, pass.shader);
        if (pass.continuesEffect) m.postprocess_setPassContinuesEffect(pass.name);
        if (pass.display) m.postprocess_setPassDisplay?.(pass.name, pass.display.shader, pass.display.table);
    } catch (e) {
        handleWasmError(e, `PostProcess._applyForCamera:addPass("${pass.name}")`);
        return;
    }
    for (const member of pass.members) {
        for (const [name, value] of [...member.floatUniforms, ...uniformsOf(member.name)]) {
            try {
                m.postprocess_setUniformFloat(pass.name, fusion.paramName(member.effect!, name), value);
            } catch (e) {
                handleWasmError(e, `PostProcess._applyForCamera:setUniform("${pass.name}", "${name}")`);
            }
        }
        for (const [name, value] of member.vec4Uniforms) {
            try {
                m.postprocess_setUniformVec4(pass.name, fusion.paramName(member.effect!, name), value.x, value.y, value.z, value.w);
            } catch (e) {
                handleWasmError(e, `PostProcess._applyForCamera:setUniformVec4("${pass.name}", "${name}")`);
            }
        }
    }
}

interface QualityPush {
    scaleOf: (pass: PassConfig) => number;
    uniformsOf: (passName: string) => [string, number][];
    onePass: () => boolean;
    colorTable: () => boolean;
}

function pushStack(stack: PostProcessStack, force: boolean, allow: (name: string) => boolean, fusion: PassFusion | null,
    quality: QualityPush, origin: Readonly<Vec3> = renderOrigin(), requestFrame?: () => void): void {
    if (!force && !stack.isDirty && !fusion?.waiting) return;

    const m = getModule();

    try {
        m.postprocess_clearPasses();
    } catch (e) {
        handleWasmError(e, 'PostProcess._applyForCamera:clearPasses');
        return;
    }

    const live = stack.passes.filter((pass) => pass.enabled && allow(pass.name));
    for (const pass of fusion ? fusion.plan(live, quality.onePass(), quality.colorTable()) : live) {
        if (isFusedPass(pass)) pushFused(m, pass, fusion!, quality.uniformsOf);
        else pushPass(m, pass, quality.scaleOf(pass), quality.uniformsOf(pass.name), origin, requestFrame);
    }

    // The display look rides the stack as the passes do, and goes with them (clearPasses above): said again for every camera that has one.
    if (stack.displayLut.amount > 0) {
        try {
            m.postprocess_setDisplayLut?.(stack.displayLut.texture, stack.displayLut.amount);
        } catch (e) {
            handleWasmError(e, 'PostProcess._applyForCamera:setDisplayLut');
        }
    }

    stack.clearDirty();
}

/**
 * Per-App post-process API: owns `state` (stacks, camera bindings, screen stack) and drives the shared C++
 * pipeline.
 */
/**
 * The display curve applied after the effect stack. `none` (default) leaves colours unchanged, for flat 2D
 * art or a stack that tone maps itself; above display white they clip on an SDR target. For HDR lighting,
 * `neutral` (Khronos PBR Neutral) compresses highlights and keeps hue, `aces` applies a filmic curve.
 *
 * @experimental
 */
export type OutputTransform = 'none' | 'aces' | 'neutral';

/**
 * The curve's number at the wasm boundary. Here and not at each call: the
 * translation was written twice, and a third curve would have reached one of
 * them and been silently read as `none` by the other.
 */
export function outputTransformCode(transform: OutputTransform | undefined): number {
    return transform === 'aces' ? 1 : transform === 'neutral' ? 2 : 0;
}

/** A scene may bypass or release its installation while this camera still uses it. @internal */
export function bindSceneCamera(api: PostProcessAPI, camera: Entity, stack: PostProcessStack, enabled: boolean): SceneCameraBinding {
    api.bind(camera, stack);
    return api.state.cameraBindings.claim(camera, enabled);
}

export class PostProcessAPI {
    readonly state: PostProcessState;

    /** Volume-system bookkeeping (per-App): camera → the stack it created, and shared effect shaders. */
    readonly volumeStacks = new Map<Entity, PostProcessStack>();
    readonly volumeShaders = new Map<string, ShaderHandle>();

    /**
     * Which stack the engine's pass list currently holds, or null when it holds
     * none. Distinct from the stack's own dirty flag, which only tracks edits:
     * every camera ends by clearing the engine's passes, so a stack that was
     * pushed last frame and never edited must still be pushed again this frame.
     */
    private engineStack_: PostProcessStack | null = null;
    private qualityFilter_: Readonly<QualityProfile> | null = null;
    private readonly fusion_ = new PassFusion(this.volumeShaders, (shader) => (module?.renderer_shaderReady
        ? module.renderer_shaderReady(shader) : (module?.renderer_getPendingShaders?.() ?? 0) === 0));
    private fusePasses_ = true;
    private readonly renderedSuns_ = new Map<Entity, [number, number, number] | null>();

    constructor(private readonly requestFrame_?: () => void) {
        this.state = new PostProcessState(requestFrame_);
    }

    _beginRenderedFrame(): void {
        this.renderedSuns_.clear();
    }

    _recordRenderedSun(camera: Entity, sun: [number, number, number] | null): void {
        this.renderedSuns_.set(camera, sun);
    }

    /** @internal Whether something the picture is made of is missing still: a shader being compiled, the sky's light. Set by the plugin. */
    _pictureIncomplete: () => boolean = () => false;

    /** The selected sun from the previous rendered view, null for a view without one. */
    _renderedSunOf(camera: Entity): [number, number, number] | null | undefined {
        return this.renderedSuns_.get(camera);
    }

    get fusePasses(): boolean {
        return this.fusePasses_;
    }

    set fusePasses(on: boolean) {
        if (this.fusePasses_ === on) return;
        this.fusePasses_ = on;
        this.engineStack_ = null;
    }

    setQualityFilter(profile: Readonly<QualityProfile> | null): void {
        if (this.qualityFilter_ === profile) return;
        this.qualityFilter_ = profile;
        this.engineStack_ = null;
    }

    /** How the quality level in force smooths edges: the volume system adds the temporal pass where it says `temporal`. */
    /** Whether the quality level in force may draw the picture smaller than the screen (a render scale below 1, fixed or found). */
    get drawsBelowOutputSize(): boolean {
        const level = this.qualityFilter_;
        return level !== null && level !== undefined && Math.min(level.renderScale, level.minRenderScale) < 1;
    }

    get antialiasing(): 'msaa' | 'temporal' {
        return this.qualityFilter_?.antialiasing ?? 'msaa';
    }

    /** Whether the quality level in force has the dynamic GI run its cheaper way: the volume system sets the effect's switches from it. */
    get dynamicGIReduced(): boolean {
        return this.qualityFilter_?.dynamicGIReduced ?? false;
    }

    /** Whether the quality level in force lets a height fog march the sun's light (`fogSunShafts`). */
    get fogSunShafts(): boolean {
        return this.qualityFilter_?.fogSunShafts ?? true;
    }

    get levelValues(): Readonly<QualitySettingValues> {
        return this.qualityFilter_ ?? HIGHEST_LEVEL;
    }

    /**
     * Whether the quality level in force runs an effect, by its type. For a system that prepares something for an effect off the GPU (the dynamic GI
     * builds a distance field, a second of a phone's CPU): it asks before it does.
     */
    effectAllowed(type: string): boolean {
        const passes = effectPassNames(type);
        return (passes.length > 0 ? passes : [type]).some((name) => qualityPassAllowed(this.qualityFilter_, name));
    }

    private allowQualityPass_ = (name: string): boolean => {
        return qualityPassAllowed(this.qualityFilter_, name);
    };

    private qualityPush_: QualityPush = {
        scaleOf: (pass) => qualityPassScale(this.qualityFilter_, pass),
        uniformsOf: (passName) => qualityPassUniforms(this.qualityFilter_, passName),
        onePass: () => this.qualityFilter_?.postOnePass ?? false,
        colorTable: () => (this.qualityFilter_?.colorTable ?? false) && linearColorSpace(),
    };

    // -- per-App state (stacks / bindings / screen stack) --------------------

    get screenStack(): PostProcessStack | null {
        return this.state.screenStack;
    }

    setScreenStack(stack: PostProcessStack | null): void {
        this.state.screenStack = stack;
    }

    createStack(): PostProcessStack {
        return this.state.createStack();
    }

    bind(camera: Entity, stack: PostProcessStack): void {
        if (stack.isDestroyed) {
            throw new Error('Cannot bind a destroyed PostProcessStack');
        }
        this.state.cameraBindings.set(camera, stack);
    }

    unbind(camera: Entity): void {
        this.state.cameraBindings.delete(camera);
    }

    getStack(camera: Entity): PostProcessStack | null {
        return this.state.cameraBindings.get(camera) ?? null;
    }

    // -- shared C++ pipeline commands ----------------------------------------

    init(width: number, height: number): boolean {
        try {
            return getModule().postprocess_init(width, height);
        } catch (e) {
            handleWasmError(e, `PostProcess.init(${width}x${height})`);
            return false;
        }
    }

    shutdown(): void {
        try {
            getModule().postprocess_shutdown();
        } catch (e) {
            handleWasmError(e, 'PostProcess.shutdown');
        }
    }

    resize(width: number, height: number): void {
        try {
            getModule().postprocess_resize(width, height);
        } catch (e) {
            handleWasmError(e, `PostProcess.resize(${width}x${height})`);
        }
    }

    isInitialized(): boolean {
        if (!module || !hasPostProcessCore(module)) return false;
        try {
            return module.postprocess_isInitialized();
        } catch (e) {
            handleWasmError(e, 'PostProcess.isInitialized');
            return false;
        }
    }

    setBypass(bypass: boolean): void {
        try {
            getModule().postprocess_setBypass(bypass);
        } catch (e) {
            handleWasmError(e, 'PostProcess.setBypass');
        }
    }

    /**
     * The curve the frame applies on its way to the display.
     *
     * Applied to whatever the chain produced, so it also engages the capture: a
     * project that asks for a curve gets one with an empty stack. See
     * {@link OutputTransform} for which to want.
     */
    setOutputTransform(transform: OutputTransform): void {
        try {
            getModule().postprocess_setOutputTransform(outputTransformCode(transform));
            this.requestFrame_?.();
        } catch (e) {
            handleWasmError(e, 'PostProcess.setOutputTransform');
        }
    }

    /**
     * Multisampling the scene target should rasterise with; 1 turns it off. The
     * device clamps it, so this is the project's ASK, not what it gets — a
     * backend with no MSAA answers 1 whatever is set here.
     */
    setMsaaSamples(samples: number): void {
        try {
            getModule().postprocess_setMsaaSamples(samples >>> 0);
            this.requestFrame_?.();
        } catch (e) {
            handleWasmError(e, 'PostProcess.setMsaaSamples');
        }
    }

    /**
     * The scene target's actual multisampling and the device maximum; 0 when unknown.
     *
     * @experimental
     */
    msaaCapability(): { effective: number; max: number } {
        try {
            // Off the module rather than through PostProcessCore, a Required<> of
            // what a chain cannot run WITHOUT: these two only report on it, and a
            // host binding neither still has a working chain.
            const m = getModule() as unknown as {
                postprocess_effectiveMsaaSamples?(): number;
                postprocess_maxMsaaSamples?(): number;
            };
            return {
                effective: m.postprocess_effectiveMsaaSamples?.() ?? 0,
                max: m.postprocess_maxMsaaSamples?.() ?? 0,
            };
        } catch (e) {
            handleWasmError(e, 'PostProcess.msaaCapability');
            return { effective: 0, max: 0 };
        }
    }

    /**
     * The format decision the last frame COMMITTED to. @experimental
     *
     * The frame's own answer, not the device asked again. `linear` false is a
     * project that never asked for HDR, which is not a fallback. The names come
     * from the engine — a second spelling of the enum's order is drift.
     */
    hdrFormat(): HdrFormat | null {
        try {
            const m = getModule() as unknown as {
                postprocess_hdrFormat?(p: number): number;
                postprocess_hdrFormatNames?(): string;
            };
            if (!m.postprocess_hdrFormat || !m.postprocess_hdrFormatNames || !hdrPtr) return null;
            if (!m.postprocess_hdrFormat(hdrPtr)) return null;
            const heap = (bridge.module as unknown as { HEAPF32?: Float32Array }).HEAPF32;
            if (!heap) return null;
            const f = heap.subarray(hdrPtr >> 2, (hdrPtr >> 2) + 4);
            const [requested, effective, reason] = m.postprocess_hdrFormatNames().split('|');
            return {
                requested: requested ?? '', effective: effective ?? '',
                reason: reason ?? 'none', linear: f[3] === 1,
                fellBack: (requested ?? '') !== (effective ?? ''),
            };
        } catch (e) {
            handleWasmError(e, 'PostProcess.hdrFormat');
            return null;
        }
    }

    begin(): void {
        try {
            getModule().postprocess_begin();
        } catch (e) {
            handleWasmError(e, 'PostProcess.begin');
        }
    }

    end(): void {
        try {
            getModule().postprocess_end();
        } catch (e) {
            handleWasmError(e, 'PostProcess.end');
        }
    }

    /** Say the frame needs a present when the rects alone cannot: a 1x letterbox
     *  and a split-screen viewport are the same geometry and differ only in intent. */
    setPresentRequired(required: boolean): void {
        try {
            getModule().postprocess_setPresentRequired?.(required);
        } catch (e) {
            handleWasmError(e, 'PostProcess.setPresentRequired');
        }
    }

    /** The picture is pixel art: a stretch by a factor that is not whole averages the texels each screen pixel covers, so
     *  every texel stays square. A core built before it answers nothing and keeps the sharpening filter. */
    setPresentPixelArt(pixelArt: boolean): void {
        try {
            getModule().postprocess_setPresentPixelArt?.(pixelArt);
        } catch (e) {
            handleWasmError(e, 'PostProcess.setPresentPixelArt');
        }
    }

    setOutputViewport(x: number, y: number, w: number, h: number): void {
        try {
            getModule().postprocess_setOutputViewport(x, y, w, h);
        } catch (e) {
            handleWasmError(e, 'PostProcess.setOutputViewport');
        }
    }

    // -- per-camera / screen orchestration (state + commands) ----------------

    _applyForCamera(camera: Entity, origin?: Readonly<Vec3>): void {
        const stack = this.state.cameraBindings.activeStack(camera);
        if (!stack || stack.isDestroyed || (stack.enabledPassCount === 0 && stack.displayLut.amount === 0)) {
            this.setBypass(true);
            return;
        }

        if (!this.isInitialized()) {
            this.init(1, 1);
        }

        this.setBypass(false);
        pushStack(stack, this.engineStack_ !== stack, this.allowQualityPass_, this.fusePasses_ ? this.fusion_ : null, this.qualityPush_, origin, this.requestFrame_);
        this.engineStack_ = stack;
    }

    _resetAfterCamera(): void {
        try {
            getModule().postprocess_clearPasses();
            getModule().postprocess_setBypass(true);
            this.engineStack_ = null;
        } catch (e) {
            handleWasmError(e, 'PostProcess._resetAfterCamera');
        }
    }

    _beginScreenCapture(): void {
        try {
            getModule().postprocess_beginScreenCapture();
        } catch (e) {
            handleWasmError(e, 'PostProcess._beginScreenCapture');
        }
    }

    _endScreenCapture(): void {
        try {
            getModule().postprocess_endScreenCapture();
        } catch (e) {
            handleWasmError(e, 'PostProcess._endScreenCapture');
        }
    }

    /** @internal Keep screen-space filters at output resolution when the camera scales. */
    _canAppendScreenStack(camera: Entity, scaled = false): boolean {
        const scene = this.state.cameraBindings.activeStack(camera);
        const screen = this.state.screenStack;
        return !!scene && !scene.isDestroyed && scene.displayLut.amount === 0
            && scene.passes.some(p => p.enabled && this.allowQualityPass_(p.name) && shaderDeclaresUniform(p.shader, 'u_skyLayers'))
            && !scene.passes.some(p => p.name.startsWith('screen:'))
            && !!screen && !screen.isDestroyed && screen.passes.every(p => !p.enabled
                || (!p.native && !p.compute && !p.continuesEffect && p.scale === 1 && !p.textureUniforms.size
                    && (!scaled || canGradeBeforeUpscale(p))
                    && shaderDeclaresUniform(p.shader, 'u_skyGeometryOnly') && shaderDeclaresUniform(p.shader, 'u_skySource')));
    }

    /** @internal The camera may already have a grade with the same name. */
    _appendScreenStack(): void {
        const m = getModule();
        for (const pass of this.state.screenStack?.passes ?? []) {
            if (!pass.enabled || !this.allowQualityPass_(pass.name)) continue;
            pushPass(m, { ...pass, name: 'screen:' + pass.name }, 1, [], renderOrigin(), this.requestFrame_);
        }
    }

    _applyScreenStack(): void {
        const stack = this.state.screenStack;

        const m = getModule();
        try {
            m.postprocess_clearScreenPasses();
        } catch (e) {
            handleWasmError(e, 'PostProcess._applyScreenStack:clearScreenPasses');
            return;
        }

        if (!stack || stack.isDestroyed || stack.enabledPassCount === 0) return;
        for (const pass of stack.passes) {
            if (!pass.enabled || !this.allowQualityPass_(pass.name)) continue;
            try {
                m.postprocess_addScreenPass(pass.name, pass.shader);
            } catch (e) {
                handleWasmError(e, `PostProcess._applyScreenStack:addScreenPass("${pass.name}")`);
                continue;
            }

            for (const [name, value] of passFloats(pass)) {
                try {
                    m.postprocess_setScreenUniformFloat(pass.name, name, value);
                } catch (e) {
                    handleWasmError(e, `PostProcess._applyScreenStack:setScreenUniform("${pass.name}", "${name}")`);
                }
            }

            for (const [name, value] of pass.vec4Uniforms) {
                try {
                    m.postprocess_setScreenUniformVec4(pass.name, name, value.x, value.y, value.z, value.w);
                } catch (e) {
                    handleWasmError(e, `PostProcess._applyScreenStack:setScreenUniformVec4("${pass.name}", "${name}")`);
                }
            }
        }
    }

    _executeScreenPasses(): void {
        try {
            getModule().postprocess_executeScreenPasses();
        } catch (e) {
            handleWasmError(e, 'PostProcess._executeScreenPasses');
        }
    }
}

/**
 * Per-App post-process resource. Published + injected into the render pipeline
 * by `PostProcessPlugin`; read as `app.getResource(PostProcess)`.
 */
export const PostProcess = defineResource<PostProcessAPI>(null!, 'PostProcess');
