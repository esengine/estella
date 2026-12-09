---
section: Fixed
commits:
  - fix(foliage): share logarithmic depth with scene geometry
---
**Foliage respects logarithmic camera depth.** When a view uses the experimental logarithmic depth mode, the built-in foliage shader can write the same depth encoding as terrain and meshes so distance fog reads the surface at the right distance.
