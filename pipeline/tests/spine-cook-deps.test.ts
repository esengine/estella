// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Regression: a Spine `.atlas` names its page image(s) as texture dependencies.
 *        The `.atlas` is a TEXT manifest (not JSON), so the dep scan must parse it and
 *        follow atlas → page image — otherwise the cook culls the texture and every
 *        ship target (playable/web/…) requests it as an external file and 404s it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scanAssetDatabase } from '../src/assets/assetDb';
import { cookAssets } from '../src/assets/cookAssets';

let root: string;

const PAGE_TEX = '11111111-1111-4111-8111-111111111111';
const ATLAS = '22222222-2222-4222-8222-222222222222';
const SKEL = '33333333-3333-4333-8333-333333333333';
const SCENE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOT_TEX = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DECOY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DRAGONBONES_ATLAS = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const UNQUALIFIED_ATLAS = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ROOTED_ATLAS = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const DRAGONBONES_SKEL = '00000000-0000-4000-8000-000000000001';
const DRAGONBONES_SCENE = '00000000-0000-4000-8000-000000000002';

function writeAsset(rel: string, type: string, uuid: string, body: string | Uint8Array = ''): void {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, body);
  writeFileSync(`${abs}.meta`, JSON.stringify({ uuid, version: '2.0', type, importer: {} }));
}

// A spine atlas: the page image name sits at column 0, its region properties indented.
// The page ref (`hero.png`) is relative to the atlas file (a sibling under assets/spine/).
const atlas = [
  'hero.png',
  '\tsize: 64, 64',
  '\tfilter: Linear, Linear',
  'region',
  '\tbounds: 0, 0, 32, 32',
  '',
].join('\n');

// The scene references BOTH the skeleton and the atlas (SpineAnimation fields), the way
// discoverSceneAssets pairs them at runtime — so both are reachable directly.
const scene = JSON.stringify({
  version: '1.0', name: 'm',
  entities: [{
    id: 1, name: 'S', parent: null, children: [], components: [{
      type: 'SpineAnimation',
      data: { skeletonPath: 'assets/spine/hero.skel', atlasPath: 'assets/spine/hero.atlas' },
    }],
  }],
});

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'estella-spinecook-'));
  writeAsset('assets/spine/hero.png', 'texture', PAGE_TEX, 'PNG');
  writeAsset('assets/spine/hero.atlas', 'spine', ATLAS, atlas);
  writeAsset('assets/spine/hero.skel', 'spine', SKEL, new Uint8Array([1, 2, 3, 4]));
  writeAsset('assets/scenes/main.esscene', 'scene', SCENE, scene);
  writeAsset('other.png', 'texture', ROOT_TEX, 'ROOT');
  writeAsset('assets/spine/unqualified.atlas', 'spine', UNQUALIFIED_ATLAS, atlas.replace('hero.png', 'other.png'));
  writeAsset('assets/spine/rooted.atlas', 'spine', ROOTED_ATLAS, atlas.replace('hero.png', '/other.png'));
  writeAsset('assets/spine/region.png', 'texture', DECOY, 'DECOY');
  writeAsset('assets/spine/hero_tex.json', 'dragonbones', DRAGONBONES_ATLAS, JSON.stringify({
    imagePath: '.\\hero.png?revision=2',
    SubTexture: [{ name: 'region.png', x: 0, y: 0, width: 32, height: 32 }],
  }));
  writeAsset('assets/spine/hero_ske.json', 'dragonbones', DRAGONBONES_SKEL, '{"armature":[]}');
  writeAsset('assets/scenes/dragon.esscene', 'scene', DRAGONBONES_SCENE, JSON.stringify({
    version: '1.0', name: 'Dragon', entities: [{
      id: 1, name: 'Dragon', parent: null, children: [],
      components: [{ type: 'DragonBonesAnimation', data: {
        skeletonPath: '@uuid:' + DRAGONBONES_SKEL, atlasPath: '@uuid:' + DRAGONBONES_ATLAS,
      } }],
    }],
  }));
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('skeletal atlas page images are cooked dependencies', () => {
  it('links atlas → page image in the dep scan (a .atlas is text, not JSON)', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[ATLAS]).toContain(PAGE_TEX);
  });

  it('only ships a project-root image when the Spine atlas qualifies its path', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[UNQUALIFIED_ATLAS]).toBeUndefined();
    expect(index.deps[ROOTED_ATLAS]).toEqual([ROOT_TEX]);
  });

  it('ships the DragonBones imagePath without treating a region name as a texture', async () => {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.deps[DRAGONBONES_ATLAS]).toEqual([PAGE_TEX]);
    const res = await cookAssets(root, { entryScenes: ['assets/scenes/dragon.esscene'], outDir: 'dragon-build' });
    expect(res.ok, res.failed.join('\n')).toBe(true);
    expect(res.included).toEqual(expect.arrayContaining([DRAGONBONES_SCENE, DRAGONBONES_SKEL, DRAGONBONES_ATLAS, PAGE_TEX]));
    expect(res.unused).toContain(DECOY);
  });

  it('embeds the atlas page texture (reachable through the atlas — not culled)', async () => {
    const res = await cookAssets(root, { entryScenes: ['assets/scenes/main.esscene'], outDir: 'build' });
    expect(res.ok).toBe(true);
    expect(res.included).toEqual(expect.arrayContaining([SCENE, ATLAS, SKEL, PAGE_TEX]));
    expect(res.unused).not.toEqual(expect.arrayContaining([PAGE_TEX]));
  });
});
