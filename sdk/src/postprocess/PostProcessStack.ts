// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Entity } from '../types';
import type { ShaderHandle, Vec4 } from '../render/material';

export interface PassConfig {
    name: string;
    shader: ShaderHandle;
    enabled: boolean;
    floatUniforms: Map<string, number>;
    vec4Uniforms: Map<string, Vec4>;
    /** Effect-declared textures (LUTs, masks): sampler uniform -> SDK texture handle. */
    textureUniforms: Map<string, number>;
    /**
     * Fraction of the chain size this pass draws at. 1 is every pass that has
     * ever existed here; a fraction is for an effect whose result is smooth
     * enough to compute small and read back big (SSAO's occlusion term).
     */
    scale: number;
    minScale?: number;
    /** A later pass of a multi-pass effect: its composite reads the input the
     *  effect started from rather than the pass before it. */
    continuesEffect: boolean;
    /** Set for a compute pass: it has no `shader`, and the engine dispatches this WGSL over the picture instead. */
    compute?: ComputePassSource;
    /** Set for a pass the engine implements itself ("voxelGI"): it has no `shader`, and the engine declares its own passes. */
    native?: string;
    effect?: string;
}

/** What a compute pass runs: the WGSL, the names of its f32 params in the order its params block lists them, and its workgroup size. */
export interface ComputePassSource {
    source: string;
    params: string[];
    workgroupSize: [number, number];
}

/** Control of one installation on one camera. @internal */
export interface SceneCameraBinding {
    enabled: boolean;
    isCurrent(): boolean;
    release(): void;
}

class CameraBindings extends Map<Entity, PostProcessStack> {
    private readonly scenes_ = new Map<Entity, SceneCameraBinding>();

    constructor(private readonly requestFrame_?: () => void) { super(); }

    claim(camera: Entity, enabled: boolean): SceneCameraBinding {
        const before = this.activeStack(camera);
        const requestFrame = this.requestFrame_;
        const binding: SceneCameraBinding = {
            get enabled() { return enabled; },
            set enabled(value) {
                if (value === enabled) return;
                enabled = value;
                if (binding.isCurrent()) requestFrame?.();
            },
            isCurrent: () => this.scenes_.get(camera) === binding,
            release: () => { if (binding.isCurrent()) this.delete(camera); },
        };
        this.scenes_.set(camera, binding);
        if (this.activeStack(camera) !== before) requestFrame?.();
        return binding;
    }

    activeStack(camera: Entity): PostProcessStack | undefined {
        return this.scenes_.get(camera)?.enabled === false ? undefined : this.get(camera);
    }

    override set(camera: Entity, stack: PostProcessStack): this {
        const before = this.activeStack(camera);
        this.scenes_.delete(camera);
        super.set(camera, stack);
        if (before !== stack) this.requestFrame_?.();
        return this;
    }

    override delete(camera: Entity): boolean {
        const before = this.activeStack(camera);
        this.scenes_.delete(camera);
        const removed = super.delete(camera);
        if (before) this.requestFrame_?.();
        return removed;
    }

    override clear(): void {
        const hadBinding = this.size > 0;
        this.scenes_.clear();
        super.clear();
        if (hadBinding) this.requestFrame_?.();
    }
}

/**
 * Owns one App's post-process stacks, camera bindings, screen stack, and id
 * counter. A stack registers into the state it is created with — no global.
 * Held by {@link PostProcessAPI} (a per-App resource in B2b-3b).
 */
export class PostProcessState {
    nextStackId = 1;
    readonly stacks: Map<number, PostProcessStack> = new Map();
    readonly cameraBindings: CameraBindings;
    private screenStack_: PostProcessStack | null = null;

    constructor(private readonly requestFrame_?: () => void) {
        this.cameraBindings = new CameraBindings(requestFrame_);
    }

    get screenStack(): PostProcessStack | null { return this.screenStack_; }
    set screenStack(stack: PostProcessStack | null) {
        if (stack === this.screenStack_) return;
        this.screenStack_ = stack;
        this.requestFrame_?.();
    }

    /** A stack can be edited while it is detached or its scene is suspended. */
    requestStackFrame(stack: PostProcessStack): void {
        if (!this.requestFrame_) return;
        if (this.screenStack_ === stack) {
            this.requestFrame_();
            return;
        }
        for (const [camera, bound] of this.cameraBindings) {
            if (bound !== stack || this.cameraBindings.activeStack(camera) !== stack) continue;
            this.requestFrame_();
            return;
        }
    }

    /** Create a stack owned by (and registered in) this state. */
    createStack(): PostProcessStack {
        return new PostProcessStack(this);
    }

    reset(): void {
        for (const stack of [...this.stacks.values()]) {
            stack.destroy();
        }
        this.stacks.clear();
        this.cameraBindings.clear();
        this.screenStack = null;
        this.nextStackId = 1;
    }
}

export class PostProcessStack {
    readonly id: number;
    private readonly state_: PostProcessState;
    private passes_: PassConfig[] = [];
    private destroyed_ = false;
    private dirty_ = true;
    private displayLut_ = { texture: 0, amount: 0 };

    constructor(state: PostProcessState) {
        this.state_ = state;
        this.id = state.nextStackId++;
        state.stacks.set(this.id, this);
    }

    private changed(): void {
        this.dirty_ = true;
        this.state_.requestStackFrame(this);
    }

    addPass(name: string, shader: ShaderHandle, scale = 1, continuesEffect = false, minScale?: number): this {
        this.passes_.push({
            name,
            shader,
            enabled: true,
            floatUniforms: new Map(),
            vec4Uniforms: new Map(),
            textureUniforms: new Map(),
            scale,
            continuesEffect,
            ...(minScale !== undefined ? { minScale } : {}),
        });
        this.changed();
        return this;
    }

    /** Adds a compute pass (see {@link ComputePassSource}). A device with no compute leaves it out of the chain. */
    addComputePass(name: string, compute: ComputePassSource): this {
        this.passes_.push({
            name,
            shader: 0 as ShaderHandle,
            enabled: true,
            floatUniforms: new Map(),
            vec4Uniforms: new Map(),
            textureUniforms: new Map(),
            scale: 1,
            continuesEffect: false,
            compute,
        });
        this.changed();
        return this;
    }

    /** Adds a pass the engine implements itself, by kind. A device with no compute stage leaves it out of the chain. */
    addNativePass(name: string, kind: string): this {
        this.passes_.push({
            name,
            shader: 0 as ShaderHandle,
            enabled: true,
            floatUniforms: new Map(),
            vec4Uniforms: new Map(),
            textureUniforms: new Map(),
            scale: 1,
            continuesEffect: false,
            native: kind,
        });
        this.changed();
        return this;
    }

    removePass(name: string): this {
        const idx = this.passes_.findIndex(p => p.name === name);
        if (idx !== -1) {
            this.passes_.splice(idx, 1);
            this.changed();
        }
        return this;
    }

    clearPasses(): this {
        if (this.passes_.length > 0) {
            this.passes_.length = 0;
            this.changed();
        }
        this.setDisplayLut(0, 0);
        return this;
    }

    /**
     * A graded look for the last pass: `texture` is a 1024x32 table (a 32-slice strip, slice along x being blue) read by the picture as the
     * display shows it, after the output transform, and `amount` how far the picture moves toward its answer (0 to 1). Part of the stack, as
     * its passes are: 0 for no table clears it.
     */
    setDisplayLut(texture: number, amount: number): this {
        const wanted = texture !== 0 && amount > 0 ? { texture, amount: Math.min(amount, 1) } : { texture: 0, amount: 0 };
        if (wanted.texture !== this.displayLut_.texture || wanted.amount !== this.displayLut_.amount) {
            this.displayLut_ = wanted;
            this.changed();
        }
        return this;
    }

    get displayLut(): { readonly texture: number; readonly amount: number } {
        return this.displayLut_;
    }

    setEffect(passName: string, effect: string): this {
        const pass = this.passes_.find(p => p.name === passName);
        if (pass && pass.effect !== effect) {
            pass.effect = effect;
            this.changed();
        }
        return this;
    }

    setEnabled(name: string, enabled: boolean): this {
        const pass = this.passes_.find(p => p.name === name);
        if (pass && pass.enabled !== enabled) {
            pass.enabled = enabled;
            this.changed();
        }
        return this;
    }

    setUniform(passName: string, uniform: string, value: number): this {
        const pass = this.passes_.find(p => p.name === passName);
        if (pass) {
            if (pass.floatUniforms.get(uniform) !== value) {
                pass.floatUniforms.set(uniform, value);
                this.changed();
            }
        }
        return this;
    }

    /** Binds a texture (SDK texture handle) to a pass's sampler uniform. */
    setTexture(passName: string, uniform: string, textureHandle: number): this {
        const pass = this.passes_.find(p => p.name === passName);
        if (pass) {
            if (pass.textureUniforms.get(uniform) !== textureHandle) {
                pass.textureUniforms.set(uniform, textureHandle);
                this.changed();
            }
        }
        return this;
    }

    setUniformVec4(passName: string, uniform: string, value: Vec4): this {
        const pass = this.passes_.find(p => p.name === passName);
        if (pass) {
            const cur = pass.vec4Uniforms.get(uniform);
            if (!cur || cur.x !== value.x || cur.y !== value.y || cur.z !== value.z || cur.w !== value.w) {
                pass.vec4Uniforms.set(uniform, { ...value });
                this.changed();
            }
        }
        return this;
    }

    setAllPassesEnabled(enabled: boolean): void {
        let changed = false;
        for (const pass of this.passes_) {
            if (pass.enabled !== enabled) {
                pass.enabled = enabled;
                changed = true;
            }
        }
        if (changed) this.changed();
    }

    get passCount(): number {
        return this.passes_.length;
    }

    get enabledPassCount(): number {
        let count = 0;
        for (const pass of this.passes_) {
            if (pass.enabled) count++;
        }
        return count;
    }

    get passes(): readonly PassConfig[] {
        return this.passes_;
    }

    get isDirty(): boolean {
        return this.dirty_;
    }

    clearDirty(): void {
        this.dirty_ = false;
    }

    get isDestroyed(): boolean {
        return this.destroyed_;
    }

    destroy(): void {
        if (this.destroyed_) return;
        this.destroyed_ = true;

        for (const [camera, stack] of this.state_.cameraBindings) {
            if (stack === this) {
                this.state_.cameraBindings.delete(camera);
            }
        }

        if (this.state_.screenStack === this) this.state_.screenStack = null;
        this.state_.stacks.delete(this.id);
    }
}
