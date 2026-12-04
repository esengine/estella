---
section: Fixed
commits:
  - fix(render): keep glossy reflection colour on the hit surface
---
**Glossy screen-space reflections keep the reflected surface's colour at depth edges.** The reflection filter checks each colour sample against the ray hit's depth before blending it, reducing background colour spill around reflected objects.
