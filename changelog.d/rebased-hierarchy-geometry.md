---
section: Fixed
commits:
  - fix(render): preserve hierarchical geometry offsets after rebasing
---
**Meshes and sprites retain small parent movements far from the world origin.** Hierarchy composition keeps the translation lost to float rounding, so rebased draws, masks, and mesh bounds stay in the right place even when the rounded world matrix appears unchanged.
