---
section: Fixed
commits:
  - fix(terrain): blend lighting across procedural terrain LOD boundaries
---
**Procedural terrain blends its shading across detail levels.** The built-in terrain materials transition their lighting normals and paint at coarse and fine tile boundaries while keeping the existing height detail.
