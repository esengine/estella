---
section: Fixed
commits:
  - fix(render): preserve distant orthographic view centres during unprojection
---
**Fog around local lights stays in place in distant orthographic views.** Moving a camera and lamp together far from the world origin could shift the glow to the edge of the screen. Orthographic views now compute the inverse camera transform in double precision before uploading it to the GPU.
