// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    material.ts
 * @brief   Material and Shader API for custom rendering
 * @details Provides shader creation and material management for custom visual effects.
 */

import type { EngineApi } from '../ecs/bridge/engineApi';
import { WasmBridge } from '../wasm/WasmBridge';
import { requireResourceManager } from '../wasm/resourceManager';
import { aimPreview, drawPreview, previewCore, type PreviewOrbit } from './assetPreview';
import { isRgbaImageSize } from './readback';
import type { Vec2, Vec3, Vec4 } from '../types';
import { BlendMode } from './blend';
import { reflectEsshader, type ShaderParam } from './shaderReflect';
import { readMaterialProperty } from './materialProperty';
import type { AssetLease } from '../asset/AssetLease';
import { disposeAll } from '../util/disposeAll';

export type { Vec2, Vec3, Vec4 } from '../types';

// =============================================================================
// Types
// =============================================================================

export type ShaderHandle = number;
export type MaterialHandle = number;

export interface TextureRef {
    __textureRef: true;
    /** ResourceManager texture handle, resolved to a device texture at draw time. */
    textureId: number;
    slot?: number;
}

export type UniformValue = number | Vec2 | Vec3 | Vec4 | number[] | TextureRef;

export function isTextureRef(v: UniformValue): v is TextureRef {
    return typeof v === 'object' && v !== null && '__textureRef' in v;
}

/**
 * Decompose a non-texture uniform value into an arity (1–4) and packed
 * float values. Shared by the material-registration serializer (in this
 * file) and the per-draw uniform path in draw.ts, which previously had
 * their own parallel branches that drifted in subtle ways.
 *
 * Each serializer adds its own texture tag. Both use arities 1 to 4 for
 * numeric values, with unused components padded to zero.
 */
type PackedFloats = readonly [1 | 2 | 3 | 4, number, number, number, number];
// Textures store their id, slot and whether that slot was explicit after the texture tag.
type PackedUniform = PackedFloats | readonly [0, number, number, number, 0];

function packUniformFloatsIfChanged(value: Exclude<UniformValue, TextureRef>, previous?: readonly number[]): PackedFloats | undefined {
    let arity: PackedFloats[0];
    let x: number;
    let y = 0, z = 0, w = 0;
    if (typeof value === 'number') {
        arity = 1;
        x = value;
    } else if (Array.isArray(value)) {
        arity = Math.max(1, Math.min(value.length, 4)) as PackedFloats[0];
        x = value[0] ?? 0;
        y = value[1] ?? 0;
        z = value[2] ?? 0;
        w = value[3] ?? 0;
    } else {
        x = value.x;
        y = value.y;
        if ('w' in value) { arity = 4; z = value.z; w = value.w; }
        else if ('z' in value) { arity = 3; z = value.z; }
        else { arity = 2; }
    }
    if (matchesSent(previous, arity, x, y, z, w)) return;
    return [arity, x, y, z, w];
}

export function packUniformFloats(value: Exclude<UniformValue, TextureRef>): PackedFloats {
    return packUniformFloatsIfChanged(value)!;
}

/** Triangle culling mode; mirrors the engine's CullMode. */
export enum CullMode {
    None = 0,
    Back = 1,
    Front = 2,
}

export interface MaterialOptions {
    shader: ShaderHandle;
    uniforms?: Record<string, UniformValue>;
    blendMode?: BlendMode;
    depthTest?: boolean;
    depthWrite?: boolean;
    cull?: CullMode;
    /** Depth-buffer units toward the eye — the only way to say which of two
     *  COPLANAR surfaces wins (a decal on a wall). 0 leaves it where it is. */
    depthBias?: number;
    /** Enabled static switches (#pragma switch) for the record; the shader permutation is
     *  chosen at compile time (see Material.compileShader). Stored for inspection/serialization. */
    switches?: Record<string, boolean>;
}

/** The `version` a `.esmaterial` this build writes carries, named the way its
 *  sibling formats name theirs. */
export const MATERIAL_FORMAT_VERSION = '1.0';

export interface MaterialAssetData {
    version: string;
    type: 'material';
    shader: string;
    // Render state is optional so an instance can serialize only its overrides; a base
    // material writes all of them. Absent fields fall back to the engine defaults on load.
    blendMode?: number;
    depthTest?: boolean;
    depthWrite?: boolean;
    cull?: number;
    depthBias?: number;
    /**
     * Parent material asset ref — present on a material instance.
     * The shader and any non-overridden render state are inherited from the parent; `shader`
     * is then ignored and `properties` carries only the overridden parameters (the diff).
     */
    instanceOf?: string;
    /** Enabled static switches (#pragma switch) — selects the shader permutation at load. */
    switches?: Record<string, boolean>;
    /** A declared texture's numeric 0 selects its shader default and overrides any inherited map. */
    properties: Record<string, unknown>;
}

export interface MaterialData {
    shader: ShaderHandle;
    uniforms: Map<string, UniformValue>;
    blendMode: BlendMode;
    depthTest: boolean;
    depthWrite: boolean;
    cull: CullMode;
    /** Depth-buffer units toward the eye — the only way to say which of two
     *  COPLANAR surfaces wins (a decal on a wall). 0 leaves it where it is. */
    depthBias: number;
    /** Enabled static switches (the shader permutation was chosen for these at compile time). */
    switches: Record<string, boolean>;
    /**
     * Instance parenting: when set, this material inherits the
     * parent's shader + render state + params, and only its own diffs are stored — `uniforms`
     * holds just the overridden params, and `overrides` names the overridden render-state
     * fields. Undefined on a base material.
     */
    parent?: MaterialHandle;
    /** The permutation an instance switched to for itself; an instance otherwise draws with its parent's shader. */
    ownShader?: ShaderHandle;
    overrides: Set<string>;
    // Immediate-mode mesh uniform cache (draw.ts): the encoded uniform buffer is rebuilt
    // only when dirty_ (a uniform changed). Distinct from the batch render path's material UBO.
    dirty_: boolean;
    cachedBuffer_: Float32Array | null;
    cachedIdx_: number;
    /** Values sent to the engine as [arity, x, y, z, w], or [0, texture handle, slot, has explicit slot, 0]. */
    sent_?: Map<string, number[]>;
    /** The whole material has been defined and pushed once, so the engine holds the rest of it and one changed value may go alone. */
    pushed_?: boolean;
    /** Last change submitted for this material's resolved state. */
    revision_?: number;
    /** Temporary numeric inputs supplied by a runtime system. Never serialized or copied as authored overrides. */
    runtimeUniforms_?: Map<string, Exclude<UniformValue, TextureRef>>;
}

// =============================================================================
// Internal State
// =============================================================================

/**
 * The material entry points as a core that HAS them answers them. Named, not
 * re-declared: the signatures come from the generated engine surface, so this
 * cannot drift from the C++ (MaterialBindings.hpp) that produced it.
 */
type MaterialCore = Required<Pick<NonNullable<EngineApi>,
    'material_compileEsshader' | 'material_define' | 'material_setUniform'
    | 'material_setTexture' | 'material_undefine'>>;

/** Guarded view of the core: after a wasm abort a call throws instead of reaching
 *  a dead module; a native host's bindings never abort. */
class MaterialBridge extends WasmBridge<NonNullable<EngineApi>> {
    protected readonly label = 'material';
}

const bridge = new MaterialBridge();
let module: MaterialCore | null = null;
let nextMaterialId = 1;
let nextMaterialRevision = 1;
let declarationsRevision = 0;
const DECLARATION_QUERY_LIMIT = 64;
let declarationQueryRevision = -1;
const declarationQueries = new Map<string, MaterialHandle[]>();
/** readsScreenColor's answer, and the materials and declarations it was worked out for. */
const screenReaders = { answer: false, revision: -1, count: -1, next: -1 };
const materials = new Map<MaterialHandle, MaterialData>();
/** Render state actually sent to the connected core, including inherited values. */
const sentDefinitions = new WeakMap<MaterialData, { shader: ShaderHandle; blend: BlendMode; flags: number; depthBias: number }>();
/** Switch edits explicitly staged for later compilation. */
const stagedSwitches = new WeakMap<MaterialData, Map<string, boolean>>();

/** @internal Changes when a live material's shader declarations or the connected core can change. */
export function materialDeclarationsRevision(): number {
    return declarationsRevision;
}

/** @internal A reader that derives render data can keep this value beside its result. */
export function materialRevision(material: MaterialHandle): number {
    return materials.get(material)?.revision_ ?? 0;
}

/** @internal Advances when the SDK submits a material change to the renderer. */
export function submittedMaterialsRevision(): number {
    return nextMaterialRevision;
}

/** @internal Remove only the named local uniforms, restoring inherited values or shader defaults. */
export function clearMaterialUniforms(material: MaterialHandle, names: readonly string[]): void {
    const data = materials.get(material);
    if (!data || !names.some(name => data.uniforms.has(name))) return;
    const previous = new Map<MaterialHandle, ResolvedMaterial>();
    walkResolvedMaterials(material, (handle, state) => previous.set(handle, state));
    for (const name of names) data.uniforms.delete(name);
    const releasePrevious = replaceTextureOwnership(material, data.uniforms);
    try { flushMaterial(material, previous); }
    finally { releasePrevious(); }
}

/** @internal Mask the authored parameter temporarily. Undefined reveals it or the shader default again. */
export function setRuntimeMaterialUniform(material: MaterialHandle, name: string, value: Exclude<UniformValue, TextureRef> | undefined): void {
    const data = materials.get(material);
    if (!data) return;
    if (Object.is(data.runtimeUniforms_?.get(name), value)) {
        if (value !== undefined && module && !data.pushed_) flushMaterial(material);
        return;
    }
    if (value === undefined) {
        const previous = new Map<MaterialHandle, ResolvedMaterial>();
        walkResolvedMaterials(material, (handle, state) => previous.set(handle, state));
        data.runtimeUniforms_?.delete(name);
        if (data.runtimeUniforms_?.size === 0) data.runtimeUniforms_ = undefined;
        flushMaterial(material, previous);
        return;
    }
    (data.runtimeUniforms_ ??= new Map()).set(name, value);
    if (module && data.pushed_) {
        const packed = packUniformFloatsIfChanged(value, data.sent_?.get(name));
        if (packed) pushChanged(material, data, name, packed);
    } else {
        flushMaterial(material);
    }
}

type TextureLease = AssetLease<{ handle: number }>;
const ownedTextures = new Map<MaterialHandle, Map<string, TextureLease>>();
const ownedPrograms = new Map<MaterialHandle, AssetLease>();
const releaseReceipts = (leases: Iterable<AssetLease>): void => disposeAll([...new Set(leases)], lease => lease.release());
function replaceTextureOwnership(handle: MaterialHandle, uniforms: ReadonlyMap<string, UniformValue>, incoming?: ReadonlyMap<string, TextureLease>): () => void {
    const old = ownedTextures.get(handle) ?? new Map<string, TextureLease>();
    const next = new Map(incoming ?? old);
    for (const [name, lease] of next) {
        const value = uniforms.get(name);
        if (!value || !isTextureRef(value) || value.textureId !== lease.value.handle) next.delete(name);
    }
    if (next.size) ownedTextures.set(handle, next); else ownedTextures.delete(handle);
    const keep = new Set(next.values());
    const outgoing = [...old.values(), ...(incoming?.values() ?? [])].filter(lease => !keep.has(lease));
    return () => releaseReceipts(outgoing);
}

/** An incremental write updates just one binding. Keep its receipt if that binding still uses it. */
function detachTextureReceipt(handle: MaterialHandle, name: string, value: TextureRef): TextureLease | undefined {
    const held = ownedTextures.get(handle);
    const receipt = held?.get(name);
    if (!held || !receipt || receipt.value.handle === value.textureId) return;
    held.delete(name);
    if (!held.size) ownedTextures.delete(handle);
    // applyState accepts the same receipt for more than one binding.
    for (const other of held.values()) if (other === receipt) return;
    return receipt;
}
// Reverse index parent -> instances, so editing a base material re-flushes its instances.
const childrenOf = new Map<MaterialHandle, Set<MaterialHandle>>();
// What each compiled shader DECLARES, by handle. Recorded where the source enters the
// engine (compileShader), so every route to a shader — a `.esmaterial`'s file, a built-in
// template, a compiled material graph, a post-process effect — is covered by one door.
// A shader built from raw GLSL (createShader) declares nothing and gets no entry: no
// vocabulary, no verdict.
const declaredParams = new Map<ShaderHandle, Map<string, ShaderParam['type']>>();
/** The features used to compile a program, plus its variant compiler when the source is owned by an asset. */
interface ShaderProgram {
    features: readonly string[];
    origin?: { declared: ReadonlySet<string>; compile(features: string[]): ShaderHandle };
}
const shaderPrograms = new Map<ShaderHandle, ShaderProgram>();
// One complaint per (shader, param). A uniform driven from a system is written every
// frame, and a warning that repeats 60 times a second is a log nobody can read.
const warnedParams = new Set<string>();

/** What gives a source its WGSL twin before the engine compiles it; installed by esengine/wgsl on a host that draws through WebGPU. */
let wgslTwinSource: ((source: string) => string) | null = null;

/** @internal Installed by esengine/wgsl — not part of the public API. Null removes it. */
export function installWgslTwinSource(fn: ((source: string) => string) | null): void {
    wgslTwinSource = fn;
}

// =============================================================================
// Initialization
// =============================================================================

/**
 * @internal Wired by the engine plugins — not part of the public API.
 * Takes whichever core is present (see ecs/engineApi.ts). A core that compiles
 * materials out answers none of these entry points; the caller checks that before
 * connecting, which is what makes the narrowing here sound.
 */
export function initMaterialAPI(engine: NonNullable<EngineApi>): void {
    const prior = module;
    bridge.connect(engine);
    module = bridge.module as MaterialCore;
    if (prior !== module) {
        declarationsRevision++;
        for (const data of materials.values()) {
            data.sent_?.clear();
            sentDefinitions.delete(data);
            data.pushed_ = false;
        }
    }
}

export function shutdownMaterialAPI(): void {
    const textures = [...ownedTextures.values()].flatMap(held => [...held.values()]);
    const programs = [...ownedPrograms.values()];
    ownedTextures.clear();
    ownedPrograms.clear();
    try { releaseReceipts([...textures, ...programs]); }
    finally {
        materials.clear(); childrenOf.clear(); declaredParams.clear(); shaderPrograms.clear(); warnedParams.clear();
        declarationQueries.clear();
        declarationsRevision++;
        nextMaterialId = 1; bridge.disconnect(); module = null;
    }
}

/** Whether a compiled shader exposes a parameter to the renderer. @internal */
export function shaderDeclaresUniform(shader: ShaderHandle, name: string): boolean {
    return declaredParams.get(shader)?.has(name) === true;
}

/** Whether a runtime parameter can be bound on this material. @internal */
export function materialDeclaresUniform(material: MaterialHandle, name: string): boolean {
    const shader = shaderOf(material);
    return shader !== undefined && shaderDeclaresUniform(shader, name);
}

/** The closest material that supplies the effective program. */
function shaderOwnerOf(handle: MaterialHandle): MaterialHandle | undefined {
    let data = materials.get(handle);
    if (!data) return;
    // There are at most this many distinct handles in a valid chain.
    for (let remaining = materials.size; remaining > 0 && data.ownShader === undefined && data.parent !== undefined; remaining--) {
        const parent = materials.get(data.parent);
        if (!parent) break;
        handle = data.parent;
        data = parent;
    }
    return handle;
}

function shaderOf(handle: MaterialHandle): ShaderHandle | undefined {
    const owner = shaderOwnerOf(handle);
    const data = owner === undefined ? undefined : materials.get(owner);
    return data?.ownShader ?? data?.shader;
}

/**
 * Say so when a param name is not one the shader declares.
 *
 * The engine drops an unknown param without a word — MaterialStore keys the std140 layout
 * by the reflected name, so a value under any other name has nowhere to land. That makes a
 * typo the most expensive kind of mistake here: the call succeeds, the value is stored, and
 * the effect never happens. `Material.setUniform(m, 'u_amount', x)` against a shader whose
 * slider is `u_progress` reads as a broken shader, and spelling is the last thing anyone
 * checks. Naming what the shader DOES declare turns that into a one-line fix.
 */
function warnUndeclared(shader: ShaderHandle | undefined, name: string): void {
    const declared = shader !== undefined ? declaredParams.get(shader) : undefined;
    if (!declared || declared.has(name)) return;
    const key = `${shader}:${name}`;
    if (warnedParams.has(key)) return;
    warnedParams.add(key);
    const known = [...declared.keys()].join(', ') || '(none)';
    console.warn(`[material] "${name}" is not a parameter of this shader — the value is ignored. It declares: ${known}`);
}

// Pack the render-state flags the engine store expects: depthTest (bit 0), depthWrite
// (bit 1), CullMode (bits 2-3).
function materialFlags(depthTest: boolean, depthWrite: boolean, cull: CullMode): number {
    return (depthTest ? 0x1 : 0) | (depthWrite ? 0x2 : 0) | ((cull & 0x3) << 2);
}

function registerChild(parent: MaterialHandle, child: MaterialHandle): void {
    let set = childrenOf.get(parent);
    if (!set) { set = new Set(); childrenOf.set(parent, set); }
    set.add(child);
}

function unregisterChild(parent: MaterialHandle, child: MaterialHandle): void {
    childrenOf.get(parent)?.delete(child);
}

// Push one param value into the engine material store: texture refs bind to a sampler unit,
// scalar/vector values pack into the std140 MaterialConstants UBO (both by the offset/unit the
// shader's #pragma param reflection assigns). A no-op engine-side for unknown params.
function packUniform(value: UniformValue): PackedUniform {
    return isTextureRef(value)
        ? [0, value.textureId, value.slot ?? 0, value.slot === undefined ? 0 : 1, 0]
        : packUniformFloats(value);
}

function matchesSent(previous: readonly number[] | undefined, arity: number, x: number, y: number, z: number, w: number): boolean {
    return previous?.[0] === arity && Object.is(previous[1], x) && Object.is(previous[2], y)
        && Object.is(previous[3], z) && Object.is(previous[4], w);
}

function pushUniform(handle: MaterialHandle, data: MaterialData, name: string, packed: PackedUniform, skipUnchanged: boolean): void {
    if (!module) return;
    const arity = packed[0], x = packed[1], y = packed[2], z = packed[3], w = packed[4];
    const previous = data.sent_?.get(name);
    if (arity === 0) {
        if (!skipUnchanged || previous?.[0] !== 0 || previous[1] !== x) {
            module.material_setTexture(handle, name, x);
            data.revision_ = nextMaterialRevision++;
        }
    } else {
        if (skipUnchanged && matchesSent(previous, arity, x, y, z, w)) return;
        module.material_setUniform(handle, name, arity, x, y, z, w);
        data.revision_ = nextMaterialRevision++;
    }
    if (previous) {
        previous[0] = arity; previous[1] = x; previous[2] = y; previous[3] = z; previous[4] = w;
    } else {
        (data.sent_ ??= new Map()).set(name, [arity, x, y, z, w]);
    }
}

/** Share one packed snapshot down the branches that inherit the parameter. */
function pushChanged(handle: MaterialHandle, data: MaterialData, name: string, packed: PackedUniform): void {
    pushUniform(handle, data, name, packed, packed[0] === 0);
    data.dirty_ = true;
    const kids = childrenOf.get(handle);
    if (!kids) return;
    for (const child of kids) {
        const childData = materials.get(child);
        if (childData && !childData.uniforms.has(name) && !childData.runtimeUniforms_?.has(name)) pushChanged(child, childData, name, packed);
    }
}

interface ResolvedMaterial {
    shader: ShaderHandle;
    blendMode: BlendMode;
    depthTest: boolean;
    depthWrite: boolean;
    cull: CullMode;
    depthBias: number;
    uniforms: Map<string, UniformValue>;
}
const NO_UNIFORMS = new Map<string, UniformValue>();

// Flatten an instance chain to its effective material: the parent's values with this
// material's overrides applied (uniforms by key, render state by `overrides`). Defensive
// against a missing parent (e.g. a released base) — falls back to the material's own values.
function resolveMaterial(handle: MaterialHandle, includeUniforms = true, includeRuntime = true): ResolvedMaterial | null {
    const data = materials.get(handle);
    if (!data) return null;
    const parent = data.parent !== undefined ? resolveMaterial(data.parent, includeUniforms, includeRuntime) : null;
    return resolveLocalMaterial(data, parent, includeUniforms, false, includeRuntime);
}

function resolveLocalMaterial(data: MaterialData, parent: ResolvedMaterial | null, includeUniforms: boolean,
    sharedParent = false, includeRuntime = true): ResolvedMaterial {
    const runtime = includeRuntime ? data.runtimeUniforms_ : undefined;
    let uniforms = includeUniforms ? parent?.uniforms ?? new Map<string, UniformValue>() : NO_UNIFORMS;
    if (includeUniforms && (data.uniforms.size || runtime?.size)) {
        if (sharedParent) uniforms = new Map(uniforms);
        for (const [name, value] of data.uniforms) uniforms.set(name, value);
        for (const [name, value] of runtime ?? []) uniforms.set(name, value);
    }
    if (!parent) {
        return {
            shader: data.ownShader ?? data.shader, blendMode: data.blendMode, depthTest: data.depthTest,
            depthWrite: data.depthWrite, cull: data.cull, depthBias: data.depthBias,
            uniforms,
        };
    }
    return {
        shader: data.ownShader ?? parent.shader,  // instances inherit the shader unless they switched permutation
        blendMode: data.overrides.has('blendMode') ? data.blendMode : parent.blendMode,
        depthTest: data.overrides.has('depthTest') ? data.depthTest : parent.depthTest,
        depthWrite: data.overrides.has('depthWrite') ? data.depthWrite : parent.depthWrite,
        cull: data.overrides.has('cull') ? data.cull : parent.cull,
        depthBias: data.overrides.has('depthBias') ? data.depthBias : parent.depthBias,
        uniforms,
    };
}

// Resolve the root once. A child without local uniforms can share its parent's
// snapshot, while a child with overrides must leave the sibling branches alone.
function walkResolvedMaterials(handle: MaterialHandle, visit: (handle: MaterialHandle, state: ResolvedMaterial) => void,
    resolved = resolveMaterial(handle)): void {
    if (!resolved) return;
    visit(handle, resolved);
    for (const child of childrenOf.get(handle) ?? []) {
        const data = materials.get(child);
        if (data) walkResolvedMaterials(child, visit, resolveLocalMaterial(data, resolved, true, true));
    }
}

// Push a material's flattened state to the engine, then re-flush every instance of it — so a
// base edit propagates to non-overriding children. The single push point for create + edits.
function flushMaterial(handle: MaterialHandle, previous?: ReadonlyMap<MaterialHandle, ResolvedMaterial>): void {
    walkResolvedMaterials(handle, (id, resolved) => {
        const data = materials.get(id);
        if (module && data) {
            // define preserves bindings, so a deleted value needs to return to its shader default.
            const old = previous?.get(id);
            const removed = old && [...old.uniforms.keys()].some(name => !resolved.uniforms.has(name));
            if (removed) {
                module.material_undefine(id);
                sentDefinitions.delete(data);
                data.pushed_ = false;
            }
            const { shader, blendMode, depthTest, depthWrite, cull, depthBias } = resolved;
            const sent = sentDefinitions.get(data);
            const sameShader = sent?.shader === shader;
            const flags = materialFlags(depthTest, depthWrite, cull);
            if (!sameShader || sent.blend !== blendMode || sent.flags !== flags || !Object.is(sent.depthBias, depthBias)) {
                module.material_define(id, shader, blendMode, flags, depthBias);
                sentDefinitions.set(data, { shader, blend: blendMode, flags, depthBias });
                data.revision_ = nextMaterialRevision++;
            }
            if (!sameShader) {
                data.sent_?.clear();
                data.pushed_ = false;
            }
            for (const [name, value] of resolved.uniforms) pushUniform(id, data, name, packUniform(value), true);
            data.pushed_ = true;
        }
        if (data) data.dirty_ = true;
    });
}

// Convert a .esmaterial `properties` map (JSON numbers / colors / vectors) into typed
// UniformValues. Keyed by the value's shape: {r,g,b,a} -> color vec4, {x,y,z,w}/{x,y,z}/{x,y}.
function parseAssetProperties(properties: Record<string, unknown>, shader: ShaderHandle | undefined): Record<string, UniformValue> {
    const uniforms: Record<string, UniformValue> = {};
    const params = shader === undefined ? undefined : declaredParams.get(shader);
    for (const [key, value] of Object.entries(properties)) {
        const uniform = readMaterialProperty(value, params?.get(key));
        if (uniform !== undefined && typeof uniform !== 'string') {
            uniforms[key] = uniform === 0 && params?.get(key) === 'texture' ? Material.tex(0) : uniform;
        }
    }
    return uniforms;
}

// =============================================================================
// Shader API
// =============================================================================

export const Material = {
    /**
     * Creates a shader from vertex and fragment source code.
     * @param vertexSrc GLSL vertex shader source
     * @param fragmentSrc GLSL fragment shader source
     * @returns Shader handle, or 0 on failure
     */
    createShader(vertexSrc: string, fragmentSrc: string): ShaderHandle {
        return requireResourceManager().createShader(vertexSrc, fragmentSrc);
    },

    /**
     * Releases a shader.
     * @param shader Shader handle to release
     */
    releaseShader(shader: ShaderHandle): void {
        if (shader > 0) {
            if (declaredParams.delete(shader)) declarationsRevision++;
            shaderPrograms.delete(shader);
            requireResourceManager().releaseShader(shader);
        }
    },

    /**
     * Creates a material with a shader and optional settings.
     * @param options Material creation options
     * @returns Material handle
     */
    create(options: MaterialOptions): MaterialHandle {
        const handle = nextMaterialId++;
        const data: MaterialData = {
            shader: options.shader,
            uniforms: new Map(),
            blendMode: options.blendMode ?? BlendMode.Normal,
            depthTest: options.depthTest ?? false,
            depthWrite: options.depthWrite ?? true,
            cull: options.cull ?? CullMode.None,
            depthBias: options.depthBias ?? 0,
            switches: options.switches ? { ...options.switches } : {},
            overrides: new Set(),
            dirty_: true,
            cachedBuffer_: null,
            cachedIdx_: 0,
        };

        if (options.uniforms) {
            for (const [key, value] of Object.entries(options.uniforms)) {
                warnUndeclared(options.shader, key);
                data.uniforms.set(key, value);
            }
        }

        materials.set(handle, data);
        declarationsRevision++;
        flushMaterial(handle);
        return handle;
    },

    /**
     * Compiles a `.esshader` material shader through the engine's ShaderParser, which
     * generates the std140 MaterialConstants block from its `#pragma param` declarations and
     * registers the param layout. Use this (not createShader) for materials whose parameters
     * should reach the GPU. Returns a shader handle, or 0 on failure.
     */
    compileShader(esshaderSource: string, features: string[] = []): ShaderHandle {
        // Where the device draws through WebGPU, a source written only in GLSL is given its WGSL here (esengine/wgsl), so every route
        // to a shader reaches the engine with the twin that device needs.
        const source = wgslTwinSource ? wgslTwinSource(esshaderSource) : esshaderSource;
        const handle = module?.material_compileEsshader(source, features.join(',')) ?? 0;
        // The same `#pragma param` lines the engine reflected into the layout, kept on this
        // side so a write to a name that is not among them can be reported (warnUndeclared).
        if (handle > 0) {
            declaredParams.set(handle, new Map(reflectEsshader(esshaderSource).params.map(p => [p.name, p.type])));
            shaderPrograms.set(handle, { features: features.slice() });
            declarationsRevision++;
        }
        return handle;
    },

    /**
     * Every live material whose shader declares `param`: what a value that belongs to the whole scene (the weather's wind) is written to, without
     * asking each sprite which material it wears.
     */
    /**
     * Whether a live material's shader reads the picture behind it (`u_screenColor`): the copy it reads is only taken in a frame drawn
     * through the chain. Worked out again only when materials come or go or a shader is declared.
     */
    readsScreenColor(): boolean {
        if (screenReaders.revision !== declarationsRevision || screenReaders.count !== materials.size || screenReaders.next !== nextMaterialId) {
            screenReaders.answer = false;
            for (const handle of materials.keys()) {
                if (materialDeclaresUniform(handle, 'u_screenColor')) { screenReaders.answer = true; break; }
            }
            screenReaders.revision = declarationsRevision;
            screenReaders.count = materials.size;
            screenReaders.next = nextMaterialId;
        }
        return screenReaders.answer;
    },

    materialsDeclaring(param: string): MaterialHandle[] {
        if (declarationQueryRevision !== declarationsRevision) {
            declarationQueries.clear();
            declarationQueryRevision = declarationsRevision;
        }
        const cached = declarationQueries.get(param);
        if (cached) return cached.slice();
        const found: MaterialHandle[] = [];
        for (const handle of materials.keys()) {
            if (materialDeclaresUniform(handle, param)) found.push(handle);
        }
        // Keep dynamic query names from growing the cache without bound. Returned arrays remain caller-owned.
        if (declarationQueries.size < DECLARATION_QUERY_LIMIT) declarationQueries.set(param, found);
        return found.slice();
    },

    /**
     * Record what a compiled permutation was made from: the source's switches and how to compile it under others. The asset loader says so for
     * every shader it compiles, which is what lets `recompile` answer for a material that only holds the handle.
     */
    noteProgram(shader: ShaderHandle, features: readonly string[], esshaderSource: string, compile: (features: string[]) => ShaderHandle): void {
        const declared = new Set<string>();
        for (const m of esshaderSource.matchAll(/^[ \t]*#pragma[ \t]+switch[ \t]+(\w+)/gm)) declared.add(m[1]!);
        shaderPrograms.set(shader, { features: features.slice(), origin: { declared, compile } });
    },

    /**
     * Apply changes to declared switches while retaining the shader's active features and the material's parameters and textures.
     * An instance switches for itself and leaves its parent as it is. Answers whether the shader changed.
     * If compilation fails, the previous shader and switch values stay in place.
     */
    recompile(material: MaterialHandle, changes: Record<string, boolean>): boolean {
        const data = materials.get(material);
        const owner = shaderOwnerOf(material);
        const source = owner === undefined ? undefined : materials.get(owner);
        const current = source?.ownShader ?? source?.shader;
        const program = current !== undefined ? shaderPrograms.get(current) : undefined;
        if (!data || !program?.origin) return false;
        const { origin } = program;
        const on = new Set(program.features);
        for (const [name, value] of Object.entries(changes)) {
            if (!origin.declared.has(name)) continue;
            if (value) on.add(name); else on.delete(name);
        }
        const features = [...on].sort();
        const next = origin.compile(features);
        if (next <= 0) return false;
        if (next !== current && owner !== undefined && owner !== material) {
            const program = ownedPrograms.get(owner);
            if (program) {
                const held = program.retain();
                if (!held) return false;
                ownedPrograms.set(material, held);
            }
        }
        Object.assign(data.switches, changes);
        const staged = stagedSwitches.get(data);
        for (const name of Object.keys(changes)) if (origin.declared.has(name)) staged?.delete(name);
        if (next === current) return false;
        if (data.parent === undefined) data.shader = next; else data.ownShader = next;
        declarationsRevision++;
        flushMaterial(material);
        return true;
    },

    /** Gets an enabled static switch (false when unset). */
    getSwitch(material: MaterialHandle, name: string): boolean {
        return materials.get(material)?.switches[name] ?? false;
    },

    /** Sets a static switch on the record. The shader permutation is chosen at compile time,
     *  so a change takes effect when the material's shader is next (re)compiled — callers that
     *  need it live recompile the shader with the new switch set. */
    setSwitch(material: MaterialHandle, name: string, on: boolean): void {
        const data = materials.get(material);
        if (!data) return;
        data.switches[name] = on;
        let staged = stagedSwitches.get(data);
        if (!staged) stagedSwitches.set(data, staged = new Map());
        staged.set(name, on);
    },

    /**
     * Gets material data by handle.
     * @param material Material handle
     * @returns Material data or undefined
     */
    get(material: MaterialHandle): MaterialData | undefined {
        return materials.get(material);
    },

    /** Effective shader/render state without allocating or cloning uniform maps. */
    getRenderState(material: MaterialHandle): Omit<ResolvedMaterial, 'uniforms'> | null {
        const resolved = resolveMaterial(material, false);
        if (!resolved) return null;
        const { uniforms: _, ...state } = resolved;
        return state;
    },

    /**
     * Replace the complete local parameter/render-state snapshot and flush once.
     * Missing fields restore base defaults or remove an instance override, so
     * future parent edits keep propagating. If supplied, the program lease is
     * transferred to the material and replaces its program in the same update.
     * When supplied, textureLeases transfers ownership of the complete edited
     * texture set. Receipts remain held until replacement, Reset or material release.
     */
    applyState(material: MaterialHandle, state: Omit<MaterialOptions, 'shader'> & { program?: { handle: ShaderHandle; lease: AssetLease } },
               textureLeases?: ReadonlyMap<string, TextureLease>): void {
        const data = materials.get(material);
        if (!data) {
            releaseReceipts([...(textureLeases?.values() ?? []), ...(state.program ? [state.program.lease] : [])]);
            return;
        }
        const previous = new Map<MaterialHandle, ResolvedMaterial>();
        walkResolvedMaterials(material, (handle, state) => previous.set(handle, state));
        const previousProgram = state.program ? ownedPrograms.get(material) : undefined;
        if (state.program) {
            if (shaderOf(material) !== state.program.handle) declarationsRevision++;
            ownedPrograms.set(material, state.program.lease);
            if (data.parent === undefined) data.shader = state.program.handle;
            else data.ownShader = state.program.handle;
        }
        data.uniforms.clear();
        for (const [name, value] of Object.entries(state.uniforms ?? {})) {
            warnUndeclared(shaderOf(material), name); data.uniforms.set(name, value);
        }
        const releasePrevious = replaceTextureOwnership(material, data.uniforms, textureLeases);
        data.blendMode = state.blendMode ?? BlendMode.Normal;
        data.depthTest = state.depthTest ?? false;
        data.depthWrite = state.depthWrite ?? true;
        data.cull = state.cull ?? CullMode.None;
        data.depthBias = Math.round(state.depthBias ?? 0);
        data.switches = { ...state.switches };
        stagedSwitches.delete(data);
        data.overrides.clear();
        if (data.parent !== undefined) {
            for (const key of ['blendMode', 'depthTest', 'depthWrite', 'cull', 'depthBias'] as const)
                if (state[key] !== undefined) data.overrides.add(key);
        }
        try { flushMaterial(material, previous); }
        finally {
            try { releasePrevious(); }
            finally { if (previousProgram !== state.program?.lease) previousProgram?.release(); }
        }
    },

    /**
     * Sets a uniform value on a material.
     * @param material Material handle
     * @param name Uniform name
     * @param value Uniform value
     */
    setUniform(material: MaterialHandle, name: string, value: UniformValue): void {
        const data = materials.get(material);
        if (data) {
            warnUndeclared(shaderOf(material), name);
            const previous = data.uniforms.get(name);
            const texture = isTextureRef(value);
            const sameKind = previous === undefined || isTextureRef(previous) === texture;
            const incremental = sameKind && data.pushed_ && module;
            // On an instance, the local uniforms map *is* the override set (presence = override).
            data.uniforms.set(name, value);
            const detached = incremental && texture ? detachTextureReceipt(material, name, value) : undefined;
            const releasePrevious = !incremental && ownedTextures.has(material)
                ? replaceTextureOwnership(material, data.uniforms) : undefined;
            try {
                if (incremental) {
                    if (data.runtimeUniforms_?.has(name)) return;
                    const sent = data.sent_?.get(name);
                    if (texture) {
                        const slot = value.slot ?? 0;
                        const explicit = value.slot === undefined ? 0 : 1;
                        if (sent?.[0] === 0 && sent[1] === value.textureId && Object.is(sent[2], slot) && sent[3] === explicit) return;
                        pushChanged(material, data, name, [0, value.textureId, slot, explicit, 0]);
                    } else {
                        const packed = packUniformFloatsIfChanged(value, sent);
                        if (packed) pushChanged(material, data, name, packed);
                    }
                } else {
                    data.dirty_ = true;
                    flushMaterial(material);
                }
            } finally {
                detached?.release();
                releasePrevious?.();
            }
        }
    },

    /**
     * Gets a uniform value from a material.
     * @param material Material handle
     * @param name Uniform name
     * @returns Uniform value or undefined
     */
    getUniform(material: MaterialHandle, name: string): UniformValue | undefined {
        // A single value only needs the nearest definition. Read the chain
        // directly so unrelated uniforms and render state need no snapshot.
        let data = materials.get(material);
        for (let remaining = materials.size; data && remaining > 0; remaining--) {
            const value = data.runtimeUniforms_?.get(name) ?? data.uniforms.get(name);
            if (value !== undefined) return value;
            data = data.parent === undefined ? undefined : materials.get(data.parent);
        }
        return undefined;
    },

    /**
     * Sets the blend mode for a material.
     * @param material Material handle
     * @param mode Blend mode
     */
    setBlendMode(material: MaterialHandle, mode: BlendMode): void {
        const data = materials.get(material);
        if (data) {
            data.blendMode = mode;
            if (data.parent !== undefined) data.overrides.add('blendMode');
            flushMaterial(material);
        }
    },

    /**
     * Gets the blend mode of a material.
     * @param material Material handle
     * @returns Blend mode
     */
    getBlendMode(material: MaterialHandle): BlendMode {
        return resolveMaterial(material, false)?.blendMode ?? BlendMode.Normal;
    },

    /**
     * Sets depth test enabled for a material.
     * @param material Material handle
     * @param enabled Whether depth test is enabled
     */
    setDepthTest(material: MaterialHandle, enabled: boolean): void {
        const data = materials.get(material);
        if (data) {
            data.depthTest = enabled;
            if (data.parent !== undefined) data.overrides.add('depthTest');
            flushMaterial(material);
        }
    },

    /** Enables/disables depth writes (default on, matching the engine's 2D state). */
    setDepthWrite(material: MaterialHandle, enabled: boolean): void {
        const data = materials.get(material);
        if (data) {
            data.depthWrite = enabled;
            if (data.parent !== undefined) data.overrides.add('depthWrite');
            flushMaterial(material);
        }
    },

    /**
     * How far toward the eye this surface is pushed, in depth-buffer units —
     * what makes a decal win against the wall it is laid on. Negative is toward
     * the eye; 0 leaves the surface where its geometry puts it.
     */
    setDepthBias(material: MaterialHandle, units: number): void {
        const data = materials.get(material);
        if (data) {
            data.depthBias = Math.round(units);
            if (data.parent !== undefined) data.overrides.add('depthBias');
            flushMaterial(material);
        }
    },

    /** Sets the triangle culling mode. */
    setCull(material: MaterialHandle, cull: CullMode): void {
        const data = materials.get(material);
        if (data) {
            data.cull = cull;
            if (data.parent !== undefined) data.overrides.add('cull');
            flushMaterial(material);
        }
    },

    /**
     * Gets the shader handle for a material.
     * @param material Material handle
     * @returns Shader handle
     */
    getShader(material: MaterialHandle): ShaderHandle {
        return shaderOf(material) ?? 0;
    },

    /**
     * Releases a material (does not release the shader).
     * @param material Material handle
     */
    release(material: MaterialHandle): void {
        const data = materials.get(material);
        if (data?.parent !== undefined) unregisterChild(data.parent, material);
        childrenOf.delete(material);  // orphaned instances fall back to their own values (resolve is defensive)
        if (materials.delete(material)) declarationsRevision++;
        const textures = ownedTextures.get(material); ownedTextures.delete(material);
        const program = ownedPrograms.get(material); ownedPrograms.delete(material);
        try {
            if (module) {
                module.material_undefine(material);
                if (data) nextMaterialRevision++;
            }
        } finally { releaseReceipts([...(textures?.values() ?? []), ...(program ? [program] : [])]); }
    },

    /**
     * Checks if a material exists.
     * @param material Material handle
     * @returns True if material exists
     */
    isValid(material: MaterialHandle): boolean {
        return materials.has(material);
    },

    /**
     * Render a material offscreen at @p w×@p h and resolve with its pixels, through the real
     * viewport path, lit by one directional light. `shape.mesh` (a loaded mesh handle) draws it on
     * that geometry, seen off-axis and framed; without, a sprite shader samples `shape.texture` on
     * a flat quad. Null if the engine isn't ready or the readback fails.
     */
    async renderPreview(material: MaterialHandle, w: number, h: number,
                        shape: { mesh?: number; texture?: number; orbit?: PreviewOrbit } = {}): Promise<ImageData | null> {
        if (!isRgbaImageSize(w, h)) return null;
        const connected = module;
        const m = previewCore(connected);
        const data = materials.get(material);
        if (!m || !data) return null;
        const held: AssetLease[] = [];
        try {
            return await drawPreview(m, () => {
                // IDs can be reused after reconnect. Check both identities at
                // submission time, once the shared readback queue reaches us.
                if (module !== connected || materials.get(material) !== data) return false;
                const seen = new Set<number>(); let handle: number | undefined = material;
                while (handle !== undefined && !seen.has(handle)) {
                    seen.add(handle);
                    const program = ownedPrograms.get(handle)?.retain();
                    if (program) held.push(program);
                    for (const lease of ownedTextures.get(handle)?.values() ?? []) {
                        const retained = lease.retain(); if (retained) held.push(retained);
                    }
                    handle = materials.get(handle)?.parent;
                }
                aimPreview(m, shape.orbit);
                return m.renderer_renderMaterialPreview(material, w, h, shape.mesh ?? 0, shape.texture ?? 0);
            });
        } finally { releaseReceipts(held); }
    },

    releaseAll(): void {
        try { disposeAll([...materials.keys()], handle => Material.release(handle)); }
        finally { materials.clear(); childrenOf.clear(); declarationQueries.clear(); }
    },

    /**
     * Creates a material from asset data. When @p parentHandle is given (the asset's
     * `instanceOf` resolved to a loaded parent), builds a Material Instance carrying only the
     * asset's overrides — `properties` and any present render-state fields. Otherwise builds a
     * base material on @p shaderHandle.
     */
    createFromAsset(data: MaterialAssetData, shaderHandle: ShaderHandle, parentHandle?: MaterialHandle): MaterialHandle {
        const parent = parentHandle !== undefined && parentHandle !== 0;
        const uniforms = parseAssetProperties(data.properties, parent ? shaderOf(parentHandle) : shaderHandle);

        if (parent) {
            const handle = this.createInstance(parentHandle);
            for (const [key, value] of Object.entries(uniforms)) this.setUniform(handle, key, value);
            // Present render-state fields are the instance's overrides (absent = inherited).
            if (data.blendMode !== undefined) this.setBlendMode(handle, data.blendMode as BlendMode);
            if (data.depthTest !== undefined) this.setDepthTest(handle, data.depthTest);
            if (data.depthWrite !== undefined) this.setDepthWrite(handle, data.depthWrite);
            if (data.cull !== undefined) this.setCull(handle, data.cull as CullMode);
            if (data.depthBias !== undefined) this.setDepthBias(handle, data.depthBias);
            return handle;
        }

        return this.create({
            shader: shaderHandle,
            uniforms,
            blendMode: (data.blendMode as BlendMode) ?? BlendMode.Normal,
            depthTest: data.depthTest ?? false,
            depthWrite: data.depthWrite ?? true,
            cull: (data.cull as CullMode) ?? CullMode.None,
            depthBias: data.depthBias ?? 0,
            switches: data.switches,
        });
    },

    /**
     * Creates a material instance: it inherits @p source's
     * shader, render state and parameters, and stores only the diffs you later set on it.
     * Editing the parent propagates to every non-overriding instance. Use this for cheap
     * variants ("the same material, but red") instead of duplicating the whole material.
     * @param source Parent material (a base material or another instance)
     * @returns New instance handle
     */
    createInstance(source: MaterialHandle): MaterialHandle {
        const sourceData = materials.get(source);
        if (!sourceData) {
            throw new Error(`Invalid source material: ${source}`);
        }

        const handle = nextMaterialId++;
        const data: MaterialData = {
            // Render-state fields are placeholders (resolve inherits from the parent unless an
            // override is set); `uniforms` holds only this instance's overrides, empty at first.
            shader: sourceData.shader,
            uniforms: new Map(),
            blendMode: sourceData.blendMode,
            depthTest: sourceData.depthTest,
            depthWrite: sourceData.depthWrite,
            cull: sourceData.cull,
            depthBias: sourceData.depthBias,
            switches: {},  // instance inherits the parent's shader permutation (switch override = follow-up)
            parent: source,
            overrides: new Set(),
            dirty_: true,
            cachedBuffer_: null,
            cachedIdx_: 0,
        };

        materials.set(handle, data);
        declarationsRevision++;
        registerChild(source, handle);
        flushMaterial(handle);
        return handle;
    },

    /**
     * Exports material to serializable asset data. An instance with a parent
     * path writes its overrides; a standalone export includes inherited state.
     * @param material Material handle
     * @param shaderPath Shader file path for asset reference
     * @returns Material asset data
     */
    toAssetData(material: MaterialHandle, shaderPath: string, parentPath?: string): MaterialAssetData | null {
        const data = materials.get(material);
        if (!data) return null;

        // An instance serializes as a diff: instanceOf + only its overridden params (the local
        // uniforms map) and overridden render-state. A base writes its full state.
        const isInstance = data.parent !== undefined && parentPath !== undefined;
        const resolved = isInstance ? null : resolveMaterial(material, true, false);

        const properties: Record<string, unknown> = {};
        for (const [key, value] of resolved?.uniforms ?? data.uniforms) {
            if (Array.isArray(value)) {
                const [arity, x, y, z, w] = packUniformFloats(value);
                switch (arity) {
                    case 1: properties[key] = x; break;
                    case 2: properties[key] = { x, y }; break;
                    case 3: properties[key] = { x, y, z }; break;
                    case 4: properties[key] = { x, y, z, w }; break;
                }
            } else {
                properties[key] = isTextureRef(value) && value.textureId === 0 ? 0 : value;
            }
        }

        if (isInstance) {
            const asset: MaterialAssetData = {
                version: MATERIAL_FORMAT_VERSION, type: 'material', shader: shaderPath, instanceOf: parentPath, properties,
            };
            if (data.overrides.has('blendMode')) asset.blendMode = data.blendMode;
            if (data.overrides.has('depthTest')) asset.depthTest = data.depthTest;
            if (data.overrides.has('depthWrite')) asset.depthWrite = data.depthWrite;
            if (data.overrides.has('cull')) asset.cull = data.cull;
            if (data.overrides.has('depthBias')) asset.depthBias = data.depthBias;
            return asset;
        }

        const renderState = resolved ?? data;
        const asset: MaterialAssetData = {
            version: MATERIAL_FORMAT_VERSION,
            type: 'material',
            shader: shaderPath,
            blendMode: renderState.blendMode,
            depthTest: renderState.depthTest,
            depthWrite: renderState.depthWrite,
            cull: renderState.cull,
            depthBias: renderState.depthBias,
            properties,
        };
        let switches = { ...data.switches };
        if (data.parent !== undefined) {
            const program = shaderPrograms.get(renderState.shader);
            if (program) {
                // The nearest compiled permutation includes features the leaf never authored.
                switches = Object.fromEntries(program.features.map(name => [name, true]));
                for (const [name, value] of stagedSwitches.get(data) ?? []) switches[name] = value;
            } else {
                const owner = shaderOwnerOf(material);
                if (owner !== undefined) switches = { ...materials.get(owner)?.switches, ...switches };
            }
        }
        if (Object.keys(switches).length > 0) asset.switches = switches;
        return asset;
    },

    /**
     * Gets all uniforms from a material.
     * @param material Material handle
     * @returns Map of uniform names to values
     */
    getUniforms(material: MaterialHandle): Map<string, UniformValue> {
        // Resolved (flattened) uniforms — an instance reports inherited + overridden params.
        return resolveMaterial(material)?.uniforms ?? new Map();
    },

    tex(textureId: number, slot?: number): TextureRef {
        return { __textureRef: true, textureId, slot };
    },
};

// =============================================================================
// Built-in Shader Sources
// =============================================================================

/**
 * Built-in ES 3.0 shader sources for SDK custom materials.
 * These use the batch renderer vertex layout (vec3 position + vec4 color + vec2 texCoord)
 * and are NOT duplicates of the .esshader files (which are ES 1.0 with different layouts).
 */
export const ShaderSources = {
    SPRITE_VERTEX: `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec4 a_color;
layout(location = 2) in vec2 a_texCoord;

uniform mat4 u_projection;
uniform mat4 u_model;

out vec4 v_color;
out vec2 v_texCoord;

void main() {
    v_color = a_color;
    v_texCoord = a_texCoord;
    gl_Position = u_projection * u_model * vec4(a_position, 1.0);
}
`,

    SPRITE_FRAGMENT: `#version 300 es
precision highp float;

in vec4 v_color;
in vec2 v_texCoord;

uniform sampler2D u_texture;

out vec4 fragColor;

void main() {
    fragColor = texture(u_texture, v_texCoord) * v_color;
}
`,

    COLOR_VERTEX: `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec4 a_color;

uniform mat4 u_projection;
uniform mat4 u_model;

out vec4 v_color;

void main() {
    v_color = a_color;
    gl_Position = u_projection * u_model * vec4(a_position, 1.0);
}
`,

    COLOR_FRAGMENT: `#version 300 es
precision highp float;

in vec4 v_color;

out vec4 fragColor;

void main() {
    fragColor = v_color;
}
`,
};
