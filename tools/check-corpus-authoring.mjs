// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  check-corpus-authoring.mjs — a shipped component somebody has authored.
 *
 * The corpus that ships to users — `examples/` plus the editor's `templates/` —
 * is the only place where a person can see a component the way they will meet
 * it: placed in a scene, its fields set in the Inspector, saved to a document.
 * A component with runtime tests and a docs page but no authored instance
 * anywhere has never had that path walked, and nothing noticed: the audio demo
 * named its clip in code for two years while `AudioSource`, the engine's own
 * audio component, appeared in no scene in the entire corpus.
 *
 * So the polarity is inverted, as in check-gizmo-coverage. DISCOVERY is the
 * engine's own registry — every authorable component, transient ones excepted,
 * since runtime readings are not authored. The EVIDENCE side answers itself:
 * a component a corpus document actually carries needs no entry here, and gains
 * one the moment an example is written. What must be answered by hand is the
 * remainder — every component the corpus has never authored:
 *
 *   authored     (not written here — a scene or prefab carries it)
 *   code-only    an example uses it from TypeScript, and code is its honest
 *                surface; say why authoring it would not be the demonstration
 *   structural   the editor refuses to add it at all (HIDDEN_COMPONENTS)
 *   derived      a system inserts it at runtime; in an authored document it
 *                would be a bug, not coverage
 *   owed         debt. A creator-facing component nothing in the corpus has
 *                ever authored. The reason is the work item, never an excuse
 *
 * The check runs both ways. A disposition that claims debt for a component the
 * corpus now authors fails ("promote it"), so paying it off is not something
 * one can do quietly; `code-only` fails when no example imports it, because an
 * accounting error and a real gap read identically from here.
 *
 * Run: node tools/check-corpus-authoring.mjs [--list]
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT, walkFiles } from './lib/repo.mjs';
import { corpusRoots } from './lib/sourceCensus.mjs';

const SNAPSHOT = path.join(ROOT, 'docs', 'astro', 'src', 'data', 'components.generated.json');
/** Where the editor decides what a person may add to an entity at all. */
const EDITOR_SCHEMA = path.join(ROOT, 'desktop', 'src', 'engine', 'schema.ts');
/** Every project directory that ships to users — the same two roots check-examples walks. */
const CORPUS_ROOTS = ['examples', 'templates'];

/**
 * The authored documents a component instance can live in. Nothing else can
 * carry one: a `.esanimator` names clips, a `.esbt` names behaviours, an
 * `.estileset` names tiles — none of them places a component on an entity.
 */
const INSTANCE_FORMATS = ['.esscene', '.esprefab'];

/**
 * Every other extension the corpus holds, and why a component instance cannot
 * be hiding in it. An extension in neither list fails — a format nobody
 * classified is one this reader is silently not reading, which is how a census
 * reports full coverage of a world smaller than the real one.
 */
const NOT_INSTANCE_FORMATS = {
  '.ts': 'example source — read separately, as the code-only evidence',
  '.esproject': 'project settings; it names scenes rather than entities',
  '.esanimator': 'an animator graph: states and transitions over clips',
  '.estimeline': 'a timeline: tracks over time, addressed to entities the scene owns',
  '.esanim': 'a clip: curves over time',
  '.esaudioevent': 'an audio event definition; source instances belong to scenes',
  '.esworld': 'world rules: biomes, recipes and layers as data; the WorldGen that names the file belongs to a scene',
  '.esterrainlayerinfo': 'named terrain weight and collision settings referenced by a Terrain',
  '.esphysmat': 'physics contact coefficients referenced by layer information',
  '.esspritelib': 'named pictures by category and label; a SpriteResolver names one, and the library places no component',
  '.esterrainlayer': 'a terrain layer: the textures one kind of ground is drawn with; the Terrain that lists it belongs to a scene',
  '.esavatar': 'how one rig spells the joints another rig\'s clips name',
  '.esmaterial': 'a material: shader + uniform values',
  '.esshader': 'shader source',
  '.esenv': 'an environment: sky, ambient and the HDR behind them',
  '.esprobes': 'a bake\'s answer at a grid of points: nine coefficients each',
  '.estileset': 'a tileset: tiles, collision shapes and terrain rules',
  '.eslocale': 'translated strings',
  '.esbt': 'a behaviour tree',
  '.esfsm': 'a state machine',
  '.esgraph': 'a script graph: events, an exec wire, and data wires between named verbs',
  '.esmesh': 'an import result, regenerated from the model beside it',
  '.esmodel': 'a model source: the steps that build a mesh and bake its maps; the MeshRenderer that draws the result belongs to a scene',
  '.inputmap': 'input actions and their bindings',
  '.tmj': 'a Tiled map; the engine derives RuntimeOnly entities from it',
  '.json': 'tsconfig / package metadata / user component schemas',
  '.meta': 'import settings for the file beside it',
  '.md': 'prose about the project, not the project',
  '.mjs': 'the project\'s own tooling',
  '.js': 'built output or a host shim',
  '.html': 'a page hosting the built game',
  '.gitignore': 'version control, not content',
  '.png': 'a texture',
  '.jpg': 'a texture',
  '.gif': 'a picture a README shows',
  '.svg': 'editable vector artwork; component instances belong to its consuming scene',
  '.ktx2': 'a compressed texture',
  '.hdr': 'an environment map',
  '.fnt': 'a bitmap font\'s metrics; the page beside it is a texture and what USES it is authored elsewhere',
  '.ttf': 'a font file; the Text that is set in it belongs to a scene or to the script that spawns it',
  '.esimage': 'a picture recipe: layers drawn into a texture; what shows the texture is authored elsewhere',
  '.essound': 'a sound recipe: layers made into a clip; the AudioSource or the script that plays it is authored elsewhere',
  '.esmusic': 'a music recipe: instruments and patterns made into a clip; what plays it is authored elsewhere',
  '.gltf': 'an imported model',
  '.glb': 'an imported model, binary',
  '.txt': 'prose or a licence beside the project, not the project',
  '.py': 'tooling beside the project, not the project',
  '.bin': 'model or compressed-asset payload',
  '.atlas': 'a Spine atlas, written by Spine',
  '.skel': 'a Spine skeleton, written by Spine',
  '.wav': 'audio content',
  '.mp4': 'video content',
  '.zip': 'a packaged fixture',
  '.wasm': 'a side module binary',
  '.proto': 'a wire schema; the TypeScript generated from it sits beside it and the code that sends it is read as source',
};

/**
 * Every component the corpus has never authored, and what that silence means.
 * Keyed by component name; value is [disposition, reason]. A component a scene
 * or prefab carries is NOT listed — the evidence answers for it.
 */
const DISPOSITION = {
  // — structural: the editor's HIDDEN_COMPONENTS refuses them. Not every hidden
  //   component is here — UIController, UIGear and EventBinding have an authoring
  //   panel of their own, and the corpus authors them through it. —
  Parent: ['structural'],
  Children: ['structural'],
  Name: ['structural'],

  // — derived: a system writes them; authored, they would be a bug —
  RuntimeOnly: ['derived', 'tags a world-only entity a system re-derives; scene serialization skips tagged entities, so authoring one would delete it on save'],
  NetGhost: ['derived', 'replication tags a remote proxy with it; the authority writes it, never the scene'],
  Planet: ['owed', 'authored by a game today (star-neighbors, a round planet from its own generator); an example that registers a planet provider is owed'],
  MeshInstances: ['derived', 'the foliage and world generation systems write it, one entity a kind and part of a cell; its places are data a system computes, not something a scene authors'],
  Stamina: ['owed', 'no example scene gives an actor a stamina bar to spend yet; the player of an action example with a dash or a dodge is where the first one goes'],
  UIMeter: ['owed', 'no example shows a health or stamina bar taking a hit yet; a HUD in an action example, whose bar keeps a ghost of the blow, is where the first one goes'],
  EffectLifetime: ['owed', 'no example spawns a one-shot effect yet; an impact spawned where a projectile hits, in a 3D example, is where the first one goes'],
  ParticleCollider: ['owed', 'no example has a GPU emitter bouncing off a shape yet; the particle-gpu scenes are where the first one goes'],
  XRController: ['owed', 'no example is played in a headset yet; a VR example where the player holds a lantern and points with the other hand is where the first one goes'],
  XRHead: ['owed', 'no example is played in a headset yet; the same VR example, with something worn on the head, is where the first one goes'],
  Waterfall: ['owed', 'no example has water falling off a lip yet; the terrain-and-water example, where a river meets a cliff, is where the first one goes'],
  Breakable: ['owed', 'no example scene breaks an object yet; a breakable crate in the physics-3d example is where the first one goes'],
  BuildPiece: ['owed', 'no example builds from pieces yet; a foundation, wall and roof prefab set in a 3D example is where the first one goes'],
  BuildSocket: ['owed', 'authored on the building pieces of an example, which none has yet (see BuildPiece)'],
  BuildGhost: ['derived', 'the Builder puts it on the see-through copy of the piece it is holding; a scene never authors one'],
  WindWake: ['owed', 'no example scene moves a body through grass yet; the wilds meadow, with its character walking through it, is where the first one goes'],
  WindBurst: ['owed', 'no example scene sets off a blast in a field of plants yet; the wilds meadow is where the first one goes'],
  Persistent: ['owed', 'esengine/persist marks what a game server keeps across restarts, and no example runs a server that restarts yet; multiplayer-arena\'s server, keeping its players\' pawns, is where the first one goes'],
  RememberState: ['owed', 'the corpus\'s streamed scenes cannot take it as they stand: third-person-3d and world-streaming-3d are fixtures whose verify-world-residency claims a cell comes back as authored (a blown Beacon returns at full health), and far-proxy-town\'s cells hold no game component a player changes; the first one goes on something taken or killed in a cell of a streamed game example'],
  Hitboxes: ['owed', 'no example scene authors a hitbox set yet; the first one goes in an example with melee combat'],
  WaterfallAnchor: ['owed', 'no example fixes a fall to a river yet; it goes with the first Waterfall in the terrain-and-water example'],
  GripProfile: ['owed', 'no example holds an object in its two hands yet; a character with a rifle is where the first one goes'],
  ScreenFade: ['owed', 'no example fades its screen yet; the camera-shots example, between its shots, is where the first one goes'],
  TimeDilation: ['owed', 'no example has a slow-motion beat yet; a timeline in the camera-shots example is where the first one goes'],
  CameraTargetGroup: ['owed', 'no example frames two players in one shot yet; a local two-player example is where the first one goes'],
  GroupFraming: ['owed', 'it goes with the first CameraTargetGroup, on the camera of a local two-player example'],
  CameraImpulseSource: ['owed', 'no example sets off an explosion the camera feels yet; a blast in the physics-3d example is where the first one goes'],
  CameraImpulseListener: ['owed', 'it goes with the first CameraImpulseSource, on the camera of the physics-3d example'],
  StateDrivenCamera: ['owed', 'no example switches cameras by a character’s animation state yet; third-person-3d, whose hero has an Animator, is where the first one goes'],
  PositionComposer: ['owed', 'no example frames its player with a composer yet; celestial-heights, whose cameras follow its player with a FollowTarget dead zone, is where the first one goes'],
  CameraDeoccluder: ['owed', 'no example has a follow camera among walls with 3D colliders yet (the ThirdPersonCamera of third-person-3d probes for itself); the first one goes on a tracking camera in a walled 3D example'],
  GripHolder: ['owed', 'no example holds an object in its two hands yet; a character with a rifle is where the first one goes'],
  GripPose: ['owed', 'no example holds a tool in a named pose yet; a character with something in its hand is where the first one goes'],
  GripSurface: ['owed', 'no example marks where a hand may take hold of a mesh yet; the character with a rifle that gets the first grip is where the first one goes'],
  GlobalIllumination2D: ['owed', 'no example lights its 2D scene by its emitters yet; lighting-2d, whose torch and walls are already there, is where the first one goes'],
  Emitter2D: ['owed', 'it goes with the first GlobalIllumination2D, as the torch\'s flame in lighting-2d'],
  UIWorldAnchor: ['owed', 'no example pins a HUD marker over a point in the 3D world yet; the first 3D example with an objective marker is where the first one goes'],
  VoxelTerrain: ['owed', 'no example digs in a volume yet; a small mine is where the first one goes'],
  GroundSkirt: ['owed', 'it goes round the first foundation an example builds (see BuildPiece)'],
  RoadDecal: ['owed', 'no example lays a road over a terrain yet; wilds is where the first one goes'],
  PlantProxy: ['derived', 'the plant interaction makes it for a plant near a contact, and takes it away again; a scene never holds one'],
  LODMember: ['derived', 'the Groom component makes it on the strands and cards it spawns, naming the LOD entity it also spawns; a scene could author one, but its group and sphere are what a system that knows the levels computes'],
  Groom: ['owed', 'no example has a furred or long-haired character yet; the groom-strands render fixture draws one, and an example gains one when a character is groomed'],
  GaussianSplat: ['owed', 'no example shows a captured person or object yet; the gaussian-splat render fixture draws a small cloud, and an example gains one with the first capture it ships'],
  FoliageContact: ['owed', 'no example has a character walking through plants yet; wilds gains one when it gets a player'],
  PlacedObject: ['derived', 'a generated world writes it on what it places for the game to interact with; authored, it would name a placement no rule made'],
  SceneOwner: ['derived', 'scene loading records which scene an entity came from; authoring it would claim an ownership the loader never granted'],

  // — code-only: an example demonstrates it from TypeScript, honestly —
  SpringBone: ['owed', 'no example carries a rigged character with hair or a tail yet; the first one imported with its chains goes into one'],
  ContentRect: ['owed', 'the Cocos importer writes it on every node it converts, and no example is an imported Cocos scene yet; the first one that is carries it'],
  RectAnchors: ['owed', 'the Cocos importer writes it for a Widget; it arrives in the corpus with the first imported Cocos scene'],
  NodeVisibility: ['owed', 'the glTF importer writes it for KHR_node_visibility; it arrives in the corpus with the first imported model that hides a node'],
  ParticleModelUnits: ['owed', 'the glTF importer writes it for an emitter authored in model units; it arrives with the first imported scene that carries particles'],
  CompoundCollider3D: ['owed', 'the glTF importer writes it for OMI physics shapes; it arrives with the first imported model that carries colliders'],
  GroupOpacity: ['owed', 'the Cocos importer writes it for a UIOpacity; it arrives in the corpus with the first imported Cocos scene'],
  SpringBoneCollider: ['owed', 'no example has a spring-bone chain to keep out of anything; it arrives with the first SpringBone'],
  FirstPersonController: ['owed', 'no example has a player who walks in the first person yet; the first-person template, when there is one, authors it'],
  FirstPersonViewModel: ['owed', 'arrives with FirstPersonController in the first-person template; a held thing needs a character to be held by'],
  Ragdoll: ['owed', 'no example carries a skinned character that is knocked down yet; the first one with a rigged enemy goes into one'],
  RagdollJoint: ['owed', 'arrives with the first example that has a Ragdoll, which is the only place a bone needs a say of its own'],
  Bone2D: ['owed', 'no example carries a 2D rig yet; the first character built in the rig editor is the place for it'],
  IK2D: ['owed', 'arrives with the first example that has a Bone2D, which is the only place a chain has bones to bend'],
  BoneConstraint2D: ['owed', 'arrives with the first example that has a Bone2D, for the same reason'],
  TerrainBand2D: ['owed', 'no example draws a 2D ground from a spline yet; the first side-scroller built on one carries it'],
  Impostor: ['owed', 'no example has far objects small enough to stand a picture in for yet; an open 3D world with distant props is the first to'],
  Billboard: ['owed', 'no example draws a card that faces the camera yet; a 3D scene with signs or far trees on cards is the first to'],
  CanvasEffect: ['owed', 'authored by a game today (space-frigate, in a repository of its own, puts it on the Canvas its HUD builds in code) and as scene data by the pixel fixture ui-screen-effect, which is not an example; the pages of the ui-game template are where the first one goes'],
  Replicated: ['code-only', 'multiplayer-arena declares its replicated set beside the server systems that own it; the wire table is a contract both ends compile against, not scene content'],

  // — owed: a creator-facing component nothing in the shipped corpus authors.
  //   Each reason names where the coverage belongs. —
  BlobShadow: ['owed', 'only the blob-shadow render fixture places one; an example for a phone-scale scene that wants a shadow without a shadow map is owed'],
  Footsteps: ['owed', 'no committed example places one yet; it arrives with the top-down example CoverFade is owed'],
  SpriteResolver: ['owed', 'no committed example draws a sprite from a sprite library yet; the first character with swappable outfits carries it'],
  StepSurface: ['owed', 'no committed example places one yet; it arrives with the top-down example CoverFade is owed'],
  SurfaceImpact: ['owed', 'no committed example gives a body one yet; the first example with bullets or thrown crates against a material carries it'],
  SurfaceMaterial: ['owed', 'no committed example gives an entity a physical material yet; the first example whose footsteps change with the ground carries it'],
  SwayPusher: ['owed', 'no committed example places one yet; it arrives with the top-down example CoverFade is owed'],
  Water2D: ['owed', 'no committed example places one yet; the 2D water fixture is a render check, not an authored scene'],
  FogOfWar: ['owed', 'no committed example places one yet; it arrives with the top-down example CoverFade is owed'],
  SightViewer: ['owed', 'no committed example places one yet; it arrives with the top-down example CoverFade is owed'],
  SightTarget: ['owed', 'no committed example places one yet; it arrives with the top-down example CoverFade is owed'],
  CoverFade: ['owed', 'no committed example places one yet; an example of a top-down hut whose roof thins as the player walks in is owed'],
  CoverFadeTarget: ['owed', 'the tag that goes with CoverFade, and owed with it'],
  RainUpright: ['owed', 'no committed example places one yet; it arrives with the top-down rain example RainShelter is owed'],
  RainShelter: ['owed', 'no committed example places one yet; it arrives with the top-down rain example CoverFade is owed'],
  CompositeBatch: ['owed', 'no corpus scene has a model that moves as a whole yet: its parts are folded while the game runs, which a golden project has no frame to certify — tests/composite-batch.test.ts and the composite-batch editor check (same frame as the plain ship, a moved root re-merges nothing, an added part re-merges one chunk) hold it'],
  StaticBatch: ['owed', 'no corpus scene marks a mesh yet: a marked mesh is merged while the game runs, which a golden project has no frame to certify — the static-batch-on / static-batch-off render scenes, tests/static-batch.test.ts and the static-batch editor check hold it'],
};

const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
const authorable = snapshot.components.filter((c) => !c.transient).map((c) => c.name);

const files = [];
for (const root of CORPUS_ROOTS) {
  const dir = path.join(ROOT, root);
  if (existsSync(dir)) walkFiles(dir, { skip: (name, _full, folder) => folder && ['.esengine', 'dist', 'build'].includes(name) }, files);
}

const problems = [];

/** A format nobody classified is a reader that silently skips it. */
const unclassified = new Set();
for (const f of files) {
  const ext = path.extname(f);
  if (!ext || INSTANCE_FORMATS.includes(ext) || ext in NOT_INSTANCE_FORMATS) continue;
  unclassified.add(ext);
}
for (const ext of unclassified) {
  problems.push(`the corpus holds "${ext}" files and nothing says whether a component instance can live in one`
    + ' — classify the FORMAT in check-corpus-authoring.mjs, so the answer holds for every file of it');
}

/** Which projects author each component, and which import it from TypeScript. */
const authored = new Map();
const inCode = new Map();
const projectOf = (f) => path.relative(ROOT, f).split(path.sep).slice(0, 2).join('/');

for (const f of files) {
  const ext = path.extname(f);
  if (INSTANCE_FORMATS.includes(ext)) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/"type"\s*:\s*"([A-Za-z0-9_]+)"/g)) {
      if (!authored.has(m[1])) authored.set(m[1], new Set());
      authored.get(m[1]).add(projectOf(f));
    }
  } else if (ext === '.ts') {
    const text = readFileSync(f, 'utf8');
    for (const name of authorable) {
      if (!new RegExp(`\\b${name}\\b`).test(text)) continue;
      if (!inCode.has(name)) inCode.set(name, new Set());
      inCode.get(name).add(projectOf(f));
    }
  }
}

const hidden = existsSync(EDITOR_SCHEMA) ? readFileSync(EDITOR_SCHEMA, 'utf8') : null;
const hiddenNames = hidden
  ? new Set((hidden.match(/const HIDDEN_COMPONENTS = new Set\(\[([^\]]*)\]/)?.[1] ?? '')
      .split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean))
  : null;

const counts = { authored: 0, 'code-only': 0, structural: 0, derived: 0, owed: 0 };
const absentExamples = corpusRoots().filter((root) => !root.present && root.prefix.startsWith('examples/')).map((root) => root.prefix.slice('examples/'.length));
const unjudged = [];
const owed = [];
const unused = new Set(Object.keys(DISPOSITION));

for (const name of authorable) {
  unused.delete(name);
  const carriers = authored.get(name);
  const declared = DISPOSITION[name];

  if (carriers?.size) {
    counts.authored++;
    // Debt somebody paid without saying so goes on claiming a hole that is filled.
    if (declared) {
      problems.push(`${name} is declared "${declared[0]}" and ${[...carriers].join(', ')} now authors it`
        + ' — drop the entry; the evidence answers for it');
    }
    continue;
  }

  if (!declared) {
    problems.push(`no corpus scene or prefab authors ${name}, and nothing says why`
      + ' — add it to an example, or give it a disposition (code-only / structural / derived / owed)'
      + ' in tools/check-corpus-authoring.mjs');
    continue;
  }

  const [kind, reason] = declared;
  if (!(kind in counts)) {
    problems.push(`${name} declares an unknown disposition "${kind}"`);
    continue;
  }
  counts[kind]++;

  if (kind === 'structural') {
    if (hiddenNames && !hiddenNames.has(name)) {
      problems.push(`${name} is declared structural, but the editor's HIDDEN_COMPONENTS does not list it`
        + ' — the Add Component menu offers it, so a person can author it');
    }
    continue;
  }
  if (!reason) {
    problems.push(`${name} is declared "${kind}" with no reason — say what the silence means`);
    continue;
  }
  if (kind === 'code-only' && !inCode.has(name)) {
    const away = absentExamples.find((example) => reason.includes(example));
    if (away) {
      unjudged.push(`${name} (its example, ${away}, is a submodule that is not checked out)`);
      continue;
    }
    problems.push(`${name} is declared code-only and no example imports it either`
      + ' — it is owed, not demonstrated');
    continue;
  }
  if (kind === 'owed') owed.push(`  ${name} — ${reason}`);
}

for (const name of unused) {
  problems.push(`DISPOSITION names "${name}", which the engine no longer registers as an authorable component`);
}

if (process.argv.includes('--list')) {
  console.log(`${authorable.length} authorable component(s): `
    + Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', '));
  if (owed.length) console.log(`owed — nothing in the shipped corpus authors it:\n${owed.join('\n')}`);
}

if (problems.length) {
  console.error(`check-corpus-authoring: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}

const note = (hiddenNames ? '' : ' (no editor checkout — "structural" was not verified against HIDDEN_COMPONENTS)')
  + (unjudged.length ? ` (code-only not verified for ${unjudged.join('; ')})` : '');
console.log(`check-corpus-authoring: ${authorable.length} authorable component(s) judged`
  + ` — ${counts.authored} authored in the corpus, ${counts['code-only']} demonstrated from code,`
  + ` ${counts.structural} structural, ${counts.derived} engine-written, ${counts.owed} owed`
  + ` (--list names them).${note}`);
