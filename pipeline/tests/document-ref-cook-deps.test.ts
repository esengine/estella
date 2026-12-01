// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Regression: an asset named ONLY from inside another asset's document is
 *        still cooked. A baked environment names its reflection atlas and an
 *        animator controller names the clips its states play; nothing in the scene
 *        graph mentions either, so a type left out of the dep scan ships the
 *        document and 404s what it needs — in the build only, since the editor
 *        serves the whole project.
 *
 *        Neither asset here is referenced by the scene as well. That is the point:
 *        examples/sprite-animation happens to list its clips in the scene too, so
 *        the missing controller → clip edge was invisible for as long as it existed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scanAssetDatabase } from '../src/assets/assetDb';
import { cookAssets, type CookManifest } from '../src/assets/cookAssets';
import { decodeMesh, encodeMesh, MeshChannel, MeshChannelType, packChannels } from '../../sdk/src/asset/meshFormat';
import { encodeRgbaPng } from '../src/assets/png';
import { pngDimensions } from '../src/assets/textureCook';
import { readKtx2Layout } from '../src/assets/ktx2Mips';
import { buildAddressableManifest } from '../src/assets/addressableManifest';
import { ManifestModel, type AddressableManifest } from '../../sdk/src/asset/AddressableManifest';
import { Catalog } from '../../sdk/src/asset/Catalog';
import type { LoadContext } from '../../sdk/src/asset/AssetLoader';
import { AnimClipAssetLoader } from '../../sdk/src/asset/loaders/AnimClipAssetLoader';
import { TimelineAssetLoader } from '../../sdk/src/asset/loaders/TimelineAssetLoader';
import { Assets } from '../../sdk/src/asset/Assets';
import { expandScenePrefabs, type SceneData } from '../../sdk/src/scene/scene';
import type { PrefabData } from '../../sdk/src/prefab/types';
import { WorldRulesAssetLoader } from '../../sdk/src/worldgen/rulesAsset';
import type { WorldRules } from '../../sdk/src/worldgen/rules';
import type { PublishedTimeline } from '../../sdk/src/timeline/TimelineTypes';
import { metaTypeForExt } from '../../tools/assetMetaTable.js';

let root: string;

const SPECULAR = '11111111-1111-4111-8111-111111111111';
const ESENV = '22222222-2222-4222-8222-222222222222';
const SKY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CLIP = '33333333-3333-4333-8333-333333333333';
const CONTROLLER = '44444444-4444-4444-8444-444444444444';
const LAYER_CLIP = '88888888-8888-4888-8888-888888888888';
const CHILD_CLIP = '12345678-1234-4234-8234-123456789abc';
const CHILD_SOUND = '12345678-1234-4234-8234-123456789abe';
const CHILD_PREFAB = '12345678-1234-4234-8234-123456789abf';
const FRAME = '55555555-5555-4555-8555-555555555555';
const FNT = '66666666-6666-4666-8666-666666666666';
const FNT_PAGE = '77777777-7777-4777-8777-777777777777';
const OLD_FNT = '99999999-9999-4999-8999-999999999999';
const OLD_FNT_PAGE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SCENE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GROOM = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CURVES = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

// A groom names its curves as a sibling file, as Blender's exporter writes it.
// And its cards, the far level of detail, as Create Hair Cards writes them beside it.
const groom = JSON.stringify({ version: 1, type: 'groom', curves: 'fur.escurves', groups: [{}], cards: { mesh: 'fur_Cards.esmesh', material: 'fur_Cards.esmaterial', screenSize: 0.2 } });
const CARDS_MESH = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01';
const CARDS_MATERIAL = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02';

it('ships extensionless assets named by typed scene and prefab fields', async () => {
  const project = mkdtempSync(path.join(tmpdir(), 'estella-typed-refs-'));
  const scene = 'scenes/main.esscene', prefab = 'assets/character.esprefab';
  const sprite = 'assets/art/portrait', mesh = 'assets/models/body', badge = 'assets/art/badge';
  const decoy = 'assets/art/unused', alternateMesh = 'assets/models/body-variant';
  try {
    for (const [file, type, uuid] of [
      [sprite, 'texture', FRAME], [mesh, 'mesh', CARDS_MESH], [alternateMesh, 'mesh', CURVES],
      [badge, 'texture', FNT_PAGE], [decoy, 'texture', OLD_FNT_PAGE],
    ]) writeAsset(file, type, uuid, 'bytes', project);
    writeAsset(prefab, 'prefab', CHILD_PREFAB, JSON.stringify({
      version: '2', name: 'Character', rootEntityId: 'root', entities: [{
        prefabEntityId: 'root', parent: null, children: [], components: [{ type: 'MeshRenderer', data: { mesh } }],
      }],
    }), project);
    writeAsset(scene, 'scene', SCENE, JSON.stringify({
      version: 4, name: 'Scene', entities: [
        { id: 1, parent: null, children: [], name: decoy, components: [{ type: 'Sprite', data: { texture: sprite } }] },
        { id: 2, parent: null, prefab, added: [], removed: [], overrides: [
          { prefabEntityId: 'root', type: 'property', componentType: 'MeshRenderer', propertyName: 'mesh', value: alternateMesh },
          { prefabEntityId: 'root', type: 'component_added',
            componentData: { type: 'Text', data: { richText: true, content: `<img src="${badge}"/>` } } },
        ] },
      ],
    }), project);

    const { index } = await scanAssetDatabase(project, { write: false, adopt: false });
    expect(index.deps[SCENE]).toEqual([FRAME, CHILD_PREFAB, FNT_PAGE, CURVES].sort());
    expect(index.deps[CHILD_PREFAB]).toEqual([CARDS_MESH]);
    const cooked = await cookAssets(project, { entryScenes: [scene], outDir: 'build', contentAddressed: true });
    expect(cooked.ok, cooked.failed.join('\n')).toBe(true);
    expect(cooked.included).toEqual(expect.arrayContaining([FRAME, CARDS_MESH, FNT_PAGE, CURVES]));
    expect(cooked.unused).toContain(OLD_FNT_PAGE);
    const manifest = ManifestModel.fromJson(JSON.parse(await buildAddressableManifest(cooked.outDir)));
    expect([sprite, mesh, alternateMesh, badge].map(ref => manifest.recordForRef(ref)?.asset.type)).toEqual(['texture', 'mesh', 'mesh', 'texture']);
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function writeAsset(rel: string, type: string, uuid: string, body: string | Uint8Array = '', projectRoot = root): void {
  const abs = path.join(projectRoot, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, body);
  writeFileSync(`${abs}.meta`, JSON.stringify({ uuid, version: '2.0', type, importer: {} }));
}

it.each([false, true])('applies the platform skin budget to extensionless meshes (sparse skeleton: %s)', async sparse => {
  const project = mkdtempSync(path.join(tmpdir(), 'estella-typed-skin-'));
  const scene = 'main.esscene';
  const meshes = ['assets/body', 'assets/body.esmesh'];
  const vertexCount = 15;
  const { channels, vertexStride } = packChannels([
    { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
    { semantic: MeshChannel.Joints, components: 4, type: MeshChannelType.UInt8 },
    { semantic: MeshChannel.Weights, components: 4, type: MeshChannelType.UNorm16 },
  ]);
  const vertices = new Uint8Array(vertexCount * vertexStride);
  const view = new DataView(vertices.buffer);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = vertex * vertexStride;
    view.setUint8(offset + channels[1].offset, sparse ? 30 + vertex % 7 : vertex);
    view.setUint16(offset + channels[2].offset, 65535, true);
  }
  const source = encodeMesh({ channels, vertexStride, vertexCount, vertices,
    indices: Uint32Array.from({ length: vertexCount }, (_, i) => i),
    aabbMin: [0, 0, 0], aabbMax: [0, 0, 0], inverseBindMatrices: new Float32Array((sparse ? 40 : vertexCount) * 16),
  });
  try {
    writeFileSync(path.join(project, 'project.esproject'), JSON.stringify({
      name: 'Skin budgets', features: { rendering: { skinning: { platformMaxBones: { mobile: 12 } } } },
    }));
    writeAsset(meshes[0], 'mesh', CARDS_MESH, source, project);
    writeAsset(meshes[1], 'mesh', CURVES, source, project);
    writeAsset(scene, 'scene', SCENE, JSON.stringify({
      version: 4, name: 'Skin budgets', entities: meshes.map((mesh, id) => ({
        id: id + 1, parent: null, children: [], components: [{ type: 'MeshRenderer', data: { mesh } }],
      })),
    }), project);
    for (const platform of ['wechat', 'web'] as const) {
      const cooked = await cookAssets(project, { entryScenes: [scene], outDir: 'build/' + platform, platform, contentAddressed: true });
      expect(cooked.ok, cooked.failed.join('\n')).toBe(true);
      const manifest = JSON.parse(readFileSync(cooked.manifestPath!, 'utf8')) as CookManifest;
      const stored = meshes.map(mesh => {
        const entry = manifest.entries.find(candidate => candidate.sourcePath === mesh)!;
        expect(entry.type).toBe('mesh');
        return readFileSync(path.join(cooked.outDir, entry.path));
      });
      expect(stored[0].equals(stored[1]), platform).toBe(true);
      const decoded = decodeMesh(stored[0]);
      if (platform === 'wechat') expect([...(decoded.skinChunks?.boneCounts ?? [])]).toEqual(sparse ? [7] : [12, 3]);
      else expect(stored[0]).toEqual(Buffer.from(source));
      expect(decoded.channels.find(channel => channel.semantic === MeshChannel.Weights)?.type).toBe(MeshChannelType.UNorm16);
    }
    expect(readFileSync(path.join(project, meshes[0]))).toEqual(Buffer.from(source));
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

it('packages and expands an extensionless prefab variant with an extensionless base and mount', async () => {
  const project = mkdtempSync(path.join(tmpdir(), 'estella-prefab-refs-'));
  const scenePath = 'scenes/main.esscene';
  const variant = 'assets/prefabs/variant', base = 'assets/prefabs/base', leaf = 'assets/prefabs/body';
  const scene = { version: 4, name: 'Scene', entities: [
    { id: 2, parent: null, prefab: variant, overrides: [], added: [], removed: [] },
  ] } as unknown as SceneData;
  const rootEntity = { prefabEntityId: 'root', name: 'Body', parent: null, children: [], components: [], visible: true };
  try {
    writeAsset(scenePath, 'scene', SCENE, JSON.stringify(scene), project);
    writeAsset(variant, 'prefab', CHILD_PREFAB, JSON.stringify({
      version: '2', name: 'Variant', rootEntityId: 'root', basePrefab: base, entities: [],
    }), project);
    writeAsset(base, 'prefab', CARDS_MESH, JSON.stringify({
      version: '2', name: 'Base', rootEntityId: 'root', entities: [{
        ...rootEntity, nestedPrefab: { prefabPath: leaf, overrides: [] },
      }],
    }), project);
    writeAsset(leaf, 'prefab', CARDS_MATERIAL, JSON.stringify({
      version: '2', name: 'Body', rootEntityId: 'root', entities: [
        { ...rootEntity, children: ['badge'] }, { ...rootEntity, prefabEntityId: 'badge', parent: 'root', name: 'Badge' },
      ],
    }), project);

    const { index } = await scanAssetDatabase(project, { write: false, adopt: false });
    expect(index.deps[SCENE]).toEqual([CHILD_PREFAB]);
    expect(index.deps[CHILD_PREFAB]).toEqual([CARDS_MESH]);
    expect(index.deps[CARDS_MESH]).toEqual([CARDS_MATERIAL]);
    const staged = await cookAssets(project, { entryScenes: [scenePath], outDir: 'build', contentAddressed: true });
    expect(staged.ok, staged.failed.join('\n')).toBe(true);
    const manifest = ManifestModel.fromJson(JSON.parse(await buildAddressableManifest(staged.outDir)));
    const assets = Assets.create({ manifest, module: null, backend: {
      fetchText: async file => readFileSync(path.join(staged.outDir, file), 'utf8'),
      fetchBinary: async file => new Uint8Array(readFileSync(path.join(staged.outDir, file))).buffer,
      resolveUrl: file => file,
    } });
    try {
      const expanded = await expandScenePrefabs(scene, async ref => (await assets.loadPrefab(ref)).data as PrefabData, { expandVirtual: true });
      expect(expanded.entities.map(entity => ({ id: entity.id, name: entity.name, parent: entity.parent }))).toEqual([
        { id: 2, name: 'Body', parent: null }, { id: 3, name: 'Badge', parent: 2 },
      ]);
    } finally {
      assets.releaseAll();
    }
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

// The importer writes the atlas as a SIBLING file name, resolved against the
// document — not as a project path.
const esenv = JSON.stringify({
  version: 1, irradiance: new Array(27).fill(0), specular: 'sky_env.png', sky: 'sky_sky.png',
  faceSize: 8, mipCount: 1, maxRange: 8,
});

// A layer's clip is named NOWHERE else — not by the scene, not by the base
// machine. A rewriter that walks `states` and calls that the controller stages
// this one with its authored ref, and the layer is silent in the package only.
const controller = JSON.stringify({
  version: 2, parameters: [], initialState: 'Idle',
  states: [
    { name: 'Idle', clip: 'idle.esanim', loop: true, transitions: [] },
    { name: 'Walk', motion: { kind: 'blend1d', parameter: 'speed', thresholds: [
      { value: 0, motion: { kind: 'sprite', clip: './idle.esanim' } },
      { value: 1, motion: { kind: 'sprite', clip: 'registered' } },
    ] }, transitions: [] },
  ],
  layers: [{
    name: 'Upper', initialState: 'Wave',
    states: [{
      name: 'Wave', transitions: [],
      // A SIBLING name, which is what the editor writes and what staging then
      // moves out from under — the same shape the environment's atlas has.
      motion: { kind: 'timeline', clip: 'wave.estimeline', loop: false },
    }],
  }],
});

const layerClip = JSON.stringify({
  version: '1.2', type: 'timeline', duration: 1, wrapMode: 'once', tracks: [
    { type: 'sequence', clips: [{ start: 0, duration: 1, timeline: './nested/wave.estimeline' }] },
  ],
});

// A bitmap font is TEXT, and names its page image the way a spine atlas does:
// as a sibling, resolved against the .fnt's own directory at load.
const fnt = [
  'info face="tiny" size=8',
  'common lineHeight=8 base=8 scaleW=16 scaleH=8 pages=1',
  'page id=0 file="tiny.png"',
  'chars count=1',
  'char id=65 x=0 y=0 width=8 height=8 xoffset=0 yoffset=0 xadvance=8 page=0 chnl=15',
  '',
].join('\n');

const clip = JSON.stringify({
  version: '1.2', name: 'idle', fps: 8,
  frames: [{ texture: 'frame0.png', duration: 1 }],
});

// The scene names the environment and the controller, and NOTHING else.
const scene = JSON.stringify({
  version: '1.0', name: 'm',
  entities: [
    {
      id: 1, name: 'Sky', parent: null, children: [],
      components: [{ type: 'Light', data: { type: 2, environment: 'assets/env/sky.esenv' } }],
    },
    {
      id: 2, name: 'Actor', parent: null, children: [],
      components: [{ type: 'UIController', data: { controller: 'assets/anim/player.esanimator' } }],
    },
    {
      id: 3, name: 'Label', parent: null, children: [],
      components: [{ type: 'BitmapText', data: { text: 'A', font: 'assets/fonts/tiny.fnt' } }],
    },
    {
      id: 4, name: 'OldLabel', parent: null, children: [],
      components: [{ type: 'BitmapText', data: { text: 'B', font: 'assets/fonts/old.fnt' } }],
    },
    {
      id: 5, name: 'Fur', parent: null, children: [],
      components: [{ type: 'Groom', data: { groom: `@uuid:${GROOM}` } }],
    },
  ],
});

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'estella-docrefs-'));
  writeAsset('assets/env/sky_env.png', 'texture', SPECULAR, 'PNG');
  writeAsset('assets/env/sky_sky.png', 'texture', SKY, 'PNG');
  writeAsset('assets/env/sky.esenv', 'environment', ESENV, esenv);
  writeAsset('assets/anim/frame0.png', 'texture', FRAME, 'PNG');
  writeAsset('assets/anim/idle.esanim', 'animclip', CLIP, clip);
  writeAsset('assets/anim/wave.estimeline', 'animation', LAYER_CLIP, layerClip);
  writeAsset('assets/anim/nested/wave.estimeline', 'animation', CHILD_CLIP, JSON.stringify({ version: '1.3', tracks: [
    { type: 'audio', events: [{ time: 0, clip: 'voice.ogg' }] },
    { type: 'spawn', clips: [{ start: 0, duration: 1, prefab: './actor.esprefab' }] },
  ] }));
  writeAsset('assets/anim/nested/voice.ogg', 'audio', CHILD_SOUND, 'sound payload');
  writeAsset('assets/anim/nested/actor.esprefab', 'prefab', CHILD_PREFAB, JSON.stringify({
    version: '2', rootEntityId: 'actor', entities: [{ prefabEntityId: 'actor', name: 'Actor', parent: null, children: [], components: [] }],
  }));
  writeAsset('assets/anim/player.esanimator', 'animatorcontroller', CONTROLLER, controller);
  writeAsset('assets/fonts/tiny.png', 'texture', FNT_PAGE, 'PNG');
  writeAsset('assets/fonts/tiny.fnt', metaTypeForExt('.fnt')!, FNT, fnt);
  writeAsset('assets/fonts/old.png', 'texture', OLD_FNT_PAGE, 'PNG');
  writeAsset('assets/fonts/old.fnt', 'bitmapFont', OLD_FNT, fnt.replace('tiny.png', 'old.png'));
  writeAsset('assets/fur/fur.escurves', metaTypeForExt('.escurves')!, CURVES, new Uint8Array([1, 2, 3, 4]));
  writeAsset('assets/fur/fur_Cards.esmesh', 'mesh', CARDS_MESH, new Uint8Array([5, 6, 7, 8]));
  writeAsset('assets/fur/fur_Cards.esmaterial', 'material', CARDS_MATERIAL, JSON.stringify({ version: '1.0', type: 'material', shader: 'builtin:hair', properties: {} }));
  writeAsset('assets/fur/fur.esgroom', metaTypeForExt('.esgroom')!, GROOM, groom);
  writeAsset('assets/scenes/main.esscene', 'scene', SCENE, scene);
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('assets named only inside another document are cooked', () => {
  it('ships the literal sibling texture and the ordinary URL-suffixed project texture as distinct flipbook frames', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'estella-flipbook-names-'));
    try {
      const clip = 'assets/anim/walk.esanim';
      const scene = 'assets/main.esscene';
      const day = 'frame.png';
      const night = 'assets/anim/frame.png#night.png';
      const dayPng = encodeRgbaPng(1, 1, new Uint8Array([255, 192, 0, 255]));
      const nightPng = encodeRgbaPng(1, 1, new Uint8Array([0, 0, 255, 255]));
      writeAsset(day, 'texture', FRAME, dayPng, project);
      writeAsset(night, 'texture', FNT_PAGE, nightPng, project);
      writeAsset(clip, 'animclip', CLIP, JSON.stringify({ fps: 8, frames: [
        { texture: 'frame.png#night.png' }, { texture: 'frame.png?v=2' },
      ] }), project);
      writeAsset(scene, 'scene', SCENE, JSON.stringify({ version: '1.0', name: 'Walk', entities: [
        { id: 1, parent: null, children: [], components: [{ type: 'SpriteAnimator', data: { clip } }] },
      ] }), project);
      const cooked = await cookAssets(project, { entryScenes: [scene], outDir: 'build', contentAddressed: true });
      expect(cooked.ok, [...cooked.failed, ...cooked.warnings].join('\n')).toBe(true);
      const model = ManifestModel.fromJson(JSON.parse(await buildAddressableManifest(cooked.outDir)));
      const catalog = Catalog.empty().withManifestLabels(model);
      for (const [ref, png] of [['frame.png#night.png', nightPng], ['frame.png?v=2', dayPng]] as const) {
        const pathRef = catalog.resolveDocumentRef(clip, ref);
        expect(readFileSync(path.join(cooked.outDir, model.recordForRef(pathRef)!.asset.path))).toEqual(Buffer.from(png));
      }
    } finally { rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });

  it.each(['png', 'ktx2'] as const)('keeps whole and cropped flipbook frames at authored size after Max Size reduces the exported %s', async format => {
    const project = mkdtempSync(path.join(tmpdir(), 'estella-flipbook-size-'));
    try {
      const clipPath = 'assets/anim/idle.esanim';
      const framePath = 'assets/anim/frame0.png';
      const scenePath = 'assets/main.esscene';
      writeAsset(framePath, 'texture', FRAME, encodeRgbaPng(64, 32, new Uint8Array(64 * 32 * 4).fill(255)), project);
      writeFileSync(path.join(project, `${framePath}.meta`), JSON.stringify({
        uuid: FRAME, version: '2.0', type: 'texture', importer: { maxSize: 32, compress: 'on' },
      }));
      writeAsset(clipPath, 'animclip', CLIP, JSON.stringify({
        version: '1.2', fps: 8, frameSizing: 'frame', frames: [
          { texture: 'frame0.png', duration: 1, offset: { x: 16, y: 0 } },
          { texture: './frame0.png', duration: 1, atlasFrame: { x: 32, y: 0, width: 32, height: 16, pageWidth: 64, pageHeight: 32 } },
        ],
      }), project);
      writeAsset(scenePath, 'scene', SCENE, JSON.stringify({ version: '1.0', name: 'Sprite', entities: [
        { id: 1, parent: null, children: [], components: [{ type: 'SpriteAnimator', data: { clip: clipPath } }] },
      ] }), project);

      const cooked = await cookAssets(project, {
        entryScenes: [scenePath], outDir: 'build', contentAddressed: true, resizeTextures: true, compressTextures: format === 'ktx2',
      });
      expect(cooked.ok).toBe(true);
      const manifest = JSON.parse(await buildAddressableManifest(cooked.outDir)) as AddressableManifest;
      const model = ManifestModel.fromJson(manifest);
      const stagedFrame = model.recordForRef(framePath)!.asset.path;
      const pixels = readFileSync(path.join(cooked.outDir, stagedFrame));
      const size = format === 'ktx2' ? readKtx2Layout(pixels)! : pngDimensions(pixels);
      expect(stagedFrame).toMatch(new RegExp(`\\.${format}$`));
      expect(size).toMatchObject({ width: 32, height: 16 });
      const ctx = {
        catalog: Catalog.empty().withManifestLabels(model),
        sourceAddressOf: (ref: string) => model.recordForRef(ref)!.asset.address ?? ref,
        loadText: async (stagedPath: string) => readFileSync(path.join(cooked.outDir, stagedPath), 'utf8'),
        acquireTexture: async (ref: string) => ({
          value: { handle: ref === framePath ? 1 : 0, width: size.width, height: size.height },
        }),
      } as LoadContext;
      const clip = await new AnimClipAssetLoader().registry.prepare(model.recordForRef(clipPath)!.asset.path, ctx);
      expect(clip.published).toMatchObject({ frames: [
        { texture: 1, size: { x: 64, y: 32 }, pivot: { x: 0.25, y: 0.5 } },
        { texture: 1, size: { x: 32, y: 16 }, uvOffset: { x: 0.5, y: 0.5 }, uvScale: { x: 0.5, y: 0.5 } },
      ] });
    } finally { rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });

  it.each(['bitmap-font', 'label-atlas'])('ships a %s wrapper with its metrics and page', async type => {
    const project = mkdtempSync(path.join(tmpdir(), 'estella-bmfont-refs-'));
    try {
      const wrapper = 'assets/hud/font.bmfont';
      const metrics = 'assets/hud/metrics/face.fnt';
      const field = type === 'label-atlas' ? 'generatedFnt' : 'fntFile';
      const other = field === 'generatedFnt' ? 'fntFile' : 'generatedFnt';
      const fontType = metaTypeForExt('.fnt')!;
      writeAsset(wrapper, fontType, FNT, JSON.stringify({ type, [field]: './metrics/face.fnt', [other]: '../unused.fnt' }), project);
      writeAsset(metrics, fontType, OLD_FNT, fnt, project);
      writeAsset('assets/unused.fnt', fontType, OLD_FNT_PAGE, fnt, project);
      writeAsset('assets/hud/metrics/tiny.png', 'texture', FNT_PAGE, encodeRgbaPng(1, 1, new Uint8Array([255, 255, 255, 255])), project);
      const entry = 'assets/scenes/main.esscene';
      writeAsset(entry, 'scene', SCENE, JSON.stringify({ version: '1.0', name: 'HUD', entities: [
        { id: 1, name: 'HUD', parent: null, children: [], components: [{ type: 'BitmapText', data: { font: `@uuid:${FNT}` } }] },
      ] }), project);

      const { index } = await scanAssetDatabase(project, { write: false });
      expect(index.deps[FNT]).toEqual([OLD_FNT]);
      expect(index.deps[OLD_FNT]).toEqual([FNT_PAGE]);
      const cooked = await cookAssets(project, { entryScenes: [entry], outDir: 'build', contentAddressed: true });
      expect(cooked.ok).toBe(true);
      expect(cooked.included.slice().sort()).toEqual([SCENE, FNT, OLD_FNT, FNT_PAGE].sort());
      const staged = JSON.parse(readFileSync(cooked.manifestPath!, 'utf8')).entries as Array<{ uuid: string; path: string }>;
      const read = (uuid: string) => readFileSync(path.join(cooked.outDir, staged.find(row => row.uuid === uuid)!.path), 'utf8');
      expect(JSON.parse(read(FNT))).toMatchObject({ [field]: metrics, [other]: '../unused.fnt' });
      expect(read(OLD_FNT)).toContain('file="assets/hud/metrics/tiny.png"');
    } finally { rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });

  it('links environment → its reflection atlas, resolved as a sibling', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[ESENV]).toContain(SPECULAR);
  });

  it('links a bitmap font → the page image it names', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[FNT]).toContain(FNT_PAGE);
  });

  it('links a bitmap font whose .meta carries the type it was minted with before the rename', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[OLD_FNT]).toContain(OLD_FNT_PAGE);
  });

  it('links animator controller → the clip its state plays', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[CONTROLLER]).toContain(CLIP);
    expect(index.deps[CLIP]).toEqual([FRAME]);
  });

  it('cooks the groom’s strand and card materials even when their indexed paths have no extension', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'estella-groom-refs-'));
    const put = (file: string, type: string, id: string, data: string | Uint8Array) => writeAsset(file, type, id, data, project);
    const entry = 'assets/main.esscene';
    try {
      put(entry, 'scene', SCENE, JSON.stringify({ version: 4, entities: [{ id: 1, parent: null, children: [],
        components: [{ type: 'Groom', data: { groom: `@uuid:${GROOM}` } }],
      }] }));
      put('assets/hair/actor.esgroom', 'groom', GROOM, JSON.stringify({ version: 1, type: 'groom', curves: 'geometry',
        groups: [{ material: 'strands' }], cards: { mesh: './cardMesh', material: './cards' }, editorNote: 'unused.esmaterial',
      }));
      put('assets/hair/geometry', metaTypeForExt('.escurves')!, CURVES, new Uint8Array([1, 2, 3, 4]));
      put('assets/hair/cardMesh', 'mesh', CARDS_MESH, new Uint8Array([5, 6, 7, 8]));
      const surface = (texture: string) => JSON.stringify({ type: 'material', shader: 'builtin:hair', properties: { mainTex: texture } });
      put('assets/hair/strands', 'material', 'strands', surface('strands.png'));
      put('assets/hair/cards', 'material', CARDS_MATERIAL, surface('cards.png'));
      put('assets/hair/unused.esmaterial', 'material', 'unused', surface('strands.png'));
      const image = encodeRgbaPng(1, 1, new Uint8Array([128, 128, 255, 255]));
      put('assets/hair/strands.png', 'texture', 'strand-map', image);
      put('assets/hair/cards.png', 'texture', 'card-map', image);

      const { index } = await scanAssetDatabase(project, { write: false });
      expect(index.deps[GROOM]).toEqual([CURVES, CARDS_MESH, CARDS_MATERIAL, 'strands'].sort());
      const cooked = await cookAssets(project, { entryScenes: [entry], outDir: 'build', contentAddressed: true });
      expect(cooked.ok, cooked.warnings.join('\n')).toBe(true);
      expect(cooked.included.slice().sort()).toEqual([SCENE, GROOM, CURVES, CARDS_MESH, CARDS_MATERIAL, 'strands', 'strand-map', 'card-map'].sort());
      const files = JSON.parse(readFileSync(cooked.manifestPath!, 'utf8')).entries as { uuid: string; path: string }[];
      const staged = JSON.parse(readFileSync(path.join(cooked.outDir, files.find(file => file.uuid === GROOM)!.path), 'utf8'));
      expect(staged).toMatchObject({ curves: 'assets/hair/geometry', groups: [{ material: 'assets/hair/strands' }],
        cards: { mesh: 'assets/hair/cardMesh', material: 'assets/hair/cards' }, editorNote: 'unused.esmaterial' });
    } finally { rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });

  it.each([
    ['Sprite', 'path'], ['MeshRenderer', 'path'],
    ['Sprite', 'uuid'], ['MeshRenderer', 'uuid'],
  ])('cooks only material dependency fields for %s with %s references', async (type, refs) => {
    const projectRoot = mkdtempSync(path.join(tmpdir(), 'estella-material-refs-'));
    const scene = 'assets/main.esscene';
    const child = 'assets/mats/child.esmaterial', base = 'assets/mats/base';
    const detail = 'assets/mats/detail', shader = 'assets/shaders/model';
    const put = (rel: string, type: string, uuid: string, body: string | Uint8Array) => writeAsset(rel, type, uuid, body, projectRoot);
    try {
      put(scene, 'scene', SCENE, JSON.stringify({ version: 4, entities: [{ id: 1, parent: null, children: [],
        components: [{ type, data: { material: child } }],
      }] }));
      put(child, 'material', 'child', JSON.stringify({
        type: 'material', instanceOf: refs === 'uuid' ? '@uuid:base' : './base', shader: '../shaders/old.esshader', properties: {},
      }));
      put(base, 'material', 'base', JSON.stringify({
        type: 'material', shader: refs === 'uuid' ? '@uuid:shader' : '../shaders/model', name: 'unused.png',
        properties: { mainTex: 'detail', tint: { r: 1, description: 'unused.png' } },
      }));
      put(shader, 'shader', 'shader', '#pragma shader "Model"');
      put('assets/shaders/old.esshader', 'shader', 'old-shader', '#pragma shader "Old"');
      const image = encodeRgbaPng(1, 1, new Uint8Array([128, 128, 255, 255]));
      put(detail, 'texture', 'detail', image);
      put('assets/mats/unused.png', 'texture', 'unused', image);
      put('detail', 'texture', 'unrelated', image);

      const fresh = (await scanAssetDatabase(projectRoot, { write: false })).index;
      expect(fresh.deps.child).toEqual(['base']);
      expect(fresh.deps.base).toEqual(['detail', 'shader']);
      const cachePath = path.join(projectRoot, '.esengine/cache/ref-candidates.json');
      const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
      cache.files[child].c.push('../shaders/old.esshader');
      cache.files[base].c.push('unused.png');
      writeFileSync(cachePath, JSON.stringify({ ...cache, version: 6 }));
      const { index } = await scanAssetDatabase(projectRoot, { write: false });
      expect(index.deps.child).toEqual(['base']);
      expect(index.deps.base).toEqual(['detail', 'shader']);

      const cooked = await cookAssets(projectRoot, { entryScenes: [scene], outDir: 'output', contentAddressed: true });
      expect(cooked.ok, cooked.warnings.join('\n')).toBe(true);
      expect(cooked.included.sort()).toEqual([SCENE, 'base', 'child', 'detail', 'shader'].sort());
      const manifest = JSON.parse(readFileSync(cooked.manifestPath!, 'utf8')) as { entries: { uuid: string; path: string }[] };
      const stored = (id: string) => readFileSync(path.join(cooked.outDir, manifest.entries.find(e => e.uuid === id)!.path));
      expect(JSON.parse(stored('child').toString())).toMatchObject({
        instanceOf: refs === 'uuid' ? '@uuid:base' : base, shader: '../shaders/old.esshader',
      });
      expect(JSON.parse(stored('base').toString())).toMatchObject({
        shader: refs === 'uuid' ? '@uuid:shader' : shader, properties: { mainTex: detail },
      });
      expect(stored('detail')).toEqual(Buffer.from(image));
    } finally {
      rmSync(projectRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('ships a controller and nested clips selected by older explicit keys and mixed-case paths', async () => {
    const testRoot = mkdtempSync(path.join(tmpdir(), 'estella-indexed-motions-'));
    const put = (rel: string, uuid: string, type: string, data: unknown) => {
      const file = path.join(testRoot, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(data));
      writeFileSync(file + '.meta', JSON.stringify({ version: '2.0', uuid, type, importer: {} }));
    };
    try {
      put('assets/main.esscene', SCENE, 'scene', { version: '1.0', name: 'Actor', entities: [{
        id: 1, name: 'Actor', parent: null, children: [], components: [
          { type: 'Animator', data: { controller: '@uuid:PLAYER' } },
          { type: 'TimelinePlayer', data: { timeline: 'anim/code.pose' } },
        ],
      }] });
      put('assets/anim/player.EsAnimator', 'player', 'animatorcontroller', {
        version: 2, parameters: [], initialState: 'Idle', states: [{ name: 'Idle', transitions: [],
          motion: { kind: 'blend1d', parameter: 'speed', thresholds: [
            { value: 0, motion: { kind: 'sprite', clip: '@uuid:IDLE' } },
            { value: 1, motion: { kind: 'timeline', clip: './walk.EsTimeline' } },
            { value: 2, motion: { kind: 'timeline', clip: 'code.pose' } },
            { value: 3, motion: { kind: 'timeline', clip: 'Poses' } },
          ] },
        }],
      });
      put('assets/anim/idle.esanim', 'idle', 'animclip', { version: '1.2', frames: [] });
      put('assets/anim/walk.EsTimeline', LAYER_CLIP, 'animation', { version: 1, tracks: [] });
      put('assets/anim/code.pose', 'unrelated', 'material', { version: '1.0', shader: 'builtin:standard' });
      put('assets/anim/Poses', 'pose', 'animation', { version: 1, tracks: [] });
      const { index } = await scanAssetDatabase(testRoot, { write: false });
      expect(index.deps[SCENE]).toEqual(['player']);
      expect(index.deps.player).toEqual([LAYER_CLIP, 'idle', 'pose'].sort());
      const cachePath = path.join(testRoot, '.esengine/cache/ref-candidates.json');
      const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
      cache.files['assets/anim/player.EsAnimator'].c = ['@uuid:IDLE'];
      writeFileSync(cachePath, JSON.stringify({ ...cache, version: 3 }));
      const rescanned = await scanAssetDatabase(testRoot, { write: false });
      expect(rescanned.index.deps.player).toEqual(index.deps.player);
      const cooked = await cookAssets(testRoot, { entryScenes: ['assets/main.esscene'], outDir: 'output', contentAddressed: true });
      expect(cooked.ok).toBe(true);
      expect(cooked.inclusion['assets/anim/code.pose']).toBeUndefined();
      expect(cooked.included.sort()).toEqual([SCENE, 'player', 'idle', LAYER_CLIP, 'pose'].sort());
      const manifest = JSON.parse(readFileSync(cooked.manifestPath!, 'utf8')) as { entries: { uuid: string; path: string }[] };
      const controller = manifest.entries.find(e => e.uuid === 'player')!;
      const stored = JSON.parse(readFileSync(path.join(cooked.outDir, controller.path), 'utf8'));
      expect(stored.states[0].motion.thresholds.map((s: { motion: { clip: string } }) => s.motion.clip))
        .toEqual(['@uuid:IDLE', 'assets/anim/walk.EsTimeline', 'code.pose', 'assets/anim/Poses']);
    } finally {
      rmSync(testRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('links it to the clip only a LAYER plays', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[CONTROLLER]).toContain(LAYER_CLIP);
    expect(index.deps[LAYER_CLIP]).toEqual([CHILD_CLIP]);
  });

  it('ships both, and the clip\'s own frame through it', async () => {
    const res = await cookAssets(root, { entryScenes: ['assets/scenes/main.esscene'], outDir: 'build' });
    expect(res.ok).toBe(true);
    expect(res.included).toEqual(expect.arrayContaining([SCENE, ESENV, SPECULAR, CONTROLLER, CLIP, LAYER_CLIP, CHILD_CLIP, FRAME, FNT, FNT_PAGE, OLD_FNT, OLD_FNT_PAGE, GROOM, CURVES, CARDS_MESH, CARDS_MATERIAL]));
    expect(res.unused).toEqual([]);
  });

  it('loads the audio and prefab named by a staged nested timeline through its authored catalog address', async () => {
    const cooked = await cookAssets(root, {
      entryScenes: ['assets/scenes/main.esscene'], outDir: 'build-timeline-refs', contentAddressed: true,
    });
    expect(cooked.ok, cooked.failed.join('\n')).toBe(true);
    expect(cooked.included).toEqual(expect.arrayContaining([CHILD_CLIP, CHILD_SOUND, CHILD_PREFAB]));
    const model = ManifestModel.fromJson(JSON.parse(await buildAddressableManifest(cooked.outDir)));
    const assets = Assets.create({ manifest: model, module: null, backend: {
      resolveUrl: ref => ref,
      fetchText: async file => readFileSync(path.join(cooked.outDir, file), 'utf8'),
      fetchBinary: async () => new ArrayBuffer(0),
    } });
    assets.register(new TimelineAssetLoader());
    try {
      const lease = await assets.acquireTyped('timeline', `@uuid:${LAYER_CLIP}`);
      const child = assets.resolveRegistryAsset<PublishedTimeline>('timeline', `@uuid:${CHILD_CLIP}`)!;
      expect(child.asset.tracks).toMatchObject([
        { events: [{ clip: 'assets/anim/nested/voice.ogg' }] },
        { clips: [{ prefab: 'assets/anim/nested/actor.esprefab' }] },
      ]);
      expect(child.prefabs?.has('assets/anim/nested/actor.esprefab')).toBe(true);
      lease.release();
    } finally { assets.releaseAll(); }
  });

  it('keeps identical world rule files bound to their own models and plant parts through export', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'estella-world-rule-refs-'));
    const worlds = [['north', '10000000-0000-4000-8000-000000000001'], ['south', '10000000-0000-4000-8000-000000000002']] as const;
    const document = JSON.stringify({ id: 'test:woods', versions: [1], biomes: [],
      recipes: [{ id: 'grove', version: 1, anchor: { id: 'rock', footprint: 1, mesh: './rock.esmesh' },
        members: [{ id: 'tree', footprint: 2, plant: 'oak' }] }],
      layers: [{ id: 'woods', spacing: 10, drawDistance: 30 }],
      plants: { oak: { drawDistance: 20, farDistance: 40, parts: [{ mesh: 'tree.esmesh' }], far: [{ mesh: './card.esmesh' }] } },
    });
    const scenePath = 'assets/main.esscene';
    const modelPaths = new Set<string>();
    try {
      for (const [name, id] of worlds) {
        const folder = `assets/${name}`;
        writeAsset(`${folder}/woods.esworld`, 'world-rules', id, document, project);
        for (const [i, model] of ['rock', 'tree', 'card'].entries()) {
          const file = `${folder}/${model}.esmesh`;
          modelPaths.add(file);
          writeAsset(file, 'mesh', `${id.slice(0, -2)}${name === 'north' ? 1 : 2}${i}`, `${name}/${model}`, project);
        }
      }
      writeAsset(scenePath, 'scene', SCENE, JSON.stringify({ version: '1.0', name: 'Woods', entities: worlds.map(([, id], i) => ({
        id: i + 1, parent: null, children: [], components: [{ type: 'WorldGen', data: { rules: `@uuid:${id}` } }],
      })) }), project);
      const check = async (assets: Assets, fileRef: (name: string, id: string) => string) => {
        assets.register(new WorldRulesAssetLoader());
        try {
          const leases = await Promise.all(worlds.map(([name, id]) => assets.acquireTyped<WorldRules>('world-rules', fileRef(name, id))));
          for (const [i, [name]] of worlds.entries()) {
            const { recipes, plants } = leases[i]!.value;
            expect(recipes[0]?.anchor.mesh).toBe(`assets/${name}/rock.esmesh`);
            expect(plants?.oak?.parts[0]?.mesh).toBe(`assets/${name}/tree.esmesh`);
            expect(plants?.oak?.far[0]?.mesh).toBe(`assets/${name}/card.esmesh`);
          }
        } finally { assets.releaseAll(); }
      };
      const backend = (dir: string) => ({ resolveUrl: (ref: string) => ref,
        fetchText: async (file: string) => readFileSync(path.join(dir, file), 'utf8'), fetchBinary: async () => new ArrayBuffer(0) });
      const preview = Assets.create({ module: null, backend: backend(project) });
      preview.setAssetRefResolver(ref => ref, ref => modelPaths.has(ref) ? 'mesh' : undefined);
      await check(preview, name => `assets/${name}/woods.esworld`);

      const cooked = await cookAssets(project, { entryScenes: [scenePath], outDir: 'build', contentAddressed: true });
      expect(cooked.ok, cooked.failed.join('\n')).toBe(true);
      const manifest = ManifestModel.fromJson(JSON.parse(await buildAddressableManifest(cooked.outDir)));
      for (const file of modelPaths) expect(manifest.recordForRef(file)?.asset.path).toBeDefined();
      await check(Assets.create({ manifest, module: null, backend: backend(cooked.outDir) }), (_name, id) => `@uuid:${id}`);
    } finally { rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });

  // Shipping the atlas is only half of it: content-addressed staging moves the
  // document away from its sibling, so a ref left as-authored resolves to nothing
  // and the reflection is silently lost. The staged copy must name the asset.
  it('rewrites the staged environment\'s sibling ref to a path the package has', async () => {
    const res = await cookAssets(root, {
      entryScenes: ['assets/scenes/main.esscene'], outDir: 'build-ca', contentAddressed: true,
    });
    expect(res.ok).toBe(true);
    const manifest = JSON.parse(readFileSync(res.manifestPath!, 'utf8')) as {
      entries: Array<{ uuid: string; path: string; sourcePath: string }>;
    };
    const env = manifest.entries.find((e) => e.uuid === ESENV)!;
    const staged = JSON.parse(readFileSync(path.join(res.outDir, env.path), 'utf8')) as { specular: string; sky: string };
    expect(staged.specular).toBe('assets/env/sky_env.png');
    expect(manifest.entries.some((e) => e.sourcePath === staged.specular)).toBe(true);
    // The sky it draws is the same kind of sibling, and lost the same way.
    expect(staged.sky).toBe('assets/env/sky_sky.png');
    expect(manifest.entries.some((e) => e.sourcePath === staged.sky)).toBe(true);

    // The bitmap font says the same thing in text rather than JSON.
    const font = manifest.entries.find((e) => e.uuid === FNT)!;
    const stagedFnt = readFileSync(path.join(res.outDir, font.path), 'utf8');
    expect(stagedFnt).toContain('file="assets/fonts/tiny.png"');

    // A layer's clip is staged under a name the package has, same as the base
    // machine's. Left as authored it resolves to nothing and the layer poses
    // nothing — in the build only, the editor serving the whole project.
    const ctrl = manifest.entries.find((e) => e.uuid === CONTROLLER)!;
    const stagedCtrl = JSON.parse(readFileSync(path.join(res.outDir, ctrl.path), 'utf8')) as {
      states: { clip?: string; motion?: { thresholds: { motion: { clip: string } }[] } }[];
      layers: { states: { motion: { clip: string } }[] }[];
    };
    const [idle, walk] = stagedCtrl.states;
    expect(idle!.clip).toBe('assets/anim/idle.esanim');
    expect(walk!.motion!.thresholds.map(stop => stop.motion.clip)).toEqual(['assets/anim/idle.esanim', 'registered']);
    const layerRef = stagedCtrl.layers[0]!.states[0]!.motion.clip;
    expect(layerRef).toBe('assets/anim/wave.estimeline');
    expect(manifest.entries.some((e) => e.sourcePath === layerRef)).toBe(true);

    // A groom's curves are the same kind of sibling: left as authored, the strands 404 in the package.
    const fur = manifest.entries.find((e) => e.uuid === GROOM)!;
    const stagedGroom = JSON.parse(readFileSync(path.join(res.outDir, fur.path), 'utf8')) as { curves: string; cards: { mesh: string; material: string } };
    expect(stagedGroom.curves).toBe('assets/fur/fur.escurves');
    expect(stagedGroom.cards).toMatchObject({ mesh: 'assets/fur/fur_Cards.esmesh', material: 'assets/fur/fur_Cards.esmaterial' });
    expect(manifest.entries.some((e) => e.sourcePath === stagedGroom.curves)).toBe(true);

    // And the package is self-consistent: nothing it staged names a path it lacks.
    expect(res.warnings.filter((w) => /does not carry/.test(w))).toEqual([]);
  });

  // The mirror image: a `builtin:` ref names code, so the package is right not to
  // carry it. It has to reach the runtime spelled as authored — rewritten toward a
  // path, it would resolve to a file nothing ever staged.
  it('leaves a built-in mesh ref alone rather than calling it dangling', async () => {
    const lone = mkdtempSync(path.join(tmpdir(), 'estella-builtin-'));
    const prev = root;
    root = lone;
    try {
      writeAsset('assets/scenes/main.esscene', 'scene', SCENE, JSON.stringify({
        version: '1.0', name: 'm',
        entities: [{
          id: 1, name: 'Cube', parent: null, children: [],
          components: [{ type: 'MeshRenderer', data: { mesh: 'builtin:cube', lit: true } }],
        }],
      }));
      const res = await cookAssets(lone, {
        entryScenes: ['assets/scenes/main.esscene'], outDir: 'build', contentAddressed: true,
      });
      expect(res.ok).toBe(true);
      expect(res.warnings.filter((w) => /does not carry/.test(w))).toEqual([]);
      const manifest = JSON.parse(readFileSync(res.manifestPath!, 'utf8')) as {
        entries: Array<{ uuid: string; path: string }>;
      };
      const staged = readFileSync(
        path.join(res.outDir, manifest.entries.find((e) => e.uuid === SCENE)!.path), 'utf8');
      expect(staged).toContain('builtin:cube');
    } finally {
      root = prev;
      rmSync(lone, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  // The backstop for the type nobody has wired up yet: whatever the document is,
  // a path it names that the package does not carry is a 404 waiting to happen.
  it('reports a staged document that names an asset the package lacks', async () => {
    const lone = mkdtempSync(path.join(tmpdir(), 'estella-dangling-'));
    const prev = root;
    root = lone;
    try {
      writeAsset('assets/env/gone.esenv', 'environment', ESENV, JSON.stringify({
        version: 1, irradiance: new Array(27).fill(0), specular: 'nowhere.png',
        faceSize: 8, mipCount: 1, maxRange: 8,
      }));
      writeAsset('assets/scenes/main.esscene', 'scene', SCENE, JSON.stringify({
        version: '1.0', name: 'm',
        entities: [{
          id: 1, name: 'Sky', parent: null, children: [],
          components: [{ type: 'Light', data: { type: 2, environment: 'assets/env/gone.esenv' } }],
        }],
      }));
      const res = await cookAssets(lone, { entryScenes: ['assets/scenes/main.esscene'], outDir: 'build' });
      expect(res.warnings.some((w) => /gone\.esenv: names 'nowhere\.png'/.test(w))).toBe(true);
    } finally {
      root = prev;
      rmSync(lone, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
