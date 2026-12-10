// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    entityBox.ts
 * @brief   How much room an entity takes up in the world, and where.
 *
 * The box an editor outlines, hit-tests and drags is the box the renderer
 * draws, so both have to be derived from one description of it. Two of them
 * agree until a pivot or a parent scale is involved, and then a selection
 * outline sits beside the sprite it claims to be around.
 */
import type { Entity, Quat, Vec2, Vec3 } from '../types';
import type { World } from './world';
import { Transform, Parent, Sprite, MeshRenderer, ShapeRenderer, type SpriteData, type ShapeRendererData, type TransformData } from './component';
import { UINode } from '../ui/core/ui-node';
import { q } from '../math/quat';
import { v3 } from '../math/vec3';
import { worldEngineApi, type EngineApi } from './bridge/engineApi';
import { borrowedComponentReader } from './borrowedComponentReader';
import { renderWorldPosition } from '../render/renderWorldPosition';

/**
 * The three reads a box derivation needs — so an editor's read-only projection
 * of a World satisfies it without being handed the mutators.
 *
 * @experimental
 */
export type ReadableWorld = Pick<World, 'valid' | 'has' | 'get'>;

/**
 * An oriented box in world units: a centre, half-extents along its own three
 * axes, and the rotation that turns those axes into the world's.
 *
 * A sprite, a UI node and any other quad have `hd` zero — they are flat, and a
 * box given thickness they do not have is hit by a ray that passes in front.
 *
 * @experimental
 */
export interface EntityBox {
    cx: number;
    cy: number;
    cz: number;
    hw: number;
    hh: number;
    hd: number;
    rot: Quat;
    /** Unit axes of a flat draw whose rendered basis may be sheared. Use the box helpers to honor them. */
    flatAxes?: { x: Vec3; y: Vec3 };
}

/** @internal Screen out malformed bounds before outlining, framing or area selection. */
export function isUsableEntityBox(box: EntityBox): boolean {
    const { cx, cy, cz, hw, hh, hd, rot, flatAxes } = box;
    return Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)
        && hw >= 0 && hh >= 0 && hd >= 0
        && Number.isFinite(hw) && Number.isFinite(hh) && Number.isFinite(hd)
        && hasFiniteCoordinates(rot) && Number.isFinite(rot.w)
        && (!flatAxes || (hasFiniteCoordinates(flatAxes.x) && hasFiniteCoordinates(flatAxes.y)));
}

function hasFiniteCoordinates(value: Vec3): boolean {
    return Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z);
}

/** @experimental */
export interface EntityBoxOptions {
    /** The presented camera's parallax centre, relative to its render origin. */
    parallaxCenter?: Readonly<Vec2>;
    /**
     * World half-size for an entity that draws nothing of its own — a camera, a
     * light, an empty. Zero (the default) reports no box for those; an editor
     * that wants them clickable passes the size of the icon it drew.
     *
     * A function when that size is not a world size: an icon drawn at a fixed
     * number of PIXELS covers a world extent that depends on where it is, and the
     * caller is handed the entity's world position to answer for it.
     */
    iconHalf?: number | ((at: Vec3) => number);
    /**
     * The drawn extent of an entity whose size is not in a component the box reads — a skeleton, a
     * tilemap: a rectangle in the entity's own units, `x`/`y` its lower-left corner from the origin.
     * Scaled and turned by the world transform like a sprite's.
     */
    extentOf?: (entity: Entity) => { x: number; y: number; width: number; height: number } | null;
}

/** The rotation an entity is drawn with, defaulted for a partial write. */
function worldRot(t: { worldRotation: unknown }): Quat {
    const r = t.worldRotation as Partial<Quat> | undefined;
    return { x: r?.x ?? 0, y: r?.y ?? 0, z: r?.z ?? 0, w: r?.w ?? 1 };
}

/** The XY-plane turn used by the flat sprite and shape render paths. */
function flatWorldRot(t: TransformData): Quat {
    const { z, w } = worldRot(t);
    const length = Math.hypot(z, w);
    return length > 0 ? { x: 0, y: 0, z: z / length, w: w / length } : { x: 0, y: 0, z: 0, w: 1 };
}

/**
 * The world box of `entity`, or null when it has none.
 *
 * Size scaled by the WORLD scale, centred by the pivot, turned by the world
 * rotation — the three fields the renderer composes. UI nodes get null: they
 * live in the layout's own screen space and are hit-tested there.
 *
 * @experimental
 */
export function entityWorldBox(world: ReadableWorld, entity: Entity, opts?: EntityBoxOptions): EntityBox | null {
    const source = resolveEntityWorldBox(world, entity, opts);
    if (!source) return null;
    const box = translateBox(source.box, parallaxOffset(source.drawable?.parallax, opts?.parallaxCenter));
    return isUsableEntityBox(box) ? box : null;
}

/**
 * The drawn world bounds and origin translation for a selection overlay.
 * An enabled mesh takes precedence, followed by enabled flat draws and
 * the caller's fallback geometry. The translation applies to the transform
 * origin independently of the bounds' pivot or local centre.
 *
 * @experimental
 */
export function entityWorldSelectionGeometry(
    world: LayoutWorld, entity: Entity, opts?: EntityBoxOptions,
): { box: EntityBox; drawOffset?: Vec2 } | null {
    if (!world.valid(entity) || !world.has(entity, Transform) || world.has(entity, UINode)) return null;
    const renderer = world.has(entity, MeshRenderer) ? world.get(entity, MeshRenderer) : null;
    if (renderer && renderer.enabled !== false) {
        const mesh = resolveMeshWorldBox(world, entity);
        if (mesh) {
            const drawOffset = parallaxOffset(renderer.parallax, opts?.parallaxCenter);
            return selectionGeometry(mesh, drawOffset);
        }
    }
    // A selection made in the hierarchy may still ask for a transform icon.
    const source = resolveEntityWorldBox(world, entity, opts, { iconPickable: () => true });
    if (!source) return null;
    const drawOffset = parallaxOffset(source.drawable?.parallax, opts?.parallaxCenter);
    return selectionGeometry(source.box, drawOffset);
}

function selectionGeometry(box: EntityBox, drawOffset?: Vec2): { box: EntityBox; drawOffset?: Vec2 } | null {
    const translated = translateBox(box, drawOffset);
    return isUsableEntityBox(translated) ? { box: translated, drawOffset } : null;
}

/** The world translation applied to a renderable by the presented camera. @experimental */
export function parallaxOffset(factor?: Readonly<Vec2>, center?: Readonly<Vec2>): Vec2 | undefined {
    if (!factor || !center || (factor.x === 1 && factor.y === 1)) return undefined;
    return { x: center.x * (1 - factor.x), y: center.y * (1 - factor.y) };
}

/**
 * The parallax translation of the geometry used for the world selection
 * outline. Mesh geometry takes precedence, followed by sprites and shapes.
 *
 * @experimental
 */
export function entityWorldDrawOffset(world: LayoutWorld, entity: Entity, center?: Readonly<Vec2>): Vec2 | undefined {
    if (!center || (!center.x && !center.y) || !world.valid(entity)
        || !world.has(entity, Transform) || world.has(entity, UINode)) return undefined;

    const mesh = world.has(entity, MeshRenderer) ? world.get(entity, MeshRenderer) : null;
    const sprite = world.has(entity, Sprite) ? world.get(entity, Sprite) : null;
    const shape = world.has(entity, ShapeRenderer) ? world.get(entity, ShapeRenderer) : null;
    // Ordinary transforms don't need a mesh-bounds read just to report no offset.
    if (!parallaxOffset(mesh?.parallax, center) && !parallaxOffset(sprite?.parallax, center)
        && !parallaxOffset(shape?.parallax, center)) return undefined;
    return entityWorldSelectionGeometry(world, entity, { parallaxCenter: center })?.drawOffset;
}

/** @internal Apply a draw offset without changing the world-space box supplied by the caller. */
export function translateBox(box: EntityBox, offset?: Readonly<Vec2>): EntityBox {
    return offset && (offset.x !== 0 || offset.y !== 0) ? { ...box, cx: box.cx + offset.x, cy: box.cy + offset.y } : box;
}

/** @internal Resolve geometry and its draw order together, with optional renderer visibility. */
export function resolveEntityWorldBox(
    world: ReadableWorld, entity: Entity, opts?: EntityBoxOptions,
    visibility?: {
        hiddenMesh?: boolean;
        iconPickable?: (entity: Entity) => boolean;
        readTransform?: (entity: Entity) => TransformData;
        drawablesOnly?: boolean;
    },
    readSprite?: SpriteBoundsReader,
): { box: EntityBox; drawable: SpriteData | ShapeRendererData | null; sprite?: true } | null {
    if (!world.valid(entity) || !world.has(entity, Transform)) return null;
    if (world.has(entity, UINode)) return null;

    const t = visibility?.readTransform ? visibility.readTransform(entity) : world.get(entity, Transform);
    const sprite = world.has(entity, Sprite) ? world.get(entity, Sprite) : null;
    if (sprite && (!visibility || sprite.enabled !== false)) {
        const box = readSprite ? readSprite(entity, t, sprite)
            : withSpriteBounds(world, read => read(entity, t, sprite));
        if (box) return { box, drawable: sprite, sprite: true };
    }
    const shape = world.has(entity, ShapeRenderer) ? world.get(entity, ShapeRenderer) : null;
    const visibleShape = shape && (!visibility || shape.enabled !== false) ? shape : null;
    const centre = visibleShape ? renderWorldPosition(world, entity, t) : t.worldPosition;
    if (visibility?.drawablesOnly) {
        return visibleShape ? { box: shapeWorldBox(t, visibleShape, centre), drawable: visibleShape } : null;
    }
    const hiddenRenderer = visibility && (visibility.hiddenMesh || sprite?.enabled === false || shape?.enabled === false);
    const spec = hiddenRenderer && !visibility.iconPickable?.(entity) ? 0 : opts?.iconHalf ?? 0;
    const iconSize = 2 * (typeof spec === 'function' ? spec(centre) : spec);
    if (visibleShape) {
        return { box: shapeWorldBox(t, visibleShape, centre, iconSize), drawable: visibleShape };
    }
    const ext = opts?.extentOf?.(entity);
    if (ext) {
        const scaleX = t.worldScale.x, scaleY = t.worldScale.y;
        return { box: positionedBox(centre, worldRot(t), Math.max(Math.abs(ext.width * scaleX), iconSize),
            Math.max(Math.abs(ext.height * scaleY), iconSize), 0,
            (ext.x + ext.width / 2) * scaleX, (ext.y + ext.height / 2) * scaleY), drawable: null };
    }
    // An icon uses a cube so it can be clicked from every view angle.
    return iconSize === 0 ? null : { box: positionedBox(centre, worldRot(t), iconSize, iconSize, iconSize), drawable: null };
}

type SpriteBoundsReader = (entity: Entity, transform: TransformData, sprite: SpriteData) => EntityBox | null;
type UiNodeBoundsReader = (entity: Entity) => EntityBox | null;

type BoundsCopy = (registry: unknown, entity: Entity, pointer: number) => boolean;
type BoundsScratchReader = (api: EngineApi, copy: BoundsCopy, registry: unknown, entity: Entity) => Float32Array | null | undefined;

/** Borrow one lazily allocated buffer during a synchronous bounds traversal. */
function withBoundsScratch<T>(length: number, use: (read: BoundsScratchReader) => T): T {
    let owner: EngineApi | null = null;
    let pointer = 0;
    let view: Float32Array | undefined;
    const release = () => {
        if (pointer) owner?._free?.(pointer);
        pointer = 0;
        view = undefined;
    };
    const read: BoundsScratchReader = (api, copy, registry, entity) => {
        if (api !== owner) {
            release();
            owner = api;
        }
        pointer ||= api._malloc!(length * Float32Array.BYTES_PER_ELEMENT);
        if (!pointer) return undefined;
        if (!copy.call(api, registry, entity, pointer)) return null;
        const heap = api.HEAPU8!;
        const offset = heap.byteOffset + pointer;
        if (view?.buffer !== heap.buffer || view.byteOffset !== offset) view = new Float32Array(heap.buffer, offset, length);
        return view;
    };
    try {
        return use(read);
    } finally {
        release();
    }
}

/** @internal Share one lazily allocated render-matrix buffer across flat geometry. */
export function withFlatEntityBounds<T>(world: ReadableWorld, use: (sprite: SpriteBoundsReader, ui: UiNodeBoundsReader) => T): T {
    const core = world as Partial<LayoutWorld>;
    return withBoundsScratch(16, read => {
        const readMatrix = (entity: Entity): Float32Array | null | undefined => {
            if (!core.getWasmModule || !core.getCppRegistry) return undefined;
            const api = worldEngineApi(core as LayoutWorld);
            const registry = core.getCppRegistry();
            if (!api?.transform_copyFlatRenderMatrix || !api._malloc || !api._free || !api.HEAPU8 || !registry) return undefined;
            const matrix = read(api, api.transform_copyFlatRenderMatrix, registry, entity);
            if (matrix === undefined) throw new Error('Could not allocate flat transform scratch.');
            return matrix;
        };
        return use(
            (entity, transform, sprite) => spriteWorldBox(world, entity, transform, sprite, readMatrix),
            entity => core.getWasmModule && core.getCppRegistry ? uiLayoutBox(core as LayoutWorld, entity, readMatrix) : null,
        );
    });
}

/** @internal Share render-matrix scratch among sprite bounds reads. */
export function withSpriteBounds<T>(world: ReadableWorld, use: (read: SpriteBoundsReader) => T): T {
    return withFlatEntityBounds(world, read => use(read));
}

/** @internal Share render-matrix scratch among UI bounds reads. */
export function withUiNodeBounds<T>(world: LayoutWorld, use: (read: UiNodeBoundsReader) => T): T {
    return withFlatEntityBounds(world, (_sprite, read) => use(read));
}
function spriteWorldBox(
    world: ReadableWorld, entity: Entity, t: TransformData, sprite: SpriteData,
    readMatrix: (entity: Entity) => Float32Array | null | undefined,
): EntityBox | null {
    const centre = renderWorldPosition(world, entity, t);
    const parented = world.has(entity, Parent);
    if (parented) {
        const matrix = readMatrix(entity);
        if (matrix !== undefined) {
            return matrix && flatMatrixBox(matrix, t, sprite.size.x, sprite.size.y, sprite.pivot?.x, sprite.pivot?.y, centre);
        }
    }
    const w = sprite.size.x * t.worldScale.x;
    const h = sprite.size.y * t.worldScale.y;
    const rot = parented ? worldRot(t) : flatWorldRot(t);
    return positionedBox(centre, rot, w, h, 0, w * (0.5 - (sprite.pivot?.x ?? 0.5)), h * (0.5 - (sprite.pivot?.y ?? 0.5)));
}

function flatMatrixBox(m: Float32Array, t: TransformData, width: number, height: number,
                       pivotX = 0.5, pivotY = 0.5, centre?: Vec3): EntityBox {
    const x = { x: m[0], y: m[1], z: m[2] };
    const y = { x: m[4], y: m[5], z: m[6] };
    const sx = v3.len(x), sy = v3.len(y);
    const offsetX = width * (0.5 - pivotX), offsetY = height * (0.5 - pivotY);
    return { cx: (centre?.x ?? m[12]) + x.x * offsetX + y.x * offsetY,
        cy: (centre?.y ?? m[13]) + x.y * offsetX + y.y * offsetY,
        cz: (centre?.z ?? m[14]) + x.z * offsetX + y.z * offsetY,
        hw: Math.abs(width) * sx / 2, hh: Math.abs(height) * sy / 2, hd: 0,
        rot: worldRot(t), flatAxes: { x: v3.scale(x, 1 / sx), y: v3.scale(y, 1 / sy) } };
}

/** @internal Bounds of an individual shape draw, with an optional minimum size for picking. */
export function shapeWorldBox(t: TransformData, shape: ShapeRendererData, centre: Vec3, minSize = 0): EntityBox {
    return positionedBox(centre, flatWorldRot(t), Math.max(Math.abs(shape.size.x * t.worldScale.x), minSize),
        Math.max(Math.abs(shape.size.y * t.worldScale.y), minSize), 0);
}

function positionedBox(centre: Vec3, rot: Quat, w: number, h: number, d: number, centerX = 0, centerY = 0): EntityBox {
    // The centre orbits the transform position when the pivot is off-centre —
    // the position is what rotation turns around, not the middle of the sprite.
    const offset = q.rotate(rot, { x: centerX, y: centerY, z: 0 });
    return {
        cx: centre.x + offset.x,
        cy: centre.y + offset.y,
        cz: (centre.z ?? 0) + offset.z,
        hw: Math.abs(w) / 2,
        hh: Math.abs(h) / 2,
        hd: Math.abs(d) / 2,
        rot,
    };
}

/**
 * What a UI box derivation needs on top of the reads: a laid-out size lives in
 * the engine core, not in a component.
 *
 * @experimental
 */
export type LayoutWorld = ReadableWorld & Pick<World, 'getCppRegistry' | 'getWasmModule'>;

/**
 * The world box of a UI node's resolved layout — {@link entityWorldBox} for the
 * space UI lives in. Null for anything that is not a laid-out UI node.
 *
 * @experimental
 */
export function uiNodeWorldBox(world: LayoutWorld, entity: Entity): EntityBox | null {
    const box = withUiNodeBounds(world, read => read(entity));
    return box && isUsableEntityBox(box) ? box : null;
}

function uiLayoutBox(world: LayoutWorld, entity: Entity,
                     readMatrix: (entity: Entity) => Float32Array | null | undefined): EntityBox | null {
    if (!world.valid(entity) || !world.has(entity, UINode) || !world.has(entity, Transform)) return null;
    const engine = worldEngineApi(world);
    const registry = world.getCppRegistry();
    if (!registry || !engine?.uiNode_computedWidth || !engine.uiNode_computedHeight) return null;

    const width = engine.uiNode_computedWidth(registry, entity);
    const height = engine.uiNode_computedHeight(registry, entity);
    if (!(width > 0) || !(height > 0)) return null;
    const t = world.get(entity, Transform);
    const parented = world.has(entity, Parent);
    if (parented) {
        const matrix = readMatrix(entity);
        if (matrix !== undefined) return matrix && flatMatrixBox(matrix, t, width, height);
    }
    const w = Math.abs(width * t.worldScale.x), h = Math.abs(height * t.worldScale.y);
    if (!(w > 0) || !(h > 0)) return null;
    return {
        cx: t.worldPosition.x,
        cy: t.worldPosition.y,
        cz: t.worldPosition.z ?? 0,
        hw: w / 2,
        hh: h / 2,
        hd: 0,
        rot: parented ? worldRot(t) : flatWorldRot(t),
    };
}

/** What the engine answers about a mesh's extent. The z pair is optional: a core
 *  without it is reporting geometry with no thickness. */
interface LocalBounds {
    minX: number; minY: number; minZ?: number;
    maxX: number; maxY: number; maxZ?: number;
}

type MeshBoundsReader = (entity: Entity) => LocalBounds | null;

/** @internal Read current mesh geometry with one buffer per synchronous traversal. */
export function withMeshBounds<T>(world: LayoutWorld, use: (read: MeshBoundsReader) => T): T {
    return withBoundsScratch(6, read => use(entity => {
        const registry = world.getCppRegistry();
        if (!registry) return null;
        const api = worldEngineApi(world);
        if (api?.meshRenderer_copyLocalBounds && api.HEAPU8 && api._malloc && api._free) {
            const values = read(api, api.meshRenderer_copyLocalBounds, registry, entity);
            if (values === null) return null;
            if (values) return { minX: values[0], minY: values[1], minZ: values[2],
                maxX: values[3], maxY: values[4], maxZ: values[5] };
        }
        // Older Web builds and adapters may only expose the object binding.
        const web = world.getWasmModule() as {
            meshRenderer_localBounds?(registry: unknown, entity: number): LocalBounds | null;
        } | null;
        return web?.meshRenderer_localBounds?.(registry, entity) ?? null;
    }));
}

function meshLocalBounds(world: LayoutWorld, entity: Entity): LocalBounds | null {
    return withMeshBounds(world, read => read(entity));
}

/**
 * The world box of a MeshRenderer's geometry — {@link entityWorldBox} for a mesh,
 * whose extent is in its vertices rather than in a size field. The engine
 * answers: only it knows whether the live geometry is the resident one or the
 * inline payload. Null for anything else, and for a mesh that draws nothing.
 *
 * @experimental
 */
export function meshWorldBox(world: LayoutWorld, entity: Entity, parallaxCenter?: Readonly<Vec2>): EntityBox | null {
    const box = resolveMeshWorldBox(world, entity);
    if (!box) return null;
    const translated = parallaxCenter
        ? translateBox(box, parallaxOffset(world.get(entity, MeshRenderer).parallax, parallaxCenter)) : box;
    return isUsableEntityBox(translated) ? translated : null;
}

/**
 * Read several meshes' world boxes with one scratch allocation. The reader is
 * valid only within the synchronous callback and reads live geometry per call.
 * Pass an optional draw offset to position each box in the presented view.
 * @experimental
 */
export function withMeshWorldBoxes<T>(
    world: LayoutWorld, use: (read: (entity: Entity, drawOffset?: Readonly<Vec2>) => EntityBox | null) => T,
): T {
    const readTransform = borrowedComponentReader(world, Transform);
    return withMeshBounds(world, read => use((entity, drawOffset) => {
        const box = resolveMeshWorldBox(world, entity, readTransform, read);
        const translated = box && translateBox(box, drawOffset);
        return translated && isUsableEntityBox(translated) ? translated : null;
    }));
}

/** @internal Picking can supply shared readers for a single traversal. */
export function resolveMeshWorldBox(
    world: LayoutWorld, entity: Entity, readTransform?: (entity: Entity) => TransformData, readBounds?: MeshBoundsReader,
): EntityBox | null {
    if (!world.valid(entity) || !world.has(entity, MeshRenderer) || !world.has(entity, Transform)) return null;
    if (world.has(entity, UINode)) return null;
    const b = readBounds ? readBounds(entity) : meshLocalBounds(world, entity);
    if (!b) return null;

    const t = readTransform ? readTransform(entity) : world.get(entity, Transform);
    const rot = worldRot(t);
    const position = renderWorldPosition(world, entity, t);
    const minZ = b.minZ ?? 0;
    const maxZ = b.maxZ ?? 0;
    const scaleZ = t.worldScale.z ?? 1;
    // The geometry's centre is its own, not the transform's: a mesh authored
    // off-origin is drawn off-origin, and its box has to follow.
    const offset = q.rotate(rot, {
        x: ((b.minX + b.maxX) / 2) * t.worldScale.x,
        y: ((b.minY + b.maxY) / 2) * t.worldScale.y,
        z: ((minZ + maxZ) / 2) * scaleZ,
    });
    return {
        cx: position.x + offset.x,
        cy: position.y + offset.y,
        cz: (position.z ?? 0) + offset.z,
        hw: Math.abs((b.maxX - b.minX) * t.worldScale.x) / 2,
        hh: Math.abs((b.maxY - b.minY) * t.worldScale.y) / 2,
        hd: Math.abs((maxZ - minZ) * scaleZ) / 2,
        rot,
    };
}

/**
 * The box's eight corners in world units — what an outline is drawn through and
 * what a union is taken over. A flat box reports four of them twice, which is
 * what a quad's eight corners are.
 *
 * @experimental
 */
export function entityBoxCorners(b: EntityBox): Vec3[] {
    const out: Vec3[] = [];
    const count = b.hd === 0 ? 4 : 8;
    for (let i = 0; i < count; i++) {
        const x = i & 1 ? b.hw : -b.hw, y = i & 2 ? b.hh : -b.hh;
        const r = b.flatAxes ? v3.add(v3.scale(b.flatAxes.x, x), v3.scale(b.flatAxes.y, y)) : q.rotate(b.rot, {
            x, y,
            z: i & 4 ? b.hd : -b.hd,
        });
        out.push({ x: b.cx + r.x, y: b.cy + r.y, z: b.cz + r.z });
    }
    // Keep both faces in the corner order, with independently mutable points.
    if (count === 4) {
        for (let i = 0; i < count; i++) out.push({ ...out[i] });
    }
    return out;
}

/** Axis-aligned limits in world units. @experimental */
export interface EntityBoxBounds {
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
}

/** Expand an existing bound in place, or start one from a single oriented box. @experimental */
export function extendEntityBoxBounds(bounds: EntityBoxBounds | null, box: EntityBox): EntityBoxBounds {
    return extendEntityBoxBoundsInFrame(bounds, box);
}

function projectDirection(m: Float32Array, { x, y, z }: Vec3): Vec3 {
    return {
        x: m[0] * x + m[4] * y + m[8] * z,
        y: m[1] * x + m[5] * y + m[9] * z,
        z: m[2] * x + m[6] * y + m[10] * z,
    };
}

/** @internal Accumulate bounds in an optional rotated frame with the same origin. */
export function extendEntityBoxBoundsInFrame(
    bounds: EntityBoxBounds | null, box: EntityBox, frame?: Float32Array,
): EntityBoxBounds {
    // Each rotated half-axis contributes its absolute length along each world axis.
    let right = box.flatAxes ? v3.scale(box.flatAxes.x, box.hw) : q.rotate(box.rot, { x: box.hw, y: 0, z: 0 });
    let up = box.flatAxes ? v3.scale(box.flatAxes.y, box.hh) : q.rotate(box.rot, { x: 0, y: box.hh, z: 0 });
    let forward = q.rotate(box.rot, { x: 0, y: 0, z: box.hd });
    let { cx, cy, cz } = box;
    if (frame) {
        right = projectDirection(frame, right);
        up = projectDirection(frame, up);
        forward = projectDirection(frame, forward);
        ({ x: cx, y: cy, z: cz } = projectDirection(frame, { x: cx, y: cy, z: cz }));
    }
    const x = Math.abs(right.x) + Math.abs(up.x) + Math.abs(forward.x);
    const y = Math.abs(right.y) + Math.abs(up.y) + Math.abs(forward.y);
    const z = Math.abs(right.z) + Math.abs(up.z) + Math.abs(forward.z);
    const minX = cx - x, minY = cy - y, minZ = cz - z;
    const maxX = cx + x, maxY = cy + y, maxZ = cz + z;
    if (!bounds) return { minX, minY, minZ, maxX, maxY, maxZ };
    bounds.minX = Math.min(bounds.minX, minX);
    bounds.minY = Math.min(bounds.minY, minY);
    bounds.minZ = Math.min(bounds.minZ, minZ);
    bounds.maxX = Math.max(bounds.maxX, maxX);
    bounds.maxY = Math.max(bounds.maxY, maxY);
    bounds.maxZ = Math.max(bounds.maxZ, maxZ);
    return bounds;
}

/**
 * How far along @p dir a ray from @p origin travels to meet the box, or null
 * when it misses.
 *
 * The slab test in the box's own frame. Zero half-extent is a flat box rather
 * than a degenerate one: a ray parallel to it hits only from within its plane.
 *
 * @experimental
 */
export function entityBoxRayHit(b: EntityBox, origin: Vec3, dir: Vec3): number | null {
    return isUsableRay(origin, dir) ? rayBoxDistance(b, origin, dir, Infinity) : null;
}

/** @internal Validate once when testing the same ray against a scene's boxes. */
export function entityBoxRayIntersector(
    origin: Vec3, dir: Vec3, maxDistance?: number,
): ((box: EntityBox) => number | null) | null {
    const limit = maxDistance ?? Infinity;
    if (!(limit >= 0) || !isUsableRay(origin, dir)) return null;
    return box => rayBoxDistance(box, origin, dir, limit);
}

function isUsableRay(origin: Vec3, dir: Vec3): boolean {
    return (dir.x !== 0 || dir.y !== 0 || dir.z !== 0) && hasFiniteCoordinates(dir) && hasFiniteCoordinates(origin);
}

function rayBoxDistance(b: EntityBox, origin: Vec3, dir: Vec3, maxDistance: number): number | null {
    const relativeOrigin = { x: origin.x - b.cx, y: origin.y - b.cy, z: origin.z - b.cz };
    let o = relativeOrigin;
    let d = dir;
    // Only zero is parallel in an unchanged basis.
    let parallelEpsilon = 0;
    let reciprocalAxes: readonly Vec3[] | undefined;
    const { x, y, z, w } = b.rot;
    // An unrotated box already shares the world's axes, including the -q
    // identity a quaternion interpolation can produce.
    const rotated = x !== 0 || y !== 0 || z !== 0 || Math.abs(w) !== 1;
    const rotation = rotated ? b.rot : undefined;
    if (b.flatAxes) {
        const { x, y } = b.flatAxes;
        // A sheared basis needs its reciprocal axes, since a rotation inverse
        // cannot map the drawn parallelogram back to its local rectangle.
        const normal = v3.cross(x, y);
        const normalSquared = v3.dot(normal, normal);
        if (!(normalSquared > 0) || !Number.isFinite(normalSquared)) return null;
        const dualX = v3.cross(y, normal), dualY = v3.cross(normal, x);
        const normalLength = Math.sqrt(normalSquared);
        const axisX = v3.scale(dualX, 1 / normalSquared);
        const axisY = v3.scale(dualY, 1 / normalSquared);
        const axisZ = v3.scale(normal, 1 / normalLength);
        reciprocalAxes = [axisX, axisY, axisZ];
        // The reciprocal of unit sheared axes amplifies rounding by 1/sin(angle).
        parallelEpsilon = basisRoundoff(dir, normalLength);
        const toLocal = (v: Vec3) => ({ x: v3.dot(v, axisX), y: v3.dot(v, axisY), z: v3.dot(v, axisZ) });
        o = toLocal(o);
        d = toLocal(dir);
    } else if (rotation) {
        parallelEpsilon = basisRoundoff(dir);
        const inv = q.conjugate(rotation);
        o = q.rotate(inv, o);
        d = q.rotate(inv, dir);
    }
    const at = [o.x, o.y, o.z];
    const along = [d.x, d.y, d.z];
    const half = [b.hw, b.hh, b.hd];

    // The ray only extends forward. Each slab can shrink the interval, so an
    // empty interval cannot be recovered by the remaining axes.
    let enter = 0;
    let exit = maxDistance;
    for (let i = 0; i < 3; i++) {
        const direction = along[i]!;
        const position = at[i]!;
        const extent = half[i]!;
        if (!Number.isFinite(direction) || !Number.isFinite(position)
            || !Number.isFinite(extent) || extent < 0) return null;
        const speed = Math.abs(direction);
        const axis = reciprocalAxes?.[i];
        // A nearly parallel direction can still cross this slab. Check whether
        // the projection could actually have rounded this component off.
        if (speed === 0 || (speed <= parallelEpsilon && speed <= coordinateRoundoff(dir, i, axis, rotation))) {
            const excess = Math.abs(position) - extent;
            if (excess <= 0) continue;
            if (excess > coordinateRoundoff(relativeOrigin, i, axis, rotation)) return null;
            continue;
        }
        const t1 = (-extent - position) / direction;
        const t2 = (extent - position) / direction;
        enter = Math.max(enter, Math.min(t1, t2));
        exit = Math.min(exit, Math.max(t1, t2));
        if (exit < enter) return null;
    }
    return Number.isFinite(enter) ? enter : null;
}

function coordinateRoundoff(value: Vec3, index: number, axis?: Vec3, rotation?: Quat): number {
    if (axis) return projectionRoundoff(value, axis);
    return rotation ? rotationRoundoff(value, rotation, index) : 0;
}

function projectionRoundoff(point: Vec3, axis: Vec3): number {
    const x = point.x * axis.x, y = point.y * axis.y, z = point.z * axis.z;
    // The other coordinates contribute only through this slab's projection.
    return 16 * Number.EPSILON * (Math.abs(x) + Math.abs(y) + Math.abs(z));
}

function rotationRoundoff(point: Vec3, rotation: Quat, axis: number): number {
    // Bound the terms in q.rotate before cancellation, for this axis only.
    const px = Math.abs(point.x), py = Math.abs(point.y), pz = Math.abs(point.z);
    const x = Math.abs(rotation.x), y = Math.abs(rotation.y), z = Math.abs(rotation.z), w = Math.abs(rotation.w);
    const tx = 2 * (y * pz + z * py);
    const ty = 2 * (z * px + x * pz);
    const tz = 2 * (x * py + y * px);
    if (axis === 0) return 16 * Number.EPSILON * (px + w * tx + y * tz + z * ty);
    if (axis === 1) return 16 * Number.EPSILON * (py + w * ty + z * tx + x * tz);
    return 16 * Number.EPSILON * (pz + w * tz + x * ty + y * tx);
}

function basisRoundoff(value: Vec3, basisSine = 1): number {
    // Allow for rounding of the products and sums in the basis conversion,
    // in proportion to the input vector's magnitude.
    const magnitude = Math.max(Math.abs(value.x), Math.abs(value.y), Math.abs(value.z));
    return 16 * Number.EPSILON * magnitude / basisSine;
}
