---
section: Fixed
commits:
  - fix(terrain): resolve surface materials on the terrain that was touched
---
**Overlapping terrains report the material of the surface that was touched.** Ray hits use the hit terrain, while queries without a hit use the closest terrain at the contact height. An unpainted surface no longer borrows the material of another terrain beneath it.
