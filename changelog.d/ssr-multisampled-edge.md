---
section: Fixed
commits:
  - "fix(render): keep multisampled edges out of glossy screen-space reflections"
---
**Glossy screen-space reflections no longer pick up a fringe from behind a multisampled edge.** Where the blur of a rough reflection crosses the silhouette of the surface it hit, it now takes colour from texels inside that surface, so the resolved edge pixels, which already mix in what is behind, stay out of the reflection (seen on WebGPU). Reflections whose blur crosses an edge cost a little more.
