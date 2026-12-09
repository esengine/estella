---
section: Fixed
commits:
  - fix(render): keep offscreen light shafts from washing out the frame edge
---
**Light shafts keep their falloff when the sun moves outside the frame.** The screen-space effect accumulates light over the part of the ray the camera can see, preserving nearby silhouettes and shading at the edge.
