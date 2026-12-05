---
section: Fixed
commits:
  - fix(render): separate sky and surface fog at silhouettes
---
**Height Fog preserves antialiased silhouettes against the sky.** It fogs the covered and uncovered parts of a pixel separately when applied after sky composition. Ambient occlusion beside that sky shades the geometry before the background fills the uncovered samples.
