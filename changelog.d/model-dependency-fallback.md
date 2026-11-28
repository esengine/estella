---
section: Fixed
commits:
  - fix(import): share model dependency resolution across import stages
---
**Models can find relocated geometry and textures beside the source file.** Import and reimport use the same lookup as the editor's collision check. If the authored path is unavailable, an adjacent geometry buffer can build the mesh and an adjacent DDS texture can be converted for the material.
