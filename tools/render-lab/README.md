# Render lab

Small scenes with known answers, drawn by Blender (Cycles) and by the engine from the same glTF, the same camera, sun and sky. A sphere's
brightness is a formula and a shadow's edge is where a ray goes, so what the two renderers disagree about points at one formula.

Scenes are listed in `lab_specs.py`: `balls_sun`, `balls_env` (six spheres, dielectric and metal at roughness 0.15 / 0.45 / 0.9, under a sun
alone or a uniform white sky alone), `shadow`, `shadow_soft` (a floor, a box and a sphere, a hard sun and one of 3.4 degrees), `strands`
(cards of fine stripes seen small: a cut-out, an opaque one, a ramp).

```bash
B="/c/Program Files/Blender Foundation/Blender 5.2/blender.exe"; O=D:/estella/output/render-lab
"$B" --background --python tools/render-lab/build_lab.py -- balls $O/balls.glb             # the scene, as a GLB
"$B" --background --python tools/render-lab/lab_ref.py -- balls_sun $O/balls.glb $O/ref_balls_sun.png
BACKEND=webgl2 bash tools/render-lab/run-lab.sh balls_sun $O/balls.glb                     # or BACKEND=webgpu (opens a window)
python tools/render-lab/lab_compare.py balls_sun $O/ref_balls_sun.png $O/engine_balls_sun.png $O/cmp_balls_sun.png
```

Blender renders with the Standard view transform and the engine with no output transform, so the two PNGs compare as they are. A Blender sun of
strength S lights a white diffuse surface to S / pi; the engine's sun of intensity I to I, so the lab gives Blender pi times the engine's intensity.
`sourceAngle` is in degrees in the engine and radians in Blender. Spheres stand three metres apart so one does not light another (the engine has
no bounce light by default; Blender has twelve bounces).

## Global illumination

`gi_specs.py` holds four rooms of boxes, built the same way on both sides: Blender draws the boxes in metres, and the engine draws them as `builtin:cube` in centimetres. There is no sky, so every pixel the sun does not reach directly shows only what the GI method gives it. Cycles (12 bounces) is the truth here, not another engine's approximation.

| Scene | What it asks |
| --- | --- |
| `gi_room` | A Cornell-like room lit through a skylight: bounce brightness, colour bleed off the red and green walls, the block's shaded face |
| `gi_away` | The same light with the camera turned so the lit patch is off screen: light the picture does not show |
| `gi_leak` | The room closed with the sun outside: anything inside is leak |
| `gi_emissive` | Closed and dark but for an emissive panel |

```bash
B="/c/Program Files/Blender Foundation/Blender 5.2/blender.exe"; O=D:/estella/output/render-lab/gi
"$B" --background --python tools/render-lab/gi_ref.py -- gi_room $O/ref_gi_room.png
EFFECTS='[{"type":"voxelGI","enabled":true,"uniforms":{}}]' bash tools/render-lab/gi-run.sh gi_room vgi    # BAKE=1 bakes lightmaps first
python tools/render-lab/gi_compare.py gi_room $O/ref_gi_room.png vgi=$O/engine_vgi.png
node tools/render-lab/gi_cost.mjs $O/web_vgi                                                              # frame ms, GPU ms per pass
```

### 2026-11-05 results

Each figure is a region's linear value in the engine as a share of Cycles' value there; 1.00 matches. A `MeshRenderer.color` is linear albedo, on both sides. A first pass linearized it for Blender only, which made Cycles' walls darker than the engine's, so the direct light read 1.19 and the bake 1.6. WebGL2 numbers come from headless Chromium. The WebGPU column is the compute path, rendered in the MCP's hidden editor.

| Region | Cycles | SSGI (radius 400) | Voxel GI default, WebGL2 | Voxel GI default, WebGPU | Bake, 2 bounces | Bake, 8 bounces | Bake, 12 bounces |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `gi_room` ceiling | 0.056 | 0 | 0.15 | 0.12 | — | 0.90 | 0.93 |
| `gi_room` back wall | 0.043 | 0.01 | 0.08 | 0.04 | 0.59 | 0.92 | 0.94 |
| `gi_room` floor in shade | 0.042 | 0 | 0.01 | 0 | 0.59 | 0.95 | 0.96 |
| `gi_room` block, shaded face | 0.014 | 0 | 0 | 0 | 0.10 | 0.82 | 0.93 |
| `gi_away`, every region | 0.006–0.03 | 0 | 0 | — | | | |
| `gi_emissive` ceiling | 0.24 | 0.04 | 0.08 | — | | | |
| `gi_emissive` floor | 0.21 | 0.03 | 0.05 | — | | | |

- **The bake is right once it bounces enough.** With 8 bounces it lands within 5–18% of Cycles, and with 12 within 4–10%. Two bounces, which was the default, left a light-walled room at about half its light. The default is 8 now, and the inspector goes to 16. More bounces cost little: a 252k-lumel bake took 1.7 s at 2 bounces and 2.4 s at 8.
- **The real-time methods give a fraction of the bounce.** Voxel GI gives 0.04–0.15 of it, SSGI about none. Faces that only a later bounce reaches get nothing.
- **Nothing off screen, until the sun's map.** Both real-time methods seeded from the frame's own picture, so `gi_away` was black under them. The WebGPU cache now also reads the sun's shadow map back into world points (kernel `gi_sun`). With the default cascades `gi_away` gets 0.12–0.31 of Cycles, and with a fixed 6 m reach 0.10–0.28. `gi_leak` stays black.
- **One bounce, until the feedback.** The WebGPU inject adds albedo × the last gather, so light keeps bouncing.
  - 12 cm voxels, `gi_room`: ceiling 0.50–0.57, red wall 0.55–0.62, back wall 0.43–0.50, floor in shade 0.51–0.58 (was 0).
  - Default 40 cm: frame light share 1.09 (mean |d| 0.0092, the lowest of every run). The ceiling and red wall overshoot (1.4–1.6) because a coarse voxel straddles both sides of a corner.
  - The block face that only the off-screen, unlit front wall sees stays at 0.02: what the camera neither sees nor the sun lights is still missing.
- **Fine grids drew nothing.** Below about 12 cm one sample a frame lands in a voxel, and the cache ages its count by 0.93 and truncates (1 → 0). It never reached the 2 a ray asks for. Samples now count 16.
- **Shadow map traps.** The atlas is packed colour (unpack the rgb), not a depth texture, and a depth binding silently falls back to a dummy. Its z is clip z × 0.5 + 0.5, so undo it before the inverse, or every point lands toward the light and a closed room fills with sun.
- **No colour bleed, until the albedo attachment.** On the red wall the real-time red channel was 0.11–0.15 of Cycles while green and blue were 0.5–0.85, so the bounce arrived grey. Both effects guessed the receiver's colour from the lit picture, which is black where the sun does not reach. Since the scene pass writes the albedo beside the normal, Voxel GI gives:
  - WebGL2: ceiling 0.72–0.90, red wall 0.75/0.73/0.77, back wall 0.32–0.45.
  - WebGPU compute: ceiling 0.57–0.71, red wall 0.48–0.57.
  - Emissive room: ceiling 0.44–0.52 (SSGI 0.36–0.43).
  
  Still about 0: the floor in shade and the block's face, which need a second bounce, and `gi_away`. Render gates `gi-room-baked` and `gi-room-voxel` hold the bake and the albedo path.
- **No leak in `gi_leak`.** That is only because the lit outside is never on screen.
- **Banding.** The WebGL2 voxel fallback and SSGI band visibly in the emissive room.
- **Built-in meshes did not draw their bake until d39f6842e.** They had no `TexCoord1` at runtime.
- **Screenshots can come too early.** One `BAKE=1` shot came out with no indirect light at all; rerun, it was fine. The shot waits a fixed 12 s, and once that was not enough for the atlas to load.

GPU cost at 1280×720, WebGL2, on this desktop:
- SSGI: gather 0.8–0.9 ms + apply 0.4 ms. Frame 1.25 → 2.8 ms.
- Voxel GI: voxels 0.6 ms + gather 1.9 ms + apply 0.1 ms. Frame → 4.3 ms.

### Dynamic GI (2026-12-06, WebGPU, headless)

`python tools/render-lab/gi_oracle.py --methods dgi,dgil,dgim` holds these. Frame light share, and the range over the regions:

| Scene | Before | After | Regions after |
| --- | --- | --- | --- |
| `gi_room` | 0.78 | 0.91 | 0.75–0.93 (were 0.55–1.11) |
| `gi_away` | 0.68 | 0.88 | 0.80–0.91 |
| `gi_emissive` | 0.87 | 1.00 | 0.88–1.06 |
| `gi_leak` | 0 | 0 | |

Two causes, both in `DynamicGI.cpp`:

1. **The rays were counted alike.** A probe's 64 rays are the cells of an octahedral map, and a cell covers 1 / r^3 of the sphere (r its distance on the octahedron): 3 * sqrt(3) times more at a face's middle than at a corner. Rays along the axes were heard three times too loud. A ceiling straight above the patch read 1.05, a wall beside it 0.6. Each ray carries its weight now, in the CPU solver (`screenProbes.ts`) too.
2. **The sun was asked at a card pixel's middle.** A pixel is about 21 cm on this floor, and the patch is 33 of them. It is asked at 16 places (4 x 4, moved every relight). A place counts only where the pixel's middle sees it: without that, a pixel that runs on under a wall took the sun outside a sealed room (max 40/255 in `gi_leak`).

The share still moves with the field's cell (0.91 at the default and at 2.5, 0.99 at 5 and 1.25). Not explained; the skylight's edge is a few centimetres fatter in the field than in the mesh.

The lamp rooms are held to the CPU solver, which had cause 1 and five bounces. With the weight and twelve bounces its dim walls in `gi_spot` went from 0.020 to 0.032, and the GPU reads 0.96–1.08 of it in `gi_point` and 0.80–1.12 in `gi_spot`. The oracle read a hand copy of those numbers in `gi_reference.json`; it reads the files the test writes now.

Trap: the oracle had not drawn a picture on Windows since it was written. A bare `bash` from Python is System32's WSL launcher, the run failed unseen, and the picture of 2026-11-11 was read as the new one. It takes the old picture away first now and fails when the run does.

Cost (`node tools/gi/check-gi-cost.mjs`): the cards trace 96 rays a pixel under a sun where they traced 64, 88,320 a frame where there were 58,880, beside 460,800 of the probes. Not timed on a phone.

### Calibration (2026-11-05, WebGPU)

| Run | Frame light share | Regions |
| --- | --- | --- |
| `gi_room` at 40 cm, before | 1.09 | 0.98–1.61 |
| `gi_room` at 40 cm, after | 0.95 (mean \|d\| 0.0093) | 0.71–1.51 |
| `gi_room` at 12 cm, before | 0.65 | 0.43–0.62 |
| `gi_room` at 12 cm, after | 0.74 | 0.54–0.84 |
| `gi_away` with cascades, before | 0.23 | — |
| `gi_away` with cascades, after | 0.35 | 0.24–0.57 |

`gi_leak` stays black. The block face that only the unlit, off-screen front wall sees stays at about 0. What changed:

1. **No distance falloff.** A hit used to be scaled by 1 − t/range. Now only the last 15% of the range fades out.
2. **Coverage.** Each voxel accumulates the surface area put into it, in word 7. For a screen sample that is its 2×2-pixel footprint measured on the surface; for a sun sample it is its texel on the surface. A ray takes covered × radiance and goes on through the rest of the voxel. A bright patch filling a corner of a coarse voxel had lit like the whole voxel, which was the coarse-grid overshoot.
3. **A seen mark (tag bit 1).** Voxels the picture showed this frame keep their own colour rather than the sun's assumed albedo. This measured no different here, but it is the right priority.

The remaining under-shoot at 12 cm (about 25%) has no single cause found. Rays still escape through partly covered voxels and past the facing test.

Trap: the first frame captured right after the hidden editor restarts can be a stale one (no GI). Step and capture again before you read anything.

### The WebGL2 fallback (2026-11-05)

The fallback has no compute stage, so it gets the same two things a different way, inside `gi_voxels`, where every atlas texel is one
voxel:

- **Sun.** The voxel's centre is projected into the sun's map (`#pragma lights`, `findSun`). The map's z (clip z × 0.5 + 0.5), taken
  over one voxel toward the sun, turns into a distance. A sunlit surface within 0.75 voxels of the centre, measured along the ray, is
  in the voxel; half a voxel missed a floor lying on a cell boundary. Its normal comes from the same test at two offsets. It is used
  only where the picture showed nothing of the voxel.
- **Bounce.** A voxel with content traces two rays through last frame's atlas (`u_feedback`) along its facing, and adds albedo × what
  they bring. The albedo is the footprint's mean from `u_sceneAlbedo`, or the sun's assumed albedo.

| Scene | Before | After |
| --- | --- | --- |
| `gi_room` at 40 cm | 0.56 | 1.00 (mean \|d\| 0.0078) |
| `gi_room` at 12 cm | — | 0.80 (two runs, the same) |
| `gi_away` at 12 cm | 0 | 0.20 |
| `gi_leak` | — | mean 0.006/255, max 10/255 |

The voxel pass went from 1.11 to 2.45 ms (frame 4.4 → 5.1 ms). There is no coverage term here (the atlas has no spare channel), so
coarse grids still overshoot regionally: the ceiling is 1.4 at 40 cm. One headless run of 12 cm read 0.51. A rerun twice read 0.80,
so take a single low reading as a capture timed before the grid filled.

### Cost of a voxel step (2026-11-05, WebGPU)

Windows host, hidden, RTX 3060, 720p, uncapped (`ESTELLA_BENCH_FRAMES`), scene `gi_room` (0.77 ms with GI off):

| Change | Default frame | One ray per point |
| --- | --- | --- |
| Before | 17.3 ms | 3.5 ms |
| Masks for the modulos, no per-step hash check | 11.5 ms | 2.7 ms |
| A held mark in the tags, read before the grid | 5.2 ms | 2.1 ms |

A two-level walk, skipping an empty 4x4x4 block in one step, was tried on top and measured nothing, in this room, with its walls removed, and at 12 cm: with the mark, a cell is already nearly free. It was taken out. About 1 ms of what is left does not depend on rays (the upkeep, the inject, the apply), and each ray costs about 0.4 ms.

Held against the old kernels with this lab, the light share and the pixels match within the noise of two runs of one build (0.90 at the default size, 0.70 at 12 cm). Those are lower than the 0.95 and 0.74 recorded above because of how those were taken, not because light was lost: they came from the editor's game view (1345x677, scaled and cropped to 1280x720). The current code taken that way reads 0.95 again. Compare readings only within one capture route.

### Size of the picture (2026-11-05, WebGPU)

The route above differed by 5% of the frame because the picture's exact size moved the light. It is not the aspect (1440x720 and 1600x720 read alike) and not chance (five restarts of one size read the same): the green wall probe went 47.3 to 52.7 from 1344x676 to 1344x677. Subtracting the two pictures put the difference on thin faces, the block's top and the patch's edge, and on the wall beside them. The inject took the same one pixel in four every frame, so a face two rows tall landed at one row or two. It now takes a different one each frame: 49.2 to 52.9 across eight sizes, with 1345x677 (odd both ways) still at 55.5, unexplained. Light share, mean error, the leak and frame-to-frame swing (1-3%) are unchanged.

Moving the samples off the surface along the normal, as the sun's are, was tried for the same symptom. It did not help and darkened the wall by 18%, so it was taken out.

## Local exposure

`le_project.py` builds a dim room with a window onto a yard in the sun (the sun comes over the roof from behind the camera, so the room has none of it and the faces of what stands in the yard are lit), and a sky light for the room's fill. `le-run.sh <name>` draws it; the effects are the `EFFECTS` list, as for the GI lab.

```bash
export BACKEND=webgpu HEADLESS_GPU=1   # or BACKEND=webgl2: the two pictures differ by 0.02 of 255
AE='{"type":"autoExposure","enabled":true,"uniforms":{}}'; TM='{"type":"tonemap","enabled":true,"uniforms":{}}'
EFFECTS="[$AE,$TM]" bash tools/render-lab/le-run.sh off
EFFECTS="[$AE,{\"type\":\"localExposure\",\"enabled\":true,\"uniforms\":{}},$TM]" bash tools/render-lab/le-run.sh on
```

Measured 2026-12-06, 1280x720:

| | Window burnt to white | Window mean | Ceiling mean | Wall mean |
| --- | --- | --- | --- | --- |
| Off | 75.1% | 251 | 56 | 141 |
| On, defaults (contrast 0.65) | 39.1% | 239 | 79 | 143 |
| On, contrast 0.40 | 0% | 216 | 99 | 145 |

- **Edge Stops decides the halo.** At 1.5 the wall under the ceiling carries a bright band along the edge: the two differ by less than 1.5 stops, so the blur ran across them. At 0.8 a trace is left, at 0.4 none. The default is 0.5.
- **Cost** (`gi_cost.mjs`, WebGL2, this desktop): the full-size pass 0.04 ms, the three small ones under what the tool lists.
- **GTAO drew ripples in this scene, and the cause was the blur, not the samples.** The floor beside a crate carried ripples and the wall beside the shelf streaks; more samples (six slices of sixteen steps) or half the radius hid them, which read as too few samples. The direction gave it away: streaks down a wall and ripples across a floor are a blur that runs one way. The blur and the upsample held a neighbour to within four texel widths of the pixel's own depth, and along the axis a slanted surface's depth runs no neighbour is. They compare it with the pixel's plane carried to the neighbour now (`depthSlope`, shared.ts). Same three slices of six steps: the step between neighbours on that floor 0.66 -> 0.15 of 255, on that wall 0.21 -> 0.05. Ruled out on the way: the thickness fall-back (off, the ripples stay) and samples lying off their slice's plane (projected back, nothing changed).
- The scene's bake (`BAKE=1`) failed in this checkout while it was written (the bake's bundle could not resolve `esengine`). Not looked into.

## Sampling noise

`noise_project.py` is posts, a slab and a wall on open ground under a low sun that casts no shadow map: every shadow is Contact Shadows' march, a few jittered rays a pixel with nothing to blur them, so what the jitter is drawn from is the picture's grain. `PROJECT=noise_project.py bash tools/render-lab/le-run.sh <name>` draws it.

Measured 2026-12-07 with `u_length` 400, `u_softness` 10, against the same picture drawn with 64 rays (rms of 255 over the ground):

| | Interleaved gradient, moved each frame | Blue-noise mask |
| --- | --- | --- |
| No TAA, a pixel | 4.38 | 3.89 |
| No TAA, after a 7 x 7 mean | 0.60 | 0.60 |
| With TAA, a pixel | 0.85 | 0.82 |
| Still camera, no TAA: pixels changed between two frames | 24.0% (rms 6.69) | 0 |

- **The gain is the still picture and the grain's shape, not the error under TAA.** The interleaved gradient was made for a 3 x 3 temporal neighbourhood and is a strong baseline: under TAA the two measure alike. What changed is that the gradient drew the grain as diagonal hatching and moved it every frame with or without a pass to average it.
- **GTAO measured no different** (1.54 of 255 from a many-sample picture either way): its 4 x 4 pattern is near the best there is for the blur that follows it, and what is left is the bias of six steps.
- **Trap:** `u_historyValid` reaches only a pass that keeps a history itself. A first version asked it whether to move the noise, the noise stood still under TAA, and the mask read twice the gradient's error (1.71 against 1.04). `u_temporalActive` is the uniform for that question.

## Dynamic GI beside a far larger box

The window scene (`le_scene.py`) is a room 4 m wide beside a yard 24 m wide under a sky panel 36 m wide, which none of `gi_oracle.py`'s rooms is. `le_ref.py` draws its Cycles picture and `le_oracle.py` holds the engine to it (`--reference` rewrites `le_reference.json` from the picture):

```bash
"$B" --background --python tools/render-lab/le_ref.py -- D:/estella/output/render-lab/local-exposure/ref_le_window.png   # 85 s at 256 samples
python tools/render-lab/le_oracle.py --reference && python tools/render-lab/le_oracle.py
```

Linear green as a share of Cycles', the field following the camera at a 10 cm cell (2026-12-07):

| Region | Before | After |
| --- | --- | --- |
| Right wall, left wall | 1.63, 2.15 | 0.80, 0.72 |
| Ceiling | 2.15 | 0.69 |
| Floor | 0.15 | 0.82 |
| Back wall | 1.81 | 0.60 |
| Crate fronts, shelf front | 0.00, 0.00, 0.25 | 0.60, 0.66, 0.73 |

- **The cause was one line.** `buildInstances` took the scene's largest cube side as every cube's: a box's field was sampled at a sixtieth of it (60 cm here) and grown by half that so a wall stayed a body, and a card pixel was a twentieth of it (180 cm: a wall's card was 3 x 2). The rooms of `gi_oracle.py` never showed it, their boxes being of a size.
- **What it is now.** A box's distance is exact (`MeshSdf.box`). `GlobalSdf` grows a body by half a cell of each level, less what its own field was grown by. A ray starts a cell of its level off its surface (`liftAt`). A hit reads the card face nearest it. The boxes share 4096 card pixels at one size (`boxCardCell`).
- **How it was found**, since four guesses came first: a debug build of the probe pass that wrote, for each probe, how its rays ended (inside a body, hit, met nothing) and then why a trace ended. 75 to 93% of the rays of a closed room met nothing. The same trace run in TypeScript on the same boxes hit every time, until the test was given the cell the engine gives a box.
- **Still wrong.** With a 5 cm cell the far half of the room is in the 20 cm level, and with one field over the scene (33 cm) all of it is: a bright band lies along the back wall's edges, a cell wide. Not the card lookup (reading the nearest face only did not move it) and not the slope a probe's start is moved along (taking the eye's side of two open ones did not either; taken out). Its rays do meet nothing: the debug picture is blue there.
- `gi_oracle.py` after: `gi_room` 0.67 to 0.91, `gi_away` 0.73 to 0.88, `gi_emissive` 0.87 to 1.02, the lamp rooms 0.78 to 1.07, no leak. The lab room's cards went from 3678 pixels to 4076.

