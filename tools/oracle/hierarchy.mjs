// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { camera, entity, mesh, scene, transform } from './scene.mjs';

function rebasedHierarchyDraws(moved) {
  const id = `oracle-rebased-hierarchy-draws${moved ? '-moved' : ''}`;
  let group;
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 4, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([0, 100000000, 10]);
    const anchor = entity('World anchor', [transform([0, 100000000, 0])]);
    group = entity('Moving group', [transform([0, 1.5, 0])]);
    const box = mesh('Left mesh', 'cube', [-2, 0, 0], [0.015, 0.015, 0.01], [1, 0, 0], { lit: false });
    const sprite = entity('Right sprite', [transform([2, 0, 0]), { type: 'Sprite', data: {
      size: { x: 1.5, y: 1.5 }, color: { r: 0, g: 1, b: 1, a: 1 }, enabled: true,
    } }]);
    anchor.children = [group.id];
    group.parent = anchor.id;
    group.children = [box.id, sprite.id];
    box.parent = sprite.parent = group.id;
    return [eye, anchor, group, box, sprite];
  });
  const top = 0.3125, bottom = 0.6875;
  const y = moved ? bottom : top;
  return { id, doc, colorSpace: 'linear', originStep: 128, warm: true,
    expect: [
      { x: 0.25, y, rgb: [255, 0, 0], tol: 3 },
      { x: 0.75, y, rgb: [0, 255, 255], tol: 3 },
      ...[0.25, 0.75].flatMap(x => [0.5, 1 - y].map(row => ({ x, y: row, rgb: [0, 0, 0], tol: 3 }))),
    ],
    ...(moved ? { setField: { entity: group.id, component: 'Transform', key: 'position.y', value: -1.5, steps: 3 } } : {}),
    about: 'A mesh and a sprite share their parent’s sub-float placement after rebasing, including on a cached frame',
  };
}

export const HIERARCHY_SCENES = [rebasedHierarchyDraws(false), rebasedHierarchyDraws(true)];
