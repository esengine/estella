---
section: Fixed
commits:
  - fix(render): align fragment voxel lighting with its gather resolution
---
**Low-resolution voxel lighting reaches the entire scene.** On the fragment path used by WebGL2 and WeChat Mini Games, the gather and composite now sample the same scene pixels at each quality setting. Lowering gather resolution no longer cuts indirect light off parts of the image.
