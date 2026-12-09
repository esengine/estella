---
section: Fixed
commits:
  - fix(planet): blend surface detail across lod edges
---
**Planet terrain blends its surface across levels of detail.** Near a shared edge, finer patches ease into the coarser patch's paint and lighting normals. This reduces abrupt colour and shading lines while preserving fine surface detail away from the edge.
