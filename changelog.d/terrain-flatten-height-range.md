---
section: Fixed
commits:
  - fix(terrain): preserve flatten targets outside the base height range
---
**Terrain flattening reaches the requested world height.** Raised platforms and excavated plots use the same edited surface for rendering, ground queries, and collision, even when the target is beyond the original terrain's height range.
