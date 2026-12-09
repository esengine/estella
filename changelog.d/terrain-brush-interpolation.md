---
section: Fixed
commits:
  - fix(terrain): refresh interpolated samples after brush edits
---
**Terrain brushes refresh adjacent pages whose samples depend on the stroke.** Height and paint edits use each grid axis's spacing, and smooth heightmaps also refresh the second row or column read by their interpolation. Undo and redo use the same refresh area.
