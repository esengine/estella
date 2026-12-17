---
section: Added
commits:
  - "feat(splat): a GaussianSplat component draws a captured person, object or place from a 3DGS .ply, a .splat or a .spz, its splats put back in order whenever the view moves"
  - "feat(splat): .ply, .splat and .spz files are Gaussian splat assets, and a GaussianSplat picks one in Details"
---
**Gaussian splat captures can be placed in a scene.** A `GaussianSplat` component (`esengine/splat`) draws a 3DGS
capture where its entity is: a trained `.ply`, a 32-byte-a-splat `.splat` (what Tripo's image-to-splat writes) or a `.spz`
of version 1 to 3. Each splat is drawn as the soft ellipse its covariance covers on screen, and the cloud is put back in
order from far to near whenever the view moves, so a splat in front is never covered by one behind it; both WebGL2 and
WebGPU draw it. The file is read in metres; a `.ply` or `.splat` is turned from the y-down axes a camera solve leaves it in,
and **Turn Over** flips a file saved the other way. **Opacity** and **Splat Scale** scale every splat. A capture keeps the
light it was taken in: it takes no lights or shadows of the scene and casts none, its colour does not change with the view
(only the first band of its spherical harmonics is kept), it cannot be animated, and a `.spz` of version 4 (zstd) is not
read yet. The files ship in a build as they are.
