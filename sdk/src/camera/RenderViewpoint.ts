// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { App } from '../app/app';
import { Camera, ProjectionType, Transform } from '../ecs/component';
import { defineResource } from '../ecs/resource';
import { q } from '../math/quat';
import type { Entity, Vec3 } from '../types';
import { EditorView, editorViewBasis, editorViewClipFar, editorViewpoint } from './EditorView';

interface Viewpoint {
    position: Vec3;
    perspective: boolean;
    /** Effective half-height of an orthographic view in world units. */
    orthoHalfHeight?: number;
    /** Orthographic clipping is symmetric around the camera plane. */
    orthoHalfDepth?: number;
    orthoForward?: Vec3;
}

interface ResolvedViewpoint extends Viewpoint {
    /** Absent for the editor's synthetic view. */
    camera?: Entity;
    onScreen: boolean;
}

/** The renderer's primary screen view, or its first view when rendering only to textures. @internal */
export const RenderViewpoint = defineResource<ResolvedViewpoint | null>(null, 'RenderViewpoint');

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
        if (position) return view.perspective ? { position, perspective: true }
            : { position, perspective: false, orthoHalfHeight: view.orthoSize, orthoHalfDepth: editorViewClipFar(view),
                orthoForward: editorViewBasis(view).forward };
    }
    if (app.hasResource(RenderViewpoint)) return app.getResource(RenderViewpoint);

    // A simulation can install terrain and water without installing the camera renderer.
    for (const entity of app.world.getEntitiesWithComponents([Camera, Transform])) {
        const camera = app.world.get(entity, Camera);
        if (!camera.isActive) continue;
        const { worldPosition: position, worldRotation } = app.world.get(entity, Transform);
        return camera.projectionType === ProjectionType.Perspective ? { position, perspective: true }
            : { position, perspective: false, orthoHalfHeight: camera.orthoSize,
                orthoHalfDepth: Number.isFinite(camera.farPlane) && camera.farPlane > 0 ? camera.farPlane : Camera._default.farPlane,
                orthoForward: q.rotate(worldRotation, { x: 0, y: 0, z: -1 }) };
    }
    return null;
}
