// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { App } from '../app/app';
import { Camera, ProjectionType, Transform } from '../ecs/component';
import { defineResource } from '../ecs/resource';
import { q } from '../math/quat';
import type { Entity, Vec3 } from '../types';
import { EditorView, editorViewBasis, editorViewClipFar, editorViewpoint } from './EditorView';
import { cameraFarPlane } from './cameraAspect';
import { renderWorldPosition } from '../render/renderWorldPosition';

export interface Viewpoint {
    /** Absent for a synthetic editor or headset view. */
    camera?: Entity;
    position: Vec3;
    perspective: boolean;
    /** Vertical perspective field of view in degrees, when available. */
    fov?: number;
    /** Resolved viewport aspect and far plane for bounding perspective detail. */
    aspect?: number;
    far?: number;
    /** Effective half-height of an orthographic view in world units. */
    orthoHalfHeight?: number;
    /** Orthographic clipping is symmetric around the camera plane. */
    orthoHalfDepth?: number;
    /** The world-space direction of the centre ray for either projection. */
    forward: Vec3;
    /** Screen right, including roll, for bounding the visible perspective footprint. */
    right?: Vec3;
}

interface ResolvedViewpoint extends Viewpoint {
    onScreen: boolean;
    otherViews?: readonly Viewpoint[];
}

/** The renderer's primary screen view, or its first view when rendering only to textures. @internal */
export const RenderViewpoint = defineResource<ResolvedViewpoint | null>(null, 'RenderViewpoint');

/** World-Y half span of each resolved orthographic camera plane, including the editor view. @internal */
export const OrthographicViewSpans = defineResource<ReadonlyMap<number, number> | null>(null, 'OrthographicViewSpans');

const viewPreparers = new WeakMap<App, Set<(view: Viewpoint) => void>>();

/** Prepare camera-dependent draw data before an individual view is submitted. @internal */
export function onPrepareRenderView(app: App, prepare: (view: Viewpoint) => void): () => void {
    let listeners = viewPreparers.get(app);
    if (!listeners) {
        listeners = new Set();
        viewPreparers.set(app, listeners);
    }
    listeners.add(prepare);
    return () => { listeners.delete(prepare); };
}

/** @internal */
export function prepareRenderView(app: App, view: Viewpoint): void {
    viewPreparers.get(app)?.forEach(prepare => prepare(view));
}

/** An authored camera selected for the screen. Undefined lets authoring and stand-alone UI use a scene camera. */
export function renderScreenCamera(app: App): Entity | null | undefined {
    if (!app.hasResource(RenderViewpoint)) return undefined;
    const view = app.getResource(RenderViewpoint);
    return view?.onScreen ? view.camera : null;
}

/** Where camera-dependent world geometry is prepared. */
export function renderViewpoint(app: App): Viewpoint | null {
    if (app.hasResource(EditorView)) {
        const view = app.getResource(EditorView);
        const position = editorViewpoint(view);
        if (position) {
            const { forward, right } = editorViewBasis(view);
            const resolved = app.hasResource(RenderViewpoint) ? app.getResource(RenderViewpoint) : null;
            return view.perspective ? { position, forward, right, perspective: true, fov: view.fov,
                aspect: resolved?.camera === undefined ? resolved?.aspect : undefined, far: editorViewClipFar(view) }
                : { position, forward, perspective: false, orthoHalfHeight: view.orthoSize, orthoHalfDepth: editorViewClipFar(view) };
        }
    }
    if (app.hasResource(RenderViewpoint)) return app.getResource(RenderViewpoint);

    // A simulation may have terrain and water without the camera renderer.
    for (const entity of app.world.getEntitiesWithComponents([Camera, Transform])) {
        const camera = app.world.get(entity, Camera);
        if (!camera.isActive) continue;
        const transform = app.world.get(entity, Transform);
        const position = renderWorldPosition(app.world, entity, transform);
        const forward = q.rotate(transform.worldRotation, { x: 0, y: 0, z: -1 });
        return camera.projectionType === ProjectionType.Perspective ? { position, forward, perspective: true, fov: camera.fov }
            : { position, forward, perspective: false, orthoHalfHeight: camera.orthoSize,
                orthoHalfDepth: cameraFarPlane(camera.farPlane) };
    }
    return null;
}
