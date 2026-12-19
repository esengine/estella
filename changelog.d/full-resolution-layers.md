---
section: Added
commits:
  - "feat(render): full-resolution layers - what a camera sees on the layers a project names is drawn after its post chain at the size of the screen, depth-tested against its scene, so signs and lettering in a 3D scene stay sharp under a lowered render scale and temporal or fast antialiasing"
  - "feat(settings): Project Settings > Rendering > Full-resolution layers - the layers a camera draws at the screen's resolution after post-processing, applied to the scene view and forwarded to Play"
  - "fix(render): a full-resolution layer takes the exposure its scene was given - auto exposure's and a grade's or tone map's stops - so a bright sign face sits in the picture as it did in the scene instead of saturating white"
  - "fix(settings): the Full-resolution layers description says they take the scene's exposure"
---
**Full-resolution layers keep signs and lettering in a 3D scene sharp.** A lowered render scale, temporal antialiasing (the default on phones) and fast antialiasing soften everything a camera draws, and small text on signs suffers most. Name layers under Project Settings → Rendering → Full-resolution layers (or the `fullResolutionLayers` app option, or `Renderer.setFullResolutionLayers`): what a camera sees on them is drawn after its post-processing at the screen's resolution, hidden where its scene stands in front, and laid over the frame. They take the scene's exposure (auto exposure and a grade's exposure) and the project's output curve (ACES or Neutral) like the rest of the frame, but not its other effects (colour grade, bloom, fog, vignette), so the option suits unlit text, sprites and sign faces. Sprites, text, shapes and meshes take part. Screen UI was already drawn at full resolution and is unchanged.
