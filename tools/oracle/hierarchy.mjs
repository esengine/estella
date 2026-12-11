// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { ambient, camera, entity, mesh, scene, sun, transform } from './scene.mjs';
import { encodeLinear8, sunAim } from './formulas.mjs';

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

function rebasedMotionTrail() {
  const id = 'oracle-rebased-motion-trail';
  let head;
  const color = { r: 0, g: 1, b: 0, a: 1 };
  const doc = scene(id, () => {
    const eye = camera({ projectionType: 0, fov: 45, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([100000000, 0, 10]);
    const anchor = entity('World anchor', [transform([100000000, 0, 0])]);
    head = mesh('Moving head', 'cube', [-2.5, 0, 0], [0.006, 0.006, 0.006], [1, 0, 0], { lit: false });
    head.components.push({ type: 'TrailRenderer', data: {
      time: 5, minVertexDistance: 0.9, startWidth: 0.32, endWidth: 0.32,
      startColor: color, endColor: color, enabled: true,
    } });
    head.parent = anchor.id;
    anchor.children = [head.id];
    return [eye, anchor, head];
  });
  const setField = [[-1.3, -0.3], [-0.1, -0.7], [1.7, -1.3], [2.5, -1.5]].map(([x, z]) => ({
    entity: head.id, component: 'Transform', key: 'position', value: { x, y: 0, z }, steps: 1,
  }));
  return { id, doc, originStep: 128, warm: true, play: true, setField, expect: [
    ...[0.25, 0.5, 0.70].map(x => ({ x, y: 0.5, rgb: [0, 255, 0], tol: 10 })),
    { x: 0.765, y: 0.478, rgb: [255, 0, 0], tol: 10 },
    { x: 0.5, y: 0.38, rgb: [0, 0, 0], tol: 5 },
  ], about: 'A moving mesh keeps its recorded 3D trail and live head when local motion is smaller than a world-position float step' };
}

function rebasedLocalParticles(trails = false) {
  const id = `oracle-rebased-local-particles${trails ? '-trails' : ''}`;
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 4, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([100000000, 0, 10]);
    const anchor = entity('World anchor', [transform([100000000, 0, 0])]);
    const children = [-1.5, 1.5].flatMap(x => {
      const gpuSimulation = x > 0;
      const color = { r: 0, g: 1, b: 0, a: 1 };
      const size = trails ? 0.2 : 0.75;
      const angle = x > 0 ? 0 : 180;
      const emitter = entity(gpuSimulation ? 'GPU emitter' : 'CPU emitter', [transform([x, 0, 0]), {
        type: 'ParticleEmitter', data: {
          gpuSimulation, simulationSpace: 1, rate: 0, burstCount: 1, burstInterval: 1000,
          maxParticles: 16, lifetimeMin: 10, lifetimeMax: 10, looping: false, playOnStart: true,
          shape: 0, speedMin: trails ? 3 : 0, speedMax: trails ? 3 : 0,
          angleSpreadMin: angle, angleSpreadMax: angle, gravity: { x: 0, y: 0, z: 0 },
          startSizeMin: size, startSizeMax: size, endSizeMin: size, endSizeMax: size,
          startColor: color, endColor: color,
          ...(trails ? { trailEnabled: true, trailWidth: 0.5, trailPoints: 12, trailMinDistance: 0 } : {}),
        },
      }]);
      const marker = mesh('Emitter marker', 'cube', [x, 1.25, 0], [0.006, 0.006, 0.006], [1, 0, 0], { lit: false });
      return [emitter, marker];
    });
    anchor.children = children.map(item => item.id);
    for (const item of children) item.parent = anchor.id;
    return [eye, anchor, ...children];
  });
  const webgpuCounters = { 'render.particles.gpuSlots': 1 };
  if (trails) return { id, doc, originStep: 128, warm: true, play: true, steps: 24, webgpuCounters, expect: [
    { x: 0.18, y: 0.5, rgb: [0, 140, 0], tol: 75 },
    { x: 0.82, y: 0.5, rgb: [0, 140, 0], tol: 75 },
    { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 5 },
  ], about: 'CPU and compute particle trails retain local particle motion at a rebased emitter' };
  return { id, doc, originStep: 128, warm: true, play: true, steps: 20, webgpuCounters, expect: [
    ...[0.3125, 0.6875].flatMap(x => [
      { x, y: 0.5, rgb: [0, 255, 0], tol: 5 },
      { x, y: 0.34375, rgb: [255, 0, 0], tol: 5 },
    ]),
    { x: 0.5, y: 0.5, rgb: [0, 0, 0], tol: 5 },
  ], about: 'CPU and GPU local particles align with their parented emitters at a sub-float offset from the world origin' };
}

function rebasedWorldUI() {
  const id = 'oracle-rebased-world-ui';
  const px = value => ({ value, unit: 0 });
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 8, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([100000000, 0, 10]);
    const anchor = entity('World anchor', [transform([100000000, 0, 0])]);
    const canvas = entity('World canvas', [transform([0, 0, 0]),
      { type: 'Canvas', data: {} }, { type: 'UINode', data: {} },
    ]);
    canvas.parent = anchor.id;
    anchor.children = [canvas.id];
    const parts = [-3, 3].flatMap((x, mode) => {
      const mask = entity(mode ? 'Stencil' : 'Scissor', [transform([0, 0, 0]), { type: 'UINode', data: {
        position: 1, width: px(2), height: px(4),
        insetLeft: { value: 50, unit: 1 }, insetTop: { value: 50, unit: 1 },
        marginLeft: px(x - 1), marginTop: px(-2),
      } }, { type: 'UIMask', data: { mode } }]);
      if (mode) mask.components.push({ type: 'UIVisual', data: {
        visualType: 1, color: { r: 1, g: 1, b: 1, a: 0 }, enabled: true,
      } });
      const fill = entity('Overflowing bar', [transform([0, 0, 0]), { type: 'UINode', data: {
        position: 1, width: px(4), height: px(2), insetLeft: px(-1), insetTop: px(1),
      } }, { type: 'UIVisual', data: { visualType: 1, color: { r: 0, g: 1, b: mode, a: 1 }, enabled: true } }]);
      const marker = mesh('World marker', 'cube', [x, 3, 0], [0.007, 0.007, 0.007], [1, 0, 0], { lit: false });
      canvas.children.push(mask.id);
      mask.parent = canvas.id;
      mask.children = [fill.id];
      fill.parent = mask.id;
      marker.parent = anchor.id;
      anchor.children.push(marker.id);
      return [mask, fill, marker];
    });
    return [eye, anchor, canvas, ...parts];
  });
  return { id, doc, originStep: 128, warm: true, expect: [
    { x: 0.3125, y: 0.5, rgb: [0, 255, 0], tol: 5 },
    { x: 0.6875, y: 0.5, rgb: [0, 255, 255], tol: 5 },
    ...[0.3125, 0.6875].map(x => ({ x, y: 0.3125, rgb: [255, 0, 0], tol: 5 })),
    ...[0.21875, 0.40625, 0.5, 0.59375, 0.78125].map(x => ({ x, y: 0.5, rgb: [0, 0, 0], tol: 5 })),
  ], about: 'World canvas visuals stay aligned with their scissor and stencil masks after rebasing' };
}

function rebasedWorldText() {
  const id = 'oracle-rebased-world-text';
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 8, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([100000000, 0, 10]);
    const anchor = entity('World anchor', [transform([100000000, 0, 0])]);
    const panel = entity('Label panel', [transform([-3, 0, 0]),
      { type: 'ContentRect', data: { size: { x: 3, y: 4 } } },
      { type: 'UIMask', data: { mode: 0 } },
    ]);
    const label = entity('Clipped world label', [transform([0, 0, 0], null, [0.0625, 0.0625, 1]),
      { type: 'Text', data: { content: 'HHH', fontSize: 64, align: 1, verticalAlign: 1,
        boxWidth: 160, boxHeight: 64, color: { r: 1, g: 1, b: 1, a: 1 } } },
    ]);
    const marker = mesh('Panel marker', 'cube', [-3, 3, 0], [0.007, 0.007, 0.007], [1, 0, 0], { lit: false });
    anchor.children = [panel.id, marker.id];
    panel.parent = marker.parent = anchor.id;
    panel.children = [label.id];
    label.parent = panel.id;
    return [eye, anchor, panel, label, marker];
  });
  return { id, doc, originStep: 128, warm: true, expect: [
    { x: 0.3125, y: 0.3125, rgb: [255, 0, 0], tol: 5 },
    { x: 0.3125, y: 0.48, rgb: [255, 255, 255], tol: 30 },
    { x: 0.13, y: 0.48, rgb: [0, 0, 0], tol: 5 },
    { x: 0.5, y: 0.48, rgb: [0, 0, 0], tol: 5 },
  ], about: 'Retained world text stays aligned with its parent and scissor mask after rebasing' };
}

function rebasedStaticBatch() {
  const id = 'oracle-rebased-static-batch';
  const anchorX = 100000128, albedo = 0.48, indirect = 0.2;
  const colour = [0.82, 0.26, 0.075];
  const aim = sunAim(45, 0);
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 6, nearPlane: 0.1, farPlane: 40, clearFlags: 3 });
    eye.components[0].data.position = { x: anchorX, y: 12, z: 0 };
    const anchor = entity('World anchor', [transform([anchorX, 0, 0])]);
    const floor = mesh('Shadow receiver', 'cube', [0, -0.2, 0], [0.11, 0.004, 0.1], [albedo, albedo, albedo], { castShadows: false });
    const boxes = [-2.5, 2.5].map(x => {
      const box = mesh('Static caster', 'cube', [x, 1.25, 0], [0.015, 0.025, 0.015], colour, { lit: false, castShadows: true });
      box.components.push({ type: 'StaticBatch', data: { group: 'Pair' } });
      return box;
    });
    const children = [floor, ...boxes];
    anchor.children = children.map(child => child.id);
    for (const child of children) child.parent = anchor.id;
    return [eye, anchor, ...children, ambient(indirect), sun(aim, 1, [1, 1, 1], { meshShadows: true, sourceAngle: 0, shadowSoftness: 0 })];
  });
  const pixel = (x, z) => ({ x: 0.5 + x / 12, y: 0.5 + z / 12 });
  return { id, doc, play: true, warm: true, steps: 35, colorSpace: 'linear', originStep: 128,
    expect: [
      ...[-2.5, 2.5].flatMap(x => [
        { ...pixel(x, 0), rgb: encodeLinear8(colour), tol: 5 },
        { ...pixel(x, -1.7), rgb: encodeLinear8(Array(3).fill(albedo * indirect)), tol: 9 },
      ]),
      { ...pixel(0, 0), rgb: encodeLinear8(Array(3).fill(albedo * (indirect + aim.toLight[1]))), tol: 9 },
    ], about: 'Large coordinates preserve small static mesh geometry and its shadow after batching' };
}

function rebasedFlatDraws() {
  const id = 'oracle-rebased-flat-draws';
  const doc = scene(id, () => {
    const eye = camera({ orthoSize: 4, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([0, 100000000, 10]);
    const anchor = entity('World anchor', [transform([0, 100000000, 0])]);
    const group = entity('Artwork group', [transform([0, 1.5, 0])]);
    const sprite = entity('Left sprite', [transform([-2.5, 0, 0]), { type: 'Sprite', data: {
      size: { x: 2, y: 1.25 }, pivot: { x: 0.25, y: 0.5 }, color: { r: 0, g: 0, b: 1, a: 1 }, enabled: true,
    } }]);
    const shape = entity('Right shape', [transform([2, 0, 0]), { type: 'ShapeRenderer', data: {
      shapeType: 2, cornerRadius: 0.25, size: { x: 1.6, y: 1.25 }, color: { r: 1, g: 0, b: 0, a: 1 }, enabled: true,
    } }]);
    anchor.children = [group.id];
    group.parent = anchor.id;
    group.children = [sprite.id, shape.id];
    sprite.parent = shape.parent = group.id;
    return [eye, anchor, group, sprite, shape];
  });
  return { id, doc, originStep: 128, colorSpace: 'linear', warm: true,
    expect: [
      { x: 0.25, y: 0.3125, rgb: [0, 0, 255], tol: 4 },
      { x: 0.75, y: 0.3125, rgb: [255, 0, 0], tol: 4 },
      ...[0.25, 0.75].map(x => ({ x, y: 0.5, rgb: [0, 0, 0], tol: 3 })),
    ], about: 'A pivoted sprite and a rounded shape share their parent’s small offset from a far world anchor' };
}

function rebasedCameraRig(aim) {
  const id = `oracle-rebased-camera-${aim ? 'aim' : 'follow'}`;
  const doc = scene(id, () => {
    const anchor = entity('World anchor', [transform([100_000_000, 0, 0])]);
    const holder = entity('Offset camera mount', [transform([2, 0, 0])]);
    const eye = camera({ projectionType: aim ? 0 : 1, fov: 55, orthoSize: 5, nearPlane: 0.1, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([-3, 0, 8]);
    const target = mesh('Red target', 'cube', [2, 0, 0], [0.009, 0.015, 0.009], [1, 0, 0], { lit: false });
    const marker = mesh('Green reference', 'cube', [0, -1.5, 0], [0.008, 0.008, 0.008], [0, 1, 0], { lit: false });
    eye.components.push({ type: aim ? 'LookAtTarget' : 'FollowTarget', data: { target: target.id, damping: 0 } });
    anchor.children = [holder.id, target.id, marker.id];
    holder.parent = target.parent = marker.parent = anchor.id;
    holder.children = [eye.id];
    eye.parent = holder.id;
    return [anchor, holder, eye, target, marker];
  });
  return { id, doc, originStep: 128, colorSpace: 'linear', play: true, warm: true, msaa: 1, steps: 8,
    expect: [
      { x: 0.5, y: 0.5, rgb: [255, 0, 0], tol: 4 },
      { x: aim ? 0.86 : 0.8, y: 0.5, rgb: [0, 0, 0], tol: 4 },
      ...(!aim ? [{ x: 0.3, y: 0.65, rgb: [0, 255, 0], tol: 4 }] : []),
    ], about: aim ? 'A perspective camera aims at a target offset inside a distant hierarchy'
      : 'A following camera preserves the local translation through its distant mount' };
}

function rebasedCameraDolly(tracking) {
  const id = `oracle-rebased-dolly-${tracking ? 'track' : 'fixed'}`;
  const doc = scene(id, () => {
    const anchor = entity('World anchor', [transform([100_000_000, 0, 0])]);
    const holder = entity('Offset camera mount', [transform([1, 0, 0])]);
    const eye = camera({ orthoSize: 5, nearPlane: 0.1, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([-3, 0, 8]);
    const rail = entity('Camera rail', [transform([2, 0, 8]), { type: 'Spline', data: {
      points: [-4, 0, 4].map(x => ({ x, y: 0, z: 0, width: 1 })), closed: false,
    } }]);
    const target = mesh('Red subject', 'cube', [4, 0, 0], [0.009, 0.015, 0.009], [1, 0, 0], { lit: false });
    const marker = mesh('Green reference', 'cube', [1, -1.5, 0], [0.008, 0.008, 0.008], [0, 1, 0], { lit: false });
    eye.components.push({ type: 'CameraDolly', data: { spline: rail.id, mode: tracking ? 1 : 0, position: 4, target: target.id, damping: 0 } });
    anchor.children = [holder.id, rail.id, target.id, marker.id];
    holder.parent = rail.parent = target.parent = marker.parent = anchor.id;
    holder.children = [eye.id];
    eye.parent = holder.id;
    return [anchor, holder, eye, rail, target, marker];
  });
  return { id, doc, originStep: 128, colorSpace: 'linear', play: true, warm: true, msaa: 1, steps: 8,
    expect: [
      { x: tracking ? 0.5 : 0.7, y: 0.5, rgb: [255, 0, 0], tol: 4 },
      { x: 0.9, y: 0.5, rgb: [0, 0, 0], tol: 4 },
      { x: tracking ? 0.2 : 0.4, y: 0.65, rgb: [0, 255, 0], tol: 4 },
    ], about: tracking ? 'The dolly tracks the subject?s true position along a distant rail'
      : 'A fixed dolly position keeps the distant rail?s offset from its parent' };
}

function rebasedScreenMarker() {
  const id = 'oracle-rebased-screen-marker';
  const doc = scene(id, () => {
    const root = entity('Distant origin', [transform([100_000_000, 100_000_000, 0])]);
    const eye = camera({ orthoSize: 8, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([1, 1, 10]);
    const target = mesh('Tracked model', 'cube', [4, 2.5, 0], [0.012, 0.012, 0.012], [0, 1, 1], { lit: false });
    root.children = [eye.id, target.id];
    eye.parent = target.parent = root.id;
    const canvas = entity('Screen canvas', [transform([0, 0, 0]), {
      type: 'Canvas', data: { designResolution: { x: 256, y: 256 }, scaleMode: 1 },
    }, { type: 'UINode', data: {} }]);
    const marker = entity('Target marker', [transform([0, 0, 0]), {
      type: 'UINode', data: { position: 1, width: { value: 6, unit: 0 }, height: { value: 14, unit: 0 },
        marginLeft: { value: -3, unit: 0 }, marginTop: { value: -14, unit: 0 } },
    }, {
      type: 'UIVisual', data: { visualType: 1, color: { r: 1, g: 1, b: 0, a: 1 }, enabled: true },
    }, { type: 'UIWorldAnchor', data: { target: target.id } }]);
    canvas.children = [marker.id];
    marker.parent = canvas.id;
    return [root, eye, target, canvas, marker];
  });
  return { id, doc, colorSpace: 'linear', originStep: 128, play: true, warm: true, msaa: 1, expect: [
    { x: 176 / 255, y: 94 / 255, rgb: [255, 255, 0], tol: 4 },
    { x: 176 / 255, y: 108 / 255, rgb: [0, 255, 255], tol: 4 },
    { x: 128 / 255, y: 119 / 255, rgb: [0, 0, 0], tol: 4 },
  ], about: 'A screen marker preserves the local camera and model offsets inside a distant hierarchy' };
}

function rebasedCameraFraming(groupShot) {
  const id = groupShot ? 'oracle-rebased-group-framing' : 'oracle-rebased-position-composer';
  const doc = scene(id, () => {
    const root = entity('Distant origin', [transform([100_000_000, 100_000_000, 0])]);
    const eye = camera({ projectionType: groupShot ? 1 : 0, orthoSize: 8, fov: 60, nearPlane: 0.1, farPlane: 40, clearFlags: 3 });
    eye.components[0] = transform([1, 0, 8]);
    const red = mesh('Red subject', 'cube', groupShot ? [-2.5, 0, 0] : [4, 1.5, 0], [0.012, 0.012, 0.012],
      [1, 0, 0], { lit: false });
    const reference = mesh('Green reference', 'cube', [0, groupShot ? -0.6 : 0, 0], [0.008, 0.008, 0.008], [0, 1, 0], { lit: false });
    const children = [eye, red, reference];
    let target = red;
    if (groupShot) {
      const cyan = mesh('Cyan subject', 'cube', [3, 0, 0], [0.012, 0.012, 0.012], [0, 1, 1], { lit: false });
      target = entity('Camera target group', [transform([0, 0, 0]), {
        type: 'CameraTargetGroup', data: { members: [red.id, cyan.id], radius: 0.6 },
      }]);
      children.push(cyan, target);
      eye.components.push({ type: 'GroupFraming', data: { group: target.id, framingSize: 0.8, damping: 0 } });
    }
    eye.components.push({ type: 'PositionComposer', data: { target: target.id, damping: 0 } });
    root.children = children.map(child => child.id);
    for (const child of children) child.parent = root.id;
    return [root, ...children];
  });
  return { id, doc, originStep: 128, colorSpace: 'linear', play: true, warm: true, msaa: 1, steps: 8,
    expect: (groupShot ? [[44, 128, [255, 0, 0]], [212, 128, [0, 255, 255]], [120, 146, [0, 255, 0]]]
      : [[128, 128, [255, 0, 0]], [211, 84, [0, 0, 0]]])
      .map(([x, y, rgb]) => ({ x: x / 255, y: y / 255, rgb, tol: 4 })),
    about: groupShot ? 'A distant target group frames both subjects at their rendered separation'
      : 'The perspective composer centres a target at its rendered location inside a distant hierarchy' };
}

export const HIERARCHY_SCENES = [
  rebasedHierarchyDraws(false), rebasedHierarchyDraws(true), rebasedMotionTrail(),
  rebasedLocalParticles(), rebasedLocalParticles(true),
  rebasedCameraDolly(false), rebasedCameraDolly(true),
  rebasedCameraRig(false), rebasedCameraRig(true),
  rebasedCameraFraming(false), rebasedCameraFraming(true),
  rebasedWorldUI(), rebasedWorldText(), rebasedScreenMarker(), rebasedStaticBatch(), rebasedFlatDraws(),
];
