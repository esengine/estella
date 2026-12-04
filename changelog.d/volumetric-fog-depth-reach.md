---
section: Fixed
commits:
  - fix(render): keep volumetric fog on the correct side of distant silhouettes
---
**Volumetric fog keeps its depth in narrow gaps between distant surfaces.** At large perspective depth ranges, the fog filter rejects near-surface samples that would otherwise erase fog on the distant side of an edge.
