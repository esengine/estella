---
section: Fixed
commits:
  - fix(render): retain color samples through layered refraction
---
**Distant glass no longer changes the colour of nearby antialiased silhouettes on WebGPU.** The renderer keeps each colour sample paired with its original depth when refraction and ordinary transparency share a view. Drawing submitted before the scene, such as the editor grid, is still visible through glass.
