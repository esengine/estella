---
section: Fixed
commits:
  - fix(terrain): blend virtual texture pages near the slope limit
---
**Terrain texture detail changes gradually where gentle ground meets a steep slope.** The terrain fades from its baked page into live shading near the material's slope limit.
