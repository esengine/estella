// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { worldUnitScale } from '../ecs/worldUnits';
import { Material } from '../render/material';
import { Renderer } from '../render/renderer';
import { DeviceSource } from '../render/deviceSource';
import { Derived, readSource, Stamp } from '../render/derivedState';
import { RenderTexture, type RenderTextureHandle } from '../render/renderTexture';
import { getResourceManager } from '../wasm/resourceManager';
import { WATER_CAUSTIC_BAKE, WATER_DENSITY } from './waterShader';
import { CAUSTIC_PROJECTION } from './causticProjection';
import { CAUSTIC_ATLAS_SIDE, CAUSTIC_SLICES, DEFAULT_CAUSTIC_STRENGTH } from '../render/waterCaustics';

export interface OpticalField {
    /** Same frame's packed normal and elevation before forward projection. */
    surfaceTexture?: number;
    texture: number;
    rect: { x: number; y: number; z: number; w: number };
    rectLow?: { x: number; y: number };
    /** World height of the local reference used by the packed surface and receiver maps. */
    heightOrigin?: number;
    elevation: { x: number; y: number; z: number; w: number };
}

export interface CausticBodies {
    texture: number;
    rect: OpticalField['rect'];
    rectLow?: OpticalField['rectLow'];
    ocean: OpticalField['rect'];
}

/** Split the world-space corner before it crosses the float material and bake interfaces. */
export function splitOpticalRect(x: number, z: number, width: number, height: number) {
    const highX = Math.fround(x), highZ = Math.fround(z);
    return { rect: { x: highX, y: highZ, z: width, w: height }, rectLow: { x: x - highX, y: z - highZ } };
}

/** The source and the receiver atlas are successive graph passes for the same frame.
 * Both views and the volume march sample the very same finished set of world-space light moments. */
/** What the field draws with on one device, at one size. */
interface FieldGpu {
    source: RenderTextureHandle;
    target: number;
    texture: number;
    bake: number;
    projection: number;
    material: number;
}

export class WaterOpticalField {
    private readonly gpu = new Derived<FieldGpu | null, number>((size) => this.make(size), (g) => this.free(g));
    /** A refusal holds for the device it was made on, at the size it was asked for. */
    private readonly refused = new Stamp();
    private refusedSize = 0;
    /** The targets the bake below was asked of: new ones start undrawn. */
    private drawing: FieldGpu | null = null;
    private ticket = 0;
    private bodyTexture = 0;
    private ready = false;
    /** The waves are summed in the bake, not read from the wave field: a device that cannot bake one (WaterPlugin). Takes effect at the next compile. */
    analyticWaves = false;

    get pending(): boolean { return this.ticket !== 0; }

    update(surface: number, size: number, eyeX: number, eyeZ: number, span: number,
           heightOrigin: number, low: number, heightRange: number, level: number, depthStep: number, time: number, bodies?: CausticBodies | null, farContrast = 1.24): OpticalField | null {
        size = size > 0 ? Math.min(512, Math.max(CAUSTIC_ATLAS_SIDE, Math.round(size / CAUSTIC_ATLAS_SIDE) * CAUSTIC_ATLAS_SIDE)) : 0;
        if (!size) { this.release(); return null; }
        if (this.refused.current() && this.refusedSize === size) return null;
        const gpu = this.gpu.get(size);
        if (!gpu) return this.refuse(size);
        if (gpu !== this.drawing) {
            if (this.ticket) Renderer.bakeState(this.ticket);
            this.drawing = gpu;
            this.ticket = this.bodyTexture = 0;
            this.ready = false;
        }
        if (this.ticket) {
            const state = Renderer.bakeState(this.ticket);
            if (!state) return null;
            this.ticket = 0;
            if (state < 0) return this.refuse(size);
            this.ready = true;
        }
        const step = span / size;
        const x = Math.floor(eyeX / step - size / 2) * step;
        const z = Math.floor(eyeZ / step - size / 2) * step;
        const { rect, rectLow } = splitOpticalRect(x, z, span, step);
        const elevation = { x: low - heightOrigin, y: heightRange, z: level - heightOrigin, w: depthStep };
        Material.setUniform(surface, 'u_causticRectLow', rectLow);
        Material.setUniform(gpu.material, 'u_window', { x: rect.x, y: rect.y, z: span, w: size });
        Material.setUniform(gpu.material, 'u_causticRectLow', rectLow);
        Material.setUniform(gpu.material, 'u_levels', elevation);
        Material.setUniform(gpu.material, 'u_waterHeightOrigin', heightOrigin);
        // The copy of the receiver depth also records whether the point is submerged and
        // the effective strength there. Read live material overrides, including a zero gain.
        const uniforms = Material.getUniforms(surface);
        Material.setUniform(gpu.material, 'u_causticStrength', uniforms.get('u_causticStrength') ?? DEFAULT_CAUSTIC_STRENGTH);
        Material.setUniform(gpu.material, 'u_absorption', uniforms.get('u_absorption') ?? { x: 0.45, y: 0.09, z: 0.05, w: 1 });
        Material.setUniform(gpu.material, 'u_density', uniforms.get('u_density') ?? WATER_DENSITY / worldUnitScale());
        Material.setUniform(gpu.material, 'u_causticBodyOcean', bodies?.ocean ?? { x: 0, y: 0, z: 4, w: 0 });
        // Read by the renderer, not by this shader: how strongly the receivers past the window take the procedural pattern.
        Material.setUniform(gpu.material, 'u_farContrast', farContrast);
        if (bodies) {
            Material.setUniform(gpu.material, 'u_causticBodyRect', bodies.rect);
            Material.setUniform(gpu.material, 'u_causticBodyRectLow', bodies.rectLow ?? { x: 0, y: 0 });
        }
        if (this.bodyTexture !== (bodies?.texture ?? 0)) {
            this.bodyTexture = bodies?.texture ?? 0;
            Material.setUniform(gpu.material, 'u_zoneSurfaceData', Material.tex(this.bodyTexture));
        }
        const volumeSize = size / CAUSTIC_ATLAS_SIDE;
        // One full-density beam per wave cell, a coarser volume, and one triangle copying receiver depths.
        const instances = size * size + volumeSize * volumeSize * CAUSTIC_SLICES + 1;
        this.ticket = Renderer.bakeMaterial(surface, gpu.bake, gpu.source.target, 0, 0, size, size,
            [rect.x, rect.y, span, time], [elevation.x, elevation.y, elevation.z, depthStep * (CAUSTIC_SLICES - 1)]);
        if (!this.ticket || !Renderer.projectMaterialBake(this.ticket, gpu.material, gpu.target, instances)) return this.refuse(size);
        return this.ready ? { texture: gpu.texture, surfaceTexture: gpu.source.texture, rect, rectLow, heightOrigin, elevation } : null;
    }

    private refuse(size: number): null {
        this.release();
        this.refused.takeSources(DeviceSource);
        this.refusedSize = size;
        return null;
    }

    private make(size: number): FieldGpu | null {
        // What is drawn into it lasts as long as the device does.
        readSource(DeviceSource);
        const bake = Material.compileShader(WATER_CAUSTIC_BAKE, this.analyticWaves ? ['WATER_ANALYTIC_WAVES'] : []);
        const projection = Material.compileShader(CAUSTIC_PROJECTION);
        const source = RenderTexture.create({ width: size, height: size, depth: false, filter: 'linear', floatColor: true });
        const target = Renderer.createRenderTarget(size * 3, size, 2 | 8);
        const id = target && Renderer.getTargetTexture(target);
        const texture = id ? getResourceManager()?.wrapDeviceTexture?.(id, size * 3, size) ?? 0 : 0;
        const material = bake && projection && source.texture && texture ? Material.create({ shader: projection }) : 0;
        const made = { source, target, texture, bake, projection, material };
        if (!material) { this.free(made); return null; }
        Material.setUniform(material, 'u_surface', Material.tex(source.texture));
        return made;
    }

    private free(g: FieldGpu): void {
        RenderTexture.release(g.source);
        if (g.texture) getResourceManager()?.releaseTexture(g.texture);
        if (g.target) Renderer.releaseRenderTarget(g.target);
        if (g.material) Material.release(g.material);
        if (g.projection) Material.releaseShader(g.projection);
        if (g.bake) Material.releaseShader(g.bake);
    }

    release(): void {
        if (this.ticket) Renderer.bakeState(this.ticket);
        this.gpu.release();
        this.refused.clear();
        this.drawing = null;
        this.ticket = this.bodyTexture = 0;
        this.ready = false;
    }
}
