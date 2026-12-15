---
section: Added
commits:
  - "test(render): a frame drawn after the render origin moves or the GPU is lost is the frame from before - verify-perturb asks it of every pixel-gate scene, and 110 of the 811 that hold still do not"
---
**`placeRenderOrigin(x, y, z)` puts the render origin at a point of your own.** With the origin on (`setRenderOriginStep`
above 0) it is the rebase a camera far from zero makes, at a moment you choose — before a teleport, or to check that a
scene draws the same from wherever its origin stands. It stays there until the eye goes further than the step from it.
