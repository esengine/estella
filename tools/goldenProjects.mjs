// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  goldenProjects.mjs — the certification corpus, as a registry.
 *
 * Every stage verifier already exists and every one picked its own corpus:
 * editor-checks builds synthetic fixtures, verify-native-boot takes all 42
 * examples, verify-desktop-render takes one. So no single project was ever
 * carried from the editor through a package and back, and the seams between
 * stages are exactly where the shipping bugs live — configuration lost at
 * package time, input never wired to the host, export defaults wrong.
 *
 * A golden entry names a project that must survive the WHOLE chain, what it
 * certifies, and which tier pays for it. The gate over this file
 * (check-golden.mjs) refuses a capability nobody covers unless the gap is
 * declared here in the open.
 */
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/repo.mjs';

export { ROOT };
const EXAMPLES = path.join(ROOT, 'examples');

/** Cheapest tier a project runs at; each tier also runs everything cheaper. */
export const TIERS = ['pr', 'nightly', 'release'];

/** Export targets a golden project can be asked to package + launch for. */
export const TARGETS = ['web', 'playable', 'desktop', 'wechat', 'douyin', 'kuaishou', 'bilibili', 'quickgame', 'alipay', 'huawei', 'android', 'ios'];

/**
 * How far a packaged frame may sit from the editor's frame of the same game.
 * Measured: the same game scores ~0.01 and two different games 0.37–0.48, so
 * this sits an order of magnitude below anything that is actually a difference.
 */
export const DEFAULT_PARITY = 0.06;

/**
 * How much the most-changed region must move for input to count as having
 * reached the game. Measured: two undriven runs of one package differ by 0.04
 * and a driven one by 0.38, so this sits between them with room on both sides.
 */
export const DEFAULT_RESPONDS = 0.15;

/**
 * The authored, textual formats a capability claim can be found in — what
 * `projectText` opens. A reader that opens SOME of a project still answers about
 * all of it, so a capability authored in an unread format reads as absent.
 */
export const EVIDENCE_FORMATS = [
  '.ts', '.esproject', '.esscene', '.esprefab',
  '.esanimator', '.estimeline', '.esanim', '.esavatar',
  '.esmaterial', '.esshader', '.esenv',
  '.estileset', '.tmj', '.eslocale', '.esbt', '.esgraph', '.inputmap',
  '.json',
];

/**
 * Every other extension a golden project may hold, and why it carries no claim.
 * An extension in neither list fails: a format nobody classified is one the
 * reader is silently not reading.
 */
export const NOT_EVIDENCE_FORMATS = {
  '.meta': 'import settings for the file beside it; the asset is the claim, not its import row',
  '.md': 'prose about the project, not the project',
  '.mjs': 'the project\'s own tooling — engine-gaps ledgers and helpers',
  '.gitignore': 'version control, not content',
  '.png': 'a texture; what USES it is authored elsewhere',
  '.svg': 'editable vector artwork; what uses it is authored elsewhere',
  '.ktx2': 'a compressed texture; same',
  '.hdr': 'an environment map; the .esenv referencing it is the claim',
  '.gltf': 'an imported model; the .esmesh and prefab it produced are the claim',
  '.esmesh': 'the import result, not an authored file — regenerated from the .gltf',
  '.esprobes': 'a bake result; the LightProbeVolume naming it is the claim',
  '.atlas': 'a Spine atlas, written by Spine',
  '.skel': 'a Spine skeleton, written by Spine',
  '.mp4': 'video content',
  '.wav': 'audio content',
  '.esaudioevent': 'a sound event definition; the SDK sound-event suites read it, no golden project carries one yet',
};

/**
 * The release the shipped-feature census reaches back to. Older releases are out
 * of its scope BY DECLARATION rather than by silence, and the gate says so.
 */
export const CENSUS_FLOOR = '0.60.0';

/**
 * Every shipped feature at or after {@link CENSUS_FLOOR}, classified: key names
 * one release-note headline, value the capability a project must carry or why
 * none can. A feature missing from {@link CAPABILITIES} reads exactly like one
 * that does not exist, and release notes are a different act. Theirs is ungated.
 */
export const SHIPPED = {
  "Music plays as its layers.":
    { notCertifiable: "Sound over time, which no golden frame holds. Covered by sdk/tests/audio-music-layers.test.ts (the stems of a piece begun together, each a layer of its own); nobody had judged it by ear in a packaged game when it shipped." },
  "A recipe is read wherever an image is":
    { notCertifiable: "Covered by sdk/tests/texture-recipe.test.ts (a figure, a picture laid in, surface maps, text on a stand-in canvas, a ground's reader) and by an exported game of four such recipes opened twice in a browser by hand; no golden project ships an .esimage, and text follows the fonts of the device, which a golden frame cannot hold." },
  "A texture recipe is drawn on a worker, once.":
    { notCertifiable: "Which thread drew a picture and whether it was read from the content cache, neither of which a frame shows. Covered by sdk/tests/texture-recipe.test.ts (kept, read back, drawn again for another source or drawer) and image-raster-revision.test.ts, and counted in a browser opened twice by hand." },
  "A texture can ship as its recipe.":
    { notCertifiable: "Covered by sdk/tests/texture-recipe.test.ts and pipeline/tests/engine-installs.test.ts (an export adds the module when a recipe ships); a 512 pixel plate was compared pixel for pixel with its PNG in a headless game by hand. No golden project ships an .esimage yet." },
  "A scale map.":
    { notCertifiable: "Covered by sdk/tests/foliage-density.test.ts (plants sized by the map, none at black); no golden project grows a Foliage field, and the look was set by hand against a reference scene." },
  "The grade has a gain and an offset":
    { notCertifiable: "Covered by sdk/tests/postprocess.test.ts (the params and their defaults, which are the picture as it was); what a gain or a radius looks like is a judgement of a look, set by hand against a reference, and a golden frame is drawn at the defaults." },
  "A blade's lean, its turn to the eye":
    { notCertifiable: "Material and component numbers whose defaults are the picture as it was, so a golden frame cannot tell them from their absence. Set by hand against a reference meadow; no test in the repo names them." },
  "A flower turns to face the eye.":
    { notCertifiable: "Covered by sdk/tests/foliage-far-versions.test.ts (the second uv a turning plant carries) and the compiler's tests of the vertex hook; at the defaults nothing turns, and no golden project grows flowers. Looked at by hand." },
  "A far field of flowers shows its colour.":
    { notCertifiable: "A number whose default leaves a far plant as it was. Looked at by hand in a meadow a field away; no test in the repo names it." },
  "A layer with a grain is read without repeat":
    { notCertifiable: "Covered by sdk/tests/area-map-rows.test.ts (the param reaches the shader's row); the mosaic it removes shows only on a ground with a grained layer under a low light, compared by hand, and no golden project has such a layer." },
  "Music with an introduction, and a source that fades.":
    { notCertifiable: "Sound over time, which no golden frame holds. Covered by sdk/tests/audio-source-fade.test.ts and the web, mini-game and native audio backend tests (a loop that comes back to a later point, a fade up, down and turned round)." },
  "An AI can make background music.":
    { notCertifiable: "An authoring tool, not something a packaged game carries. Covered by pipeline/tests/music.test.ts and soundfont.test.ts and by the editor check sound-and-music; nobody had judged a piece by ear when it shipped." },
  "An AI can make a sound effect.":
    { notCertifiable: "An authoring tool, not something a packaged game carries. Covered by the pipeline's sound tests and by the editor check sound-and-music; what it sounds like is for an ear, and no test listens." },
  "An AI can draw a surface":
    { notCertifiable: "An authoring tool. Covered by pipeline/tests/image-material.test.ts (the maps, the join of a picture that repeats) and image-raster.test.ts; three surfaces were tiled in the engine by hand." },
  "A model is written once for all its like parts":
    { notCertifiable: "An authoring tool. Covered by the pipeline's modeling tests; the palm's triangle count and frame cost were measured by hand on one desktop GPU." },
  "An AI can lay leaflets along a stem in one step.":
    { notCertifiable: "An authoring tool. Covered by pipeline/tests/modeling-scatter.test.ts; the palm built with it was looked at by hand." },
  "A game calls its own native code by name.":
    { notCertifiable: "A packaged Android or iOS app's own Java or Objective-C, which no golden frame reaches. Covered by sdk/tests/native-channel.test.ts and run by hand on the desktop host and one Android phone; the iOS side was never compiled." },
  "Text has letter spacing.":
    { notCertifiable: "Covered by sdk/tests/ui-text-letter-spacing.test.ts, ui-text-layout.test.ts and measure-text-cache.test.ts; the default, 0, is the text as it was, which is what every golden frame draws." },
  "A cliff's beds can wander.":
    { notCertifiable: "Covered by sdk/tests/area-map-rows.test.ts (the param reaches the shader's row); at 0, the default, the beds are straight as before, and no golden project has a cliff. Looked at by hand." },
  "The tonemap has the fitted ACES curve too.":
    { notCertifiable: "Covered by sdk/tests/postprocess.test.ts (the param and its default) and compared by hand, region by region, with a picture made for that curve; off, the default, nothing changes." },
  "An anchor on a waterfall.":
    { notCertifiable: "Covered by sdk/tests/waterfall.test.ts (where the anchor sits along the path); no example has a waterfall yet (owed in tools/check-corpus-authoring.mjs)." },
  "A waterfall.":
    { notCertifiable: "Covered by sdk/tests/waterfall.test.ts (the path, the sheets, where it meets water or ground); no example has one yet (owed in tools/check-corpus-authoring.mjs), and its look was set by hand against a reference." },
  "A sky of your own shades the ground under its clouds.":
    { notCertifiable: "Covered by sdk/tests/custom-sky.test.ts (the second function and the pass that applies it); no golden project writes a sky of its own." },
  "A texture says whether it is a picture or numbers.":
    { notCertifiable: "An import setting and an editor's list of what is set wrong. Covered by sdk/tests/texture-use.test.ts and the pipeline's data-texture audit; a golden project's textures are already set as they should be." },
  "An ocean reaches the horizon.":
    { notCertifiable: "Covered by sdk/tests/water.test.ts (the apron's row of quads); no golden project has a sea seen from a hill. Looked at by hand." },
  "A sea is eight waves spread about the wind.":
    { notCertifiable: "Covered by sdk/tests/water.test.ts and water-quality.test.ts (the wave set and how many a level takes) and by the editor check quality-settings; the look is a judgement, and the on-demand water checks are not run by CI." },
  "A Foliage field has its own material instance":
    { notCertifiable: "Covered by the SDK's foliage tests for what a field builds; the widening and the palette were looked at by hand, and no test in the repo names farGrow or the palette." },
  "Foliage thins plant by plant with distance":
    { notCertifiable: "Covered by sdk/tests/foliage-builder.test.ts and foliage-far-versions.test.ts; the fade at a field's far edge was looked at by hand, and no golden project grows a field." },
  "A meadow: a density map and a colour map for Foliage.":
    { notCertifiable: "Covered by sdk/tests/foliage-density.test.ts (where plants grow by the map) and texture-use.test.ts (the map is data); no golden project has a meadow." },
  "A baked occlusion over the ground.":
    { notCertifiable: "Covered by sdk/tests/texture-use.test.ts and shader-reflect.test.ts (the map is data and reaches both terrain shaders); it tells only in shade, which was looked at by hand." },
  "A colour map over the ground.":
    { notCertifiable: "Covered by sdk/tests/world-units.test.ts and area-map-rows.test.ts (the map's params and area); looked at by hand on a generated island, and no golden project has one." },
  "Water is a body and a surface.":
    { notCertifiable: "A look, set by hand against a reference and measured on a phone for cost; the on-demand water checks (water-glass, water-body) are not run by CI, and no test in the repo names u_bodyShading." },
  "The wind's ripples are a map of many waves.":
    { notCertifiable: "Covered by sdk/tests/water-ripples.test.ts and by the render criterion device-roundtrip-ripples (the built-in map is drawn again after a device loss); the look was set by hand." },
  "A shader param's range is where its slider runs.":
    { notCertifiable: "The editor's material inspector, not a packaged game. Covered by sdk/tests/shader-param-units.test.ts for what a range parses to; the box taking any number was tried by hand." },
  "One setting says what a unit is, for materials too.":
    { notCertifiable: "Covered by sdk/tests/world-units.test.ts, shader-param-units.test.ts and effect-world-units.test.ts; a golden project is in the units it always was, so its frame cannot show the change." },
  "A tilemap layer can be lit.":
    { notCertifiable: "Covered by the render criterion tilemap-lit and the SDK's tilemap tests; no golden project lights a tilemap, and the engine digest counts the field (compiler tests)." },
  "2D lighting works out only the lights that reach a pixel.":
    { notCertifiable: "A frame's cost, which a golden frame does not show; the picture is the same by the lit-sprite render criteria, and the 2.03 ms to 0.58 was measured by hand on one desktop GPU on WebGL2." },
  "Dynamic global illumination that does not leak.":
    { notCertifiable: "Covered by tools/render-lab/gi_oracle.py (six lab rooms held to Blender Cycles, the sealed room held to zero) and the gi-cost gate; no golden project lists the effect, and it needs WebGPU compute, which the golden frames are not drawn with." },
  "A quality level decides what the dynamic GI spends.":
    { notCertifiable: "Covered by sdk/tests/quality.test.ts and quality-default.test.ts (what each level skips and sets) and measured on a phone by hand; a golden frame is drawn at one level and cannot show what another spends." },
  "A native app streams long audio clips.":
    { notCertifiable: "A native host's memory and start time, which no golden frame can show. Measured by hand on Windows with a 175 s mp3 and run once on an Android phone; the repo has no test of it." },
  "Multi-touch can be turned off.":
    { notCertifiable: "Covered by sdk/tests/input-multitouch-switch.test.ts (the switch, its project default and the call that wins over it); a golden frame cannot show whether a second finger was ignored." },
  "A Spine skeleton can be part of a UI.":
    { notCertifiable: "Covered by the spine-ui-order editor check; no golden project puts a skeleton in a Canvas." },
  "A grip is edited where it is held.":
    { notCertifiable: "An editor feature, covered by the grip-edit editor check; a packaged game carries no editor." },
  "Fingers close onto what they hold.":
    { notCertifiable: "Covered by the grip-edit and grip-hold editor checks on both backends; no golden project carries a GripHolder." },
  "A material reads its maps through Tiling, Offset and Rotation.":
    { notCertifiable: "Covered by pipeline/tests/gltf-import.test.ts, which reads a glTF material's texture transform into the material's tiling, offset and rotation; no golden project carries a model with a transformed map." },
  "The sky lights the scene.":
    { notCertifiable: "Covered by the sky-lights-scene gate on both backends (a wall in shadow takes the sky's and the sunlit ground's fill); no golden project lights a scene from Sky Atmosphere." },
  "The sky's lower half is the sunlit ground.":
    { notCertifiable: "Covered by the sky-lights-scene gate, whose expectation moved with it; lighting only, so no golden frame of a sky shows it." },
  "Rooms stay dark under a sky that changes (sky occlusion).":
    { notCertifiable: "Covered by sdk/tests/lightmap-probes.test.ts (the baked skyVisibility); a bake is an editor act and no golden project ships a sky-occluded probe bake." },
  "A planar reflection softens with roughness and keeps a hot spot's hue.":
    { notCertifiable: "Covered by the planar-reflection-hot gate and the planar-reflection gates on both backends; no golden project carries a Planar Reflection." },
  "Wet ground: a map says where it is damp and where water stands.":
    { notCertifiable: "Covered by the wet-ground gate on both backends and sdk/tests/shader-reflect.test.ts (the map is data); no golden project carries a wet map." },
  "Color Grade has split toning, an S-curve and lift.":
    { notCertifiable: "Covered by the color-grade-split gate on both backends and sdk/tests/postprocess.test.ts (the defaults are the identity); no golden project grades with the new controls." },
  "A captured probe volume drives reflections too.":
    { notCertifiable: "Covered by the probe-capture-reflection gate on both backends; no golden project captures a probe volume." },
  "A probe volume can be filled at run time.":
    { notCertifiable: "Covered by the probe-capture gate on both backends and sdk/tests/probe-capture.test.ts; no golden project captures a probe volume." },
  "Lamps can fall off as real ones do.":
    { notCertifiable: "Covered by the point-inverse-square gate on both backends, sdk/tests/lightmap-falloff.test.ts (the bake falls off as the frame does) and the glTF light import in pipeline/tests/gltf-import.test.ts; no golden project sets Inverse Square." },
  "A sky of your own lights the scene.":
    { notCertifiable: "Covered by the custom-sky gate on both backends; no golden project defines its own sky." },
  "Direct Lighting Only and Indirect Lighting Only view modes.":
    { notCertifiable: "An editor viewport mode, covered by the view-lighting-split gate; a packaged game carries no editor viewport." },
  "A post-process pass can read an earlier pass of its own effect.":
    { notCertifiable: "Covered by the bloom-round gate, whose pyramid is built on it, on both backends; no golden project defines an effect of its own." },
  "A probe volume lights each pixel, not each object.":
    { notCertifiable: "Covered by the probe-per-pixel, probe-per-object, probe-per-pixel-sparse, probe-seam and probe-off-origin gates on both backends; no golden project ships a probe volume with a bake." },
  "Instances in the open scene take a changed prefab at once.":
    { notCertifiable: "An editor behaviour, covered by the prefab-propagation editor check; a packaged game has no open scene being edited." },
  "A 2D rig's bones keep an id, take a new parent and rebind onto another":
    { notCertifiable: "Covered by sdk/tests/rig2d.test.ts (ids, reparenting, rebinding and the clip rewrite); no golden project carries a 2D rig." },
  "Defaults follow the project's units.":
    { notCertifiable: "Covered by sdk/tests/effect-world-units.test.ts and sdk/tests/world-units.test.ts; a golden project at the reference scale cannot tell a default that followed its units from one that did not." },
  "`Particle.emitAt(emitter, count, position, { normal, velocity })` spaw":
    { notCertifiable: "Covered by sdk/tests/particle-emit-at-wasm.test.ts against the real engine; no golden project spawns particles at a point." },
  "A first-person player has its own jump feel.":
    { notCertifiable: "Covered by sdk/tests/first-person.test.ts (gravity share, coyote time, jump buffer); no golden project carries a FirstPersonController." },
  "A UI node can stand over a point in the 3D world.":
    { notCertifiable: "No test in this repo pins UIWorldAnchor yet (tools/check-corpus-authoring.mjs only knows the component); No golden project carries one." },
  "Perceivers hear.":
    { notCertifiable: "Covered by sdk/tests/perception-step.test.ts (range, loudness, through walls, heard and sinceHeard); no golden project carries a Perceiver." },
  "A ray can meet characters.":
    { notCertifiable: "No test in this repo pins the characters option yet; No golden project shoots a character." },
  "A 3D collider with no RigidBody3D is a static body, as in Unity.":
    { notCertifiable: "No test in this repo pins the implicit static body directly (sdk/tests/nav-geometry.test.ts only reads the result); an imported level relies on it for every mesh. No golden project has a bare collider." },
  "The 3D physics world is set in Project Settings, not in code.":
    { notCertifiable: "Covered by pipeline/tests/physics3d-world.test.ts (the project block read into the world and defaults writing nothing); no golden project sets world3d." },
  "A native app plays every Spine version.":
    { notCertifiable: "Every Spine release linked side by side is covered by sdk/tests/native-side-modules.test.ts (each version routed to its own runtime), tools/check-native-bindings.mjs and the post-build symbol check in tools/spine-c-rename.mjs; one APK with 3.8, 4.1 and 4.2 skeletons was played on a phone. No golden project ships skeletons of more than one version." },
  "Which Spine runtimes a package carries can be set per runtime.":
    { notCertifiable: "An export-time decision covered by pipeline/tests/spine-runtimes.test.ts against real vendored skeletons and pipeline/tests/native-template.test.ts; a golden frame shows a skeleton playing, not which runtimes the package left out." },
  "An agent can open any Settings page.":
    { notCertifiable: "An editor MCP tool, used by editor checks; a packaged game carries no editor." },
  "Holding an object in both hands.":
    { notCertifiable: "Covered by sdk/tests/grip-hold-wasm.test.ts and the grip-hold editor check on both backends; no golden project carries a GripHolder." },
  "A tiled terrain exports and imports its heightmap":
    { notCertifiable: "Covered by sdk/tests/terrain-tiled-sculpt.test.ts; an editor round trip of heightmap images that no packaged frame can show." },
  "Tiled terrain can be sculpted and painted":
    { notCertifiable: "Covered by sdk/tests/terrain-tiled-sculpt.test.ts and the terrain-open editor check; editing and saving happen in the editor, which a packaged game does not carry." },
  "A terrain can be kept as tiles":
    { notCertifiable: "Covered by sdk/tests/terrain-tiles.test.ts, pipeline/tests/terrain-tiles-split.test.ts and the terrain-open editor check (measured at 513, 2049 and 4097); no golden project carries a tiled terrain." },
  "A streamed world opens in the editor without its cells.":
    { notCertifiable: "An editor behaviour covered by desktop/tests/editor-cells.test.ts, editor-cells-world.test.ts and the world-edit-cells editor check; Play and export still see the whole world, so a packaged frame cannot tell." },
  "Hands that hold things.":
    { notCertifiable: "Covered by sdk/tests/grip-pose-wasm.test.ts and the grip-pose editor check on both backends; no golden project carries a GripPose." },
  "Clouds that keep time with the game.":
    { notCertifiable: "Covered by sdk/tests/sky-clock.test.ts and the sky-clouds editor check on both backends; a single golden frame cannot show clouds moving with the game clock." },
  "Ground that is a volume.":
    { notCertifiable: "Covered by sdk/tests/voxel-terrain-wasm.test.ts and the voxel-terrain editor check on both backends; no golden project carries a VoxelTerrain." },
  "What stands on the ground can blend into it.":
    { notCertifiable: "Covered by sdk/tests/road-decal.test.ts, sdk/tests/shader-twins.test.ts and the ground-blend editor check (blended seam, road and snow on both backends); no golden project carries ground-blend, a RoadDecal or snow." },
  "GPU particles can hit things":
    { notCertifiable: "Covered by sdk/tests/particle-collision-wasm.test.ts, particle-sdf-collision-wasm.test.ts, tests/particle/test_particle.cpp and the particle-gpu-collision editor check; the particles golden project uses no collision, sub-emitters or GPU trails." },
  "Plants can be touched, felled and harvested.":
    { notCertifiable: "Covered by sdk/tests/plant-interaction-wasm.test.ts and the plant-contact editor check; no golden project carries interactive plants." },
  "A side-on character comes ready to run and jump.":
    { notCertifiable: "Covered by sdk/tests/platformer-controller-2d-wasm.test.ts and the platformer-controller editor check; jumping and landing need input over time, which a golden frame does not drive." },
  "A 2D character can be rigged in the editor":
    { notCertifiable: "An editor tool covered by sdk/tests/rig2d.test.ts, desktop/tests/rig-view.test.ts and the rig-editor editor check; a packaged game carries the baked mesh and prefab, not the rig editor." },
  "2D bones can reach for things and follow each other.":
    { notCertifiable: "Covered by sdk/tests/rig2d-wasm.test.ts; no golden project carries IK2D or BoneConstraint2D." },
  "A tile layer can be dug, blown up and rebuilt":
    { notCertifiable: "Covered by sdk/tests/destructible-tilemap-wasm.test.ts; the tilemap golden project is static and changes nothing while it runs." },
  "Solid tile ground can have colliders only where it is exposed.":
    { notCertifiable: "Covered by sdk/tests/destructible-tilemap-wasm.test.ts; colliders are not drawn in a golden frame." },
  'Static geometry can be baked into material-preserving proxies.':
    { notCertifiable: 'A pipeline bake covered by pipeline/tests/static-proxy.test.ts and tools/tests/static-proxy.e2e.mjs on both render backends; no golden project bakes a static proxy.' },
  'The cyber-rooftop example has an editable, anchored HUD.':
    { notCertifiable: 'Cyber-rooftop is not a golden project. check-examples validates its scripts, but the golden packages do not certify this HUD artwork or its interactions.' },
  'An imported scene keeps its materials, animation, particles and colliders.':
    { notCertifiable: 'The new import semantics are covered by pipeline/tests/gltf-scene-semantics.test.ts and the SDK node-visibility and particle-model-units suites; the golden model projects do not exercise those imported extensions.' },
  'A 3D body can be several shapes, and a scaled model collides at its scale.':
    { notCertifiable: 'Covered by sdk/tests/compound-collider.test.ts; the physics-3d golden project does not author a CompoundCollider3D, so its packaged frame cannot certify compound shapes.' },
  'A generated building stands on its ground, and generated roads keep foliage off them.':
    { notCertifiable: 'Covered by sdk/tests/worldgen-pcg.test.ts and foliage-zones.test.ts; no golden project generates buildings or foliage from these world rules.' },
  "An exported game's scripts are minified, and a WeChat main package is about 0.9MB smaller.":
    { notCertifiable: 'Export-time bundle transformation and size, covered by pipeline/tests/packaging-settings-reach.test.ts and the export suites; a golden frame cannot distinguish equivalent minified and unminified scripts or certify that size reduction.' },
  'On a phone, a lit 3D scene costs about half as much.':
    { notCertifiable: 'Quality policy and direct-lighting compilation are covered by the SDK quality suites and tests/renderer/test_shader_variant.cpp; the speed claim requires device timing, which the golden package frames do not measure.' },
  "Connect AI tools to the editor from one dialog.": { notCertifiable: "The connect dialog is an editor feature, covered by the mcp-connect editor authoring check and the editor tests; a packaged game carries no editor and no MCP endpoint." },
  "Dynamic planar reflections.": { notCertifiable: "Planar reflection is covered by the planar-reflection and planar-reflection-off render-scene pixel gates, tools/tests/planar-reflection.e2e.mjs, test_planar_reflection and the planar-reflection editor authoring check; no golden project carries a reflecting surface." },
  "SUD OpenPaaS development export.": { notCertifiable: "The OpenPaaS export is covered by the pipeline export and package tests, the native SUD runtime end-to-end check and the packer verification; no golden project is packaged for OpenPaaS." },
  "Plugin filesystem operations.": { notCertifiable: "Editor plugin file access is covered by the plugin-filesystem editor authoring check and the editor tests; a packaged game loads no editor plugin." },
  "One-click LAN device preview.": { notCertifiable: "The LAN preview is an editor feature, covered by the device-preview editor authoring check and the editor tests; a packaged game cannot observe the editor's preview server." },
  "Budgeted particle scene collisions.": { notCertifiable: "Particle collisions against physics are covered by the particles-collision render-scene pixel gate and test_particle; no golden project carries particles that collide with the scene." },
  "Reusable UI trees and color pickers.": { notCertifiable: "TreeView and ColorPicker are covered by the ui-tree-model, ui-tree-color-wasm tests and the tree-color editor authoring check; no golden project places either widget." },
  "UI tabs and tooltips.": { notCertifiable: "TabView and Tooltip are covered by the ui-tab-tooltip-wasm test and the tab-tooltip editor authoring check; no golden project places either widget." },
  "3D swing/twist and six-axis joints.": { notCertifiable: "The two joints are covered by advanced-joint3d, physics-joint-reconcile-wasm and the advanced-joint3d editor authoring check; the physics-3d golden project uses neither." },
  "Material graphs have a Tiling & Offset node.": { notCertifiable: "Material graph authoring and compilation are covered by the pipeline tests, editor authoring checks and mat-graph pixel fixture; no golden project carries a material graph asset." },
  "Material graph editor polish.": { notCertifiable: "Material graph authoring and compilation are covered by the pipeline tests, editor authoring checks and mat-graph pixel fixture; no golden project carries a material graph asset." },
  "Material graphs have switches, a live preview and extract-to-subgraph.": { notCertifiable: "Material graph authoring and compilation are covered by the pipeline tests, editor authoring checks and mat-graph pixel fixture; no golden project carries a material graph asset." },
  "Material graphs can bend a mesh and its shadow.": { notCertifiable: "Material graph authoring and compilation are covered by the pipeline tests, editor authoring checks and mat-graph pixel fixture; no golden project carries a material graph asset." },
  "Material graphs can output a standard PBR surface.": { notCertifiable: "Material graph authoring and compilation are covered by the pipeline tests, editor authoring checks and mat-graph pixel fixture; no golden project carries a material graph asset." },
  "Material graphs can use other graphs as nodes.": { notCertifiable: "Material graph authoring and compilation are covered by the pipeline tests, editor authoring checks and mat-graph pixel fixture; no golden project carries a material graph asset." },
  "The Plugins panel shows conflicts and what disabling removes.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The Agent panel is redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The Project Health panel is redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The UI debugger is redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The UI Widgets palette is a searchable, grouped list.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The World panel is a table of cells beside the Content Browser.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The Spine preview, running-game inspection and the Game panel states are redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The lighting, history, scatter, plugins and string table panels are redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The script, material and behavior-tree graph editors are redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The sequencer and the sound event editor are redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "The profiler and the frame debugger are redrawn.": { notCertifiable: "Editor presentation and authoring changes are covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "Editor polish and plugin compatibility.": { notCertifiable: "Editor panel layout and example plugin compatibility are covered by editor tests and check-examples; a packaged game loads no editor plugin." },
  "Audio demo exercises authored sound events.":
    { notCertifiable: "the example's sources are validated by check-examples; no packaged-frame act can decide which clip a seeded selection picked" },
  "The Lighting panel names the scene's environment and binds it.":
    { notCertifiable: "an editor authoring surface; the editor suite owns it" },
  "Saved environment looks.":
    { notCertifiable: "an editor authoring surface that writes environment assets; the editor suite owns it" },
  "The Lighting panel explains the selected object's light.":
    { notCertifiable: "an editor explanation surface over the shared light rule; the editor suite owns it" },
  "An environment can be made from six images.":
    { notCertifiable: "an importer writing an environment asset, covered by the pipeline and editor suites; no golden project carries an .escube yet" },
  "OpenEXR panoramas import as environments.":
    { notCertifiable: "an importer, covered by the pipeline and editor suites; no golden project carries an .exr yet" },
  "A low-dynamic-range panorama picture can be the source.":
    { notCertifiable: "an importer, covered by the editor suite; no golden project carries a panorama picture yet" },
  "An environment import reports what it clipped":
    { notCertifiable: "an import report shown in the editor, covered by the editor suite; no packaged game can read it" },
  "The viewport can light the scene with a studio preview":
    { notCertifiable: "an editor viewport preview that never reaches a build; the editor suite owns it" },
  'Sound events have a dedicated authoring panel.':
    { notCertifiable: 'editor authoring surface, driven by the sound-event-authoring editor check; no packaged game can tell how a definition was authored' },
  'Sound event sources share code and graph triggers.':
    { notCertifiable: 'trigger wiring is covered by the SDK sound-event suites; no golden project carries an .esaudioevent yet' },
  'Sound event playback owns pending and paused voices.':
    { notCertifiable: 'voice lifetime bookkeeping, covered by sdk/tests/sound-event-playback.test.ts; the packaged audio-demo cannot observe pending voices' },
  'Sound event definitions share deterministic selection.':
    { notCertifiable: 'seeded variant selection, covered by sdk/tests/sound-event.test.ts; no golden project carries an .esaudioevent yet' },
  'Post-process volumes blend effect colors.':
    { certifies: 'postprocess-color' },
  'Neon Ascension adds a night-city grey-box example.':
    { notCertifiable: 'Adds example scene content using existing material, environment and particle features; check-examples validates its sources. The example has not earned packaged-frame certification.' },
  'Navigation replacements commit only from the latest request.':
    { certifies: 'navigation' },
  'Build and reroute deliveries in a textured 2D courtyard.':
    { certifies: 'navigation' },
  'Agent replans share a fair per-frame budget.':
    { certifies: 'navigation' },
  'Navigation queries distinguish complete routes from best-effort paths.':
    { certifies: 'navigation' },
  "Inspect a live agent's current route on demand.":
    { notCertifiable: 'Play inspector interaction rather than a packaged game capability; desktop/tests/navigation-diagnostic.test.tsx and play-navigation.test.ts check identity and reply handling, and tools/verify-navigation-inspector.mjs exercises the live editor in CI.' },
  'Spatial transform handles fade behind scene geometry.':
    { notCertifiable: 'Editor viewport preference and overlay rendering; desktop/tests/overlay-renderer-seam.test.ts checks scoped depth state and tools/verify-gizmo-occlusion.mjs measures editor pixels in CI.' },
  'Spatial rotation adds a view-axis outer ring.':
    { notCertifiable: 'Editor gesture and transform interaction; desktop/tests/gizmo-view-ring.test.ts and transform-tool.test.ts check axes and parent transforms, and tools/verify-gizmo-planes.mjs exercises trusted gestures in CI.' },
  'Spatial transform handles expose all three planes and distinct centers.':
    { notCertifiable: 'Editor interaction rather than a rendered game capability; desktop/tests/gizmo-planes.test.ts checks plane geometry and constraints, and tools/verify-gizmo-planes.mjs exercises editor gestures in CI.' },
  'Universal Transform combines move, rotate and scale handles.':
    { notCertifiable: 'Editor interaction rather than a rendered game capability; desktop/tests/gizmo-universal.test.ts checks operation selection and separated handle geometry. tools/verify-gizmo-planes.mjs exercises the combined tool in CI.' },
  'Alt-copy on transform handles reaches the tool.':
    { notCertifiable: 'Editor navigation and duplication interaction; tools/verify-gizmo-origins.mjs exercises Alt-copy gestures and captured pivot policies in CI rather than standalone game scenes.' },
  'Multi-selection transforms support Individual Origins.':
    { notCertifiable: 'Editor authoring interaction; desktop/tests/gizmo-pivot-drag.test.ts checks target transforms and tools/verify-gizmo-origins.mjs exercises editor gestures in CI.' },
  'Transform handle size is configurable.':
    { notCertifiable: 'Editor preference and interaction geometry; desktop/tests/gizmo-size.test.ts checks scaling and captured sizes. Game-scene certification does not exercise editor settings.' },
  "Transform handles preview the pointer's target before a drag.":
    { notCertifiable: "Editor interaction rather than a rendered game capability; desktop/tests/gizmo-hover.test.ts verifies shared hit decisions. tools/verify-gizmo-hover.mjs runs editor pointer and screenshot acceptance in CI." },
  "The WeChat starter's publishing profile minifies its game bundle.":
    { notCertifiable: "Publishing profile configuration; tools/tests/wechat-starter.test.ts checks Shipping settings and bundle minification. Headless startup observations do not certify actual device cold startup." },
  "The WeChat Mini Game starter combines gameplay and host-service examples.":
    { notCertifiable: "Starter creation and host-service contracts; tools/tests/wechat-starter.test.ts and wechat-starter.e2e.mjs verify authored gameplay, local credit restoration and controlled host behavior. Real accounts, server exchange and device approval remain pending." },
  "The Playable Ad starter includes a complete editable game.":
    { notCertifiable: "Starter authoring and export configuration; desktop launcher tests and headless playable scenarios verify creation, gameplay and store actions. External network approval and publication remain pending." },
  "YouTube headless checks enforce the documented hosting policy.":
    { notCertifiable: "Hosting-policy verification infrastructure; tools/tests/youtube-training.e2e.mjs checks CSP enforcement and its negative control. Official SDK Test Suite and device acceptance remain pending." },
  "YouTube exports check stored bundle constraints.":
    { notCertifiable: "Export and host-storage contracts; pipeline/tests/youtube-bundle.test.ts and youtube-profile.test.ts verify size boundaries, filenames and cloud envelopes. Official transfer and peak heap certification remain pending." },
  "YouTube Playables Web exports honor host readiness and persistence.":
    { notCertifiable: "External platform lifecycle and persistence contracts; pipeline/tests/youtube-profile.test.ts and tools/tests/youtube-training.e2e.mjs verify readiness, pause, saved rewards and reloads with controlled SDK mocks. Official certification and devices remain pending." },
  'App execution holds stop owned frames, input and media':
    { notCertifiable: 'host execution ownership rather than a standalone rendered scene capability; sdk/tests/execution-hold.test.ts, video-execution-hold.test.ts and tools/tests/execution-hold.e2e.mjs verify nested holds, startup, input and media using controlled hosts; game-owned timers and asynchronous work require cooperation' },
  'Storage exposes asynchronous write acknowledgment':
    { notCertifiable: 'host persistence acknowledgment rather than a rendered scene capability; sdk/tests/storage.test.ts and pipeline/tests/async-storage.test.ts verify pending writes, retry and load ordering; synchronous flush does not certify cloud backup' },
  'CrazyGames scores and saved training credits follow platform contracts':
    { notCertifiable: 'external score and SDK Data contracts; pipeline/tests/crazygames-profile.test.ts and tools/tests/crazygames-training.e2e.mjs verify encryption, saved credits and authored input using host mocks; live leaderboard acceptance and cloud backup remain pending' },
  'CrazyGames Web exports connect the official v3 SDK':
    { notCertifiable: 'export settings and external host services; pipeline/tests/crazygames-profile.test.ts and tools/tests/crazygames-training.e2e.mjs verify initialization, loading, ad ownership and mute using mocks; official platform and physical device acceptance remain pending' },
  'Poki training reports authored gameplay and ad outcomes':
    { notCertifiable: 'channel-specific SDK callbacks and authored training state; tools/tests/poki-training.test.ts and poki-training.e2e.mjs verify mocked input, lifecycle and ad outcomes; official Poki Inspector and physical device acceptance remain pending' },
  'Web exports can select the Poki channel':
    { notCertifiable: 'export settings and an external host SDK contract; pipeline/tests/poki-profile.test.ts verifies script injection and SDK fallback, while runtime Ads tests verify break ownership; official Poki acceptance remains pending' },
  'Playable scenarios run in headless Chromium and save bound evidence':
    { notCertifiable: 'verification tooling rather than a packaged scene capability; tools/tests/verify-playable.test.ts and verify-playable.e2e.mjs verify replay and bound evidence using network mocks; live ad-network acceptance remains pending' },
  'Playable asset quality adapts to the measured delivery budget':
    { notCertifiable: 'export-time asset encoding and delivery size selection rather than standalone scene behavior; pipeline tests verify candidate quality, opt-outs and archive budgets; visual quality and live network acceptance still require runtime evidence' },
  'Playable creatives have a local container preview':
    { notCertifiable: 'a local mock host and CLI preview surface rather than a packaged scene capability; preview tests verify lifecycle callbacks, store gesture records and delivery hashes; mocks do not certify ad-network acceptance' },
  'Playable exports report static checks and pending acceptance':
    { notCertifiable: 'export diagnostics rather than standalone scene behavior; playable export tests verify SDK tags, resource references, orientation and delivery hashes; CTA, lifecycle and device/network acceptance remain pending runtime evidence' },
  'TikTok and overseas Pangle package the same playable project':
    { notCertifiable: 'network-specific archive and host SDK contracts; pipeline/tests/export-playable.test.ts and playable-mraid.test.ts verify packaging and bridges; live ad-network acceptance remains pending' },
  'Playable exports handle Mintegral start, completion and retry':
    { notCertifiable: 'host container lifecycle rather than standalone scene behavior; sdk/tests/playable-host-pause.test.ts and pipeline/tests/export-playable.test.ts verify start, pause and packaging; live Mintegral acceptance remains pending' },
  'Mobile controls share InputMap and device capability results':
    { notCertifiable: 'mobile-controls certifies virtual input and UI on packaged Web and mini-game targets; sdk/tests/virtual-controls.test.ts, input-map-virtual.test.ts and device.test.ts hold control cancellation and device adapter results; motion, vibration and wake still need physical device acceptance' },
  'Sprite playback can be tried independently of its state machine':
    { certifies: 'animation' },
  'Disk cache budgets preserve offline content versions':
    { notCertifiable: 'host storage management and connected-device Profiler controls, rather than a packaged scene; sdk/tests/content-cache-budget.test.ts and hot-update-cache-budget.test.ts hold offline version protection, and desktop/tests/content-cache-section.test.tsx holds the management UI' },
  'Material state can be applied as one complete snapshot':
    { notCertifiable: 'an SDK mutation and ownership contract; sdk/tests/material.test.ts, material-texture-leases.test.ts and the material-live-textures editor check hold snapshots, lifetime and saved Play parity' },
  // — 0.77.0 —
  "Text input hints can follow the game's language":
    { notCertifiable: 'no golden project authors a localized placeholder yet; sdk/tests/ui-text-input-view.test.ts holds placeholder localization and invalidation' },
  'The UI Debugger follows the live game':
    { notCertifiable: 'an editor inspection tool, not packaged game behaviour; desktop/tests/ui-debugger-data.test.ts and ui-debugger-events.test.tsx hold the runtime data and event recording' },
  'A selected camera has a preview without advancing gameplay':
    { notCertifiable: 'an editor surface; the camera-preview editor check holds Play pixel parity and recurring capture budget' },
  'Tilemap edits can be reviewed before applying them':
    { notCertifiable: 'an editor review surface, not packaged game behaviour; editor authoring checks hold tilemap operations before export' },
  'Device quality profiles can be previewed in the editor':
    { notCertifiable: 'an editor preview setting; the device-quality editor check and sdk/tests/quality-runtime.test.ts hold profile switching' },
  // — 0.76.0 —
  "A directional light can be the environment's sun":
    { notCertifiable: 'no golden project lights from an HDRI with a sun in it; pipeline/tests/environment-import.test.ts holds the sun found on import and the environment-sun editor check the light that follows it' },
  "Baked light is a lit surface's indirect light":
    { certifies: 'lightmap' },
  'A model whose second UV set cannot be baked into gets a lightmap UV in its place':
    { notCertifiable: 'an import, which no golden project re-runs; pipeline/tests/lightmap-uv.test.ts holds the unwrap and when it is chosen' },
  // — 0.75.0 —
  "A cutout's edge is antialiased":
    { notCertifiable: 'no golden project draws an alpha-cutout material; the corpus-cutout-edge and corpus-cutout-edge-gamma render gates hold it on both backends, on Khronos\'s AlphaBlendModeTest' },
  'Project Health names the textures a material reads as data while they are still decoded as colour':
    { notCertifiable: 'an editor preflight finding, which no game behaviour shows; pipeline/tests/data-texture-audit.test.ts and the data-textures editor check on Khronos\'s WaterBottle hold it' },
  'Importing a model brings its lights and cameras':
    { notCertifiable: 'an import, which no golden project re-runs; pipeline/tests/gltf-import.test.ts and pipeline/tests/fbx-import.test.ts hold it, the FBX one red without the axis options' },
  "A cutout's mip levels keep its coverage":
    { notCertifiable: 'a texture cook setting no golden project sets; pipeline/tests/ktx2-mips.test.ts, texture-cook-decision.test.ts and imported-image-settings.test.ts hold it' },
  // — 0.74.0 —
  'Android release signing':
    { notCertifiable: 'how a Shipping APK is signed, which no game behaviour shows; pipeline/tests/project-export-options.test.ts and the editor\'s android-apk / android-aab tests hold it' },
  'EmscriptenGLX on WeChat':
    { notCertifiable: 'an opt-in build of the WeChat engine that draws the same frame; sdk/tests/minigame-glx.test.ts and pipeline/tests/export-wechat.test.ts hold it, and verify:glx checks the fallback' },
  'A connected development build says which graphics API it draws through':
    { notCertifiable: 'an editor readout of a development build; sdk/tests/debug-channel-graphics.test.ts holds it' },
  'A connected development build can be asked for the whole frame it composited':
    { notCertifiable: 'an agent tool over a development build, run on a WeChat phone and in the browser; no automated check holds it yet' },
  'Web and mini-game packages decode Zstandard-supercompressed KTX2':
    { notCertifiable: 'no golden project ships a KTX2 made outside Estella; sdk/tests/basis-mip-chain-wasm.test.ts decodes a supercompressed chain through the built transcoder' },
  'A single-level KTX2 made outside Estella ships with a mip chain':
    { notCertifiable: 'no golden project ships a KTX2 made outside Estella; pipeline/tests/ktx2-mips.test.ts and sdk/tests/basis-mip-chain-wasm.test.ts hold the splice and the upload' },
  'Exporting compresses textures on every core':
    { notCertifiable: 'how fast an export runs, with byte-identical output; pipeline/tests/cook-assets.test.ts encodes through the pool' },
  'Exporting again is fast when the art has not changed':
    { notCertifiable: 'how fast an export runs, not what it ships; pipeline/tests/ktx2-mips.test.ts holds the cache' },
  'A scene\'s preload says what each asset type cost it':
    { notCertifiable: 'a log line and a returned field, read on Bistro; no automated check holds the field yet' },
  'KTX2 textures transcode on worker threads':
    { notCertifiable: 'the same textures, decoded off the main thread; sdk/tests/basis-workers.test.ts holds the worker script and its fallback' },
  'Web exports pack their small assets into a few files':
    { notCertifiable: 'how a web package lays out its files; every web golden package boots through its packs, and pipeline/tests/asset-packs.test.ts and sdk/tests/packed-backend.test.ts hold them' },
  'Importing a model converts its DDS textures to PNG':
    { notCertifiable: 'an import step, not game behaviour; pipeline/tests/dds-decode.test.ts and pipeline/tests/model-images.test.ts hold it' },
  'An FBX model\'s specular map can be read as packed ORM':
    { notCertifiable: 'an import setting; pipeline/tests/fbx-import.test.ts holds it' },
  'An FBX material takes its alpha from its base colour image':
    { notCertifiable: 'an import step; pipeline/tests/model-images.test.ts and pipeline/tests/fbx-import.test.ts hold it' },
  'A project file\'s settings that nothing reads are named instead of dropped':
    { notCertifiable: 'an editor and export warning; pipeline/tests/manifest-ignored-keys.test.ts holds it over every shipped project' },
  'A model import says when a map\'s pixels contradict its slot':
    { notCertifiable: 'an import warning; pipeline/tests/model-images.test.ts holds it' },
  'An export warns about a signing key committed with the project':
    { notCertifiable: 'an export warning; pipeline/tests/committable-secrets.test.ts holds it' },
  'Export profiles':
    { notCertifiable: 'which settings an export uses, not what a game does; pipeline/tests/project-export-options.test.ts and the editor\'s export-profile-store test hold it' },
  // — 0.73.0 —
  'A connected native build\'s frame can be captured and replayed':
    { notCertifiable: 'a development tool over a frame the game already draws; sdk/tests/frame-capture-copy.test.ts holds the native read path, and it was run on the macOS host and in the Android emulator' },
  'A native development build names its device to the editor':
    { notCertifiable: 'how the editor labels a connected build, not something a game does; sdk/tests/native-host-bridge.test.ts holds it' },
  'A native development build connects to the editor':
    { notCertifiable: 'a development build\'s line to the editor, which no shipping game carries; sdk/tests/native-socket.test.ts holds the socket, and it was run on the macOS host and in the Android emulator' },
  'The Profiler shows which content revision a connected build runs':
    { notCertifiable: 'an editor readout of a device\'s hot-update state; the remote-frame-debugger editor check and verify-remote-capture (web and WeChat) hold it' },
  'The build\'s size report shows the start screen on its own line':
    { notCertifiable: 'a line in the build report, not game behaviour; pipeline/tests/export-splash.test.ts holds it' },
  'Connected development builds are named by the device they run on':
    { notCertifiable: 'how the editor labels a connected build; the remote-frame-debugger editor check and verify-remote-capture (web and WeChat) hold it' },
  'The Profiler shows what the debug channel costs a connected build':
    { notCertifiable: 'an editor readout of the channel\'s own cost; the remote-frame-debugger editor check and verify-remote-capture (web and WeChat) hold it' },
  'The Outliner can show a connected development build\'s world':
    { notCertifiable: 'an editor view of a device\'s world, read-only; the remote-frame-debugger editor check and verify-remote-capture (web and WeChat) hold it' },
  'A development build connected to the editor can be watched and driven from it':
    { notCertifiable: 'development tooling around a build no shipping game is; the remote-frame-debugger editor check and verify-remote-capture (web and WeChat) hold it' },
  'The Frame Debugger can capture and replay a frame of a development build running outside the editor':
    { notCertifiable: 'development tooling over a frame the game already draws; the remote-frame-debugger editor check and verify-remote-capture (web and WeChat) hold it' },
  // — 0.72.0 —
  'A frame can be captured draw call by draw call, and replayed up to any one of them.':
    { notCertifiable: 'an editor panel and three agent tools over a frame the game already draws; the frame-debugger editor check and the frame-debugger-2d/3d/split render scenes hold it on both backends' },
  'A project can be packaged as a Huawei quick game (华为快游戏).':
    { notCertifiable: 'a package only its vendor\'s host boots, and the golden runner mounts WeChat and Douyin alone; pipeline/tests/export-huawei.test.ts holds the package it writes, byte for byte signed as Huawei\'s own tool signs it (rpk.test.ts)' },
  'A project can be packaged for Alipay (支付宝小游戏).':
    { notCertifiable: 'a package only its vendor\'s host boots, and the golden runner mounts WeChat and Douyin alone; pipeline/tests/export-alipay.test.ts holds the package it writes' },
  'A project can be packaged as a quick game — one signed `.rpk` for vivo, OPPO, Xiaomi and Honor (快游戏联盟).':
    { notCertifiable: 'a package only its vendor\'s host boots, and the golden runner mounts WeChat and Douyin alone; pipeline/tests/export-quickgame.test.ts holds the package it writes, and it was booted by hand in vivo\'s own engine on an emulator' },
  'A project can be packaged for Bilibili (B 站).':
    { notCertifiable: 'a package only its vendor\'s host boots, and the golden runner mounts WeChat and Douyin alone; pipeline/tests/export-bilibili.test.ts holds the package it writes' },
  'A project can be packaged for Kuaishou (快手).':
    { notCertifiable: 'a package only its vendor\'s host boots, and the golden runner mounts WeChat and Douyin alone; pipeline/tests/export-kuaishou.test.ts holds the package it writes' },
  'The `record-share` example.':
    { notCertifiable: 'a sample of the recorder, which records only where a host does (a mini-game vendor) and the editor\'s play mode; check-examples builds and type-checks it' },
  '`tsc` and an outside editor type-check the official packages too.':
    { notCertifiable: 'files a project carries for tools outside the engine; no game frame reads them, and check-examples type-checks every example through the same mapping' },
  'A game can record a run and share the clip.':
    { notCertifiable: 'the host\'s screen recorder, which only a mini-game vendor has and the golden runner does not mount; minigame-recorder, web-recorder and profile-recorder tests hold each host\'s side' },
  // — 0.71.0 —
  'Settings can find out whether a model reads pictures, instead of asking you to know.':
    { notCertifiable: 'an editor settings row and one request to the model vendor; no game frame is'
      + ' involved; tests/vision-probe.test.ts held the picture and the reading of the answer until the built-in agent was removed' },
  'The agent can take an overview and a close-up instead of one full-size picture.':
    { notCertifiable: "the editor agent's capture tools; the capture-framing editor check holds both"
      + ' implementations against a real window' },
  'Every screenshot in the agent\'s transcript says where it went.':
    { notCertifiable: "a line in the editor's agent transcript; nothing of it ships" },
  'The build dialog says which engine services a target can provide.':
    { notCertifiable: 'a line the dialog reads from serviceSupport.ts before a package exists; nothing'
      + ' of it ships, and service-support.test.ts holds each verdict to its source' },
  'The build says what the start screen\'s logo costs the page.':
    { notCertifiable: 'a byte count in the export report, not a frame; the page around the game is'
      + ' held by launch-export' },
  'You can tell the editor which models your account has seen take an image.':
    { notCertifiable: 'an editor setting that decides whether the agent sends a screenshot; no game'
      + ' behaviour reads it' },
  // — 0.70.0 —
  'A project can be exported as a Douyin (抖音) mini-game.': { certifies: 'minigame-vendor' },
  'A sprite can be drawn whole even when its texture carries a 9-slice border.':
    { certifies: 'sprite-draw-mode' },
  'The start screen is yours: a logo, a background and a minimum display time.':
    { notCertifiable: 'the page AROUND the game — no golden project configures one, and'
      + ' launch-export already refuses any web package whose start screen never faded' },
  'A packaged game now says it is loading.':
    { notCertifiable: 'as above: the page around the game, held by the launcher rather than'
      + ' by a frame the game drew' },
  'The build dialog states a platform\'s size caps before you package.':
    { notCertifiable: 'a number the dialog reads out of sizeBudget.ts before a package exists;'
      + ' nothing of it ships' },
  'Douyin is selectable in the build dialog and has its own texture Import Settings tab.':
    { notCertifiable: 'editor rows; what they produce is the Douyin package, which'
      + ' input-actions packages and boots at the release tier' },
  'A mini-game says how far along its boot is, not just that it is loading.':
    { notCertifiable: 'the HOST\'s indicator, which is the vendor\'s own overlay and never a'
      + ' frame of the game; the stand-in host records the last stage for the launcher' },
  'A UI node can keep clear of WeChat\'s capsule menu, which the safe area does not cover.':
    { notCertifiable: 'it moves a node only on a host that draws a capsule, and the stand-in'
      + ' host the mini-game pairs run in draws none' },
  'A WeChat mini-game now carries only the optional subsystems its project uses.':
    { notCertifiable: 'a byte count no frame shows — a package that dropped a subsystem its'
      + ' content uses fails the wechat pairs\' pixel parity, which is where it is caught' },
  'The engine can ship outside a WeChat mini-game\'s main package entirely.':
    { certifies: 'subpackage' },
  'A WeChat mini-game can ship its engine compressed, freeing a third of the main package.':
    { notCertifiable: 'as above — bytes, not pixels; the compressed package boots in the'
      + ' stand-in host and export-wechat holds the naming both halves agree on' },
  // — 0.69.0 —
  '`getResourceStats()` reports the memory kept to survive a lost GPU.':
    { notCertifiable: 'a byte count no frame shows; the resource census reads it as'
      + ' render.rm.retainedBytes and device-roundtrip-text holds it under a 64 KiB ceiling' },
  'Geometry edges are anti-aliased on WebGPU, which is every native build.':
    { notCertifiable: 'multisampling is the backend\'s, and a golden pair reads editor-against-package'
      + ' agreement — two matching HARD edges would pass it; aa-edge and aa-edge-post read the soft'
      + ' values, and both backends now read the same ones' },
  'The build size report says why a file is in your package, and what changed since the last build.':
    { notCertifiable: 'a description of the package written beside it — no byte of it ships;'
      + ' the cook tests hold the attribution chain and the two-build comparison' },
  'A build the preflight objects to can be packaged anyway.':
    { notCertifiable: 'the door a build is started through, not what a build contains; the'
      + ' project-health editor check refuses a broken project and then answers the refusal' },
  'The editor\'s faintest label colour is readable.':
    { notCertifiable: 'the editor\'s own text colour, which no package renders; check-theme holds the'
      + ' whole --text ramp to 4.5:1 on the surfaces text sits on' },
  'The build size chart\'s video slice stops shouting.':
    { notCertifiable: 'a panel colour in the editor reading a build, never a byte in one;'
      + ' check-theme holds the label ramp quieter than the viewport\'s' },
  // — 0.68.0 —
  'Gameplay you can draw.': { certifies: 'script-graph' },
  'A graph can call another graph.': { certifies: 'script-graph' },
  'A graph can change the scene.': { certifies: 'script-graph' },
  'A scene can hold a thousand of something again.':
    { notCertifiable: 'a draw-call count: a merged run draws the picture separate draws did, so no'
      + ' package frame can show it; the per-instance irradiance it carries reaches the picture as'
      + ' light-probe, and the mesh-instancing editor check counts the draws' },
  'What a shiny thing reflects indoors is the room, not the sky.': { certifies: 'reflection-probe' },
  'The bake\'s ray tracer walked its own tree wrong.': { certifies: 'lightmap' },
  'A material-shaded surface shaded itself at z = 0.': { certifies: 'reflection-probe' },
  'A wall can stop a frame from drawing what is behind it.': { certifies: 'occlusion-culling' },
  'Decals you can place.': { certifies: 'decal' },
  'A decal\'s geometry, cut.': { certifies: 'decal' },
  'A surface can say it goes ON another one.': { certifies: 'decal' },
  'A scatter brush.':
    { notCertifiable: 'an editor tool whose product is ordinary entities — a package carries the'
      + ' copies, never the brush; the scatter-scale editor check opens, walks and saves 8000 of them' },
  'A mesh has somewhere to put its own vertex attributes.':
    { notCertifiable: 'where the per-object record is stored: every 3D package draws through it, so'
      + ' a project certifying it would certify drawing at all; both render verify tiers and'
      + ' check-mesh-instance-record hold the layout and the free slots' },
  'Automation can read what a frame cost.':
    { notCertifiable: 'a probe for automation, not a behaviour a player meets; the frame-cost'
      + ' readers in the verifiers are its consumers' },
  'A sound anything authored can start.': { certifies: 'authored-sound' },

  // — 0.67.0 —
  'A mesh can be read through the light that was baked into it.': { certifies: 'lightmap' },
  'The bake itself: lights become an atlas.': { certifies: 'lightmap' },
  'A bounce carries the colour of what it came off.': { certifies: 'lightmap' },
  'Stock geometry takes a bake, and the density suits this engine\'s units.':
    { certifies: 'lightmap' },
  'A room in the corpus is actually lit.': { certifies: 'lightmap' },
  'Light probes: what lights a thing a bake cannot hold still.': { certifies: 'light-probe' },
  'A bake now solves the probes too, and refuses to light what moves.':
    { certifies: 'light-probe' },
  'A model can be given somewhere to receive baked light.':
    { notCertifiable: 'the import setting that writes a second UV set into an .esmesh; the one'
      + ' scene that ships baked is built from stock geometry, whose UVs a bake derives per run,'
      + ' so no package carries an IMPORTED unwrap. unwrap.test.ts holds the layout, and'
      + ' check-import-settings holds that the setting has a reader' },
  'Bake Lighting.':
    { notCertifiable: 'the editor command that triggers a bake — a package carries the atlas,'
      + ' never the menu item that wrote it, and that atlas is certified as lightmap. The'
      + ' end-to-end editor check bakes a real scene and reads the saved document back' },
  'A scene says how it is lit, and whether its light still describes it.':
    { notCertifiable: 'a bake\'s INPUTS and whether they still match: the knobs change nothing a'
      + ' package draws, and staleness is a question only the editor asks. What ships is the'
      + ' light itself, certified as lightmap and light-probe, and the corpus-bake gate holds'
      + ' the committed atlas against a fresh bake so a stale one cannot pass as correct' },

  // — 0.66.0 —
  'A model brings the shapes it can be blended towards.': { certifies: 'morph-target' },
  'A controller is a stack of machines, not one.': { certifies: 'animation-layers' },
  'A layer writes the part of the rig it was given.': { certifies: 'animation-layers' },
  'The third-person rig runs and swings at the same time.': { certifies: 'animation-layers' },
  'A blend mixes its neighbours instead of picking one.': { certifies: 'animation-blend' },
  'A blend over a plane.': { certifies: 'animation-blend-2d' },
  'A clip means the same thing on a rig bound differently.': { certifies: 'animation-retarget' },
  'One clip drives rigs that do not share its bone names.': { certifies: 'animation-retarget' },
  'The posed skeleton can be made to reach something.': { certifies: 'animation-ik' },
  'A blend is something an author can make.':
    { notCertifiable: 'the editor\'s motion picker — a game ships the blend, never the panel that'
      + ' made it, and what the panel produces is certified as animation-blend. The animator'
      + ' editor checks drive this door against a real editor' },
  'A step of gameplay nobody has seen yet, and can take it back':
    { notCertifiable: 'a scope a GAME opens around its own mutation: nothing is left behind when'
      + ' it is abandoned, so a package that used it would look exactly like one that did not.'
      + ' Held by the speculation clauses, which check all three ways a step leaks' },
  'A step can be asked whether it is a function of the world.':
    { notCertifiable: 'a question asked in a test, and both runs are taken back — a game that'
      + ' asks it plays the same as one that does not. multiplayer-arena\'s applyMove is'
      + ' module-local game code, so a game holds its own rule from its own test' },

  // — 0.65.0 —
  'A spatial source you can hear in the audio demo.': { certifies: 'audio' },
  'A ScrollView scrolls where the editor drops it.': { certifies: 'ui-widgets' },
  'The UI controls demo authors its widgets instead of building them.': { certifies: 'ui-widgets' },
  'A 3D body is the shape its collider names.': { certifies: 'physics-3d' },
  'Every 3D collider shape and joint, authored in a scene.': { certifies: 'physics-3d' },
  'Every 2D collider shape and joint, authored in a scene.': { certifies: 'physics' },
  'A sorting group in the sprite demo.': { certifies: 'sprite-sorting' },
  'Six components a shipped scene now authors.': { certifies: 'sprite-mask' },
  'The starfield drifts by `Velocity`.': { certifies: 'velocity-motion' },
  'A spatial source\'s reach is drawn.':
    { notCertifiable: 'a shape in the EDITOR viewport — a game draws no gizmos, so no package'
      + ' can show it; check-gizmo-coverage holds that the extent is drawn at all and'
      + ' gizmo-chrome measures the ink in a real editor' },
  'The outliner switches an entity off.':
    { notCertifiable: 'an editor panel over the tag; what the tag DOES is the entry below,'
      + ' and the entity-disable check drives this door end to end' },
  'A disabled entity is actually skipped.':
    { notCertifiable: 'no certified project switches anything off — the one scene that does is'
      + ' enemy-ai-3d, which is not one. Held by sdk/tests/disabled-entities.test.ts and the'
      + ' entity-disable editor check, which watches a query answer without the subtree' },
  'A joint\'s anchors say whose body they are on.':
    { notCertifiable: 'Inspector prose over fields a package already carries; what the anchors'
      + ' place is certified as physics and physics-3d' },
  'A bitmap font is an asset the editor knows.':
    { notCertifiable: 'an editor type, and the corpus\'s only bitmap font is the pixel-RPG'
      + ' TEMPLATE\'s — a template is not a certified project. check-asset-vocabulary holds the'
      + ' type against what an import writes' },
  'A build keeps the page a bitmap font names.':
    { notCertifiable: 'as above: the font that proves it lives in a template, so no certified'
      + ' package carries one. pipeline/tests/document-ref-cook-deps.test.ts holds the edge' },

  // — 0.64.0 —
  'A 2D light can take the shape of a texture': { certifies: 'lighting-2d' },
  'A 2D light can be shaped, and its shadows can be less than total': { certifies: 'lighting-2d' },
  'A sprite states where it sits inside its sorting layer': { certifies: 'sprite-sorting' },
  'A subtree can sort as one unit': { certifies: 'sprite-sorting' },
  'A sprite can be cut by another sprite\'s shape': { certifies: 'sprite-mask' },
  'A polygon collider takes any ring, concave and unbounded': { certifies: 'physics' },
  'An `.aseprite` file imports':
    { notCertifiable: 'an import act: a package holds the sheet and the clips it produced and'
      + ' never the .aseprite, so what a game can show is animation — the format itself is held'
      + ' by pipeline/tests/aseprite-import.test.ts and the editor\'s aseprite-import check' },
  'A `.psd` file imports':
    { notCertifiable: 'the same shape: a package holds the PNGs and the prefab the import wrote,'
      + ' never the .psd; the layer stack is held by the pipeline tests and the editor check' },
  'A polygon collider can take the sprite\'s own silhouette':
    { notCertifiable: 'an EDITOR act — the ring it writes is an ordinary collider, certified as'
      + ' physics; the trace itself is held by alpha-outline.test.ts and the collider-trace check' },
  'A texture\'s geometry is one picture':
    { notCertifiable: 'an Inspector surface over metadata a package already carries; what it'
      + ' authors (9-slice borders, sheet cells) is drawn by the sprite capabilities above' },

  // — 0.63.0 —
  'One number turns the sky, the irradiance and the reflection': { certifies: 'environment' },
  'A second UV set survives the import boundary':
    { notCertifiable: 'the channel a lightmap is read through. It has a reader now — the bake —'
      + ' but the one scene that ships baked is built from stock geometry, whose UVs a bake'
      + ' derives per run, so no package carries an IMPORTED unwrap; check-mesh-vocabulary holds'
      + ' the two halves of the format and the .esmesh decode fixtures hold the bytes' },
  'The camera a frame was drawn with is a value anyone can hold':
    { notCertifiable: 'a publication the renderer makes for overlay authors; a game draws from the'
      + ' resolve directly and never asks which camera a past frame used' },
  'A commit says when the camera CHANGED':
    { notCertifiable: 'the same publication\'s change signal, consumed by the editor overlay;'
      + ' camera-commit.test.ts asserts the divergence a game cannot see' },
  'A renderer-owned geometric overlay':
    { notCertifiable: 'the EDITOR\'s overlay geometry, drawn by the engine for it; a package has no'
      + ' gizmos, and the editor checks plus profile_frames are what hold it' },
  'A capture carries the brackets inside a phase':
    { notCertifiable: 'a shape inside a profile capture, read by profile_frames; a game pays the'
      + ' same time whichever bracket is named' },
  'A volume\'s effects are an authored field':
    { notCertifiable: 'an Inspector door onto effects the runtime already had; what a volume DOES'
      + ' is certified by ssao, and the editor suite owns the authoring' },
  'Go to Anything':
    { notCertifiable: 'an editor palette; the editor suite owns it' },
  'Third Person Character is something you can ask for':
    { notCertifiable: 'a Create-menu entry; the composition it produces is exactly what'
      + ' third-person certifies, and asking for it is an editor act' },
  'Every open document reconciles a change made on disk':
    { notCertifiable: 'open editor documents against a watcher; a package opens no document' },
  'A build belongs to the editor':
    { notCertifiable: 'the lifetime of a package JOB, which exists only before a package does' },
  'A slow plugin says so where the plugins are listed':
    { notCertifiable: 'a projection of PerfMonitor into the editor\'s plugin list; a game loads no'
      + ' editor plugin' },
  'A health report says which moment it is a reading of':
    { notCertifiable: 'freshness of a verdict taken BEFORE a package exists; the editor check and'
      + ' check-project-health hold it' },
  'A drop target answers while the pointer is still down':
    { notCertifiable: 'a drag gesture inside the editor; a game has no drop targets' },
  'Every discrete camera intent travels':
    { notCertifiable: 'how the EDITOR\'s eye moves between poses; a game moves its own camera and'
      + ' the editor checks establish the poses they capture from' },

  // — 0.62.0 —
  'Play streams the world the way a package does': { certifies: 'world-streaming' },
  'World Workspace: the report says where its cells are':
    { notCertifiable: 'coordinates ON the residency report, read by the editor\'s World panel and'
      + ' by verify-world-residency; a game consumes the cells and never asks where they are' },
  'Readying is a named preparation phase':
    { notCertifiable: 'a phase name in the preparation interval, read by the residency bench;'
      + ' a game pays the cost either way and cannot tell which phase carried it' },
  'Workspace Continuity: a project reopens where it was left':
    { notCertifiable: 'an editor session across two processes; a package has no workspace,'
      + ' and desktop/scripts/editor-checks/workspace-continuity.mjs is the proof' },
  'Project Health / Preflight: whether a project can ship has one author':
    { notCertifiable: 'a verdict taken BEFORE a package exists; check-project-health and the'
      + ' editor check hold it, and a shipped game is what it permits rather than what it tests' },
  // — 0.61.0 —
  'World streaming': { certifies: 'world-streaming' },
  'Level of detail': { certifies: 'level-of-detail' },
  'An inventory of what the engine\'s runtime contract facts':
    { notCertifiable: 'an inventory OF contracts; check-contract-inventory reads it, and no game act exercises it' },
  'Two ways out of an animation': { certifies: ['animation-events', 'root-motion'] },
  'Emission asks the shape': { certifies: 'particles' },
  'Screen-space ambient occlusion': { certifies: 'ssao' },
  'The hitch when something first becomes visible': { certifies: 'shader-readiness' },
  'A mesh comes back after a device loss':
    { notCertifiable: 'a playthrough cannot lose the device; the device-loss harness is the proof' },
  'A texture\'s compression is two decisions':
    { notCertifiable: 'a cook/upload pair, read by check-texture-format; a game ships the result and cannot tell the two records apart' },
  'The shadow atlas and the light cap name who they turned away':
    { notCertifiable: 'a census of refusals, read by check-shadow-plan and check-light-cap' },
  'The post chain commits to one intermediate format':
    { notCertifiable: 'one format per frame, read by check-hdr-format' },
  'The built-in audio buses are declared once': { certifies: 'audio' },
  'A saved map says which encoding it was painted under': { certifies: 'tilemap' },
  'An event payload has a shape': { certifies: 'ecs' },
  'A game can state what its own run has reached':
    { notCertifiable: 'the playthrough seam every certification runs THROUGH, not a capability it certifies' },
  'The multiplayer example ships the server': { certifies: 'networking' },
  'The packaged native host answers the AOT conformance fixture':
    { notCertifiable: 'a conformance fixture across two hosts; no game content decides it' },
  'An inventory of the decisions the engine takes':
    { notCertifiable: 'an inventory OF decisions, read by check-decision-inventory' },

  // — 0.60.0 —
  'A sprite frame draws at its own size': { certifies: 'animation' },
  'A flipbook editor that reads in frames': { notCertifiable: 'an editor panel; the editor suite owns it' },
  'A spine skeleton nobody can see costs an advance': { certifies: 'spine' },
  'A spine frame that can say what it cost': { certifies: 'spine' },
  'A skeleton an editor can pose': { notCertifiable: 'an editor preview surface; the editor suite owns it' },
  'A hot update reaches what was built': { certifies: 'hot-update' },
  'A live binding follows the asset': { certifies: 'asset-lifecycle' },
  'A persistent entity owns what it carries out of its scene': { certifies: 'scene-transition' },
  'A ref-bound asset is owned as a slot': { certifies: 'asset-lifecycle' },
  'A render-graph pass can name a resource the graph must not bind':
    { notCertifiable: 'a graph authoring rule, read by check-frame-lifecycle' },
  'An offscreen preview is addressed by its handle':
    { notCertifiable: 'an editor preview surface; the editor suite owns it' },
  "GPU particles.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Contact shadows and screen-space bounce light.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Terrain and Foliage.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Separate material maps packed on import.":
    { notCertifiable: "An import-pipeline change, covered by the pipeline tests; no golden project's model sources exercise it, and a packaged game only sees its product." },
  "Skin and hair.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Anisotropic filtering.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Wilds example.":
    { notCertifiable: "Adds example scene content using existing rendering features; check-examples validates its sources. The example has not earned packaged-frame certification." },
  "Hair with Blender's highlight.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Hair shadows and diffuse.":
    { notCertifiable: "A rendering feature, covered by sdk/tests/hair-shader-shadow.test.ts and the render-scene pixel gates; no golden project places hair, and one packaged frame cannot decide a result that depends on the device." },
  "Hair drawn as locks.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Hair that reads as hair.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Character materials shade like the source.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "AgX view transform.":
    { notCertifiable: "A post-process effect, covered by the agx-chart render-scene pixel gate (known patches against Blender's own render) and sdk/tests/agx-lut.test.ts; no golden project's frame uses it." },
  "Hair maps from the model.":
    { notCertifiable: "An import-pipeline change, covered by pipeline/tests/character-materials.test.ts; no golden project's model sources exercise it, and a packaged game only sees its product." },
  "Spring-bone data in the file.":
    { notCertifiable: "An import-pipeline change, covered by pipeline/tests/spring-bone-source.test.ts; no golden project's model sources exercise it, and a packaged game only sees its product." },
  "Spring-bone collider handles.":
    { notCertifiable: "Editor interaction rather than a rendered game capability; desktop/tests/spring-collider-handles.test.ts checks the handles and what each drag sets." },
  "Spring-bone import.":
    { notCertifiable: "An import-pipeline change, covered by pipeline/tests/spring-bone-import.test.ts; no golden project's model sources exercise it, and a packaged game only sees its product." },
  "Spring-bone wind.":
    { notCertifiable: "Spring bones are covered by the test_springbone C++ suite; no golden project carries a rigged chain yet (check-corpus-authoring records SpringBone as owed)." },
  "Spring-bone authoring.":
    { notCertifiable: "Editor interaction rather than a rendered game capability; the editor's Details grouping and chain count are editor-side, covered by the editor tests." },
  "Spring bones.":
    { notCertifiable: "Spring bones are covered by the test_springbone C++ suite; no golden project carries a rigged chain yet (check-corpus-authoring records SpringBone as owed)." },
  "Water rows in the quality settings.":
    { notCertifiable: "Editor interaction rather than a rendered game capability; desktop/tests/quality-level-page.test.tsx and quality-level-settings.test.ts check the rows and what each saves." },
  "Built-in shaders ship with their modules.":
    { notCertifiable: "A packaging change, covered by the export and package-size tests and the mini-game size budgets; a golden project's frame is the same whichever module carries the shader source." },
  "Opaque models no longer vanish beside glass.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Water quality levels and a lite water.":
    { notCertifiable: "Water is covered by sdk/tests/water-quality.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Move gizmo plane handles closer in.":
    { notCertifiable: "Editor interaction rather than a rendered game capability; desktop/tests/gizmo-planes.test.ts checks the plane handle geometry." },
  "Water editing in the viewport.":
    { notCertifiable: "Editor interaction rather than a rendered game capability; desktop/tests/water-handles.test.ts checks the handles and the fields they write." },
  "Blended surfaces ordered against water.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Ripples and wakes.":
    { notCertifiable: "Water is covered by sdk/tests/water-ripples.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Waterline, caustics, shafts and a mirror under the water.":
    { notCertifiable: "Water is covered by sdk/tests/water-underwater.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Underwater view.":
    { notCertifiable: "Water is covered by sdk/tests/water-underwater.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Floating bodies.":
    { notCertifiable: "Water is covered by sdk/tests/water-floating.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Rivers and splines.":
    { notCertifiable: "Water is covered by sdk/tests/spline.test.ts and sdk/tests/water.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Lake outlines and shores.":
    { notCertifiable: "Water is covered by sdk/tests/water-shore.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Water bodies.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Cyber Rooftop update.":
    { notCertifiable: "Adds example scene content using existing rendering features; check-examples validates its sources. The example has not earned packaged-frame certification." },
  "Hair tips.":
    { notCertifiable: "A rendering feature, covered by the hair-tips render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Character materials on import.":
    { notCertifiable: "An import-pipeline change, covered by pipeline/tests/character-materials.test.ts; no golden project's model sources exercise it, and a packaged game only sees its product." },
  "Curvature-shaped skin scattering.":
    { notCertifiable: "A rendering feature, covered by the skin-preintegrate render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Skin detail normal layer.":
    { notCertifiable: "A rendering feature, covered by the skin-detail render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Cutout shadows for hair cards and leaves.":
    { notCertifiable: "A rendering feature, covered by the mesh-shadow-cutout render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Eye lid shadow.":
    { notCertifiable: "A rendering feature, covered by the eye-lid render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Eye shader.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Foliage.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Terrain.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Water.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Cloud shadows.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Voxel GI on WebGL2.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Cyber Rooftop example.":
    { notCertifiable: "Adds example scene content using existing rendering features; check-examples validates its sources. The example has not earned packaged-frame certification." },
  "Thin lines against the sky.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Cleaner contact shadows.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Details panels for the world.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "Subsurface scattering.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Refraction.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Ground-truth ambient occlusion.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A sharper upscale.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Motion blur, film grain and lens flare.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Shading layers.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Many lights.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Play on WebGPU.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "Voxel GI.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Compute effects.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Sky.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Time of day.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Weather.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Quality levels are edited in Settings.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "A G-buffer, and reflections that read it.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Rain, wet ground and puddles.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Auto Exposure and Depth of Field.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Height Fog and Light Shafts.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Screen Space Reflections.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Temporal Anti-Aliasing.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Smaller meshes on disk.":
    { notCertifiable: "An import-pipeline change, covered by the pipeline tests; no golden project's model sources exercise it, and a packaged game only sees its product." },
  "Levels of detail generated at import.":
    { notCertifiable: "An import-pipeline change, covered by the pipeline tests; no golden project's model sources exercise it, and a packaged game only sees its product." },
  "Steadier highlights on curved and bevelled surfaces.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A Neutral output transform.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Static batching.":
    { notCertifiable: "A rendering feature, covered by its render-scene pixel gates and unit tests; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Camera shots and nested sequences on the timeline.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "A `Planet`: ground on a sphere.":
    { notCertifiable: "A planet is covered by sdk/tests/terrain-sphere.test.ts, planet-gravity.test.ts, terrain-planet-collision.test.ts and worldgen-planet.test.ts; no golden project registers a planet provider yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "A far world is planned sparsely, and a failed asset load is tried again.":
    { notCertifiable: "Foliage and generated worlds are covered by sdk/tests/foliage-placements.test.ts, foliage-builder.test.ts, worldgen-plan.test.ts and worldgen-plants.test.ts; no golden project places a generated world or placed plants yet, so no packaged frame can certify them." },
  "A quality level sets how far plants keep their detail.":
    { notCertifiable: "A quality-profile row, covered by sdk/tests/quality.test.ts and quality-runtime.test.ts; no golden project places plants, so no packaged frame can show a level's detail distance." },
  "Placed plants cast shadows only as far as twice their detailed distance.":
    { notCertifiable: "A shadow-caster cut-off for placed plants, covered by the foliage and quality suites in sdk/tests; no golden project places plants, so no packaged frame can certify it." },
  "The editor lets go of a generated world while the game plays.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "Plants are instances of one mesh.":
    { notCertifiable: "Instanced plants are covered by sdk/tests/foliage-placements.test.ts and the test_batch_builder C++ suite; no golden project places plants, so no packaged frame can certify them." },
  "A project can keep folders out of its asset database.":
    { notCertifiable: "A pipeline and editor setting, covered by the pipeline and editor tests; it decides which files the asset database reads, which a packaged game cannot observe." },
  "Small plants need not cast a shadow.":
    { notCertifiable: "A shadow-caster cut-off for placed plants, covered by the foliage and quality suites in sdk/tests; no golden project places plants, so no packaged frame can certify it." },
  "A project plugin that needs trust says so.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "A game's generated ground shows in the editor.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "A lookup table is adopted as data.":
    { notCertifiable: "An import-pipeline change, covered by pipeline/tests/asset-meta-lut.test.ts and asset-meta-table.test.ts; no golden project carries a lookup table." },
  "An Outdoor Environment to create.":
    { notCertifiable: "An editor authoring surface, covered by the editor tests and authoring checks; a packaged game cannot observe the editor interface." },
  "An Online 3D starter.":
    { notCertifiable: "A project template, covered by pipeline/tests/project-scaffold.test.ts and desktop/tests/templates.test.ts and the starter-3d editor authoring check; a template is not a golden project." },
  "Start a project from the command line.":
    { notCertifiable: "A command-line tool, covered by pipeline/tests/project-scaffold.test.ts; it creates a project and is not part of one." },
  "Clouds drawn from a coverage picture.":
    { notCertifiable: "A rendering feature, covered by sdk/tests/cloud-shafts.test.ts and its render-scene pixel gates; no golden project places a cloud layer." },
  "A Display LUT.":
    { notCertifiable: "A post-process effect, covered by sdk/tests/display-lut.test.ts and the lut-grade render-scene pixel gate; no golden project places one." },
  "Light beams that follow the clouds.":
    { notCertifiable: "A rendering feature, covered by sdk/tests/cloud-shafts.test.ts and its render-scene pixel gates; no golden project places a cloud layer." },
  "Sparkle on the water.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "A generated world's plants.":
    { notCertifiable: "Foliage and generated worlds are covered by sdk/tests/foliage-placements.test.ts, foliage-builder.test.ts, worldgen-plan.test.ts and worldgen-plants.test.ts; no golden project places a generated world or placed plants yet, so no packaged frame can certify them." },
  "Each terrain layer says how it meets the others.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Placed plants.":
    { notCertifiable: "Foliage and generated worlds are covered by sdk/tests/foliage-placements.test.ts, foliage-builder.test.ts, worldgen-plan.test.ts and worldgen-plants.test.ts; no golden project places a generated world or placed plants yet, so no packaged frame can certify them." },
  "Water zones.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Wind and rain on the water.":
    { notCertifiable: "Water weather is covered by sdk/tests/water-weather.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Surf on the shore.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Terrain without cracks, and without end.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Terrain from a generator the game names, versioned.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Terrain collision, the same ground that is drawn.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Procedural chunks, with one owner and one budget.":
    { notCertifiable: "Procedural chunks are covered by sdk/tests/procedural-chunks.test.ts; no golden project streams generated chunks, so no packaged frame can certify them." },
  "Generated worlds.":
    { notCertifiable: "Foliage and generated worlds are covered by sdk/tests/foliage-placements.test.ts, foliage-builder.test.ts, worldgen-plan.test.ts and worldgen-plants.test.ts; no golden project places a generated world or placed plants yet, so no packaged frame can certify them." },
  "Which water a place is.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "An area without a heightmap is a window on its provider's ground.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Rays against the terrain, anywhere.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Far versions for generated decoration.":
    { notCertifiable: "Foliage and generated worlds are covered by sdk/tests/foliage-placements.test.ts, foliage-builder.test.ts, worldgen-plan.test.ts and worldgen-plants.test.ts; no golden project places a generated world or placed plants yet, so no packaged frame can certify them." },
  "Terrain modifiers, and zones that level their ground.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Terrain layers: up to eight kinds of ground, each with its normal and mask maps.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Foam is where waves burst, not along every shore.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Surf comes in from open water as lines.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "A river gives way where it runs into the sea or a lake.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Water meets the shore along a smooth line.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "The distance to the shore is a distance.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Heightmaps say how they hold their heights.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Rivers cut their beds.":
    { notCertifiable: "River beds are covered by sdk/tests/water-river-bed.test.ts; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Whether a place can be walked to.":
    { notCertifiable: "Terrain reachability is covered by sdk/tests/terrain-reach.test.ts; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "World rules as a file, with an editor.":
    { notCertifiable: "World rules are covered by sdk/tests/worldgen-rules-asset.test.ts; the editor for them is covered by the editor tests, and no golden project carries a WorldGen yet." },
  "How far a place is from the water.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "A vertex hook can hand the fragment a colour.":
    { notCertifiable: "A material-hook rendering feature, covered by the prepass-hook render-scene pixel gate and the terrain tests in sdk/tests; no golden project places a Terrain." },
  "Bakes run over frames, with progress.":
    { notCertifiable: "Baking is covered by sdk/tests/bakes.test.ts; a bake runs while a project is authored or opened and a packaged game does not run one." },
  "Eroded and warped terrain.":
    { notCertifiable: "Terrain erosion is covered by sdk/tests/terrain-erosion.test.ts; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Terrain layers without repeat, and with natural edges.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "A richer Terrain shader.":
    { notCertifiable: "Terrain is covered by sdk/tests/terrain-surface.test.ts, terrain-provider.test.ts, terrain-layers.test.ts and terrain-quadtree.test.ts and the terrain-look editor authoring check; no golden project carries a Terrain yet, so no packaged frame can certify it." },
  "Water mirrors the world.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Soft water edges.":
    { notCertifiable: "Water is covered by sdk/tests/water.test.ts, water-zone.test.ts and water-bodies.test.ts and the water-look editor authoring check; no golden project carries a WaterBody yet (check-corpus-authoring records it as owed), so no packaged frame can certify it." },
  "Plants keep out of the water.":
    { notCertifiable: "Foliage and generated worlds are covered by sdk/tests/foliage-placements.test.ts, foliage-builder.test.ts, worldgen-plan.test.ts and worldgen-plants.test.ts; no golden project places a generated world or placed plants yet, so no packaged frame can certify them." },
  "A quality level can smooth edges temporally.":
    { notCertifiable: "A rendering feature, covered by sdk/tests/quality.test.ts; no golden project selects temporal smoothing, and one packaged frame cannot decide a softness that depends on the device." },
  "An Offset side the layout drops is dimmed, with the reason i":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "Every render-graph pass has its own GPU time in the profiler":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "Optional tools a project switches on, fetched and checked by":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "Protobuf as a second optional tool: .proto files become Type":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "A session can speak protobuf, with the JSON wire kept for de":
    { notCertifiable: "Session and network code, covered by its unit tests and the loopback session suites; a packaged game's launch frame does not open a connection, so no golden act decides it." },
  "A text field can accept only digits.":
    { notCertifiable: "A UI input behaviour, covered by its unit test; no golden project has a filtered text field, and a packaged launch frame does not type into one." },
  "A web build can say which servers its game connects to.":
    { notCertifiable: "A web export setting, covered by the export pipeline's tests; the golden web packages declare no servers, and the policy only matters to a game that connects." },
  "A session can be told to redial now, and says why its link e":
    { notCertifiable: "Session and network code, covered by its unit tests and the loopback session suites; a packaged game's launch frame does not open a connection, so no golden act decides it." },
  "A session layer for online games that do not share a tick.":
    { notCertifiable: "Session and network code, covered by its unit tests and the loopback session suites; a packaged game's launch frame does not open a connection, so no golden act decides it." },
  "A random generator that gives the same numbers on every host":
    { notCertifiable: "A deterministic library function, covered by its unit tests (same sequence for the same seed); no golden project draws random numbers whose values a frame could decide." },
  "Sharpen on WebGL2.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Blob shadows.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Edge Outline, a coloured line at silhouettes and creases.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Filled polygons and joined strokes.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Toon and Matcap materials.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Drawing only the frames that can look different.":
    { notCertifiable: "A frame-scheduling option that is off unless a game turns it on, covered by its unit test; no golden project turns it on, and a launch frame cannot tell a skipped draw from a repeated one." },
  "Shaders that compile without stopping the frame.":
    { notCertifiable: "A shader-compilation option that is off unless a game turns it on, covered by its unit tests; no golden project turns it on, and one frame cannot decide whether the frame stopped." },
  "A depth prepass for the opaque scene.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A third mesh for a plant.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A generated world on worker threads.":
    { notCertifiable: "World generation on worker threads, covered by its unit tests (byte-for-byte equal to the main thread's); no golden project generates a world on workers." },
  "A flat world's generation on worker threads too.":
    { notCertifiable: "World generation on worker threads, covered by its unit tests (byte-for-byte equal to the main thread's); no golden project generates a world on workers." },
  "A planet's sea and sky.":
    { notCertifiable: "A planet-world feature, covered by its unit tests and the render-scene gates; no golden project carries a planet, and one packaged frame cannot decide a result that depends on the device." },
  "A generated world on a planet.":
    { notCertifiable: "A planet-world feature, covered by its unit tests and the render-scene gates; no golden project carries a planet, and one packaged frame cannot decide a result that depends on the device." },
  "A planet pulls and answers.":
    { notCertifiable: "A planet-world feature, covered by its unit tests and the render-scene gates; no golden project carries a planet, and one packaged frame cannot decide a result that depends on the device." },
  "A render origin for large worlds.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A planet's ground has the layers' textures.":
    { notCertifiable: "A planet-world feature, covered by its unit tests and the render-scene gates; no golden project carries a planet, and one packaged frame cannot decide a result that depends on the device." },
  "A planet's ground collides.":
    { notCertifiable: "A planet-world feature, covered by its unit tests and the render-scene gates; no golden project carries a planet, and one packaged frame cannot decide a result that depends on the device." },
  "Height Fog by height above a planet.":
    { notCertifiable: "A planet-world feature, covered by its unit tests and the render-scene gates; no golden project carries a planet, and one packaged frame cannot decide a result that depends on the device." },
  "Rich text reads the tags other engines write.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "Scroll areas can be pulled past an end and spring back.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "More easing curves.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "World content has a rectangle: `ContentRect`.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "RectAnchors: world content that follows its parent.":
    { notCertifiable: "Cocos Creator project conversion, covered by the converter's unit tests and the editor suite; no golden project is a converted Cocos project, so no packaged frame can decide it." },
  "The script bundle is not rebuilt for nothing.":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "Large projects open faster.":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "A model texture the project does not have is left off.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "An unlit mesh variant with tangents links.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Bursts on a schedule.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A 3D collider can sit off its entity.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Text can underline, and a box can grow to its text.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "An emitter runs on its own clock.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "An animator state can play at the speed of a parameter.":
    { notCertifiable: "A runtime feature, covered by its unit tests; no golden project uses it, and one packaged launch frame cannot decide it." },
  "Particles can carry an added velocity and be held to a speed limit.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "An emitter can start late.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Particles can be stretched along their velocity.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Fade a whole group of world content with one value: `GroupOpacity`.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A held pointer reports where it goes, and a hold can be given up.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "The engine's runtime tuning is a project setting.":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "Rows for the choices that could only be written into the project file.":
    { notCertifiable: "Editor or tooling behaviour rather than a rendered game capability; its own suites check it." },
  "Rain for a 2D scene.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Mist, wind in the grass, and roofs that fade over the player.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Footprints and ripples.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A 2D light can keep to a range of sprite layers.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "More 2D lights cast shadows at once.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A soft 2D shadow's smoothness is a quality setting.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "What the player can see, and what they have seen.":
    { notCertifiable: "A runtime feature, covered by its unit tests; no golden project uses it, and one packaged launch frame cannot decide it." },
  "A palette effect.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A 2D world streams on x and y.":
    { notCertifiable: "A runtime feature, covered by its unit tests; no golden project uses it, and one packaged launch frame cannot decide it." },
  "A generated 2D world.":
    { notCertifiable: "A runtime feature, covered by its unit tests; no golden project uses it, and one packaged launch frame cannot decide it." },
  "Grid placement, and what stands nearest.":
    { notCertifiable: "A runtime feature, covered by its unit tests; no golden project uses it, and one packaged launch frame cannot decide it." },
  "Save power when the battery is low or the device is hot.":
    { notCertifiable: "A runtime feature, covered by its unit tests; no golden project uses it, and one packaged launch frame cannot decide it." },
  "Bitmap fonts.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "Text can shrink to fit its box.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "A layer can be painted in hierarchy order.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "A text field can stand in the world.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "UI pages that exist only while they are wanted: `UIPages`.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "Virtual prefab instances.":
    { notCertifiable: "A runtime feature, covered by its unit tests; no golden project uses it, and one packaged launch frame cannot decide it." },
  "The loading screens say how far they are.":
    { notCertifiable: "A UI behaviour, covered by its unit tests; no golden project uses it, and a packaged launch frame does not drive it." },
  "A material can read a mesh's second uv set.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the render-scene pixel gates where it draws; no golden project places it, and one packaged frame cannot decide a result that depends on the device." },
  "Paste textures onto a blank texture: `TextureCanvas`.":
    { notCertifiable: "A rendering feature, covered by its unit tests and the Texture Canvas example run in the editor; no golden project pastes textures, and one packaged frame cannot decide a result that depends on the device." },
  "Pack several textures onto one canvas at run time: `TextureAtlas.pack`.":
    { notCertifiable: "A rendering feature, covered by its unit tests and by the Render Texture example run in the editor; no golden project packs textures, and one packaged frame cannot decide a result that depends on the device." },
  "PhysX as a second 3D solver.":
    { notCertifiable: "The solver is a project setting no golden project chooses; check-physics3d-physx runs the 98-behaviour 3D smoke against the PhysX module in CI, and verify-native-physx exports the 3D example on each solver and holds that the chosen one answered." },
  "A web game can run in a browser without WebAssembly.":
    { notCertifiable: "An opt-in packaging setting that no golden project turns on; the SDK suite runs against the JavaScript engine (ESENGINE_ENGINE=asmjs), and one packaged frame from a browser that has WebAssembly cannot decide the fallback." },
  "The Windows and Android hosts run the game":
    { notCertifiable: "A property of the native hosts, not of a game act; the native verifiers boot the hosts, and the speed is the bench/aot-native measurement, which no packaged frame decides." },
  "An Android package runs its `@compiled` systems as machine code.":
    { notCertifiable: "Needs an Android device to decide, which the golden runner does not drive; measured on a phone with the AOT bench." },
  "Mesh textures stream to the size their views need.":
    { notCertifiable: "A memory and bandwidth result, held by the texture-streaming and mip-need editor checks on the 3D examples; a packaged frame looks the same whether the texture streamed or not." },
  "Impostors.":
    { notCertifiable: "A rendering feature covered by impostor.test.ts and the impostor editor check; no golden project uses impostors." },
  "Billboards.":
    { notCertifiable: "A rendering feature covered by test_billboard_facing and the billboard editor check; no golden project uses billboards." },
  "A draw call budget per quality level.":
    { notCertifiable: "A counter and a profiler readout, covered by draw-budget.test.ts and the draw-budget editor check; no game act decides it." },
  "A first-person controller.":
    { notCertifiable: "A gameplay component covered by first-person.test.ts on the 3D physics module; no golden project is first-person." },
  "Ragdolls.":
    { notCertifiable: "A physics feature covered by ragdoll.test.ts and the ragdoll smokes on both 3D solvers (20 of 20); no golden project carries a ragdoll." },
  "Move along a spline, and a 2D ground along one.":
    { notCertifiable: "Covered by spline.test.ts and the editor's spline handles; no golden project lays a path or a band." },
  "Terrain brushes.":
    { notCertifiable: "An editor authoring tool and its engine edit, covered by terrain-sculpt.test.ts and the editor's terrain-sculpt-tools test; a packaged game does not paint terrain." },
  "`MouseButton.Left`, `Middle` and `Right`.":
    { notCertifiable: "An API name for values that already existed, covered by input-map.test.ts and the API baseline." },
  "`SceneManager.getLoading` and `whenLoadsSettle`.":
    { notCertifiable: "An API covered by scene-loads-settle.test.ts; no game act depends on asking what is loading." },
  "`App.setRunInBackground`.":
    { notCertifiable: "Behaviour of a hidden page, which a golden run (a visible frame) cannot reach; covered by app-run-in-background.test.ts." },
  "`CameraView.pointerToWorld` and `pointerRay`.":
    { notCertifiable: "An API of the camera view with no test of its own; no golden project turns a pointer into a ray, and a frame cannot show the conversion." },
  "`uvRectFromPixels`.":
    { notCertifiable: "A pure conversion from pixels to UV space with no test of its own; no golden project asks for it, and a frame cannot tell which helper made a rectangle." },
  "`pointerEvents: Receive` under a `None` ancestor.":
    { notCertifiable: "A hit-test rule covered by pointer-blocked-in-tree.test.ts; no golden project nests a Receive node under a None one." },
  "An asset path written into a component while the game runs is loaded.":
    { notCertifiable: "Covered by the asset field path tests on every core and by the export asset scan; no golden project writes an asset path at run time." },
  "`sceneOutOfBandFields`.":
    { notCertifiable: "A tooling query a game never calls; the MCP field edit uses it to name what to use instead, and it has no test of its own." },
  "An Ambient light can be two colours, sky and ground.":
    { notCertifiable: "A light setting no golden project uses, with no test of its own past the component field snapshot; a frame cannot tell which ambient made it." },
  "A material can hold more than seven textures, and Water gains a foam texture.":
    { notCertifiable: "Covered by the water-foam-map editor check; no golden project holds a material with that many textures or a foam map." },
  "Every row of Project Settings can be read and written by id over MCP.":
    { notCertifiable: "An editor tool, covered by the project-settings-mcp editor check; a packaged game loads no MCP." },
  "Glyphs can be put on the atlas before they are shown.":
    { notCertifiable: "An API covered by glyph-preload.test.ts, measured by hand on one phone; no golden project preloads glyphs." },
  "Voxel GI lights what the camera does not see, and bounces light more than once.":
    { notCertifiable: "A rendering feature covered by the voxel-gi, gi-contact and gi-cost editor checks; no golden project turns on voxel GI." },
  "An AI can draw 2D pictures.":
    { notCertifiable: "An editor tool, covered by image-raster.test.ts and the image-write editor check; what it makes is a plain png, which a packaged game cannot tell from any other." },
  "An AI can give a body standard bones, pose it, and model a limb by its sections.":
    { notCertifiable: "An editor authoring tool, covered by modeling-rig, modeling-humanoid and modeling-organic tests; a packaged game reads the model it wrote, not the steps." },
  "An AI can read shapes and colours off a picture as numbers.":
    { notCertifiable: "An editor tool, covered by look-trace.test.ts and the look-compare editor check; a packaged game loads no MCP." },
  "An AI can take a frame apart to see why it looks wrong.":
    { notCertifiable: "An editor tool, covered by the look-compare editor check; a packaged game loads no MCP." },
  "A fixed shadow map stays on what casts, and ambient occlusion leaves hair alone.":
    { notCertifiable: "Rendering fixes held by the gtao-thin editor check for occlusion; the shadow centre has no check of its own, and no golden project sets a shadowExtent." },
  "An AI can read a shape off a picture and model it.":
    { notCertifiable: "An editor authoring tool, covered by look-pictures, modeling-organic and modeling-sculpt tests; a packaged game reads the model it wrote, not the steps." },
  "`reference_compare` with a `region` shows the same part of both pictures.":
    { notCertifiable: "An editor tool, covered by the look-compare editor check; a packaged game loads no MCP." },
  "An AI can model a character's hair by where it goes, and draw on a surface.":
    { notCertifiable: "An editor authoring tool, covered by modeling-hair, modeling-stain and modeling-scatter tests; a packaged game reads the model it wrote, not the steps." },
  "An AI can put the game beside the pictures it is imitating.":
    { notCertifiable: "An editor tool, covered by look-pictures.test.ts and the look-compare editor check; a packaged game loads no MCP." },
  "An AI building a model can dress it in clothes that swing.":
    { notCertifiable: "An editor authoring tool, covered by modeling-drape.test.ts and the model-detail editor check, which walks one; no golden project wears a drape." },
  "An AI building a model can make hair.":
    { notCertifiable: "An editor authoring tool, covered by modeling-hair.test.ts and the model-detail editor check, which packages one; no golden project grows hair." },
  "An AI building a model can make things see-through.":
    { notCertifiable: "An editor authoring tool, covered by modeling-surface.test.ts and the model-detail editor check; a packaged game reads the model it wrote, not the steps." },
  "An AI building a model can shade its creases.":
    { notCertifiable: "An editor authoring tool, covered by modeling-surface.test.ts; a packaged game reads the baked map it wrote, not the step." },
  "An AI building a model can say what it is made of.":
    { notCertifiable: "An editor authoring tool, covered by modeling-surfaces.test.ts and the model-detail editor check; a packaged game reads the maps it wrote, not the steps." },
  "An AI building a model can colour it finely, and keep that on a thin mesh.":
    { notCertifiable: "An editor authoring tool, covered by modeling-stain.test.ts and the model-detail editor check; a packaged game reads the map it wrote, not the step." },
  "An AI building a model can carve fine detail into it.":
    { notCertifiable: "An editor authoring tool, covered by modeling-displace.test.ts; a packaged game reads the mesh it wrote, not the step." },
  "An AI building a model can make it light and keep its detail.":
    { notCertifiable: "An editor authoring tool, covered by modeling-decimate-bake.test.ts; a packaged game reads the mesh it wrote, not the step." },
  "A mesh can have 256 joints, up from 64.":
    { notCertifiable: "Covered by modeling-rig.test.ts; no golden project carries a rig that large, and a frame of a smaller one is the same." },
  "A mesh can blend 64 morph targets at once, up from 8.":
    { notCertifiable: "With no test of its own at that count; no golden project opens more than a few morph targets, so a golden frame cannot decide it." },
  "A foot stands on the ground under it.":
    { notCertifiable: "Covered by animatorFootPlant.test.ts and the IK modeling tests; no golden project plants a foot on uneven ground." },
  "AI agents can build 3D models in the editor from steps.":
    { notCertifiable: "An editor authoring tool, covered by modeling.test.ts and the modeling editor check; a packaged game reads the model it wrote, not the steps." },
  "A model of many parts that moves: `CompositeBatch`.":
    { notCertifiable: "A draw-cost feature covered by composite-batch.test.ts and the composite-batch editor check; a golden frame looks the same with it or without." },
  "An agent can look at a scene from a place.":
    { notCertifiable: "An editor tool for an agent, not something a packaged game carries. Tried by hand in the editor on a valley and a cliff; no test in the repo names view_from." },
  "A Model material lays a repeating detail":
    { notCertifiable: "Covered by sdk/tests/shader-reflect.test.ts (the detail params reach the Model shader) and a render scene in tools/renderScenes.mjs; no golden project uses a detail map." },
  "A sky can bake its clouds for a phone.":
    { notCertifiable: "Covered by sdk/tests/cloud-bake.test.ts and shader-twins.test.ts and a render scene in tools/renderScenes.mjs; a golden frame does not carry a baked sky, and its cost was measured by hand on Wilds." },
  "A land stands models where ground cannot be the shape.":
    { notCertifiable: "An authoring tool's output (a .esland source). Covered by pipeline/tests/land.test.ts; no golden project is made from a land source." },
  "The weather and the clock can be put at any moment.":
    { notCertifiable: "Covered by sdk/tests/weather-clock.test.ts; no golden project has a weather clock." },
  "A far blade of grass fades instead of breaking into dashes.":
    { notCertifiable: "A number whose effect shows only on far grass under multisampling. Looked at by hand in a meadow; no test in the repo names u_strandMinPx." },
  "The installer is about 220 MB smaller":
    { notCertifiable: "How the editor installs, not what a game carries. Covered by pipeline/tests/remote-examples.test.ts and desktop/tests/remote-examples-config.test.ts." },
  "Particles can be lit by the scene.":
    { notCertifiable: "Covered by the pr-tier render scene particle-lit in tools/renderScenes.mjs on both backends; no golden project has lit particles." },
  "Plants answer a wake and a blast.":
    { notCertifiable: "Covered by sdk/tests/wind-field.test.ts; the motion is judged by eye, and no golden project carries a wind field." },
  "A meadow melts into the ground at the end of its draw distance.":
    { notCertifiable: "Covered by a render scene in tools/renderScenes.mjs (grass near the eye and past its draw distance); no golden project grows a Foliage field." },
  "The editor can start in safe mode.":
    { notCertifiable: "The editor's start, not a game. Covered by desktop/tests/safe-mode.test.ts." },
  "An install of mixed versions says so instead of crashing.":
    { notCertifiable: "The editor's install, not a game. Covered by desktop/tests/install-check.test.ts." },
  "An agent can shape ground as steps.":
    { notCertifiable: "An authoring tool, not something a packaged game carries. Covered by pipeline/tests/land.test.ts and desktop/tests/terrain-tools.test.ts and tool-guide.test.ts." },
  "A field of plants can be lit as the ground it stands on.":
    { notCertifiable: "A material param whose default is the picture as it was. Covered by sdk/tests/foliage-far-versions.test.ts; set by hand against a reference meadow." },
  "Snow falls.":
    { notCertifiable: "Weather over time, judged by eye in the editor. No test in the repo names snowfall and no golden project has weather." },
  "A terrain's surface can be baked into a runtime virtual texture.":
    { notCertifiable: "Off by default. Covered by sdk/tests/terrain-layer-surface.test.ts and terrain-surface-cache.test.ts and a render scene; its cost was measured by hand on the terrain-water example." },
  "Terrain layers cost less, and a Planet draws its layers":
    { notCertifiable: "Covered by sdk/tests/area-map-rows.test.ts and terrain-layer-surface.test.ts and render scenes in tools/renderScenes.mjs; the saving is a cost, which a golden frame does not hold." },
  "Resources carry a revision that changes with their content.":
    { notCertifiable: "Engine bookkeeping no frame shows. Covered by the C++ tests test_probe_store, test_reflection_store, test_material_shader_lifetime and test_mesh_recovery." },
  "An engine component is stamped whoever writes it.":
    { notCertifiable: "Engine bookkeeping no frame shows. Covered by sdk/tests/engine-stamps-wasm.test.ts and the C++ test test_change_stamps." },
  "Components carry the tick of their last write.":
    { notCertifiable: "Engine bookkeeping no frame shows. Covered by the C++ test test_change_stamps." },
  "A playable opens on a start screen.":
    { notCertifiable: "A single-file playable's start, which no golden project exports. Covered by pipeline/tests/export-playable.test.ts and splash-screen.test.ts and sdk/tests/playableRuntime.test.ts." },
  "A terrain layer and a field of plants each say how much of the sky reaches them.":
    { notCertifiable: "A param whose default is the picture as it was. Covered by sdk/tests/terrain-layers.test.ts and foliage-far-versions.test.ts and a render scene." },
  "An ambient light's diffuse has its own scale and tint.":
    { notCertifiable: "Fields whose defaults are the picture as it was. Covered by the component field-meta golden snapshot and a render scene in tools/renderScenes.mjs." },
  "Things that break.":
    { notCertifiable: "Covered by sdk/tests/breakable.test.ts and pipeline/tests/modeling-fracture.test.ts; no golden project carries a Breakable." },
  "A thing breaks when it is hit hard enough.":
    { notCertifiable: "Covered by sdk/tests/breakable.test.ts and physics3d-ecs.test.ts and the physics3d smoke; no golden project carries a Breakable." },
  "A 3D body has a mass of its own.":
    { notCertifiable: "Covered by sdk/tests/physics3d-body-control.test.ts (mass read back in kilograms) and checked by hand in both 3D worlds; no golden project sets a mass." },
  "A script can push a 3D body about.":
    { notCertifiable: "Covered by sdk/tests/physics3d-body-control.test.ts and breakable.test.ts and the physics3d smoke; no golden project pushes a body from a script." },
  "A blast.":
    { notCertifiable: "Covered by sdk/tests/physics3d-body-control.test.ts (a blast strikes what it reaches less the further it is) and checked by hand in the editor; no golden project explodes." },
  "A thing that breaks says so.":
    { notCertifiable: "An event, which no frame holds. Covered by sdk/tests/breakable.test.ts." },
  "Box and capsule sweeps, and what a 3D body weighs.":
    { notCertifiable: "Queries, which no frame holds. Covered by sdk/tests/physics3d-body-control.test.ts and the physics3d smoke, in both 3D worlds." },
  "A joint changed while it runs.":
    { notCertifiable: "Covered by sdk/tests/physics3d-body-control.test.ts and physics3d-ecs.test.ts and the physics3d smoke; no golden project changes a joint." },
  "A shot through cover.":
    { notCertifiable: "A query, which no frame holds. Covered by sdk/tests/physics3d-shooting.test.ts and the physics3d smoke and the editor check shooting-physics." },
  "A joint that gives way.":
    { notCertifiable: "Covered by sdk/tests/physics3d-shooting.test.ts (breakForce, jointBreaks) and the editor check shooting-physics (a rope rated below its load gives way)." },
  "A character that runs into something says so.":
    { notCertifiable: "An event, which no frame holds. Covered by sdk/tests/physics3d-shooting.test.ts and the physics3d smoke, in both 3D worlds." },
  "Telling the parts of a character apart.":
    { notCertifiable: "Covered by the editor check shooting-physics (a skinned character's Hitboxes are met by rays bone by bone as it animates); no golden project shoots." },
  "A sound or a piece of music can ship as its recipe.":
    { notCertifiable: "Sound, which no golden frame holds. Covered by sdk/tests/audio-recipe.test.ts and pipeline/tests/engine-installs.test.ts." },
  "A picture made in the editor is named by its recipe.":
    { notCertifiable: "What an editor tool answers, not what a game carries. Checked by hand in the editor; no test in the repo names pngRef." },
  "Viewport keys for moving things quickly.":
    { notCertifiable: "Editor input, not a game. Tried by hand in the editor; no test in the repo presses these keys." },
  "A land grows its grass, flowers and trees.":
    { notCertifiable: "An authoring tool's output (a .esland source). Covered by pipeline/tests/land.test.ts; no golden project is made from a land source." },
  "A tree is grown in one step.":
    { notCertifiable: "An authoring tool's output (a .esmodel step). Covered by pipeline/tests/modeling-tree.test.ts and pipeline/tests/land.test.ts; no golden project grows a tree." },
  "Shaders are written once, in GLSL.":
    { notCertifiable: "A build step: the WGSL a shader runs on WebGPU is made from its GLSL. Covered by the wgsl-twin gates and the render scenes run on both backends; a golden project carries no shader that tells the two apart." },
  "Portal builds, playable ads and mini-games open on the Estella ident.":
    { notCertifiable: "A start screen, drawn before the game runs. Covered by pipeline/tests/export-playable.test.ts and the export tests of each target; no golden project is judged on its splash." },
  "A web game can ship its models as recipes and bake them on the player's graphics card.":
    { notCertifiable: "An export option no golden project turns on. Covered by pipeline/tests/model-bakes-release.test.ts and export-playable.test.ts, and looked at in the space frigate's web export." },
  "A game no longer has to wait for every model to bake.":
    { notCertifiable: "The load-time bake's scheduling, which no golden project uses. Covered by pipeline/tests/model-bakes-release.test.ts." },
  "A settings screen can change the picture without editing profiles.":
    { notCertifiable: "An API a game's own settings screen calls; no golden project has one. Covered by sdk/tests/quality.test.ts." },
  "A web game opens on the Estella ident.":
    { notCertifiable: "A start screen, drawn before the game runs. Covered by the web export tests in pipeline/tests; no golden project is judged on its splash." },
  "A shader sky can stand still.":
    { notCertifiable: "Covered by sdk/tests/custom-sky.test.ts and sky-capture-still.test.ts; no golden project defines a sky effect." },
  "The space frigate has debris, blinking lights and a flash at the gate.":
    { notCertifiable: "An example, not a capability: it is exported by check-examples and looked at in a real web export through its own tools." },
  "The space frigate's waypoint is a gate.":
    { notCertifiable: "An example, not a capability: it is exported by check-examples and looked at in a real web export through its own tools." },
  "The space frigate is heard, from recipes.":
    { notCertifiable: "An example, not a capability: it is exported by check-examples; its sounds are the sound recipes sdk/tests cover." },
  "A native build's sockets connect to `wss://`.":
    { notCertifiable: "A native host's socket, which no golden project opens. Covered by sdk/tests/native-socket.test.ts and native-adapter.test.ts and the probe in tests/net/ws_probe.cpp; Android and iOS were compiled and not run on a device." },
  "A model's paint can have a clear coat.":
    { notCertifiable: "An authoring tool's output (a .esmodel source). Covered by pipeline/tests/modeling-files.test.ts and sdk/tests/model-shader-layers.test.ts; no golden project is made from a model source." },
  "A space frigate example, built from a recipe.":
    { notCertifiable: "An example, not a capability: it is exported by check-examples and looked at in a real web export through its own tools/capture.mjs; no golden project is the frigate." },
  "Stars that stay points.":
    { notCertifiable: "Covered by the pr-tier render scene starfield in tools/renderScenes.mjs on both backends and pipeline/tests/engine-installs.test.ts (the effect's shader ships with a trimmed package); no golden project has a starfield." },
  "A stain can be as fine as the map it is baked into.":
    { notCertifiable: "An authoring tool's output. Covered by pipeline/tests/modeling-texel-stain.test.ts and modeling-probes.test.ts; no golden project is made from a model source." },
  "Plating for hard surfaces.":
    { notCertifiable: "An authoring tool's output. Covered by pipeline/tests/modeling-panels.test.ts; no golden project is made from a model source." },
  "Parts of a model can glow.":
    { notCertifiable: "An authoring tool's output. Covered by pipeline/tests/modeling-files.test.ts and modeling-texel-stain.test.ts (the emissive map and the material that reads it); no golden project is made from a model source." },
  "Models bake without the editor.":
    { notCertifiable: "A command line, not something a packaged game carries. Covered by pipeline/tests/modeling-files.test.ts and modeling-probes.test.ts, which runs the command itself." },
  "Pictures draw without the editor.":
    { notCertifiable: "A command line, not something a packaged game carries. Covered by pipeline/tests/image-files.test.ts." },
  "Particles glow in HDR, fade into the scene and wear away.":
    { notCertifiable: "Covered by the pr-tier render scenes particles-intensity, particles-soft and particles-erosion in tools/renderScenes.mjs on both backends; no golden project uses the Particle shader." },
  "A material can bend the picture behind it.":
    { notCertifiable: "Covered by the pr-tier render scene material-distortion in tools/renderScenes.mjs on both backends and sdk/tests/postprocess.test.ts; no golden project draws a distortion." },
  "A VFX showcase example.":
    { notCertifiable: "An example, not a capability: it is exported by check-examples; its pieces are the particle and distortion render scenes." },
  "Palette widgets and templates can be dropped into the Outliner.":
    { notCertifiable: "The editor's Outliner, not something a packaged game carries. Covered by desktop/tests/outliner-drop-intent.test.ts." },
  "Double-clicking an entity in the Outliner frames it.":
    { notCertifiable: "The editor's Outliner, not something a packaged game carries; no test in the repo names the double-click." },
  "A navigation grid can lie on the ground of a 3D scene.":
    { notCertifiable: "Covered by sdk/tests/nav-grid-ground-plane.test.ts; no golden project lays a NavGrid in x/z." },
  "Assets register without the editor.":
    { notCertifiable: "A command line, not something a packaged game carries. Covered by pipeline/tests/adopt-orphan-race.test.ts and the export tests that warn for a file with no .meta." },
  "A world marker stays off the HUD's own panels.":
    { notCertifiable: "Covered by sdk/tests/ui-world-anchor.test.ts; no golden project clamps a marker with insets." },
  "What texture recipes cost can be read.":
    { notCertifiable: "A measurement, which no frame holds. Covered by sdk/tests/texture-recipe.test.ts." },
  "The space frigate flies with a HUD, drawn from recipes.":
    { notCertifiable: "An example, not a capability: looked at in a real web export through tools/hud-capture.mjs in the esengine/estella-space-frigate repository; no golden project is the frigate." },
  "Screen UI can stand in depth.":
    { notCertifiable: "Covered by the pr-tier render scenes ui-screen-3d and ui-screen-3d-camera-moved in tools/renderScenes.mjs on both backends and sdk/tests/screen-overlay.test.ts; no golden project sets a perspective." },
  "A Canvas can be drawn through a material, and UI can read the frame under it.":
    { notCertifiable: "Covered by the pr-tier render scenes ui-screen-effect and ui-screen-backdrop, each also in a linear project, in tools/renderScenes.mjs on both backends; no golden project carries a CanvasEffect." },
  "The space frigate mines its asteroids.":
    { notCertifiable: "An example, not a capability: its checks run in a real web export through tools/hud-capture.mjs in the esengine/estella-space-frigate repository; no golden project is the frigate." },
  "The space frigate can be flown.":
    { notCertifiable: "An example, not a capability: its checks run in a real web export through tools/hud-capture.mjs in the esengine/estella-space-frigate repository; no golden project is the frigate." },
  "The space frigate is steered by orders that hold.":
    { notCertifiable: "An example, not a capability: its checks run in a real web export through tools/hud-capture.mjs in the esengine/estella-space-frigate repository; no golden project is the frigate." },
  "An agent working in Estella is told how a task is done here and can prove it done: official skills and `verify`.":
    { notCertifiable: "Guidance an agent reads over the editor's MCP server, not game behaviour; no golden project is judged on how it was authored." },
  "A planet can tint its terrain layers by its own four layer colours.":
    { notCertifiable: "A planet shading option no golden project turns on; it is looked at in the space frigate's worlds through that example's own tools." },
  "A playable ad can wait for the engine's ident before telling its ad network it is ready.":
    { notCertifiable: "When the ad network is told, which no golden project is judged on. Covered by pipeline/tests/export-playable.test.ts and project-export-options.test.ts." },
  "A game's server exports with its page, ready to deploy.":
    { notCertifiable: "A server export; no golden project has a server. Covered by pipeline/tests/export-server.test.ts." },
  "A game's page can be served apart from its server.":
    { notCertifiable: "Where a page dials its server; no golden project has one. Covered by sdk/tests/net-session-deploy.test.ts." },  "A clip can declare windows, and a melee swing reaches along":
    { notCertifiable: "A timeline event with a duration and a swept melee hit; no golden project has a melee swing. Covered by sdk/tests/animator-windows.test.ts and melee-sweep.test.ts." },
  "The editor previews a scene in your own browser with one cli":
    { notCertifiable: "An editor toolbar action that opens a development build in the system browser; a golden project is judged as a package, not on how it was previewed. Covered by desktop/tests/device-preview.test.ts and device-preview-ui.test.tsx; not clicked in a real editor." },
  "A streamed world's cells arrive and leave within the frame's":
    { notCertifiable: "How a streamed cell is spread over frames and what the streamer does when it falls behind; the streamed golden project is judged on what is resident, not on frame times. Covered by sdk/tests/world-streaming-policy.test.ts and world-residency.test.ts, and measured with tools/measure-cell-hitch.mjs." },
  "Combos chain inside the window their clip declares, and an a":
    { notCertifiable: "An animator condition and an input buffer; no golden project has a combo. Covered by sdk/tests/animator-combo.test.ts." },
  "A streamed world draws its distant places: each cell can shi":
    { notCertifiable: "Far proxies of a streamed world's cells; the streamed golden project ships none. Covered by sdk/tests/world-far-proxy.test.ts, pipeline/tests/cook-world-far-proxy.test.ts, tools/tests/far-proxy.e2e.mjs and tools/verify-far-proxy-town.mjs." },
  "`Graphics` fills any outline, builds its triangles once, and":
    { notCertifiable: "The immediate-mode Graphics drawing API; no golden project draws with it. Covered by sdk/tests/graphics.test.ts." },
  "A game server can be watched, with `esengine/metrics`.":
    { notCertifiable: "A metrics registry for a dedicated server; no golden project has a server. Covered by sdk/tests/metrics.test.ts." },
  "A game server can keep what it holds across restarts, with `":
    { notCertifiable: "A document store for a dedicated server; no golden project has a server. Covered by sdk/tests/persist.test.ts, persist-remote.test.ts and replication-persist.test.ts." },
  "A planet's sea has waves, shallows and a shore.":
    { notCertifiable: "A planet's sea shading; no golden project has a planet. Its fields are in the component reference and the API reports; no test in the repository pins its look." },
  "A quality level sets how large the effects that are already ":
    { notCertifiable: "A per-level size for effects drawn below the picture's size; a golden project is judged at one level and not on what an effect cost. Covered by sdk/tests/postfx-effect-resolution.test.ts and quality-runtime.test.ts." },
  "A selected probe volume shows what its bake laid down.":
    { notCertifiable: "An editor viewport overlay for a selected probe volume; nothing a package draws. Covered by desktop/scripts/editor-checks/probe-bricks.mjs." },
  "The low quality level reads probe volumes one value per obje":
    { notCertifiable: "Which way a mesh reads its probe volume at a quality level, and the counters that say what it cost; no golden project bakes a probe volume. Covered by the probe-per-pixel and probe-per-object render scenes and sdk/tests/quality-runtime.test.ts." },
  "A probe volume can be baked sparse: its spacing kept near ge":
    { notCertifiable: "A bake option for probe volumes; no golden project bakes one. Covered by sdk/tests/probe-sparse.test.ts, probe-file.test.ts and the probe-per-pixel-sparse render scene." },
  "Lights and shadows have per-level settings.":
    { notCertifiable: "Per-level budgets for lights and shadows; a golden project is judged at one level. Covered by sdk/tests/quality-runtime.test.ts and quality-settings-table.test.ts, and tests/renderer/test_shadow_atlas.cpp." },
  "Four quality groups gain the costs that were written into th":
    { notCertifiable: "Per-level values for view distance, terrain, water and textures; a golden project is judged at one level. Covered by sdk/tests/quality-view-terrain-water-textures.test.ts." },
  "A crowded server can cap what each player is sent, with `ser":
    { notCertifiable: "A bandwidth budget on a replication server; no golden project has a server. Covered by sdk/tests/replication-budget.test.ts." },
  "A replicated game can send its own messages between server a":
    { notCertifiable: "Game-defined messages beside replicated state; no golden project is networked. Exercised through sdk/tests/zones-bus.test.ts, which sends them across a transfer." },
  "A server with a moving crowd can recompute views less often,":
    { notCertifiable: "How often a replication server recomputes interest; no golden project has a server. Covered by sdk/tests/replication-interest-refresh.test.ts." },
  "A replicated game can say who a player is, and a player who ":
    { notCertifiable: "Player identity and rejoin on a replication server; no golden project is networked. Covered by sdk/tests/replication-identity.test.ts." },
  "Replicated numbers can be sent as whole numbers of a step, w":
    { notCertifiable: "A wire encoding for replicated fields; no golden project is networked. Covered by sdk/tests/replication-quantize.test.ts." },
  "An agent working through the editor's MCP now has a 3D gamep":
    { notCertifiable: "Guidance an agent reads over the editor's MCP server, not game behaviour. Covered by desktop/tests/skills.test.ts." },
  "An agent working through the editor's MCP now has an animati":
    { notCertifiable: "Guidance an agent reads over the editor's MCP server, not game behaviour. Covered by desktop/tests/skills.test.ts." },
  "An agent working through the editor's MCP now has a multipla":
    { notCertifiable: "Guidance an agent reads over the editor's MCP server, not game behaviour. Covered by desktop/tests/skills.test.ts." },
  "An agent working through the editor's MCP now has a performa":
    { notCertifiable: "Guidance an agent reads over the editor's MCP server, not game behaviour. Covered by desktop/tests/skills.test.ts." },
  "An agent working through the editor's MCP now has a shipping":
    { notCertifiable: "Guidance an agent reads over the editor's MCP server, not game behaviour. Covered by desktop/tests/skills.test.ts." },
  "A game server can keep its sockets off the simulation's thre":
    { notCertifiable: "A worker for a dedicated server's sockets; no golden project has a server. Covered by sdk/tests/socket-worker.test.ts." },
  "A texture can be made from pixels at run time.":
    { notCertifiable: "An Assets call that makes a texture from bytes; no golden project makes one at run time. It rides the texture path the existing upload and residency suites hold; no test names this call." },
  "AI agents can generate 3D models with Tripo AI.":
    { notCertifiable: "An editor tool group that calls a paid outside service; nothing a package holds, and no check may spend an account's credits. Covered against a stand-in service by desktop/tests/tripo.test.ts and tripo-notice.test.ts." },
  "AI agents can rig, animate, retexture and reduce models with":
    { notCertifiable: "More of the same outside service through the editor's tools; nothing a package holds. Covered against a stand-in service by desktop/tests/tripo.test.ts." },
  "A streamed world remembers what happened in a cell after you":
    { notCertifiable: "What a streamed cell is restored to when it returns; the streamed golden project changes nothing in a cell it leaves. Covered by sdk/tests/world-memory.test.ts." },
  "A world bigger than one server can be split into zones, each":
    { notCertifiable: "Several server processes sharing one world; no golden project has a server. Covered by sdk/tests/zones.test.ts, zones-bus.test.ts and zones-ws.test.ts, and run across real processes by tools/zones-benchmark.mjs." },
  "A model's import settings take a triangle budget.":
    { notCertifiable: "An import setting that cuts a model to a triangle count; no golden project sets one. Covered by pipeline/tests/mesh-simplify.test.ts." },
  "The viewport grid's colour and opacity can be set":
    { notCertifiable: "An editor feature with no game act to decide it. No test in the repo holds it: the settings rows and the linear-light blend were checked by hand in the editor (desktop src/settings/editorSettings.ts, sdk/src/camera/editorGridRenderer.ts)." },
  "An HLOD view of a streamed world's far-proxy clusters.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/hlod-outliner.mjs." },
  "Turn a mesh or material preview by dragging it.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/preview-orbit.mjs." },
  "Skinned meshes are posed once a frame, not once per pass.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/skin-cache.mjs (pixels match the vertex-stage pose on WebGPU, and Exclusive, Enabled, Disabled and a 0 MB budget each counted) and the skinned scenes of the WebGPU render verify." },
  "Skinned meshes with any number of bones, at a third of the skin memory.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/skin-chunks.mjs, pipeline/tests/gltf-import.test.ts, pipeline/tests/skinning-settings.test.ts, sdk/tests/skin-chunks.test.ts." },
  "Play can run the game in a process of its own (Standalone Game)":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/standalone-play.mjs, desktop/scripts/editor-checks/device-preview.mjs, desktop/tests/play-realm-warm.test.ts, desktop/tests/realm-wire.test.ts." },
  "The World panel shows a streamed world as a map.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/world-partition-map.mjs." },
  "World Settings, a tab for the open scene's world-wide settings.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/world-settings.mjs." },
  "Cameras are authored where they are seen.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/camera-composer-guides.mjs, desktop/scripts/editor-checks/camera-live-status.mjs, desktop/scripts/editor-checks/camera-presets.mjs, desktop/tests/play-overlay-quiet.test.tsx, desktop/tests/ui-debugger-picking.test.tsx, sdk/tests/camera-director.test.ts." },
  "Each change of camera can have its own blend.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/camera-custom-blends.mjs, sdk/tests/camera-director.test.ts, sdk/tests/camera-rig.test.ts." },
  "A camera keeps its target in sight, and a 2D camera frames l":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/camera-deoccluder.mjs, desktop/scripts/editor-checks/camera-position-composer.mjs, desktop/scripts/editor-checks/camera-presets.mjs, sdk/tests/camera-deoccluder.test.ts, sdk/tests/camera-position-composer.test.ts." },
  "A camera can ride a track and drift like one held by hand.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by sdk/tests/camera-bounds.test.ts, sdk/tests/camera-dolly-noise.test.ts." },
  "A game can answer the view changing cameras.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/camera-events.mjs, sdk/tests/camera-director.test.ts." },
  "A shake happens somewhere.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/camera-impulse.mjs, sdk/tests/camera-impulse.test.ts." },
  "Cameras now work like Cinemachine: the highest-priority came":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by sdk/tests/camera-director.test.ts, sdk/tests/camera-rig.test.ts." },
  "A Camera Shots example puts the camera pipeline together wit":
    { notCertifiable: "An example project, not a capability: no golden project is built from it, and no check plays it. What it puts together is covered on its own by sdk/tests/camera-director.test.ts and camera-dolly-noise.test.ts." },
  "An agent working through the editor's MCP now has a camera skill.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/timeline-mcp-authoring.mjs, desktop/tests/timeline-agent-ops.test.ts." },
  "The camera follows what a character is doing.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/camera-state-driven.mjs, sdk/tests/camera-state-driven.test.ts." },
  "One camera frames several targets.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/camera-target-group.mjs, desktop/tests/create-one-undo.test.ts, desktop/tests/third-person-character.test.ts, sdk/tests/camera-target-group.test.ts." },
  "The viewport says what a Cluster LOD mesh draws.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/cluster-lod-readout.mjs." },
  "A dense static model can keep every triangle and be drawn wi":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by pipeline/tests/cluster-lod.test.ts, sdk/tests/mesh-format-clusters.test.ts, tests/renderer/test_cluster_selection.cpp." },
  "The viewport can show which level of detail each part of a C":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by tests/renderer/test_view_shading.cpp." },
  "The Content Browser folds a model's imported assets under the model.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/content-browser-fold.mjs, desktop/tests/asset-folding.test.ts, pipeline/tests/model-import-source.test.ts." },
  "A camera impulse source shows its reach in the viewport.":
    { notCertifiable: "An editor viewport drawing; nothing a package holds. tools/check-gizmo-coverage.mjs holds CameraImpulseSource.radius as a drawn extent; no test asserts the spheres themselves." },
  "A model dropped on a Details asset slot puts in the product":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/content-browser-fold.mjs, desktop/tests/asset-slot-model.test.ts." },
  "The Sequencer edits many things at once.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/sequencer-batch-edit.mjs, desktop/tests/timeline-batch.test.ts." },
  "A timeline's fade shows while it is authored.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/sequencer-fade-preview.mjs." },
  "The Sequencer zooms.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/sequencer-zoom.mjs." },
  "Animation tracks extrapolate and layer.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by sdk/tests/timeline-animation-track.test.ts." },
  "Timelines animate 3D characters.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/sequencer-animation-track.mjs, sdk/tests/timeline-animation-track.test.ts." },
  "Timeline sounds are clips.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/sequencer-audio-clips.mjs, sdk/tests/timeline-audio-clips.test.ts." },
  "A timeline drives what its player binds.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/sequencer-bindings.mjs, sdk/tests/timeline-bindings.test.ts." },
  "Timelines shake the camera.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by sdk/tests/timeline-camera-shake.test.ts." },
  "Every timeline track is authored in the Sequencer, and its e":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/sequencer-item-tracks.mjs, desktop/tests/timeline-item-tracks.test.ts, sdk/tests/timeline-drive.test.ts, sdk/tests/timeline-runtime.test.ts." },
  "A cutscene fades to black and slows time.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/timeline-fade-time.mjs, sdk/tests/screen-fade.test.ts." },
  "An agent can build a cutscene on a timeline.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/timeline-mcp-authoring.mjs, desktop/tests/timeline-agent-ops.test.ts." },
  "Timeline tracks are muted, locked and grouped as in Unity and UE.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/sequencer-mute-lock-group.mjs, desktop/tests/timeline-mute-lock-group.test.ts, sdk/tests/timeline-mute-lock-group.test.ts." },
  "A timeline player is controlled like Unity's and UE's.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by desktop/scripts/editor-checks/timeline-playback-controls.mjs, sdk/tests/timeline-drive.test.ts." },
  "A timeline renders to a video.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/sequencer-render.mjs." },
  "Animation tracks have root motion.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by sdk/tests/timeline-animation-track.test.ts." },
  "Visual scripts hear a timeline.":
    { notCertifiable: "An editor tool; nothing a package holds, so no game act can decide it. Covered by desktop/scripts/editor-checks/timeline-signals-script.mjs." },
  "Timelines spawn entities.":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by sdk/tests/timeline-spawns.test.ts." },
  "Timelines preview camera shakes, pick masks from the rig, ha":
    { notCertifiable: "A runtime feature no golden project uses yet, so no game act decides it. Covered by sdk/tests/script-graph-runner.test.ts, sdk/tests/timeline-animation-track.test.ts, sdk/tests/timeline-camera-shake.test.ts, sdk/tests/timeline-spawns.test.ts." },
  "Content Browser filters and collections.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/content-browser-filters.mjs, desktop/tests/asset-filter.test.ts, desktop/tests/asset-collections.test.ts." },
  "The Content Browser has a navigation bar, a Settings menu and three views.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/content-browser-views.mjs (the history arrows, the three views, sorting by size both ways, a hidden column, a 300 px and a 150 px panel), desktop/scripts/editor-checks/content-browser-rows.mjs, desktop/tests/asset-filter.test.ts." },
  "OpenGL on Windows, for faster shader compiles.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/angle-backend.mjs; the compile times it saves were measured by hand on this Windows host." },
  "A project can cap its frame rate.":
    { notCertifiable: "A setting no golden project sets, so no game act decides it. Covered by sdk/tests/runtime-build-config.test.ts and desktop/tests/play-frame-rate.test.ts." },
  "River visualization and a spline point's right-click menu.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/river-visualization.mjs." },
  "Spline points with types, tangents and river values, edited in Selected Points.":
    { notCertifiable: "An editor feature with no game act to decide it. Covered by desktop/scripts/editor-checks/spline-selected-points.mjs and sdk/tests/spline-point-types.test.ts." },
  "Each body of water can have its own colour.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-bodies.test.ts and desktop/scripts/editor-checks/water-body-colors.mjs." },
  "More ways a body of water meets the ground.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-channel.test.ts." },
  "Every kind of water body in the Create menu.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-bodies.test.ts." },
  "Custom water bodies take the shape of a mesh.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-footprint.test.ts." },
  "A water sample says how deep the water is.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-bodies.test.ts." },
  "Exclusion volumes that name their bodies.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-waves-look.test.ts." },
  "Exclusion volumes keep the water out of a box.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-bodies.test.ts." },
  "Far distance settings on the Water Zone.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-far-mesh.test.ts and desktop/scripts/editor-checks/water-far-distance.mjs." },
  "Islands, and lakes that cut their floor.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-land-shape.test.ts." },
  "Terrain settings on a body of water.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-channel.test.ts and desktop/scripts/editor-checks/water-terrain-channel.mjs." },
  "Each body of water can look its own from under it.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-underwater.test.ts; the look under the water was judged by hand (the on-demand water-under check is not run by CI)." },
  "More of a body of water's own settings.":
    { notCertifiable: "A water feature no golden project carries, so no game act decides it. Covered by sdk/tests/water-waves-look.test.ts and sdk/tests/water-bodies.test.ts." },
  "GPU compute jobs can overlap independent graphics passes on Metal.":
    { notCertifiable: "Queue selection and synchronization require backend instrumentation. tests/renderer/test_metal_async_compute.cpp and sdk/tests/async-compute.test.ts exercise scheduling and fallback." },
  "Sculpt and paint with a brush you can see on the landscape.":
    { notCertifiable: "The brush cursor is an editor overlay. desktop/scripts/editor-checks/landscape-brush.mjs exercises the viewport and desktop/tests/terrain-brush-settings.test.tsx covers its controls." },
  "Landscape Paint can paint, smooth, flatten and add noise to a material layer.":
    { notCertifiable: "These are editing operations on layer weights. desktop/scripts/editor-checks/landscape-paint.mjs exercises the editor and sdk/tests/terrain-paint-mode.test.ts checks the resulting weights." },
  "Landscape roads, paths and junctions can now be authored in Manage → Edit Splines.":
    { notCertifiable: "Control-point and segment editing requires the editor. desktop/scripts/editor-checks/landscape-splines.mjs exercises authoring and sdk/tests/landscape-spline-renderer.test.ts covers the generated meshes." },
  "Landscape brushes can stamp or tile a texture channel and edit a single terrain patch.":
    { notCertifiable: "Texture-channel selection and the patch cursor are brush controls in the editor. desktop/tests/terrain-brush-settings.test.tsx and desktop/scripts/editor-checks/landscape-brush.mjs cover them." },
  "Project Settings now has switches for the dedicated render thread and GPU async compute.":
    { notCertifiable: "The controls and exported configuration are inspected by desktop/tests/render-scheduling-settings.test.tsx and pipeline/tests/runtime-config.test.ts." },
  "Native and web games can render on a dedicated CPU thread.":
    { notCertifiable: "Thread identity, fences and resource disposal require runtime instrumentation. tests/renderer/test_render_thread.cpp covers the native thread and tools/verify-render-thread.mjs exercises the web worker." },
  "A groom opens in its own editor.":
    { notCertifiable: "The Groom editor is an editor panel no game act opens, and no editor check drives it yet. sdk/tests/groom.test.ts covers groupStats, the figures its Strands panel shows." },
  "Hair and fur can be strands, not only cards.":
    { notCertifiable: "Strand ribbons are a look, not a game act. sdk/tests/groom.test.ts covers the .esgroom format and groups, and fixtures/scenes/groom-strands.esscene renders strands under verify-render." },
  "The Content Browser's columns can be sized.":
    { notCertifiable: "Column widths are an editor-panel preference no game act reads. The editor check content-browser-views drags the Type|Size edge and asserts the widths, the rows following the header, the unchanged sort and the double-click reset." },
  "A groom switches to its cards by itself when it is small on screen.":
    { notCertifiable: "The switch is a per-view choice of look, not a game act. sdk/tests/groom.test.ts reads the cards' screen size from the .esgroom; LODMember selection is covered by tests/renderer/test_frame_lifecycle.cpp." },
  "A groom makes its own hair cards.":
    { notCertifiable: "Generated cards are geometry, not a game act. sdk/tests/groom.test.ts covers the cards built along each guide, their units and UV cells." },
  "Hair and fur grow in the engine from parameters.":
    { notCertifiable: "Growth is authoring, not a game act. sdk/tests/groom.test.ts covers determinism per seed, roots on the scalp, the part and the cut, and fixtures/scenes/groom-grown.esscene renders a grown groom under verify-render." },
  "A groom bakes a follicle mask and strands textures.":
    { notCertifiable: "Baked textures are an asset step, not a game act. sdk/tests/groom.test.ts covers laying strands onto the mesh's UVs at depth, and fixtures/scenes/hair-tips.esscene renders the baked textures under verify-render." },
  "Levels of detail fade into each other instead of popping.":
    { notCertifiable: "A fade is a transition between looks over a third of a second, not a state a game act can end on. tests/renderer/test_frame_lifecycle.cpp covers LODMember selection; the lod-*.esscene fixtures render under verify-render." },
  "Levels of detail that are whole entities, chosen per view.":
    { notCertifiable: "Which level draws is a per-view render choice, not a game act. tests/renderer/test_frame_lifecycle.cpp covers LODMember per-view selection, and fixtures/scenes/lod-multicam.esscene renders two views under verify-render." },
  "Drag assets into the Outliner to create entities.":
    { notCertifiable: "An editor gesture no game act makes. desktop/tests/outliner-drop-intent.test.ts covers every asset kind and refusal, and the editor check outliner-asset-drop drags an image onto a row and onto empty space." },
  "A stop clip can land where the character stops.":
    { notCertifiable: "Where a foot comes to rest is a pose, not a state a game act ends on. sdk/tests/animatorDistanceMatch.test.ts covers playing by distance left, the floor and the pace cap; pipeline/tests/root-motion-extract.test.ts covers the clip's own pace." },
  "An animator transition can blend by inertia instead of crossfading.":
    { notCertifiable: "A blend is motion over a fraction of a second, not something a game act can end on. sdk/tests/animatorInertialize.test.ts covers the offset decay, its starting speed and the controller default." },
  "Luban builds a client and a server from the same tables.":
    { notCertifiable: "Generating tables is a build step, not a game act. pipeline/tests/luban-run.test.ts runs the real Luban for a client and a server target, checks each folder holds its own tables, and that removing an output removes its files." },
  "WeChat and Douyin mini-games can run 3D physics with Jolt or PhysX.":
    { notCertifiable: "A mini-game host is not available to a golden project's run. pipeline/tests/export-side-modules.test.ts and export-wechat-subpackage.test.ts cover what an export packages, sdk/tests/minigame-side-module-delivery.test.ts the first-use download, and tools/tests/minigame-physics.e2e.mjs boots a solver in the headless launcher." },
  "A character going a different way from the one it faces runs with its legs that way.":
    { notCertifiable: "How the hips turn is a pose, not a game act. sdk/tests/animatorOrientationWarp.test.ts covers the measured angle, the maxAngle limit and the spine turned back by as much." },
  "A character can cover ground by its animation's own travel, so its feet do not slide.":
    { notCertifiable: "Foot slide is a look over time, not a state a game act ends on. pipeline/tests/root-motion-extract.test.ts covers taking travel out of the top joint, and sdk/tests/animatorRootMotion.test.ts the root track scaled with its entity and the controller following it." },
  "A character moved by its controller can fit its strides to the speed it is going.":
    { notCertifiable: "Stride length is a pose, not a game act. sdk/tests/animatorStrideWarp.test.ts covers the speed ratio, the minStride/maxStride clamp and the foot kept at its height." },
  "An agent can close the open project, or close it and open it again from disk, with `close_project` and `reopen_project`.":
    { notCertifiable: "Closing and reopening a project is an editor action, not a game act. desktop/tests/project-close.test.ts covers the discard refusal and the one close door, and the editor check project-close closes, reopens and refuses a dirty project through the MCP doors." },
  "Prefabs show what they contain in the Content Browser and the Details panel.":
    { notCertifiable: "A thumbnail is an editor picture, not a game act. The editor check prefab-preview draws a UI, a sprite and a model prefab, checks each covers its picture, the model is lit with no near-black pixels, an empty prefab keeps its icon and the edited world is pixel-identical before and after." },
  "WeChat mini-games run the engine's background work on a worker.":
    { notCertifiable: "A mini-game host is not available to a golden project's run. pipeline/tests/export-wechat-workers.test.ts covers the workers/index.js an export writes and its game.json entry, and sdk/tests/minigame-workers.test.ts the job worker started through the host's factory." },
  "VR is switched on in Project Settings, and Play offers Enter VR.":
    { notCertifiable: "A settings switch and an editor button are editor UI, not a game act, and no CI host has a headset. desktop/tests/vr-setting.test.tsx covers the switch being saved, reopened and carried to web builds and Play but not to a desktop build; the Enter VR button itself has no test." },
  "One-shot effects can remove themselves, and the effect tools draw animated textures and report what an effect costs.":
    { notCertifiable: "An effect ending is a look over time, not a state a game act ends on. sdk/tests/effect-lifetime.test.ts covers the clock from the first frame, its seconds and the pause, and the editor check vfx-tools the animated sheets and the per-layer cover figure." },
  "An AI agent can make and animate a 2D skeletal character through the editor's MCP tools.":
    { notCertifiable: "Authoring through MCP is an editor workflow, not a game act. pipeline/tests/rig-author.test.ts covers building the .esrig, its mesh and prefab, and the editor check rig-tools writes, poses and animates a rig through the tools." },
  "Particles can swirl, gather, be born on a rim or part of a ring, and lie flat on the ground; lights can pulse or flicker on their own.":
    { notCertifiable: "Particle motion and a light's pulse are looks over time, not a game act. tests/particle/test_particle_orbit.cpp, test_particle_shapes.cpp and tests/renderer/test_light_pulse.cpp cover the arithmetic, and the pixel gates particle-orbit, particle-align-front, particle-align-top and light-pulse draw them on both backends." },
  "An AI agent can build visual effects through the editor's MCP tools and see them without Play.":
    { notCertifiable: "Authoring through MCP is an editor workflow, not a game act. pipeline/tests/vfx-source.test.ts covers the description check, build and read-back, and the editor check vfx-tools writes, previews and reads effects through the tools." },
  "VR controllers work as input and can hold things.":
    { notCertifiable: "No CI host has a headset or controllers. sdk/tests/xr-controllers.test.ts covers the per-hand buttons and sticks, dead zones, the gamepad indices, bound actions, rebinds and controller entities placed through the rig, with a fake XR session; holding has no test of its own." },
  "Web builds can be played in a VR headset.":
    { notCertifiable: "No CI host has a headset. sdk/tests/xr-eyes.test.ts covers both eyes drawn from the session's projections and poses with the project's metre scale, using a fake XR session." },
  "Screen UI can be drawn the quiet way a designed HUD is":
    { notCertifiable: "Type weight, figure width and a gradient fill are looks, not a state a game act ends on. sdk/tests/ui-text-weight.test.ts, font-weights.test.ts and ui-text-retained.test.ts hold the weights and figures, and wgsl-transpile.test.ts the Gradient material's WebGPU twin." },
  "A land's `where` can keep places out.":
    { notCertifiable: "Where a land's maps and steps apply is world authoring, decided before any game act runs. pipeline/tests/land.test.ts holds `not` across maps, layers, tints and steps." },
  "An AI agent can record the running game to a video through the editor's MCP tools.":
    { notCertifiable: "Recording through MCP is an editor workflow, not a game act. desktop/tests/play-recording.test.ts holds the recording tool." },
  "Rules graphs open in a node editor.":
    { notCertifiable: "A node editor is editor UI, not a game act. pipeline/tests/proc-rules.test.ts holds wiring, order, preview and incremental runs of the graph, and desktop/tests/new-asset-types.test.ts, external-change.test.ts and document-open-race.test.ts the document the editor opens." },
  "Android games draw through OpenGL ES on phones below Android 12":
    { notCertifiable: "Which graphics API a phone draws through is a host choice made before any game act runs, and no CI host has an Android device. tests/input/test_packaged_config.cpp holds the packaged setting the host reads, pipeline/tests/project-packaging.test.ts and project-export-options.test.ts the project setting, desktop/tests/android-apk.test.ts and android-aab.test.ts the manifest that asks for OpenGL ES 3, and sdk/tests/quality-runtime.test.ts the present work dynamic resolution counts; both backends were run on a Pixel 5 by hand." },
  "Agents can reorder siblings, which is how screen UI changes what draws on top.":
    { notCertifiable: "Authoring through MCP is an editor workflow, not a game act. desktop/scripts/editor-checks/ui-sibling-reorder.mjs reorders root Canvases and UI siblings through set_parent and apply_scene_ops and reads the running game's pixels after each." },
  "An AI agent can lay out towns and cities by rules through the editor's MCP tools.":
    { notCertifiable: "Authoring through MCP is an editor workflow, not a game act. pipeline/tests/proc-rules.test.ts covers the graph (grids, picks by where and tag, building upward, components, repeat, walls with gates on the ground, refusals and the plan), and desktop/tests/rules-tools.test.ts runs the guide's worked example and pins the op list to the graph's." },
  "A rules graph can stand models made elsewhere.":
    { notCertifiable: "Placing models by rules is world authoring, decided before any game act runs. pipeline/tests/proc-rules.test.ts holds the `model` node." },
  "A rules graph can stand real trees.":
    { notCertifiable: "Placing plants by rules is world authoring, decided before any game act runs. pipeline/tests/proc-rules.test.ts holds the `plant` node; applying them as one PlacedFoliage has no test of its own." },
  "A rules graph can say what each part is made of.":
    { notCertifiable: "Surface materials are a look, not a state a game act ends on. pipeline/tests/proc-rules.test.ts holds the surfaces a graph names; applying them with materials in the editor has no test of its own." },
  "An AI agent can write a material shader and look at it in well under a second.":
    { notCertifiable: "Authoring through MCP is an editor workflow, not a game act. desktop/tests/shader-tools.test.ts holds the shader tools, and sdk/tests/wgsl-transpile.test.ts the line a GLSL shader stops translating at." },
  "Text can carry two shadows.":
    { notCertifiable: "A second shadow is a look, not a state a game act ends on. sdk/tests/text-shadow-cell.test.ts and ui-text-retained.test.ts hold it." },
  "A UIMeter shows how much a blow took.":
    { notCertifiable: "The ghost is a look over time, not a state a game act ends on. sdk/tests/ui-meter.test.ts holds the meter and its ghost." },
  "A UI mask can fade its content at its edges instead of cutting it.":
    { notCertifiable: "A soft edge is a look, not a state a game act ends on. tests/renderer/test_batch_builder.cpp and test_shader_variant.cpp hold the softness in the batch and the shader variant under it." },
  "Action games get their feel from fields, not code.":
    { notCertifiable: "Buffered jumps, coyote time, dashes, stamina, invulnerable frames, poise and hit stop are input over time, which a golden frame does not drive, and no golden project authors them. sdk/tests/action-feel.test.ts and platformer-controller-2d-wasm.test.ts hold them." },
  "An enemy's swing can be read and dodged.":
    { notCertifiable: "A swing's windup, strike and recover play out over time against a moving player, which a golden frame does not drive, and no golden project has a hunter that swings. sdk/tests/enemy-telegraph.test.ts holds the phases, the telegraph colour, turn taking and the stagger cancel." },
  "A recording can be made ready for the game, with its credit kept.":
    { notCertifiable: "Conforming a recording is an editor workflow, done before any game act runs. pipeline/tests/sound-conform.test.ts holds the cut, trim, loudness, fades, loop and the credit." },
  "The third-person camera gives a fight its view.":
    { notCertifiable: "Shoulder framing, lock-on, sprint field of view, recentring and hit shake are a view over time, not a state a game act ends on. sdk/tests/camera-feel.test.ts holds them." },
  "A trailer of the real game can be filmed in one call.":
    { notCertifiable: "Filming through MCP is an editor workflow, not a game act. sdk/tests/trailer-director.test.ts holds the shots and the stand-in player, and desktop/tests/play-recording.test.ts the recording tool." },
  "A spline ground can have a different lip on the hills, down the cliffs and under the overhangs.":
    { notCertifiable: "Which lip a slope gets is geometry of an authored spline, not a game act. sdk/tests/terrain-band-2d.test.ts holds the angle split, the seams and the unchanged default, and desktop/scripts/editor-checks/terrain-band-angle.mjs reads the drawn pixels." },
  "One sprite animation can play in every look a sprite library has.":
    { notCertifiable: "Which picture a sheet clip draws is a look, not a game act. sdk/tests/sprite-animator-skin.test.ts holds the skin choice, the hold while a library loads and the fallback, and desktop/scripts/editor-checks/sprite-animator-skin.mjs plays it in the editor." },
  "A flipbook's frames can name library pictures, so a clip of separate images plays in every look.":
    { notCertifiable: "Which picture a frame draws is a look, not a game act. sdk/tests/sprite-animator-skin.test.ts holds the frame labels (category, size, offset, hold, fallback), and desktop/scripts/editor-checks/sprite-animator-labels.mjs plays one in the edit viewport." },
  "Name pictures by category and label in a sprite library, and draw one with a SpriteResolver.":
    { notCertifiable: "Which picture a label resolves to is asset data and a look, not a game act. sdk/tests/sprite-library.test.ts holds parsing, the resolver and release, pipeline/tests/sprite-library-deps.test.ts holds the cooked references, and desktop/scripts/editor-checks/sprite-library-resolver.mjs and sprite-library-inspector.mjs hold the editor side." },
  "Choose decals and particles by surface.":
    { notCertifiable: "Which prefab a strike or a step spawns is a look, not a game act. sdk/tests/surface-effect.test.ts holds the lookup, the turn onto the normal and the single preparation, sdk/tests/footsteps-surface.test.ts the 2D footsteps, and desktop/scripts/editor-checks/surface-footstep-effect.mjs plays it in the editor." },
  "A ray or cast hit now says what it hit is made of, and a top-down walker follows its floor's material.":
    { notCertifiable: "What a hit says is a query result a unit test can read exactly. sdk/tests/physics2d-surface.test.ts and sdk/tests/footsteps-surface.test.ts hold the 2D and 3D hits and the walker, and desktop/scripts/editor-checks/physical-material-surface.mjs holds the editor side." },
  "A body can make the impact sound and effect of what it strikes, on its own.":
    { notCertifiable: "The sound and the effect of a strike are heard and seen, not decided by a game act. sdk/tests/surface-impact.test.ts holds both directions of a contact, the minimum speed, the cooldown and the 2D hits. It was not driven through a real Play session." },
  "Ask what a point of the world is made of, and play the sound it makes.":
    { notCertifiable: "What a point is made of is a query a unit test reads exactly. sdk/tests/surface-effect.test.ts and sdk/tests/footsteps-surface.test.ts hold the lookup order (the hit entity, the resolvers, the sprite floors) and the sound it plays." },
  "A quality level that draws below the screen's size can make the picture whole again with a temporal pass instead of a plain stretch.":
    { notCertifiable: "How sharp an upscaled picture is cannot be decided by a game act. sdk/tests/quality-default.test.ts holds which pass a level puts in the chain, and the pass was compared with the plain stretch against a supersampled picture of the Terrain & Water example once, on one machine (about 0.2 closer at half the render scale); no check repeats that." },
  "A project sets how long Auto text waits at scale 1 before it goes back from SDF to bitmap glyphs.":
    { notCertifiable: "How long a label waits before it changes glyph kind is a timing, not a game act. sdk/tests/ui-text-auto-settle.test.ts holds the wait and the project setting, and tests/renderer/test_retained_text.cpp holds the engine's side." },
  "Native benchmarks can report GPU time by render pass.":
    { notCertifiable: "A benchmark's printout is a developer's measurement, not a game act. native/host/Bench.cpp prints the GPU scopes when ESTELLA_BENCH_GPU_DETAIL is set alongside ESTELLA_BENCH_FRAMES; no test in the repo reads that output." },
  "The scene profiler reports placement triangles by level of detail.":
    { notCertifiable: "A profiler counter is a developer's measurement, not a game act. tests/renderer/test_caster_cache.cpp holds the triangles counted at each level of detail." },
  "Waves near the eye meet what stands in the water: a breakwater casts a shadow, a cliff gives the swell back, a beach takes it.":
    { notCertifiable: "How the swell moves past what stands in it is a look, not a game act. tools/water-wavelets.mjs (a breakwater's shadow near and far), tools/water-cliff.mjs (the sea in front of a sheer cliff against a perfect reflector), tools/water-shoaling.mjs (the swell up a beach against linear theory) and tools/water-surface-height.mjs (open water unchanged) measure it on WebGL2 and WebGPU; sdk/tests/water-zone.test.ts holds the depth the grid reads. None runs in CI." },  "Point and spot lights can light the air.":
    { notCertifiable: "How a lamp lights the air is a look, not a game act. tools/oracle/sky.mjs renders the froxel fog before and after the sky against its formula in the render verify tier, sdk/tests/postfx-effect-resolution.test.ts and sdk/tests/quality-sky-postfx-vfx.test.ts hold its quality settings, and pipeline/tests/engine-installs.test.ts that a game installs it." },
  "Rain water runs downhill.":
    { notCertifiable: "Where water stands is a look, not a game act. sdk/tests/wet-runoff.test.ts holds the runoff steps, and tools/rain-wet-ground.mjs measures the slope draining onto the floor at 0, 0.5 and 2 m/s on WebGL2 and WebGPU; it does not run in CI." },
  "Water runs down the walls in the rain.":
    { notCertifiable: "Rivulets on a wall are a look, not a game act. tools/rain-wet-ground.mjs measures a rained-on wall's darkening, the share of it in rivulets, that they run down rather than across, and that Rivulets 0 turns them off, on WebGL2 and WebGPU; it does not run in CI." },
  "Rain wets the ground over time and it dries in patches.":
    { notCertifiable: "How wet the ground looks is a look, not a game act. tools/rain-wet-ground.mjs measures the ground wetting and drying over time, the spots, and a crate's dry patch, on WebGL2 and WebGPU, and the rain oracles in tools/oracle/lens.mjs render the wet surface against its formula in the render verify tier." },
  "Add Highlight Compression to the post-process volume.":
    { notCertifiable: "How bright highlights are drawn is a look, not a game act. tools/oracle/post.mjs renders oracle-highlight-compression against the formula in tools/oracle/formulas.mjs in the render verify tier." },
  "Waves have sharp crests and break white in a rough sea.":
    { notCertifiable: "A wave's shape and its whitecaps are a look, not a game act. sdk/tests/water-chop.test.ts holds the chop's displacement, the rest point Waters.sample reads, and the slope; the whitecaps have no test in the repo." },
  "The swell leaves foam where it loses its energy: a band along a beach, on the seaward faces of rocks, at the foot of a cliff wave by wave, none on the open sea.":
    { notCertifiable: "Where foam lies is a look, not a game act. No test in the repo reads the foam; it was checked by eye in the water scenes when it was made." },
  "`Waters.sample` rides what stands in the water: a floating body behind a breakwater lies still, and one in front of a cliff rides the taller sea.":
    { notCertifiable: "What Waters.sample returns is a query a unit test reads exactly. sdk/tests/water-wavelet-sample.test.ts holds the settled grid's height and slope added to the waves, and tools/water-wavelets.mjs compares it with the drawn surface behind and beside a breakwater on WebGL2 and WebGPU; that tool does not run in CI." },
  "A crest that breaks white leaves a trail of foam behind it.":
    { notCertifiable: "Foam behind a crest is a look, not a game act. No test in the repo reads the trail; it was compared by eye on a rough sea, on and off, when it was made." },
  "Weather presets can scale the sky dome brightness.":
    { notCertifiable: "How bright the sky is drawn is a look, not a game act. sdk/tests/time-of-day.test.ts holds a preset's sky brightness reaching the sky." },
  "The WeChat packaging panel can export CDN assets separately.":
    { notCertifiable: "Where a build writes its files is packaging, not a game act. pipeline/tests/export-minigame-remote-urls.test.ts and pipeline/tests/export-cli-manifest.test.ts hold the CDN output the panel shares with the CLI; the panel itself was not driven in a check." },
  "The WeChat CLI can export CDN assets separately.":
    { notCertifiable: "Where a build writes its files is packaging, not a game act. pipeline/tests/export-cli-manifest.test.ts holds --cdn-out and pipeline/tests/export-minigame-remote-urls.test.ts the paths the game requests from the CDN." },
  "A sound or a piece of music made from a recipe can be played out by the build.":
    { notCertifiable: "What a build writes for a recipe is packaging, not a game act. pipeline/tests/cook-audio-recipe-built.test.ts and pipeline/tests/cook-recipe-built.test.ts hold the recording the build plays out and the import setting that asks for it, and sdk/tests/audio-recipe.test.ts the recipe played on the device." },
  "`estella bake-model` writes a fractured model whole.":
    { notCertifiable: "Baking a model from the command line is authoring, not a game act. pipeline/tests/modeling-files-pieces.test.ts holds the pieces and the prefab the command writes." },
  "Contact Shadows march at a size of their own.":
    { notCertifiable: "How large an effect marches is a quality setting and a look, not a game act. sdk/tests/postfx-effect-resolution.test.ts holds the setting reaching the effect, and the contact-shadow-convex-half criterion in tools/renderScenes.mjs draws it at half size." },
  "3D views on WebGPU and native builds cull what their own previous frames show is hidden, with no occluder placed.":
    { notCertifiable: "What the renderer leaves undrawn is not a game act: the picture is the same. tests/renderer/test_occlusion_view.cpp holds the test against the reduced depth, and the depth-occlusion, depth-occlusion-mover and depth-occlusion-off criteria in tools/renderScenes.mjs count what was culled on WebGPU." },
  "A game can hide the system mouse pointer.":
    { notCertifiable: "Whether the system pointer is drawn is the host's, and no headless run has one to look at. sdk/tests/device.test.ts holds the request on the web and native backends and the state it reports; the pointer itself was not looked at in a browser or a native window." },
  "2D emitters show in the viewport.":
    { notCertifiable: "An outline in the editor's viewport is an editor aid, not a game act. tools/check-gizmo-coverage.mjs holds that the component has a gizmo; the outline itself was not driven in a check." },
  "Walls give back light in the 2D global illumination.":
    { notCertifiable: "How light gathers in a 2D scene is a look, not a game act. The radiance2d-bounce and radiance2d-nobounce criteria in tools/renderScenes.mjs read the light a wall gives back, with and without it." },
  "Lights just off screen still light the 2D scene.":
    { notCertifiable: "How light gathers in a 2D scene is a look, not a game act. The radiance2d-offscreen and radiance2d-onscreen-only criteria in tools/renderScenes.mjs read the light of an emitter past the view's edge, with the margin and without." },
  "Normal-mapped sprites turn toward the 2D global illumination's light.":
    { notCertifiable: "How a sprite is lit is a look, not a game act. The radiance2d-normal criterion in tools/renderScenes.mjs reads a normal-mapped sprite brighter on the side that faces the light." },
  "A smooth merge for the 2D global illumination.":
    { notCertifiable: "How light gathers in a 2D scene is a look, not a game act. The radiance2d-smooth criterion in tools/renderScenes.mjs reads the merged cascades." },
  "2D global illumination.":
    { notCertifiable: "How light gathers in a 2D scene is a look, not a game act. The radiance2d and radiance2d-off criteria in tools/renderScenes.mjs read an emitter's light on what is near it and its shadow behind a caster, on WebGL2 and WebGPU." },
  "A Local Exposure effect, so a dim room and the bright window in it are both readable.":
    { notCertifiable: "How a frame is exposed is a look, not a game act. sdk/tests/shader-twins.test.ts holds the effect's shaders on both backends, and tools/render-lab/le_oracle.py compares it with a reference; that tool does not run in CI." },
  "A picture made from a recipe can be drawn by the build.":
    { notCertifiable: "What a build writes for a recipe is packaging, not a game act. pipeline/tests/cook-recipe-built.test.ts holds the picture the build draws and the import setting that asks for it." },
  "Play can hide the mouse pointer over the running game.":
    { notCertifiable: "A preview option of the editor is not a game act. desktop/tests/play-realm-warm.test.ts holds the editor telling the running game to hide the pointer and to give it back; the pointer itself was not looked at in a window." },
  "The `rock` step makes rock one stone cannot be.":
    { notCertifiable: "Modeling a rock is authoring, not a game act. pipeline/tests/modeling-rock.test.ts holds the pile, the arch, the overhang, the column and the wall as closed meshes of the size asked for." },
  "A rock comes with the grain of its stone.":
    { notCertifiable: "Modeling a rock is authoring, not a game act. pipeline/tests/modeling-rock.test.ts holds the grain picture repeating without a seam for each kind of stone, and pipeline/tests/modeling-files.test.ts the files written beside the model." },
  "The `rock` step makes a whole stone.":
    { notCertifiable: "Modeling a rock is authoring, not a game act. pipeline/tests/modeling-rock.test.ts holds each kind of stone, its four details and its size." },
  "An agent making music asks whether to download real instruments, and the editor fetches them.":
    { notCertifiable: "Fetching instruments through MCP is an editor workflow, not a game act. pipeline/tests/soundfont-library.test.ts holds the library, the pinned files and the credit an instrument carries, and desktop/tests/editor-mcp-tools.test.ts the tools an agent sees; no check downloads a SoundFont." },
  "A wood is still a wood past its trees' reach.":
    { notCertifiable: "How a far tree is drawn is a look, not a game act. pipeline/tests/modeling-tree.test.ts holds the far cards a tree is written with, and desktop/tests/placed-plants.test.ts the plants placed with them." },
  "The `tree` step grows a tree by how its kind branches.":
    { notCertifiable: "Modeling a tree is authoring, not a game act. pipeline/tests/modeling-tree.test.ts holds each species and a tree given by its own levels." },
  "A tree grown by `species` or `levels` sways in the wind.":
    { notCertifiable: "How a tree moves in the wind is a look, not a game act. sdk/tests/wgsl-transpile.test.ts holds the Tree shader on both backends, pipeline/tests/modeling-tree.test.ts the sway a tree is written with, and the tree-sway criterion in tools/renderScenes.mjs draws it moving." },
  "Breaking waves can throw spray.":
    { notCertifiable: "How a breaker looks is a look, not a game act. sdk/tests/water-spray.test.ts holds the spray's mesh, the values the plugin hands it from the water and that it is off unless a zone asks; no check draws a wave breaking." },
  "A land's `noise` step takes `worn`, for hills whose slopes are clean before any water runs.":
    { notCertifiable: "Shaping a land is authoring, not a game act. pipeline/tests/land-drainage.test.ts holds the worn noise and the ground it leaves." },
  "A worn land gets valley floors, and its rivers from its own water.":
    { notCertifiable: "Shaping a land is authoring, not a game act. pipeline/tests/land-drainage.test.ts holds the valley floors and the rivers drawn from where the land's water runs." },
  "A land can be worn by its own water, and laid by where that water runs.":
    { notCertifiable: "Shaping a land is authoring, not a game act. pipeline/tests/land-drainage.test.ts holds the wear and the masks it gives the layers, and desktop/tests/terrain-tools.test.ts the tools an agent reaches them by." },
  "A large land can be written as tiles.":
    { notCertifiable: "Writing a land is authoring, not a game act. pipeline/tests/terrain-tiles-split.test.ts holds how a ground is cut into tiles that share their edges and give back its heights; no test in the repo writes a land with `tiles: true` end to end." },
  "`person_write` builds a character prefab from body and face references.":
    { notCertifiable: "Making a character through MCP is an editor workflow, not a game act. desktop/tests/person-tool.test.ts holds the tool and what it writes; whether the person looks like the pictures is a judgement no check makes." },
  "Custom shaders can share logarithmic depth calculations across rendering backends.":
    { notCertifiable: "What a shader author may include is a contract, not a game act. The oracle-log-depth-wide-clip-range, oracle-log-depth-shifted-clip-range and oracle-log-depth-split-view scenes of the render verification draw with it on both backends." },
  "A beach is wet where the surf has just been.":
    { notCertifiable: "How a beach looks is a look, not a game act, and no test in the repo holds `u_wetSand`: sdk/tests/wgsl-transpile.test.ts holds only that the Water shader it lives in builds on both backends." },
  "A Terrain can hide the sun behind ground too far away for a shadow map.":
    { notCertifiable: "Where a far hill's shadow falls is a look, not a game act. The oracle-terrain-horizon render scenes check low sun from three sides, high sun, and light directly overhead." },
  "Ground that stands up by its layers' height.":
    { notCertifiable: "How ground is drawn close to is a look, not a game act. sdk/tests/terrain-layer-surface.test.ts holds the surface a terrain's layers make." },
  "The layers of a terrain can stand in relief near the eye.":
    { notCertifiable: "How ground is drawn close to is a look, not a game act. sdk/tests/terrain-layer-surface.test.ts holds the surface a terrain's layers make." },
  "A project can keep a terrain's pages on the main thread.":
    { notCertifiable: "Where a terrain's pages are made is a project setting, not a game act. sdk/tests/terrain-page-worker.test.ts holds that a worker's pages are the ones the terrain makes itself." },
  "Ground that is round close to.":
    { notCertifiable: "How ground curves between its samples is a look, not a game act. sdk/tests/terrain-smooth-height.test.ts holds the curve: through every sample, a plane where they lie on one, no lip at a ledge, and the heights and normals a terrain with `smooth` answers from." },
  "A terrain's virtual texture can be held to where its pages are sharp.":
    { notCertifiable: "How far a terrain's texture is drawn sharp is a look, not a game act. sdk/tests/terrain-layer-surface.test.ts holds the surface a terrain's layers make." },
  "A large land is round close to as well.":
    { notCertifiable: "How ground curves between its samples is a look, not a game act. sdk/tests/terrain-tiles-smooth.test.ts holds that a land in tiles curves as one heightmap of the same samples does, within a tile, across a seam and at the area's edge." },
  "A packed atlas leaves out the empty border of each image.":
    { notCertifiable: "How an atlas page is packed is a build setting, not a game act. pipeline/tests/atlas-trim.test.ts holds which images may be cut, pipeline/tests/atlas-packer.test.ts the cut rect and where it lay, sdk/tests/atlas-catalog.test.ts that a Sprite row gets the cut part and its place; no check in the repo draws an exported game's trimmed atlas." },
  "Last Basin is a new 2D colony-defense example with seeded Tiled terrain.":
    { notCertifiable: "An example is a project, not a capability of the engine. Its own examples/last-basin/tools/check-web.mjs exports and runs it headless; no CI job runs that check." },
  "`FlowField` plans once for a whole crowd.":
    { notCertifiable: "Planning a crowd's way is an API, not a game act a golden project carries. sdk/tests/nav-flow-field.test.ts holds the costs, the steps, goals, walls and the time-sliced update." },
  "A TexturePacker sprite sheet can be imported.":
    { notCertifiable: "Importing a sheet is authoring, not a game act. pipeline/tests/packed-sheet-import.test.ts holds the JSON (keyed and list), property-list and text-sheet forms, rotation and sheets of several pages; desktop/scripts/editor-checks/content-browser-unpack-sheet.mjs runs the Content Browser command." },
  "Tide Signal has two weapon modes, a charging enemy, and combat sound.":
    { notCertifiable: "An example is a project, not a capability of the engine. Its own examples/tide-signal/tools/check-web.mjs runs it headless; no CI job runs that check." },
  "Tide Signal now takes place on a larger scrolling relay complex.":
    { notCertifiable: "An example is a project, not a capability of the engine. Its own examples/tide-signal/tools/check-web.mjs runs it headless; no CI job runs that check." },
  "Tide Signal is a playable 2D horde-survival example.":
    { notCertifiable: "An example is a project, not a capability of the engine. Its own examples/tide-signal/tools/check-web.mjs and check-mcp.mjs run it headless; no CI job runs them." },
  "Toon draws an edge light and a ring of shine on hair.":
    { notCertifiable: "How a character is shaded is a look, not a game act. The oracle-toon-edge-light and oracle-toon-hair-ring scenes of the render verification draw both, and sdk/tests/toon-shader.test.ts holds the shader's properties." },
  "`World.setPoses2D` moves a crowd in one call.":
    { notCertifiable: "Placing many entities at once is an API, not a game act a golden project carries. sdk/tests/world-set-poses-2d-wasm.test.ts holds it against the engine's own transforms." },
  "Auto Exposure can give a bright sky less weight.":
    { notCertifiable: "How bright a picture is metered is a look, not a game act. The oracle-exposure-weighted-sky-coverage and oracle-exposure-sky-weight-after-color scenes of the render verification hold it on both backends." },
  "Glowing sprites light the scene in 2D global illumination.":
    { notCertifiable: "How light falls is a look, not a game act. The radiance2d-glow and radiance2d-glow-off scenes of the render verification hold that a glowing sprite lights the floor beside it, and that it does not with the glow turned off." },
  "Engine render checks can run in headless Chromium.":
    { notCertifiable: "How the engine's own checks run is tooling, not a game act; the render verification runs through it on every Build." },
  "A 2D light shape is edited in the viewport.":
    { notCertifiable: "Editing a light's shape is an editor workflow, not a game act. desktop/tests/light-shape-gizmo.test.ts holds the handles and what dragging them writes." },
  "Pixel art stays square when the `design` render resolution stretches it by a factor that is not whole.":
    { notCertifiable: "How a picture is stretched to the screen is a look, not a game act. sdk/tests/pixel-perfect-grid.test.ts and sdk/tests/render-present.test.ts hold the snapping and the present; no check draws a stretched picture and compares its texels." },
  "A lit sprite can shine and glow.":
    { notCertifiable: "How a sprite is shaded is a look, not a game act. The sprite-lit-shine scene of the render verification holds a shiny, a matte and a glowing sprite on both backends." },
  "Sprites shade only around what is drawn.":
    { notCertifiable: "How much of a sprite is shaded is a cost, not a game act. pipeline/tests/tight-outline.test.ts and pipeline/tests/cook-tight-outline.test.ts hold the outline the build ships, and the shadow2d-outline scene of the render verification that it is read." },
  "A tilemap layer can cast 2D shadows.":
    { notCertifiable: "Where a shadow falls is a look, not a game act. The tilemap-shadow2d scenes of the render verification hold it on square, isometric and hexagonal grids, each beside a scene with it off." },
  "A tilemap layer can draw its tiles with a material.":
    { notCertifiable: "How tiles are shaded is a look, not a game act. sdk/tests/tilemap.test.ts holds the field, and the tilemap-material scene of the render verification draws the tint on both backends." },
  "Top-down 2D water.":
    { notCertifiable: "How water looks is a look, not a game act. sdk/tests/water2d.test.ts holds the material and the water2d-top scene of the render verification draws it on both backends." },
  "Side-on 2D water.":
    { notCertifiable: "How water looks is a look, not a game act. sdk/tests/water2d.test.ts holds the material and the water2d scene of the render verification draws it on both backends." },
  "Land erosion that leaves its marks for materials.":
    { notCertifiable: "Shaping a land is authoring, not a game act. pipeline/tests/land.test.ts holds fine erosion on the land's own grid, crumbling that keeps the rock it moves at the foot, and layers laid by `eroded` and `deposited`; no check draws an eroded land." },
  "A Foliage of mesh plants can draw a cheaper mesh far off.":
    { notCertifiable: "How far plants are drawn is a look and a cost, not a game act. sdk/tests/foliage-shared-plants.test.ts holds the far versions taking the Far Mesh while the near ones keep the plant; no check draws a field with one." },
  "A Sky Atmosphere's air has a colour and a density.":
    { notCertifiable: "A sky's colour is a look, not a game act. The oracle-sky-alien-air and oracle-sky-alien-air-low-sun scenes of the render verification draw another world's air, and sdk/tests/sky-environment.test.ts holds the sky lighting following the same air." },
  "Sky Atmosphere has a Sun Glow.":
    { notCertifiable: "A sun's glow is a look, not a game act. The oracle-sky-sun-glow and oracle-sky-sun-glow-low scenes of the render verification draw it high and near the horizon, and sdk/tests/sky-sun-glow.test.ts holds its properties and the default that draws the sky as before." },
  "Building clears and levels its ground.":
    { notCertifiable: "No golden project builds on a planet. sdk/tests/building.test.ts holds the zone each piece reserves, which pieces level and the ground given back on removal, and sdk/tests/planet-levels.test.ts holds the levelled heights, the blend over the clearance and the pages a changed level reaches." },
  "Building from pieces.":
    { notCertifiable: "No golden project builds. sdk/tests/building.test.ts holds how pieces snap by their sockets and are set down and removed, and sdk/tests/physics3d-smoke.mjs that a set piece collides." },
  "Characters walk on planets.":
    { notCertifiable: "No golden project walks on a planet. sdk/tests/movement.test.ts and sdk/tests/first-person.test.ts hold walking with gravity toward the planet's centre, and sdk/tests/physics3d-smoke.mjs the controller on the physics backend." },
  "Build a character from measured front and profile views":
    { notCertifiable: "Making a character through the modeling tools is authoring, not a game act. pipeline/tests/modeling-turnaround.test.ts, modeling-cage.test.ts and modeling-files.test.ts hold the build from the two views, and desktop/tests/model-tools.test.ts the tool an agent reaches it by; whether it matches the drawings is a judgement no check makes." },
  "Grass can draw its far-off near blades as single triangles.":
    { notCertifiable: "How far grass is drawn is a look, not a game act. sdk/tests/foliage-gpu-grass.test.ts holds the blade patch and the single-triangle blades." },
  "Height fog can be lit by the sky.":
    { notCertifiable: "How fog is lit is a look, not a game act. sdk/tests/time-of-day.test.ts holds the sky colour the fog is handed; no check draws sky-lit fog." },
  "One movement mechanism under every character controller.":
    { notCertifiable: "A refactor every controller stands on, not a game act of its own. sdk/tests/movement.test.ts holds the shared mechanism; the golden projects that move a character still pass on it." },
  "Stones joined by hand are bedded and chipped like a rock.":
    { notCertifiable: "Shaping stone is authoring, not a game act. pipeline/tests/modeling-rock.test.ts holds the bedding and chipping of joined parts." },
  "Lakes on a planet.":
    { notCertifiable: "How a planet is laid out is authoring, not a game act. sdk/tests/planet-recipe.test.ts holds which craters fill, how far, and the world kept out of them; no check draws a lake." },
  "Planets from a recipe.":
    { notCertifiable: "Writing a planet is authoring, not a game act. sdk/tests/planet-recipe.test.ts holds what a recipe makes, and desktop/tests/asset-slots.test.ts the slot a recipe is picked in." },
  "A planet's sea is water you can go into.":
    { notCertifiable: "No golden project swims in a planet's sea. sdk/tests/planet-sea-water.test.ts holds the depth, buoyancy and underwater reading of the sea, and sdk/tests/first-person.test.ts a controller in it." },
  "Plants near the camera fade out.":
    { notCertifiable: "How close a plant is drawn is a look, not a game act. sdk/tests/near-fade.test.ts holds the parameter, off by default, and the colour pass and the depth prepass leaving out the same pixels; no check draws a camera beside a plant." },
  "Fit a character's face and clothing to a drawing.":
    { notCertifiable: "Fitting a character is authoring, not a game act. pipeline/tests/modeling-portrait.test.ts, modeling-fabric.test.ts and modeling-compare-views.test.ts hold the fit and the views it is compared in, and desktop/tests/model-tools.test.ts the tools; a likeness is a judgement no check makes." },
  "Fine-tune a character's eyes and nose against a drawing.":
    { notCertifiable: "Fitting a face is authoring, not a game act. pipeline/tests/modeling-portrait.test.ts holds the eye and nose controls; a likeness is a judgement no check makes." },
  "Shape a smile against your reference in the offline face editor.":
    { notCertifiable: "Fitting a face is authoring, not a game act. pipeline/tests/modeling-portrait.test.ts holds the lip controls; a likeness is a judgement no check makes." },
  "A ponytail, a ribbon or a tail swings along a line of its own.":
    { notCertifiable: "Rigging a model is authoring, not a game act. pipeline/tests/modeling-tails.test.ts holds the spring chain along the path and the faces bound to it." },
  "Explore the ruined nave in the new Rose Abbey 3D example.":
    { notCertifiable: "An example is content, not a capability, and no test names it." },
  "Air Scale for a Sky Atmosphere.":
    { notCertifiable: "How thick a sky's air is drawn is a look, not a game act. sdk/tests/sky-environment.test.ts holds the field and what it hands the sky." },
  "Backlit rocks and walls keep their shape.":
    { notCertifiable: "How a shaded side is lit is a look, not a game act. sdk/tests/sky-environment.test.ts holds the parameter, off by default, and tests/renderer/test_light_layers.cpp the uniform it reaches the shader by." },
  "Water materials can keep patches of foam between successive breakers.":
    { notCertifiable: "How foam looks is a look, not a game act. sdk/tests/water-material-params.test.ts holds the material's parameters; no check draws a surf trail." },
  "A third-person camera has views.":
    { notCertifiable: "How a camera frames a character is a look, not a game act. sdk/tests/camera-feel.test.ts holds the view asked for, the ease between views, sprint taken by itself and a wall still drawing a view in; no golden project changes its view." },
  "Third person on a planet.":
    { notCertifiable: "No golden project plays in third person on a planet. sdk/tests/thirdPerson.test.ts holds the controller and camera taking up from the planet's centre." },
  "Explore a sunlit 3D headland in the Tropical Coast example.":
    { notCertifiable: "An example is content, not a capability, and no test names it." },
  "Breaking waves carry foam around obstacles and back down the beach.":
    { notCertifiable: "How foam looks is a look, not a game act. sdk/tests/water-wavelet-grid.test.ts, water-zone.test.ts, water-reflection-surface.test.ts and water-material-params.test.ts hold the foam's field, its zones and parameters; no check draws a breaker's foam." },
  "An AI tool connected to the editor knows how to make a game":
    { notCertifiable: "Installing skills in an AI tool is editor plumbing, not a game act. desktop/tests/mcp-clients.test.ts holds the skills installed, offered and taken out per client, and pipeline/tests/project-scaffold.test.ts the AGENTS.md in a new project." },
  "Building can follow a rule of the game.":
    { notCertifiable: "No golden project builds. sdk/tests/building.test.ts holds a BuilderOptions.canPlace rule refusing both the preview and the placement." },
  "A third-person view can tilt the camera for building and eas":
    { notCertifiable: "How a camera frames a build is a look, not a game act. sdk/tests/camera-feel.test.ts holds the tilt and its easing, and sdk/tests/building.test.ts the build mode that asks for it." },
  "Control cages and fabric panels can blend colors across shar":
    { notCertifiable: "Making a model through the modeling tools is authoring, not a game act. pipeline/tests/modeling-cage.test.ts and modeling-fabric.test.ts hold the colours blended across shared edges." },
  "Game systems can read the same movement input as first- and":
    { notCertifiable: "No golden project reads the controllers' movement input from a system of its own. sdk/tests/thirdPerson.test.ts holds the shared input a system reads." },
  "Panels can take control of input while the game keeps runnin":
    { notCertifiable: "No golden project opens a panel that takes the input. sdk/tests/first-person.test.ts and sdk/tests/thirdPerson.test.ts hold the controllers standing still while a panel holds the input." },
  "Custom camera actions can respect panel input.":
    { notCertifiable: "No golden project has a custom camera action. sdk/tests/thirdPerson.test.ts holds an action held back while a panel has the input." },
  "Draw.texture and Draw.textureRotated accept loaded textures":
    { notCertifiable: "No golden project draws a loaded texture through Draw. sdk/tests/draw.test.ts holds both calls taking a loaded texture." },
  "Third-person characters can keep facing the camera heading w":
    { notCertifiable: "No golden project turns its character with the camera. sdk/tests/thirdPerson.test.ts holds the character keeping the camera heading, and sdk/tests/renderPipeline.test.ts the frame it is read in." },
  "Foliage materials have a palette strength slider.":
    { notCertifiable: "How grass is coloured is a look, not a game act. sdk/tests/foliage-far-versions.test.ts and foliage-instance-lifetime.test.ts hold the palette strength carried to every version of a field." },
  "Shade takes the colour of the ground before it.":
    { notCertifiable: "How shade is lit is a look, not a game act. sdk/tests/sky-environment.test.ts holds the ground colour handed to the environment, and sdk/tests/worldgen-plugin.test.ts the colour read from the land." },
  "A foundation meets the ground in soil instead of a ruled lin":
    { notCertifiable: "No golden project builds a foundation. sdk/tests/ground-skirt.test.ts holds the skirt's soil and stones round a footprint, and sdk/tests/ground-blend-projection.test.ts the fade's projection on a planet." },
  "A Sky Atmosphere's haze has a colour.":
    { notCertifiable: "How a sky is coloured is a look, not a game act. sdk/tests/sky-environment.test.ts holds the haze colour in the sky the scene is lit by." },
  "Model baking warns when the colour map misses later face pai":
    { notCertifiable: "Baking a model is authoring, not a game act. pipeline/tests/modeling-files.test.ts holds the warning." },
  "A model can fade into the ground it stands on.":
    { notCertifiable: "How a model meets the ground is a look, not a game act. pipeline/tests/modeling-rock.test.ts holds material.ground writing Ground Blend, modeling-hand-properties.test.ts the hand-set properties kept, sdk/tests/gl-only-model-derivations.test.ts the grain kept within eight textures, and the oracle ground-blend scenes the fade drawn on both backends." },
  "Interaction prompts can scan nearby entities without sorting":
    { notCertifiable: "No golden project shows an interaction prompt from an unsorted scan. sdk/tests/placement-queries.test.ts holds the scan." },
  "Interaction queries can account for height differences.":
    { notCertifiable: "No golden project interacts across heights. sdk/tests/placement-queries.test.ts holds the height taken into the query." },
  "Ground cover can fade out at the end of its draw distance in":
    { notCertifiable: "How far ground cover is drawn is a look, not a game act. tests/renderer/test_placement_fade.cpp holds which placements fade and where, and sdk/tests/foliage-lifetime.test.ts the share a world plant hands its placements." },
  "A planet's sea has a colour for its shallows.":
    { notCertifiable: "How a sea is coloured is a look, not a game act. sdk/tests/planet-sea-shallow-color.test.ts holds the colour reaching the sea's material." },
  "Portraits can blink in clips and at runtime.":
    { notCertifiable: "Making a portrait through the modeling tools is authoring, not a game act. pipeline/tests/modeling-portrait.test.ts holds the blink in clips and at runtime." },
  "HUD controls can preview whether an action can use stamina.":
    { notCertifiable: "No golden project shows a stamina preview. sdk/tests/action-feel.test.ts holds the preview answering as the action would." },
  "A tree's trunk can fade into the ground it stands in.":
    { notCertifiable: "How a tree meets the ground is a look, not a game act. pipeline/tests/modeling-rock.test.ts holds material.ground on a tree writing Tree Ground with plain far cards, sdk/tests/gl-only-model-derivations.test.ts the shader within eight textures, and the oracle oracle-tree-ground-depth-edge the fade drawn on both backends." },
  "Texture sampling helpers now accept loaded texture objects.":
    { notCertifiable: "Which arguments a sampling helper takes is an API contract, not a game act. sdk/tests/texture-params.test.ts holds that a loaded texture resolves to its current device id and that an unavailable one is skipped." },
  "`placeRenderOrigin(x, y, z)` puts the render origin at a point of your own.":
    { notCertifiable: "Where the render origin stands is a numerical reference, not a game act. tools/verify-perturb.mjs moves it with this call for every still pixel-gate scene and requires the same frame back; no unit test calls it on its own." },
  "Helpers a compiled system calls may call each other in a cycle.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. The compiler core's tests/helpers.test.ts (with tests/fixtures/helpers.ts) holds it." },
  "Quality settings > Sky has Fog at sky edges, off at Low, and height fog costs a small phone GPU much less without it.":
    { notCertifiable: "Which quality level a target starts at, and what each level draws, is a project setting, not a game act. sdk/tests/quality-sky-postfx-vfx.test.ts holds it." },
  "A light has a Mobility setting — Realtime, Stationary or Static — saying what a lightmap bake may assume about it.":
    { notCertifiable: "What a lightmap bake may assume about a light is baking an authored scene, not a game act. sdk/tests/lightmap-light-mobility.test.ts, desktop/tests/light-mobility-notice.test.ts hold it." },
  "A Mobile 3D lighting level, the default at Low, draws lit 3D surfaces several times faster on small phone GPUs.":
    { notCertifiable: "Which quality level a target starts at, and what each level draws, is a project setting, not a game act. sdk/tests/quality-runtime.test.ts, tests/renderer/test_batch_builder.cpp, tests/renderer/test_shader_variant.cpp hold it." },
  "Quality settings > Resolution has a Sharp upscale switch, off at Low, and small phone GPUs draw a scaled-up scene faster without it.":
    { notCertifiable: "Which quality level a target starts at, and what each level draws, is a project setting, not a game act. sdk/tests/quality-runtime.test.ts, sdk/tests/quality-settings-table.test.ts, tests/renderer/test_shadow_atlas.cpp hold it." },
  "Compiled systems can call a resource's methods and chain `Commands`.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/coverage.test.ts, sdk/tests/aot-calls.test.ts hold it." },
  "iOS games run their compiled systems as machine code.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/generated.test.ts, pipeline/tests/ios-linked-systems.test.ts, tests/aot/test_aot_host.cpp hold it." },
  "Compiled systems can loop and use integer operators.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/subset.test.ts holds it." },
  "Compiled systems can call `Math.random()`.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/coverage.test.ts, compiler/tests/random-engine.test.ts, sdk/tests/aot-random.test.ts hold it." },
  "Compiled systems can use their module's own variables.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/conformance.test.ts, pipeline/tests/module-state-plugin.test.ts, sdk/tests/aot-module-state.test.ts hold it." },
  "Compiled systems use several CPU cores in native builds.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/abi-structs.test.ts, sdk/tests/aot-row-cache.test.ts, tests/aot/test_aot_host.cpp hold it." },
  "Compiled systems can use the SDK's own components.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/coverage.test.ts, sdk/tests/aot-strings.test.ts, sdk/tests/script-shapes-fresh.test.ts hold it." },
  "Compiled systems can use the SDK's own resources.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/coverage.test.ts, sdk/tests/aot-strings.test.ts, sdk/tests/script-shapes-fresh.test.ts hold it." },
  "Compiled systems can use components that have string fields.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. compiler/tests/coverage.test.ts, compiler/tests/pool-layout.test.ts, sdk/tests/aot-strings.test.ts, sdk/tests/script-pool-strings.test.ts, sdk/tests/script-pool.test.ts hold it." },
  "Compiled functions may call each other in a cycle.":
    { notCertifiable: "Whether a system runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and a system the compiler cannot take stays interpreted. The compiler core's tests/recursion.test.ts (with tests/fixtures/recursion.ts) holds it." },
  "A Gaussian splat capture of a person can move with a rigged body.":
    { notCertifiable: "Drawing a captured splat cloud is a look a scene authors, not a game act a golden project plays. sdk/tests/splat.test.ts holds it." },
  "Gaussian splat captures can be placed in a scene.":
    { notCertifiable: "Drawing a captured splat cloud is a look a scene authors, not a game act a golden project plays. pipeline/tests/splat-cook.test.ts, sdk/tests/builtin-shader-registry.test.ts, sdk/tests/splat.test.ts hold it." },
  "Hair can grow from one part of the scalp.":
    { notCertifiable: "Making a person or a head is an authoring tool whose output is a mesh, not a game act. sdk/tests/groom.test.ts holds it." },
  "A land can branch.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. pipeline/tests/land-branch.test.ts holds it." },
  "Sharper mountains, and layered rock.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. pipeline/tests/land-drainage.test.ts holds it." },
  "Areas and copies in the terrain graph.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. pipeline/tests/land-graph.test.ts holds it." },
  "A node editor for terrain.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. desktop/tests/document-open-race.test.ts, desktop/tests/external-change.test.ts, desktop/tests/land-graph-editor.test.ts, desktop/tests/new-asset-types.test.ts hold it." },
  "Paint the beds of rock.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. pipeline/tests/land-drainage.test.ts holds it." },
  "Water erosion can lay down what it carries.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. pipeline/tests/land-drainage.test.ts holds it." },
  "Areas dragged on the preview.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. pipeline/tests/land-graph.test.ts holds it." },
  "Snow on a land.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. pipeline/tests/land-drainage.test.ts holds it." },
  "An AI agent asks before it spends your Tripo credits.":
    { notCertifiable: "Asking before spending credits is an editor MCP workflow, not a game act. desktop/tests/mcp-allow-writes-remembered.test.ts, desktop/tests/mcp-consent.test.ts, desktop/tests/mcp-on-by-default.test.ts hold it." },
  "A person's lashes are hairs, and their eyes can be made up below as well as above.":
    { notCertifiable: "Making a person or a head is an authoring tool whose output is a mesh, not a game act. pipeline/tests/modeling-person-files.test.ts, pipeline/tests/modeling-person-lashes.test.ts, pipeline/tests/people-face-paint.test.ts hold it." },
  "A portrait's eyes can be real eyes.":
    { notCertifiable: "Making a person or a head is an authoring tool whose output is a mesh, not a game act. pipeline/tests/modeling-portrait.test.ts holds it." },
  "A portrait's lips can shine wet, and its neck and brows take their own shape.":
    { notCertifiable: "Making a person or a head is an authoring tool whose output is a mesh, not a game act. pipeline/tests/modeling-portrait.test.ts holds it." },
  "A portrait can wear make-up.":
    { notCertifiable: "Making a person or a head is an authoring tool whose output is a mesh, not a game act. pipeline/tests/modeling-portrait.test.ts holds it." },
  "A portrait head can grow its own neck, and its crown and skull read as a person's.":
    { notCertifiable: "Making a person or a head is an authoring tool whose output is a mesh, not a game act. pipeline/tests/modeling-portrait.test.ts holds it." },
  "A portrait head can be semi-realistic.":
    { notCertifiable: "Making a person or a head is an authoring tool whose output is a mesh, not a game act. pipeline/tests/modeling-portrait.test.ts holds it." },
  "Project Settings > Quality > By target sets a phone's level and background shader compilation for Web, playable ads, mini-games and native apps separately.":
    { notCertifiable: "Which quality level a target starts at is a project setting, not a game act. pipeline/tests/runtime-config.test.ts, sdk/tests/quality-default.test.ts, desktop/tests/runtime-settings.test.ts hold it." },
  "Sculpt can cut planes and sharpen ridges, on both sides at once.":
    { notCertifiable: "Sculpting a mesh is authoring, not a game act. pipeline/tests/modeling-sculpt.test.ts holds it." },
  "The engine intro's length and the start screen's fade-out are project settings.":
    { notCertifiable: "What a player sees before the game starts is packaging, not a game act. pipeline/tests/splash-screen.test.ts, desktop/tests/packaging-settings-home.test.ts hold it." },
  "The start screen can be the project's own.":
    { notCertifiable: "What a player sees before the game starts is packaging, not a game act. pipeline/tests/boot-script.test.ts, pipeline/tests/minigame-subpackage-entry.test.ts, pipeline/tests/splash-screen.test.ts, sdk/tests/boot-stages.test.ts, sdk/tests/minigame-loading-indicator.test.ts hold it." },
  "The words and colour a player meets before the game are project settings.":
    { notCertifiable: "What a player sees before the game starts is packaging, not a game act. pipeline/tests/splash-screen.test.ts, pipeline/tests/minigame-subpackage-entry.test.ts hold it." },
  "Sharp rock beds on cliffs.":
    { notCertifiable: "Shaping and painting a land is authoring whose output is terrain data, not a game act. No test of its own draws the beds; the terrain material compiles in every terrain render scene." },
  "A material's vertex hook works on skinned meshes.":
    { notCertifiable: "Which meshes a material hook reaches is a rendering contract, not a game act. tests/renderer/test_shader_variant.cpp, tests/resource/test_mesh_recovery.cpp hold it." },
  "Compiled TypeScript now has exceptions and generics.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/errors.test.ts, tests/generics.test.ts hold it." },
  "Compiled TypeScript now has functions as values.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/closures.test.ts, tests/cycles.test.ts hold it." },
  "Compiled TypeScript now has inheritance.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/inherit.test.ts, tests/weak.test.ts, tests/loading.test.ts hold it." },
  "Compiled systems can use engine integer fields and enum constants.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. compiler/tests/subset.test.ts, compiler/tests/codegen.test.ts hold it." },
  "Compiled systems can share module objects, set material properties and run `.without()` queries.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. sdk/tests/aot-engine-calls.test.ts, compiler/tests/abi.test.ts, the compiler core's tests/module-session.test.ts and tests/filters.test.ts hold it." },
  "Compiled TypeScript now has module variables and classes.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/classes.test.ts holds it." },
  "Compiled TypeScript's collections hold anything.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/nested.test.ts, tests/lists.test.ts, tests/constants.test.ts hold it." },
  "Compiled systems can write a resource through `.get()`.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. compiler/tests/subset.test.ts, sdk/tests/aot-conformance.test.ts hold it." },
  "Compiled systems can use a resource's string fields.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. sdk/tests/aot-resource-strings.test.ts, sdk/tests/aot-conformance.test.ts hold it." },
  "Compiled systems can use `Set` and `Map`.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/collections.test.ts, tests/system-heap.test.ts hold it." },
  "Compiled systems can use arrays, objects and strings.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/system-heap.test.ts, tests/early-return.test.ts hold it." },
  "Compiled TypeScript now has objects used as tables.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/tables.test.ts, tests/lib.test.ts hold it." },
  "Compiled TypeScript now has tuples, destructuring and typed arrays as values.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/tuples.test.ts, tests/bufs.test.ts hold it." },
  "Compiled TypeScript now handles `undefined` and `null`.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/nil.test.ts holds it." },
  "Compiled TypeScript now has union types.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/unions.test.ts holds it." },
  "Compiled TypeScript now has `unknown`.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/unknowns.test.ts holds it." },
  "A canvas texture can have mipmaps.":
    { notCertifiable: "How sharp a texture is drawn is a look, not a game act. sdk/tests/canvas-texture.test.ts holds the mip chain and that it is rebuilt at an update." },
  "A texture made from pixels can have mipmaps.":
    { notCertifiable: "How sharp a texture is drawn is a look, not a game act. sdk/tests/texture-pixels-mipmaps.test.ts holds the mip chain." },
  "Full-resolution layers keep signs and lettering in a 3D scene sharp.":
    { notCertifiable: "How sharp a layer is drawn is a look, not a game act. The oracle-full-resolution-layer scene of the render verification draws one, and pipeline/tests/runtime-config.test.ts holds the setting." },
  "Highlight Compression":
    { notCertifiable: "How a bright sky rolls off is a look, not a game act. The oracle-highlight-compression-reinhard scene of the render verification draws the mix, and sdk/tests/volumeBlending.test.ts holds the setting." },
  "The editor's taskbar button flashes when an install is waiting for you.":
    { notCertifiable: "The editor asking for attention is an editor workflow, not a game act. desktop/tests/attention.test.ts and desktop/tests/update-toast.test.ts hold it." },
  "A torch that flickers can be baked.":
    { notCertifiable: "How a baked light falls is a look and baking is authoring, not a game act. sdk/tests/lightmap-bake.test.ts and sdk/tests/lightmap-light-mobility.test.ts hold what a bake writes and how a Stationary light is followed." },
  "More everyday TypeScript compiles.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/forms.test.ts, tests/lib.test.ts, tests/lists.test.ts hold it." },
  "Compiled TypeScript can now use objects that stay in JavaScript.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/hosts.test.ts holds it." },
  "A WebAssembly build may call all of `Math`.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/build.test.ts holds it." },
  "Compiled functions may call `toUpperCase` and `toLowerCase`.":
    { notCertifiable: "Whether code runs compiled or interpreted is how the engine runs a game, not a game act: the same game plays either way, and what the compiler cannot take stays interpreted. The compiler core's tests/case.test.ts, tests/module.test.ts hold it." },
  "Players can build one base together, and the server decides what stands.":
    { notCertifiable: "No golden project lets players build. sdk/tests/build-authority-wasm.test.ts holds what the server grants and refuses, two players after one spot, a wall aimed at a base that has moved since, and a base brought back after a restart, over a real engine; sdk/tests/build-index.test.ts holds the grid." },
  "Conveyor belts and queues of tens of thousands of items.":
    { notCertifiable: "No golden project has a belt or a queue. sdk/tests/path-traffic-wasm.test.ts and tests/traffic/test_path_traffic.cpp hold where each item is and what lets the ones behind move up, and tools/tests/path-traffic.e2e.mjs holds the drawn picture on WebGL2 and WebGPU against the same items placed by hand." },
  "When the graphics process ends, `main-errors.log` says how much work the editor and the game had given it.":
    { notCertifiable: "A diagnostic written when the graphics process ends, not a game act. The editor's submission watch and graphics loss tests hold what is logged and when; sdk/tests/submission-peaks.test.ts and tests/renderer/test_device_loss.cpp hold the figures." },
};

/** Numeric compare of two `x.y.z` strings. */
function versionAtLeast(v, floor) {
  const a = v.split('.').map(Number);
  const b = floor.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/**
 * The shipped features the CHANGELOG names at or after the floor — the ground
 * {@link SHIPPED} is answerable against. Headlines only: a bullet leads with a
 * bolded sentence, and the prose under it is the same claim at length.
 */
export function shippedGround() {
  const text = readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const out = [];
  let version = null;
  let inAdded = false;
  let bullet = null;
  const flush = () => {
    if (bullet === null) return;
    const head = /^-\s+\*\*(.+?)\*\*/s.exec(bullet.replace(/\n/g, ' '));
    if (head) out.push({ version, headline: head[1].replace(/\s+/g, ' ').trim() });
    bullet = null;
  };
  for (const line of text.split('\n')) {
    const release = /^## \[(\d+\.\d+\.\d+)\]/.exec(line);
    if (release) { flush(); version = release[1]; inAdded = false; continue; }
    if (/^## /.test(line)) { flush(); version = null; inAdded = false; continue; }
    if (/^### /.test(line)) { flush(); inAdded = /^### Added/.test(line); continue; }
    if (!inAdded || version === null || !versionAtLeast(version, CENSUS_FLOOR)) continue;
    if (/^- /.test(line)) { flush(); bullet = line; } else if (bullet !== null) { bullet += `\n${line}`; }
  }
  flush();
  return out;
}

/**
 * What the suite claims to cover. A capability here with no project behind it
 * is a hole in the release argument, so the gate fails on one that is not in
 * {@link KNOWN_GAPS}.
 */
export const CAPABILITIES = [
  'physics', 'input', 'animation', 'third-person',
  'ecs', 'particles', 'audio',
  'ui-layout', 'text', 'localization',
  'spine', 'material', 'asset-lifecycle',
  'model-import', 'model-animation', 'model-skinning',
  'physics-3d', 'mesh-shadow', 'environment', 'level-of-detail', 'world-streaming',
  'lightmap', 'light-probe', 'reflection-probe', 'decal', 'occlusion-culling',
  'lighting-2d',
  'sprite-sorting', 'sprite-mask', 'ui-widgets', 'velocity-motion',
  'ssao', 'navigation-3d', 'root-motion', 'animation-events', 'shader-readiness',
  'postprocess-color',
  'animation-layers', 'animation-ik', 'morph-target',
  'animation-blend', 'animation-blend-2d', 'animation-retarget',
  'tilemap', 'tile-collision',
  'touch', 'safe-area', 'pause-resume',
  'texture-atlas',
  'single-file', 'startup-size', 'minigame-vendor', 'sprite-draw-mode',
  'hot-update', 'rollback', 'subpackage',
  'networking',
  'persistence', 'save-versioning',
  'script-graph', 'authored-sound',
  // What a game needs and no sample carried end to end. Each holds a gap below
  // until the phase covering it lands, so the gate prints how much of a game the
  // corpus still cannot certify. See docs/REARCH_CELESTIAL_HEIGHTS.md.
  'navigation', 'behavior-tree', 'scene-transition', 'y-sort',
  'settings', 'controller', 'achievements', 'ui-inventory',
];

/**
 * What EXERCISING a capability looks like, as a pattern a project's sources or
 * scene data must match. Without one, `certifies` is a word nothing reads:
 * space-shooter certified `audio` with no sound in it and coverage passed.
 * `null` = the claim is about the PACKAGE, so no source could show it.
 */
export const EVIDENCE = {
  physics: /\b(RigidBody2D|BoxCollider2D|CircleCollider2D|CapsuleCollider2D|physics2dPlugin|CharacterController2D)\b/,
  input: /\b(Input|defineInputMap|isKeyDown|InputState|PlatformerController2D)\b/,
  animation: /\b(SpriteAnimator|Animator|spriteAnim|Flipbook|TimelinePlayer|AnimClip)\b/,
  ecs: /\b(defineComponent|defineSystem)\b/,
  // The component that RUNS one. A `.esgraph` on disk that no scene
  // attaches is a picture of gameplay, not gameplay.
  'script-graph': /\bScriptGraphAgent\b/,
  'third-person': /\b(ThirdPersonController|ThirdPersonCamera)\b/,
  particles: /\bParticleEmitter\b/,
  'lighting-2d': /\b(Light2D|ShadowCaster2D)\b/,
  // A scene that STATES its draw order: the field, or the group that takes a
  // subtree's place in it. The optional quote matches a field set in a SCENE
  // (`"order": 0`) as well as one set in code.
  'sprite-sorting': /\border"?:\s*\d|\bSortingGroup\b/,
  'sprite-mask': /\bSpriteMask\b/,
  // The composite controls, as opposed to the boxes they are laid out in: a
  // scene that carries one has taken the editor's Create → UI path.
  'ui-widgets': /\b(UIToggle|UISlider|UIDropdown|UIDialog|UIScroll|VirtualJoystick|VirtualButton)\b/,
  // Motion with no physics body behind it. `\b` keeps `linearVelocity` out —
  // a body's own speed is physics, and this is the component that moves a
  // transform without one.
  'velocity-motion': /\bVelocity\b/,
  // Components OR the resource: audio-demo takes Res(Audio) and never inserts a
  // component, and a pattern that only knew the components read it as unused.
  audio: /\b(AudioSource|AudioListener|AudioAPI|audioPlugin)\b|Res\(Audio\)/,
  'ui-layout': /\b(UINode|Canvas|spawnUIEntity|FlexContainer)\b/,
  text: /\bText\b/,
  localization: /\b(Localization|i18nKey|setLocale)\b/,
  spine: /\bSpine(Animation)?\b/,
  material: /\b(Material|material)\b/,
  // The products, not the source: a .gltf in the project proves an import ran,
  // and a scene referencing an .esmesh proves the products are what it draws.
  'model-import': /\.esmesh\b/,
  // The clip the import wrote, referenced by the prefab the scene places.
  'model-animation': /\.estimeline\b/,
  'model-skinning': /\bMeshSkin\b/,
  // The COMPONENT, not the mesh: a `.esmesh` carrying shapes nothing is blended
  // towards is geometry with an unused section, and that is what an import of a
  // model whose targets nobody authored produces.
  'morph-target': /\bMeshMorph\b/,
  // A motion that MIXES rather than picks. The kind, not the word "blend": a
  // state named "Blend" proves nothing, and the kind is what the runtime reads.
  'animation-blend': /"kind"\s*:\s*"blend[12]d"/,
  'animation-blend-2d': /"kind"\s*:\s*"blend2d"/,
  // A RIG that needs translating, not a controller naming its own source: every
  // controller may carry the avatar its clips came from, so matching that alone
  // certifies a project retargeting nothing. `[^}]*` stays inside one component.
  'animation-retarget': /"controller"\s*:\s*"[^"]+\.esanimator"[^}]*"avatar"\s*:\s*"[^"]+\.esavatar"/,
  'physics-3d': /\b(RigidBody3D|CharacterController3D|BoxCollider3D|MeshCollider3D)\b/,
  'mesh-shadow': /\bmeshShadows\b/,
  'level-of-detail': /\bLODGroup\b/,
  // The declarations, not the streamer: a project EXERCISES residency by saying
  // its world is cut and by carrying something that asks for places.
  'world-streaming': /\b(StreamedWorld|WorldStreamingSource)\b/,
  environment: /\.esenv\b/,
  // The component that names a patch, not the atlas file beside the scene: a
  // scene carrying one draws light a bake wrote, so a bake that stops writing
  // changes the picture the suite compares.
  lightmap: /\bMeshLightmap\b/,
  'reflection-probe': /\bReflectionProbe\b/,
  // The projector a scene places; the cut geometry beside it is what it wrote.
  decal: /\bDecalProjector\b/,
  // The component, not the word: 2D light occluders share the name's tail.
  'occlusion-culling': /"type":\s*"Occluder"/,
  // The flag authored data raises, not the component: playOnAwake was the only door before.
  'authored-sound': /"type":\s*"AudioSource"[^}]*"playing"/,
  // The volume, which is where a MOVING thing takes its indirect light from —
  // the half of a bake no atlas can hold.
  'light-probe': /\bLightProbeVolume\b/,
  // The post effect a scene turns on, not the pass that implements it.
  ssao: /"type":\s*"ssao"/,
  'postprocess-color': /"colors"\s*:\s*\{\s*"u[A-Za-z0-9_]+"\s*:/,
  'navigation-3d': /\b(NavVolume|NavLink|NavAgent3D)\b/,
  'root-motion': /\brootMotion\b/,
  // The MASK, not the layer list: a controller can carry an empty `layers` and
  // claim the stack, and what a stack is for is one machine reaching part of the
  // rig while another reaches the rest.
  'animation-layers': /"mask":\s*\{\s*"paths"/,
  // The constraint a controller declares, not the solver behind it.
  'animation-ik': /"kind":\s*"(two-bone|look-at)"/,
  // The authored track, not any key called events: the runtime always read them,
  // and what shipped is a format and an editor that can write them.
  'animation-events': /"type":\s*"customEvent"/,
  // Nothing in a project's text can show it: the claim is that the first visible
  // frame pays no compile, which only a run can settle. See NEEDS_RUN.
  'shader-readiness': null,
  'asset-lifecycle': /\b(Assets|loadGroup|releaseGroup|preload)\b/,
  tilemap: /\bTilemap(Layer)?\b/,
  'tile-collision': /\b(collision|Collider|tileCollision)\b/,
  touch: /\b(touches|touchesStarted|touchAvailable|GestureDetector)\b/,
  'safe-area': /\bSafeArea\b/,
  'pause-resume': /\b(setPaused|Time|scale|onSuspend)\b/,
  // The atlas directory is the evidence, and the `atlas` run block above already
  // reads it — a text pattern would only find the word.
  'texture-atlas': null,
  'single-file': null,
  'startup-size': null,
  // A package's, not a source's: the claim is that a second vendor's package
  // boots, which only the launched package can show.
  'minigame-vendor': null,
  // Where the engine binary SITS in the package, which no source mentions: the
  // `subpackage` block on input-actions is the claim, and the pair of launches
  // it drives (mounted, then refused) is what backs it.
  subpackage: null,
  'sprite-draw-mode': /\bdrawMode\b/,
  'hot-update': /\b(checkForUpdate|applyUpdate)\b/,
  rollback: /\b(applyUpdate|rollback)\b/,
  networking: /\b(Net|Replicated|NetId)\b/,
  persistence: /\b(SaveManager|Storage|SaveEnvelope)\b/,
  'save-versioning': /\b(SaveMigration|migrations)\b/,
  navigation: /\b(Nav|NavAgent|NavGrid|setNavDestination)\b/,
  'behavior-tree': /\b(BehaviorTreeAgent|behaviortree)\b|\.esbt\b/,
  'scene-transition': /\b(transitionTo|switchTo|SceneManager)\b/,
  'y-sort': /\bySortLayers\b/,
  settings: /\b(Storage|settings)\b/,
  controller: /\b(GamepadButton|GpButton|Stick|isGamepadConnected)\b/,
  achievements: /\bAchievements\b/,
  'ui-inventory': /\b(ListView|createListView|ArrayDataSource)\b/,
};

/**
 * Capabilities the corpus does NOT cover yet, each with the reason. Declared so
 * the hole is visible in the gate's output instead of being mistaken for
 * coverage — the same bargain check-project-settings strikes.
 */
export const KNOWN_GAPS = {
  'postprocess-color': 'Volume RGBA blending has SDK regression coverage in volumeBlending.test.ts, but no golden project yet verifies named color overrides through packaged pixels. Neon Ascension authors the parameters and remains an uncertified example.',
};

/**
 * The corpus. `certifies` is the claim, `targets` the packages that must build
 * AND launch, `tier` the cheapest run that pays for it. Existing examples on
 * purpose — a parallel suite would be a second set of games to keep alive.
 *
 * `parity` overrides {@link DEFAULT_PARITY} for a game whose opening seconds
 * move too much to compare that tightly; `parityGap` opts out with a reason.
 * `interact` is the input a package must visibly answer; `interactGap` opts out.
 * A pointer target is a FRACTION of the surface and therefore tied to the layout
 * it was aimed at: when one moves, the check fails loudly and names both frames.
 */
export const GOLDEN = [
  {
    id: 'mobile-controls',
    certifies: ['input', 'ui-layout', 'ui-widgets', 'text'],
    targets: ['web', 'wechat', 'douyin'],
    tier: 'pr',
    interact: { keys: ['KeyD'], frames: 50 },
    // Held off-centre from its initial press: a fixed stick drives the player.
    interactByTarget: {
      wechat: { touches: [{ from: 4, to: 45, x: 0.14, y: 0.84 }], frames: 50 },
      douyin: { touches: [{ from: 4, to: 45, x: 0.14, y: 0.84 }], frames: 50 },
    },
  },
  {
    id: 'platformer',
    certifies: ['physics', 'input'],
    targets: ['web', 'desktop', 'android'],
    tier: 'pr',
    interact: { keys: ['ArrowRight'], frames: 40 },
    // A KTX2 that is not whole 4x4 blocks, on purpose, so ktx2_decode.cpp falls back
    // to RGBA32. What LOADS it is the native boot smoke (it packages every asset);
    // check-golden only holds the file to its odd size.
    oddSizedKtx2: 'assets/textures/block-guard.ktx2',
    // Two textured platforms and the sky behind them. Measured over three runs
    // and stable to the byte; the falling player is NOT, which is why it is not
    // here. A frame that lost its textures still spreads, and still fails these.
    // Every desktop OS must read the same values: the swapchain's sRGB-ness is
    // the engine's decision, not the driver's, and these are what says so.
    desktopPixels: [
      { x: 0.30, y: 0.35, rgb: [121, 76, 32], tol: 12 },
      { x: 0.70, y: 0.20, rgb: [121, 76, 32], tol: 12 },
      { x: 0.10, y: 0.10, rgb: [208, 244, 247], tol: 12 },
    ],
  },
  {
    id: 'space-shooter',
    // Its hull bar is a sprite cut by another sprite, drawn at an order it states
    // rather than at the one its position would give it — so the draw order and the
    // mask are both something a packaged game here actually does.
    certifies: ['ecs', 'texture-atlas', 'sprite-sorting', 'sprite-mask', 'velocity-motion', 'sprite-draw-mode'],
    // WeChat too: its package drew every packed sprite as the whole page and every
    // mask as absent while the web one was right, and no target here could see it.
    targets: ['web', 'wechat', 'desktop', 'android'],
    // Parity averages the frame, and a ship drawn as its whole atlas page or a
    // bar whose mask was ignored is one percent of it: a WeChat package did both
    // at 0.014, inside the limit. These read the two things themselves.
    packagePixels: [
      { what: 'the ship samples its own frame of the atlas', x: 0.5, y: 0.885, rgb: [66, 177, 243], tol: 30 },
      { what: 'the hull bar shows its fill through the mask', x: 0.40, y: 0.9625, rgb: [95, 239, 145], tol: 30 },
    ],
    tier: 'pr',
    interact: { keys: ['ArrowLeft'], frames: 40 },
    // Its small sprites live in a `<name>.atlas/` folder, so the cook packs them
    // into one page and the package samples frames the editor never sees. The
    // count is the claim: packing that quietly stops still passes parity.
    // The ship's picture has a clear margin on its left and below, and its pivot
    // stands where the ship's centre is, so it plays as before: the cook cuts
    // that margin away, and the package must put the cut ship back where the
    // editor draws it whole - parity and the ship's pixel above read that. The
    // hearts are UI images, which are packed whole.
    atlas: { packed: 7, trimmed: 1 },
  },
  {
    id: 'model-import',
    certifies: ['model-import', 'model-animation', 'morph-target'],
    // Desktop too: these claims are about the ENGINE, and the native runtime is
    // a second one. Certified only on web, an import that reaches no native
    // frame reads as covered right up until a device says otherwise.
    targets: ['web', 'desktop'],
    tier: 'pr',
    // Nothing in it responds to input: the scene is a placed model, and the
    // chain it certifies is the import's — products, refs, prefab, package.
    interactGap: 'a placed model has nothing to drive; the import chain is what this certifies',
    // Both colours of the model's own texture: an import that lost the texture, or
    // the model, leaves the clear colour here.
    packagePixels: [
      { what: 'the model draws its texture', x: 0.19, y: 0.385, rgb: [212, 156, 75], tol: 24 },
      { what: 'and the texture\'s second colour', x: 0.40, y: 0.385, rgb: [58, 46, 40], tol: 24 },
    ],
  },
  {
    id: 'lighting-3d',
    certifies: ['model-skinning', 'mesh-shadow', 'environment'],
    // The shadow pass is the engine's, not the web build's, and it broke on the
    // native runtime while this claim was green: see launchTimeoutMs below for
    // what a map costs where there is no GPU, on either gate.
    targets: ['web', 'desktop'],
    tier: 'pr',
    // What a pixel scene proved and no packaged game carried: the model is skinned
    // by its import's own products, the sun casts it onto the panel behind it, and
    // the baked environment is what its metal reflects.
    interactGap: 'a lighting showcase has nothing to drive; what it certifies is what reaches the frame',
    // The only pr-tier project with a shadow pass, and a runner with no GPU
    // rasterises that 1024² map in software: its frames cost about a second each,
    // so the settle window has to be minutes rather than the 2D default.
    launchTimeoutMs: 180_000,
    // The pose is HELD rather than played, so a point means one thing rather than
    // one moment. Measured on the package; each was checked by breaking the
    // feature it is about and watching it, and only it, go.
    packagePixels: [
      // Only the joints put the mesh here — with the skin gone it draws nowhere.
      { what: 'the skin places the mesh', x: 0.245, y: 0.31, rgb: [255, 255, 255], tol: 22 },
      { what: 'the mesh casts onto the panel', x: 0.515, y: 0.55, rgb: [64, 61, 61], tol: 22 },
      // Panel the sun still reaches, lit by the sun AND the environment: it is
      // this bright only because both are in the package.
      { what: 'sun and environment light the panel', x: 0.8, y: 0.5, rgb: [206, 195, 181], tol: 14 },
    ],
  },
  {
    id: 'lighting-2d',
    certifies: ['lighting-2d'],
    // The shadow is a pass of the engine's, not of the web build's: it renders a mask
    // and samples it back, and the two backends store the rows of a target the other
    // way up. A packaged game on the desktop runtime is the second backend.
    targets: ['web', 'desktop'],
    tier: 'pr',
    interactGap: 'the torch follows a pointer the runner does not have; what it certifies is that the pass survives the package',
    // The launcher moves no pointer, so the torch rests where the scene puts it.
    // Two cells one distance from it, past a block and in the open, differ only by
    // the shadow pass — whether it survives a package, not what a shadow looks like.
    packagePixels: [
      { what: 'the torch lights the floor', x: 0.55, y: 0.42, rgb: [172, 165, 147], tol: 30 },
      { what: 'the open side is lit at that distance', x: 0.65, y: 0.42, rgb: [63, 61, 56], tol: 24 },
      { what: 'the block shadows its far side', x: 0.35, y: 0.42, rgb: [13, 14, 14], tol: 24 },
    ],
  },
  {
    id: 'physics-3d',
    // Also the only scene that ships its lighting baked: an atlas its surfaces
    // read and a volume its thirteen moving bodies take their indirect light
    // from. Both halves of a bake are in the picture the suite compares.
    certifies: ['physics-3d', 'lightmap', 'light-probe', 'reflection-probe', 'decal'],
    targets: ['web', 'desktop'],
    tier: 'nightly',
    // The character walks on the key it declares, and the debug overlay it draws
    // moves with it — the whole picture is the solver's, so a package that lost
    // the 3D world draws an empty room rather than a still one.
    interact: { keys: ['KeyW'], frames: 40 },
  },
  {
    id: 'character-rig',
    certifies: ['animation-ik', 'animation-retarget', 'animation-blend-2d'],
    // Two CC0 packs by different artists: the hero's Rigify skeleton carries the
    // clips, the knight's own naming carries none. What the avatar translates is
    // a difference two people actually made, not one invented for a fixture.
    targets: ['web'],
    tier: 'pr',
    // All three at once: W walks the blend plane's speed axis, C its stance axis,
    // Space bends the arm onto a target no clip reaches for.
    interact: { keys: ['KeyW', 'KeyC', 'Space'], frames: 90 },
    // Measured on a runner of its own: 26 of 30 settle frames inside the 30 s
    // default. Beside two other launches it had been getting three times that.
    launchTimeoutMs: 180_000,
    // The hero left of centre only through its instance's override, the knight
    // upright only through the retarget: without it the hero's clips lay the
    // knight on its back, helmet and boots nowhere near these points.
    packagePixels: [
      { what: 'the hero stands where its override puts it', x: 0.372, y: 0.406, rgb: [166, 81, 17], tol: 28 },
      { what: 'the knight\'s helmet is at the top of it', x: 0.610, y: 0.228, rgb: [123, 129, 123], tol: 24 },
      { what: 'its armour at the side', x: 0.659, y: 0.571, rgb: [59, 61, 59], tol: 24 },
      { what: 'its boots on the ground', x: 0.573, y: 0.758, rgb: [61, 64, 61], tol: 24 },
    ],
  },
  {
    id: 'third-person-3d',
    certifies: ['third-person', 'level-of-detail', 'ssao', 'navigation-3d', 'occlusion-culling',
                'root-motion', 'animation-events', 'world-streaming', 'shader-readiness',
                'animation-layers', 'animation-blend'],
    // A packaged frame looks the same whether first sight of the outpost cost a
    // compile or not; the run is what reads the counter on both sides of the
    // boundary. Scheduled by `a-streamed-place-is-ready-before-it-is-seen`.
    runBy: 'node tools/verify-third-person.mjs',
    targets: ['web'],
    tier: 'pr',
    // The character walks on the key it declares. What it DOES on the way is
    // verify-third-person's, over this same package: a frame that differs says
    // something moved, not that the world allowed it.
    interact: { keys: ['KeyW'], frames: 60 },
    // Measured, not guessed: 22 of 30 settle frames inside the 2D default's 30 s,
    // on a frame that came back LIVE with no errors — an arena of LOD'd rocks costs
    // about 1.4 s each on a software rasteriser. lighting-3d's shadow pass got here first.
    launchTimeoutMs: 180_000,
  },
  {
    id: 'world-streaming-3d',
    certifies: ['world-streaming'],
    targets: ['web'],
    tier: 'pr',
    // Walking is what makes a place exist here, so the frame after 60 frames of
    // it differs by more than a character moving — a cell came in.
    interact: { keys: ['KeyD'], frames: 60 },
    // Comparable now that the editor cuts this world the way the package does —
    // but not the claim: the frame moved only 0.0073 → 0.0008 when Play stopped
    // loading it whole. verify-world-residency.mjs asks both for their residency.
  },
  {
    id: 'ui-controls',
    certifies: ['ui-layout', 'text', 'ui-widgets'],
    targets: ['web', 'wechat', 'desktop'],
    tier: 'pr',
    // Opens the modal — a whole-panel change, so the response is unmistakable.
    interact: { pointer: { x: 0.67, y: 0.585 }, frames: 40 },
    interactByTarget: { wechat: { touches: [{ from: 4, to: 8, x: 0.67, y: 0.585 }], frames: 40 } },
  },
  {
    id: 'tilemap-demo',
    certifies: ['tilemap', 'tile-collision'],
    targets: ['web', 'desktop', 'android'],
    tier: 'pr',
    // Measured: the scene's own patrolling enemy moves as much as the player
    // does (drift 0.041 against a driven 0.100), so a pixel A/B cannot say the
    // key caused it. The keyboard is covered by platformer and input-actions.
    interactGap: 'an autonomous enemy moves as much as the input does; the A/B cannot attribute it',
    // Away from the patrol: the ground and the water are layers of their own.
    packagePixels: [
      { what: 'the ground layer draws', x: 0.84, y: 0.93, rgb: [198, 124, 89], tol: 24 },
      { what: 'the water layer draws', x: 0.43, y: 0.83, rgb: [54, 192, 245], tol: 24 },
    ],
  },
  {
    id: 'spine-demo',
    certifies: ['spine'],
    targets: ['web', 'desktop', 'android', 'ios'],
    tier: 'nightly',
    interactGap: 'a showcase that cycles its own animations; nothing to press',
  },
  {
    id: 'script-graph-demo',
    certifies: ['script-graph'],
    targets: ['web', 'desktop'],
    tier: 'nightly',
    interactGap: 'both squares are graph-driven on a clock; the INPUT path is dodge-graph\'s',
  },
  {
    id: 'dodge-graph',
    // A game, not a demonstration: it reads the keyboard, scores, ends and
    // restarts, and every one of those is a graph. The capability is the same
    // one script-graph-demo carries; what this adds is that it is playable.
    certifies: ['script-graph'],
    targets: ['web', 'desktop'],
    tier: 'nightly',
    interact: { keys: ['ArrowRight'], frames: 40 },
  },
  {
    id: 'save-load',
    certifies: ['persistence', 'save-versioning'],
    targets: ['web', 'desktop'],
    tier: 'nightly',
    interactGap: 'pointer-driven; no stable slot target pinned yet',
  },
  {
    id: 'hot-update-demo',
    certifies: ['hot-update', 'rollback', 'asset-lifecycle'],
    targets: ['web', 'android'],
    tier: 'nightly',
    interactGap: 'swaps an asset on a timer; no input path',
    // Packaging cannot see either claim: one needs a second build served as a
    // CDN, the other a manifest that lies about its bytes. check-golden refuses
    // a runBy that no release criterion schedules.
    runBy: 'pnpm run verify:hotupdate',
  },
  {
    id: 'multiplayer-arena',
    certifies: ['networking'],
    targets: ['web', 'desktop'],
    tier: 'nightly',
    interactGap: 'needs a listen server up before input means anything',
    // A packaged frame cannot tell a live session from a dead one, so a run
    // settles this instead: check-arena-server serves the project headless over
    // a real socket and drives two clients through it, under the built-engine gates.
    runBy: 'node tools/run-gates.mjs --scope local --where local',
  },
  {
    id: 'video-puzzle',
    // `startup-size` was a declared gap while the runtime floor (2.8MB) exceeded
    // the 2MB cap; this packages at 1.56MB — the biggest playable in the corpus,
    // not the smallest thing that would pass.
    certifies: ['single-file', 'startup-size'],
    targets: ['playable', 'web'],
    tier: 'nightly',
    // Measured: this package scores 0.0763 against ITSELF — it shuffles the tiles
    // per run and the video is at a different timestamp each time. Nothing the
    // comparison says about it would be about the packaging.
    parityGap: 'shuffles per run and plays video; two runs of one build do not match either',
    interactGap: 'pointer-driven; no stable tile target pinned yet',
  },
  {
    id: 'celestial-heights',
    certifies: [
      'tilemap', 'tile-collision', 'navigation', 'behavior-tree',
      'scene-transition', 'y-sort', 'localization', 'ui-layout', 'text',
      'persistence', 'ui-inventory', 'achievements', 'touch', 'controller',
      'pause-resume', 'safe-area', 'particles',
    ],
    targets: ['web', 'desktop'],
    // Nightly, not pr: a project earns the release gate by having run, and this
    // one has not run anywhere yet. It is also the biggest thing in the corpus.
    tier: 'nightly',
    // Its player runs from frame one and the two sides settle on different clocks
    // (the editor's realm is a throttled OOPIF), so the frames are a moment apart:
    // measured 0.0015 to 0.0756, against 0.3623 for a different game.
    parity: 0.12,
    // The thumb drags the on-screen stick a touch device gets. Stricter than
    // the default because this game moves on its own: a thumb on the stick
    // measures 0.65, a thumb on empty background 0.40.
    interact: {
      keys: ['KeyD'],
      frames: 60,
      responds: 0.55,
      touches: [{ from: 4, to: 58, x: 0.13, y: 0.78, toX: 0.30, toY: 0.78 }],
      // Left stick east. The map binds it beside WASD, and nothing but a run
      // that holds a pad proves the binding is more than a line of code.
      pad: [{ from: 2, to: 58, axes: { 0: 1 } }],
    },
    // Backgrounded, the world stops; brought back, it carries on. Read as where
    // Lyra got to, because a frame comparison saturates the moment her sprite
    // stops overlapping itself and cannot tell 30 frames from 60.
    suspend: { entity: 'Lyra_Player', keys: ['KeyD'], frames: 80, hideFrom: 20, hideTo: 50, moves: 60 },
    // The HUD has to come out from UNDER a notch, on the axis it came from. The
    // two edges carry different insets on purpose, so the run also says the move
    // scales with the inset instead of being one hardcoded nudge.
    safeArea: { entity: 'HUD', reference: 'Canvas', top: 44, left: 88, moves: 40 },
  },
  {
    id: 'input-actions',
    certifies: ['input', 'minigame-vendor', 'subpackage'],
    // Two vendors from one project: the export is a profile over one family, and
    // only a second vendor's real boot shows what the family got wrong. They take
    // the same engine build, so the second costs no extra wasm build.
    targets: ['web', 'desktop', 'wechat', 'douyin'],
    tier: 'release',
    interact: { keys: ['KeyD'], frames: 40 },
    // Its engine binary rides a 分包 — the only way under the 4MB main-package
    // limit. Naming it here lets the host REFUSE it too: on a bad network the
    // game cannot start, and all it can still do is say which package failed.
    subpackage: { name: 'engine' },
    // A first screen is a question about a NETWORK: on this machine the whole
    // boot beats the splash's fade. `maxStillMs` is the longest the bar may
    // stand still — 8s leaves room for the bundle's own download.
    firstScreen: { link: 'slow-4g', maxMs: 300, maxStillMs: 8000 },
  },
  {
    id: 'sprite-animation',
    certifies: ['animation'],
    targets: ['web', 'desktop'],
    tier: 'release',
    // The player's clip switches Idle→Move on the same key that moves it, so a
    // driven frame differs because the animation changed as much as the position.
    // P separately pauses plain-clip bystanders while the player's FSM keeps running.
    interact: { keys: ['ArrowRight', 'KeyP'], frames: 40 },
  },
  {
    id: 'effects-gallery',
    certifies: ['material'],
    targets: ['web', 'desktop'],
    tier: 'release',
    interactGap: 'a gallery of material templates with nothing to press — the conveyor scrolls itself from the shader clock',
  },
  {
    id: 'audio-demo',
    certifies: ['audio', 'authored-sound', 'settings'],
    targets: ['web', 'desktop'],
    tier: 'release',
    interactGap: 'a pad plays a sound and draws nothing of its own — the audio block below is the run that reads the result',
    // What certifies audio, since pixels cannot — the toggle redraws itself either
    // way. Click for a SUSTAINED source (a one-shot ends before the capture), then
    // read the bar the visualizer writes from an analyser bin.
    audio: { toggle: { x: 0.5, y: 0.41 }, bar: 'Bar0', floor: 6, frames: 60 },
    authoredAudio: { unlock: { x: 0.02, y: 0.02 }, bars: Array.from({ length: 16 }, (_, i) => `Bar${i}`), floor: 6, frames: 60 },
    settings: { control: { x: 0.275, y: 0.513333 }, unlock: { x: 0.02, y: 0.02 }, label: 'MasterLabel',
      expected: ['Master  66%', 'Master  33%', 'Master  0%'], bars: Array.from({ length: 16 }, (_, i) => `Bar${i}`), floor: 6, w: 800, h: 600, frames: 60 },
  },
];

/**
 * Projects as they were RELEASED — what a golden project cannot ask, since every
 * example is re-saved by whoever last touched it. Git history rather than
 * fixtures: an invented "old project" is only old in imitated ways. The risk is
 * component data; the envelope has not changed since v0.20.0.
 */
export const LEGACY = [
  { tag: 'v0.20.0', id: 'platformer', tier: 'pr' },
  { tag: 'v0.30.0', id: 'platformer', tier: 'nightly' },
  { tag: 'v0.30.0', id: 'ui-controls', tier: 'nightly' },
  { tag: 'v0.40.0', id: 'tilemap-demo', tier: 'nightly' },
  { tag: 'v0.46.0', id: 'space-shooter', tier: 'release' },
];

/** Released projects a tier must still be able to open. */
export function legacyAtTier(tier) {
  const want = TIERS.indexOf(tier);
  if (want < 0) throw new Error(`unknown tier "${tier}" (have: ${TIERS.join(', ')})`);
  return LEGACY.filter((l) => TIERS.indexOf(l.tier) <= want);
}

const rank = (tier) => TIERS.indexOf(tier);

/** Golden projects that run at `tier` — cheaper tiers included (they are cumulative). */
export function atTier(tier) {
  const want = rank(tier);
  if (want < 0) throw new Error(`unknown tier "${tier}" (have: ${TIERS.join(', ')})`);
  return GOLDEN.filter((g) => rank(g.tier) <= want);
}

/**
 * `projects` in `n` shares balanced by what each asks of a launch — the targets
 * in `owned`, times what gets driven at them — rather than by count:
 * celestial-heights alone is a third. A project stays whole, and each lands in
 * exactly one share, so a shard left out is a project nobody launched.
 */
export function sharesOf(projects, n, owned) {
  const weight = (g) => g.targets.filter((t) => owned.has(t)).length
    * (1 + [interactFor(g), audioFor(g), g.authoredAudio, safeAreaFor(g), atlasFor(g)].filter(Boolean).length
      + (g.settings ? g.settings.expected.length + 1 : 0) + (suspendFor(g) ? 3 : 0));
  const bins = Array.from({ length: n }, () => ({ projects: [], load: 0 }));
  for (const g of [...projects].sort((a, b) => weight(b) - weight(a))) {
    const bin = bins.reduce((least, b) => (b.load < least.load ? b : least));
    bin.projects.push(g);
    bin.load += weight(g);
  }
  return bins.map((b) => b.projects);
}

/** Every (project, target) pair a tier must package and launch. */
export function matrixAtTier(tier) {
  return atTier(tier).flatMap((g) => g.targets.map((target) => ({ id: g.id, target })));
}

/** Capabilities claimed by no project and not declared as a gap. */
export function uncoveredCapabilities() {
  const covered = new Set(GOLDEN.flatMap((g) => g.certifies));
  return CAPABILITIES.filter((c) => !covered.has(c) && !(c in KNOWN_GAPS));
}

/** Examples that exist on disk but are not part of the certification corpus. */
export function nonGoldenExamples() {
  if (!existsSync(EXAMPLES)) return [];
  const golden = new Set(GOLDEN.map((g) => g.id));
  return readdirSync(EXAMPLES, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(EXAMPLES, e.name, 'project.esproject')))
    .map((e) => e.name)
    .filter((n) => !golden.has(n))
    .sort();
}

/** The parity tolerance in force for a project, or null when it opted out. */
export function parityFor(g) {
  if (g.parityGap) return null;
  return typeof g.parity === 'number' ? g.parity : DEFAULT_PARITY;
}

/** The input a project's package must answer, or null when it opted out. */
/** The audio claim, or null. See the `audio` block on audio-demo. */
export function audioFor(g) {
  return g.audio ?? null;
}

/** The start-screen claim, or null. See input-actions. */
export function firstScreenFor(g) {
  return g.firstScreen ?? null;
}

/** The 分包 a mini-game package rides, or null. See input-actions. */
export function subpackageFor(g) {
  return g.subpackage ?? null;
}

export function interactFor(g, target) {
  const gesture = g.interactByTarget?.[target] ?? g.interact;
  if (g.interactGap || !gesture) return null;
  return {
    keys: gesture.keys ?? [],
    pointer: gesture.pointer ?? null,
    touches: gesture.touches ?? null,
    pad: gesture.pad ?? null,
    frames: gesture.frames ?? 40,
    responds: gesture.responds ?? DEFAULT_RESPONDS,
  };
}

/**
 * What a project asks of a run that goes to the background and comes back, or
 * null when it makes no claim. `entity` is read three times — never hidden,
 * hidden and left there, hidden and brought back — and how far it got has to
 * order itself the same way.
 */
export function suspendFor(g) {
  if (!g.suspend) return null;
  return {
    entity: g.suspend.entity,
    keys: g.suspend.keys ?? [],
    frames: g.suspend.frames ?? 80,
    hideFrom: g.suspend.hideFrom ?? 20,
    hideTo: g.suspend.hideTo ?? 50,
    moves: g.suspend.moves ?? 60,
  };
}

/**
 * What a project asks of a screen with a notch, or null when it claims nothing.
 * `entity` is a node anchored top-left, read against a `reference` that rides the
 * camera so the game's own drift cancels. `moves`: measured 88 world units on a
 * 540-tall surface, 103 on a 461-tall one — 40 is under both, over an ignored 0.
 */
export function safeAreaFor(g) {
  if (!g.safeArea) return null;
  return {
    entity: g.safeArea.entity,
    reference: g.safeArea.reference,
    top: g.safeArea.top,
    left: g.safeArea.left,
    moves: g.safeArea.moves ?? 40,
  };
}

/**
 * What a project asks of the texture cook, or null when it claims nothing.
 * `packed` is how many of its textures must come out of the cook inside an atlas
 * page — a count, because packing that silently stops still draws the same frame
 * and therefore still passes parity. `trimmed` is how many of those were packed
 * without their clear border: cutting that stops draws the same frame too.
 */
export function atlasFor(g) {
  if (!g.atlas) return null;
  return { packed: g.atlas.packed, trimmed: g.atlas.trimmed ?? 0 };
}

/**
 * Points a packaged NATIVE frame must contain, or null when the project names
 * none. The host's own verdict only says something drew — a game that lost every
 * texture and cleared to a gradient passes that, so what drew has to be asked
 * for. `x`/`y` are fractions of the surface, `y` from the top.
 */
export function desktopPixels(g, host) {
  if (!g?.desktopPixels) return null;
  const hosts = g.desktopPixelsHosts;
  return !hosts || hosts.includes(host) ? g.desktopPixels : null;
}

/**
 * Points a packaged frame must contain on every target sized to the editor's, or
 * null. Parity is an average: a feature both lost, or one sprite drawn wrong in a
 * frame of many, passes it. `x`/`y` are fractions of the surface, `y` from the top.
 */
export function packagePixels(g) {
  return g?.packagePixels ?? null;
}

/**
 * How long a package gets to reach a settled frame, when the default is not
 * enough. The default was measured on 2D games; a scene with a shadow pass costs
 * a second a frame on the software rasteriser a runner without a GPU falls back
 * to, and thirty settle frames do not fit in thirty seconds.
 */
export function launchTimeoutFor(g) {
  return g?.launchTimeoutMs ?? null;
}

/** Why a project's points were skipped on this host, for the run to print. */
export function desktopPixelsSkip(g, host) {
  if (!g?.desktopPixels || !g.desktopPixelsHosts || g.desktopPixelsHosts.includes(host)) return null;
  return `${g.id}: points hold on ${g.desktopPixelsHosts.join(', ')}, not ${host}`;
}

/** Absolute path to a golden project's directory. */
export function projectDir(id) {
  return path.join(EXAMPLES, id);
}
