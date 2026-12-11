---
section: Fixed
commits:
  - fix(render): carry material vertex switches into depth passes
---
**Mesh shadows and depth follow material vertex switches.** Moving vertices with a shader switch now moves them in the shadow map and camera depth prepass as well as the color draw.
