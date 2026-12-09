// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { App } from '../app/app';
import { Camera, ProjectionType, Transform } from '../ecs/component';
import { defineResource } from '../ecs/resource';
import type { Entity, Vec3 } from '../types';
import { EditorView, editorViewpoint } from './EditorView';

interface Viewpoint {
    position: Vec3;
    perspective: boolean;
    /** Effective half-height of an orthographic view in world units. */
    orthoHalfHeight?: number;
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
            : { position, perspective: false, orthoHalfHeight: view.orthoSize };
    }
    if (app.hasResource(RenderViewpoint)) return app.getResource(RenderViewpoint);

    // A simulation can install terrain and water without installing the camera renderer.
    for (const entity of app.world.getEntitiesWithComponents([Camera, Transform])) {
        const camera = app.world.get(entity, Camera);
        if (!camera.isActive) continue;
        const position = app.world.get(entity, Transform).worldPosition;
        return camera.projectionType === ProjectionType.Perspective ? { position, perspective: true }
            : { position, perspective: false, orthoHalfHeight: camera.orthoSize };
    }
    return null;
}
